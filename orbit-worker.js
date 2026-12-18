// orbit-worker.js
// Computes the reference orbit for perturbation rendering in arbitrary precision.
//
// Input  {id, cx, cy, fxBits, bits, maxIter, formula}
//   cx, cy:  reference point as BigInt fixed point with `fxBits` fractional bits (bigfixed.js)
//   bits:    working precision (fractional bits) for the iteration
// Output {id, orbit: Float32Array [x0hi, y0hi, x0lo, y0lo, x1hi, ...], len, escaped, ms}
//   Each value is split into two float32s (hi + lo, ~48 bits) for the precise shader mode.
//   Standard indexing: Z_0 = 0, Z_1 = C, Z_{n+1} = f(Z_n) + C. Stops after the first |Z| > 256
//   (that point is included) or after maxIter + 2 points.

const ESCAPE2 = 256 * 256;

self.onmessage = e => {
  const { id, cx, cy, fxBits, bits, maxIter, formula } = e.data;
  const t0 = performance.now();
  const P = BigInt(bits);
  const shift = BigInt(fxBits - bits);
  const ca = shift >= 0n ? cx >> shift : cx << -shift;
  const cb = shift >= 0n ? cy >> shift : cy << -shift;
  const scale = 2 ** bits;
  const esc = BigInt(Math.round(ESCAPE2)) << (2n * P);

  const maxLen = maxIter + 2;
  const orbit = new Float32Array(maxLen * 4);
  let a = 0n, b = 0n;
  let len = 1; // Z_0 = 0 already in place
  let escaped = false;

  while (len < maxLen) {
    let na, nb;
    if (len === 1) {
      na = ca; nb = cb;
    } else {
      const aa = (a * a) >> P, bb = (b * b) >> P, ab = (a * b) >> P;
      if (formula === 'tricorn') {
        na = aa - bb + ca;
        nb = -2n * ab + cb;
      } else if (formula === 'power3') {
        na = ((a * (aa - 3n * bb)) >> P) + ca;
        nb = ((b * (3n * aa - bb)) >> P) + cb;
      } else if (formula === 'power4') {
        const ra = aa - bb, rb = 2n * ab;               // z^2, then square again
        na = ((ra * ra - rb * rb) >> P) + ca;
        nb = ((2n * ra * rb) >> P) + cb;
      } else {
        na = aa - bb + ca;
        nb = 2n * ab + cb;
      }
    }
    a = na; b = nb;
    const x = Number(a) / scale, y = Number(b) / scale;
    const xh = Math.fround(x), yh = Math.fround(y);
    orbit[len * 4] = xh;
    orbit[len * 4 + 1] = yh;
    orbit[len * 4 + 2] = x - xh;
    orbit[len * 4 + 3] = y - yh;
    len++;
    if (a * a + b * b > esc) { escaped = true; break; }
  }

  const out = orbit.slice(0, len * 4);
  self.postMessage({ id, orbit: out, len, escaped, ms: performance.now() - t0 }, [out.buffer]);
};
