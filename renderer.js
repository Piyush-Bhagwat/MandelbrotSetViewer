// renderer.js
// WebGL2 fractal renderer.
//
// Two passes:
//  1. Compute pass: a fragment shader iterates every pixel and writes a smooth
//     iteration count into an R32UI texture (fixed point: value * 256 + 1, 0 = inside).
//     Integer textures are colour-renderable in core WebGL2, so no float extension is needed.
//  2. Display pass: reads those counts, colours them through the palette texture and
//     draws to the screen. Changing the palette only reruns this pass.
//
// Work is organised in "jobs": one job = one view at one resolution. A job is rendered
// into the back texture, possibly a few rows per frame, and swapped to the front when
// complete. The display pass shows the finished rows of the back texture over the front
// texture, remapped to the current view, so moving the view is instant even before the
// new frame is ready.
//
// Precision: plain float32 is used for shallow zooms; below DF64_STEP (complex units per
// device pixel) the shader switches to "double-float" maths (each number is a pair of
// float32s, ~48 bits), which holds detail to roughly zoom 1e11–1e12.

const FORMULA_IDS = { mandelbrot: 0, burning: 1, tricorn: 2, power3: 3, perpendicular: 4, omlet: 5, linear: 6 };
const ESCAPE_RADIUS = 256.0;
const DF64_STEP = 2e-5;
const ESCAPED_BRIGHTNESS = 1.25; // the CPU renderer brightened escaped pixels by ~1.1–1.4

const VERT_SRC = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

function computeSource(formulaId, df64) {
  return `#version 300 es
precision highp float;
precision highp int;
#define FORMULA ${formulaId}
#define DF64 ${df64 ? 1 : 0}

uniform vec2 uCenterHi;   // view centre, high float32 part
uniform vec2 uCenterLo;   // view centre, low part (centre = hi + lo)
uniform float uStep;      // complex units per texel
uniform vec2 uHalfSize;   // job size / 2, in texels
uniform int uMaxIter;
uniform float uOne;       // always 1.0; stops the compiler from "simplifying" df64 maths
layout(location = 0) out highp uint outValue;

const float ESC = ${ESCAPE_RADIUS.toFixed(1)};
const float ESC2 = ESC * ESC;

// Smooth (continuous) iteration count: n + 1 - log_d(log|z| / log R).
uint encode(int n, float mag2) {
#if FORMULA == 3
  const float LOG_D = 1.0986123; // log(3)
#else
  const float LOG_D = 0.6931472; // log(2)
#endif
  float v = float(n) + 1.0 - log(0.5 * log(mag2) / log(ESC)) / LOG_D;
  return uint(max(v, 0.0) * 256.0) + 1u;
}

#if DF64 == 0
// ---------- float32 ----------
vec2 fstep(vec2 z, vec2 c) {
  float a = z.x, b = z.y;
#if FORMULA == 1
  return vec2(a * a - b * b, 2.0 * abs(a) * abs(b)) + c;      // burning ship
#elif FORMULA == 2
  return vec2(a * a - b * b, -2.0 * a * b) + c;               // tricorn
#elif FORMULA == 3
  return vec2(a * a * a - 3.0 * a * b * b, 3.0 * a * a * b - b * b * b) + c; // power 3
#elif FORMULA == 4
  return vec2(a * a - b * b, -2.0 * abs(a) * b) + c;          // perpendicular
#elif FORMULA == 5
  return vec2(a * a - b * b, a * b) + c;                      // omlet
#elif FORMULA == 6
  return vec2(a * a - b * b + a, 2.0 * a * b + b) + c;        // linear term
#else
  return vec2(a * a - b * b, 2.0 * a * b) + c;                // mandelbrot
#endif
}

void main() {
  vec2 off = (gl_FragCoord.xy - uHalfSize) * uStep;
  vec2 c = (uCenterHi + off) + uCenterLo;
  vec2 z = c;
  for (int n = 0; n < uMaxIter; n++) {
    z = fstep(z, c);
    float m = dot(z, z);
    if (m > ESC2) { outValue = encode(n, m); return; }
  }
  outValue = 0u;
}

#else
// ---------- double-float (df64): x = hi + lo ----------
vec2 twoSum(float a, float b) {
  float s = a + b;
  float v = s * uOne - a;
  float e = (a - (s - v)) + (b - v);
  return vec2(s, e);
}
vec2 quickTwoSum(float a, float b) {
  float s = a + b;
  float e = b - (s * uOne - a);
  return vec2(s, e);
}
vec2 dsAdd(vec2 a, vec2 b) {
  vec2 s = twoSum(a.x, b.x);
  s.y += a.y + b.y;
  return quickTwoSum(s.x, s.y);
}
vec2 dsSub(vec2 a, vec2 b) { return dsAdd(a, -b); }
vec2 split(float a) {
  float t = 4097.0 * a;
  float hi = t * uOne - (t - a);
  return vec2(hi, a - hi);
}
vec2 twoProd(float a, float b) {
  float p = a * b;
  vec2 A = split(a), B = split(b);
  float e = ((A.x * B.x - p) + A.x * B.y + A.y * B.x) + A.y * B.y;
  return vec2(p, e);
}
vec2 dsMul(vec2 a, vec2 b) {
  vec2 p = twoProd(a.x, b.x);
  p.y += a.x * b.y + a.y * b.x;
  return quickTwoSum(p.x, p.y);
}
vec2 dsAbs(vec2 a) { return a.x < 0.0 ? -a : a; }

void dstep(inout vec2 a, inout vec2 b, vec2 ca, vec2 cb) {
  vec2 aa = dsMul(a, a), bb = dsMul(b, b), ab = dsMul(a, b);
  vec2 na, nb;
#if FORMULA == 1
  na = dsSub(aa, bb); nb = 2.0 * dsAbs(ab);                    // 2|a||b|
#elif FORMULA == 2
  na = dsSub(aa, bb); nb = -2.0 * ab;
#elif FORMULA == 3
  na = dsMul(a, dsSub(aa, dsMul(vec2(3.0, 0.0), bb)));         // a^3 - 3ab^2
  nb = dsMul(b, dsSub(dsMul(vec2(3.0, 0.0), aa), bb));         // 3a^2b - b^3
#elif FORMULA == 4
  na = dsSub(aa, bb); nb = -2.0 * (a.x < 0.0 ? -ab : ab);      // -2|a|b
#elif FORMULA == 5
  na = dsSub(aa, bb); nb = ab;
#elif FORMULA == 6
  na = dsAdd(dsSub(aa, bb), a); nb = dsAdd(2.0 * ab, b);
#else
  na = dsSub(aa, bb); nb = 2.0 * ab;
#endif
  a = dsAdd(na, ca);
  b = dsAdd(nb, cb);
}

void main() {
  vec2 off = (gl_FragCoord.xy - uHalfSize) * uStep;
  vec2 ca = dsAdd(vec2(uCenterHi.x, uCenterLo.x), vec2(off.x, 0.0));
  vec2 cb = dsAdd(vec2(uCenterHi.y, uCenterLo.y), vec2(off.y, 0.0));
  vec2 a = ca, b = cb;
  for (int n = 0; n < uMaxIter; n++) {
    dstep(a, b, ca, cb);
    float m = a.x * a.x + b.x * b.x;
    if (m > ESC2) { outValue = encode(n, m); return; }
  }
  outValue = 0u;
}
#endif
`;
}

const DISPLAY_SRC = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;

uniform usampler2D uTex0;   // front (complete)
uniform usampler2D uTex1;   // back (rows finished so far)
uniform vec3 uMap0;         // texel = screen * x + (y, z)
uniform vec3 uMap1;
uniform ivec2 uValid0;      // valid texel extent (width, rows); 0 = nothing
uniform ivec2 uValid1;
uniform float uMaxIter0;
uniform float uMaxIter1;
uniform sampler2D uPalette;
uniform float uScreenH;
uniform float uBright;
out vec4 fragColor;

vec3 insideColour() { return texture(uPalette, vec2(0.5 / 256.0, 0.5)).rgb; }

vec3 colourOf(uint raw, float maxIter) {
  if (raw == 0u) return insideColour();
  float v = float(raw - 1u) / 256.0;
  float t = clamp(v / maxIter, 0.0, 1.0);
  return min(texture(uPalette, vec2((t * 255.0 + 0.5) / 256.0, 0.5)).rgb * uBright, vec3(1.0));
}

// Bilinear: colour the 4 nearest texels, then blend (counts can't be filtered directly).
bool sampleJob(usampler2D tex, vec3 map, ivec2 valid, float maxIter, vec2 sp, out vec3 col) {
  col = vec3(0.0);
  if (valid.x <= 0 || valid.y <= 0) return false;
  vec2 q = sp * map.x + map.yz;
  if (q.x < 0.0 || q.y < 0.0 || q.x > float(valid.x) || q.y > float(valid.y)) return false;
  vec2 p = q - 0.5;
  vec2 fl = floor(p);
  vec2 f = p - fl;
  ivec2 hi = valid - 1;
  ivec2 i0 = clamp(ivec2(fl), ivec2(0), hi);
  ivec2 i1 = clamp(ivec2(fl) + 1, ivec2(0), hi);
  vec3 c00 = colourOf(texelFetch(tex, ivec2(i0.x, i0.y), 0).r, maxIter);
  vec3 c10 = colourOf(texelFetch(tex, ivec2(i1.x, i0.y), 0).r, maxIter);
  vec3 c01 = colourOf(texelFetch(tex, ivec2(i0.x, i1.y), 0).r, maxIter);
  vec3 c11 = colourOf(texelFetch(tex, ivec2(i1.x, i1.y), 0).r, maxIter);
  col = mix(mix(c00, c10, f.x), mix(c01, c11, f.x), f.y);
  return true;
}

void main() {
  vec2 sp = vec2(gl_FragCoord.x, uScreenH - gl_FragCoord.y); // device px from top-left
  vec3 col;
  if (sampleJob(uTex1, uMap1, uValid1, uMaxIter1, sp, col)) { fragColor = vec4(col, 1.0); return; }
  if (sampleJob(uTex0, uMap0, uValid0, uMaxIter0, sp, col)) { fragColor = vec4(col, 1.0); return; }
  fragColor = vec4(insideColour(), 1.0);
}`;

class FractalRenderer {
  constructor(canvas) {
    const gl = canvas.getContext('webgl2', { antialias: false, depth: false, stencil: false, alpha: false });
    if (!gl) throw new Error('WebGL2 is not available in this browser.');
    const hp = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT);
    if (!hp || hp.precision < 23) throw new Error('This GPU has no high-precision floats in shaders.');

    this.gl = gl;
    this.canvas = canvas;
    this.vao = gl.createVertexArray();
    this.programs = new Map();
    this.display = this._program(VERT_SRC, DISPLAY_SRC);
    this.slots = [null, null];
    this.frontSlot = 0;
    this.front = null; // {tw, th, step, cx, cy, maxIter, key}
    this.job = null;   // job in progress (renders into the other slot)
    this.W = 0;
    this.H = 0;

    this.paletteTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.paletteTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  // ── setup helpers ─────────────────────────────────────────────────────────
  _shader(type, src) {
    const gl = this.gl;
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(s);
      gl.deleteShader(s);
      throw new Error('Shader compile failed: ' + log);
    }
    return s;
  }

  _program(vsSrc, fsSrc) {
    const gl = this.gl;
    const p = gl.createProgram();
    gl.attachShader(p, this._shader(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(p, this._shader(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Program link failed: ' + gl.getProgramInfoLog(p));
    const u = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const name = gl.getActiveUniform(p, i).name;
      u[name] = gl.getUniformLocation(p, name);
    }
    return { p, u };
  }

  _computeProgram(formula, df64) {
    const id = FORMULA_IDS[formula] ?? 0;
    const key = id + ':' + (df64 ? 1 : 0);
    if (!this.programs.has(key)) this.programs.set(key, this._program(VERT_SRC, computeSource(id, df64)));
    return this.programs.get(key);
  }

  _makeSlot(w, h) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32UI, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!ok) throw new Error('Cannot render into an R32UI texture on this device.');
    return { tex, fbo };
  }

  // ── public API ────────────────────────────────────────────────────────────

  /** Resize the drawing buffer (device pixels). Drops any rendered frames. */
  resize(w, h) {
    w = Math.max(1, Math.round(w));
    h = Math.max(1, Math.round(h));
    if (w === this.W && h === this.H) return;
    const gl = this.gl;
    this.canvas.width = w;
    this.canvas.height = h;
    for (const s of this.slots) if (s) { gl.deleteTexture(s.tex); gl.deleteFramebuffer(s.fbo); }
    this.slots = [this._makeSlot(w, h), this._makeSlot(w, h)];
    this.W = w;
    this.H = h;
    this.front = null;
    this.job = null;
  }

  /** stops: array of [r, g, b] (0–255), spread evenly over the palette. */
  setPalette(stops) {
    const data = new Uint8Array(256 * 4);
    const n = stops.length;
    for (let i = 0; i < 256; i++) {
      const t = i / 255;
      const idx = Math.floor(t * (n - 1));
      const frac = t * (n - 1) - idx;
      const a = stops[idx], b = stops[idx + 1] || stops[idx];
      for (let k = 0; k < 3; k++) data[i * 4 + k] = Math.round(a[k] + (b[k] - a[k]) * frac);
      data[i * 4 + 3] = 255;
    }
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.paletteTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  }

  get busy() { return !!this.job; }
  get frontKey() { return this.front ? this.front.key : null; }
  get jobKey() { return this.job ? this.job.key : null; }

  /**
   * Start rendering a view. view: {cx, cy, zoom}; res: 0–1 fraction of full resolution.
   * The view is 4/zoom complex units wide across the full canvas width.
   */
  startJob(view, { res = 1, maxIter = 200, formula = 'mandelbrot', key = '' } = {}) {
    const tw = Math.max(1, Math.round(this.W * res));
    const th = Math.max(1, Math.round(this.H * res));
    const deviceStep = 4 / (view.zoom * this.W);
    this.job = {
      key, tw, th, formula,
      step: deviceStep * this.W / tw,
      cx: view.cx, cy: view.cy,
      maxIter: Math.max(1, Math.round(maxIter)),
      df64: deviceStep < DF64_STEP,  // decided by full-res step so moving and still frames match
      rowsDone: 0,
      started: performance.now(),
      res,
    };
  }

  /** Render up to `rows` more rows of the current job. Returns true if the job finished. */
  work(rows) {
    const j = this.job;
    if (!j) return false;
    const gl = this.gl;
    const n = Math.max(1, Math.min(Math.ceil(rows), j.th - j.rowsDone));
    const slot = this.slots[1 - this.frontSlot];
    const prog = this._computeProgram(j.formula, j.df64);

    gl.bindFramebuffer(gl.FRAMEBUFFER, slot.fbo);
    gl.viewport(0, 0, j.tw, j.th);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(0, j.rowsDone, j.tw, n);
    gl.useProgram(prog.p);
    gl.bindVertexArray(this.vao);
    const hiX = Math.fround(j.cx), hiY = Math.fround(j.cy);
    gl.uniform2f(prog.u.uCenterHi, hiX, hiY);
    gl.uniform2f(prog.u.uCenterLo, j.cx - hiX, j.cy - hiY);
    gl.uniform1f(prog.u.uStep, j.step);
    gl.uniform2f(prog.u.uHalfSize, j.tw / 2, j.th / 2);
    gl.uniform1i(prog.u.uMaxIter, j.maxIter);
    if (prog.u.uOne) gl.uniform1f(prog.u.uOne, 1.0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    j.rowsDone += n;
    if (j.rowsDone >= j.th) {
      j.elapsed = performance.now() - j.started;
      this.front = j;
      this.frontSlot = 1 - this.frontSlot;
      this.job = null;
      return true;
    }
    return false;
  }

  _map(t, view) {
    const A = (4 / (view.zoom * this.W)) / t.step;
    return [
      A,
      (view.cx - t.cx) / t.step + t.tw / 2 - (this.W / 2) * A,
      (view.cy - t.cy) / t.step + t.th / 2 - (this.H / 2) * A,
    ];
  }

  /** Draw the current state to the screen for `view`. */
  draw(view) {
    const gl = this.gl;
    const { p, u } = this.display;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.W, this.H);
    gl.useProgram(p);
    gl.bindVertexArray(this.vao);

    const f = this.front, j = this.job;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.slots[this.frontSlot].tex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.slots[1 - this.frontSlot].tex);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.paletteTex);
    gl.uniform1i(u.uTex0, 0);
    gl.uniform1i(u.uTex1, 1);
    gl.uniform1i(u.uPalette, 2);

    if (f) {
      gl.uniform3fv(u.uMap0, this._map(f, view));
      gl.uniform2i(u.uValid0, f.tw, f.th);
      gl.uniform1f(u.uMaxIter0, f.maxIter);
    } else {
      gl.uniform2i(u.uValid0, 0, 0);
    }
    if (j && j.rowsDone > 0) {
      gl.uniform3fv(u.uMap1, this._map(j, view));
      gl.uniform2i(u.uValid1, j.tw, j.rowsDone);
      gl.uniform1f(u.uMaxIter1, j.maxIter);
    } else {
      gl.uniform2i(u.uValid1, 0, 0);
    }
    gl.uniform1f(u.uScreenH, this.H);
    gl.uniform1f(u.uBright, ESCAPED_BRIGHTNESS);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Debug helper: raw values of the front texture at texel (x, y) (row 0 = top). */
  readFront(x, y) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.slots[this.frontSlot].fbo);
    const out = new Uint32Array(4);
    gl.readPixels(x, y, 1, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return out[0];
  }
}
