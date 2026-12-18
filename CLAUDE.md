# Mandelbrot Set Viewer

An interactive fractal explorer that runs in the browser. Plain HTML/CSS/JS, no build step, no libraries; renders on the GPU with WebGL2. Serve the folder over HTTP to run it (see `.claude/launch.json`).
Repo: https://github.com/Piyush-Bhagwat/MandelbrotSetViewer

## Working rules (always follow)

1. **Before starting any task, read [progress.md](progress.md).** It is the log of what has been done, what is in progress and what is next. Do not repeat or undo finished work without a reason.
2. **Whenever you change something, record it in [progress.md](progress.md)** in the same session, before the task is called done. Add an entry under "Change log" (newest first) with:
   - the date (YYYY-MM-DD),
   - what changed and why,
   - the files touched,
   - anything left unfinished, broken or not yet verified.
   Also update the "Current status" and "Next up" sections when they change.
3. Keep this file (CLAUDE.md) up to date when the architecture, file layout or roadmap changes. progress.md is for history; CLAUDE.md is for how the project works now.

## Files

| File | Role |
|---|---|
| `index.html` | Page layout: `#view` (WebGL canvas), `#overlay` (2D canvas for orbits and the joystick), `#fatal` (error message), `#progress` (render progress bar), `#toast`, "Explorer" panel (stats + copy link, formula/colour selects, Brightness and Detail sliders, gallery + Fly, save/snapshot/music, "Go to coordinates" box, collapsible controls help with the Scroll setting), on-screen buttons `.zoom-ctrl` (+, −, home, full screen; after the panel in the markup so CSS can hide them under the phone sheet), info modal, `<audio>` element. Also `#orbitChip` (orbit info + Clear), `#julia` (preview box), switches for the Julia preview and spot names. Loads `formulas.js`, `palettes.js`, `data.js`, `controls.js`, `bigfixed.js`, `renderer.js`, `julia.js`, `app.js`. No libraries. |
| `renderer.js` | `FractalRenderer`: WebGL2 compute + display passes, shaders (float32, df64, perturbation fast/precise; one program per formula and mode, compiled lazily), job scheduling into two R32UI textures, palette texture, reference-orbit management, colour mapping (quantile matching; also measured while moving via an asynchronous PBO + fence readback, `_startAsyncSample`/`_pollAsyncSample`), `estimatedIters` (average real iterations, for work budgets), GPU max-reduction, `warmUp` (pre-compiles deep shaders when idle). |
| `julia.js` | `JuliaPreview`: live Julia set of the formula for c = point under the mouse (or the screen centre without a hovering mouse). Own small canvas + WebGL2 context, created on enable and destroyed (`WEBGL_lose_context`) on disable, so it uses no GPU while off; draws only when c/formula/palette/brightness change. Uses `FSTEP_F32`, `VERT_SRC`, `paletteTexels` from renderer.js. |
| `bigfixed.js` | `BigInt` fixed point with 320 fractional bits for the view centre: `fx`, `fxNum`, `fxLerp`, `fxParse`, `fxToString`, `fxDigitsFor`. |
| `orbit-worker.js` | Web Worker: reference orbit for perturbation in `BigInt` (Mandelbrot, Tricorn, Power 3), returned as hi/lo float32 pairs. |
| `app.js` | View state (`view = {cx, cy, zoom}`, cx/cy are `BigInt` fixed point; move with `panBy`; `ITER_FACTOR`), frame loop and render scheduling, pointer/wheel/keyboard input, smooth zoom (`smoothZoom`), fly-to along the van Wijk & Nuij path (`makeFlight`/`stepFlight`), URL hash (`readHash`/`writeHash`), progress bar, toasts, orbit + joystick overlay, stats, snapshot, panel actions (`setFormula`, `setPalette`, `setLocation`, `getLocation`, `goHome`, `zoomButton`, `setBrightness`, `setDetail`, `setAnimSpeed`, `setScrollMode`, `copyLink`, `togglePause`/`stopAnimations`, `fillGoto`/`gotoCoords`/`splitPair` (coordinate entry), `toggleFullscreen`, `takeSnap`, `resetLocation`). |
| `palettes.js` | `PALETTES`: colour stops per palette; `STARRY`: palettes that draw stars (`space`). |
| `formulas.js` | `iterate(formula, a, b, ca, cb)` on the CPU, used for orbits. The same formulas exist in GLSL in `renderer.js` (`FSTEP_F32`, shared with the Julia preview, and `dstep` for df64): **change all together**. |
| `controls.js` | DOM side of the panel: gallery list (filtered by formula), save location to `localStorage`, music, panel/modal toggles (`toggleNav(open?)`; the panel starts closed on phones). Holds the global `currentFormula`. |
| `data.js` | Built-in preset locations (`locations` array: name, formula, zoom, centerX, centerY, iteration), merged with ones saved in `localStorage`. |
| `style.css` | Canvas, panel, on-screen buttons, progress bar, toast and modal styles (CSS variables at the top). Below 600 px wide the panel is a bottom sheet. |
| `STAY.mp3` | Background music (looped, starts muted). **Not in git** (`.gitignore`, possible copyright issue); kept only locally. The Mute button shows "No music" when the file is missing. |
| `.claude/launch.json` | Dev server for previews: `python3 -m http.server 8765`. |

## How rendering works (current)

- View: the visible width in the complex plane is `4 / zoom` across the canvas width; `scale() = 4 / (cssWidth * zoom)` converts CSS px to complex units. Screen y grows downwards and so does the imaginary part (kept from the original CPU version), so pictures are mirrored top-to-bottom compared with most other viewers (same point c = x + yi, imaginary axis pointing down). Coordinates are standard; "zoom" is this app's own definition.
- Canvas resolution is CSS size × `devicePixelRatio`, capped at 2.
- **Compute pass** (`computeSource`): fragment shader, one pixel per texel, z0 = c, escape radius 256. Writes a smooth iteration count `v = n + 1 - log_d(log|z| / log 256)` as fixed point into an R32UI texture: `uint(v * 256) + 1`, `0` = inside. R32UI is colour-renderable in core WebGL2, so phones without float-texture extensions work.
- **Precision modes** (`startJob`): float32 while the device pixel step is ≥ `DF64_STEP` (2e-5, about zoom 100). Below that, Mandelbrot/Tricorn/Power 3 (`PERTURB_FORMULAS`) use perturbation, the others df64 (pairs of float32, ~48 bits, `uOne` = 1.0 in the error-free transforms so compilers can't optimise them away; clean to ~1e12, capped at 1.2e14). Max zoom per formula: `maxZoomFor()` (1e31 with perturbation).
- **Perturbation:** a reference orbit Z_n is computed in `BigInt` in `orbit-worker.js` (precision log2(zoom) + 96 bits) and uploaded as RGBA32F (hi/lo pairs, 2048 per row). Each pixel iterates only its delta, `dz' = f(Z+dz) - f(Z) + dc`, and rebases (`dz = Z+dz`, back to Z_0) when |Z+dz| < |dz| or the reference ends (Zhuoran's method; no glitch detection needed). Two shader modes: `MODE_PERTURB` (float32 deltas, while moving) and `MODE_PERTURB_DF` (df64 deltas scaled by a power of two `uScale` so they never underflow float32; still frames). The view centre is `BigInt`; only the small offset job-centre − reference is passed as a float.
- **Reference management:** a reference is reused if it has the same formula, enough bits and iterations, and lies within 2 view widths; else a new one is requested (jobs wait, `waitingForReference`). After a full frame, if any pixel outlived the reference, the longest-living pixel (GPU max-reduction `_maxPixel`, exact) becomes the new reference and the frame is redrawn; this stops when a new reference isn't longer (`improveBlocked`) or after 16 tries.
- **Jobs:** one job = one view at one resolution, keyed by a string of view + formula + iterations + size + resolution. Rendered into the back slot (scissored rows), swapped to front when complete. While the view is moving (changed within the last 150 ms) the job is rendered in the fast mode at a resolution derived from `moveBudget` and the view's cost per pixel (maxIter × mode cost), and finished in the same frame; when still, a full-resolution job is rendered a few rows per frame within `workBudget` (pixels × `estimatedIters` × `MODE_COST`: float32 1, df64 10, perturb fast 2, perturb precise 14). Both budgets adapt to the measured frame time: +2 %/+15 % per fast frame, cut by 20/dt on a slow one (GPU time shows up late, so they must not overshoot).
- **Display pass:** for every screen pixel, sample the back job's finished rows, else the front job, each remapped from its own view to the current one (`_map`, done in doubles on the CPU), with bilinear blending of the 4 coloured texels. So pans and zooms show instantly before the new frame is ready.
- **Colour:** histogram matching. After each full frame, the escape counts are measured at 21 quantiles (`COLOUR_P`, `_measureColour`); quantile p is drawn at palette position `COLOUR_T[p]^(1/2^brightness)`, piecewise linear in the display shader (`uStopV`/`uStopT`), eased over ~180 ms. `COLOUR_T` is the distribution of the classic view (Mandelbrot at zoom 1 with t = v / maxIter), so brightness 0 = the original look and every depth gets the same balance of dark and bright. Default brightness 0.5 (slider, saved in `localStorage`). Palette texture: 256 texels from `PALETTES`, escaped pixels ×1.25, inside = palette[0]. Changing palette or brightness only reruns the display pass.
- Iterations: `getIterations() = autoIterations(zoom) * ITER_FACTOR` (the Detail slider sets `ITER_FACTOR` = 2^(−1..3)), with `autoIterations(z) = 200 + log10(z) * 170`. A preset's `iteration` only raises `ITER_FACTOR` (via `iterFactorFor`), never lowers it, and the factor scales with zoom. Saved spots store the iteration count actually used.
- Formulas: `mandelbrot`, `burning`, `tricorn`, `power3`, `perpendicular`, `omlet`, `linear` (`FORMULA_IDS` in renderer.js).
- Palettes: `original`, `pastel`, `bnw`, `ocean`, `lava`, `synthwave`, `forest`, `space` (the default, `currentColor` in app.js).
- **Stars** (palettes in `STARRY`, i.e. Space): drawn in the display pass where the pixel is inside the set or its palette position is low (fade over t = 0.08–0.22), so only in empty areas. Four layers of square cells of 2^m complex units (24–384 CSS px on screen); zooming in, the smallest layer fades in and the largest fades out. At most one star per cell (hash of the cell index, kept off the cell edges). The view centre's cell index (mod 4096) and position in its cell are computed from the BigInt centre (`_starLayers`), so stars stay fixed in the plane at any depth (checked at 1e25: a 40 px pan moves them exactly 40 px). Static, no animation, so no extra GPU work when idle.
- Shareable link: the URL hash `#f=formula&z=zoom&x=…&y=…[&d=detail]` is rewritten whenever the view settles; opening it jumps there, changing it while open flies there.
- **Cache busting:** every script/stylesheet in `index.html` and the worker URL in `renderer.js` carry `?v=N`. Bump N in both whenever a file changes, or browsers keep running old code.
- Debugging in the console: `renderer.front` / `renderer.job` show the current jobs, `renderer.readFront(x, row)` reads a raw value (row 0 = top).

## Controls

Pointer events (mouse, touch and pen share one code path):
- Drag with left or middle mouse button / one finger to pan; release while moving flings (velocity averaged over the last ~120 ms).
- Two fingers: pinch zooms and pans together (the point under the fingers stays under them). Double-tap zooms ×2.
- Mouse wheel zooms towards the cursor, eased (`smoothZoom`). Trackpad: two-finger scroll pans, pinch (wheel + `ctrlKey`) zooms. A trackpad is detected per gesture by sideways, fractional or small (< 30 px) deltas; the "Scroll does" setting (Auto / Always zoom / Always pan, saved) overrides it.
- Click (press and release within 350 ms, < 6 px movement) glides that point to the centre (`centreOn`, `panAnim`). Double-click / double-tap: the first click's point is centred and the view zooms ×2 around the centre (`zoomOnClicked`), so the point ends up centred and twice as big. Tap on touch screens centres too.
- Shift+click shows the orbit of that point: fading colour-graded line, ring at c, red end dot if it escaped; a chip at the top says how many steps and has Clear (also `C` or Esc).
- Julia preview: panel switch or `J` (saved in `localStorage`).
- Names of spots (`drawNames`): gallery and saved spots of the current formula are labelled at their exact coordinate while on screen and the zoom is between 10,000× shallower and 1,000× deeper than the spot's zoom (`NAME_RANGE`, faded over the last half decade); overlapping names are dropped (closest zoom wins, max 12). Clicking a name flies there. Panel switch or `N` (saved).
- Keyboard: arrows (and A/D) pan with a short glide; `+`/`-` zoom at the centre; W/S zoom while the mouse steers like a joystick; Shift = faster; `r` zoom out, `h` panel, `f` full screen, `p` snapshot, `j` Julia preview, `n` spot names, `c` clear orbit, Esc stops a fly-to and clears the orbit. Keys are ignored while a select or input has focus or with Ctrl/Alt/Meta.
- On-screen buttons: zoom in/out, home, full screen.
- Go to coordinates (panel): real, imaginary, zoom; pasting "x, y" or "x + yi" into the first box splits it; "Use current" fills the current view; invalid fields turn red.
- Pause: a bar with Pause/Resume and Stop shows while a fly-to runs (`updateFlightBar`); Space pauses/resumes, Esc stops (`stopAnimations`). `animPaused` freezes the fly-to, eased zoom and glide; while paused they don't count as activity, so the frame loop idles and the paused view finishes at full resolution. Any drag/wheel/key zoom cancels the paused flight.
- Fly-to (gallery "Fly", home, `r`, links): van Wijk & Nuij optimal path, rho = 1.4, duration 0.5 s + 0.23 s per unit of path length (0.7–9 s), cosine ease. Evaluated backwards from the target in its second half so deep targets keep full precision.
- Motion constants are per 60 fps frame and scaled by `dt`, so speed doesn't depend on the frame rate.
- Animation slider (`ANIM_SPEED`, ×0.01–×1, log scale, saved): read every frame, so it also changes a running animation. It scales the fly-to clock (`stepFlight`) and slows the eased zoom (wheel, buttons, `+`/`-`, double-click) and the click-to-centre glide. Direct input (drag, fling, W/S, arrows) is not slowed.
- Panel updates: `updateStats` writes only changed text (`setText`) and nothing while a `<select>` has focus; `writeHash` also waits. The position box has a fixed height. Selects blur after a change. Reason: some browsers close an open dropdown when the panel re-lays out.

## Known issues

- Precision: Burning Ship, Perpendicular, Omlet and Linear have no perturbation (they need "diffabs"); df64 holds them to ~1e12, capped at 1.2e14. Mandelbrot/Tricorn/Power 3 go to 1e31.
- Deep still frames are slow (~0.7–3 s at 1e23–1e30 on a laptop GPU): df64 deltas and no series approximation/BLA. Very long reference orbits (> ~2048 × max texture height) are not handled.
- Some spots need more iterations than automatic (all black); a hint suggests the Detail slider, nothing raises it automatically.
- Trackpad detection is a heuristic; a high-resolution mouse wheel may be taken for a trackpad (then use the Scroll setting).
- The full-resolution frame fills in top to bottom; on slow GPUs at deep zoom the wipe is visible.
- `STAY.mp3` was removed from git tracking, but it is still in the repo's history.

## Roadmap

Goal: smoother, more interactive, and much deeper zoom.

- **Phase 0 – cleanup:** done 2026-12-18 (see progress.md).
- **Phase 1 – GPU renderer:** done 2026-12-18 (see progress.md). Iteration counts are stored as R32UI fixed point rather than a float texture (works without extensions).
- **Phase 2 – perturbation (deep zoom):** done 2026-12-18 (see progress.md): Mandelbrot, Tricorn, Power 3 to 1e31. Possible later: perturbation for `abs()` formulas (diffabs), BLA for speed.
- **Phase 3 – deeper still:** not needed for now (owner's decision, 2026-12-18: 1e30 is enough). For later: extended-exponent floats ("floatexp") past ~1e38; bilinear approximation (BLA) to skip iterations at high iteration counts.
- **Phase 4 – interactivity and smoothness:** done 2026-12-18 (see progress.md): balanced colouring with a brightness slider, van Wijk & Nuij fly-to, eased zoom, trackpad/keyboard/phone controls, on-screen buttons, panel redesign with a phone bottom sheet, Detail (iteration) slider, shareable link, coordinate entry, render progress bar, live Julia preview, click-to-centre, orbit clean-up. Still open: auto-zoom with recording, palette editor.
- **Decided (owner, 2026-12-18): keep the axes and zoom as they are.** The imaginary axis points down (mirrored vs. other viewers) and zoom = 4 / width; the common convention elsewhere is centre + radius (half the view height), zoom = 2 / radius, imaginary up.

## Limits (2026-12-18, measured on the owner's laptop GPU)

- Depth: 1e31 for Mandelbrot/Tricorn/Power 3 (`PERTURB_MAX_ZOOM`); past that the float32 deltas run out of exponent range (~1e-38) and need extended-exponent floats. 1.2e14 for the `abs()` formulas (df64, no perturbation).
- Iterations: automatic 200 + 170 per decade of zoom (5,300 at 1e30); Detail ×8 gives up to ~42,000 there. The reference orbit texture holds 2048 × MAX_TEXTURE_SIZE (16,384 here) ≈ 33 M points, so the orbit length is not the limit; time is. Still frames cost roughly pixels × iterations: e.g. 14,400 iterations at 1e20 took ~7.7 s for a full frame; moving frames stay fast because their resolution drops.
