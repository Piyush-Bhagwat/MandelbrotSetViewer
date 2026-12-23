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
// Precision modes (chosen per job from the device pixel step):
//  - MODE_F32:     plain float32, shallow zooms (pixel step >= DF64_STEP).
//  - MODE_PERTURB: perturbation theory for formulas in PERTURB_FORMULAS. One reference orbit
//                  is computed in arbitrary precision (orbit-worker.js, BigInt) and stored in
//                  a float texture; each pixel iterates only its float32 difference from it:
//                  dz' = dz * (2Z + dz) + dc. Zhuoran's rebasing (2021): when |Z + dz| < |dz|,
//                  or when the reference orbit runs out, continue with dz = Z + dz from
//                  reference index 0 (Z_0 = 0). So one reference serves the whole screen.
//                  float32 deltas underflow below ~1e-38, which limits zoom to ~1e31.
//  - MODE_DF64:    "double-float" maths (pairs of float32, ~48 bits) for the other formulas,
//                  which holds detail to roughly zoom 1e12.
// The view centre is a BigInt fixed-point number (bigfixed.js), so it never loses precision.

const FORMULA_IDS = {
  mandelbrot: 0, burning: 1, tricorn: 2, power3: 3, perpendicular: 4, omlet: 5, linear: 6,
  power4: 7, power5: 8, celtic: 9, buffalo: 10,
};
// Degree of each formula (by id), for the smooth iteration count: log_d(...).
const FORMULA_DEGREE = [2, 2, 2, 3, 2, 2, 2, 4, 5, 2, 2];
const ESCAPE_RADIUS = 256.0;
const DF64_STEP = 2e-5;
// BLA (bilinear approximation, Zhuoran / Heiland-Allen): while a pixel's delta dz is tiny next
// to the reference, l steps of the perturbation formula are linear in (dz, dc) to working
// precision: dz_{m+l} = A dz_m + B dc. A table of such steps (l = 1, 2, 4, ... built from the
// reference orbit) lets a pixel skip many iterations at once. Only for formulas whose step is
// complex-analytic (degree here); Tricorn's conjugate would need 2x2 real matrices.
const BLA_FORMULAS = { mandelbrot: 2, power3: 3, power4: 4 };
let BLA_EPS_FAST = 2 ** -24;                  // allowed relative size of the dropped terms (fast mode)
let BLA_EPS_PRECISE = 2 ** -44;               // ... precise mode (tested 2026-12-23: -40 left 0.1 % of pixels off at 1e31)
const BLA_MAX_LEVELS = 24;
let INTERIOR_EPS = 1e-8;                      // interior detection: |dz_n/dz_1|^2 below this = inside
const MODE_F32 = 0, MODE_DF64 = 1, MODE_PERTURB = 2, MODE_PERTURB_DF = 3;
const MODE_COST = [1, 10, 2, 14];             // rough cost of one iteration, relative to float32
const PERTURB_FORMULAS = new Set(['mandelbrot', 'tricorn', 'power3', 'power4']);
const PERTURB_MAX_ZOOM = 1e31;
const DF64_MAX_ZOOM = 120657239077606;
const ORBIT_TEX_W = 2048;                     // reference orbit texture width (texels)
const REF_EXTRA_BITS = 96;                    // working precision = log2(zoom) + this
const REF_ZOOM_HEADROOM = 1e6;                // compute refs for zooming this much deeper
const REF_MAX_DIST = 2;                       // reuse a ref up to this many view widths away

function maxZoomFor(formula) {
  return PERTURB_FORMULAS.has(formula) ? PERTURB_MAX_ZOOM : DF64_MAX_ZOOM;
}
const MIN_SPREAD = 2;           // iterations: least range of the colour stops (see _measureColour)
const ESCAPED_BRIGHTNESS = 1.25; // the CPU renderer brightened escaped pixels by ~1.1–1.4

// One step z -> f(z) + c of every formula in float32, selected by FORMULA (see FORMULA_IDS).
// Shared by the main float32 shader and the Julia preview (julia.js). The same formulas are in
// df64 (dstep below) and on the CPU (formulas.js): change them together.
const FSTEP_F32 = `vec2 fstep(vec2 z, vec2 c) {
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
#elif FORMULA == 7 || FORMULA == 8
  float a2 = a * a, b2 = b * b;
  vec2 z4 = vec2(a2 * a2 - 6.0 * a2 * b2 + b2 * b2, 4.0 * a * b * (a2 - b2));
#if FORMULA == 7
  return z4 + c;                                              // power 4
#else
  return vec2(z4.x * a - z4.y * b, z4.x * b + z4.y * a) + c;  // power 5
#endif
#elif FORMULA == 9
  return vec2(abs(a * a - b * b), 2.0 * a * b) + c;           // celtic
#elif FORMULA == 10
  return vec2(abs(a * a - b * b), -2.0 * abs(a * b)) + c;     // buffalo
#else
  return vec2(a * a - b * b, 2.0 * a * b) + c;                // mandelbrot
#endif
}
`;

const VERT_SRC = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

function computeSource(formulaId, mode, interiorEps = INTERIOR_EPS, bla = false) {
  return `#version 300 es
precision highp float;
precision highp int;
#define FORMULA ${formulaId}
#define MODE ${mode}
#define INTERIOR ${interiorEps > 0 ? 1 : 0}
#define BLA ${bla ? 1 : 0}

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
  const float LOG_D = ${Math.log(FORMULA_DEGREE[formulaId] || 2).toFixed(7)}; // log(degree)
  float v = float(n) + 1.0 - log(0.5 * log(mag2) / log(ESC)) / LOG_D;
  return uint(max(v, 0.0) * 256.0) + 1u;
}

// ---------- interior detection: stop early on pixels inside the set ----------
// Float32 mode only (shallow views), holomorphic formulas: der = |dz_n / dz_1|^2 is the
// product of |f'(z_k)|^2 along the orbit. It only shrinks for good when the orbit is pulled
// into an attracting cycle, i.e. the point is inside; once it is below INTERIOR_EPS the pixel
// is black and the loop stops. (Exterior orbits make it grow; overflow to inf or NaN never
// triggers.) |f'(z)|^2 for z^d is d^2 |z|^(2(d-1)), so it needs only |z|^2.
// Measured 2026-12-23 (progress.md): 2.7-9x faster on whole-set views, no pixel changed;
// in zoomed views the black pixels sit at the boundary, where |multiplier| ~ 1 and der falls
// too slowly to help, so the deep modes don't use it (it cost them up to 10 %). 1e-3 gave
// wrong black pixels; 1e-6 none in 67 tests; 1e-8 keeps a margin.
#if INTERIOR && MODE == 0 && (FORMULA == 0 || FORMULA == 2)
#define DERIV2(m) (4.0 * (m))
#elif INTERIOR && MODE == 0 && FORMULA == 3
#define DERIV2(m) (9.0 * (m) * (m))
#elif INTERIOR && MODE == 0 && FORMULA == 7
#define DERIV2(m) (16.0 * (m) * (m) * (m))
#elif INTERIOR && MODE == 0 && FORMULA == 8
#define DERIV2(m) (25.0 * (m) * (m) * (m) * (m))
#endif
const float INTERIOR_EPS = ${(interiorEps || 1).toExponential()};

// Mandelbrot only, all modes (one test per pixel): the main cardioid and the period-2 bulb.
// The 1e-5 margin is far above float32 rounding of c, so an outside point is never called
// inside (pixels within the margin just iterate as before).
bool inMainBulbs(vec2 c) {
#if INTERIOR && FORMULA == 0
  float x = c.x - 0.25, y2 = c.y * c.y;
  float q = x * x + y2;
  if (q * (q + x) < 0.25 * y2 - 1e-5) return true;
  vec2 d = c + vec2(1.0, 0.0);
  return dot(d, d) < 0.0625 - 1e-5;
#else
  return false;
#endif
}

#if MODE == 0
// ---------- float32 ----------
${FSTEP_F32}
void main() {
  vec2 off = (gl_FragCoord.xy - uHalfSize) * uStep;
  vec2 c = (uCenterHi + off) + uCenterLo;
  if (inMainBulbs(c)) { outValue = 0u; return; }
  vec2 z = c;
#ifdef DERIV2
  float der = 1.0;
#endif
  for (int n = 0; n < uMaxIter; n++) {
    z = fstep(z, c);
    float m = dot(z, z);
    if (m > ESC2) { outValue = encode(n, m); return; }
#ifdef DERIV2
    der *= DERIV2(m);
    if (der < INTERIOR_EPS) { outValue = 0u; return; }
#endif
  }
  outValue = 0u;
}

#endif

#if MODE == 1 || MODE == 3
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

#endif

#if MODE == 1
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
#elif FORMULA == 7 || FORMULA == 8
  vec2 r2 = dsSub(aa, bb), i2 = 2.0 * ab;                      // z^2
  vec2 r4 = dsSub(dsMul(r2, r2), dsMul(i2, i2));               // z^4
  vec2 i4 = 2.0 * dsMul(r2, i2);
#if FORMULA == 7
  na = r4; nb = i4;
#else
  na = dsSub(dsMul(r4, a), dsMul(i4, b));                      // z^5 = z^4 z
  nb = dsAdd(dsMul(r4, b), dsMul(i4, a));
#endif
#elif FORMULA == 9
  na = dsAbs(dsSub(aa, bb)); nb = 2.0 * ab;                    // celtic
#elif FORMULA == 10
  na = dsAbs(dsSub(aa, bb)); nb = -2.0 * dsAbs(ab);            // buffalo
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
  if (inMainBulbs(vec2(ca.x, cb.x))) { outValue = 0u; return; }
  vec2 a = ca, b = cb;
  for (int n = 0; n < uMaxIter; n++) {
    dstep(a, b, ca, cb);
    float m = a.x * a.x + b.x * b.x;
    if (m > ESC2) { outValue = encode(n, m); return; }
  }
  outValue = 0u;
}

#endif

#if MODE >= 2
// ---------- perturbation against a reference orbit ----------
uniform highp sampler2D uOrbit;   // Z_0, Z_1, ... as (re.hi, im.hi, re.lo, im.lo), ${ORBIT_TEX_W} per row
uniform int uRefLen;              // number of stored reference points
uniform vec2 uRefOffset;          // job centre - reference point (complex units), high part
uniform vec2 uRefOffsetLo;        // ... low part (precise mode)
uniform vec2 uStepLo;             // uStep = hi, this = lo (precise mode)

vec4 refZ4(int m) { return texelFetch(uOrbit, ivec2(m % ${ORBIT_TEX_W}, m / ${ORBIT_TEX_W}), 0); }
vec2 refZ(int m) { return refZ4(m).xy; }

#if BLA
// BLA table (see _buildBla): level k holds steps of 2^k iterations starting at reference index
// m = 1 + j 2^k. R is the largest delta (max-norm, times uBlaScale) for which a step is valid;
// it never grows with the level at the same m, so the search stops at the first invalid level.
uniform highp sampler2D uBlaR;    // per entry: (R fast, R precise)
uniform highp sampler2D uBlaC;    // 2 texels per entry: (A.re, A.im, B.re, B.im) high parts, low parts
uniform int uBlaLevels;           // 0 = no table
uniform int uBlaOff[${BLA_MAX_LEVELS}];
uniform int uBlaCount[${BLA_MAX_LEVELS}];
uniform float uBlaScale;          // delta units -> table units
ivec2 blaAt(int e) { return ivec2(e % ${ORBIT_TEX_W}, e / ${ORBIT_TEX_W}); }
// After a failed search the delta has usually outgrown the table until the next rebase, and a
// failed search costs about a fast step, so wait this many iterations before the next one.
const int BLA_RETRY = 16;
// Level 0 (one step) is never used: it costs more than the plain step it replaces.
int blaFind(int m, float dn) {
  int mm = m - 1, best = -1;
  if (mm < 0) return -1;
  for (int k = 1; k < uBlaLevels; k++) {
    if ((mm & ((1 << k) - 1)) != 0) break;
    int j = mm >> k;
    if (j >= uBlaCount[k]) break;
#if MODE == 2
    float R = texelFetch(uBlaR, blaAt(uBlaOff[k] + j), 0).x;
#else
    float R = texelFetch(uBlaR, blaAt(uBlaOff[k] + j), 0).y;
#endif
    if (!(dn < R)) break;
    best = k;
  }
  return best;
}
#endif
#endif

#if MODE == 2
// Fast mode: float32 deltas (used while moving).
vec2 cmul(vec2 a, vec2 b) { return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }

// dz' = f(Z + dz) - f(Z) + dc
// F with dz' = dz F + dc (before Tricorn's conjugate); see pfactorD.
vec2 pfactor(vec2 Z, vec2 dz) {
#if FORMULA == 3
  return 3.0 * cmul(Z, Z) + 3.0 * cmul(Z, dz) + cmul(dz, dz);
#elif FORMULA == 7
  vec2 Z2 = cmul(Z, Z), d2 = cmul(dz, dz);
  return 4.0 * cmul(Z2, Z) + 6.0 * cmul(Z2, dz) + 4.0 * cmul(Z, d2) + cmul(d2, dz);
#else
  return 2.0 * Z + dz;
#endif
}

vec2 pstep(vec2 Z, vec2 dz, vec2 dc) {
#if FORMULA == 2
  vec2 t = cmul(dz, 2.0 * Z + dz);                                 // tricorn: conj(z^2)
  return vec2(t.x, -t.y) + dc;
#elif FORMULA == 3
  return cmul(dz, 3.0 * cmul(Z, Z) + 3.0 * cmul(Z, dz) + cmul(dz, dz)) + dc; // z^3
#elif FORMULA == 7
  vec2 Z2 = cmul(Z, Z), d2 = cmul(dz, dz);                          // z^4
  return cmul(dz, 4.0 * cmul(Z2, Z) + 6.0 * cmul(Z2, dz) + 4.0 * cmul(Z, d2) + cmul(d2, dz)) + dc;
#else
  return cmul(dz, 2.0 * Z + dz) + dc;                              // z^2
#endif
}

void main() {
  vec2 dc = uRefOffset + (gl_FragCoord.xy - uHalfSize) * uStep;
  // Same start as the other modes: z_1 = c, i.e. reference index 1 (Z_1 = C) and dz = dc.
  int m = 1;
  vec2 Zm = refZ(1);
  if (inMainBulbs(Zm + dc)) { outValue = 0u; return; }   // Z_1 = C, so c = Z_1 + dc
  vec2 dz = dc;
  int it = 0;                       // iterations done (a BLA step counts as several)
#if BLA
  int blaNext = uBlaLevels > 1 ? 0 : uMaxIter;      // next iteration to look for a BLA step
#endif
  while (it < uMaxIter) {
    int l = 1;
#if BLA
    int k = -1;
    if (it >= blaNext) {
      k = blaFind(m, max(abs(dz.x), abs(dz.y)) * uBlaScale);
      if (k < 0) blaNext = it + BLA_RETRY;
    }
    if (k >= 0) {
      vec4 ab = texelFetch(uBlaC, blaAt(2 * (uBlaOff[k] + ((m - 1) >> k))), 0);
      dz = cmul(ab.xy, dz) + cmul(ab.zw, dc);
      l = 1 << k;
    } else
#endif
    dz = pstep(Zm, dz, dc);
    m += l;
    it += l;
    Zm = refZ(m);
    vec2 z = Zm + dz;
    float mag = dot(z, z);
    if (mag > ESC2) { outValue = encode(it - 1, mag); return; }
    // Rebase (compare with max-norms: squares of tiny deltas would underflow).
    vec2 az = abs(z), ad = abs(dz);
    if (max(az.x, az.y) < max(ad.x, ad.y) || m >= uRefLen - 1) {
      dz = z;
      m = 0;
      Zm = vec2(0.0);
#if BLA
      if (uBlaLevels > 1) blaNext = 0;
#endif
    }
  }
  outValue = 0u;
}
#endif

#if MODE == 3
// Precise mode (still frames): df64 deltas and a df64 reference orbit (~48 bits).
// float32 deltas drift on long-lived pixels in chaotic areas (checked against BigInt).
// Deltas are stored scaled, w = dz / uScale (uScale = 2^k near step * 2^24), so their
// low parts never fall below float32's normal range (~1e-38), which GPUs flush to zero.
uniform float uScale;      // S, a power of two
uniform float uInvScale;   // 1 / S

void cdMul(vec2 ar, vec2 ai, vec2 br, vec2 bi, out vec2 rr, out vec2 ri) {
  rr = dsSub(dsMul(ar, br), dsMul(ai, bi));
  ri = dsAdd(dsMul(ar, bi), dsMul(ai, br));
}

// w' = (f(Z + S w) - f(Z)) / S + wc, all df64 complex (re, im)
// The step is w' = w F + wc with F = (f(Z + dz) - f(Z)) / dz (conjugated for Tricorn).
// pfactorD gives F; a BLA step has the same form with F = A and wc times B, so both paths
// share the expensive multiply (pixels of a GPU warp that take different paths wait for
// each other otherwise).
void pfactorD(vec2 Zr, vec2 Zi, vec2 wr, vec2 wi, out vec2 sr, out vec2 si) {
  vec2 dr = uScale * wr, di = uScale * wi;          // dz = S w (exact: S is a power of two)
#if FORMULA == 3
  vec2 z2r, z2i, zdr, zdi, d2r, d2i;
  cdMul(Zr, Zi, Zr, Zi, z2r, z2i);
  cdMul(Zr, Zi, dr, di, zdr, zdi);
  cdMul(dr, di, dr, di, d2r, d2i);
  vec2 three = vec2(3.0, 0.0);
  sr = dsAdd(dsAdd(dsMul(three, z2r), dsMul(three, zdr)), d2r);  // 3Z^2 + 3Z dz + dz^2
  si = dsAdd(dsAdd(dsMul(three, z2i), dsMul(three, zdi)), d2i);
#elif FORMULA == 7
  vec2 z2r, z2i, z3r, z3i, d2r, d2i, d3r, d3i, a1r, a1i, a2r, a2i;
  cdMul(Zr, Zi, Zr, Zi, z2r, z2i);
  cdMul(z2r, z2i, Zr, Zi, z3r, z3i);                // Z^3
  cdMul(dr, di, dr, di, d2r, d2i);
  cdMul(d2r, d2i, dr, di, d3r, d3i);                // dz^3
  cdMul(z2r, z2i, dr, di, a1r, a1i);                // Z^2 dz
  cdMul(Zr, Zi, d2r, d2i, a2r, a2i);                // Z dz^2
  vec2 four = vec2(4.0, 0.0), six = vec2(6.0, 0.0);
  sr = dsAdd(dsAdd(dsMul(four, z3r), dsMul(six, a1r)), dsAdd(dsMul(four, a2r), d3r)); // 4Z^3 + 6Z^2 dz + 4Z dz^2 + dz^3
  si = dsAdd(dsAdd(dsMul(four, z3i), dsMul(six, a1i)), dsAdd(dsMul(four, a2i), d3i));
#else
  sr = dsAdd(2.0 * Zr, dr);                         // 2Z + dz
  si = dsAdd(2.0 * Zi, di);
#endif
}

void pstepD(vec2 Zr, vec2 Zi, inout vec2 wr, inout vec2 wi, vec2 cr, vec2 ci) {
  vec2 sr, si, tr, ti;
  pfactorD(Zr, Zi, wr, wi, sr, si);
  cdMul(wr, wi, sr, si, tr, ti);
#if FORMULA == 2
  ti = -ti;                                         // tricorn: conj
#endif
  wr = dsAdd(tr, cr);
  wi = dsAdd(ti, ci);
}

void main() {
  // wc = dc / S; uRefOffset(+Lo) and uStep(+Lo) are already divided by S.
  vec2 st = vec2(uStep, uStepLo.x);
  vec2 cr = dsAdd(vec2(uRefOffset.x, uRefOffsetLo.x), dsMul(vec2(gl_FragCoord.x - uHalfSize.x, 0.0), st));
  vec2 ci = dsAdd(vec2(uRefOffset.y, uRefOffsetLo.y), dsMul(vec2(gl_FragCoord.y - uHalfSize.y, 0.0), st));
  int m = 1;
  vec4 Z = refZ4(1);
  if (inMainBulbs(Z.xy + uScale * vec2(cr.x, ci.x))) { outValue = 0u; return; }
  vec2 wr = cr, wi = ci;
  int it = 0;                       // iterations done (a BLA step counts as several)
#if BLA
  int blaNext = uBlaLevels > 1 ? 0 : uMaxIter;      // next iteration to look for a BLA step
#endif
  while (it < uMaxIter) {
    int l = 1;
    bool skipped = false;
#if BLA
    int k = -1;
    if (it >= blaNext) {
      k = blaFind(m, max(abs(wr.x), abs(wi.x)) * uBlaScale);
      if (k < 0) blaNext = it + BLA_RETRY;
    }
    vec2 sr, si, ar = cr, ai = ci;
    vec4 h, lo;
    if (k >= 0) {
      int e = 2 * (uBlaOff[k] + ((m - 1) >> k));
      h = texelFetch(uBlaC, blaAt(e), 0);
      lo = texelFetch(uBlaC, blaAt(e + 1), 0);
      sr = vec2(h.x, lo.x); si = vec2(h.y, lo.y);    // A
      l = 1 << k;
    } else {
      pfactorD(Z.xz, Z.yw, wr, wi, sr, si);         // one plain step
    }
    vec2 tr, ti;
    cdMul(wr, wi, sr, si, tr, ti);                  // w F (shared by both paths)
    if (k >= 0) cdMul(vec2(h.z, lo.z), vec2(h.w, lo.w), cr, ci, ar, ai);   // B wc
    wr = dsAdd(tr, ar);
    wi = dsAdd(ti, ai);
    skipped = true;
#endif
    if (!skipped) pstepD(Z.xz, Z.yw, wr, wi, cr, ci);
    m += l;
    it += l;
    Z = refZ4(m);
    vec2 dr = uScale * wr, di = uScale * wi;
    vec2 zr = dsAdd(Z.xz, dr), zi = dsAdd(Z.yw, di);
    float mag = zr.x * zr.x + zi.x * zi.x;
    if (mag > ESC2) { outValue = encode(it - 1, mag); return; }
    if (max(abs(zr.x), abs(zi.x)) < max(abs(dr.x), abs(di.x)) || m >= uRefLen - 1) {
      wr = uInvScale * zr;
      wi = uInvScale * zi;
      m = 0;
      Z = vec4(0.0);
#if BLA
      if (uBlaLevels > 1) blaNext = 0;
#endif
    }
  }
  outValue = 0u;
}
#endif
`;
}

// Colouring: histogram matching. The escape counts of the last full frame are measured at the
// quantiles COLOUR_P, and quantile p is drawn at palette position COLOUR_T[p]. COLOUR_T is the
// distribution of the classic view (Mandelbrot at zoom 1, t = count / maxIter), so the home view
// keeps its original look and every deep view gets the same balance of dark and bright, however
// narrow or wide its range of counts is. Brightness b bends it: t' = t ^ (1 / 2^b).
const COLOUR_P = [0, .05, .1, .2, .3, .4, .5, .6, .7, .8, .85, .9, .93, .95, .97, .98, .99, .995, .998, .999, 1];
const COLOUR_T = [0.013, 0.0143, 0.0149, 0.0158, 0.0168, 0.0179, 0.0191, 0.0207, 0.0232, 0.0276, 0.0316,
  0.0389, 0.0476, 0.0583, 0.0816, 0.1098, 0.1826, 0.3046, 0.5193, 0.6753, 0.9963];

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
uniform float uStopV[${COLOUR_P.length}]; // escape counts at fixed quantiles of the last full frame ...
uniform float uStopT[${COLOUR_P.length}]; // ... and the palette position each one maps to
uniform sampler2D uPalette;
uniform float uScreenH;
uniform float uBright;
// Palette effects (palettes.js paletteFx): living colours shift the palette along the counts.
uniform vec3 uInside;       // colour inside the set
uniform float uBands;       // palette repeats from the outside in
uniform int uCyclic;        // 1: the palette wraps around; 0: it is mirrored at each end
uniform int uEven;          // 1: bands follow screen area (quantiles) half-way, so they spread evenly
uniform float uPhase;       // living colours: how far the palette has flowed (period 2)
uniform float uFlowAmp;     // living colours on other palettes: ripple strength (0 = off)
// Stars (Space palette): 4 layers of star cells fixed in the complex plane, see starLayers().
uniform int uStars;
uniform vec2 uHalf;         // screen centre (device px) = view centre
uniform float uDpr;
uniform vec4 uStarA[4];     // (cell x, cell y of the view centre within its cell, cells per device px, weight)
uniform ivec3 uStarI[4];    // (cell index of the view centre mod 4096 in x, y; layer id)
out vec4 fragColor;

vec3 insideColour() { return uInside; }

// Palette colour at position t (0..1 from the outside in), with bands and flow. Subtracting the
// phase (wrap-around palettes only) moves every colour towards higher counts, so the bands
// drift in towards the set.
vec3 paletteAt(float t) {
  float s = t * uBands - (uCyclic == 1 ? uPhase : 0.0);
  float p = uCyclic == 1 ? fract(s) : 1.0 - abs(1.0 - mod(s, 2.0));
  return texture(uPalette, vec2((p * 255.0 + 0.5) / 256.0, 0.5)).rgb;
}

uvec2 pcg2d(uvec2 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * 1664525u; v.y += v.x * 1664525u;
  v = v ^ (v >> 16u);
  v.x += v.y * 1664525u; v.y += v.x * 1664525u;
  v = v ^ (v >> 16u);
  return v;
}

// At most one star per cell, kept away from the cell edges so it is never cut off.
vec3 starsAt(vec2 sp) {
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    vec4 a = uStarA[i];
    if (a.w <= 0.0) continue;
    vec2 g = (sp - uHalf) * a.z + a.xy;
    vec2 fl = floor(g);
    ivec2 cell = (ivec2(fl) + uStarI[i].xy) & 4095;
    uvec2 h = pcg2d(uvec2(cell) + uvec2(uint(uStarI[i].z) * 4099u, uint(uStarI[i].z) * 977u));
    if (float(h.x & 0xffffu) / 65535.0 > 0.32) continue;            // ~1 cell in 3 has a star
    vec2 pos = 0.2 + 0.6 * vec2(float((h.x >> 16u) & 0xffu), float(h.y & 0xffu)) / 255.0;
    float mag = float((h.y >> 8u) & 0xffu) / 255.0;
    mag = mag * mag * mag;                                           // few bright, many faint
    float d = length(g - fl - pos) / a.z / uDpr;                     // distance in CSS px
    float r = 0.55 + 0.75 * mag;
    float b = exp(-d * d / (r * r)) * (0.25 + 0.75 * mag) * (0.55 + 0.15 * float(i));
    vec3 tint = mix(vec3(0.70, 0.80, 1.0), vec3(1.0, 0.88, 0.72), float(h.y >> 24u) / 255.0);
    sum += tint * b * a.w;
  }
  return sum;
}

// rgb + how "empty" the pixel is (1 = inside or a flat dark area, where stars may show).
vec4 colourOf(uint raw) {
  if (raw == 0u) return vec4(insideColour(), 1.0);
  float v = float(raw - 1u) / 256.0;
  // Piecewise-linear count -> palette position through the quantile stops.
  const float P[${COLOUR_P.length}] = float[](${COLOUR_P.map(x => x.toFixed(3)).join(', ')});
  float t = uStopT[0] * clamp(v / max(uStopV[0], 1e-3), 0.0, 1.0);
  float q = 0.0;              // share of the screen with a lower count (quantile)
  for (int k = 0; k < ${COLOUR_P.length - 1}; k++) {
    if (v > uStopV[k]) {
      float f = min((v - uStopV[k]) / max(uStopV[k + 1] - uStopV[k], 1e-3), 1.0);
      t = mix(uStopT[k], uStopT[k + 1], f);
      q = mix(P[k], P[k + 1], f);
    }
  }
  // Past the brightest pixel of the last frame: keep going up at the last slope.
  int L = ${COLOUR_P.length - 1};
  if (v > uStopV[L]) t = uStopT[L] + (v - uStopV[L]) / max(uStopV[L] - uStopV[0], 1.0) * (1.0 - uStopT[L]);
  t = clamp(t, 0.0, 1.0);
  // Most of the screen has a low t, so banded palettes would show one flat band there: they
  // use half quantile (equal area per band), half sqrt(t) (more bands near the set).
  float even = 0.5 * q + 0.5 * sqrt(t);
  float pos = uEven == 1 ? even : t;
  // Palettes that don't wrap can't flow without the dark background cycling through every
  // colour; there, living colours are ripples of +-40 % that travel in towards the set.
  if (uCyclic == 0 && uFlowAmp > 0.0) {
    pos = clamp(pos * (1.0 + 0.4 * uFlowAmp * sin(6.2831853 * (even * 3.0 - uPhase))), 0.0, 1.0);
  }
  vec3 c = min(paletteAt(pos) * uBright, vec3(1.0));
  return vec4(c, 1.0 - smoothstep(0.08, 0.22, t));
}

// Bilinear: colour the 4 nearest texels, then blend (counts can't be filtered directly).
bool sampleJob(usampler2D tex, vec3 map, ivec2 valid, vec2 sp, out vec4 col) {
  col = vec4(0.0);
  if (valid.x <= 0 || valid.y <= 0) return false;
  vec2 q = sp * map.x + map.yz;
  if (q.x < 0.0 || q.y < 0.0 || q.x > float(valid.x) || q.y > float(valid.y)) return false;
  vec2 p = q - 0.5;
  vec2 fl = floor(p);
  vec2 f = p - fl;
  ivec2 hi = valid - 1;
  ivec2 i0 = clamp(ivec2(fl), ivec2(0), hi);
  ivec2 i1 = clamp(ivec2(fl) + 1, ivec2(0), hi);
  vec4 c00 = colourOf(texelFetch(tex, ivec2(i0.x, i0.y), 0).r);
  vec4 c10 = colourOf(texelFetch(tex, ivec2(i1.x, i0.y), 0).r);
  vec4 c01 = colourOf(texelFetch(tex, ivec2(i0.x, i1.y), 0).r);
  vec4 c11 = colourOf(texelFetch(tex, ivec2(i1.x, i1.y), 0).r);
  col = mix(mix(c00, c10, f.x), mix(c01, c11, f.x), f.y);
  return true;
}

void main() {
  vec2 sp = vec2(gl_FragCoord.x, uScreenH - gl_FragCoord.y); // device px from top-left
  vec4 col;
  if (!sampleJob(uTex1, uMap1, uValid1, sp, col) && !sampleJob(uTex0, uMap0, uValid0, sp, col)) {
    col = vec4(insideColour(), 1.0);
  }
  vec3 rgb = col.rgb;
  if (uStars == 1 && col.a > 0.0) rgb = min(rgb + starsAt(sp) * col.a, vec3(1.0));
  fragColor = vec4(rgb, 1.0);
}`;

// Max-reduction over 8x8 blocks: finds the pixel with the highest iteration count
// (inside = highest of all) and its position, without reading the whole frame back.
// Output RG32UI: R = key (raw count, inside -> 0xFFFFFFFF), G = pixel index y * width + x.
const REDUCE_SRC = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
uniform usampler2D uSrc;
uniform ivec2 uSrcSize;     // valid area of the source
uniform int uFirst;         // 1: source is the R32UI job texture; 0: an RG32UI reduction level
uniform int uIndexW;        // job width, for the pixel index
layout(location = 0) out highp uvec2 outVal;
void main() {
  ivec2 base = ivec2(gl_FragCoord.xy) * 8;
  uvec2 best = uvec2(0u);
  bool any = false;
  for (int dy = 0; dy < 8; dy++) {
    for (int dx = 0; dx < 8; dx++) {
      ivec2 p = base + ivec2(dx, dy);
      if (p.x >= uSrcSize.x || p.y >= uSrcSize.y) continue;
      uvec2 v;
      if (uFirst == 1) {
        uint raw = texelFetch(uSrc, p, 0).r;
        v = uvec2(raw == 0u ? 0xFFFFFFFFu : raw, uint(p.y * uIndexW + p.x));
      } else {
        v = texelFetch(uSrc, p, 0).rg;
      }
      if (!any || v.x > best.x) { best = v; any = true; }
    }
  }
  outVal = best;
}`;

/** 256 RGBA texels for a palette: stops ([r, g, b], 0–255) spread evenly over 0..1. */
function paletteTexels(stops) {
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
  return data;
}

// ── Dream style: post-processing of the coloured picture ────────────────────
// The display pass draws into an offscreen texture; a quarter-size copy keeps only the bright
// parts and is blurred (the glow); the composite pass adds the glow, splits the colours a
// little towards the edges, slowly turns the hues, lifts the shadows softly and darkens the
// corners. Everything is relative to the picture's size, so big images look like the screen.
const DREAM_BLOOM_MAX = 1024;   // glow texture width at most (texels)

// Bright pass + downsample: 4 bilinear taps (covering 4×4 source texels at lod uLod).
const DREAM_BRIGHT_SRC = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
uniform vec2 uTexel;       // one source texel at lod uLod, in uv
uniform vec2 uSize;        // target size (px)
uniform float uLod;
out vec4 fragColor;
void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  vec3 c = textureLod(uSrc, uv + uTexel * vec2(-1.0, -1.0), uLod).rgb + textureLod(uSrc, uv + uTexel * vec2(1.0, -1.0), uLod).rgb
         + textureLod(uSrc, uv + uTexel * vec2(-1.0, 1.0), uLod).rgb + textureLod(uSrc, uv + uTexel * vec2(1.0, 1.0), uLod).rgb;
  c *= 0.25;
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  fragColor = vec4(c * (0.25 + 0.75 * smoothstep(0.05, 0.6, l)), 1.0); // some soft focus everywhere, more glow where bright
}`;

// Separable 9-tap Gaussian, run horizontally then vertically.
const DREAM_BLUR_SRC = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
uniform vec2 uDir;         // one step, in uv
uniform vec2 uSize;
out vec4 fragColor;
void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  vec3 c = texture(uSrc, uv).rgb * 0.227027;
  c += (texture(uSrc, uv + uDir * 1.384615).rgb + texture(uSrc, uv - uDir * 1.384615).rgb) * 0.316216;
  c += (texture(uSrc, uv + uDir * 3.230769).rgb + texture(uSrc, uv - uDir * 3.230769).rgb) * 0.070270;
  fragColor = vec4(c, 1.0);
}`;

const DREAM_COMPOSITE_SRC = `#version 300 es
precision highp float;
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform vec2 uFull;        // size of the whole picture (px)
uniform vec2 uOffset;      // this tile's origin in the picture (px)
uniform float uTime;       // seconds
uniform int uFlipY;        // 1: the scene texture has its first row at the top (uploaded image)
out vec4 fragColor;

vec3 hueTurn(vec3 c, float a) {   // rotate the hue around the grey axis (YIQ)
  const mat3 toYIQ = mat3(0.299, 0.596, 0.211, 0.587, -0.274, -0.523, 0.114, -0.322, 0.312);
  const mat3 toRGB = mat3(1.0, 1.0, 1.0, 0.956, -0.272, -1.106, 0.621, -0.647, 1.703);
  vec3 yiq = toYIQ * c;
  float cs = cos(a), sn = sin(a);
  yiq.yz = mat2(cs, sn, -sn, cs) * yiq.yz;
  return toRGB * yiq;
}

void main() {
  vec2 uv = (gl_FragCoord.xy + uOffset) / uFull;
  vec2 d = uv - 0.5;
  d.x *= uFull.x / uFull.y;               // round, not stretched with the screen
  float r2 = dot(d, d);
  // Colour fringe: red and blue drift apart towards the edges.
  vec2 off = (uv - 0.5) * r2 * 0.018;
  vec2 su = uFlipY == 1 ? vec2(uv.x, 1.0 - uv.y) : uv;
  vec2 so = uFlipY == 1 ? vec2(off.x, -off.y) : off;
  vec3 c = vec3(texture(uScene, su + so).r, texture(uScene, su).g, texture(uScene, su - so).b);
  // Glow, gently breathing, added as "screen" so it never clips hard.
  vec3 b = texture(uBloom, uv).rgb * (0.9 + 0.25 * sin(uTime * 0.45));
  c = mix(c, b, 0.18);                                   // soft focus
  float bl = dot(b, vec3(0.299, 0.587, 0.114));
  c = 1.0 - (1.0 - c) * (1.0 - min(b * (2.2 / (1.0 + 5.0 * bl)), 1.0)); // less where already bright
  // Slow hue drift (a full turn in ~2.5 minutes, swaying a little), a touch more saturation.
  c = hueTurn(c, uTime * 0.042 + 0.25 * sin(uTime * 0.11));
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  c = mix(vec3(l), c, 1.18);
  // Soft lift of the shadows (a haze), then a vignette.
  c = mix(c, sqrt(max(c, 0.0)), 0.3);
  c *= mix(1.0, 0.35, smoothstep(0.05, 0.5, r2));
  fragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

class FractalRenderer {
  // stars: draw stars in empty areas (Space palette); dpr: device px per CSS px (set by app.js)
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

    // Perturbation: reference orbit texture, worker, and a small buffer for picking references.
    this.orbitTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.orbitTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    this.ref = null;         // {cx, cy (BigInt fixed), formula, len, escaped, maxIter, bits, improved}
    this.refPending = null;  // request in flight
    this.refSeq = 0;
    this.improveStreak = 0;  // consecutive "better reference" requests (safety cap)
    this.improveBlocked = false; // the last improvement didn't give a longer orbit: stop here
    this.interior = true;        // interior detection in the compute shaders (false: off, for A/B tests)
    this.blaOn = true;           // BLA in the perturbation shaders (false: off, for A/B tests)
    this.bla = null;             // table for this.ref (see _buildBla)
    this.refOrbit = null;        // the reference orbit as uploaded (hi/lo float32 pairs)
    this.blaRTex = this._floatTex(gl.RG32F, 1, 1, gl.RG, new Float32Array(2));
    this.blaCTex = this._floatTex(gl.RGBA32F, 1, 1, gl.RGBA, new Float32Array(4));
    this.onChange = null;    // called when a reference arrives (the app requests a frame)
    this.orbitWorker = new Worker('orbit-worker.js?v=58'); // bump ?v= together with index.html
    this.orbitWorker.onmessage = e => this._onRef(e.data);
    this.orbitWorker.onerror = e => { console.error('orbit worker:', e.message); this.refPending = null; };
    this.pick = null;        // {tex, fbo, w, h} small R32UI copy for the colour range
    this.reduce = this._program(VERT_SRC, REDUCE_SRC);
    this.reduceLevels = new Map(); // "w x h" -> {tex, fbo}

    // Colour mapping (see COLOUR_P): count quantiles of the last full frame, eased, not jumped.
    this.stops = null;       // Float32Array of counts used for drawing
    this.stopsTarget = null;
    this.stopsTime = 0;
    this.insideFraction = 0; // of the last full frame (for the "raise Detail" hint)
    this.lastMoveMeasure = 0;
    this.movePick = null;    // {tex, fbo, pbo, w, h} for asynchronous readbacks while moving
    this.asyncRead = null;   // {sync, m, started} readback in flight
    this.stars = false;      // stars in empty areas (Space palette)
    this.dpr = 1;            // device px per CSS px, set by app.js
    this.flowPhase = 0;      // living colours: palette shift, advanced by app.js
    this.flowAmp = 0;        // living colours: ripple strength on palettes that don't wrap (0–1)
    this.dream = false;      // Dream style post-processing (see DREAM_COMPOSITE_SRC)
    this.dreamTime = 0;      // seconds, advanced by app.js (hue drift, breathing glow)
    this.dreamT = null;      // its textures, made on first use: {W, H, scene, sceneFbo, bw, bh, a, b}
    this.brightness = 0.5;   // -1 .. 2; 0 = exactly the classic look (dark), 0.5 shows more detail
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

  _computeProgram(formula, mode, bla = false) {
    const id = FORMULA_IDS[formula] ?? 0;
    const eps = this.interior ? INTERIOR_EPS : 0;
    const key = id + ':' + mode + ':' + eps + ':' + (bla ? 1 : 0);
    if (!this.programs.has(key)) this.programs.set(key, this._program(VERT_SRC, computeSource(id, mode, eps, bla)));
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

  /** stops: array of [r, g, b] (0–255), spread evenly over the palette; stops.fx: effects. */
  setPalette(stops) {
    this.fx = paletteFx(stops);
    const data = paletteTexels(stops);
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.paletteTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  }

  get busy() { return !!this.job; }
  /** Drop the job in progress (its rows are no longer shown). */
  cancelJob() { this.job = null; }
  get frontKey() { return this.front ? this.front.key : null; }
  get jobKey() { return this.job ? this.job.key : null; }

  /**
   * Start rendering a view. view: {cx, cy (BigInt fixed point, bigfixed.js), zoom};
   * res: 0–1 fraction of full resolution. The view is 4/zoom complex units wide across
   * the full canvas width.
   */
  /**
   * Precision mode for a view. Decided by the full-resolution step so moving and still frames
   * match. Perturbation: fast float32 deltas while moving, precise df64 deltas for still frames.
   */
  modeFor(zoom, formula, moving) {
    const deviceStep = 4 / (zoom * this.W);
    return deviceStep >= DF64_STEP ? MODE_F32
      : !PERTURB_FORMULAS.has(formula) ? MODE_DF64
      : moving ? MODE_PERTURB : MODE_PERTURB_DF;
  }

  /** Relative cost of one iteration in the mode used for this view (for work budgets). */
  costFor(zoom, formula, moving) { return MODE_COST[this.modeFor(zoom, formula, moving)]; }

  startJob(view, { res = 1, maxIter = 200, formula = 'mandelbrot', key = '', moving = false } = {}) {
    const tw = Math.max(1, Math.round(this.W * res));
    const th = Math.max(1, Math.round(this.H * res));
    const deviceStep = 4 / (view.zoom * this.W);
    const mode = this.modeFor(view.zoom, formula, moving);
    this.job = {
      key, tw, th, formula, mode,
      cost: MODE_COST[mode],
      step: deviceStep * this.W / tw,
      zoom: view.zoom,
      cx: view.cx, cy: view.cy,
      maxIter: Math.max(1, Math.round(maxIter)),
      rowsDone: 0,
      started: performance.now(),
      res,
      moving,
    };
  }

  /**
   * Compile the deep-zoom shaders of a formula ahead of time, one per idle moment, so the
   * first zoom past ~1e3 doesn't stall for a second or two while the GPU driver compiles.
   */
  warmUp(formula) {
    const modes = PERTURB_FORMULAS.has(formula) ? [MODE_PERTURB, MODE_PERTURB_DF] : [MODE_DF64];
    const todo = [];                       // one program per idle moment (plain, then with BLA)
    for (const m of modes) {
      todo.push([m, false]);
      if (this._blaFor(formula, m)) todo.push([m, true]);
    }
    const idle = window.requestIdleCallback || (cb => setTimeout(cb, 200));
    const next = () => {
      const t = todo.shift();
      if (!t) return;
      this._computeProgram(formula, t[0], t[1]);
      idle(next);
    };
    idle(next);
  }

  /** True while the current job can't start because its reference orbit is being computed. */
  get waitingForReference() {
    const j = this.job;
    return !!(j && (j.mode === MODE_PERTURB || j.mode === MODE_PERTURB_DF) && !this._refUsable(j));
  }

  /** Render up to `rows` more rows of the current job. Returns true if the job finished. */
  work(rows) {
    const j = this.job;
    if (!j) return false;
    const gl = this.gl;

    const perturb = j.mode === MODE_PERTURB || j.mode === MODE_PERTURB_DF;
    if (perturb && !this._refUsable(j)) {
      if (!this.refPending) this._requestRef(j.cx, j.cy, j, false);
      return false;
    }

    const n = Math.max(1, Math.min(Math.ceil(rows), j.th - j.rowsDone));
    this._runCompute(j, this.slots[1 - this.frontSlot].fbo, j.rowsDone, n);

    j.rowsDone += n;
    if (j.rowsDone >= j.th) {
      j.elapsed = performance.now() - j.started;
      this.front = j;
      this.frontSlot = 1 - this.frontSlot;
      this.job = null;
      if (!j.moving) {
        this._measureColour(this._sample(j));
        if (perturb) this._maybeImproveRef(j);
      } else if (!this.asyncRead && performance.now() - this.lastMoveMeasure > 150) {
        // Keep the colour mapping current while moving (a long fly-to changes the counts a
        // lot). Read back asynchronously: a synchronous read would wait for the GPU and
        // stall the frame by 100–300 ms at deep zoom.
        this.lastMoveMeasure = performance.now();
        this._startAsyncSample(j, 128);
      }
      return true;
    }
    return false;
  }

  /** Run the compute shader of job j for rows y0 .. y0+n-1 into the R32UI target `fbo`. */
  _runCompute(j, fbo, y0, n) {
    const gl = this.gl;
    const perturb = j.mode === MODE_PERTURB || j.mode === MODE_PERTURB_DF;
    // BLA table and whether it pays here; if not, the plain program runs (exactly as before BLA).
    let bla = null, blaLevels = 0;
    if (perturb && this._blaFor(j.formula, j.mode)) {
      const dcMax = Math.hypot(fxNum(j.cx - this.ref.cx), fxNum(j.cy - this.ref.cy)) + 0.5 * j.step * Math.hypot(j.tw, j.th);
      bla = this._ensureBla(dcMax);
      blaLevels = this._blaWorth(bla, j);
    }
    const prog = this._computeProgram(j.formula, j.mode, blaLevels > 0);

    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, j.tw, j.th);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(0, y0, j.tw, n);
    gl.useProgram(prog.p);
    gl.bindVertexArray(this.vao);
    gl.uniform1f(prog.u.uStep, j.step);
    gl.uniform2f(prog.u.uHalfSize, j.tw / 2, j.th / 2);
    gl.uniform1i(prog.u.uMaxIter, j.maxIter);
    if (perturb) {
      j.refUsed = this.ref;
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, this.orbitTex);
      gl.uniform1i(prog.u.uOrbit, 3);
      gl.uniform1i(prog.u.uRefLen, this.ref.len);
      // Precise mode works on deltas scaled by 1/S (see the shader); fast mode unscaled.
      const S = j.mode === MODE_PERTURB_DF ? 2 ** (Math.ceil(Math.log2(j.step)) + 24) : 1;
      const ox = fxNum(j.cx - this.ref.cx) / S, oy = fxNum(j.cy - this.ref.cy) / S;
      const st = j.step / S;
      const oxh = Math.fround(ox), oyh = Math.fround(oy), sth = Math.fround(st);
      gl.uniform2f(prog.u.uRefOffset, oxh, oyh);
      gl.uniform1f(prog.u.uStep, st);
      if (prog.u.uRefOffsetLo) gl.uniform2f(prog.u.uRefOffsetLo, ox - oxh, oy - oyh);
      if (prog.u.uStepLo) gl.uniform2f(prog.u.uStepLo, st - sth, 0);
      if (prog.u.uScale) { gl.uniform1f(prog.u.uScale, S); gl.uniform1f(prog.u.uInvScale, 1 / S); }
      if (blaLevels > 0) {
        const T = bla;
        gl.activeTexture(gl.TEXTURE4);
        gl.bindTexture(gl.TEXTURE_2D, this.blaRTex);
        gl.uniform1i(prog.u.uBlaR, 4);
        gl.activeTexture(gl.TEXTURE5);
        gl.bindTexture(gl.TEXTURE_2D, this.blaCTex);
        gl.uniform1i(prog.u.uBlaC, 5);
        gl.uniform1i(prog.u.uBlaLevels, blaLevels);
        gl.uniform1iv(prog.u['uBlaOff[0]'], T.off);
        gl.uniform1iv(prog.u['uBlaCount[0]'], T.count);
        gl.uniform1f(prog.u.uBlaScale, (j.mode === MODE_PERTURB_DF ? S : 1) * 2 ** -T.E);
      }
      if (prog.u.uOne) gl.uniform1f(prog.u.uOne, 1.0);
    } else {
      const cx = fxNum(j.cx), cy = fxNum(j.cy);
      const hiX = Math.fround(cx), hiY = Math.fround(cy);
      gl.uniform2f(prog.u.uCenterHi, hiX, hiY);
      gl.uniform2f(prog.u.uCenterLo, cx - hiX, cy - hiY);
      if (prog.u.uOne) gl.uniform1f(prog.u.uOne, 1.0);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  // ── BLA tables ───────────────────────────────────────────────────────────

  _floatTex(internal, w, h, format, data) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE7);   // scratch unit: never disturb the bindings of a running pass
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, gl.FLOAT, data);
    return tex;
  }

  /**
   * Levels the shader may search (0 = don't search). Searching costs about a fast step each time,
   * so BLA only pays when its jumps are long next to the iteration count: on by the table's
   * stats when at least half the entries of a level with 2^k >= maxIter / 8 cover the whole view.
   * (Measured 2026-12-23: jumps of 2..256 steps made mid-depth views 0-33 % slower; with this rule
   * BLA is off there and on from ~1e15 (fast) / ~1e19 (precise), where it was 1.1-2.5x faster.)
   */
  _blaWorth(T, j) {
    if (!T) return 0;
    const precise = j.mode === MODE_PERTURB_DF;
    const use = precise ? T.use2 : T.use1;
    let k = -1;
    use.forEach((v, i) => { if (v >= 0.5) k = i; });
    if (k < 1 || 8 * 2 ** k < j.maxIter) return 0;
    return precise ? T.levels2 : T.levels1;
  }

  /** Whether the compute program for this formula and mode uses BLA. */
  _blaFor(formula, mode) {
    return this.blaOn && !!BLA_FORMULAS[formula] && (mode === MODE_PERTURB || mode === MODE_PERTURB_DF);
  }

  /** The BLA table of the current reference, valid for |dc| <= dcMax (rebuilt if needed). */
  _ensureBla(dcMax) {
    const r = this.ref;
    if (!r || !this.refOrbit || !BLA_FORMULAS[r.formula]) return null;
    const T = this.bla;
    // Reuse while it covers the view; rebuild when it was made for a view 8x wider (its radii
    // are then needlessly small: zooming in keeps the reference but not the table).
    if (T && T.ref === r && T.dcMax >= dcMax && T.dcMax <= 8 * dcMax) return T.ok ? T : null;
    this.bla = this._buildBla(r, this.refOrbit, dcMax * 1.25);
    return this.bla.ok ? this.bla : null;
  }

  /**
   * Build the BLA table from the reference orbit (in doubles), and upload it.
   * Level 0, step m -> m+1 (m = 1 .. len-3, so a step never ends past len-2, where pixels
   * rebase): dz' = d Z^(d-1) dz + dc + (terms in dz^2 and up), so A = d Z_m^(d-1), B = 1, and the
   * dropped terms stay below eps |A dz| while |dz| < eps |Z_m| / (d-1).
   * Level k merges pairs of level k-1 (x first, then y): A = Ay Ax, B = Ay Bx + By,
   * R = min(Rx, (Ry - |Bx| dcMax) / |Ax|), so the delta after x is still inside y's radius.
   * R is stored divided by sqrt(2) (the shader compares max-norms) and by 2^E ~ dcMax (so tiny
   * radii stay in float32 range); A and B as float32 hi/lo pairs (~48 bits, for precise mode).
   */
  _buildBla(ref, O, dcMax) {
    const t0 = performance.now();
    const d = BLA_FORMULAS[ref.formula], len = ref.len;
    const out = { ref, dcMax, ok: false };
    const n0 = len - 3;
    if (n0 < 2) return out;
    const lv = [];
    let levels1 = 1, levels2 = 1;          // levels with any usable entry, fast / precise
    {
      const Ar = new Float64Array(n0), Ai = new Float64Array(n0), Br = new Float64Array(n0), Bi = new Float64Array(n0);
      const R1 = new Float64Array(n0), R2 = new Float64Array(n0);
      for (let j = 0; j < n0; j++) {
        const k = 4 * (j + 1);
        const zr = O[k] + O[k + 2], zi = O[k + 1] + O[k + 3];
        let pr = 1, pi = 0;
        for (let e = 1; e < d; e++) { const t = pr * zr - pi * zi; pi = pr * zi + pi * zr; pr = t; }
        Ar[j] = d * pr; Ai[j] = d * pi; Br[j] = 1; Bi[j] = 0;
        const az = Math.hypot(zr, zi) / (d - 1);
        R1[j] = BLA_EPS_FAST * az; R2[j] = BLA_EPS_PRECISE * az;
      }
      lv.push({ n: n0, Ar, Ai, Br, Bi, R1, R2 });
    }
    while (lv.length < BLA_MAX_LEVELS) {
      const x = lv[lv.length - 1], n = x.n >> 1;
      if (n < 1) break;
      const Ar = new Float64Array(n), Ai = new Float64Array(n), Br = new Float64Array(n), Bi = new Float64Array(n);
      const R1 = new Float64Array(n), R2 = new Float64Array(n);
      let any = false, any1 = false, any2 = false;
      for (let j = 0; j < n; j++) {
        const a = 2 * j, b = a + 1;
        const axr = x.Ar[a], axi = x.Ai[a], bxr = x.Br[a], bxi = x.Bi[a];
        const ayr = x.Ar[b], ayi = x.Ai[b];
        const nAr = ayr * axr - ayi * axi, nAi = ayr * axi + ayi * axr;
        const nBr = ayr * bxr - ayi * bxi + x.Br[b], nBi = ayr * bxi + ayi * bxr + x.Bi[b];
        const aA = Math.hypot(axr, axi), aB = Math.hypot(bxr, bxi);
        let r1 = Math.min(x.R1[a], (x.R1[b] - aB * dcMax) / aA);
        let r2 = Math.min(x.R2[a], (x.R2[b] - aB * dcMax) / aA);
        const fin = Math.abs(nAr) + Math.abs(nAi) + Math.abs(nBr) + Math.abs(nBi) < 1e30;
        if (!(r1 > 0) || !fin) r1 = 0;
        if (!(r2 > 0) || !fin) r2 = 0;
        if (fin) { Ar[j] = nAr; Ai[j] = nAi; Br[j] = nBr; Bi[j] = nBi; }
        R1[j] = r1; R2[j] = r2;
        if (r1 > 0) any1 = true;
        if (r2 > 0) any2 = true;
      }
      any = any1 || any2;
      if (!any) break;
      lv.push({ n, Ar, Ai, Br, Bi, R1, R2 });
      if (any1) levels1 = lv.length;
      if (any2) levels2 = lv.length;
    }
    // Pack every level into the two textures.
    const off = new Int32Array(BLA_MAX_LEVELS), count = new Int32Array(BLA_MAX_LEVELS);
    let N = 0;
    lv.forEach((L, k) => { off[k] = N; count[k] = L.n; N += L.n; });
    const W = ORBIT_TEX_W, gl = this.gl;
    const rowsR = Math.ceil(N / W), rowsC = Math.ceil(2 * N / W);
    if (rowsC > gl.getParameter(gl.MAX_TEXTURE_SIZE)) return out;
    const E = Math.round(Math.log2(dcMax));
    const rs = 2 ** -E / Math.SQRT2;
    const Rd = new Float32Array(W * rowsR * 2), Cd = new Float32Array(W * rowsC * 4);
    lv.forEach((L, k) => {
      for (let j = 0; j < L.n; j++) {
        const e = off[k] + j;
        Rd[2 * e] = L.R1[j] * rs; Rd[2 * e + 1] = L.R2[j] * rs;
        const q = 8 * e, v = [L.Ar[j], L.Ai[j], L.Br[j], L.Bi[j]];
        for (let c = 0; c < 4; c++) { const hi = Math.fround(v[c]); Cd[q + c] = hi; Cd[q + 4 + c] = v[c] - hi; }
      }
    });
    gl.activeTexture(gl.TEXTURE7);   // scratch unit: this runs in the middle of _runCompute
    gl.bindTexture(gl.TEXTURE_2D, this.blaRTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, W, rowsR, 0, gl.RG, gl.FLOAT, Rd);
    gl.bindTexture(gl.TEXTURE_2D, this.blaCTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, W, rowsC, 0, gl.RGBA, gl.FLOAT, Cd);
    // Share of entries per level whose radius exceeds dcMax (a delta of the size of the view):
    // a rough measure of how often a jump of 2^k steps will be usable.
    const use = R => lv.map(L => { let c = 0; for (let j = 0; j < L.n; j++) if (L[R][j] >= dcMax) c++; return c / L.n; });
    Object.assign(out, { ok: true, levels: lv.length, levels1, levels2, off, count, E, entries: N,
      use1: use('R1'), use2: use('R2'), ms: performance.now() - t0 });
    return out;
  }

  _map(t, view) {
    const A = (4 / (view.zoom * this.W)) / t.step;
    return [
      A,
      fxNum(view.cx - t.cx) / t.step + t.tw / 2 - (this.W / 2) * A,
      fxNum(view.cy - t.cy) / t.step + t.th / 2 - (this.H / 2) * A,
    ];
  }

  // ── reference orbits (perturbation) ──────────────────────────────────────

  static _bitsFor(zoom) {
    return Math.max(64, Math.ceil(Math.log2(Math.max(zoom, 1) * REF_ZOOM_HEADROOM)) + REF_EXTRA_BITS);
  }

  _refUsable(j) {
    const r = this.ref;
    if (!r || r.formula !== j.formula) return false;
    if (r.bits < Math.ceil(Math.log2(Math.max(j.zoom, 1))) + REF_EXTRA_BITS) return false;
    if (!r.escaped && r.maxIter < j.maxIter) return false;
    const width = 4 / j.zoom;
    return Math.abs(fxNum(j.cx - r.cx)) <= REF_MAX_DIST * width &&
           Math.abs(fxNum(j.cy - r.cy)) <= REF_MAX_DIST * width;
  }

  _requestRef(cx, cy, j, improved) {
    const req = {
      id: ++this.refSeq,
      cx, cy,
      fxBits: FX_BITS,
      bits: FractalRenderer._bitsFor(j.zoom),
      maxIter: Math.max(1000, Math.ceil(j.maxIter * 1.5)), // headroom for deeper zooms
      formula: j.formula,
    };
    this.improveStreak = improved ? this.improveStreak + 1 : 0;
    if (!improved) this.improveBlocked = false;
    this.refPending = { ...req, improved };
    this.orbitWorker.postMessage(req);
  }

  _onRef(d) {
    const req = this.refPending;
    if (!req || d.id !== req.id) return;
    this.refPending = null;
    // A "better" reference must live longer than the current one; otherwise keep the current
    // one and stop improving (each improvement must make progress, so this always ends).
    const prev = this.ref;
    if (req.improved && prev && prev.formula === req.formula && d.escaped && d.len <= prev.len) {
      this.improveBlocked = true;
      return;
    }
    const gl = this.gl;
    const rows = Math.ceil(d.len / ORBIT_TEX_W);
    const data = new Float32Array(ORBIT_TEX_W * rows * 4);
    data.set(d.orbit);
    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(gl.TEXTURE_2D, this.orbitTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, ORBIT_TEX_W, rows, 0, gl.RGBA, gl.FLOAT, data);
    this.ref = {
      cx: req.cx, cy: req.cy, formula: req.formula, bits: req.bits, maxIter: req.maxIter,
      len: d.len, escaped: d.escaped, improved: req.improved, ms: d.ms,
    };
    this.refOrbit = d.orbit;
    this.bla = null;
    if (req.improved && this.front) this.front.key = ''; // re-render the frame with the better reference
    if (this.onChange) this.onChange();
  }

  /**
   * If a pixel outlives the reference (the reference escaped earlier than some pixel), make
   * the longest-living pixel (ideally one inside the set) the new reference and re-render.
   * Pixels that outlive the reference rebase onto large values and lose their precision
   * (visible as noisy or wrong patches); with the longest-living pixel as reference none can.
   */
  _maybeImproveRef(j) {
    const r = j.refUsed;
    if (!r || !r.escaped || this.refPending || r !== this.ref) return;
    if (this.improveBlocked || this.improveStreak >= 16) return;
    const best = this._maxPixel(j);
    if (!best) return;
    const refIters = r.len - 3; // escape index of the reference in encode()'s "n" convention
    const outlives = best.raw === 0 || (best.raw - 1) / 256 > refIters + 1;
    if (!outlives) return;
    const ox = (best.x + 0.5 - j.tw / 2) * j.step;
    const oy = (best.y + 0.5 - j.th / 2) * j.step;
    const ncx = j.cx + fx(ox), ncy = j.cy + fx(oy);
    // Already using (almost) that point: GPU and reference disagree slightly; stop here.
    if (Math.abs(fxNum(ncx - r.cx)) < j.step && Math.abs(fxNum(ncy - r.cy)) < j.step) return;
    this._requestRef(ncx, ncy, j, true);
  }

  _reduceLevel(w, h) {
    const key = w + 'x' + h;
    if (!this.reduceLevels.has(key)) {
      const gl = this.gl;
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RG32UI, w, h);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      this.reduceLevels.set(key, { tex, fbo });
    }
    return this.reduceLevels.get(key);
  }

  /** Exact longest-living pixel of the (just finished) front job: {raw, x, y}; raw 0 = inside. */
  _maxPixel(j) {
    const gl = this.gl;
    const { p, u } = this.reduce;
    gl.useProgram(p);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(u.uSrc, 0);
    gl.uniform1i(u.uIndexW, j.tw);
    let srcTex = this.slots[this.frontSlot].tex, w = j.tw, h = j.th, first = 1;
    do {
      const nw = Math.ceil(w / 8), nh = Math.ceil(h / 8);
      const lvl = this._reduceLevel(nw, nh);
      gl.bindFramebuffer(gl.FRAMEBUFFER, lvl.fbo);
      gl.viewport(0, 0, nw, nh);
      gl.bindTexture(gl.TEXTURE_2D, srcTex);
      gl.uniform2i(u.uSrcSize, w, h);
      gl.uniform1i(u.uFirst, first);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      srcTex = lvl.tex; w = nw; h = nh; first = 0;
    } while (w * h > 64);
    const buf = new Uint32Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA_INTEGER, gl.UNSIGNED_INT, buf);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    let bestKey = -1, bestIdx = 0;
    for (let i = 0; i < w * h; i++) {
      if (buf[i * 4] > bestKey) { bestKey = buf[i * 4]; bestIdx = buf[i * 4 + 1]; }
    }
    if (bestKey <= 0) return null;
    return { raw: bestKey === 0xFFFFFFFF ? 0 : bestKey, x: bestIdx % j.tw, y: Math.floor(bestIdx / j.tw) };
  }

  /** Start an asynchronous small readback of the just finished front job (PBO + fence). */
  _startAsyncSample(j, maxW) {
    const gl = this.gl;
    const sw = Math.min(j.tw, maxW), sh = Math.max(1, Math.round(j.th * sw / j.tw));
    let m = this.movePick;
    if (!m || m.w !== sw || m.h !== sh) {
      if (m) { gl.deleteTexture(m.tex); gl.deleteFramebuffer(m.fbo); gl.deleteBuffer(m.pbo); }
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32UI, sw, sh);
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      const pbo = gl.createBuffer();
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, sw * sh * 16, gl.STREAM_READ);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      m = this.movePick = { tex, fbo, pbo, w: sw, h: sh };
    }
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.slots[this.frontSlot].fbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, m.fbo);
    gl.blitFramebuffer(0, 0, j.tw, j.th, 0, 0, sw, sh, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, m.fbo);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, m.pbo);
    gl.readPixels(0, 0, sw, sh, gl.RGBA_INTEGER, gl.UNSIGNED_INT, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.asyncRead = { sync: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0), m, started: performance.now() };
    gl.flush();
  }

  /** Collect an asynchronous readback if the GPU has finished it (called every frame). */
  _pollAsyncSample() {
    const r = this.asyncRead;
    if (!r) return;
    const gl = this.gl;
    const st = gl.clientWaitSync(r.sync, 0, 0);
    if (st === gl.TIMEOUT_EXPIRED) {
      if (performance.now() - r.started < 2000) return;  // give up on a lost one eventually
    } else if (st !== gl.WAIT_FAILED && r.m === this.movePick) {
      const buf = new Uint32Array(r.m.w * r.m.h * 4);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, r.m.pbo);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, buf);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      this._measureColour({ buf, w: r.m.w, h: r.m.h }, true);
    }
    gl.deleteSync(r.sync);
    this.asyncRead = null;
  }

  /** Nearest-neighbour downsample of the (just finished) front job: {buf (RGBA uint), w, h}. */
  _sample(j, maxW = 384) {
    const gl = this.gl;
    const sw = Math.min(j.tw, maxW), sh = Math.max(1, Math.round(j.th * sw / j.tw));
    if (!this.pick || this.pick.w !== sw || this.pick.h !== sh) {
      if (this.pick) { gl.deleteTexture(this.pick.tex); gl.deleteFramebuffer(this.pick.fbo); }
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32UI, sw, sh);
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      this.pick = { tex, fbo, w: sw, h: sh };
    }
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.slots[this.frontSlot].fbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.pick.fbo);
    gl.blitFramebuffer(0, 0, j.tw, j.th, 0, 0, sw, sh, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.pick.fbo);
    const buf = new Uint32Array(sw * sh * 4);
    gl.readPixels(0, 0, sw, sh, gl.RGBA_INTEGER, gl.UNSIGNED_INT, buf);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { buf, w: sw, h: sh };
  }

  // ── colour range (auto-contrast) ─────────────────────────────────────────

  _measureColour(sample, moving = false) {
    const { buf } = sample;
    const v = [];
    for (let i = 0; i < buf.length; i += 4) if (buf[i] !== 0) v.push((buf[i] - 1) / 256);
    this.insideFraction = 1 - v.length / (buf.length / 4);
    if (v.length < 8) return;               // (almost) nothing escaped: keep the current mapping
    const sorted = Float32Array.from(v).sort();
    const target = new Float32Array(COLOUR_P.length);
    for (let k = 0; k < COLOUR_P.length; k++) {
      target[k] = sorted[Math.min(sorted.length - 1, Math.floor(COLOUR_P[k] * sorted.length))];
    }
    // A (nearly) flat view, e.g. deep in empty space, has its counts within a fraction of an
    // iteration; stretched over the whole palette, the 1/256 storage steps would show as hard
    // edged blocks. Below MIN_SPREAD iterations, blend towards stops of that width around the median.
    const last = target.length - 1, mid = last >> 1, spread = target[last] - target[0];
    if (spread < MIN_SPREAD) {
      const w = spread / MIN_SPREAD, span = COLOUR_T[last] - COLOUR_T[0];
      for (let k = 0; k <= last; k++) {
        const even = target[mid] + (COLOUR_T[k] - COLOUR_T[mid]) / span * MIN_SPREAD;
        target[k] = w * target[k] + (1 - w) * even;
      }
    }
    this.stopsTarget = target;
    if (!this.stops) this.stops = target.slice();
  }

  /**
   * Average iterations a pixel really runs in the current area, from the last measured frame
   * (escaped pixels: mean of the quantile stops; inside pixels: maxIter). Work budgets use
   * this instead of maxIter, so they mean the same at every depth.
   */
  estimatedIters(maxIter) {
    const st = this.stopsTarget;
    if (!st) return maxIter;
    let mean = 0;
    for (let k = 0; k < st.length; k++) mean += st[k];
    mean /= st.length;
    const f = this.insideFraction;
    return Math.max(1, Math.min(maxIter, (1 - f) * mean + f * maxIter));
  }

  _updateColour(job) {
    const now = performance.now();
    const dt = Math.min(now - (this.stopsTime || now), 100);
    this.stopsTime = now;
    if (!this.stops) {
      // Nothing measured yet: the classic mapping, t = count / maxIter.
      const m = job ? job.maxIter : 200;
      return Float32Array.from(COLOUR_T, t => t * m);
    }
    const a = 1 - Math.exp(-dt / 180);      // ~0.5 s ease
    for (let k = 0; k < this.stops.length; k++) this.stops[k] += (this.stopsTarget[k] - this.stops[k]) * a;
    return this.stops;
  }

  /** True while the colour mapping is still easing towards its new value. */
  get colourEasing() {
    if (!this.stops || !this.stopsTarget) return false;
    const L = this.stops.length - 1;
    const span = Math.max(this.stopsTarget[L] - this.stopsTarget[0], 1);
    for (let k = 0; k <= L; k++) if (Math.abs(this.stops[k] - this.stopsTarget[k]) > span * 0.001) return true;
    return false;
  }

  /** Draw the current state to the screen for `view`. */
  draw(view) {
    const gl = this.gl;
    this._pollAsyncSample();
    const { p, u } = this.display;
    const D = this.dream ? this._dreamTargets() : null;
    gl.bindFramebuffer(gl.FRAMEBUFFER, D ? D.sceneFbo : null);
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
    } else {
      gl.uniform2i(u.uValid0, 0, 0);
    }
    if (j && j.rowsDone > 0) {
      gl.uniform3fv(u.uMap1, this._map(j, view));
      gl.uniform2i(u.uValid1, j.tw, j.rowsDone);
    } else {
      gl.uniform2i(u.uValid1, 0, 0);
    }
    gl.uniform1fv(u['uStopV[0]'], this._updateColour(f || j));
    const g = 1 / Math.pow(2, this.brightness);
    gl.uniform1fv(u['uStopT[0]'], COLOUR_T.map(t => Math.pow(t, g)));
    gl.uniform1f(u.uScreenH, this.H);
    gl.uniform1f(u.uBright, ESCAPED_BRIGHTNESS);
    this._fxUniforms(u);
    gl.uniform1i(u.uStars, this.stars ? 1 : 0);
    if (this.stars) {
      const L = this._starLayers(view);
      gl.uniform2f(u.uHalf, this.W / 2, this.H / 2);
      gl.uniform1f(u.uDpr, this.dpr);
      gl.uniform4fv(u['uStarA[0]'], L.a);
      gl.uniform3iv(u['uStarI[0]'], L.i);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (D) {
      this._dreamBloom(D.scene, this.W, this.H, 0, D);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this._dreamComposite(D.scene, D, this.W, this.H, 0, 0, this.W, this.H, false);
    }
  }

  // ── Dream style ───────────────────────────────────────────────────────────
  _rgbaTarget(w, h, mipmaps = false) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, mipmaps ? Math.floor(Math.log2(Math.max(w, h))) + 1 : 1, gl.RGBA8, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mipmaps ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fbo };
  }

  _freeTarget(t) { if (t) { this.gl.deleteTexture(t.tex); this.gl.deleteFramebuffer(t.fbo); } }

  /** Glow textures for a picture of w×h; the screen's also has the offscreen scene. */
  _bloomTargets(w, h) {
    const bw = Math.max(16, Math.min(DREAM_BLOOM_MAX, Math.round(w / 4)));
    const bh = Math.max(16, Math.round(bw * h / w));
    return { bw, bh, a: this._rgbaTarget(bw, bh), b: this._rgbaTarget(bw, bh) };
  }

  _dreamTargets() {
    const D = this.dreamT;
    if (D && D.W === this.W && D.H === this.H) return D;
    this.freeDream();
    const s = this._rgbaTarget(this.W, this.H);
    this.dreamT = { W: this.W, H: this.H, scene: s.tex, sceneFbo: s.fbo, ...this._bloomTargets(this.W, this.H) };
    if (!this.dreamProg) {
      this.dreamProg = {
        bright: this._program(VERT_SRC, DREAM_BRIGHT_SRC),
        blur: this._program(VERT_SRC, DREAM_BLUR_SRC),
        comp: this._program(VERT_SRC, DREAM_COMPOSITE_SRC),
      };
    }
    return this.dreamT;
  }

  /** Free the Dream textures (when it is turned off). */
  freeDream() {
    const D = this.dreamT;
    if (!D) return;
    this._freeTarget({ tex: D.scene, fbo: D.sceneFbo });
    this._freeTarget(D.a); this._freeTarget(D.b);
    this.dreamT = null;
  }

  /** Glow of texture src (w×h) into B.a: bright pass, then two rounds of H+V blur. */
  _dreamBloom(src, w, h, lod, B) {
    const gl = this.gl, P = this.dreamProg;
    gl.bindVertexArray(this.vao);
    gl.viewport(0, 0, B.bw, B.bh);
    gl.bindFramebuffer(gl.FRAMEBUFFER, B.a.fbo);
    gl.useProgram(P.bright.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, src);
    gl.uniform1i(P.bright.u.uSrc, 0);
    gl.uniform2f(P.bright.u.uTexel, Math.pow(2, lod) / w, Math.pow(2, lod) / h);
    gl.uniform2f(P.bright.u.uSize, B.bw, B.bh);
    gl.uniform1f(P.bright.u.uLod, lod);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.useProgram(P.blur.p);
    gl.uniform1i(P.blur.u.uSrc, 0);
    gl.uniform2f(P.blur.u.uSize, B.bw, B.bh);
    for (const spread of [1, 2.5, 5]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, B.b.fbo);
      gl.bindTexture(gl.TEXTURE_2D, B.a.tex);
      gl.uniform2f(P.blur.u.uDir, spread / B.bw, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindFramebuffer(gl.FRAMEBUFFER, B.a.fbo);
      gl.bindTexture(gl.TEXTURE_2D, B.b.tex);
      gl.uniform2f(P.blur.u.uDir, 0, spread / B.bh);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
  }

  /** Composite pass into the bound framebuffer: a tile (x0, y0, tw×th) of a w×h picture. */
  _dreamComposite(scene, B, w, h, x0, y0, tw, th, flipY) {
    const gl = this.gl, C = this.dreamProg.comp;
    gl.viewport(0, 0, tw, th);
    gl.useProgram(C.p);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, scene);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, B.a.tex);
    gl.uniform1i(C.u.uScene, 0);
    gl.uniform1i(C.u.uBloom, 1);
    gl.uniform2f(C.u.uFull, w, h);
    gl.uniform2f(C.u.uOffset, x0, y0);
    gl.uniform1f(C.u.uTime, this.dreamTime);
    gl.uniform1i(C.u.uFlipY, flipY ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.activeTexture(gl.TEXTURE0);
  }

  /**
   * Dream style on a finished picture (a 2D canvas, e.g. from Save image), in place.
   * Returns false if the picture is too big for a texture (then it is left as it was).
   */
  dreamImage(canvas) {
    const gl = this.gl, w = canvas.width, h = canvas.height;
    if (Math.max(w, h) > gl.getParameter(gl.MAX_TEXTURE_SIZE)) return false;
    this._dreamTargets();                                   // programs
    const src = this._rgbaTarget(w, h, true);
    gl.bindTexture(gl.TEXTURE_2D, src.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);           // GL order: first row at the bottom
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.generateMipmap(gl.TEXTURE_2D);
    const B = this._bloomTargets(w, h);
    this._dreamBloom(src.tex, w, h, Math.max(0, Math.log2(w / B.bw) - 2), B);
    // Composite in tiles, read back (bottom row first) and write the rows top-down.
    const T = 2048, out = this._rgbaTarget(Math.min(T, w), Math.min(T, h));
    const ctx = canvas.getContext('2d');
    for (let y0 = 0; y0 < h; y0 += T) {
      for (let x0 = 0; x0 < w; x0 += T) {
        const tw = Math.min(T, w - x0), th = Math.min(T, h - y0);
        gl.bindFramebuffer(gl.FRAMEBUFFER, out.fbo);
        this._dreamComposite(src.tex, B, w, h, x0, y0, tw, th, false);
        const buf = new Uint8ClampedArray(tw * th * 4);
        gl.readPixels(0, 0, tw, th, gl.RGBA, gl.UNSIGNED_BYTE, buf);
        const img = new ImageData(tw, th), d = img.data, row = tw * 4;
        for (let y = 0; y < th; y++) d.set(buf.subarray((th - 1 - y) * row, (th - y) * row), y * row);
        ctx.putImageData(img, x0, h - y0 - th);           // GL y0 counts from the bottom
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this._freeTarget(src); this._freeTarget(out); this._freeTarget(B.a); this._freeTarget(B.b);
    return true;
  }

  /** Palette effects: inside colour, bands, wrap-around and the living-colours phase. */
  _fxUniforms(u) {
    const gl = this.gl, fx = this.fx || paletteFx(null);
    gl.uniform3f(u.uInside, fx.inside[0] / 255, fx.inside[1] / 255, fx.inside[2] / 255);
    gl.uniform1f(u.uBands, fx.bands);
    gl.uniform1i(u.uCyclic, fx.cyclic ? 1 : 0);
    gl.uniform1i(u.uEven, fx.bands > 1 ? 1 : 0);
    gl.uniform1f(u.uPhase, this.flowPhase % 2);
    gl.uniform1f(u.uFlowAmp, this.flowAmp);
  }

  /**
   * Star layers for the view: square cells of 2^m complex units, for the 4 sizes m whose cells
   * are 24–384 CSS px on screen. Zooming in, the smallest layer fades in and the largest fades
   * out, so stars stream outwards at any depth. The view centre's cell index and position in it
   * come from the BigInt centre, so stars stay fixed in the plane even at 1e30.
   */
  _starLayers(view, W = this.W, dpr = this.dpr) {
    const s = 4 / (view.zoom * W);                 // complex units per device px
    const B = 24 * dpr;                            // smallest cell size (device px)
    const m0 = Math.ceil(Math.log2(B * s));
    const a = new Float32Array(16), i = new Int32Array(12);
    const sm = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
    for (let k = 0; k < 4; k++) {
      const m = m0 + k;
      const cellPx = Math.pow(2, m) / s;
      const shift = FX_BITS + m;
      if (shift < 0) continue;                     // deeper than the fixed point can say
      const split = (c) => {
        const idx = c >> BigInt(shift);
        const rem = c - (idx << BigInt(shift));
        const drop = Math.max(0, shift - 52);
        return [Number(rem >> BigInt(drop)) / Math.pow(2, shift - drop), Number(BigInt.asUintN(12, idx))];
      };
      const [fx_, ix] = split(view.cx), [fy, iy] = split(view.cy);
      a.set([fx_, fy, s / Math.pow(2, m), sm(B, 2 * B, cellPx) * (1 - sm(8 * B, 16 * B, cellPx))], k * 4);
      i.set([ix, iy, m & 1023], k * 3);
    }
    return { a, i };
  }

  // ── posters: big images rendered off-screen in square tiles ──────────────
  // The screen's jobs and textures are not touched, so the view comes back as it was.

  /** T×T compute target (R32UI) and colour target (RGBA8) for poster tiles. */
  posterTarget(T) {
    if (this.poster && this.poster.T === T) return this.poster;
    this.freePoster();
    const gl = this.gl;
    const slot = this._makeSlot(T, T);
    const ctex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, ctex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, T, T);
    const cfbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, cfbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, ctex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.poster = { T, slot, ctex, cfbo, buf: new Uint8Array(T * T * 4) };
    return this.poster;
  }

  freePoster() {
    const P = this.poster;
    if (!P) return;
    const gl = this.gl;
    gl.deleteTexture(P.slot.tex); gl.deleteFramebuffer(P.slot.fbo);
    gl.deleteTexture(P.ctex); gl.deleteFramebuffer(P.cfbo);
    this.poster = null;
  }

  /** One poster tile: T×T texels of `step` complex units, centred on (cx, cy) (BigInt). */
  posterJob({ cx, cy, zoom, step, T, maxIter, formula }) {
    const mode = step >= DF64_STEP ? MODE_F32 : !PERTURB_FORMULAS.has(formula) ? MODE_DF64 : MODE_PERTURB_DF;
    return { tw: T, th: T, step, cx, cy, zoom, maxIter: Math.max(1, Math.round(maxIter)), formula, mode, cost: MODE_COST[mode] };
  }

  /** Wait until job j has a usable reference orbit (perturbation only). */
  async ensureReference(j, cancelled = () => false) {
    if (j.mode !== MODE_PERTURB && j.mode !== MODE_PERTURB_DF) return;
    while (!this._refUsable(j) && !cancelled()) {
      if (!this.refPending) this._requestRef(j.cx, j.cy, j, false);
      await new Promise(r => setTimeout(r, 50));
    }
  }

  /** Compute rows y0 .. y0+n-1 of poster tile j. */
  posterRows(j, y0, n) {
    this._runCompute(j, this.poster.slot.fbo, y0, n);
  }

  /**
   * Colour the finished tile with the screen's colour mapping, palette and stars, and read it
   * back: RGBA bytes, T×T, bottom row first (GL order). starDpr scales the stars so the image
   * looks like a bigger version of the screen.
   */
  posterColour(j, starDpr) {
    const gl = this.gl, P = this.poster, T = P.T;
    const { p, u } = this.display;
    gl.bindFramebuffer(gl.FRAMEBUFFER, P.cfbo);
    gl.viewport(0, 0, T, T);
    gl.useProgram(p);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, P.slot.tex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, P.slot.tex);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.paletteTex);
    gl.uniform1i(u.uTex0, 0);
    gl.uniform1i(u.uTex1, 1);
    gl.uniform1i(u.uPalette, 2);
    gl.uniform3fv(u.uMap0, [1, 0, 0]);                 // texel = screen px, 1:1
    gl.uniform2i(u.uValid0, T, T);
    gl.uniform2i(u.uValid1, 0, 0);
    const stops = this.stopsTarget || Float32Array.from(COLOUR_T, t => t * j.maxIter);
    gl.uniform1fv(u['uStopV[0]'], stops);
    const g = 1 / Math.pow(2, this.brightness);
    gl.uniform1fv(u['uStopT[0]'], COLOUR_T.map(t => Math.pow(t, g)));
    gl.uniform1f(u.uScreenH, T);
    gl.uniform1f(u.uBright, ESCAPED_BRIGHTNESS);
    this._fxUniforms(u);
    gl.uniform1i(u.uStars, this.stars ? 1 : 0);
    if (this.stars) {
      const L = this._starLayers({ cx: j.cx, cy: j.cy, zoom: 4 / (j.step * T) }, T, starDpr);
      gl.uniform2f(u.uHalf, T / 2, T / 2);
      gl.uniform1f(u.uDpr, starDpr);
      gl.uniform4fv(u['uStarA[0]'], L.a);
      gl.uniform3iv(u['uStarI[0]'], L.i);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.readPixels(0, 0, T, T, gl.RGBA, gl.UNSIGNED_BYTE, P.buf);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return P.buf;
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
