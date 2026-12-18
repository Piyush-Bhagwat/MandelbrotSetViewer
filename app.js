// app.js
// View state, render scheduling, input (mouse, touch, keyboard), fly-to animation and
// the overlay (orbits, joystick). Rendering itself is in renderer.js.
// Motion constants were tuned per frame at 60 fps; they are scaled by `k = dt / 16.67`
// so speed no longer depends on the frame rate.

// ─── State ───────────────────────────────────────────────────────────────────
const view = { cx: -0.5, cy: 0, zoom: 1 };
let currentColor = 'original';

// Multiplier on the automatic iteration count. 1 = automatic.
// A preset whose saved `iteration` is higher than automatic raises it (never lowers it).
let ITER_FACTOR = 1;

const MIN_ZOOM = 0.6;
const MAX_ZOOM = 120657239077606;
const LIMIT = 20;               // escape radius used for orbits
const CAMERA_SPEED = 9;
const MOVE_HOLD_MS = 150;       // the view counts as "moving" this long after it last changed
const DPR = Math.min(window.devicePixelRatio || 1, 2);

let vx = 0, vy = 0;             // fling / strafe velocity, CSS px per 60 fps frame
let vzoom = 0;                  // zoom velocity for W/S inertia (0 = none)
let inertialMove = false;
let joystickOrigin = null;
const mouse = { x: 0, y: 0 };   // last pointer position, CSS px relative to the canvas
const keys = new Set();         // KeyboardEvent.code of keys held down

let orbitPoints = [];
let showOrbit = false;

let animate = false, animProgress = 0, animFrom = null, target = null;

// Render scheduling
let renderer = null;
let moveRes = 0.5;              // resolution used while moving (adapted to frame time)
let workBudget = 3e7;           // pixel-iterations per frame for full-resolution jobs (adapted)
const DF64_COST = 10;           // df64 iterations cost roughly this many float32 ones
let lastViewChange = -Infinity;
let lastViewSig = '';
let lastRenderMs = null;
let didWorkLastFrame = false;
let snapRequested = false;

let frameScheduled = false;
let lastFrameTime = 0;

const canvas = document.getElementById('view');
const overlay = document.getElementById('overlay');
const octx = overlay.getContext('2d');
const divZoom = document.getElementById('div-zoom');
const divIter = document.getElementById('div-iter');
const divRender = document.getElementById('div-render');
const divPos = document.getElementById('div-pos');

// ─── Helpers ─────────────────────────────────────────────────────────────────
const cssW = () => canvas.clientWidth;
const cssH = () => canvas.clientHeight;
const scale = () => 4 / (cssW() * view.zoom);   // complex units per CSS px
const clampZoom = z => Math.min(Math.max(z, MIN_ZOOM), MAX_ZOOM);

function screenToComplex(x, y) {
  const s = scale();
  return [view.cx + (x - cssW() / 2) * s, view.cy + (y - cssH() / 2) * s];
}

// Zoom by `factor` keeping the complex point under (x, y) fixed on screen.
function zoomAt(x, y, factor) {
  const [wx, wy] = screenToComplex(x, y);
  view.zoom = clampZoom(view.zoom * factor);
  const s = scale();
  view.cx = wx - (x - cssW() / 2) * s;
  view.cy = wy - (y - cssH() / 2) * s;
  requestFrame();
}

function autoIterations(zoom) {
  return 200 + Math.log10(zoom) * 170;
}

function getIterations() {
  return autoIterations(view.zoom) * ITER_FACTOR;
}

// Iteration multiplier for a saved location: honours its `iteration` only when it is
// higher than automatic, and scales with zoom afterwards so there is no sudden jump.
function iterFactorFor(loc) {
  if (!loc || !loc.iteration || !loc.zoom) return 1;
  return Math.max(1, loc.iteration / autoIterations(loc.zoom));
}

function lerp(a, b, t) { return a + (b - a) * t; }
function smoothAtEnd(t) { return 1 - Math.pow(1 - t, 5); }
function smoothAtStart(t) { return t * t * t * t; }

// ─── Setup ───────────────────────────────────────────────────────────────────
function showFatal(msg) {
  const el = document.getElementById('fatal');
  el.textContent = msg;
  el.style.display = 'block';
}

function init() {
  try {
    renderer = new FractalRenderer(canvas);
  } catch (e) {
    console.error(e);
    showFatal('Sorry, this browser or device can\'t run the GPU renderer: ' + e.message);
    return;
  }
  renderer.setPalette(PALETTES[currentColor]);
  resize();
  window.addEventListener('resize', resize);
  canvas.addEventListener('webglcontextlost', e => {
    e.preventDefault();
    showFatal('The GPU context was lost. Reload the page to continue.');
  });
  requestFrame();
}

function resize() {
  renderer.resize(cssW() * DPR, cssH() * DPR);
  overlay.width = Math.round(cssW() * DPR);
  overlay.height = Math.round(cssH() * DPR);
  lastViewChange = performance.now();
  requestFrame();
}

// ─── Frame loop ──────────────────────────────────────────────────────────────
function requestFrame() {
  if (frameScheduled || !renderer) return;
  frameScheduled = true;
  requestAnimationFrame(frame);
}

function frame(now) {
  frameScheduled = false;
  const dt = lastFrameTime ? Math.min(now - lastFrameTime, 100) : 16.667;
  lastFrameTime = now;
  const k = dt / 16.667;

  let active = updateMotion(k);

  // Detect any change of what should be on screen.
  const maxIter = Math.round(getIterations());
  const sig = `${view.cx},${view.cy},${view.zoom},${currentFormula},${maxIter},${renderer.W}x${renderer.H}`;
  if (sig !== lastViewSig) { lastViewSig = sig; lastViewChange = now; }
  const moving = now - lastViewChange < MOVE_HOLD_MS;

  // Adapt the amount of GPU work to the frame time it caused.
  if (didWorkLastFrame) {
    if (dt > 28) { if (moving) moveRes = Math.max(0.15, moveRes * 0.85); else workBudget = Math.max(1e5, workBudget * 0.7); }
    else if (dt < 20) { if (moving) moveRes = Math.min(1, moveRes * 1.05); else workBudget = Math.min(1e11, workBudget * 1.25); }
  }

  // Start a job if the wanted frame is neither on screen nor being rendered.
  const res = moving ? moveRes : 1;
  const key = `${sig}@${res}`;
  if (key !== renderer.frontKey && key !== renderer.jobKey) {
    renderer.startJob(view, { res, maxIter, formula: currentFormula, key });
  }

  didWorkLastFrame = renderer.busy;
  if (renderer.busy) {
    // While moving, finish the (small) job now so every frame shows the current view.
    // Otherwise render as many rows as the budget allows (cost estimate: every pixel runs maxIter).
    const j = renderer.job;
    const rows = workBudget / (j.tw * j.maxIter * (j.df64 ? DF64_COST : 1));
    const done = renderer.work(moving ? Infinity : rows);
    if (done && renderer.front.res === 1) lastRenderMs = renderer.front.elapsed;
  }

  renderer.draw(view);
  if (snapRequested) { snapRequested = false; saveSnapshot(); }
  drawOverlay();
  updateStats(maxIter);

  if (active || moving || renderer.busy) requestFrame();
  else lastFrameTime = 0;
}

// Keyboard joystick, strafing, inertia and the fly-to animation.
// Returns true while something is still moving.
function updateMotion(k) {
  const zIn = keys.has('KeyW') || keys.has('ArrowUp');
  const zOut = keys.has('KeyS') || keys.has('ArrowDown');
  const shift = keys.has('ShiftLeft') || keys.has('ShiftRight');
  const s = scale();

  // ── W/S: zoom + steer with the mouse like a joystick ──
  if ((zIn || zOut) && !joystickOrigin) joystickOrigin = { x: mouse.x, y: mouse.y };
  if (!zIn && !zOut) joystickOrigin = null;

  if (zIn) vzoom = shift ? 1.01 : 1.005;
  if (zOut) vzoom = shift ? 0.95 : 0.995;
  if (zIn || zOut) {
    view.zoom = clampZoom(view.zoom * Math.pow(vzoom, k));
  } else if (vzoom !== 0) {
    // decay zoom inertia towards 1 (= no zoom)
    vzoom = 1 + (vzoom - 1) * Math.pow(0.95, k);
    inertialMove = true;
    if (Math.abs(vzoom - 1) < 0.0001) vzoom = 0;
    else view.zoom = clampZoom(view.zoom * Math.pow(vzoom, k));
  }

  if (joystickOrigin) {
    const dx = (mouse.x - joystickOrigin.x) / (cssW() * 0.5);
    const dy = (mouse.y - joystickOrigin.y) / (cssH() * 0.5);
    view.cx += dx * 15 * s * k;
    view.cy += dy * 15 * s * k;
    vx = -dx * 15;
    vy = -dy * 15;
  }

  // ── A/D + Left/Right: strafe ──
  const panStep = 0.7 * s * k;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) { vx = CAMERA_SPEED; inertialMove = true; view.cx -= panStep; }
  if (keys.has('KeyD') || keys.has('ArrowRight')) { vx = -CAMERA_SPEED; inertialMove = true; view.cx += panStep; }

  // ── Inertia (fling after a drag, drift after keys) ──
  if (inertialMove && pointers.size === 0) {
    view.cx -= vx * s * k;
    view.cy -= vy * s * k;
    const decay = Math.pow(0.9, k);
    vx *= decay;
    vy *= decay;
    if (Math.abs(vx) < 0.5 && Math.abs(vy) < 0.5) { inertialMove = false; vx = 0; vy = 0; }
  }

  // ── Gallery fly-to ──
  if (animate) {
    animProgress = Math.min(1, animProgress + 0.003 * k);
    const e = target.zoom > animFrom.zoom ? smoothAtEnd(animProgress) : smoothAtStart(animProgress);
    const fromW = 4 / animFrom.zoom;
    const toW = 4 / target.zoom;
    view.zoom = 4 / lerp(fromW, toW, e);
    view.cx = lerp(animFrom.centerX, target.centerX, e);
    view.cy = lerp(animFrom.centerY, target.centerY, e);
    ITER_FACTOR = lerp(animFrom.iterFactor, target.iterFactor, e);
    if (animProgress >= 1) {
      view.cx = target.centerX;
      view.cy = target.centerY;
      view.zoom = target.zoom;
      ITER_FACTOR = target.iterFactor;
      animate = false;
    }
  }

  return zIn || zOut || vzoom !== 0 || inertialMove || animate || !!joystickOrigin ||
    keys.has('KeyA') || keys.has('KeyD') || keys.has('ArrowLeft') || keys.has('ArrowRight');
}

// ─── Overlay & stats ─────────────────────────────────────────────────────────
function drawOverlay() {
  octx.setTransform(1, 0, 0, 1, 0, 0);
  octx.clearRect(0, 0, overlay.width, overlay.height);
  octx.setTransform(DPR, 0, 0, DPR, 0, 0);

  if (showOrbit && orbitPoints.length) {
    const inv = 1 / scale();
    const toScreen = p => [cssW() / 2 + (p[0] - view.cx) * inv, cssH() / 2 + (p[1] - view.cy) * inv];
    octx.strokeStyle = 'rgb(35, 30, 180)';
    octx.lineWidth = 1;
    octx.beginPath();
    orbitPoints.forEach((p, i) => { const [x, y] = toScreen(p); i ? octx.lineTo(x, y) : octx.moveTo(x, y); });
    octx.stroke();
    octx.fillStyle = 'rgb(255, 0, 0)';
    for (const p of orbitPoints) {
      const [x, y] = toScreen(p);
      octx.beginPath();
      octx.arc(x, y, 1.5, 0, Math.PI * 2);
      octx.fill();
    }
  }

  if (joystickOrigin) {
    octx.fillStyle = '#fff';
    octx.strokeStyle = '#fff';
    octx.lineWidth = 1;
    for (const p of [joystickOrigin, mouse]) {
      octx.beginPath();
      octx.arc(p.x, p.y, 2, 0, Math.PI * 2);
      octx.fill();
    }
    octx.beginPath();
    octx.moveTo(joystickOrigin.x, joystickOrigin.y);
    octx.lineTo(mouse.x, mouse.y);
    octx.stroke();
  }
}

function updateStats(maxIter) {
  divZoom.textContent = view.zoom.toExponential(3);
  divIter.textContent = maxIter;
  if (lastRenderMs !== null) divRender.textContent = lastRenderMs.toFixed(1) + ' ms';
  divPos.textContent = `${view.cx.toFixed(8)}, ${view.cy.toFixed(8)}`;
}

// ─── Pointer input (mouse, touch, pen) ───────────────────────────────────────
// One pointer pans, two pointers pinch-zoom and pan together. The gesture is anchored
// at its start, so the point under the fingers stays under the fingers.
const pointers = new Map();     // pointerId -> {x, y}
let gesture = null;             // anchor of the current gesture
let dragSamples = [];           // recent {t, x, y} of a one-pointer drag, for the fling

function localPos(e) {
  const r = canvas.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

function centroidAndSpread() {
  const pts = [...pointers.values()];
  const cx = pts.reduce((a, p) => a + p.x, 0) / pts.length;
  const cy = pts.reduce((a, p) => a + p.y, 0) / pts.length;
  const spread = pts.length > 1 ? Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) : 0;
  return { cx, cy, spread };
}

function anchorGesture() {
  if (pointers.size === 0) { gesture = null; return; }
  const c = centroidAndSpread();
  const [wx, wy] = screenToComplex(c.cx, c.cy);
  gesture = { wx, wy, zoom: view.zoom, spread: c.spread, count: pointers.size };
  dragSamples = [];
}

function applyGesture() {
  const c = centroidAndSpread();
  if (gesture.count > 1 && gesture.spread > 0 && c.spread > 0) {
    view.zoom = clampZoom(gesture.zoom * c.spread / gesture.spread);
  }
  const s = scale();
  view.cx = gesture.wx - (c.cx - cssW() / 2) * s;
  view.cy = gesture.wy - (c.cy - cssH() / 2) * s;
  if (pointers.size === 1) {
    const t = performance.now();
    dragSamples.push({ t, x: c.cx, y: c.cy });
    while (dragSamples.length > 2 && t - dragSamples[0].t > 120) dragSamples.shift();
  }
  requestFrame();
}

canvas.addEventListener('pointerdown', e => {
  const p = localPos(e);
  mouse.x = p.x; mouse.y = p.y;
  if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1) return;
  if (e.pointerType === 'mouse' && e.button === 0 && e.shiftKey) { showOrbitAt(p.x, p.y); return; }
  if (e.button === 1) e.preventDefault(); // no auto-scroll on middle click

  try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* not an active pointer */ }
  pointers.set(e.pointerId, p);
  animate = false;
  inertialMove = false;
  vx = 0; vy = 0;
  anchorGesture();
  requestFrame();
});

canvas.addEventListener('pointermove', e => {
  if (!pointers.has(e.pointerId)) return;
  pointers.set(e.pointerId, localPos(e));
  applyGesture();
});

function endPointer(e) {
  if (!pointers.has(e.pointerId)) return;
  const wasSingle = pointers.size === 1 && gesture && gesture.count === 1;
  pointers.delete(e.pointerId);
  if (pointers.size === 0 && wasSingle) {
    // Fling with the velocity of the last ~100 ms, unless the pointer had stopped.
    const t = performance.now();
    const last = dragSamples[dragSamples.length - 1];
    const first = dragSamples[0];
    if (last && first && t - last.t < 80 && last.t > first.t) {
      const per = 16.667 / (last.t - first.t);
      vx = (last.x - first.x) * per;
      vy = (last.y - first.y) * per;
      if (Math.abs(vx) > 0.5 || Math.abs(vy) > 0.5) inertialMove = true;
    }
  }
  anchorGesture();
  requestFrame();
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);

window.addEventListener('pointermove', e => {
  if (e.pointerType !== 'mouse') return;
  const p = localPos(e);
  mouse.x = p.x; mouse.y = p.y;
  if (joystickOrigin) requestFrame();
});

canvas.addEventListener('wheel', e => {
  e.preventDefault();
  const p = localPos(e);
  const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? cssH() : 1;
  // Proportional to the scroll amount; trackpad pinch (ctrlKey) is more sensitive.
  const factor = Math.exp(-e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.0018));
  animate = false;
  zoomAt(p.x, p.y, factor);
}, { passive: false });

canvas.addEventListener('dblclick', e => {
  const p = localPos(e);
  zoomAt(p.x, p.y, 2);
});

canvas.addEventListener('contextmenu', e => { if (pointers.size) e.preventDefault(); });

// ─── Keyboard ────────────────────────────────────────────────────────────────
function typingInForm(e) {
  const t = e.target;
  return t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA');
}

window.addEventListener('keydown', e => {
  if (typingInForm(e)) return;
  if (e.code.startsWith('Arrow')) e.preventDefault();
  keys.add(e.code);
  if (!e.repeat) {
    const key = e.key.toLowerCase();
    if (key === 'p') takeSnap();
    if (key === 'r') resetLocation();
    if (key === 'escape') animate = false;
  }
  requestFrame();
});
window.addEventListener('keyup', e => { keys.delete(e.code); requestFrame(); });
window.addEventListener('blur', () => keys.clear());

// ─── Orbit ───────────────────────────────────────────────────────────────────
// Same start and formula as the renderer: z0 = c, z -> iterate(z).
function showOrbitAt(x, y) {
  const [cx, cy] = screenToComplex(x, y);
  orbitPoints = [];
  let a = cx, b = cy;
  orbitPoints.push([a, b]);
  for (let i = 0; i < 500; i++) {
    [a, b] = iterate(currentFormula, a, b, cx, cy);
    orbitPoints.push([a, b]);
    if (a * a + b * b > LIMIT * LIMIT) break;
  }
  showOrbit = true;
  requestFrame();
}

// ─── Panel actions (called from index.html / controls.js) ────────────────────
function setFormula(name) {
  currentFormula = name;
  rebuildGallery();
  requestFrame();
}

function setPalette(name) {
  currentColor = name;
  renderer.setPalette(PALETTES[name] || PALETTES.original);
  requestFrame();
}

function resetLocation() {
  // Zoom out in place; no `iteration`, so iterations go back to automatic.
  setActualLocation({ centerX: view.cx, centerY: view.cy, zoom: 0.8 });
}

function setActualLocation(loc) {
  animFrom = { ...getLocation(), iterFactor: ITER_FACTOR };
  animProgress = 0;
  target = { ...loc, iterFactor: iterFactorFor(loc) };
  animate = true;
  requestFrame();
}

function setLocation() {
  view.cx = -0.5; view.cy = 0; view.zoom = 1; ITER_FACTOR = 1;
  const loc = locations.find(l => l.name === gallery.value);
  if (loc) setActualLocation(loc);
  requestFrame();
}

function getLocation() {
  // `iteration` is the count actually used now, so saved spots record something meaningful.
  return { zoom: view.zoom, centerX: view.cx, centerY: view.cy, iteration: Math.round(getIterations()) };
}

function takeSnap() {
  snapRequested = true;
  requestFrame();
}

// Called right after drawing, while the WebGL drawing buffer still holds the frame.
function saveSnapshot() {
  canvas.toBlob(blob => {
    if (!blob) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'mandelbrot.png';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }, 'image/png');
}

init();
