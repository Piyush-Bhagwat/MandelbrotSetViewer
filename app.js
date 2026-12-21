// app.js
// View state, render scheduling, input (mouse, touch, keyboard), fly-to animation and
// the overlay (orbits, joystick). Rendering itself is in renderer.js.
// Motion constants were tuned per frame at 60 fps; they are scaled by `k = dt / 16.67`
// so speed no longer depends on the frame rate.

// ─── State ───────────────────────────────────────────────────────────────────
// Centre is BigInt fixed point (bigfixed.js) so deep zooms keep every digit; zoom is a double.
const view = { cx: fx(-0.5), cy: 0n, zoom: 1 };
let currentColor = 'space';      // default colour mode

// Multiplier on the automatic iteration count. 1 = automatic.
// A preset whose saved `iteration` is higher than automatic raises it (never lowers it).
let ITER_FACTOR = 1;

const MIN_ZOOM = 0.6;            // max zoom depends on the formula: maxZoomFor() in renderer.js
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
let orbitEscaped = false;

let julia = null;               // JuliaPreview (julia.js); its GPU context exists only while on
let mouseInside = false;        // a mouse is hovering the fractal (else the Julia c is the centre)
let lastJuliaText = '';

let showNames = localStorage.getItem('names') !== '0'; // names of gallery/saved spots on screen
let labelBoxes = [];            // where names were drawn this frame: {x0, y0, x1, y1, loc}
const locPoints = new WeakMap(); // location -> {cx, cy} as BigInt (parsed once)

// Living colours: the palette flows slowly along the escape counts (renderer.flowPhase), so the
// picture moves without the geometry changing. Only the display pass reruns, ~30 times a second.
const FLOW_RATE = 0.06;         // palette lengths per second at ×1
let flowOn = localStorage.getItem('flow') === '1';
let FLOW_SPEED = Math.min(4, Math.max(0.25, +localStorage.getItem('flowSpeed') || 1)); // ×0.25–×4
let flowTimer = null;           // the next idle flow frame
let dreamOn = localStorage.getItem('dream') === '1'; // Dream style (renderer.dream): glow, hue drift, vignette

let ANIM_SPEED = Math.min(1, Math.max(0.01, +localStorage.getItem('animSpeed') || 1)); // 0.01–1: slows fly-to, eased zoom, glides

let panAnim = null;             // click-to-centre: {cx, cy} target centre (BigInt), eased
let lastClick = null;           // {cx, cy, t}: the last click/tap target, for double-click/tap

let flight = null;              // fly-to in progress (see makeFlight)
let animPaused = false;         // fly-to / eased zoom / glide frozen (Pause button, Space)
let zoomAnim = null;            // smooth zoom in progress: {x, y, left (log of the zoom still to do)}
let scrollMode = localStorage.getItem('scrollMode') || 'auto'; // wheel: 'auto' | 'zoom' | 'pan'
const wheelGesture = { last: 0, trackpad: false };
let lastTap = null;             // last touch tap, for double-tap zoom
let lastHash = '';

// Render scheduling
let renderer = null;
let moveBudget = 1e8;           // pixel-iterations (× mode cost) per frame while moving (adapted)
let workBudget = 3e7;           // pixel-iterations per frame for full-resolution jobs (adapted)
let lastViewChange = -Infinity;
let lastViewSig = '';
let lastRenderMs = null;
let timingJob = null;            // finished full-res job whose time is taken at the next frame
let didWorkLastFrame = false;
let posterBusy = false;         // a poster is rendering: the frame loop stands still

let frameScheduled = false;
let lastFrameTime = 0;

const canvas = document.getElementById('view');
const overlay = document.getElementById('overlay');
const octx = overlay.getContext('2d');
const divZoom = document.getElementById('div-zoom');
const divIter = document.getElementById('div-iter');
const divRender = document.getElementById('div-render');
const divPos = document.getElementById('div-pos');
const progressBar = document.getElementById('progress');
const detailInput = document.getElementById('detail');
const detailLabel = document.getElementById('detail-val');

// ─── Helpers ─────────────────────────────────────────────────────────────────
const cssW = () => canvas.clientWidth;
const cssH = () => canvas.clientHeight;
const scale = () => 4 / (cssW() * view.zoom);   // complex units per CSS px
const clampZoom = z => Math.min(Math.max(z, MIN_ZOOM), maxZoomFor(currentFormula));

// Offset of a screen point from the view centre, in complex units (a small double).
function screenOffset(x, y) {
  const s = scale();
  return [(x - cssW() / 2) * s, (y - cssH() / 2) * s];
}

// Move the view centre by (dx, dy) complex units.
function panBy(dx, dy) {
  view.cx += fx(dx);
  view.cy += fx(dy);
}

// Zoom by `factor` keeping the complex point under (x, y) fixed on screen.
function zoomAt(x, y, factor) {
  const [ox, oy] = screenOffset(x, y);
  view.zoom = clampZoom(view.zoom * factor);
  const [nx, ny] = screenOffset(x, y);
  panBy(ox - nx, oy - ny);
  requestFrame();
}

function autoIterations(zoom) {
  return 200 + Math.log10(zoom) * 170;
}

function getIterations() {
  return autoIterations(view.zoom) * ITER_FACTOR;
}

// Iteration multiplier (the Detail slider) for a saved location. Spots saved since
// 2026-12-20 store it as `detail` and get exactly that back. Older spots and the built-ins
// only have `iteration`: it is honoured only when higher than automatic, and scales with zoom
// afterwards so there is no sudden jump.
const DETAIL_MIN = 0.5, DETAIL_MAX = 8;   // the Detail slider's range (2^-1 .. 2^3)
function iterFactorFor(loc) {
  if (loc && Number(loc.detail) > 0) return Math.min(DETAIL_MAX, Math.max(DETAIL_MIN, Number(loc.detail)));
  if (!loc || !loc.iteration || !loc.zoom) return 1;
  return Math.max(1, loc.iteration / autoIterations(loc.zoom));
}

function lerp(a, b, t) { return a + (b - a) * t; }
function easeInOut(t) { return 0.5 - 0.5 * Math.cos(Math.PI * t); }

// Zoom smoothly by `factor` around screen point (x, y) (eased over ~0.3 s). Repeated calls add up.
function smoothZoom(x, y, factor) {
  stopFlight();
  zoomAnim = { x, y, left: (zoomAnim ? zoomAnim.left : 0) + Math.log(factor) };
  requestFrame();
}

// Any user zoom/pan/drag stops a fly-to, and with it auto explore.
function stopFlight() { flight = null; stopExplore(); stopJourney(); }

// ─── Pause / resume ──────────────────────────────────────────────────────────
function animationRunning() { return !!(flight || zoomAnim || panAnim || explore || journey); }

function togglePause(on) {
  if (!animationRunning()) { animPaused = false; updateFlightBar(); return; }
  animPaused = typeof on === 'boolean' ? on : !animPaused;
  updateFlightBar();
  requestFrame();
}

// Stop button / Esc: end the fly-to (and any eased motion) where it is now.
function stopAnimations() {
  stopFlight();
  zoomAnim = null;
  panAnim = null;
  animPaused = false;
  updateFlightBar();
  requestFrame();
}

// Pause/Stop sit in the bottom dock while a fly-to, Auto explore or the journey runs. The dock
// says which one (data-active: explore | journey | fly) so the buttons sit next to it.
let flightBarState = '';
function updateFlightBar() {
  if (!animationRunning()) animPaused = false;
  const kind = explore ? 'explore' : journey ? 'journey' : flight ? 'fly' : '';
  const state = kind && kind + (animPaused ? '-paused' : '');
  if (state === flightBarState) return;
  flightBarState = state;
  const dock = document.getElementById('dock');
  dock.dataset.active = kind;
  dock.classList.toggle('paused', animPaused);
  document.getElementById('flightBar').classList.toggle('show', !!kind);
  const btn = document.getElementById('pauseBtn');
  btn.innerHTML = `<svg class="ic"><use href="#i-${animPaused ? 'resume' : 'pause'}"/></svg>`;
  btn.title = animPaused ? 'Resume (Space)' : 'Pause (Space)';
  btn.setAttribute('aria-label', animPaused ? 'Resume' : 'Pause');
}

// ─── Auto explore ────────────────────────────────────────────────────────────
// Once the view is sharp, look at it for a moment, then fly slowly to one of the most
// detailed places near the middle: a pixel among the highest escape counts (those sit right
// next to the set, where the detail is), 8–48× deeper. Back out when the view is mostly
// inside the set, start over from home when it gets too deep. Any drag/zoom/Esc stops it.
const EXPLORE_SPEED = 0.35;     // explore flights run at this × the Animation slider
const EXPLORE_DWELL = 2500;     // ms to look at each place once it is sharp (÷ Animation speed)
let explore = null;             // {readyAt, hops} while exploring

function toggleExplore(on) {
  on = typeof on === 'boolean' ? on : !explore;
  if (on === !!explore) return;
  if (on) stopJourney();
  explore = on ? { readyAt: 0, hops: 0 } : null;
  if (on) { animPaused = false; toast('Auto explore · Space pauses · Esc or a drag stops', 3000); }
  document.getElementById('exploreBtn').classList.toggle('on', on);
  updateFlightBar();
  requestFrame();
}

function stopExplore() { if (explore) toggleExplore(false); }

// Called every frame while exploring.
function updateExplore(now, moving) {
  if (!explore) return;
  if (flight || zoomAnim || panAnim || animPaused || moving || renderer.busy || renderer.waitingForReference) {
    if (flight) explore.readyAt = 0;
    return;
  }
  const f = renderer.front;
  if (!f || f.moving) return;
  if (!explore.readyAt) {
    const wait = EXPLORE_DWELL / Math.max(ANIM_SPEED, 0.25);
    explore.readyAt = now + wait;
    setTimeout(requestFrame, wait + 20);
    return;
  }
  if (now < explore.readyAt) return;
  explore.readyAt = 0;
  exploreNext(f);
}

function exploreFly(cx, cy, zoom) {
  setActualLocation({ centerX: cx, centerY: cy, zoom });
  flight.to.iterFactor = ITER_FACTOR;   // keep the Detail setting
  flight.speed = EXPLORE_SPEED;
  explore.hops++;
}

function exploreNext(f) {
  const maxZ = maxZoomFor(currentFormula);
  if (view.zoom > maxZ / 30 || explore.hops >= 60) {          // deep enough: start over
    explore.hops = 0;
    exploreFly(fx(-0.5), 0n, 1);
    return;
  }
  const backOut = () => exploreFly(view.cx, view.cy, Math.max(0.8, view.zoom / (20 + Math.random() * 40)));
  if (renderer.insideFraction > 0.85) { backOut(); return; }
  const { buf, w, h } = renderer._sample(f, 160);              // row 0 = top of the screen
  const cand = [];
  for (let y = Math.floor(h * 0.15); y < h * 0.85; y++) {
    for (let x = Math.floor(w * 0.15); x < w * 0.85; x++) {
      const raw = buf[(y * w + x) * 4];
      if (raw) cand.push(raw, x, y);
    }
  }
  if (cand.length < 60) { backOut(); return; }
  const idx = [];
  for (let i = 0; i < cand.length; i += 3) idx.push(i);
  idx.sort((a, b) => cand[b] - cand[a]);
  // Empty space: all counts within ~2 iterations, nothing to zoom into.
  if (cand[idx[0]] - cand[idx[idx.length - 1]] < 512) { backOut(); return; }
  const top = idx.slice(0, Math.max(5, Math.floor(idx.length * 0.02)));
  const pick = top[Math.floor(Math.random() * top.length)];
  const [ox, oy] = screenOffset((cand[pick + 1] + 0.5) / w * cssW(), (cand[pick + 2] + 0.5) / h * cssH());
  exploreFly(view.cx + fx(ox), view.cy + fx(oy), Math.min(maxZ, view.zoom * (8 + Math.random() * 40)));
}

// ─── Infinite journey ────────────────────────────────────────────────────────
// A continuous, cinematic zoom with no stops: the view zooms at a steady rate and the centre
// steers smoothly towards a target, a detailed point (high escape count) picked from the last
// frame. Every ~6× of zoom, or when the target turns out to be inside the set, a new target is
// picked near the old one, so the path stays continuous. When the view fills with the inside
// of the set or flat empty space it pulls back and dives elsewhere; near the depth limit it
// fades to black and starts again from the overview.
//
// Rendering: "keyframes". Each is a full view at the current position in the fast mode,
// rendered a few rows per frame (moveBudget) and never restarted while the view moves; the
// display pass stretches the last finished keyframe to the current view. The zoom rate is
// limited so a keyframe is magnified at most ~1.35× before the next one is ready: deep (slow)
// views zoom more slowly and stay sharp. Any drag, wheel, zoom key or Esc stops it.
const JOURNEY_RATE = Math.LN2 / 4;      // log-zoom per second at ×1 Animation speed (×2 every 4 s)
const JOURNEY_MAX_MAG = Math.log(1.35); // most a keyframe may be magnified before the next is ready
const JOURNEY_STEER = 0.55;             // per second: share of the way to the target
const JOURNEY_RETARGET = 6;             // pick a new target every this much deeper
let journey = null;

function toggleJourney(on) {
  on = typeof on === 'boolean' ? on : !journey;
  if (on === !!journey) return;
  if (on) {
    stopExplore();
    flight = null; zoomAnim = null; panAnim = null; animPaused = false;
    journey = {
      mode: 'dive', rate: 0, target: null, pickZoom: view.zoom, picks: 0,
      res: 1, kfAvg: 400, kfN: 0, kfStart: 0, outTo: 0, fadeAt: 0,
    };
    toast('Infinite journey · Space pauses · Esc or a drag stops', 3000);
  } else {
    journey = null;
    setVeil(false);
  }
  document.getElementById('journeyBtn').classList.toggle('on', on);
  updateFlightBar();
  requestFrame();
}

function stopJourney() { if (journey) toggleJourney(false); }

// Black veil for the restart (CSS transition on opacity).
function setVeil(on) { document.getElementById('veil').classList.toggle('show', on); }

// Called every frame before the view is used; moves the view. Returns true while moving.
function updateJourney(now, dt) {
  const J = journey;
  if (!J || animPaused) return false;
  const s = dt / 1000;
  const base = JOURNEY_RATE * ANIM_SPEED;
  let want;
  if (J.mode === 'out') {
    want = -base * 5;                                   // pull back quickly (×2 in ~0.8 s at ×1)
    if (view.zoom <= J.outTo) { J.mode = 'dive'; J.target = null; J.pickZoom = view.zoom; }
  } else if (J.mode === 'fade') {
    want = J.rate;                                      // keep drifting while it goes dark
    if (now >= J.fadeAt) {                              // dark: start over from the overview
      view.cx = fx(-0.5); view.cy = 0n; view.zoom = 1;
      renderer.cancelJob();                             // a keyframe of the deep view
      J.mode = 'dive'; J.target = null; J.pickZoom = 1; J.rate = 0; want = 0;
      setTimeout(() => setVeil(false), 250);
    }
  } else {
    // Sharpness first: limited by how long keyframes take; stand still while a reference
    // orbit is computed (the screen would only show a stretched old frame).
    want = Math.min(base, JOURNEY_MAX_MAG / (2 * J.kfAvg / 1000));
    if (renderer.waitingForReference) want = 0;
    if (!J.target) want *= 0.4;
    if (view.zoom > maxZoomFor(currentFormula) / 30) {  // near the depth limit: fade and restart
      J.mode = 'fade'; J.fadeAt = now + 1400;
      setVeil(true);
    }
  }
  J.rate += (want - J.rate) * Math.min(1, s / 0.8);
  view.zoom = clampZoom(view.zoom * Math.exp(J.rate * s));

  // Steer: close a share of the distance to the target each second, at most 0.3 view widths/s.
  if (J.target && J.mode === 'dive') {
    const width = 4 / view.zoom;
    let dx = fxNum(J.target.cx - view.cx), dy = fxNum(J.target.cy - view.cy);
    const k = 1 - Math.exp(-JOURNEY_STEER * s);
    dx *= k; dy *= k;
    const lim = 0.3 * width * s, len = Math.hypot(dx, dy);
    if (len > lim) { dx *= lim / len; dy *= lim / len; }
    view.cx += fx(dx); view.cy += fx(dy);
  }
  return true;
}

// A keyframe finished: time it, adapt its resolution, check the view and the target.
function journeyKeyframeDone(now) {
  const J = journey;
  const ms = now - J.kfStart;
  J.kfAvg += (ms - J.kfAvg) * 0.3;
  if (J.kfAvg > 1200) J.res = Math.max(0.5, Math.round((J.res - 0.1) * 20) / 20);
  else if (J.kfAvg < 450 && J.res < 1) J.res = Math.min(1, Math.round((J.res + 0.05) * 20) / 20);
  if (J.mode !== 'dive') return;

  const f = renderer.front;
  const { buf, w, h } = renderer._sample(f, 160);      // row 0 = top of the screen
  let inside = 0, lo = Infinity, hi = 0;
  const cand = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const raw = buf[(y * w + x) * 4];
      if (!raw) { inside++; continue; }
      if (raw < lo) lo = raw;
      if (raw > hi) hi = raw;
      if (y >= h * 0.15 && y < h * 0.85 && x >= w * 0.15 && x < w * 0.85) cand.push(raw, x, y);
    }
  }
  // Dead end: mostly inside, or flat empty space (counts within 2 iterations): pull back.
  if (inside > 0.7 * w * h || hi - lo < 512 || cand.length < 180) {
    J.mode = 'out'; J.target = null;
    J.outTo = Math.max(0.8, view.zoom / (15 + Math.random() * 25));
    return;
  }
  // Share of "inside" pixels in a (2r+1)² window: a good target sits next to the set, with
  // detail around it, not swallowed by it.
  const insideNear = (cx, cy, r) => {
    let n = 0, m = 0;
    for (let y = Math.max(0, cy - r); y <= Math.min(h - 1, cy + r); y++) {
      for (let x = Math.max(0, cx - r); x <= Math.min(w - 1, cx + r); x++, m++) if (!buf[(y * w + x) * 4]) n++;
    }
    return m ? n / m : 1;
  };
  // Where the target is on this keyframe; it is lost if it has left the screen or turned out
  // to lie in a mostly black area.
  const sc = 4 / (f.zoom * w);                             // complex units per sample px
  let tx = w / 2, ty = h / 2, targetOk = false;
  if (J.target) {
    tx = w / 2 + fxNum(J.target.cx - f.cx) / sc;
    ty = h / 2 + fxNum(J.target.cy - f.cy) / sc;
    const ix = Math.round(tx), iy = Math.round(ty);
    targetOk = ix >= 0 && iy >= 0 && ix < w && iy < h && insideNear(ix, iy, 2) < 0.6;
  }
  if (targetOk && view.zoom < J.pickZoom * JOURNEY_RETARGET) return;

  // New target: among the top 8 % of counts, those with open space around them; then the
  // ones nearest the old target (a continuous path), or any of them after a pull-back.
  const idx = [];
  for (let i = 0; i < cand.length; i += 3) idx.push(i);
  idx.sort((a, b) => cand[b] - cand[a]);
  let top = idx.slice(0, Math.max(8, Math.floor(idx.length * 0.08)));
  // (Both close by and wider: the smooth edge of a big black bulb is half inside at any scale
  // and dull to fly along; filaments and small copies of the set are mostly open.)
  const open = top.filter(i => insideNear(cand[i + 1], cand[i + 2], 4) < 0.3 && insideNear(cand[i + 1], cand[i + 2], 12) < 0.35);
  if (open.length >= 3) top = open;
  if (J.target) {
    top.sort((a, b) => Math.hypot(cand[a + 1] - tx, cand[a + 2] - ty) - Math.hypot(cand[b + 1] - tx, cand[b + 2] - ty));
    top = top.slice(0, Math.max(3, Math.ceil(top.length / 4)));
  }
  const pick = top[Math.floor(Math.random() * top.length)];
  const ox = (cand[pick + 1] + 0.5 - w / 2) * sc, oy = (cand[pick + 2] + 0.5 - h / 2) * sc;
  J.target = { cx: f.cx + fx(ox), cy: f.cy + fx(oy) };
  J.pickZoom = view.zoom;
  J.picks++;
}

// ─── Fly-to: smooth and efficient zooming and panning ───────────────────────
// van Wijk & Nuij (2003): the optimal path in (centre, log width) space. It zooms out just
// enough to see both ends, then in, at constant perceived speed. u = distance travelled,
// w = view width, s = path length; rho = 1.4 balances panning against zooming.
// Near the target (deep zoom) the path is evaluated backwards from the target, so the centre
// keeps full precision even 30 orders of magnitude down.
const RHO = 1.4;

function makeFlight(from, to) {
  const dx = fxNum(to.cx - from.cx), dy = fxNum(to.cy - from.cy);
  const u1 = Math.hypot(dx, dy);
  const w0 = 4 / from.zoom, w1 = 4 / to.zoom;
  const f = { from, to, w0, w1, u1, time: 0 };
  if (u1 < 1e-9 * Math.min(w0, w1)) {
    f.pure = true;                                        // only zoom
    f.S = Math.abs(Math.log(w1 / w0)) / RHO;
  } else {
    const r2 = RHO * RHO, r4 = r2 * r2;
    const b0 = (w1 * w1 - w0 * w0 + r4 * u1 * u1) / (2 * w0 * r2 * u1);
    const b1 = (w1 * w1 - w0 * w0 - r4 * u1 * u1) / (2 * w1 * r2 * u1);
    f.r0 = -Math.asinh(b0);                               // = ln(-b + sqrt(b^2 + 1)), stable
    f.r1 = -Math.asinh(b1);
    f.S = (f.r1 - f.r0) / RHO;
  }
  // Duration grows with the path length (constant perceived speed), within limits.
  f.duration = Math.min(9000, Math.max(700, 500 + f.S * 230)); // at ×1; stepFlight scales the clock
  return f;
}

// Position on the path at path length s: {zoom, fracFrom (0..1 from the start), fracTo}.
function flightAt(f, s) {
  if (f.pure) {
    const e = f.S > 0 ? s / f.S : 1;
    return { w: f.w0 * Math.pow(f.w1 / f.w0, e), along: e };
  }
  const { w0, w1, u1, r0, r1 } = f;
  const r2 = RHO * RHO;
  if (s < f.S / 2) {
    const a = RHO * s + r0;
    return { w: w0 * Math.cosh(r0) / Math.cosh(a), along: w0 / r2 * (Math.cosh(r0) * Math.tanh(a) - Math.sinh(r0)) / u1 };
  }
  const sb = f.S - s;                                     // backwards from the target
  const a = RHO * sb - r1;
  return { w: w1 * Math.cosh(r1) / Math.cosh(a), back: w1 / r2 * (Math.cosh(r1) * Math.tanh(a) + Math.sinh(r1)) / u1 };
}

function stepFlight(dt) {
  const f = flight;
  f.time += dt * ANIM_SPEED * (f.speed || 1); // read every frame: the slider acts on a running flight
  const p = Math.min(1, f.time / f.duration);
  const e = easeInOut(p);
  const at = flightAt(f, e * f.S);
  view.zoom = clampZoom(4 / at.w);
  if (at.back !== undefined) {
    view.cx = fxLerp(f.to.cx, f.from.cx, at.back);
    view.cy = fxLerp(f.to.cy, f.from.cy, at.back);
  } else {
    view.cx = fxLerp(f.from.cx, f.to.cx, at.along);
    view.cy = fxLerp(f.from.cy, f.to.cy, at.along);
  }
  ITER_FACTOR = lerp(f.from.iterFactor, f.to.iterFactor, e);
  if (p >= 1) {
    view.cx = f.to.cx; view.cy = f.to.cy;
    view.zoom = clampZoom(f.to.zoom);
    ITER_FACTOR = f.to.iterFactor;
    flight = null;
  }
}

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
  renderer.dpr = DPR;
  renderer.setPalette(PALETTES[currentColor]);
  renderer.stars = STARRY.has(currentColor);
  document.getElementById('colorSelect').value = currentColor; // browsers may restore an old choice
  renderer.onChange = requestFrame;
  document.getElementById('namesToggle').checked = showNames;
  const b = localStorage.getItem('brightness');
  if (b !== null) renderer.brightness = +b;
  document.getElementById('brightness').value = renderer.brightness;
  document.getElementById('scrollMode').value = scrollMode;
  document.getElementById('animSpeed').value = Math.log10(ANIM_SPEED);
  document.getElementById('flowSpeed').value = Math.log2(FLOW_SPEED);
  setFlowSpeed(Math.log2(FLOW_SPEED));
  toggleFlow(flowOn);
  toggleDream(dreamOn);
  setAnimSpeed(Math.log10(ANIM_SPEED));
  readHash(false);
  setTimeout(() => renderer.warmUp(currentFormula), 500);
  julia = new JuliaPreview(document.getElementById('julia'));
  if (localStorage.getItem('julia') === '1') toggleJulia(true);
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
  if (posterBusy) return;         // the GPU is busy with poster tiles; the screen keeps its frame
  const dt = lastFrameTime ? Math.min(now - lastFrameTime, 100) : 16.667;
  lastFrameTime = now;
  const k = dt / 16.667;

  // GPU work is asynchronous: a job's real time is known once the next frame starts.
  if (timingJob) {
    lastRenderMs = now - timingJob.started;
    // A deep frame that is (almost) all "inside" usually just needs more iterations.
    if (renderer.insideFraction > 0.98 && timingJob.zoom > 1e4 && !hintShownFor(timingJob.zoom)) {
      toast('All black? Raise "Detail" in the panel for more iterations', 4000);
    }
    timingJob = null;
  }

  let active = updateMotion(k, dt);
  if (updateJourney(now, dt)) active = true;
  if (flowOn) renderer.flowPhase = (renderer.flowPhase + dt / 1000 * FLOW_RATE * FLOW_SPEED) % 2;
  if (dreamOn) renderer.dreamTime = (renderer.dreamTime + dt / 1000) % 1e4;
  // Ripples (palettes that don't wrap) fade in and out over ~0.8 s.
  const ampTo = flowOn ? 1 : 0;
  if (renderer.flowAmp !== ampTo) {
    renderer.flowAmp = ampTo > renderer.flowAmp ? Math.min(1, renderer.flowAmp + dt / 800) : Math.max(0, renderer.flowAmp - dt / 800);
    active = true;
  }

  // Detect any change of what should be on screen.
  const maxIter = Math.round(getIterations());
  const sig = `${view.cx},${view.cy},${view.zoom},${currentFormula},${maxIter},${renderer.W}x${renderer.H}`;
  if (sig !== lastViewSig) { lastViewSig = sig; lastViewChange = now; }
  const moving = now - lastViewChange < MOVE_HOLD_MS;

  // Adapt the amount of GPU work to the frame time it caused.
  if (didWorkLastFrame && !renderer.waitingForReference) {
    // GPU time shows up a frame or two late, so raise slowly and cut in proportion to the overshoot.
    if (dt > 28) {
      const cut = Math.max(0.4, 20 / dt);
      if (moving) moveBudget = Math.max(2e6, moveBudget * cut); else workBudget = Math.max(1e5, workBudget * cut);
    } else if (dt < 20) {
      if (moving) moveBudget = Math.min(1e11, moveBudget * 1.02); else workBudget = Math.min(1e11, workBudget * 1.15);
    }
  }

  // Start a job if the wanted frame is neither on screen nor being rendered.
  // While moving, the resolution follows from the budget and this view's cost per pixel,
  // so it drops at once when the zoom gets deeper (more iterations, costlier mode).
  let res = 1;
  if (moving) {
    const perPixel = renderer.estimatedIters(maxIter) * renderer.costFor(view.zoom, currentFormula, true);
    res = Math.min(1, Math.max(0.12, Math.sqrt(moveBudget / (renderer.W * renderer.H * perPixel))));
    res = Math.round(res * 50) / 50;
  }
  const key = `${sig}@${res}${moving ? 'm' : ''}`;
  // Infinite journey: keyframes at the current view, each finished before the next starts.
  const keyframes = !!journey && !animPaused;
  if (keyframes) {
    if (!renderer.job) {
      renderer.startJob(view, { res: journey.res, maxIter, formula: currentFormula, key: 'journey:' + ++journey.kfN, moving: true });
      journey.kfStart = now;
    }
  } else if (key !== renderer.frontKey && key !== renderer.jobKey) {
    renderer.startJob(view, { res, maxIter, formula: currentFormula, key, moving });
  }

  didWorkLastFrame = renderer.busy;
  if (renderer.busy) {
    // While moving, finish the (small) job now so every frame shows the current view.
    // Otherwise render as many rows as the budget allows (cost estimate from the last frame's counts).
    const j = renderer.job;
    const rows = (keyframes ? moveBudget : workBudget) / (j.tw * renderer.estimatedIters(j.maxIter) * j.cost);
    const done = renderer.work(moving && !keyframes ? Infinity : rows);
    if (done && keyframes) journeyKeyframeDone(now);
    if (done && !renderer.front.moving) { timingJob = renderer.front; requestFrame(); }
  }

  renderer.draw(view);
  drawOverlay();
  updateStats(maxIter);
  updateProgress(now);
  updateFlightBar();
  updateExplore(now, moving);
  updateJulia();
  if (typeof updateHud === 'function') updateHud(now);
  if (!active && !moving) writeHash();

  if (active || moving || renderer.busy || renderer.colourEasing) requestFrame();
  else if (flowOn || dreamOn) {
    // Only the colours move: ~30 frames a second is smooth enough and spares the battery.
    if (!flowTimer) flowTimer = setTimeout(() => { flowTimer = null; requestFrame(); }, 30);
  } else lastFrameTime = 0;
}

// Keyboard (joystick zoom, centre zoom, panning), inertia, smooth zoom and the fly-to.
// Returns true while something is still moving.
function updateMotion(k, dt) {
  const shift = keys.has('ShiftLeft') || keys.has('ShiftRight');
  const zIn = keys.has('KeyW'), zOut = keys.has('KeyS');
  const s = scale();

  // ── W/S: zoom while the mouse steers like a joystick ──
  if ((zIn || zOut) && !joystickOrigin) joystickOrigin = { x: mouse.x, y: mouse.y };
  if (!zIn && !zOut) joystickOrigin = null;

  if (zIn) vzoom = shift ? 1.01 : 1.005;
  if (zOut) vzoom = shift ? 0.95 : 0.995;
  if (zIn || zOut) {
    view.zoom = clampZoom(view.zoom * Math.pow(vzoom, k));
  } else if (vzoom !== 0) {
    // decay zoom inertia towards 1 (= no zoom)
    vzoom = 1 + (vzoom - 1) * Math.pow(0.95, k);
    if (Math.abs(vzoom - 1) < 0.0001) vzoom = 0;
    else view.zoom = clampZoom(view.zoom * Math.pow(vzoom, k));
  }

  if (joystickOrigin) {
    const dx = (mouse.x - joystickOrigin.x) / (cssW() * 0.5);
    const dy = (mouse.y - joystickOrigin.y) / (cssH() * 0.5);
    panBy(dx * 15 * s * k, dy * 15 * s * k);
  }

  // ── + / -: zoom at the centre (keyboard only) ──
  const cIn = keys.has('Equal') || keys.has('NumpadAdd');
  const cOut = keys.has('Minus') || keys.has('NumpadSubtract');
  if (cIn !== cOut) zoomAt(cssW() / 2, cssH() / 2, Math.exp((cIn ? 1 : -1) * (shift ? 0.05 : 0.022) * k));

  // ── Arrows and A/D: pan, with a short glide after release ──
  const left = keys.has('ArrowLeft') || keys.has('KeyA');
  const right = keys.has('ArrowRight') || keys.has('KeyD');
  const up = keys.has('ArrowUp'), down = keys.has('ArrowDown');
  const panning = left || right || up || down;
  if (panning) {
    const sp = CAMERA_SPEED * (shift ? 2.5 : 1);
    vx = left === right ? vx * 0.8 : left ? sp : -sp;
    vy = up === down ? vy * 0.8 : up ? sp : -sp;
    inertialMove = true;
  }

  // ── Inertia (fling after a drag, glide after keys) ──
  if (inertialMove && pointers.size === 0) {
    panBy(-vx * s * k, -vy * s * k);
    if (!panning) {
      const decay = Math.pow(0.9, k);
      vx *= decay;
      vy *= decay;
      if (Math.abs(vx) < 0.3 && Math.abs(vy) < 0.3) { inertialMove = false; vx = 0; vy = 0; }
    }
  }

  // ── Smooth zoom (wheel, double-click/tap, buttons) ──
  if (zoomAnim && !animPaused) {
    const step = zoomAnim.left * (1 - Math.exp(-dt * ANIM_SPEED / 80));
    zoomAnim.left -= step;
    zoomAt(zoomAnim.x, zoomAnim.y, Math.exp(step));
    if (Math.abs(zoomAnim.left) < 0.002) {
      zoomAt(zoomAnim.x, zoomAnim.y, Math.exp(zoomAnim.left));
      zoomAnim = null;
    }
  }

  // ── Click-to-centre: glide the centre to the clicked point ──
  if (panAnim && !animPaused) {
    const a = 1 - Math.exp(-dt * ANIM_SPEED / 110);
    const dx = fxNum(panAnim.cx - view.cx), dy = fxNum(panAnim.cy - view.cy);
    if (Math.hypot(dx, dy) < 0.25 * s) {
      view.cx = panAnim.cx; view.cy = panAnim.cy;
      panAnim = null;
    } else {
      panBy(dx * a, dy * a);
    }
  }

  // ── Fly-to ──
  if (flight && !animPaused) stepFlight(dt);

  // While paused the animations don't count as activity: the frame loop goes idle (and the
  // paused view is finished at full resolution) until Resume.
  const animating = !animPaused && (!!flight || !!zoomAnim || !!panAnim);
  return zIn || zOut || vzoom !== 0 || inertialMove || animating || !!joystickOrigin ||
    panning || cIn || cOut;
}

// ─── Overlay & stats ─────────────────────────────────────────────────────────
function drawOverlay() {
  octx.setTransform(1, 0, 0, 1, 0, 0);
  octx.clearRect(0, 0, overlay.width, overlay.height);
  octx.setTransform(DPR, 0, 0, DPR, 0, 0);

  drawNames();
  if (showOrbit && orbitPoints.length) drawOrbit();

  // Julia preview on a touch screen (no hover): it shows the point at the centre, mark it.
  if (julia && julia.enabled && !mouseInside) {
    const x = cssW() / 2, y = cssH() / 2;
    octx.strokeStyle = 'rgba(255,255,255,0.85)';
    octx.lineWidth = 1.5;
    octx.beginPath();
    octx.moveTo(x - 9, y); octx.lineTo(x - 3, y); octx.moveTo(x + 3, y); octx.lineTo(x + 9, y);
    octx.moveTo(x, y - 9); octx.lineTo(x, y - 3); octx.moveTo(x, y + 3); octx.lineTo(x, y + 9);
    octx.stroke();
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

// ─── Names of gallery and saved spots ────────────────────────────────────────
// A spot's name is drawn at its exact coordinate while it is on screen and the zoom is
// between NAME_RANGE[0] decades shallower and NAME_RANGE[1] decades deeper than the spot's
// own zoom. Above the spot it fades in over the last half decade; past the spot it stays
// until 2× deeper, then fades out gradually and is gone at 100×. Where names would overlap, the spot whose zoom
// is closest to the current one wins. Clicking a name flies to the spot.
const NAME_RANGE = [4, 2];      // 10,000× shallower .. 100× deeper
const NAME_FADE_FROM = 0.3;     // past the spot: full until 2× deeper, then fading out gradually
const NAME_FONT = `600 12px ${getComputedStyle(document.documentElement).getPropertyValue('--font') || 'sans-serif'}`;

function locPoint(loc) {
  let p = locPoints.get(loc);
  if (!p) { p = { cx: fxParse(loc.centerX), cy: fxParse(loc.centerY) }; locPoints.set(loc, p); }
  return p;
}

function drawNames() {
  labelBoxes = [];
  if (!showNames) return;
  const s = scale(), W = cssW(), H = cssH();
  const shown = [];
  for (const loc of locations) {
    if ((loc.formula && loc.formula !== currentFormula) || !(loc.zoom > 0)) continue;
    const r = Math.log10(view.zoom / loc.zoom);
    if (r < -NAME_RANGE[0] || r > NAME_RANGE[1]) continue;
    const p = locPoint(loc);
    const x = W / 2 + fxNum(p.cx - view.cx) / s, y = H / 2 + fxNum(p.cy - view.cy) / s;
    if (x < -10 || y < -10 || x > W + 10 || y > H + 10) continue;
    const fadeIn = (r + NAME_RANGE[0]) / 0.5;                                   // far above: quick fade
    const fadeOut = (NAME_RANGE[1] - r) / (NAME_RANGE[1] - NAME_FADE_FROM);     // zoomed past: slow fade
    const alpha = Math.min(1, fadeIn, fadeOut);
    if (alpha < 0.03) continue;
    shown.push({ loc, x, y, pri: Math.abs(r), alpha });
  }
  if (!shown.length) return;
  shown.sort((a, b) => a.pri - b.pri);
  octx.save();
  octx.font = NAME_FONT;
  octx.textBaseline = 'middle';
  for (const n of shown) {
    if (labelBoxes.length >= 12) break;
    const tw = octx.measureText(n.loc.name).width;
    const w = tw + 16, h = 20;
    let x0 = n.x + 8;
    if (x0 + w > W - 4) x0 = n.x - 8 - w;            // no room on the right: put it on the left
    const y0 = Math.min(Math.max(n.y - 24, 4), H - h - 4);
    const box = { x0: Math.min(x0, n.x - 5), y0: Math.min(y0, n.y - 5), x1: Math.max(x0 + w, n.x + 5), y1: Math.max(y0 + h, n.y + 5), loc: n.loc };
    if (labelBoxes.some(b => box.x0 < b.x1 + 4 && box.x1 > b.x0 - 4 && box.y0 < b.y1 + 4 && box.y1 > b.y0 - 4)) continue;
    labelBoxes.push(box);
    octx.globalAlpha = n.alpha;
    // leader from the point to the name
    octx.strokeStyle = 'rgba(255,255,255,0.55)';
    octx.lineWidth = 1;
    octx.beginPath();
    octx.moveTo(n.x, n.y);
    octx.lineTo(x0 + (x0 > n.x ? 0 : w), y0 + h / 2);
    octx.stroke();
    // the point itself
    octx.fillStyle = '#fff';
    octx.strokeStyle = 'rgba(0,0,0,0.6)';
    octx.lineWidth = 1.5;
    octx.beginPath();
    octx.arc(n.x, n.y, 3.5, 0, Math.PI * 2);
    octx.fill();
    octx.stroke();
    // name tag
    octx.fillStyle = 'rgba(12,14,28,0.72)';
    octx.strokeStyle = 'rgba(255,255,255,0.22)';
    octx.beginPath();
    octx.roundRect(x0, y0, w, h, 10);
    octx.fill();
    octx.stroke();
    octx.fillStyle = '#fff';
    octx.fillText(n.loc.name, x0 + 8, y0 + h / 2 + 0.5);
  }
  octx.restore();
}

function nameAt(x, y) {
  return labelBoxes.find(b => x >= b.x0 - 3 && x <= b.x1 + 3 && y >= b.y0 - 3 && y <= b.y1 + 3);
}

function toggleNames(on) {
  showNames = typeof on === 'boolean' ? on : !showNames;
  localStorage.setItem('names', showNames ? '1' : '0');
  document.getElementById('namesToggle').checked = showNames;
  requestFrame();
}

// Orbit of the Shift+clicked point: a line fading from bright (start) to dim (late steps),
// small dots, a ring at the start point c and a marker at the last point.
function drawOrbit() {
  const inv = 1 / scale();
  const vcx = fxNum(view.cx), vcy = fxNum(view.cy);
  const pts = orbitPoints.map(p => [cssW() / 2 + (p[0] - vcx) * inv, cssH() / 2 + (p[1] - vcy) * inv]);
  const n = pts.length;
  octx.save();
  octx.lineCap = 'round';
  octx.lineJoin = 'round';
  octx.shadowColor = 'rgba(0,0,0,0.7)';
  octx.shadowBlur = 4;
  for (let i = 1; i < n; i++) {
    const f = 1 - (i - 1) / Math.max(1, n - 1);           // 1 at the start, 0 at the end
    octx.strokeStyle = `hsla(${190 + 140 * (1 - f)}, 90%, 70%, ${0.35 + 0.6 * f})`;
    octx.lineWidth = 1 + 1.2 * f;
    octx.beginPath();
    octx.moveTo(pts[i - 1][0], pts[i - 1][1]);
    octx.lineTo(pts[i][0], pts[i][1]);
    octx.stroke();
  }
  octx.shadowBlur = 0;
  octx.fillStyle = 'rgba(255,255,255,0.85)';
  for (let i = 1; i < n - 1; i++) {
    octx.beginPath();
    octx.arc(pts[i][0], pts[i][1], 1.6, 0, Math.PI * 2);
    octx.fill();
  }
  // start point c: ring
  octx.strokeStyle = '#fff';
  octx.lineWidth = 2;
  octx.beginPath();
  octx.arc(pts[0][0], pts[0][1], 5, 0, Math.PI * 2);
  octx.stroke();
  // last point: filled, red if it escaped
  if (n > 1) {
    octx.fillStyle = orbitEscaped ? '#ff5d73' : '#8f86ff';
    octx.beginPath();
    octx.arc(pts[n - 1][0], pts[n - 1][1], 4, 0, Math.PI * 2);
    octx.fill();
  }
  octx.restore();
}

// Panel numbers. Written only when they change, and not at all while a dropdown is open:
// some browsers close an open <select> popup when the panel around it is re-laid out.
function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

function updateStats(maxIter) {
  if (document.activeElement && document.activeElement.tagName === 'SELECT') return;
  setText(divZoom, zoomText(view.zoom));
  if (document.activeElement !== detailInput) detailInput.value = Math.log2(ITER_FACTOR).toFixed(2);
  setText(detailLabel, '×' + ITER_FACTOR.toFixed(ITER_FACTOR < 10 ? 1 : 0));
  setText(divIter, String(maxIter));
  if (lastRenderMs !== null) setText(divRender, durationText(lastRenderMs));
  const digits = Math.min(fxDigitsFor(view.zoom) - 4, 40);
  setText(divPos, `${fxToString(view.cx, digits)}, ${fxToString(view.cy, digits)}`);
}

// Render time: "32.4 ms", "898 ms", "1.24 s", "2 min 5 s", "1 h 3 min".
function durationText(ms) {
  if (ms < 100) return ms.toFixed(1) + ' ms';
  if (ms < 1000) return Math.round(ms) + ' ms';
  const s = ms / 1000;
  if (s < 10) return s.toFixed(2) + ' s';
  if (s < 60) return s.toFixed(1) + ' s';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${Math.floor(s % 60)} s`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

// Zoom as "2.390 × 10²" (plain below 100).
const SUPERSCRIPT = { '-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };
function zoomText(z) {
  if (z < 100) return z.toPrecision(4);
  const [m, e] = z.toExponential(3).split('e');
  return `${m} × 10${String(+e).replace(/./g, c => SUPERSCRIPT[c] || c)}`;
}

// Thin bar at the top while a full-resolution frame takes a while (deep zooms).
function updateProgress(now) {
  const j = renderer.job;
  const show = j && !j.moving && now - j.started > 300;
  progressBar.classList.toggle('show', !!show);
  if (show) progressBar.style.transform = `scaleX(${Math.max(0.03, j.rowsDone / j.th)})`;
}

// ─── Shareable link (URL hash) ───────────────────────────────────────────────
function hashFor() {
  const loc = getLocation();
  // No '+' in the zoom ("1.2e+8"): URLSearchParams would read it as a space.
  let h = `f=${currentFormula}&z=${loc.zoom.toPrecision(6).replace('e+', 'e')}&x=${loc.centerX}&y=${loc.centerY}`;
  if (Math.abs(ITER_FACTOR - 1) > 0.01) h += `&d=${ITER_FACTOR.toFixed(2)}`;
  h += `&p=${currentColor}`;
  return '#' + h;
}

function writeHash() {
  if (document.activeElement && document.activeElement.tagName === 'SELECT') return; // see updateStats
  const h = hashFor();
  if (h === lastHash) return;
  lastHash = h;
  history.replaceState(null, '', h);
}

// Read a location from the URL hash. fly: animate there (link pasted while open) or jump (page load).
function readHash(fly) {
  if (location.hash === lastHash) return;
  const q = new URLSearchParams(location.hash.slice(1));
  if (q.has('spot')) { lastHash = location.hash; openSpotLink(q.get('spot')); return; } // spots.js
  if (!q.has('x') || !q.has('y') || !q.has('z')) return;
  const p = q.get('p');                                // the sharer's colours
  if (p && PALETTES[p] && p !== currentColor) setPalette(p);
  const f = q.get('f');
  if (f && FORMULA_IDS[f] !== undefined && f !== currentFormula) {
    document.getElementById('formulaSelect').value = f;
    setFormula(f);
  }
  const loc = { centerX: q.get('x'), centerY: q.get('y'), zoom: +q.get('z').replace(' ', '+') || 1 }; // old links: 'e+'
  const d = +q.get('d') || 1;
  try {
    if (fly) {
      setActualLocation(loc);
      flight.to.iterFactor = d;
    } else {
      view.cx = fxParse(loc.centerX); view.cy = fxParse(loc.centerY);
      view.zoom = clampZoom(loc.zoom); ITER_FACTOR = d;
    }
  } catch (e) { console.warn('Bad location in the link:', e.message); }
  requestFrame();
}
window.addEventListener('hashchange', () => readHash(true));

// ─── Pointer input (mouse, touch, pen) ───────────────────────────────────────
// One pointer pans, two pointers pinch-zoom and pan together. The gesture is anchored
// at its start, so the point under the fingers stays under the fingers.
const pointers = new Map();     // pointerId -> {x, y}
let clickCandidate = null;      // {id, x, y, t} of a press that may become a click
let lastTouchZoom = 0;          // time of the last double-tap zoom (browsers may add a dblclick)
let lastClickScreen = null;     // {x, y, t} of the last click, to recognise a double-click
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
  const [ox, oy] = screenOffset(c.cx, c.cy);
  gesture = { cx: view.cx, cy: view.cy, ox, oy, zoom: view.zoom, spread: c.spread, count: pointers.size };
  dragSamples = [];
}

function applyGesture() {
  const c = centroidAndSpread();
  if (gesture.count > 1 && gesture.spread > 0 && c.spread > 0) {
    view.zoom = clampZoom(gesture.zoom * c.spread / gesture.spread);
  }
  // Keep the point that was under the centroid at the start under the centroid now.
  const [nx, ny] = screenOffset(c.cx, c.cy);
  view.cx = gesture.cx + fx(gesture.ox - nx);
  view.cy = gesture.cy + fx(gesture.oy - ny);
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

  // Double tap (touch/pen): centre the tapped point and zoom in ×2.
  if (e.pointerType !== 'mouse' && pointers.size === 0) {
    const t = performance.now();
    if (lastTap && t - lastTap.t < 320 && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 40) {
      lastTap = null;
      lastTouchZoom = t;
      zoomOnClicked();
      return;
    }
    lastTap = { t, x: p.x, y: p.y };
  }

  try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* not an active pointer */ }
  pointers.set(e.pointerId, p);
  stopFlight();
  zoomAnim = null;
  panAnim = null;
  // A press that is released quickly without moving is a click (centres the point).
  clickCandidate = pointers.size === 1 ? { id: e.pointerId, x: p.x, y: p.y, t: performance.now() } : null;
  inertialMove = false;
  vx = 0; vy = 0;
  anchorGesture();
  requestFrame();
});

canvas.addEventListener('pointermove', e => {
  if (!pointers.has(e.pointerId)) return;
  const p = localPos(e);
  if (lastTap && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) > 40) lastTap = null;
  if (clickCandidate && Math.hypot(p.x - clickCandidate.x, p.y - clickCandidate.y) > 6) clickCandidate = null;
  pointers.set(e.pointerId, p);
  applyGesture();
});

function endPointer(e) {
  if (!pointers.has(e.pointerId)) return;
  const cc = clickCandidate;
  clickCandidate = null;
  if (e.type === 'pointerup' && cc && cc.id === e.pointerId && pointers.size === 1 &&
      performance.now() - cc.t < 350) {
    pointers.delete(e.pointerId);
    anchorGesture();
    // A click on a spot's name flies there.
    const hit = nameAt(cc.x, cc.y);
    if (hit) {
      lastClickScreen = null;
      setActualLocation(hit.loc);
      return;
    }
    // The second click of a double-click keeps the first click's point (the view has
    // already moved under the cursor); the dblclick event then zooms.
    const t = performance.now();
    const second = lastClickScreen && t - lastClickScreen.t < 450 &&
      Math.hypot(cc.x - lastClickScreen.x, cc.y - lastClickScreen.y) < 8;
    lastClickScreen = second ? null : { x: cc.x, y: cc.y, t };
    if (!second) centreOn(cc.x, cc.y);
    return;
  }
  const wasSingle = pointers.size === 1 && gesture && gesture.count === 1;
  pointers.delete(e.pointerId);
  if (pointers.size === 0 && wasSingle) {
    // Fling with the velocity of the last ~100 ms, unless the pointer had stopped.
    const t = performance.now();
    const last = dragSamples[dragSamples.length - 1];
    const first = dragSamples[0];
    if (last && first && t - last.t < 80 && last.t > first.t) {
      const per = 16.667 / Math.max(last.t - first.t, 16); // floor: events can arrive bunched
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
  if (julia && julia.enabled) updateJulia();
  const overName = !pointers.size && !!nameAt(p.x, p.y);
  if (overName !== (canvas.style.cursor === 'pointer')) canvas.style.cursor = overName ? 'pointer' : '';
});
canvas.addEventListener('pointerenter', e => {
  if (e.pointerType !== 'mouse') return;
  mouseInside = true;
  if (julia && julia.enabled) requestFrame();
});
canvas.addEventListener('pointerleave', e => {
  if (e.pointerType !== 'mouse') return;
  mouseInside = false;
  if (julia && julia.enabled) requestFrame();
});

// Mouse wheel zooms (smoothly). Trackpad: two-finger scroll pans, pinch (ctrlKey) zooms.
// A trackpad is recognised by small or fractional or sideways deltas; the panel's
// "Scroll" setting can force zoom or pan.
canvas.addEventListener('wheel', e => {
  e.preventDefault();
  const p = localPos(e);
  const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? cssH() : 1;
  const now = performance.now();
  if (now - wheelGesture.last > 250) wheelGesture.trackpad = false;   // a new gesture: decide again
  wheelGesture.last = now;
  if (e.deltaMode === 0 && (e.deltaX !== 0 || !Number.isInteger(e.deltaY) || Math.abs(e.deltaY) < 30)) {
    wheelGesture.trackpad = true;
  }
  stopFlight();
  if (e.ctrlKey) {                                    // trackpad pinch: already smooth, apply directly
    zoomAnim = null;
    zoomAt(p.x, p.y, Math.exp(-e.deltaY * unit * 0.01));
    return;
  }
  const pan = scrollMode === 'pan' || (scrollMode === 'auto' && wheelGesture.trackpad);
  if (pan) {
    const s = scale();
    inertialMove = false;
    panBy(e.deltaX * unit * s, e.deltaY * unit * s);
    requestFrame();
    return;
  }
  smoothZoom(p.x, p.y, Math.exp(-e.deltaY * unit * 0.0018));
}, { passive: false });

canvas.addEventListener('dblclick', () => {
  if (performance.now() - lastTouchZoom < 600) return; // touch double tap already handled
  zoomOnClicked();
});

canvas.addEventListener('contextmenu', e => { if (pointers.size) e.preventDefault(); });

// ─── Keyboard ────────────────────────────────────────────────────────────────
function typingInForm(e) {
  const t = e.target;
  return t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA');
}

window.addEventListener('keydown', e => {
  if (document.getElementById('posterModal').classList.contains('show')) {
    if (e.key === 'Escape') closePoster();             // cancels a running render too
    return;                                            // no view shortcuts behind the dialog
  }
  if (galleryIsOpen()) {
    if (e.key === 'Escape' && !closeSpotMenu()) closeGallery();
    return;
  }
  if (typingInForm(e)) return;
  if (e.code.startsWith('Arrow') || e.code === 'Space') e.preventDefault();
  if (e.ctrlKey || e.metaKey || e.altKey) return;   // leave browser shortcuts alone
  keys.add(e.code);
  if (!e.repeat) {
    const key = e.key.toLowerCase();
    if (hypnotic && (key === 'escape' || key === 'i')) { toggleHypnotic(false); return; }
    if (key === 'i') { toggleHypnotic(true); return; }
    if (key === 'p') takeSnap();
    if (key === 'r') resetLocation();
    if (key === 'h') toggleNav();
    if (key === 'f') toggleFullscreen();
    if (key === 'j') toggleJulia();
    if (key === 'n') toggleNames();
    if (key === 'e') { if (e.shiftKey) toggleJourney(); else toggleExplore(); }
    if (key === 'g') openGallery();
    if (key === 'c') clearOrbit();
    if (key === 'l') toggleFlow();
    if (key === 'v') toggleDream();
    if (e.code === 'Space' && animationRunning()) togglePause();
    if (key === 'escape') { stopAnimations(); if (showOrbit) clearOrbit(); }
    if (['KeyW', 'KeyS', 'Equal', 'Minus', 'NumpadAdd', 'NumpadSubtract'].includes(e.code)) {
      stopFlight(); zoomAnim = null;
    }
  }
  requestFrame();
});
window.addEventListener('keyup', e => { keys.delete(e.code); requestFrame(); });
window.addEventListener('blur', () => keys.clear());

// ─── Orbit ───────────────────────────────────────────────────────────────────
// Same start and formula as the renderer: z0 = c, z -> iterate(z).
function showOrbitAt(x, y) {
  // In doubles: orbits are only drawn meaningfully at shallow zoom anyway.
  const [ox, oy] = screenOffset(x, y);
  const cx = fxNum(view.cx) + ox, cy = fxNum(view.cy) + oy;
  orbitPoints = [];
  orbitEscaped = false;
  let a = cx, b = cy;
  orbitPoints.push([a, b]);
  for (let i = 0; i < 500; i++) {
    [a, b] = iterate(currentFormula, a, b, cx, cy);
    orbitPoints.push([a, b]);
    if (a * a + b * b > LIMIT * LIMIT) { orbitEscaped = true; break; }
  }
  showOrbit = true;
  const steps = orbitPoints.length - 1;
  document.getElementById('orbitInfo').textContent = orbitEscaped
    ? `Orbit escapes after ${steps} step${steps === 1 ? '' : 's'}`
    : `Orbit stays bounded (${steps} steps shown)`;
  document.getElementById('orbitChip').classList.add('show');
  requestFrame();
}

function clearOrbit() {
  showOrbit = false;
  orbitPoints = [];
  document.getElementById('orbitChip').classList.remove('show');
  requestFrame();
}

// ─── Julia preview ───────────────────────────────────────────────────────────
function toggleJulia(on) {
  if (typeof on !== 'boolean') on = !(julia && julia.enabled);
  if (on && !julia.enable()) { toast('The Julia preview needs WebGL2'); on = false; }
  if (!on) julia.disable();
  localStorage.setItem('julia', on ? '1' : '0');
  document.getElementById('juliaToggle').checked = on;
  lastJuliaText = '';
  updateJulia();
  requestFrame();
}

// c = the point under the mouse, or the screen centre when there is no hovering mouse.
function updateJulia() {
  if (!julia || !julia.enabled) return;
  const [ox, oy] = mouseInside ? screenOffset(mouse.x, mouse.y) : [0, 0];
  const c = [fxNum(view.cx) + ox, fxNum(view.cy) + oy];
  julia.update(c, currentFormula, PALETTES[currentColor] || PALETTES.original, renderer.brightness);
  // Shown with the usual sign convention: c = x + yi.
  const t = `c = ${c[0].toFixed(6)} ${c[1] < 0 ? '−' : '+'} ${Math.abs(c[1]).toFixed(6)}i`;
  if (t !== lastJuliaText) { lastJuliaText = t; document.getElementById('julia-c').textContent = t; }
}

// ─── Click / tap to centre ───────────────────────────────────────────────────
function centreOn(x, y) {
  const [ox, oy] = screenOffset(x, y);
  stopFlight();
  inertialMove = false; vx = 0; vy = 0;
  panAnim = { cx: view.cx + fx(ox), cy: view.cy + fx(oy) };
  lastClick = { ...panAnim, t: performance.now() };
  requestFrame();
}

// Double click/tap: the first click already started centring that point; zoom ×2 around the
// screen centre, where the point is heading, so it ends up centred and twice as big.
function zoomOnClicked() {
  if (lastClick && performance.now() - lastClick.t < 700) {
    panAnim = { cx: lastClick.cx, cy: lastClick.cy };
  }
  smoothZoom(cssW() / 2, cssH() / 2, 2);
}

// ─── Panel actions (called from index.html / controls.js) ────────────────────
function setFormula(name) {
  currentFormula = name;
  view.zoom = clampZoom(view.zoom); // abs-based formulas can't go as deep
  if (renderer) renderer.warmUp(name);
  refreshGallery();
  if (typeof uiFormulaChanged === 'function') uiFormulaChanged();
  requestFrame();
}

function setPalette(name) {
  if (!PALETTES[name]) return;
  currentColor = name;
  document.getElementById('colorSelect').value = name;
  renderer.setPalette(PALETTES[name] || PALETTES.original);
  renderer.stars = STARRY.has(name);
  if (paletteFx(PALETTES[name]).flow) toggleFlow(true);  // living palettes flow by default
  if (typeof uiPaletteChanged === 'function') uiPaletteChanged();
  requestFrame();
}

// Living colours switch (L) and its speed slider (log2 of the speed, -2..2).
function toggleFlow(on) {
  flowOn = typeof on === 'boolean' ? on : !flowOn;
  localStorage.setItem('flow', flowOn ? '1' : '0');
  document.getElementById('flowToggle').checked = flowOn;
  document.getElementById('flowRow').hidden = !flowOn;
  requestFrame();
}

// Dream style switch (V): soft glow, colour fringe, slow hue drift, haze and vignette.
function toggleDream(on) {
  dreamOn = typeof on === 'boolean' ? on : !dreamOn;
  localStorage.setItem('dream', dreamOn ? '1' : '0');
  document.getElementById('dreamToggle').checked = dreamOn;
  renderer.dream = dreamOn;
  if (!dreamOn) renderer.freeDream();
  requestFrame();
}

function setFlowSpeed(v) {
  FLOW_SPEED = Math.pow(2, +v);
  localStorage.setItem('flowSpeed', FLOW_SPEED);
  document.getElementById('flow-val').textContent = '×' + FLOW_SPEED.toFixed(FLOW_SPEED < 1 ? 2 : 1);
}

function resetLocation() {
  // Zoom out in place; no `iteration`, so iterations go back to automatic.
  setActualLocation({ centerX: view.cx, centerY: view.cy, zoom: 0.8 });
}

// Fly to loc: {centerX, centerY, zoom, iteration?}; coordinates may be numbers, decimal strings or BigInt.
function setActualLocation(loc) {
  stopJourney();
  zoomAnim = null;
  flight = makeFlight(
    { cx: view.cx, cy: view.cy, zoom: view.zoom, iterFactor: ITER_FACTOR },
    {
      cx: fxParse(loc.centerX), cy: fxParse(loc.centerY),
      zoom: Math.min(loc.zoom, maxZoomFor(currentFormula)),
      iterFactor: iterFactorFor(loc),
    });
  requestFrame();
}

function goHome() {
  setActualLocation({ centerX: -0.5, centerY: 0, zoom: 1 });
}

// On-screen zoom buttons: zoom around the centre.
function zoomButton(factor) {
  smoothZoom(cssW() / 2, cssH() / 2, factor);
}

function setBrightness(v) {
  renderer.brightness = +v;
  localStorage.setItem('brightness', v);
  requestFrame();
}

// Detail slider: log2 of the iteration multiplier (-1 .. 3 = ×0.5 .. ×8).
// Animation speed slider: log scale, v = log10(speed) in -2..0.
function setAnimSpeed(v) {
  ANIM_SPEED = Math.pow(10, +v);
  localStorage.setItem('animSpeed', ANIM_SPEED);
  document.getElementById('anim-val').textContent = '×' + (ANIM_SPEED < 0.1 ? ANIM_SPEED.toFixed(2) : ANIM_SPEED.toFixed(ANIM_SPEED < 1 ? 2 : 1));
}

function setDetail(v) {
  ITER_FACTOR = Math.pow(2, +v);
  requestFrame();
}

function setScrollMode(m) {
  scrollMode = m;
  localStorage.setItem('scrollMode', m);
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
}

// ─── Hypnotic mode ───────────────────────────────────────────────────────────
// Full screen with every control hidden and the cursor gone; the fractal drifts on its own
// (Infinite journey) with living colours. The screen is kept awake. Moving the pointer shows a
// "Leave" button for a moment; Esc or I leaves and puts back what was on before. A drag or
// zoom stops the journey as usual; it starts again after 8 s without input.
let hypnotic = null;            // {flow, explore, fullscreen} as they were before, while on
let hypnoWake = null;           // screen wake lock
let hypnoHintTimer = 0;
let hypnoLastInput = 0;         // last click, wheel or key: the journey resumes 8 s after it
const HYPNO_RESUME_MS = 8000;

function toggleHypnotic(on) {
  on = typeof on === 'boolean' ? on : !hypnotic;
  if (on === !!hypnotic) return;
  if (on) {
    hypnotic = { flow: flowOn, explore: !!explore, journey: !!journey, fullscreen: !!document.fullscreenElement };
    if (galleryIsOpen()) closeGallery();
    clearOrbit();
    document.body.classList.add('hypnotic');
    if (!flowOn) toggleFlow(true);
    if (!journey) toggleJourney(true);
    if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
      document.documentElement.requestFullscreen().catch(() => {});
    }
    hypnoWakeLock(true);
    showHypnoHint(3500);
    hypnotic.timer = setInterval(() => {
      if (hypnotic && !journey && !explore && !flight && !zoomAnim && !panAnim && !animPaused &&
          performance.now() - hypnoLastInput > HYPNO_RESUME_MS) toggleJourney(true);
    }, 1000);
  } else {
    const was = hypnotic;
    clearInterval(was.timer);
    hypnotic = null;
    document.body.classList.remove('hypnotic', 'hypno-awake');
    if (!was.journey) stopJourney();
    if (was.explore) toggleExplore(true);
    if (!was.flow) toggleFlow(false);
    if (!was.fullscreen && document.fullscreenElement) document.exitFullscreen().catch(() => {});
    hypnoWakeLock(false);
  }
  requestFrame();
}

// Pointer moved: show the cursor and the Leave button for a moment.
function showHypnoHint(ms = 2200) {
  if (!hypnotic) return;
  document.body.classList.add('hypno-awake');
  clearTimeout(hypnoHintTimer);
  hypnoHintTimer = setTimeout(() => document.body.classList.remove('hypno-awake'), ms);
}

async function hypnoWakeLock(on) {
  try {
    if (on && navigator.wakeLock && !hypnoWake) {
      hypnoWake = await navigator.wakeLock.request('screen');
      hypnoWake.addEventListener('release', () => { hypnoWake = null; });
    } else if (!on && hypnoWake) {
      await hypnoWake.release();
      hypnoWake = null;
    }
  } catch (e) { /* not supported or not allowed: the screen may dim */ }
}

// The lock is dropped when the tab is hidden; take it again on return. Leaving full screen
// that hypnotic mode entered (browser Esc) leaves hypnotic mode too.
document.addEventListener('visibilitychange', () => { if (hypnotic && !document.hidden) hypnoWakeLock(true); });
document.addEventListener('fullscreenchange', () => {
  if (hypnotic && !hypnotic.fullscreen && !document.fullscreenElement) toggleHypnotic(false);
});
window.addEventListener('pointermove', () => showHypnoHint(), { passive: true });
for (const ev of ['pointerdown', 'wheel', 'keydown']) {
  window.addEventListener(ev, () => { hypnoLastInput = performance.now(); showHypnoHint(); }, { passive: true, capture: true });
}

function copyLink() {
  writeHash();
  copyText(location.href, 'Link copied');
}

function copyText(text, message) {
  const done = () => toast(message);
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done, () => prompt('Copy this link:', text));
  } else {
    prompt('Copy this link:', text);
  }
}

// ─── Go to coordinates (panel) ───────────────────────────────────────────────
const NUM_RE = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

// "x, y" | "x y" | "(x, y)" | "x + yi" | "x - yi" -> [x, y] strings, or null.
function splitPair(text) {
  const t = text.trim().replace(/^\(|\)$/g, '');
  let parts = t.split(/\s*[,;]\s*|\s+/).filter(Boolean);
  if (parts.length === 2) return [parts[0], parts[1].replace(/i$/, '')];
  const c = t.replace(/\s+/g, '');
  if (!/i$/.test(c)) return null;
  // split at the last + or - that isn't a leading sign or part of an exponent
  for (let k = c.length - 2; k > 0; k--) {
    if ((c[k] === '+' || c[k] === '-') && !/[eE]/.test(c[k - 1])) {
      return [c.slice(0, k), c.slice(k, -1).replace(/^\+/, '')];
    }
  }
  return null;
}

function fillGoto() {
  const loc = getLocation();
  document.getElementById('gotoX').value = loc.centerX;
  document.getElementById('gotoY').value = loc.centerY;
  document.getElementById('gotoZ').value = loc.zoom.toPrecision(6).replace(/\.?0+(e|$)/, '$1');
  for (const id of ['gotoX', 'gotoY', 'gotoZ']) document.getElementById(id).classList.remove('bad');
}

function gotoCoords() {
  const ex = document.getElementById('gotoX'), ey = document.getElementById('gotoY'), ez = document.getElementById('gotoZ');
  const pair = splitPair(ex.value);
  if (pair) { ex.value = pair[0]; ey.value = pair[1]; }
  const x = ex.value.trim(), y = ey.value.trim(), zText = ez.value.trim();
  const z = zText === '' ? view.zoom : Number(zText);
  const okX = NUM_RE.test(x), okY = NUM_RE.test(y), okZ = Number.isFinite(z) && z > 0;
  ex.classList.toggle('bad', !okX);
  ey.classList.toggle('bad', !okY);
  ez.classList.toggle('bad', !okZ);
  if (!okX || !okY || !okZ) { toast('Enter numbers like -0.75, 0.1 or 1.5e-8'); return; }
  const max = maxZoomFor(currentFormula);
  if (z > max) toast(`This formula goes to zoom ${max.toExponential(0)}; flying there`, 2500);
  setActualLocation({ centerX: x, centerY: y, zoom: z });
}

let toastTimer = null;
function toast(msg, ms = 1600) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

// Show the "raise Detail" hint at most once per order of magnitude of zoom.
let hintZoomDecade = null;
function hintShownFor(zoom) {
  const d = Math.floor(Math.log10(zoom));
  if (d === hintZoomDecade) return true;
  hintZoomDecade = d;
  return false;
}

function getLocation() {
  // Coordinates as decimal strings with enough digits for this zoom (JSON-safe, exact enough).
  // `iteration` is the count actually used now, so saved spots record something meaningful.
  const digits = fxDigitsFor(view.zoom);
  return {
    zoom: view.zoom,
    centerX: fxToString(view.cx, digits),
    centerY: fxToString(view.cy, digits),
    iteration: Math.round(getIterations()),
    detail: Math.round(ITER_FACTOR * 1000) / 1000,   // the Detail slider's multiplier
  };
}

// ─── Save image (poster) ─────────────────────────────────────────────────────
// The image is rendered off-screen in square tiles at any size (up to 16384 px a side),
// optionally supersampled (several samples per pixel, averaged: smooth edges), with the
// screen's colours and stars. It frames everything visible on screen; if its shape differs,
// it shows more above/below or left/right. Settings are remembered.
const POSTER_SIZES = {
  screen: null, hd: [1920, 1080], qhd: [2560, 1440], uhd: [3840, 2160], '8k': [7680, 4320], square: [4096, 4096],
};
const POSTER_MAX_SIDE = 16384, POSTER_MAX_MP = 120;
let posterRun = null;           // {cancel} while rendering

function posterEl(id) { return document.getElementById(id); }

function takeSnap() { openPoster(); }

function openPoster() {
  const saved = JSON.parse(localStorage.getItem('poster') || '{}');
  posterEl('posterSize').value = saved.size || 'uhd';
  posterEl('posterOrient').value = saved.orient || (cssW() >= cssH() ? 'landscape' : 'portrait');
  posterEl('posterW').value = saved.w || 3840;
  posterEl('posterH').value = saved.h || 2160;
  posterEl('posterAA').value = saved.aa || '2';
  posterEl('posterDetail').value = saved.detail || '1';
  posterEl('posterFormat').value = saved.format || 'png';
  posterEl('posterProgress').classList.remove('show');
  posterEl('posterGo').disabled = false;
  updatePosterForm();
  posterEl('posterModal').classList.add('show');
}

function closePoster() {
  if (posterRun) { posterRun.cancel = true; return; }  // the run cleans up and closes
  posterEl('posterModal').classList.remove('show');
}

function posterSettings() {
  const size = posterEl('posterSize').value;
  let w, h;
  if (size === 'screen') { w = renderer.W; h = renderer.H; }
  else if (size === 'custom') { w = Math.round(+posterEl('posterW').value); h = Math.round(+posterEl('posterH').value); }
  else {
    [w, h] = POSTER_SIZES[size];
    const portrait = posterEl('posterOrient').value === 'portrait';
    if (portrait !== h > w) [w, h] = [h, w];
  }
  return {
    size, w, h,
    orient: posterEl('posterOrient').value,
    aa: +posterEl('posterAA').value,
    detail: +posterEl('posterDetail').value,
    format: posterEl('posterFormat').value,
  };
}

function posterError(s) {
  if (!(s.w >= 16 && s.h >= 16)) return 'Width and height must be at least 16 px';
  if (s.w > POSTER_MAX_SIDE || s.h > POSTER_MAX_SIDE) return `At most ${POSTER_MAX_SIDE} px a side`;
  if (s.w * s.h / 1e6 > POSTER_MAX_MP) return `At most ${POSTER_MAX_MP} megapixels`;
  return '';
}

// Show/hide the size fields and estimate the size and time.
function updatePosterForm() {
  const s = posterSettings();
  posterEl('posterCustom').hidden = s.size !== 'custom';
  posterEl('posterOrientRow').hidden = s.size === 'screen' || s.size === 'custom' || s.size === 'square';
  const err = posterError(s);
  let info = err;
  if (!err) {
    const mp = s.w * s.h / 1e6;
    info = `${s.w} × ${s.h} px · ${mp < 10 ? mp.toFixed(1) : Math.round(mp)} MP`;
    if (lastRenderMs) {
      const sec = lastRenderMs / 1000 * (s.w * s.h * s.aa * s.aa) / (renderer.W * renderer.H) * s.detail;
      info += ` · about ${sec < 60 ? Math.max(1, Math.round(sec)) + ' s' : Math.round(sec / 60) + ' min'}`;
    }
  }
  posterEl('posterInfo').textContent = info;
  posterEl('posterInfo').classList.toggle('bad', !!err);
  posterEl('posterGo').disabled = !!err || !!posterRun;
}

const nextFrame = () => new Promise(r => requestAnimationFrame(r));

async function renderPoster() {
  const s = posterSettings();
  if (posterError(s) || posterRun) return;
  localStorage.setItem('poster', JSON.stringify({
    size: s.size, orient: s.orient, w: posterEl('posterW').value, h: posterEl('posterH').value,
    aa: String(s.aa), detail: String(s.detail), format: s.format,
  }));
  const run = posterRun = { cancel: false };
  stopAnimations();
  stopExplore();
  posterEl('posterGo').disabled = true;
  posterEl('posterProgress').classList.add('show');
  const bar = posterEl('posterBar'), label = posterEl('posterLabel');

  try {
    // Frame: everything on screen, extended on the axis where the shapes differ.
    const screenW = 4 / view.zoom, screenH = screenW * renderer.H / renderer.W;
    const out = await renderImage({
      w: s.w, h: s.h, aa: s.aa,
      widthC: Math.max(screenW, screenH * s.w / s.h),
      maxIter: getIterations() * s.detail,
      cancelled: () => run.cancel,
      onProgress: (frac, tile, total) => {
        label.textContent = `Rendering tile ${tile} of ${total}…`;
        bar.style.transform = `scaleX(${frac})`;
      },
    });

    if (out) {
      label.textContent = 'Saving…';
      await nextFrame();
      const type = s.format === 'jpeg' ? 'image/jpeg' : 'image/png';
      const blob = await new Promise(r => out.toBlob(r, type, 0.92));
      if (!blob) throw new Error('the browser could not encode an image this big');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${currentFormula}-${s.w}x${s.h}.${s.format === 'jpeg' ? 'jpg' : 'png'}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      toast(`Saved ${s.w} × ${s.h} image`);
    }
  } catch (e) {
    console.error(e);
    toast('Could not save the image: ' + e.message, 4000);
  } finally {
    posterRun = null;
    posterEl('posterProgress').classList.remove('show');
    posterEl('posterModal').classList.remove('show');
    bar.style.transform = 'scaleX(0)';
  }
}

// Render the current view (centre, formula, palette, colour mapping, stars) off-screen into
// a w × h canvas covering widthC complex units across, with aa × aa samples per pixel.
// Tiles of ≤ 1024², GPU work in budgeted chunks with a frame between them; the frame loop
// stands still meanwhile (posterBusy). Returns the canvas, or null if cancelled() turned true.
// Used by Save image and by the Explore thumbnails (spots.js).
async function renderImage({ w, h, aa = 1, widthC, maxIter, cancelled = () => false, onProgress = () => {} }) {
  if (posterBusy) throw new Error('another image is rendering');
  posterBusy = true;
  try {
    const ss = aa, IW = w * ss, IH = h * ss;
    const step = widthC / IW;
    const zoom = 4 / widthC;
    const starDpr = renderer.dpr * (4 / (view.zoom * renderer.W)) / step;
    const T = ss * Math.floor(1024 / ss), To = T / ss;
    const nx = Math.ceil(IW / T), ny = Math.ceil(IH / T), total = nx * ny;
    renderer.posterTarget(T);

    const out = document.createElement('canvas');
    out.width = w; out.height = h;
    const octx2 = out.getContext('2d');
    const img = octx2.createImageData(To, To);
    const inv = 1 / (ss * ss);
    let budget = workBudget;

    for (let ty = 0; ty < ny; ty++) {
      for (let tx = 0; tx < nx; tx++) {
        if (cancelled()) return null;
        const done = ty * nx + tx;
        onProgress(done / total, done + 1, total);
        const dx = (tx * T + T / 2 - IW / 2) * step, dy = (ty * T + T / 2 - IH / 2) * step;
        const j = renderer.posterJob({ cx: view.cx + fx(dx), cy: view.cy + fx(dy), zoom, step, T, maxIter, formula: currentFormula });
        await renderer.ensureReference(j, cancelled);
        // Rows in chunks sized to keep each GPU submission short (no freezes, no driver reset).
        for (let y = 0; y < T;) {
          if (cancelled()) return null;
          const n = Math.max(1, Math.min(T - y, Math.round(budget / (T * renderer.estimatedIters(maxIter) * j.cost))));
          const t0 = performance.now();
          renderer.posterRows(j, y, n);
          y += n;
          await nextFrame();
          const dt = performance.now() - t0;
          budget = dt > 40 ? budget * Math.max(0.4, 25 / dt) : dt < 22 ? budget * 1.2 : budget;
          onProgress((done + y / T) / total, done + 1, total);
        }
        // Colour, read back, average ss×ss blocks (and flip: GL rows are bottom-up).
        const buf = renderer.posterColour(j, starDpr);
        const d = img.data;
        for (let oy = 0; oy < To; oy++) {
          for (let ox = 0; ox < To; ox++) {
            let r = 0, g = 0, b = 0;
            for (let sy = 0; sy < ss; sy++) {
              let i = ((T - 1 - (oy * ss + sy)) * T + ox * ss) * 4;
              for (let sx = 0; sx < ss; sx++, i += 4) { r += buf[i]; g += buf[i + 1]; b += buf[i + 2]; }
            }
            const o = (oy * To + ox) * 4;
            d[o] = r * inv; d[o + 1] = g * inv; d[o + 2] = b * inv; d[o + 3] = 255;
          }
        }
        octx2.putImageData(img, tx * To, ty * To, 0, 0, Math.min(To, w - tx * To), Math.min(To, h - ty * To));
      }
    }
    if (renderer.dream && !renderer.dreamImage(out)) toast('Too big for the Dream style: saved without it', 4000);
    return out;
  } finally {
    renderer.freePoster();
    posterBusy = false;
    requestFrame();
  }
}

// Has the view settled at full resolution (no animation, no render in progress)?
function viewSettled() {
  const f = renderer.front;
  return !flight && !zoomAnim && !panAnim && !renderer.busy && !renderer.waitingForReference &&
    !!f && !f.moving && performance.now() - lastViewChange > 400;
}

init();
