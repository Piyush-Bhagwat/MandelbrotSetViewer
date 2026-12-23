// dev/precision-test.js — accuracy and speed of the GPU precision modes (not loaded by the app).
//
// Paste into the browser console with the app open and the tab visible (a hidden tab never lets
// the view settle, so the reference orbit is not improved and the numbers come out wrong).
// Then:   await precisionTest()                 // built-in Mandelbrot spots up to 4.4e9
//         await precisionTest([{ name, x, y, zoom }])
//
// For each spot it renders the middle T×T pixels at the screen's pixel size in the precise
// perturbation mode (3), the fast one (2) and plain df64 (1), and compares each with escape
// counts computed on the CPU in float64 (exact enough up to ~1e9). Per mode it prints
// "inside mismatch % / off by > 1 iteration % / off by > 0.1 iteration %" and the GPU time.
// Used on 2026-12-22 (see progress.md); useful again to check BLA or any change to the
// perturbation shaders against the truth.

async function ptGoView(x, y, zoom, formula = 'mandelbrot') {
  if (currentFormula !== formula) setFormula(formula);
  view.cx = fxParse(String(x)); view.cy = fxParse(String(y)); view.zoom = zoom;
  lastViewChange = performance.now();
  requestFrame();
  const t0 = performance.now();
  await new Promise(r => setTimeout(r, 600));
  while (!viewSettled() && performance.now() - t0 < 60000) { requestFrame(); await new Promise(r => setTimeout(r, 100)); }
  return viewSettled();
}

// Render the current view's middle T×T texels in one mode, off-screen; raw counts + GPU ms.
async function ptRender(mode, T, chunk = 32) {
  const r = renderer, gl = r.gl;
  const step = 4 / (view.zoom * r.W);
  r.posterTarget(T);
  const j = { ...r.posterJob({ cx: view.cx, cy: view.cy, zoom: view.zoom, step, T, maxIter: getIterations(), formula: currentFormula }), mode };
  await r.ensureReference(j);
  const sync = new Uint32Array(4);
  let ms = 0;
  for (let y = 0; y < T; y += chunk) {
    const t = performance.now();
    r.posterRows(j, y, Math.min(chunk, T - y));
    gl.bindFramebuffer(gl.FRAMEBUFFER, r.poster.slot.fbo);
    gl.readPixels(0, y, 1, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, sync); // wait for the GPU
    ms += performance.now() - t;
    await new Promise(res => setTimeout(res, 0));
  }
  const buf = new Uint32Array(T * T * 4);
  gl.bindFramebuffer(gl.FRAMEBUFFER, r.poster.slot.fbo);
  gl.readPixels(0, 0, T, T, gl.RGBA_INTEGER, gl.UNSIGNED_INT, buf);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  const raw = new Uint32Array(T * T);
  for (let i = 0; i < T * T; i++) raw[i] = buf[i * 4];
  return { raw, ms };
}

// The same counts on the CPU in float64, encoded like the shader (Mandelbrot only).
function ptTruth(T) {
  const step = 4 / (view.zoom * renderer.W), cx = fxNum(view.cx), cy = fxNum(view.cy);
  const maxIter = Math.round(getIterations()), E2 = 65536, LE = Math.log(256);
  const out = new Uint32Array(T * T);
  for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
    const ca = cx + (x + 0.5 - T / 2) * step, cb = cy + (y + 0.5 - T / 2) * step;
    let a = ca, b = cb, v = 0;
    for (let n = 0; n < maxIter; n++) {
      const t = a * a - b * b + ca; b = 2 * a * b + cb; a = t;
      const m = a * a + b * b;
      if (m > E2) { v = Math.floor(Math.max(n + 1 - Math.log(0.5 * Math.log(m) / LE) / Math.LN2, 0) * 256) + 1; break; }
    }
    out[y * T + x] = v;
  }
  return out;
}

function ptError(truth, raw) {
  let inMis = 0, d1 = 0, d01 = 0;
  for (let i = 0; i < truth.length; i++) {
    const a = truth[i], b = raw[i];
    if ((a === 0) !== (b === 0)) { inMis++; continue; }
    if (a) { const d = Math.abs(a - b) / 256; if (d > 1) d1++; if (d > 0.1) d01++; }
  }
  const p = k => (k / truth.length * 100).toFixed(2);
  return `${p(inMis)}/${p(d1)}/${p(d01)}`;
}

async function precisionTest(spots, T = 384) {
  spots = spots || BUILTIN_SPOTS.filter(s => s.formula === 'mandelbrot' && Number(s.zoom) >= 100 && Number(s.zoom) <= 5e9)
    .map(s => ({ name: s.name, x: s.centerX, y: s.centerY, zoom: Number(s.zoom) }));
  const lines = [];
  for (const s of spots) {
    await ptGoView(s.x, s.y, s.zoom);
    posterBusy = true;
    try {
      const P = await ptRender(3, T), F = await ptRender(2, T, 128), D = await ptRender(1, T, 16);
      const C = ptTruth(T);
      lines.push(`${s.name.padEnd(16)} ${s.zoom.toExponential(1)} | precise ${ptError(C, P.raw)} ${Math.round(P.ms)} ms` +
        ` | fast ${ptError(C, F.raw)} ${Math.round(F.ms)} ms | df64 ${ptError(C, D.raw)} ${Math.round(D.ms)} ms`);
    } finally { posterBusy = false; requestFrame(); }
  }
  console.log(lines.join('\n'));
  return lines;
}

// ── A/B test of a renderer setting (added 2026-12-23 for interior detection and BLA) ──
//   await abTest(on => { renderer.blaOn = on; }, spots, { T: 512, reps: 2, modes: [3, 2] })
// Renders each spot with the setting off and on (GPU time from EXT_disjoint_timer_query_webgl2,
// best of `reps`), and reports the speed-up, pixels that turned inside / outside, pixels whose
// count moved by > 1 iteration, and (Mandelbrot up to 5e9) the error of both against float64.
// Note: the timer gives odd numbers for very short renders (< ~5 ms); use bigger T for those.
async function ptRenderTimed(mode, T, chunk = 32) {
  const r = renderer, gl = r.gl, tq = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const step = 4 / (view.zoom * r.W);
  r.posterTarget(T);
  const j = { ...r.posterJob({ cx: view.cx, cy: view.cy, zoom: view.zoom, step, T, maxIter: getIterations(), formula: currentFormula }), mode };
  await r.ensureReference(j);
  const qs = [];
  for (let y = 0; y < T; y += chunk) {
    const q = tq && gl.createQuery();
    if (q) gl.beginQuery(tq.TIME_ELAPSED_EXT, q);
    r.posterRows(j, y, Math.min(chunk, T - y));
    if (q) { gl.endQuery(tq.TIME_ELAPSED_EXT); qs.push(q); }
    await new Promise(res => setTimeout(res, 0));
  }
  let ns = 0;
  for (const q of qs) {
    while (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) await new Promise(res => setTimeout(res, 5));
    ns += gl.getQueryParameter(q, gl.QUERY_RESULT);
    gl.deleteQuery(q);
  }
  const buf = new Uint32Array(T * T * 4);
  gl.bindFramebuffer(gl.FRAMEBUFFER, r.poster.slot.fbo);
  gl.readPixels(0, 0, T, T, gl.RGBA_INTEGER, gl.UNSIGNED_INT, buf);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  const raw = new Uint32Array(T * T);
  for (let i = 0; i < T * T; i++) raw[i] = buf[i * 4];
  return { raw, ms: tq ? ns / 1e6 : NaN };
}

async function abTest(set, spots, { T = 512, reps = 2, modes = [3, 2] } = {}) {
  const lines = [];
  for (const s of spots) {
    await ptGoView(s.x, s.y, s.zoom, s.formula || 'mandelbrot');
    posterBusy = true;
    try {
      const C = (s.formula || 'mandelbrot') === 'mandelbrot' && s.zoom <= 5e9 ? ptTruth(T) : null;
      for (const mode of modes) {
        const best = {}, raw = {};
        for (let k = 0; k < reps; k++) for (const on of [false, true]) {
          set(on);
          const o = await ptRenderTimed(mode, T, mode === 3 ? 32 : 128);
          best[on] = Math.min(best[on] ?? Infinity, o.ms); raw[on] = o.raw;
        }
        const A = raw[false], B = raw[true];
        let toIn = 0, toOut = 0, moved = 0, inside = 0;
        for (let i = 0; i < A.length; i++) {
          if (!A[i]) inside++;
          if (A[i] && !B[i]) toIn++; else if (!A[i] && B[i]) toOut++;
          else if (A[i] && Math.abs(A[i] - B[i]) > 256) moved++;
        }
        const p = k => (k / A.length * 100).toFixed(2);
        lines.push(`${(s.name || '').padEnd(16)} ${s.zoom.toExponential(1)} m${mode} it${Math.round(getIterations())} in${p(inside)}%` +
          ` | ${best[false].toFixed(0)} -> ${best[true].toFixed(0)} ms x${(best[false] / best[true]).toFixed(2)}` +
          ` | toInside ${p(toIn)} toOutside ${p(toOut)} moved>1 ${p(moved)}` +
          (C ? ` | truth off ${ptError(C, A)} on ${ptError(C, B)}` : ''));
      }
    } finally { set(true); posterBusy = false; requestFrame(); }
  }
  console.log(lines.join('\n'));
  return lines;
}
