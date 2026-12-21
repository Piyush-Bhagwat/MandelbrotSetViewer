// ui.js
// The parts of the interface that are new with the 2026-12 redesign: panel tabs, the colour
// theme strip (small previews rendered on the CPU), the overview map (minimap) with the current
// view on it, and the location card. Loaded after app.js; app.js calls uiPaletteChanged,
// uiFormulaChanged and updateHud (each guarded, they don't exist while app.js runs init()).

// ─── Panel sections ──────────────────────────────────────────────────────────
// The rail's Fractal / Effects / Location / Settings buttons are the panel's tabs: each opens the
// panel at its section, or closes it when that section is already showing.
const PANEL_TABS = { fractal: 'Fractal', effects: 'Effects', place: 'Location', settings: 'Settings' };
let panelTab = PANEL_TABS[localStorage.getItem('panelTab')] ? localStorage.getItem('panelTab') : 'fractal';

function openPanelTab(tab) {
  if (!PANEL_TABS[tab]) return;
  panelTab = tab;
  localStorage.setItem('panelTab', tab);
  document.querySelectorAll('.pane').forEach(p => { p.hidden = p.dataset.pane !== tab; });
  document.getElementById('panelTitle').textContent = PANEL_TABS[tab];
  if (!navOpen) toggleNav(true);
  uiPanelChanged();
  if (tab === 'place') fillGoto();
}

function railPanel(tab) {
  if (navOpen && panelTab === tab) return toggleNav(false);
  openPanelTab(tab);
}

// Called by toggleNav (controls.js) too: lights the rail button of the open section and points
// the panel's little pointer at it.
function uiPanelChanged() {
  document.querySelectorAll('.rail-btn[data-section]').forEach(b => {
    const on = navOpen && b.dataset.section === panelTab;
    b.classList.toggle('on', on);
    b.setAttribute('aria-expanded', on);
  });
  localStorage.setItem('panelOpen', navOpen ? '1' : '0');
  if (!navOpen) return;
  const btn = document.querySelector(`.rail-btn[data-section="${panelTab}"]`);
  const panel = document.getElementById('panel');
  const y = btn.getBoundingClientRect().top + btn.offsetHeight / 2 - panel.offsetTop;
  panel.style.setProperty('--pointer-y', Math.max(18, Math.min(y, panel.offsetHeight - 18)) - 6 + 'px');
}

// ─── Shared colouring (CPU), like the display shader ────────────────────────
// counts: Float32Array of smooth iteration counts, -1 = inside. Returns ImageData.
function colourCounts(counts, w, h, stops) {
  const esc = [];
  for (const v of counts) if (v >= 0) esc.push(v);
  esc.sort((a, b) => a - b);
  const n = esc.length;
  const stopV = COLOUR_P.map(p => n ? esc[Math.min(n - 1, Math.floor(p * (n - 1)))] : 0);
  const g = 1 / Math.pow(2, renderer ? renderer.brightness : 0.5);
  const stopT = COLOUR_T.map(t => Math.pow(t, g));
  const tex = paletteTexels(stops), fx = paletteFx(stops);
  const img = new ImageData(w, h), d = img.data;
  const L = COLOUR_P.length - 1;
  for (let i = 0; i < counts.length; i++) {
    const v = counts[i], o = i * 4;
    d[o + 3] = 255;
    if (v < 0) { d[o] = fx.inside[0]; d[o + 1] = fx.inside[1]; d[o + 2] = fx.inside[2]; continue; }
    let t = stopT[0] * Math.min(1, v / Math.max(stopV[0], 1e-3)), q = 0;
    for (let k = 0; k < L; k++) {
      if (v > stopV[k]) {
        const f = Math.min(1, (v - stopV[k]) / Math.max(stopV[k + 1] - stopV[k], 1e-3));
        t = stopT[k] + (stopT[k + 1] - stopT[k]) * f;
        q = COLOUR_P[k] + (COLOUR_P[k + 1] - COLOUR_P[k]) * f;
      }
    }
    const pos = fx.bands > 1 ? 0.5 * q + 0.5 * Math.sqrt(t) : t;
    const s = pos * fx.bands;
    const p = fx.cyclic ? s - Math.floor(s) : 1 - Math.abs(1 - (s % 2));
    const k = Math.min(255, Math.round(p * 255)) * 4;
    d[o] = Math.min(255, tex[k] * ESCAPED_BRIGHTNESS);
    d[o + 1] = Math.min(255, tex[k + 1] * ESCAPED_BRIGHTNESS);
    d[o + 2] = Math.min(255, tex[k + 2] * ESCAPED_BRIGHTNESS);
  }
  return img;
}

// Smooth escape counts of formula f over w×h pixels around (cx, cy), `width` units across.
function cpuCounts(f, cx, cy, width, w, h, maxIter) {
  const out = new Float32Array(w * h);
  const s = width / w, logD = Math.log(FORMULA_DEGREE[FORMULA_IDS[f]] || 2), logR = Math.log(256);
  for (let y = 0; y < h; y++) {
    const cb = cy + (y + 0.5 - h / 2) * s;            // imaginary part grows downwards, as on screen
    for (let x = 0; x < w; x++) {
      const ca = cx + (x + 0.5 - w / 2) * s;
      let a = ca, b = cb, n = 0, m = a * a + b * b;
      while (n < maxIter && m <= 65536) {
        [a, b] = iterate(f, a, b, ca, cb);
        m = a * a + b * b;
        n++;
      }
      out[y * w + x] = n >= maxIter ? -1 : Math.max(0, n + 1 - Math.log(0.5 * Math.log(m) / logR) / logD);
    }
  }
  return out;
}

// ─── Colour theme strip ──────────────────────────────────────────────────────
// One preview per palette: the same small piece of Seahorse Valley in each.
const THEME_VIEW = { cx: -0.7453, cy: 0.1127, width: 0.0135 };
const THEME_W = 112, THEME_H = 80;
let themeCounts = null;

function themePreview(name) {
  if (!themeCounts) themeCounts = cpuCounts('mandelbrot', THEME_VIEW.cx, THEME_VIEW.cy, THEME_VIEW.width, THEME_W, THEME_H, 500);
  const c = document.createElement('canvas');
  c.width = THEME_W; c.height = THEME_H;
  c.getContext('2d').putImageData(colourCounts(themeCounts, THEME_W, THEME_H, PALETTES[name]), 0, 0);
  return c.toDataURL('image/jpeg', 0.9);
}

function buildThemes() {
  const strip = document.getElementById('themeStrip');
  strip.innerHTML = '';
  for (const opt of document.getElementById('colorSelect').options) {
    const name = opt.value;
    if (!PALETTES[name]) continue;
    const b = document.createElement('button');
    b.className = 'theme';
    b.dataset.theme = name;
    b.title = opt.textContent;
    b.setAttribute('role', 'option');
    b.setAttribute('aria-label', opt.textContent);
    b.onclick = () => setPalette(name);
    const dot = document.createElement('span');
    dot.className = 'theme-dot';
    const img = document.createElement('img');
    img.alt = '';
    img.src = themePreview(name);
    dot.appendChild(img);
    if (paletteFx(PALETTES[name]).flow) {
      const tag = document.createElement('span');
      tag.className = 'theme-tag';
      tag.textContent = '∿';
      tag.title = 'Flows (Living colours)';
      dot.appendChild(tag);
    }
    const label = document.createElement('span');
    label.className = 'theme-label';
    label.textContent = opt.textContent.replace('Black & White', 'B & W').replace('Deep Ocean', 'Ocean');
    b.append(dot, label);
    strip.appendChild(b);
  }
}

function uiPaletteChanged() {
  const sel = document.getElementById('colorSelect');
  document.getElementById('themeName').textContent = sel.options[sel.selectedIndex] ? sel.options[sel.selectedIndex].textContent : '';
  document.querySelectorAll('.theme').forEach(b => {
    const on = b.dataset.theme === currentColor;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', on);
  });
  colourMinimap();
}

// ─── Overview map ────────────────────────────────────────────────────────────
// The whole set of the current formula (as at Home: centre -0.5, a little wider than the
// screen's 4 units), with the current view as a rectangle, or a marked square once it is too
// small to see. Click to fly there.
const MM = { cx: -0.5, cy: 0, width: 4.6 };
let minimapOn = localStorage.getItem('minimap') !== '0';
let mmCounts = null, mmFormula = null, mmW = 0, mmH = 0, mmSig = '';

function toggleMinimap(on) {
  minimapOn = typeof on === 'boolean' ? on : !minimapOn;
  localStorage.setItem('minimap', minimapOn ? '1' : '0');
  document.getElementById('minimap').classList.toggle('show', minimapOn);
  document.getElementById('minimapToggle').checked = minimapOn;
  document.getElementById('minimapBtn').classList.toggle('on', minimapOn);
  mmSig = '';
  if (minimapOn) renderMinimap();
}

function renderMinimap() {
  const box = document.getElementById('minimap');
  if (!minimapOn || !box.clientWidth) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.round(box.clientWidth * dpr), h = Math.round(box.clientHeight * dpr);
  if (mmFormula !== currentFormula || mmW !== w || mmH !== h) {
    mmCounts = cpuCounts(currentFormula, MM.cx, MM.cy, MM.width, w, h, 120);
    mmFormula = currentFormula; mmW = w; mmH = h;
    for (const id of ['minimapBase', 'minimapMark']) {
      const c = document.getElementById(id);
      c.width = w; c.height = h;
    }
  }
  colourMinimap();
}

function colourMinimap() {
  if (!mmCounts || mmFormula !== currentFormula) return;
  document.getElementById('minimapBase').getContext('2d').putImageData(colourCounts(mmCounts, mmW, mmH, PALETTES[currentColor]), 0, 0);
  mmSig = '';
}

function uiFormulaChanged() {
  if (minimapOn) renderMinimap();
}

function drawMinimapMark() {
  if (!minimapOn || !mmCounts) return;
  const sig = `${view.cx},${view.cy},${view.zoom},${cssW()}x${cssH()}`;
  if (sig === mmSig) return;
  mmSig = sig;
  const c = document.getElementById('minimapMark'), ctx = c.getContext('2d');
  const s = mmW / MM.width;                               // minimap px per complex unit
  const x = mmW / 2 + (fxNum(view.cx) - MM.cx) * s, y = mmH / 2 + (fxNum(view.cy) - MM.cy) * s;
  const vw = 4 / view.zoom * s, vh = vw * cssH() / cssW();
  const dpr = mmW / c.clientWidth || 1;
  ctx.clearRect(0, 0, mmW, mmH);
  ctx.lineWidth = 1.5 * dpr;
  ctx.shadowColor = 'rgba(170, 150, 255, 0.9)';
  ctx.shadowBlur = 6 * dpr;
  ctx.strokeStyle = 'rgba(205, 195, 255, 0.95)';
  if (vw >= 12 * dpr) {
    ctx.strokeRect(x - vw / 2, y - vh / 2, vw, vh);
  } else {
    // Deeper than the map can show: a fixed square with faint guides to the edges.
    const r = 7 * dpr;
    ctx.strokeRect(x - r, y - r, 2 * r, 2 * r);
    ctx.shadowBlur = 0;
    ctx.strokeStyle = 'rgba(205, 195, 255, 0.28)';
    ctx.lineWidth = dpr;
    ctx.beginPath();
    ctx.moveTo(0, y); ctx.lineTo(x - r, y); ctx.moveTo(x + r, y); ctx.lineTo(mmW, y);
    ctx.moveTo(x, 0); ctx.lineTo(x, y - r); ctx.moveTo(x, y + r); ctx.lineTo(x, mmH);
    ctx.stroke();
  }
}

document.getElementById('minimap').addEventListener('click', e => {
  const box = e.currentTarget.getBoundingClientRect();
  const s = MM.width / box.width;
  const cx = MM.cx + (e.clientX - box.left - box.width / 2) * s;
  const cy = MM.cy + (e.clientY - box.top - box.height / 2) * s;
  setActualLocation({ centerX: cx, centerY: cy, zoom: Math.min(Math.max(view.zoom, 1), 8) });
});

// ─── Location card ───────────────────────────────────────────────────────────
// Shown only while the view is at a gallery or saved spot (near the middle of the screen, at a
// similar depth): its name and the centre, short. Click copies a link.
let hudTime = 0;
function locationName() {
  if (view.zoom < 2.5) return '';
  const widthC = 4 / view.zoom;
  let best = null, bestScore = Infinity;
  for (const loc of locations) {
    if ((loc.formula && loc.formula !== currentFormula) || !(loc.zoom > 0)) continue;
    const r = Math.log10(view.zoom / loc.zoom);
    if (r < -1.5 || r > 2.3) continue;
    const p = locPoint(loc);
    const d = Math.hypot(fxNum(p.cx - view.cx), fxNum(p.cy - view.cy)) / widthC;
    if (d > 0.6) continue;
    const score = d + 0.15 * Math.abs(r);
    if (score < bestScore) { bestScore = score; best = loc; }
  }
  return best ? best.name : '';
}

function updateHud(now) {
  drawMinimapMark();
  if (now - hudTime < 200) return;
  hudTime = now;
  if (document.activeElement && document.activeElement.tagName === 'SELECT') return; // see updateStats
  const name = locationName();
  document.getElementById('locCard').hidden = !name;
  if (!name) return;
  setText(document.getElementById('locName'), name);
  const digits = Math.min(Math.max(fxDigitsFor(view.zoom) - 5, 7), 14);
  setText(document.getElementById('locPos'), `${fxToString(view.cx, digits)}, ${fxToString(view.cy, digits)}`);
}

// ─── Start ───────────────────────────────────────────────────────────────────
// The panel stays as it was left; phones always start with the sheet closed.
openPanelTab(panelTab);
toggleNav(localStorage.getItem('panelOpen') !== '0' && !window.matchMedia('(max-width: 600px)').matches);
buildThemes();
showBrightness();
uiPaletteChanged();
toggleMinimap(minimapOn);
window.addEventListener('resize', () => { if (minimapOn) renderMinimap(); uiPanelChanged(); });

// Brightness as a number next to its label (0 = the classic look).
function showBrightness() {
  const v = +document.getElementById('brightness').value;
  document.getElementById('bright-val').textContent = (v > 0 ? '+' : '') + v.toFixed(1);
}
document.getElementById('brightness').addEventListener('input', showBrightness);
