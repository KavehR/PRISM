# OPERATION UX SHIELD — Full QA Report

**Date:** 2026-04-14
**Branch:** master
**Tester:** Boss (visual QA) + Snake (test coordination)
**Scope:** Phases 1-7 audit fixes + regression checks, 23 test cases

**Progress:** 23 of 23 test cases complete. **Operation UX Shield QA — COMPLETE.**

**Status:** 22 new remarks logged (R1-R22). No regressions detected in Phase 1-7 fixes beyond the R10/R13 localStorage issue. Ready for remediation planning.

**Remediation — Phase 1 (2026-04-14) — COMPLETE:** 9 remarks resolved — R6, R8, R9, R14, R15, R16, R17, R21, R22. Test suite green (68/69, 1 pre-existing skip).

**Remediation — Phase 2 Bedrock (2026-04-15) — COMPLETE:** 8 remarks resolved — R18 (tessellation ceiling), R1/R2/R3 (loading overlay unification + corner-label z-index), R10/R13/R11 (dock persistence fallback chain + project-file extension), R7 (probe graph threshold clamping). Test suite green (68/69) + 8 new regression tests for dock persistence.

**Remediation — Phase 3a LENS (2026-04-15) — COMPLETE:** R4 resolved — Data Analysis panel now context-aware. Sting Ray-Probe shown only for volumetric 3D textures (Volume + TS Water Column); Marine Heat Waves shown only for TS Water Column; placeholder message for unsupported datasets. DEM probe deferred per Boss. Test suite green (76/76 + 6 new R4 regression tests) + dual-browser verification (Chromium + Firefox) confirmed visibility matrix on Volume/DEM/TS/Tracking/Coastlines.

**Remediation — Phase 3b LENS (2026-04-15) — COMPLETE:** R5 resolved — Volume Threshold Min/Max/to-Material relocated from Visualization Controls to a dedicated Threshold subfolder at the top of the Data Analysis panel. Schema gains a `panel: 'analysis'` routing field; ControlFactory filters routed entries; DataAnalysisPanel hosts a native `ControlFolder` so the same Volume bridge wires through (renderer uniforms update + R7 probe-graph clamp listener still fires). Test suite green (82/82 + 3 new R5 regression specs + Volume controls test updated) + dual-browser verification confirmed Volume → Tracking → Volume round-trip rebuilds cleanly with zero stale registry entries on both Chromium + Firefox.

**Remediation — Phase 4 OBSERVATORY (2026-04-15) — COMPLETE:** R19 resolved + R20 scaffolded. Verified the C2 `webglcontextlost` overlay fires correctly under real GL context loss (`WEBGL_lose_context.loseContext()`) on Chromium and Firefox 148 — overlay shown, `APP.running` paused, restore path resumes the render loop. Documented per-browser real-OOM behavior (Chromium tab crash above the 30M index cap; Firefox silent draw rejection or JS-side `RangeError`). Found and fixed a state-divergence bug: `setSphereTessellation` now uses allocate-then-commit (and an extracted `_allocSphereGeometry` test seam) so a Firefox JS-OOM no longer leaves `_sphereTessellation` out of sync with the actual `sphereGeometry`. Dialog copy updated to reflect both Chromium and Firefox failure modes. R20: opt-in stress harness scaffolded under `tests/stress/` with Spector.js boot + sweep specs, dedicated `playwright.stress.config.mjs`, `npm run test:stress`. Test suite green (89/89 + 4 new R19 regression specs).

---

## Test Results

### TC#1 — L2: Timeline Play Button Color
- **Status:** PASS
- **Notes:** No Timeline visible at load (expected — default dataset is Prof. Spakman volume, which has no timeline). Cyan button confirmed when Timeline shown.
- **Remarks (new issues found):**
  1. **Loading overlay overlap:** "Initializing Please wait while..." and "Loading volume data" messages overlap each other, making both difficult to read.
  2. **Corner labels z-index bleed:** Geographic coordinate labels at top corners appear in front of the loading overlay messages.
  3. **Suggested fix:** Merge all loading messages into a single splash overlay container. Reuse/update the same container for successive progress messages (init, volume load, IHO stages, TS stations). Fix z-index so corner labels stay behind the loading overlay.

### TC#2 — L3: Data Analysis Panel Header Style
- **Status:** PASS
- **Notes:** Flat header matches other panels. No gradient.
- **Remarks (new issues found):**
  1. **Data Analysis should be context-aware per dataset type.** MHW section appears when Prof. Spakman volume is active — irrelevant for seismic tomographic p-wave data. Panel sections should dynamically show/hide based on active dataset: MHW only for TS Water Column, Sting Ray probe for Volume/DEM, future dataset-specific analysis tools as appropriate. This is a feature-level enhancement, not a bug fix.

### TC#3 — L8: Kelvin Zero Display "0K" not "+0K"
- **Status:** PASS (verified by code review — exact 0K hard to hit with probe)
- **Notes:** Boss confirmed minor nature. Code fix verified: `val > 0` (strict) replaces `val >= 0`.
- **Remarks (new issues found):**
  1. **Threshold controls placement:** Threshold Min/Max sliders should be extracted from Visualization Controls and placed in the Data Analysis panel (alongside rendering controls). Boss requests a layout suggestion for what's most natural — to discuss post-QA.
  2. **BUG — Threshold input rejects 0:** Manually typing "0" into Threshold Min or Max input field snaps the value to -400. Arrow keys on focused slider correctly reach 0. Text entry path has a falsy-value bug (likely `if (!value)` or `parseFloat` → 0 treated as falsy).
  3. **Probe should respect threshold range:** Currently the Sting Ray probe samples and displays the full raw volume data regardless of threshold slider state. Values outside the active threshold range (hidden by raymarcher) still appear in the probe graph. Fix: clamp/grey-out probe graph to threshold min/max, so the analysis matches what's visually rendered. Scientifically meaningful — analyze what you see, not what's carved away.

### TC#4 — L6: Keyboard Shortcut Overlay ("?" key)
- **Status:** PASS (overlay appears, content correct)
- **Notes:** Shortcuts listed by category, click-outside dismisses.
- **Remarks (new issues found):**
  1. **"?" blocked by Probe mode:** Shortcut overlay won't appear when Data Analysis probe is activated — probe's keyboard listener likely consumes the keypress first.
  2. **BUG — Escape key doesn't dismiss overlay:** On both Firefox and Chrome (PC), pressing Escape does not close the shortcut overlay. Click-outside works. Missing `keydown` listener for Escape on the overlay.

### TC#5 — L6: About Menu > "Keyboard Shortcuts" Entry
- **Status:** PASS
- **Notes:** Menu entry present, opens same overlay as "?" key. No remarks.

### TC#6 — M10: Dock Layout Persistence (Docked State)
- **Status:** FAIL
- **Notes:** Docked panel layout does NOT survive F5 or Ctrl+R. Tested on both Firefox and Chrome (PC). Panels revert to default positions after reload. localStorage save/restore from M10 fix is non-functional.

### TC#7 — M10: Dock Layout Persistence (Floating/Undocked State)
- **Status:** FAIL
- **Notes:** As expected given TC#6. Floating panel position/size not restored after reload.

### TC#8 — L4: Console Output Quiet (WARN level)
- **Status:** PARTIAL PASS
- **Notes:** DEBUG flood eliminated, but several items still leak through:
  - **Cookie rejection warnings** (multiple) — browser privacy settings rejecting dataset/library cookies. Not our code, but noisy.
  - **`localStorage` DOMException x2** — "The operation is insecure" + "blocked because of custom cookie permission." This is the root cause of TC#6-7 dock persistence failure. Browser blocks `localStorage` entirely.
  - **`[ProjectManager] ProjectManager initialized`** — `console.log` bypassing Logger WARN level. Should use Logger or be removed.
  - **`[ControlSchema Test]` + 6 dataset lines** (prism-app.html:3735) — Debug/test output left in production code. Should be removed or gated behind DEBUG level.
  - **3 WebGL/GPU warnings** — WEBGL_debug_renderer_info deprecated, GPU timer queries not supported, drawArraysInstanced viewport warning. Known/acceptable.

### TC#13 — C3: Gradient Labels Temperature Range
- **Status:** PASS (per-dataset curation)
- **Notes:** Gradient labels now read `valueRange` from dataset metadata dynamically. Prof. Spakman's UU-P07 dataset is **intentionally curated at ±400K** by the researcher's request (outliers retained in binary data, but visualization capped). GEBCO DEM range matches its physical extent — confirmed correct by Boss. The C3 fix achieved its goal: removed the *silent hardcoded fallback* while preserving the *explicit per-dataset override*.

### TC#12 — C2: WebGL Context Stable (Normal Rendering)
- **Status:** PASS (normal operation) / CONTEXT LOSS REPRODUCIBLE (extreme settings)
- **Notes:** Normal rendering is solid — rotate, zoom, stable. No artifacts from context loss handlers.
- **Context loss trigger found:** Spherical projection → Sphere detail/tessellation 7-10 + Data resolution 8-9.
  - Error: `Uncaught out of memory` + `drawElementsInstanced: max indexCount 30,000,000 but 201,277,440 requested`
  - **Firefox:** Rasterization engine destroyed, but coastlines survive (partial loss). Stable up to tessellation ~6.
  - **Chrome:** Full "Aw, Snap!" tab crash at extreme values. Likely stable up to ~8 (GPU-dependent).
- **R19 verification (2026-04-15, Phase 4 OBSERVATORY) — overlay confirmed working under real GL context loss on both browsers:**
  | Browser | Trigger | Outcome |
  | --- | --- | --- |
  | Chromium | `WEBGL_lose_context.loseContext()` | `webglcontextlost` fires → `APP.running = false`, overlay shown with full copy, Logger emits warn line. `restoreContext()` hides overlay, `APP.running = true`, render loop resumes (frame counter advances). |
  | Firefox 148 | `WEBGL_lose_context.loseContext()` | Identical to Chromium — same overlay, same recovery path. |
  | Chromium | Real OOM via tessellation 7 (50M indices) | Renders without context loss event — Chrome's actual cap is higher than the documented 30M. 16.7M triangles drawn. Overlay never fires (correctly — context not lost). |
  | Chromium | Real OOM via tessellation 8 (201M indices) | Tab crashes ("Aw, Snap!") immediately. **Overlay impossible** — page dies before listener can fire. Browser-level OOM behavior, not a fixable PRISM issue. The R18 dialog now warns about this outcome. |
  | Firefox 148 | Real OOM via tessellation 7 (50M indices) | **Silent draw rejection** — Firefox logs `WebGL warning: drawElementsInstanced: Context's max indexCount is 30000000, but 50307072 requested` per frame, returns 0 triangles for the bad draw. Context never lost, page survives, other layers render fine. Overlay correctly does not fire. |
  | Firefox 148 | Real OOM via tessellation 9 (805M indices) | `setSphereTessellation` throws `RangeError: out of memory` on the JS-side index buffer alloc (3.2GB). **Bug found:** state went inconsistent (`_sphereTessellation = 9` but actual geometry stayed at level 7). **Fixed** by allocate-then-commit refactor — see R19 patch notes. |
- **Conclusion:** The C2 overlay is correctly implemented and works under real GL context loss events on both browsers. In practice it triggers only on genuine GPU disconnect (driver crash, GPU reset, hardware switch), not on OOM — Chrome kills the tab before the listener can fire and Firefox silently rejects oversize draws or throws JS exceptions. The R18 tessellation guard is the user-facing safety net for over-budget rendering; the C2 overlay is the safety net for genuine context loss.

### TC#11 — C1: Panel Rapid Open/Close (Listener Leak)
- **Status:** PASS
- **Notes:** Lightspeed cycling between all panels (Outliner, History, Data Analysis). Zero console errors, no listener warnings, no sluggishness. EventBus `_unsubs[]` cleanup working as intended.

### TC#10 — M7: Dataset Switching (No Regressions)
- **Status:** PASS
- **Notes:** All dataset type switching works correctly — Volume, DEM, Tracking, IHO groups. Controls update, rendering switches, no console errors. Removed dead events caused no regressions.
- **Remarks (new issues found):**
  1. **IHO S-100 redundant parent folder:** Since the split into 3 separate groups (S-111, S-102, S-104), there's an extra intermediate folder in the Outliner that parents the period entries but is no longer needed. Hierarchy should be flattened: group → periods directly, no intermediate dataset folder.

### TC#14 — H3: Loading Overlay Appears During Init
- **Status:** PASS
- **Notes:** Spinner + status text visible during init sequence before scene becomes interactive. H3 fix confirmed working — app no longer shows blank/black screen during long auto-load operations.
- **Pre-existing remarks:** R1 (message overlap), R2 (corner label z-index), R3 (consolidate overlay container) remain as polish items from TC#1.

### TC#15 — H4: Import Error Dialog on Bad File
- **Status:** PASS
- **Notes:** PrismDialog appeared with readable error: *"Failed to load file: Unsupported JSON format"*. User-facing error surface working as designed — no more silent console-only failures.

### TC#16 — H7: Clipping Folder Hidden (Coastline Dataset)
- **Status:** PASS
- **Notes:** Switching active dataset to Coastlines hides the Geographic Clipping folder. `syncGlobalControls()` correctly routes on `aptitudes.supportsClipping`.

### TC#17 — H7: Clipping Folder Visible (Volume Dataset)
- **Status:** PASS
- **Notes:** Switching back to Prof. Spakman Volume (and/or DEM) restores the Geographic Clipping folder with W/E/S/N/Top/Bottom sliders. H7 fix is bidirectional — correctly routes on aptitudes without breaking the feature for supporting datasets.

### TC#18 — H8/H9: S-111 Arrows + TS Water Column Render
- **Status:** PASS
- **Notes:** Both monolith extractions verified visually. S-111 arrows render, animate, and tooltip correctly from `S111Renderer.js`. TS water columns render, animate across periods, and station switching (e.g., La Spezia → Malta/Qawra) repositions the mesh correctly from `TSRenderer.js`. Architecture refactor confirmed zero behavior regression — prism-app.html monolith reduction of -1,122 lines is clean.

### TC#19 — L1: Data Analysis TS surfaceDepth/bottomDepth Labels
- **Status:** PASS
- **Notes:** With a TS station active, Data Analysis panel's Marine Heat Waves depth selector shows natural labels (All / −5m / −10m / −15m / −20m). No min/max convention violation remaining. Graph re-renders correctly across all depth selections. Rename from `depthRange.min/max` → `surfaceDepth/bottomDepth` is clean end-to-end.

### TC#20 — Firefox: App Loads Without Errors
- **Status:** PASS
- **Notes:** Firefox loads cleanly. Console shows only an acceptable cookie rejection (`icons.gif`) — no red errors, no fatal warnings, no missing renderers. Scene renders correctly post-hard-reload.
- **Remark (new issue found — cross-cutting, both browsers):**
  - **R21 — "Go to layer" doesn't open Outliner eye icon:** When a dataset is hidden (eye closed) and the user clicks "Go to layer", the viewport correctly navigates to reveal the dataset (confirmed with La Spezia) — but the Outliner eye icon stays closed. User has to click the dataset again in Outliner to refresh the eye to open. `goToLayer` auto-unhides the underlying visibility (recent commit ad019f7a2 confirms this), but the Outliner UI state isn't re-synced. Fix likely: emit a visibility-changed event after unhiding, OR have OutlinerPanel re-read visibility state on `ACTIVE_DATASET_CHANGED` / after `goToLayer` completes.

### TC#21 — Firefox: Timeline Play Button Is Cyan
- **Status:** PASS
- **Notes:** Play button renders cyan (#4fc3f7) in Firefox. L2 fix confirmed on both browsers.
- **Remark (minor cosmetic):**
  - **R22 — "Arrows & Trails" checkbox too close to Timeline header:** The tracking-mode "Arrows & Trails" checkbox is aligned too close to the top edge of the Timeline panel header, making the layout feel cramped. Add vertical padding/margin between the header bar and the first control row for breathing room. Cosmetic-only, no functional impact.

### TC#22 — Firefox: "?" Shortcut Overlay Works
- **Status:** PASS
- **Notes:** Overlay appears on "?" keypress in Firefox. Content renders correctly. Toggle behavior confirmed — pressing "?" again dismisses the overlay (nice cross-browser bonus beyond click-outside). L6 fix confirmed on both browsers.

### TC#23 — Firefox: Dock Persistence (Known FAIL from TC#6-7)
- **Status:** FAIL (expected — confirms cross-browser consistency)
- **Notes:** Dock layout does not persist on Firefox reload. Identical failure mode to TC#6-7 on Chromium. Confirms R10/R13 is universal: M10's localStorage-based persistence is blocked by both browsers' privacy defaults. Need a fallback persistence strategy (cookies → sessionStorage → in-memory → project file).

---

## Final QA Summary — Operation UX Shield

**Test coverage:** 23/23 (19 PASS, 1 PARTIAL PASS, 3 FAIL)
**Failures:** TC#6, TC#7, TC#23 — all trace to the same root cause (R10/R13 localStorage blocking)
**Partial:** TC#8 (console noise remnants — R14/R15)
**New remarks logged:** 22 (R1-R22)

**Remarks by priority:**
- 🔴 **HIGH (6):** R4, R6, R7, R10, R13, R18
- 🟡 **MEDIUM (10):** R1, R2, R3, R5, R9, R11, R15, R17, R19, R21
- 🟢 **LOW (6):** R8, R12, R14, R16, R20, R22

**Closure status (post-Phase 4):** 21 of 22 closed. Only R12 remains open (LOW — server-side per-IP layout persistence, deferred per Boss decision since the local PrismStorage cascade is sufficient).

*End of transmission. Snake out.*

### TC#9 — M8: Control Sliders Show Formatted Values
- **Status:** PASS
- **Notes:** Formatter extraction (M8) caused no regressions. Verified:
  - Volume: Threshold Min/Max show "K" — correct
  - Geographic clipping: "°" and "km" — correct
  - DEM: Exaggeration shows "x" — correct
  - Opacity (all types): raw 0.0-1.0 without "%" — pre-existing, not a regression (no formatter was ever assigned). Logged as R16 for future polish.

---

## Remarks Summary (to address post-QA)

| # | Source | Issue | Priority |
|---|--------|-------|----------|
| ~~R1~~ | TC#1 | ~~Loading overlay messages overlap each other~~ — FIXED (2026-04-15, Phase 2): legacy `.no-data-message` element removed; `APP.loading` delegates to splash while visible (single container) | Medium |
| ~~R2~~ | TC#1 | ~~Corner labels z-index bleeds through loading overlay~~ — FIXED (2026-04-15, Phase 2): `#canvas-container` got `isolation: isolate`, labels now stay inside container stacking context | Medium |
| ~~R3~~ | TC#1 | ~~Consolidate loading into single reusable splash container~~ — FIXED (2026-04-15, Phase 2): splash stays up through auto-loads, `APP.loading.show/update` forwards to `splash.setStatus` | Medium |
| ~~R4~~ | TC#2 | ~~Data Analysis panel should show context-aware sections per dataset type~~ — FIXED (2026-04-15, Phase 3a LENS): probe folder shown for Volume + TS Water Column only; MHW folder shown for TS only; group capabilities are union of children; placeholder message for unsupported datasets; probe auto-deactivates if hidden while running. DEM probe deferred per Boss decision. | High |
| ~~R5~~ | TC#3 | ~~Threshold controls should move to Data Analysis panel (layout TBD)~~ — FIXED (2026-04-15, Phase 3b LENS): three threshold widgets (Min, Max, to-Material) now live in a dedicated Threshold subfolder at the top of the Data Analysis panel (layout option B). Schema-level `panel: 'analysis'` routing keeps ControlPanel + Data Analysis decoupled while the Volume bridge stays unchanged. | Medium |
| ~~R6~~ | TC#3 | ~~BUG: Typing "0" in threshold input snaps to -400 (falsy-value bug)~~ — FIXED (2026-04-14): unit-aware edit input, displays Kelvin/percent; typing "0" stays at 0K | High |
| ~~R7~~ | TC#3 | ~~Probe graph should clamp to active threshold range, not full volume (both ISO and MIP modes)~~ — FIXED (2026-04-15, Phase 2): segments outside `[rangeMin, rangeMax]` dim to 25% alpha + dashed; horizontal threshold reference lines added; listens to ControlPanel VALUE_CHANGE for live redraw | High |
| ~~R8~~ | TC#4 | ~~"?" shortcut blocked when Data Analysis probe is active~~ — FIXED (2026-04-14): "?" listener registered in capture phase, cannot be swallowed by bubble-phase listeners | Low |
| ~~R9~~ | TC#4 | ~~BUG: Escape key doesn't dismiss shortcut overlay (Firefox + Chrome)~~ — FIXED (2026-04-14): Escape listener wired to overlay lifecycle | Medium |
| ~~R10~~ | TC#6-7 | ~~**FAIL:** Dock layout persistence not working — panels reset on reload (both browsers)~~ — FIXED (2026-04-15, Phase 2): root cause was init dockPanel() overwriting persistence before restoreLayout; suspendSaving/resumeSaving during init + PrismStorage cascade + floating-rect capture | High |
| ~~R11~~ | TC#7 | ~~Dock state should be saved in project files (.prism) and spin-off configs~~ — FIXED (2026-04-15, Phase 2): ProjectManager.registerExtension hook; DockManager registered as 'dockLayout' extension, round-trips through serialize/deserialize | Medium |
| R12 | TC#7 | Consider server-side per-IP layout persistence as future strategy | Low |
| ~~R13~~ | TC#8 | ~~Root cause TC#6-7: localStorage blocked by browser privacy settings — need fallback~~ — FIXED (2026-04-15, Phase 2): `src/utils/PrismStorage.js` cascade (localStorage → sessionStorage → in-memory); DockManager uses it, saves never throw | High |
| ~~R14~~ | TC#8 | ~~`[ProjectManager] initialized` log bypasses Logger WARN level~~ — FIXED (2026-04-14): noise line removed; constructor no longer emits at module-import time | Low |
| ~~R15~~ | TC#8 | ~~`[ControlSchema Test]` debug output left in production (prism-app.html:3735)~~ — FIXED (2026-04-14): testControlSchema() function and its call-site removed | Medium |
| ~~R16~~ | TC#9 | ~~Opacity sliders show raw 0.0-1.0 without "%" — missing formatter (all dataset types)~~ — FIXED (2026-04-14): all 6 opacity schema entries now use `unit: '%'` | Low |
| ~~R17~~ | TC#10 | ~~IHO S-100 groups have redundant intermediate folder — flatten to group → periods directly~~ — FIXED (2026-04-14): IHO S-111/S-102/S-104 anchor groups now flatten when they hold a single dataset | Medium |
| ~~R18~~ | TC#12 | ~~Tessellation 7+ in spherical blows 30M vertex budget (201M requested) — add upper-bound guard~~ — FIXED (2026-04-15, Phase 2): DEMTileRenderer exposes MAX_SAFE_INDEX_COUNT + index-count math; dropdown marks over-budget levels with ⚠ and opens a PrismDialog offering "Use Level 6 (safe)" vs "Apply anyway" | High |
| ~~R19~~ | TC#12 | ~~Verify `webglcontextlost` overlay appears on GPU OOM (not just silent black)~~ — VERIFIED + FIXED (2026-04-15, Phase 4 OBSERVATORY): overlay confirmed on Chromium + Firefox via `WEBGL_lose_context`. Real-OOM matrix documented in TC#12 (Chrome tab crash above ~30M indices, Firefox silent draw rejection or JS RangeError). State-divergence bug discovered + fixed: `DEMTileRenderer.setSphereTessellation` now uses allocate-then-commit via extracted `_allocSphereGeometry` seam; dialog copy updated to mention both failure modes; 4 new regression specs in `tests/controls/tessellation-guard.spec.mjs`. | Medium |
| ~~R20~~ | TC#12 | ~~Future: Playwright + Spector.js stress test suite for extreme rendering settings~~ — SCAFFOLDED (2026-04-15, Phase 4 OBSERVATORY): `tests/stress/` directory + opt-in `npm run test:stress` script + `playwright.stress.config.mjs`. Spector boot smoke test + extreme-rendering sweep (baseline planar, spherical at safe-max tess 6, projection ping-pong, Spector capture round-trip). Per-scenario JSON dumps written to `test-results/stress/`. Excluded from default `npm test` via `testIgnore: ['**/stress/**']`. Future: extend with additional scenarios (multi-dataset stacking, motion-trail max, gradient editor stress). | Low |
| ~~R21~~ | TC#20 | ~~BUG: "Go to layer" unhides dataset + navigates viewport, but Outliner eye icon stays closed (both browsers) — needs UI state re-sync~~ — FIXED (2026-04-14): OutlinerPanel listens for `dataset:visibility:changed` and re-renders eye icon + ancestor tri-state | Medium |
| ~~R22~~ | TC#21 | ~~Cosmetic: "Arrows & Trails" checkbox too close to Timeline header — add vertical padding/margin for breathing room~~ — FIXED (2026-04-14): 8px top / 4px bottom padding added to tracking-arrow-toggle container | Low |

---

*Report updated live during QA session.*
