# Progress

Read this before starting any task. Log every change here (see the rules in [CLAUDE.md](CLAUDE.md)).

## Current status

- GPU rendering with WebGL2 (no libraries), smooth colouring, 11 formulas, 8 palettes (Space with stars is the default), gallery of presets, save to `localStorage`.
- Phases 0, 1, 2 and the main part of 4 are on `main` and pushed (last push: pause/resume, 2026-12-18). The 2026-12-19 work below (name fade, 4 formulas, Save image, Auto explore) is in the working tree, not committed.
- Owner decisions (2026-12-18): deep zoom target is ~1e30; Phase 3 (deeper) not needed for now; keep the axes and zoom definition; Animation slider stays logarithmic.

## Next up

- Owner to try Save image and Auto explore in their own browser; commit when happy.
- Possible: better gallery spots for Power 5, Celtic and Buffalo (only overviews so far); palette editor; recording an auto explore as video.

## Change log

Newest first. Format: date – what and why – files – open points.

### 2026-12-19 – Name fade, 4 new formulas, Save image (poster), Auto explore
- **Spot names fade once you are past the spot** (owner asked): full strength up to 2× deeper than the spot, then fading slowly until gone at 100× deeper (`NAME_FADE_FROM`, `NAME_RANGE`). Checked on "Circles": alpha 255 at ×1 and ×2, 194 at ×10, 117 at ×30, hidden at ×90.
- **New formulas** (owner asked for more): Power 4 (z⁴ + c), Power 5 (z⁵ + c), Celtic (|Re z²| + i Im z² + c), Buffalo (|Re z²| − i|2ab| + c). In all three places (`FSTEP_F32`, `dstep` df64, `formulas.js`); smoothing uses the formula's degree (`FORMULA_DEGREE`). Power 4 also has perturbation (fast and precise shader branches + BigInt orbit in the worker), so it goes to 1e31; Power 5, Celtic and Buffalo use df64 (to ~1e12, cap 1.2e14). Gallery: an overview spot for each new formula and "Power 4 · Valley".
  - Checked Power 4 perturbation against exact BigInt at 2.4e6 (37 of 40 random pixels within one iteration; plain doubles only 31 of 40 there: the spot is chaotic dust) and at 1.6e21 (identical counts).
- **Colour fix for flat views:** deep in empty space all counts can lie within 1/256 of an iteration; the histogram mapping stretched the storage steps into hard-edged coloured blocks (seen at Power 4, 1.6e21). The colour stops now span at least `MIN_SPREAD` = 2 iterations (blended, so normal views are unchanged). Such a view now looks like even sky.
- **Save image** replaces Snapshot (button "Save image", key `P`). A dialog with size (Screen, Full HD, QHD, 4K, 8K, Square 4096, Custom up to 16384 px a side / 120 MP), shape (landscape/portrait), smoothing (1–4 × 1–4 samples per pixel), detail (×1/×2/×4 iterations), PNG or JPEG; shows the size and an estimated time; settings are remembered. Renders off-screen in tiles of up to 1024² (`posterTarget`, `posterJob`, `ensureReference`, `posterRows`, `posterColour` in renderer.js; the compute body moved into `_runCompute` so screen and poster share it), in GPU chunks sized like the still-frame budget so the page stays responsive; the screen's colour mapping, palette and stars (scaled to the image) are used, so the image looks like the screen, larger. The image always contains everything visible on screen; a different shape adds more around it. Cancel or Esc stops it; shortcuts are blocked while the dialog is open.
  - Checked: 2160×3840 with 2×2 smoothing at zoom 0.8 in 0.8 s; 1920×1080 at 2.5e13 (perturbation) in 2.2 s and it matches the screen; no tile seams (column/row differences at tile edges the same as elsewhere); Esc during an 8K 4×4 render cancels cleanly (no file, GPU targets freed); size limits disable the button.
- **Auto explore** (button in the panel, key `E`): waits until the view is sharp, looks for ~2.5 s, then flies slowly (0.35 × the Animation slider) to one of the most detailed points near the middle (a random pixel among the top 2 % of escape counts) 8–48× deeper. It backs out when the view is mostly inside the set or flat empty space, and starts over from home near the formula's depth limit or after 60 hops. The Pause bar shows "✦ Exploring"; Space pauses, Esc / drag / wheel stops. Checked: from home to 3.8e8 in 40 s with sensible picks; Space, Esc, drag and E behave.
- Files: `renderer.js`, `app.js`, `formulas.js`, `orbit-worker.js`, `julia.js`, `data.js`, `index.html`, `style.css`, `CLAUDE.md`, `progress.md`. Cache version now 26.
- Not checked: Save image and Auto explore on a phone and in the owner's browser; very large images (8K × 4×4) all the way to the file in other browsers (some limit canvas size); Celtic/Buffalo deep zooms beyond a glance.

### 2026-12-18 – Pause / resume for fly-to
- Owner asked for pause and resume. A small bar at the bottom centre (Pause/Resume + Stop) appears while a fly-to runs; Space pauses/resumes, Esc stops. Pausing freezes the fly-to, eased zoom and click glide; the frame loop then goes idle, so the paused view renders at full resolution and the GPU rests. Dragging, wheel or keyboard zoom cancel the paused flight. Toasts move above the bar while it shows; on phones the bar sits above the Explorer and zoom buttons.
- Checked: bar hidden when idle, shown while flying; Pause freezes the flight and the renderer goes idle; Resume continues; real click on Pause then real Space presses toggle exactly once each (no double toggle from the focused button); Stop ends it and hides the bar; Space with nothing animating does nothing; no console errors.
- Also: slider labels no longer wrap ("Animation ×0.10" took two lines); label column 88 → 104 px.
- Files: `app.js`, `index.html`, `style.css`, `CLAUDE.md`, `progress.md`.

### 2026-12-18 – Animation slider acts on a running fly-to
- Owner: changing the slider during a fly-to didn't change its speed (the duration was fixed when the flight started). Now the flight's clock advances by dt × `ANIM_SPEED` each frame, so the slider takes effect at once; the eased zoom and click-to-centre glide already read it every frame.
- Files: `app.js`, `index.html` (cache version), `CLAUDE.md`, `progress.md`.

### 2026-12-18 – New preset: FurthestWormhole
- Owner's spot added to the built-in gallery (`data.js`, after the Mandelbrot "Wormhole", which it is inside): zoom 1e31 (the maximum), 5,470 iterations, centre kept as 40-digit strings so no precision is lost.
- Files: `data.js`, `index.html` (cache version), `progress.md`.

### 2026-12-18 – Gallery dropdown fix, animation speed slider, name range back
- **Bug: the Gallery dropdown closed right after opening** (owner's browser; could not reproduce in the built-in browser). Likely cause: the panel was re-laid out under the open popup. The stats were rewritten every frame while rendering or moving, and the position box changed height (1–4 lines) with zoom, moving the controls below it. Fixes: stats are written only when their text changes and not at all while a dropdown has focus (`setText`, `updateStats`); the URL hash also waits; the position box has a fixed 3-line height; panel selects blur after a choice (also lets keyboard shortcuts work again at once). Checked: Gallery doesn't move between zoom 1 and 1e28; zero panel changes while a dropdown is focused or idle; dropdown opens and stays open.
- **Animation speed slider** (owner asked, ×0.01–×1, log scale, saved): slows fly-to (duration ÷ speed), eased zoom and click-to-centre glide. Checked: home → Elephant 1.5 s at ×1, 15.4 s at ×0.1.
- **Spot names limited by zoom again** (owner changed their mind), wider than before: 10,000× shallower to 1,000× deeper (was 1,000× / 100×), faded at the ends. Home view now names 4 spots instead of 11.
- Not checked: the dropdown fix in the owner's own browser.
- Files: `app.js`, `controls.js`, `index.html`, `style.css`, `CLAUDE.md`, `progress.md`.

### 2026-12-18 – Space is the default colour mode
- Owner asked: the app now starts in the Space palette (with stars). The select is set from `currentColor` on start, so a browser restoring an old form value can't disagree with what is drawn.
- Files: `app.js`, `index.html` (cache version), `CLAUDE.md`, `progress.md`.

### 2026-12-18 – Spot names at any zoom
- Owner asked: names of spots show whenever the spot is on screen, at any zoom (was: only within 1000× shallower / 100× deeper, faded). Overlap rule unchanged (closest zoom wins, max 12).
- Files: `app.js`, `index.html` (cache version), `CLAUDE.md`, `progress.md`.

### 2026-12-18 – Space colour mode with stars, names of spots on screen
- **Space palette** (owner asked: stars in the empty areas): night-sky colours plus stars drawn in the display shader inside the set and in flat dark regions (low palette position). Stars are pinned to the complex plane in 4 layers of power-of-two cells that fade in/out with zoom, positioned from the BigInt centre so they hold at any depth (checked: 40 px pan at 1e25 → identical pixels shifted 40 px). Static, so no GPU cost while idle; fly-to fps unchanged (58 vs 57).
- **Names of spots on screen** (owner asked): gallery presets and saved spots of the current formula show their name at their exact coordinate when on screen and the zoom is within 1000× shallower / 100× deeper (faded at the ends, overlaps dropped, max 12). Click a name to fly there (also selects it in the gallery; pointer cursor on hover). Switch in the panel or `N`, remembered. A newly saved spot shows its name at once.
- **Axes and zoom: kept as they are** (owner's decision after the discussion; see CLAUDE.md roadmap).
- Checked in the browser: stars in the Space palette at zoom 1, 5e11 and 1e25; names at zoom 1 and 5e11; click on "Elephant" flies there; no console errors.
- Not checked: phone layout of the names, real mouse feel.
- Files: `renderer.js`, `palettes.js`, `app.js`, `controls.js`, `index.html`, `CLAUDE.md`, `progress.md`.

### 2026-12-18 – Julia preview, orbit clean-up, click-to-centre
- **Live Julia preview** (owner asked; was on the Phase 4 list): new `julia.js`. Shows the Julia set of the current formula for c under the mouse, or the screen centre (marked with a crosshair) when no mouse hovers (touch). Switch in the panel or `J`, remembered. Off = no GPU use: the preview's own WebGL2 context is created on enable and released with `WEBGL_lose_context` + canvas removed on disable (checked: context lost, canvas gone). Draws only when c/formula/palette/brightness change. Formulas shared with the main shader through `FSTEP_F32`; palette texels through `paletteTexels` (both moved out of the renderer class/source). Bottom-right box on desktop, small top-left box on phones (hidden while the sheet is open).
- **Orbit (Shift+click):** colour-graded fading line, ring at c, end dot (red when it escapes), shadow for contrast; a chip at the top ("escapes after N steps" / "stays bounded") with Clear; `C` or Esc clear it too.
- **Click to centre:** a click (or tap) glides that point to the centre. Double-click/double-tap centres the first click's point and zooms ×2 around the centre (the second click no longer picks a new point). Drags don't trigger it.
- **Fix:** fling velocity used the time between the first and last drag samples with no floor, so events arriving bunched together (< 1 ms apart) flung thousands of px; floor of 16 ms.
- Axes not changed (owner: discuss later).
- Checked in the browser: preview follows the mouse and the centre; off/on releases and recreates the context; orbit chip text for escaping and bounded orbits, Clear; click centres to within a pixel; drag doesn't centre; double-click = centre + ×2; bunched-event drag sane (580 px instead of 10,941); phone layout; no console errors.
- Not checked: real mouse/touch feel, iOS Safari.
- Files: `julia.js` (new), `app.js`, `renderer.js`, `index.html`, `style.css`, `CLAUDE.md`, `progress.md`.

### 2026-12-18 – Coordinate entry, colours during fly-to, smoother flights
- **Go to coordinates** box in the panel (owner asked): real, imaginary, zoom; accepts "x, y", "(x y)", "x + yi", exponents; any number of digits (BigInt); "Use current" prefills; flies there along the normal path; bad input is outlined red with a toast.
- Coordinates are standard complex numbers (same point as on other sites), but this app draws the imaginary axis pointing down, so views are mirrored top-to-bottom compared with most viewers; zoom is this app's own definition (4 / zoom = width across the screen). Documented in CLAUDE.md. Not changed (would flip every saved spot) – owner to decide.
- **Bug: magenta frames during long fly-tos.** The colour mapping was measured only on still frames, so mid-flight deep counts fell past the old mapping's top. Now also measured on moving frames every ~150 ms with an asynchronous readback (PBO + fence; a synchronous one stalled frames by 100–300 ms).
- **Smoother flights:** work budgets now use the measured average iterations (`estimatedIters`) instead of maxIter (the budget had ballooned at shallow zoom, where pixels escape early, then overshot deep down), and the budget controller raises slowly and cuts in proportion to slow frames. Moving jobs are flagged (`job.moving`) so full-resolution frames rendered during motion aren't treated as still frames. Fly-to home → 1e12 spiral: 57–58 fps, worst frame ~75 ms (was 35–49 fps with 100–300 ms frames).
- **Cache busting:** `?v=N` on all scripts, the stylesheet and the worker (browsers served a stale `renderer.js` during testing).
- Checked in the browser: coordinate parsing (6 formats), flight lands on the 34-digit target, invalid input flagged, mapping tracks counts during the flight, no console errors.
- Files: `app.js`, `renderer.js`, `index.html`, `style.css`, `CLAUDE.md`, `progress.md`.

### 2026-12-18 – Phase 4: colouring, smooth motion, controls for every device, UI
- **Too-bright deep views (owner's screenshot at 4.4e10):** the min..max auto-contrast stretched the frame's narrow count range over the whole palette, so most of the screen landed in light blue/white. Replaced with histogram matching: the frame's counts at 21 quantiles map to the palette positions the classic zoom-1 view has at those quantiles (measured once, `COLOUR_T`). Brightness 0 = exactly the original look; default 0.5 (fine structure stays visible at depth); slider −1..2 in the panel, saved.
- **Fly-to** follows the van Wijk & Nuij optimal zoom-and-pan path (zooms out just enough, then in; no swerving), constant perceived speed, duration from path length (0.7–9 s). The second half is evaluated backwards from the target, so deep targets (1e20+) keep every digit. The gallery now flies from where you are (it used to jump back to the start first). Home button, `r` and links use the same path.
- **Smooth zoom:** wheel, double-click/tap and buttons ease over ~0.3 s (`smoothZoom`); repeated wheel notches add up.
- **Controls:** trackpad two-finger scroll pans, pinch zooms (heuristic detection + "Scroll does" setting); keyboard arrows/A/D pan with glide, `+`/`-` zoom at the centre, `h` panel, `f` full screen; Up/Down no longer zoom (they pan). Touch double-tap zooms ×2. On-screen +/−/home/full-screen buttons.
- **Panel redesign:** one dark-glass style (CSS variables), stats with "copy link", Brightness and Detail (iteration ×0.5–×8) sliders, gallery with "Fly", collapsible controls help per device, fixed the stray credits markup. Phones: panel is a bottom sheet that starts closed, bigger touch targets, zoom buttons hide while the sheet is open.
- **Shareable link:** the URL hash holds formula, zoom, centre (as many digits as needed) and detail; opening the link jumps there, editing it flies there.
- **Smoothness fixes found while testing:** moving frames always use the fast float32 perturbation mode and their resolution comes from a cost budget (pixels × iterations × mode cost) instead of an adapted resolution, which had climbed to full resolution at shallow zoom and then rendered precise deep frames in one go (0.3–0.6 s frames during a fly-to). Deep shaders are compiled ahead of time when idle (`warmUp`) instead of stalling the first deep zoom by ~2 s. Fly-to home → 2.5e13 now runs at ~52 fps, worst frame 59 ms, finishing on schedule.
- Render progress bar at the top for full frames that take > 0.3 s. Hint toast when a deep frame is almost all "inside" (needs more Detail).
- Checked in the browser: no console errors; fly-to path monotonic (distance to target only shrinks, zoom only grows) and ends exactly on the target; wheel eased ×1.24/notch; synthetic trackpad scroll pans by its deltas without zooming; ctrl+wheel zooms; arrows pan, `+` zooms around the centre; double-tap ×2; link to a 1e20 spot loads and flies; phone size (375×812): full-screen fractal, bottom sheet works.
- Not checked: real trackpad on Linux/macOS (detection heuristic), real phone, iOS Safari (no fullscreen API, button hidden on phones), weak GPUs.
- Files: `app.js`, `renderer.js`, `index.html`, `style.css` (rewritten), `controls.js`, `CLAUDE.md`, `progress.md`.

### 2026-12-18 – Phase 2: perturbation deep zoom (to ~1e31)
- Research (sources: mrob.com perturbation pages, fractalshades docs, Ultra Fractal notes, mathr.co.uk deep-zoom articles, WebGL perturbation write-ups, munsocket/deep-mandelbrot): one reference orbit in high precision + per-pixel float deltas, with Zhuoran's rebasing for glitches; `abs()` formulas need "diffabs" and are not covered.
- View centre is now a `BigInt` fixed-point number (320 fractional bits, new `bigfixed.js`); all motion goes through `panBy` / double offsets. Saved spots store the centre as a decimal string with as many digits as the zoom needs.
- New `orbit-worker.js`: computes the reference orbit Z_0, Z_1 … in BigInt (precision = log2(zoom) + 96 bits), output as hi/lo float32 pairs. Uploaded as an RGBA32F texture.
- New shader modes in `renderer.js`: `MODE_PERTURB` (float32 deltas, used while moving) and `MODE_PERTURB_DF` (df64 deltas, scaled by a power of two so tiny deltas don't underflow; used for still frames). Formulas: Mandelbrot, Tricorn, Power 3. Rebasing when |Z+dz| < |dz| or the reference ends. Max zoom 1e31 for these, 1.2e14 (df64) for the others.
- Reference management: reused while it matches the formula and has enough bits and iterations and is near the view; otherwise a new one is requested (new jobs wait for it). If a pixel outlives the reference, the longest-living pixel (found with a GPU max-reduction, exact) becomes the new reference and the frame is redrawn; it stops when a new reference isn't longer (and after 16 tries at most).
- Auto-contrast colouring: the palette spans the min..max escape count of the last full frame (eased over ~180 ms), so deep views with a narrow count range aren't one flat colour.
- Render time stat now measured when the GPU work actually finished (next frame), not when it was submitted.
- Why the precise mode: float32 deltas matched exact BigInt maths on only 50–60% of pixels in chaotic areas at 1e22–1e23 (long-lived pixels drift). With df64 deltas: 100%.
- Checked in the browser against an independent per-pixel BigInt iteration: Mandelbrot c = i at 1e30 100% exact; chaotic Mandelbrot spot at 1e23 100% exact, at 9e29 90% exact / 100% within one iteration; Power 3 at 1e22 100%; Tricorn at 1e15 and 1e19 100%. Zoom 1 looks as before. No console errors.
- Cost: still frames at deep zoom take ~0.7–3 s on this GPU (df64 is ~7× slower than float32 deltas); moving stays responsive with the fast mode.
- Not checked: the gallery fly-to at deep zoom by hand, real mouse/trackpad/phone feel, weak GPUs, very long orbits (> ~50k iterations, texture height).
- Known limits: Burning Ship, Perpendicular, Omlet and Linear stay at df64 (1.2e14). No series approximation / BLA, so very high iteration counts are slow.
- Files: `bigfixed.js`, `orbit-worker.js` (new); `renderer.js`, `app.js`, `index.html`, `style.css`, `CLAUDE.md`, `progress.md`.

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
