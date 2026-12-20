// palettes.js
// Colour stops for each palette. The renderer spreads them evenly over t = 0..1
// (t = smooth iteration count / max iterations) into a 256-texel palette texture.
// palette[0] is also the colour of points inside the set, unless the palette's fx says otherwise.
//
// Optional effects per palette (`fx`, see paletteFx):
//   cyclic: the stops wrap around (last = first), so colour can repeat and flow without a seam
//   bands:  how many times the palette repeats from the outside in (1 = once)
//   flow:   a "living" palette: choosing it turns on Living colours
//   inside: colour of points inside the set (default: the first stop)
const withFx = (stops, fx) => Object.assign(stops, { fx });
const PALETTES = {
  original: [[0, 2, 0], [32, 107, 203], [237, 255, 255], [255, 170, 0], [255, 70, 0], [180, 0, 180]],
  pastel: [[15, 15, 20], [180, 160, 220], [255, 210, 200], [180, 230, 210], [255, 240, 180], [200, 180, 240]],
  bnw: [[0, 0, 0], [40, 40, 40], [120, 120, 120], [200, 200, 200], [255, 255, 255], [80, 80, 80]],
  ocean: [[0, 5, 20], [0, 40, 80], [0, 120, 160], [0, 200, 180], [255, 240, 100], [0, 80, 120]],
  lava: [[5, 0, 0], [120, 10, 0], [220, 50, 0], [255, 160, 0], [255, 255, 180], [80, 5, 0]],
  synthwave: [[10, 0, 20], [120, 0, 180], [220, 0, 150], [0, 200, 255], [255, 240, 0], [60, 0, 120]],
  forest: [[5, 15, 5], [20, 60, 20], [60, 120, 40], [120, 180, 60], [220, 210, 120], [30, 80, 30]],
  // Space: night-sky blues into nebula violet and pink, with stars in the empty areas (STARRY).
  space: [[2, 3, 12], [14, 20, 62], [70, 40, 140], [190, 70, 170], [255, 170, 130], [250, 244, 255]],
  // Aurora: a living palette, teal and green light drifting through violet; flows by default.
  aurora: withFx([[3, 8, 24], [0, 70, 100], [20, 190, 150], [170, 255, 190], [110, 90, 230], [45, 12, 95], [3, 8, 24]],
    { cyclic: true, bands: 2, flow: true, inside: [1, 3, 10] }),
  // Psychedelic: saturated rainbow repeated in many bands, flowing towards the set.
  psychedelic: withFx([[255, 0, 110], [255, 120, 0], [255, 235, 0], [40, 255, 90], [0, 220, 255], [70, 40, 255], [210, 0, 255], [255, 0, 110]],
    { cyclic: true, bands: 6, flow: true, inside: [6, 0, 14] }),
};

const NO_FX = { cyclic: false, bands: 1, flow: false, inside: null };
/** Effects of a palette (stops array): {cyclic, bands, flow, inside: [r, g, b]}. */
function paletteFx(stops) {
  const fx = Object.assign({}, NO_FX, stops && stops.fx);
  if (!fx.inside) fx.inside = stops ? stops[0] : [0, 0, 0];
  return fx;
}

// Palettes that draw stars in empty areas (inside the set and flat dark regions).
const STARRY = new Set(['space']);
