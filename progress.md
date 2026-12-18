# Progress

Read this before starting any task. Log every change here (see the rules in [CLAUDE.md](CLAUDE.md)).

## Current status

- GPU rendering with WebGL2 (no p5, no CPU worker), smooth colouring, 7 formulas, 7 palettes, gallery of presets, save to `localStorage`.
- Phase 0 and Phase 1 (GPU renderer) are committed on `main` (not pushed).
- Owner decisions (2026-12-18): deep zoom target is ~1e30 (Phase 2); Phase 3 (deeper) is not needed for now. Smoother animations and controls for trackpad, keyboard and phone are required (Phase 4 in CLAUDE.md).

## Next up

- Phase 2: perturbation deep zoom to ~1e30 (df64 currently stops at ~1e12).
- Phase 4: smooth fly-to path, trackpad two-finger pan, keyboard-only pan, phone layout and buttons, Julia preview and the rest.

## Change log

Newest first. Format: date – what and why – files – open points.

### 2026-12-18 – Phase 1: WebGL2 GPU renderer
- New `renderer.js` (`FractalRenderer`): the iteration loop runs in a WebGL2 fragment shader. Compute pass writes a smooth iteration count (fixed point in an R32UI texture, 0 = inside); display pass colours it through a 256-texel palette texture. Changing the palette no longer recalculates anything.
- Smooth (continuous) colouring with escape radius 256; the old per-band shade factor is replaced by a constant ×1.25 brightness for escaped pixels, so the overall look stays close to before.
- Precision: float32 for shallow zooms, double-float (df64) below a pixel step of 2e-5. One shader program per formula and precision, compiled on first use.
- Rendering is split into jobs: while the view moves, a lower-resolution job (adaptive `moveRes`) is finished every frame; when still, a full-resolution job fills in row by row within an adaptive per-frame budget. The display pass shows the last finished frame remapped to the current view, so moving is instant and nothing flashes.
- Removed p5 entirely and the CPU worker (`worker.js`). `sketch.js` became `app.js`: own frame loop (runs only while something changes), Pointer Events for mouse/touch/pen, wheel, keyboard, fly-to, orbit and joystick drawn on a 2D overlay canvas, PNG snapshot from the WebGL canvas.
- Behaviour kept from the p5 version: all keys, joystick zoom, strafe, inertia, double-click zoom, Shift+click orbit, fly-to easing, zoom limits.
- Behaviour improved while porting (these were on the Phase 4 list): motion is scaled by frame time (same speed at any frame rate); fling uses the average velocity of the last ~120 ms; pinch also pans; wheel zoom is proportional to the scroll amount (so trackpad pinch works); dragging stops a running fly-to.
- New `palettes.js` (moved from the worker). `#fatal` message if WebGL2 is missing or the GPU context is lost.
- Checked in the browser: renders with no console errors; GPU vs CPU doubles: 99% of sampled pixels identical at zoom 1, 93% identical / 99.7% within one iteration at 4.4e9 (differences are on the set's boundary), no blockiness at 3e12; wheel, drag, Shift+click orbit, hold W, palette change without recompute, formula switch, preset fly-to, snapshot image, two-pointer pinch (×2 zoom, anchor stays under the fingers), phone-size viewport.
- Not checked: how it feels with a real mouse, trackpad or phone (the preview pane runs throttled), performance on a weak GPU, the actual snapshot download.
- Known regression: df64 resolves to ~1e12 instead of ~1e13 with CPU doubles; only the "Circles" preset (2.5e13) is affected. Phase 2 fixes this.
- Files: `renderer.js`, `palettes.js` (new); `sketch.js` → `app.js` (rewritten); `worker.js` (deleted); `index.html`, `style.css`, `formulas.js` (comment), `CLAUDE.md`, `progress.md`.

### 2026-12-18 – Phase 0: cleanup and bug fixes
- Removed unused files: local `p5.js` and `p5.sound.min.js` (p5 loads from the CDN), the empty `mandelbrot.js`, and the p5.sound CDN script (nothing used it; music plays through a plain `<audio>` tag).
- `STAY.mp3`: removed from git tracking and added to `.gitignore` (possible copyright issue in a public repo). The file stays on disk, so music still works locally. It is still in git history, and a site deployed from the repo will have no music; the Mute button then shows "No music" instead of failing silently.
- New `formulas.js` with `iterate()`, shared by `worker.js` (`importScripts`) and the page.
- Fix: Shift+click orbits now use the selected formula and start at z = c like the renderer (they always used Mandelbrot from z = 0).
- Fix: pan with the left mouse button as well as the middle one, only when the drag starts on the canvas. Double-click and Shift+click also ignore the panel now. Fling is skipped if the mouse stopped before release. Grab/grabbing cursor added.
- Fix: preset `iteration` values were ignored. They now act as a minimum through `ITER_FACTOR` (a multiplier on the automatic count that scales with zoom). Exact values were not used because most saved spots stored the default 200, which would have made them look worse. Saving a spot now stores the iteration count actually used.
- Fix: "RangeError: offset is out of bounds" when the window was resized while a frame was rendering; the stale frame is now dropped and redrawn.
- Added `.claude/launch.json` (local server on port 8765) for previews.
- Checked in the browser: page renders with no console errors, left-drag pans, clicks on the panel don't pan, Burning Ship orbit matches the formula, resize during a render no longer throws.
- Not checked: real mouse/touch feel (the preview runs throttled), music button with the file missing.
- Files: `formulas.js` (new), `worker.js`, `sketch.js`, `controls.js`, `index.html`, `style.css`, `.gitignore` (new), `.claude/launch.json` (new), `CLAUDE.md`; deleted `p5.js`, `p5.sound.min.js`, `mandelbrot.js`; `STAY.mp3` untracked.

### 2026-12-18 – Project docs added
- Added `CLAUDE.md` with the project context (files, how rendering works, controls, known issues, roadmap) and the working rules: read `progress.md` before any task, log every change here.
- Added this `progress.md`.
- Files: `CLAUDE.md`, `progress.md` (new). No code changed.
- Committed together with Phase 0.
