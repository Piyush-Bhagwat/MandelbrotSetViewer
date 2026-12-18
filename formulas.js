// formulas.js
// One iteration step z -> f(z) + c for every supported formula.
// Used by the page for orbit drawing; the GPU versions of the same formulas are in renderer.js.
// (a, b) = current z, (oa, ob) = c.
function iterate(formula, a, b, oa, ob) {
  let aa, bb;
  switch (formula) {
    case 'burning':
      aa = a * a - b * b;
      bb = 2 * Math.abs(a) * Math.abs(b);
      break;
    case 'tricorn':
      aa = a * a - b * b;
      bb = -2 * a * b;
      break;
    case 'power3':
      aa = a * a * a - 3 * a * b * b;
      bb = 3 * a * a * b - b * b * b;
      break;
    case 'perpendicular':
      aa = a * a - b * b;
      bb = -2 * Math.abs(a) * b;
      break;
    case 'omlet':
      aa = a * a - b * b;
      bb = 1 * a * b;
      break;
    case 'power4':
    case 'power5': {
      const a2 = a * a, b2 = b * b;
      const r4 = a2 * a2 - 6 * a2 * b2 + b2 * b2, i4 = 4 * a * b * (a2 - b2);
      if (formula === 'power4') { aa = r4; bb = i4; } else { aa = r4 * a - i4 * b; bb = r4 * b + i4 * a; }
      break;
    }
    case 'celtic':
      aa = Math.abs(a * a - b * b);
      bb = 2 * a * b;
      break;
    case 'buffalo':
      aa = Math.abs(a * a - b * b);
      bb = -2 * Math.abs(a * b);
      break;
    case 'linear':
      aa = a * a - b * b;
      bb = 2 * a * b;
      return [aa + a + oa, bb + b + ob];  // different update
    default: // mandelbrot
      aa = a * a - b * b;
      bb = 2 * a * b;
  }
  return [aa + oa, bb + ob];
}
