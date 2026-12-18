// bigfixed.js
// High-precision fixed-point numbers for the view centre: value = n / 2^FX_BITS, n a BigInt.
// 320 fractional bits is far more than zoom 1e31 needs (~110 bits), so sums and small
// offsets added while panning never lose precision. Moves are computed as plain doubles
// (offsets in complex units, tiny at deep zoom) and added with fx(): fx(x) is exact.

const FX_BITS = 320;
const FX_SHIFT = BigInt(FX_BITS);
const FX_SCALE = 2 ** FX_BITS;

/** Exact conversion from a double. */
function fx(x) {
  if (!Number.isFinite(x)) throw new Error('fx(): not a finite number: ' + x);
  return BigInt(Math.round(x * FX_SCALE)); // scaling by a power of two is exact
}

/** Nearest double. */
function fxNum(a) {
  return Number(a) / FX_SCALE;
}

/** a * x, where x is a double. */
function fxScale(a, x) {
  return (a * fx(x)) >> FX_SHIFT;
}

function fxLerp(a, b, t) {
  return a + fxScale(b - a, t);
}

/** Decimal string with `digits` digits after the point (rounded). */
function fxToString(a, digits) {
  const neg = a < 0n;
  if (neg) a = -a;
  let intPart = a >> FX_SHIFT;
  const frac = a - (intPart << FX_SHIFT);
  const pow = 10n ** BigInt(digits);
  let scaled = (frac * pow + (1n << (FX_SHIFT - 1n))) >> FX_SHIFT;
  if (scaled >= pow) { scaled -= pow; intPart += 1n; }
  const s = digits > 0 ? intPart + '.' + scaled.toString().padStart(digits, '0') : intPart.toString();
  return (neg && /[1-9]/.test(s) ? '-' : '') + s;
}

/** From a BigInt (already fixed point), a number, or a decimal string like "-1.25e-7". */
function fxParse(v) {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number') return fx(v);
  const m = /^\s*([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?\s*$/.exec(String(v));
  if (!m || (m[2] === '' && (m[3] || '') === '')) return fx(Number(v) || 0);
  const sign = m[1] === '-' ? -1n : 1n;
  const fracDigits = m[3] || '';
  const n = BigInt((m[2] || '') + fracDigits || '0');
  const exp = (m[4] ? parseInt(m[4], 10) : 0) - fracDigits.length;
  let r;
  if (exp >= 0) {
    r = (n * 10n ** BigInt(exp)) << FX_SHIFT;
  } else {
    const d = 10n ** BigInt(-exp);
    r = ((n << FX_SHIFT) + d / 2n) / d;
  }
  return sign * r;
}

/** Digits needed to write a coordinate at this zoom without losing a pixel's worth. */
function fxDigitsFor(zoom) {
  return Math.max(10, Math.ceil(Math.log10(Math.max(zoom, 1))) + 8);
}
