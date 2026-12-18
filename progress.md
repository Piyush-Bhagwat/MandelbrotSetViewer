# Progress

Read this before starting any task. Log every change here (see the rules in [CLAUDE.md](CLAUDE.md)).

## Current status

- Still CPU rendering in a Web Worker (p5 for the canvas), 7 formulas, 7 palettes, gallery of presets, save to `localStorage`.
- Phase 0 (cleanup and bug fixes) is done and committed on `main` (not pushed).
- Owner decisions (2026-12-18): deep zoom target is ~1e30 (Phase 2); Phase 3 (deeper) is not needed for now. Smoother animations and controls for trackpad, keyboard and phone are required (Phase 4 in CLAUDE.md).

## Next up

- Phase 1: WebGL2 GPU renderer with smooth colouring and double-float maths.
- Phase 2: perturbation deep zoom to ~1e30.
- Phase 4: smooth animations, controls for trackpad/keyboard/phone, Julia preview and the rest.

## Change log

Newest first. Format: date – what and why – files – open points.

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
