// julia.js
// Live Julia set preview: the Julia set of the current formula for the point c under the mouse
// (or the screen centre on touch screens), drawn in a small box.
//
// Every point c of the Mandelbrot set has a Julia set: iterate z -> f(z) + c starting from each
// pixel z instead of from c. Points inside the Mandelbrot set give connected Julia sets, points
// outside give "dust"; near the boundary they look like the area you are hovering.
//
// GPU use: the preview has its own small canvas and WebGL2 context, created when it is switched
// on and destroyed (context released) when it is switched off. While off it uses no GPU at all.
// While on it draws only when c, the formula, the palette or the brightness changes.

const JULIA_ITER = 300;
const JULIA_WIDTH = 3.6;           // complex units across the box

const JULIA_SRC = (formulaId) => `#version 300 es
precision highp float;
precision highp int;
#define FORMULA ${formulaId}
uniform vec2 uC;
uniform vec2 uHalf;      // canvas size / 2 (px)
uniform float uScale;    // complex units per px
uniform int uMaxIter;
uniform float uGamma;    // brightness curve
uniform float uBright;
uniform sampler2D uPalette;
uniform vec3 uInside;    // palette effects, as in the main view (without the flow)
uniform float uBands;
uniform int uCyclic;
out vec4 fragColor;

${FSTEP_F32}

void main() {
  // Same orientation as the main view: the imaginary part grows downwards.
  vec2 p = gl_FragCoord.xy - uHalf;
  vec2 z = vec2(p.x, -p.y) * uScale;
  for (int n = 0; n < uMaxIter; n++) {
    z = fstep(z, uC);
    float m = dot(z, z);
    if (m > 65536.0) {
      const float LOG_D = ${Math.log(FORMULA_DEGREE[formulaId] || 2).toFixed(7)};
      float v = float(n) + 1.0 - log(0.5 * log(m) / log(256.0)) / LOG_D;
      float t = pow(clamp(v / float(uMaxIter), 0.0, 1.0), uGamma);
      float s = (uBands > 1.0 ? sqrt(t) : t) * uBands;
      float q = uCyclic == 1 ? fract(s) : 1.0 - abs(1.0 - mod(s, 2.0));
      fragColor = vec4(min(texture(uPalette, vec2((q * 255.0 + 0.5) / 256.0, 0.5)).rgb * uBright, vec3(1.0)), 1.0);
      return;
    }
  }
  fragColor = vec4(uInside, 1.0);
}`;

class JuliaPreview {
  constructor(box) {
    this.box = box;                // container element; the canvas is created inside it
    this.canvas = null;
    this.gl = null;
    this.programs = new Map();
    this.paletteTex = null;
    this.state = { c: [0, 0], formula: 'mandelbrot', palette: null, brightness: 0.5 };
    this.drawn = '';               // signature of what is on the canvas
    this.pending = false;
  }

  get enabled() { return !!this.gl; }

  enable() {
    if (this.gl) return true;
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', { antialias: false, depth: false, stencil: false, alpha: false });
    if (!gl) return false;
    this.box.querySelector('.julia-canvas').appendChild(canvas);
    this.canvas = canvas;
    this.gl = gl;
    this.vao = gl.createVertexArray();
    this.paletteTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.paletteTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.uploadedPalette = null;
    this.drawn = '';
    this.box.classList.add('show');
    this._schedule();
    return true;
  }

  /** Switch off: destroy the context so the preview holds no GPU resources at all. */
  disable() {
    if (!this.gl) return;
    const lose = this.gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    this.canvas.remove();
    this.canvas = null;
    this.gl = null;
    this.programs.clear();
    this.box.classList.remove('show');
  }

  /** Update what to show; redraws (once per animation frame) only if something changed. */
  update(c, formula, palette, brightness) {
    this.state = { c, formula, palette, brightness };
    if (this.gl) this._schedule();
  }

  _schedule() {
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => { this.pending = false; this._draw(); });
  }

  _program(formula) {
    const gl = this.gl;
    const id = FORMULA_IDS[formula] ?? 0;
    if (this.programs.has(id)) return this.programs.get(id);
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VERT_SRC));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, JULIA_SRC(id)));
    gl.linkProgram(p);
    const u = {};
    for (const n of ['uC', 'uHalf', 'uScale', 'uMaxIter', 'uGamma', 'uBright', 'uPalette', 'uInside', 'uBands', 'uCyclic']) u[n] = gl.getUniformLocation(p, n);
    const prog = { p, u };
    this.programs.set(id, prog);
    return prog;
  }

  _draw() {
    const gl = this.gl;
    if (!gl) return;
    const { c, formula, palette, brightness } = this.state;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(this.canvas.clientWidth * dpr), h = Math.round(this.canvas.clientHeight * dpr);
    if (!w || !h) return;
    const sig = `${c[0]},${c[1]},${formula},${brightness},${w}x${h},${palette && palette.join()}`;
    if (sig === this.drawn) return;
    this.drawn = sig;
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }

    if (palette && palette !== this.uploadedPalette) {
      gl.bindTexture(gl.TEXTURE_2D, this.paletteTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, paletteTexels(palette));
      this.uploadedPalette = palette;
    }
    const { p, u } = this._program(formula);
    gl.viewport(0, 0, w, h);
    gl.useProgram(p);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.paletteTex);
    gl.uniform1i(u.uPalette, 0);
    gl.uniform2f(u.uC, c[0], c[1]);
    gl.uniform2f(u.uHalf, w / 2, h / 2);
    gl.uniform1f(u.uScale, JULIA_WIDTH / w);
    gl.uniform1i(u.uMaxIter, JULIA_ITER);
    // Classic look (t = count / maxIter) bent by the same brightness setting as the main view.
    gl.uniform1f(u.uGamma, 1 / Math.pow(2, brightness + 0.5));
    gl.uniform1f(u.uBright, ESCAPED_BRIGHTNESS);
    const fx = paletteFx(palette);
    gl.uniform3f(u.uInside, fx.inside[0] / 255, fx.inside[1] / 255, fx.inside[2] / 255);
    gl.uniform1f(u.uBands, fx.bands);
    gl.uniform1i(u.uCyclic, fx.cyclic ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
