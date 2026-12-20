// Built-in gallery spots. The user's own spots are added in spots.js (localStorage when
// signed out, Firestore when signed in); `locations` is the combined list the app uses.
const BUILTIN_SPOTS = [
    {
        "name": "Julia Set",
        "zoom": 4442702,
        "formula": "mandelbrot",
        "centerX": -1.768778833,
        "centerY": 0.001738996,
        "iteration": 800
    },
    {
        "name": "Flower",
        "zoom": 4442702000,
        "formula": "mandelbrot",
        "centerX": -1.99998588115817,
        "centerY": 0,
        "iteration": 300
    },
    {
        "name": "Mushroom",
        "formula": "mandelbrot",
        "zoom": 44427,
        "centerX": -1.4735058485163814,
        "centerY": -0.000011089633495735021,
        "iteration": 500
    },
    {
        "name": "Circles",
        "formula": "mandelbrot",
        "zoom": 24842255549103,
        "centerX": 0.25068140828187774,
        "centerY": 0.000028508468671150478,
        "iteration": 1200
    },
    {
        "name": "Leaves",
        "formula": "mandelbrot",
        "zoom": 8088820,
        "centerX": -0.10932942795,
        "centerY": 0.89496210031,
        "iteration": 1400
    },
    {
        "name": "Tendrils",
        "formula": "mandelbrot",
        "zoom": 2221100,
        "centerX": -0.226266546,
        "centerY": -1.116174386,
        "iteration": 500
    },
    {
        "name": "Tree",
        "formula": "mandelbrot",
        "zoom": 956110,
        "centerX": -1.940157343,
        "centerY": -8e-7,
        "iteration": 240
    },
    {
        "name": "Elephant",
        "formula": "mandelbrot",
        "zoom": 500,
        "centerX": 0.282,
        "centerY": 0.01,
        "iteration": 600
    },
    {
        "name": "Blackhole",
        "formula": "mandelbrot",
        "zoom": 45000,
        "centerX": 0.25603102316772636,
        "centerY": -0.0007546292037262689,
        "iteration": 750
    },
    {
        "name": "Iris",
        "formula": "mandelbrot",
        "zoom": 12353467,
        "centerX": 0.250414246919196,
        "centerY": 0.0000134864436812731,
        "iteration": 1850
    },
    {
        "name": "KingBrot",
        "zoom": 246667851,
        "formula": "mandelbrot",
        "centerX": 0.2542099079452338,
        "centerY": -0.0004374588482306643,
        "iteration": 1050
    },
    {
        "name": "Wormhole",
        "formula": "mandelbrot",
        "zoom": 856511,
        "centerX": -0.6191860398954405,
        "centerY": 0.4047770628486949,
        "iteration": 1050
    },
    {
        "name": "FurthestWormhole",
        "formula": "mandelbrot",
        "zoom": 1e31,
        "centerX": "-0.619186005054129719688820343920859921109",
        "centerY": "0.404776989920568298280087548587726913760",
        "iteration": 5470
    },
    {
        "name": "Sun",
        "zoom": 44427,
        "formula": "mandelbrot",
        "centerX": -0.776592847,
        "centerY": 0.136640848,
        "iteration": 500
    },
    {
        "name": "Lighting",
        "zoom": 621075,
        "formula": "mandelbrot",
        "centerX": -1.253671586813726,
        "centerY": -0.3826700355112246,
        "iteration": 400
    },
    {
        "name": "Seahorse Valley",
        "zoom": 850,
        "centerX": -0.7453,
        "formula": "mandelbrot",
        "centerY": 0.1127,
        "iteration": 500
    },
    {
        "name": "Triple Spiral",
        "zoom": 2200,
        "formula": "mandelbrot",
        "centerX": -0.08837174,
        "centerY": 0.6544888,
        "iteration": 600
    },
    {
        "name": "Needle",
        "zoom": 3500,
        "formula": "mandelbrot",
        "centerX": -1.25066,
        "centerY": 0.02012,
        "iteration": 700
    },
    {
        "name": "Galaxy",
        "zoom": 180000,
        "formula": "mandelbrot",
        "centerX": -0.745428,
        "centerY": 0.113009,
        "iteration": 1000
    },
    {
        "name": "Dragon",
        "zoom": 950000,
        "formula": "mandelbrot",
        "centerX": -0.743643887037151,
        "centerY": 0.13182590420533,
        "iteration": 1200
    },
    {
        "name": "Cathedral",
        "zoom": 2500000,
        "formula": "mandelbrot",
        "centerX": -0.745433648,
        "centerY": 0.113008441,
        "iteration": 1400
    },
    {
        "name": "Neuron",
        "zoom": 4800000,
        "formula": "mandelbrot",
        "centerX": -0.101096363845,
        "centerY": 0.956286510809,
        "iteration": 1500
    },
    {
        "name": "Eye",
        "zoom": 125000,
        "formula": "mandelbrot",
        "centerX": -0.748,
        "centerY": 0.1,
        "iteration": 900
    },
    {
        "name": "Phoenix",
        "zoom": 750000,
        "formula": "mandelbrot",
        "centerX": -1.769383179,
        "centerY": 0.004236847,
        "iteration": 1000
    },
    {
        "name": "Infinity",
        "zoom": 550000,
        "formula": "mandelbrot",
        "centerX": 0.00164288,
        "centerY": -0.82246652,
        "iteration": 900
    },
    {
        "name": "Orbit Playground",
        "zoom": 1200,
        "formula": "mandelbrot",
        "centerX": -0.74529,
        "centerY": 0.11274,
        "iteration": 700
    },
    {
        "name": "Inside",
        "zoom": 1200000,
        "formula": "mandelbrot",
        "centerX": -1.74974771609071,
        "centerY": 0.00005828594911,
        "iteration": 700
    },
    {
        "name": "Inside2",
        "formula": "mandelbrot",
        "zoom": 120000000,
        "centerX": -0.10715079727776,
        "centerY": -0.91210278793461,
        "iteration": 700
    },
    {
        "name": "Golden Tendril",
        "zoom": 120000,
        "formula": "mandelbrot",
        "centerX": -0.80026,
        "centerY": -0.15574,
        "iteration": 1700
    },
    {
        "name": "Needle Coast",
        "zoom": 140000000,
        "formula": "mandelbrot",
        "centerX": -1.77066592,
        "centerY": 0.01633265,
        "iteration": 1700
    },
    {
        "zoom": 5738.884000658624,
        "centerX": -1.7451299944836673,
        "centerY": -0.0528662033292024,
        "iteration": 200,
        "name": "Hogwarts",
        "formula": "burning"
    },
    {
        "zoom": 23478.130980486105,
        "centerX": -0.8614162860600019,
        "centerY": 0.9489268305981201,
        "iteration": 200,
        "name": "Wind",
        "formula": "omlet"
    },
    {
        "zoom": 409.98212609823315,
        "centerX": -1.6080848454221404,
        "centerY": -0.7829321928536428,
        "iteration": 200,
        "name": "Water",
        "formula": "omlet"
    },
    {
        "zoom": 31304.174640648154,
        "centerX": 0.0746385797681932,
        "centerY": -1.1232121020123786,
        "iteration": 200,
        "name": "Newtron",
        "formula": "omlet"
    },
    {
        "zoom": 186910886.7515945,
        "centerX": -0.25353000075367843,
        "centerY": -1.247999161224358,
        "iteration": 200,
        "name": "Blackhole",
        "formula": "power3"
    },
    {
        "zoom": 292029338.4199525,
        "centerX": 0.5803944995081347,
        "centerY": -0.2238187192800356,
        "iteration": 200,
        "name": "Wormhole",
        "formula": "power3"
    },
    {
        "zoom": 9972555.674170837,
        "centerX": -0.3705013303828256,
        "centerY": -0.9795927777350253,
        "iteration": 200,
        "name": "Tear",
        "formula": "perpendicular"
    },
    {
        "zoom": 26283.99891822445,
        "centerX": 0.15499297511919857,
        "centerY": -0.985539451065501,
        "iteration": 200,
        "name": "Islands",
        "formula": "perpendicular"
    },
    {
        "zoom": 380.1965499919806,
        "centerX": 0.7307304252668294,
        "centerY": -1.0512396566705744,
        "iteration": 200,
        "name": "Snake",
        "formula": "perpendicular"
    },
    {
        "zoom": 793.6766467033057,
        "centerX": 0.44343077315958773,
        "centerY": 1.0581923582725359,
        "iteration": 200,
        "name": "Nest",
        "formula": "perpendicular"
    },
    {
        "zoom": 7247.299771688143,
        "centerX": 0.43991945135939264,
        "centerY": 1.0569627541588846,
        "iteration": 200,
        "name": "Nest2",
        "formula": "perpendicular"
    },
    {
        "zoom": 1923.39342356069,
        "centerX": 0.3927577772862993,
        "centerY": 1.0679143571173035,
        "iteration": 200,
        "name": "Bacteria",
        "formula": "perpendicular"
    },
    {
        "zoom": 95.67343317337169,
        "centerX": -0.48690500911373324,
        "centerY": 0.7009002031895409,
        "iteration": 200,
        "name": "Isolated",
        "formula": "perpendicular"
    },
    {
        "zoom": 81.47704062170374,
        "centerX": -0.546414340628829,
        "centerY": -0.6332863137413183,
        "iteration": 200,
        "name": "reactor",
        "formula": "linear"
    },
    {
        "zoom": 884.5259989352595,
        "centerX": -0.47655831273705107,
        "centerY": -0.6623998539603363,
        "iteration": 200,
        "name": "BigBang",
        "formula": "linear"
    },
    {
        "zoom": 1795.9929334079045,
        "centerX": 0.00036473896716782063,
        "centerY": -0.5277022451213846,
        "iteration": 200,
        "name": "Thew ",
        "formula": "linear"
    },
    { "name": "Power 4 · whole set", "formula": "power4", "zoom": 1.7, "centerX": -0.19, "centerY": 0, "iteration": 200 },
    { "name": "Power 4 · Valley", "formula": "power4", "zoom": 30250, "centerX": "0.73513998700802766158", "centerY": "-0.30223238543953962639", "iteration": 900 },
    { "name": "Power 5 · whole set", "formula": "power5", "zoom": 2, "centerX": 0, "centerY": 0, "iteration": 200 },
    { "name": "Celtic · whole set", "formula": "celtic", "zoom": 1.1, "centerX": -0.74, "centerY": 0, "iteration": 200 },
    { "name": "Buffalo · whole set", "formula": "buffalo", "zoom": 1.57, "centerX": -0.7667, "centerY": 0.6402, "iteration": 200 }
]

// The user's spots kept on this device (signed out), in localStorage under 'mySpots'.
// Older versions stored the whole gallery (built-ins too) under 'locations' and merged it by
// name; on first run the user's own spots are picked out of that once. 'locations' is left
// as it was, as a backup.
function sameSpot(a, b) {
  const near = (x, y) => Math.abs(Number(x) - Number(y)) <= 1e-12 * Math.max(1, Math.abs(Number(x)));
  return (a.formula || 'mandelbrot') === (b.formula || 'mandelbrot') &&
    near(a.centerX, b.centerX) && near(a.centerY, b.centerY) &&
    Math.abs(Math.log10(a.zoom / b.zoom)) < 1e-6;
}

function readLocalSpots() {
  try {
    const mine = JSON.parse(localStorage.getItem('mySpots'));
    if (Array.isArray(mine)) return mine;
    const old = JSON.parse(localStorage.getItem('locations'));
    const picked = Array.isArray(old)
      ? old.filter(l => l && l.name && l.zoom > 0 &&
          !BUILTIN_SPOTS.some(b => b.name === l.name && sameSpot(b, l)))
      : [];
    localStorage.setItem('mySpots', JSON.stringify(picked));
    return picked;
  } catch (e) {
    console.warn('Saved spots could not be read:', e);
    return [];
  }
}

let locations = BUILTIN_SPOTS.slice(); // built-ins + the user's spots (see spots.js)
