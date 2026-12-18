# Mandelbrot Set Viewer

An interactive fractal explorer that runs in the browser. Plain HTML/CSS/JS, no build step: open `index.html` (served over HTTP, because Web Workers don't load from `file://`).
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
| `index.html` | Page layout: canvas, "Explorer" side panel (stats, formula/colour/gallery selects, buttons), info modal, `<audio>` element. Loads p5 from the jsDelivr CDN, then `formulas.js`, `data.js`, `controls.js`, `sketch.js`. |
| `sketch.js` | p5 sketch. View state (`CENTER_X`, `CENTER_Y`, `ZOOM`, `ITER_FACTOR`), progressive rendering, input (wheel, left/middle drag, WASD/arrows "joystick", touch pinch, double-click zoom, Shift+click orbit), gallery fly-to animation, snapshots. |
| `formulas.js` | `iterate(formula, a, b, ca, cb)`: one step of every formula. Shared by the worker (`importScripts`) and the page (orbits), so both always agree. |
| `worker.js` | Web Worker that does the actual escape-time iteration on the CPU and returns an RGBA buffer. Holds the colour palettes. |
| `controls.js` | DOM side of the panel: gallery list (filtered by formula), save location to `localStorage`, mute, panel/modal toggles. |
| `data.js` | Built-in preset locations (`locations` array: name, formula, zoom, centerX, centerY, iteration), merged with ones saved in `localStorage`. |
| `style.css` | Panel and modal styles. |
| `STAY.mp3` | Background music (looped, starts muted). **Not in git** (`.gitignore`, possible copyright issue); kept only locally. The Mute button shows "No music" when the file is missing. |
| `.claude/launch.json` | Dev server for previews: `python3 -m http.server 8765`. |

## How rendering works (current)

- View: the visible width in the complex plane is `4 / ZOOM`; `scale() = 4 / (width * ZOOM)` converts pixels to complex units.
- `drawBrot()` posts the view to the worker. Only one request is in flight; a newer one replaces any pending one (`pendingRequest`).
- Progressive refinement: `CELL_SIZE = [32, 16, 8, 4, 2, 1]`. Each pass renders the whole screen in `cellS`-sized blocks; `onWorkerMessage` advances to the next pass. While moving, rendering restarts at `CELL_IDX = 3` (4px blocks).
- Iterations: `getIterations() = autoIterations(ZOOM) * ITER_FACTOR`, with `autoIterations(z) = 200 + log10(z) * 170`. A preset's `iteration` only raises `ITER_FACTOR` (via `iterFactorFor`), never lowers it, and the factor scales with zoom. Saved spots store the iteration count actually used.
- Escape radius `LIMIT = 20`. Colour = palette lerp on `n / maxIter`, multiplied by a shade factor from `log|z|`.
- Formulas (`worker.js` `iterate`): `mandelbrot`, `burning`, `tricorn`, `power3`, `perpendicular`, `omlet`, `linear`.
- Palettes: `original`, `pastel`, `bnw`, `ocean`, `lava`, `synthwave`, `forest`.

## Controls

Mouse wheel zoom (towards the cursor), left- or middle-button drag on the canvas to pan (with inertia), W/S or Up/Down to zoom while the mouse steers like a joystick (Shift = faster), A/D or Left/Right to strafe, double-click to zoom ×2, Shift+click to show an orbit, `p` snapshot, `r` zoom out, Esc stops a fly-to animation. Touch: one-finger pan, two-finger pinch.

## Known issues

- Precision: everything uses JS doubles, so detail breaks down around zoom 1e13–1e14; zoom is also hard-capped at `120657239077606`.
- Colouring uses whole iteration counts, so colour bands are visible.
- Every move re-renders from scratch instead of reusing the previous frame.
- Animations are not smooth enough: the gallery fly-to swerves ("goes here and there") because centre and zoom are interpolated separately; the fling after a drag uses only the last mouse delta, so one fast move can throw the view far.
- Controls assume a mouse. Laptop trackpads (two-finger scroll is treated as zoom, no pan) and phones need better support.
- `STAY.mp3` was removed from git tracking, but it is still in the repo's history.

## Roadmap

Goal: smoother, more interactive, and much deeper zoom.

- **Phase 0 – cleanup:** done 2026-12-18 (see progress.md).
- **Phase 1 – GPU renderer:** WebGL2 fragment shader for the iteration loop; smooth (continuous) colouring `n + 1 - log2(log|z|)`; palettes as a 1D texture; iteration counts kept in a float texture with a separate colouring pass (palette changes without re-rendering); reuse the last frame while moving; double-float ("df64") maths to reach ~1e13 on the GPU. Note: GPU floats are 32-bit, so plain float32 only reaches ~1e4–1e5 zoom.
- **Phase 2 – perturbation (deep zoom):** reference orbit computed on the CPU in arbitrary precision (`BigInt` fixed-point, in a worker), uploaded as a texture; each pixel iterates only the delta `δ' = 2·Z·δ + δ² + δc` on the GPU; glitch handling by rebasing (when `|Z+δ| < |δ|`). Target ~1e30 (agreed with the owner; no need to go deeper for now). Mandelbrot (and Tricorn) first; `abs()`-based formulas need special handling.
- **Phase 3 – deeper still:** not needed for now (owner's decision, 2026-12-18: 1e30 is enough). For later: extended-exponent floats ("floatexp") past ~1e38; bilinear approximation (BLA) to skip iterations at high iteration counts.
- **Phase 4 – interactivity and smoothness:**
  - Smooth animations everywhere: fly-to along a proper zoom-and-pan path (e.g. van Wijk & Nuij "smooth and efficient zooming and panning", interpolating zoom in log space) at constant perceived speed; frame-rate independent easing; fling velocity averaged over the last ~100 ms of a drag.
  - Controls for every device, not just a mouse:
    - Laptop trackpad: two-finger scroll pans, pinch (wheel events with `ctrlKey`) zooms.
    - Keyboard only: pan and zoom without the mouse.
    - Phone: one-finger pan, two-finger pinch that also pans, double-tap zoom, on-screen buttons, panel that fits a small screen.
  - Live Julia preview for the point under the cursor, shareable URL hash, auto-zoom with recording, iteration slider, palette editor.

Planned direction: drop p5 for raw WebGL2 rendering (p5 can't easily do float render targets and multi-pass), keep the panel/input code as plain JS.
