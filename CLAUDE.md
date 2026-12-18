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
| `index.html` | Page layout: `#view` (WebGL canvas), `#overlay` (2D canvas for orbits and the joystick), `#fatal` (error message), "Explorer" side panel (stats, formula/colour/gallery selects, buttons), info modal, `<audio>` element. Loads `formulas.js`, `palettes.js`, `data.js`, `controls.js`, `renderer.js`, `app.js`. No libraries. |
| `renderer.js` | `FractalRenderer`: WebGL2 compute + display passes, shaders (float32 and df64, one program per formula, compiled lazily), job scheduling into two R32UI textures, palette texture. |
| `app.js` | View state (`view = {cx, cy, zoom}`, `ITER_FACTOR`), frame loop and render scheduling, pointer/wheel/keyboard input, fly-to animation, orbit + joystick overlay, stats, snapshot, panel actions (`setFormula`, `setPalette`, `setLocation`, `getLocation`, `takeSnap`, `resetLocation`). |
| `palettes.js` | `PALETTES`: colour stops per palette. |
| `formulas.js` | `iterate(formula, a, b, ca, cb)` on the CPU, used for orbits. The same formulas exist in GLSL in `renderer.js`: **change both together**. |
| `controls.js` | DOM side of the panel: gallery list (filtered by formula), save location to `localStorage`, mute, panel/modal toggles. Holds the global `currentFormula`. |
| `data.js` | Built-in preset locations (`locations` array: name, formula, zoom, centerX, centerY, iteration), merged with ones saved in `localStorage`. |
| `style.css` | Canvas, panel and modal styles. |
| `STAY.mp3` | Background music (looped, starts muted). **Not in git** (`.gitignore`, possible copyright issue); kept only locally. The Mute button shows "No music" when the file is missing. |
| `.claude/launch.json` | Dev server for previews: `python3 -m http.server 8765`. |

## How rendering works (current)

- View: the visible width in the complex plane is `4 / zoom` across the canvas width; `scale() = 4 / (cssWidth * zoom)` converts CSS px to complex units. Screen y grows downwards and so does the imaginary part (kept from the original CPU version).
- Canvas resolution is CSS size × `devicePixelRatio`, capped at 2.
- **Compute pass** (`computeSource`): fragment shader, one pixel per texel, z0 = c, escape radius 256. Writes a smooth iteration count `v = n + 1 - log_d(log|z| / log 256)` as fixed point into an R32UI texture: `uint(v * 256) + 1`, `0` = inside. R32UI is colour-renderable in core WebGL2, so phones without float-texture extensions work.
- **Precision:** float32 while the device pixel step is ≥ `DF64_STEP` (2e-5, about zoom 100), then df64 (pairs of float32, ~48 bits) with `uOne` (= 1.0) in the error-free transforms so compilers can't optimise them away. Checked against CPU doubles: same results to ~1e12, still clean at 3e12. Beyond that detail degrades until Phase 2.
- **Jobs:** one job = one view at one resolution, keyed by a string of view + formula + iterations + size + resolution. Rendered into the back slot (scissored rows), swapped to front when complete. While the view is moving (changed within the last 150 ms) the job uses resolution `moveRes` and is finished in the same frame; when still, a full-resolution job is rendered a few rows per frame within `workBudget` (estimated pixel-iterations per frame, df64 counted ×10). Both adapt to the measured frame time.
- **Display pass:** for every screen pixel, sample the back job's finished rows, else the front job, each remapped from its own view to the current one (`_map`, done in doubles on the CPU), with bilinear blending of the 4 coloured texels. So pans and zooms show instantly before the new frame is ready.
- **Colour:** `t = v / maxIter` into a 256-texel palette texture built from `PALETTES` (same mapping as the old CPU version), escaped pixels ×1.25 brightness, inside = palette[0]. Changing palette only reruns the display pass.
- Iterations: `getIterations() = autoIterations(zoom) * ITER_FACTOR`, with `autoIterations(z) = 200 + log10(z) * 170`. A preset's `iteration` only raises `ITER_FACTOR` (via `iterFactorFor`), never lowers it, and the factor scales with zoom. Saved spots store the iteration count actually used.
- Formulas: `mandelbrot`, `burning`, `tricorn`, `power3`, `perpendicular`, `omlet`, `linear` (`FORMULA_IDS` in renderer.js).
- Palettes: `original`, `pastel`, `bnw`, `ocean`, `lava`, `synthwave`, `forest`.
- Debugging in the console: `renderer.front` / `renderer.job` show the current jobs, `renderer.readFront(x, row)` reads a raw value (row 0 = top).

## Controls

Pointer events (mouse, touch and pen share one code path):
- Drag with left or middle mouse button / one finger to pan; release while moving flings (velocity averaged over the last ~120 ms).
- Two fingers: pinch zooms and pans together (the point under the fingers stays under them).
- Mouse wheel zooms towards the cursor, proportional to the scroll amount; trackpad pinch (wheel + `ctrlKey`) zooms too.
- Double-click zooms ×2 at the cursor. Shift+click shows the orbit of that point.
- Keyboard: W/S or Up/Down zoom while the mouse steers like a joystick (Shift = faster), A/D or Left/Right strafe, `p` snapshot (PNG), `r` zoom out, Esc stops a fly-to. Keys are ignored while a select or input has focus.
- Motion constants are per 60 fps frame and scaled by `dt`, so speed doesn't depend on the frame rate.

## Known issues

- Precision: df64 holds detail to ~1e12 (slightly less than CPU doubles, ~1e13). Zoom is capped at `120657239077606`; the "Circles" preset (2.5e13) is past the clean range.
- Animations are not smooth enough: the gallery fly-to swerves ("goes here and there") because centre and zoom are interpolated separately.
- Laptop trackpad two-finger scroll zooms instead of panning; no keyboard-only pan without the joystick; the panel covers most of a phone screen and has no on-screen zoom buttons.
- The full-resolution frame fills in top to bottom; on slow GPUs at deep zoom the wipe is visible.
- `STAY.mp3` was removed from git tracking, but it is still in the repo's history.

## Roadmap

Goal: smoother, more interactive, and much deeper zoom.

- **Phase 0 – cleanup:** done 2026-12-18 (see progress.md).
- **Phase 1 – GPU renderer:** done 2026-12-18 (see progress.md). Iteration counts are stored as R32UI fixed point rather than a float texture (works without extensions).
- **Phase 2 – perturbation (deep zoom):** reference orbit computed on the CPU in arbitrary precision (`BigInt` fixed-point, in a worker), uploaded as a texture; each pixel iterates only the delta `δ' = 2·Z·δ + δ² + δc` on the GPU; glitch handling by rebasing (when `|Z+δ| < |δ|`). Target ~1e30 (agreed with the owner; no need to go deeper for now). Mandelbrot (and Tricorn) first; `abs()`-based formulas need special handling. Raise `MAX_ZOOM` when this lands.
- **Phase 3 – deeper still:** not needed for now (owner's decision, 2026-12-18: 1e30 is enough). For later: extended-exponent floats ("floatexp") past ~1e38; bilinear approximation (BLA) to skip iterations at high iteration counts.
- **Phase 4 – interactivity and smoothness:**
  - Smooth animations everywhere: fly-to along a proper zoom-and-pan path (e.g. van Wijk & Nuij "smooth and efficient zooming and panning", interpolating zoom in log space) at constant perceived speed. (Frame-rate independence and the averaged fling are done.)
  - Controls for every device, not just a mouse:
    - Laptop trackpad: two-finger scroll pans (pinch already zooms).
    - Keyboard only: pan and zoom without the mouse.
    - Phone: double-tap zoom, on-screen buttons, panel that fits a small screen. (One-finger pan and pinch-with-pan are done.)
  - Live Julia preview for the point under the cursor, shareable URL hash, auto-zoom with recording, iteration slider, palette editor.
