# OPERATION DEEP AUDIT — PRISM Quality Report

**Date:** 2026-04-13
**Branch:** master
**Auditor:** Snake (5 parallel recon teams)
**Scope:** ~40K LOC across 66 JS modules + 5664-line prism-app.html
**Mode:** Investigation only — no code modified

---

## Executive Summary

PRISM's scientific core is **geometrically sound** — coordinate transforms are consistent across all 8+ renderers, depth/elevation axes are uniform, and the MHW algorithm is correctly implemented. However, the rapid feature growth has left **significant structural debt**, **inconsistent feature coverage** across dataset types, and a **spin-off pipeline that only covers 4 of 9 dataset types**. Three findings risk producing incorrect scientific output.

**By severity:** 7 Critical, 9 High, 15 Medium, 8 Low

---

## 🔴 CRITICAL — Scientifically Wrong Results, Data Corruption, Crashes

### C1. EventBus Listener Memory Leak — Panels Never Clean Up — ✅ FIXED (2026-04-13)
- **Files:** `src/ui/panels/OutlinerPanel.js`, `src/ui/panels/HistoryPanel.js`
- **Issue:** OutlinerPanel registers 6 EventBus listeners in constructor; `dispose()` never calls `off()`. HistoryPanel has NO `dispose()` method at all.
- **Impact:** Each project lifecycle accumulates orphaned listeners, causing cascading errors and memory bloat.
- **Resolution:** Both panels now store unsubscribe handles from `eventBus.on()` in `this._unsubs[]` and call them in `dispose()`. HistoryPanel gained a new `dispose()` method. ERDDAPConnectorPanel confirmed clean — no EventBus listeners.

### C2. WebGL Context Loss — Unhandled, Silent Failure — ✅ FIXED (2026-04-13)
- **Files:** `src/app/SceneFactory.js`, `prism-app.html`
- **Issue:** `WebGLRenderer` created without `webglcontextlost` / `webglcontextrestored` event listeners. No recovery path.
- **Impact:** GPU driver crash or resource pressure silently kills rendering with no user feedback.
- **Resolution:** Added `webglcontextlost` listener that calls `e.preventDefault()`, sets `APP.running = false` (pauses render loop), and shows a full-screen overlay informing the user. Added `webglcontextrestored` listener that hides overlay and calls `APP.startRenderLoop()` to resume. `startRenderLoop` exposed on APP object.

### C3. Hardcoded Temperature Range Fallback [-400, +400]K — ✅ FIXED (2026-04-13)
- **Files:** `src/ui/panels/DataAnalysisPanel.js:52-63`, `src/app/GradientManager.js:215-226`
- **Issue:** `getVolumeUnitInfo()` silently falls back to `{min: -400, max: 400, unit: 'K'}` if ProjectManager, dataset, or metadata is unavailable. GradientManager uses hardcoded `FULL_MIN_K = -400`, `FULL_MAX_K = 400`.
- **Impact:** If a volume dataset has a different value range (e.g., SAVANI model at ±300K), all displayed Kelvin values, gradient labels, and depth profile readings will be **wrong by up to 33%**. This is a silent scientific error — no warning shown.
- **Resolution:** GradientManager now reads `valueRange` and `unit` dynamically from active volume dataset via ProjectManager. Both GradientManager and DataAnalysisPanel log `console.warn` on fallback instead of failing silently. `MIN_DURATION` constant extracted in MHW detection.

### C4. MHW Epoch Unit Mismatch — ✅ VERIFIED CORRECT / DOCUMENTED (2026-04-13)
- **Files:** `src/ui/panels/DataAnalysisPanel.js:1896` vs `src/ui/components/ControlFactory.js` (86400000)
- **Issue (audit):** MHW gap tolerance uses `2 * 86400` (seconds), but ControlFactory timeline step uses `86400000` (milliseconds).
- **Investigation result:** FALSE POSITIVE on logic. TS JSON metadata stores epochs in **seconds**. `_extractTimeSeries()` passes them unchanged. MHW detection correctly uses seconds throughout. ControlFactory uses milliseconds for the UI date slider, which is a separate code path — prism-app.html:2805 converts seconds→ms via `×1000` for that path.
- **Resolution:** Added explicit `@unit` documentation to `_detectMHW()`, `_extractTimeSeries()`, and `GAP_TOLERANCE`/`MIN_DURATION` constants. No logic change needed — detection was already correct.

### C5. S-111 Control Schema Completely Missing — ✅ FIXED (2026-04-13)
- **Files:** `src/project/Dataset.js`
- **Issue:** `getControlSchema()` had no `S111_CURRENT` case — returned empty `[]`.
- **Impact:** Users had zero native control UI for S-111 surface current datasets.
- **Resolution:** Added `case DataSpec.S111_CURRENT` with opacity slider control (0-1, step 0.01). S-111 arrows are rendered as LineSegments with ShaderMaterial — opacity is the primary user-controllable property.

### C6. Group Visibility Toggle Calls Undefined Method — ✅ FALSE POSITIVE (2026-04-13)
- **Files:** `src/ui/panels/OutlinerPanel.js:1126-1160`
- **Issue (audit):** Claimed `_toggleGroupVisibility()` and `_getGroupVisibility()` were undefined.
- **Investigation result:** Both methods exist and are fully implemented. `_getGroupVisibility()` at line 1126 checks all child datasets via `_resolveChildDatasetIds()`. `_toggleGroupVisibility()` at line 1141 implements tri-state cascade (mixed/off → all ON, all ON → all OFF). The audit searched the wrong line range or missed the methods further in the file.

### C7. Orphaned Event Listeners — Dead Code That Looks Alive — ✅ FALSE POSITIVE (2026-04-13)
- **Files:** `prism-app.html:5064-5085`, `prism-app.html:5088-5129`, `src/ui/panels/OutlinerPanel.js:1386,1422,1468,1743`
- **Issue (audit):** Claimed `s111:visibility:changed` and `dataset:render-order` had no emitters.
- **Investigation result:** Both events have emitters in OutlinerPanel.js. `s111:visibility:changed` is emitted at 3 locations (tier toggle line 1386, period toggle line 1422, layer toggle line 1468). `dataset:render-order` is emitted at line 1743 (drag-and-drop reorder). The audit grep likely failed due to searching only prism-app.html, not OutlinerPanel.js where the emitters live.

---

## 🟠 HIGH — Incorrect Behavior Users Would Notice

### H1. S-102 & S-104 — No Spherical Projection Support — ✅ FIXED (2026-04-14)
- **Files:** `src/project/Dataset.js:271-295`
- **Issue:** Both create only planar geometry. `getVisualizationAptitudes()` declared spherical support, but no spherical mesh exists.
- **Impact:** Visual corruption — flat planar surface rendered alongside spherical volume/coastlines.
- **Resolution:** Removed spherical from projections in aptitudes for both S102_BATHYMETRY and S104_WATER_LEVEL (planar-only). Projection switch handler already hid meshes on spherical; visibility handler already gated on projection. Projection dropdown no longer shows "Spherical" for these datasets.

### H2. TS Water Column Claims Spherical But Has No Renderer — ✅ FIXED (2026-04-14)
- **Files:** `src/project/Dataset.js:312-325`, `prism-app.html`
- **Issue:** TS aptitudes already correctly listed planar-only, but projection switch handler didn't hide TS meshes and visibility handler didn't gate on projection.
- **Impact:** TS meshes remained visible when another dataset triggered spherical switch.
- **Resolution:** Added TS mesh hiding in projection switch handler (iterates `_tsStations`, hides all meshes on spherical). Added `APP.currentProjection !== 'spherical'` gate in TS visibility handler. Same pattern as S-102/S-104.

### H3. No Global Loading Indicator — ✅ FIXED (2026-04-14)
- **Files:** `prism-app.html`, `src/ui/styles/main.css`
- **Issue:** Volume texture creation (512^3), large .bin file fetches, tile loading — all happen with zero user feedback. Only ERDDAPConnectorPanel shows "Connecting..." text.
- **Impact:** Users assume the app has crashed during long operations. No way to distinguish "loading" from "frozen".
- **Resolution:** Added global loading overlay (`APP.loading.show/update/hide`) with CSS spinner and message text. Counter-based stacking for nested operations. Wired into `autoLoadTestData()`, `autoLoadIHO()` (with per-stage updates: S-111, S-102, S-104), `autoLoadTS()` (with per-station progress), and `DataImportPanel._importSelected()`. CSS in main.css, z-index 4000 (below dialog at 5000).

### H4. Silent Import Failures — No User-Facing Error Dialog — ✅ FIXED (2026-04-14)
- **Files:** `src/ui/panels/DataImportPanel.js`
- **Issue:** Import errors are logged to console but no user-facing dialog appears. `DataLoader.emitError()` emits an event that nothing listens to.
- **Impact:** Users click Import, nothing happens, no explanation. Must open DevTools to diagnose.
- **Resolution:** Added PrismDialog error display in `_importSelected()`. Errors are collected per-candidate and shown in a dialog after import completes (single error: inline message; multiple: bulleted list). Button text shows "Import failed" when all candidates fail. Partial success still calls `onImport` for successful results.

### H5. Focus Guard Missing from HistoryPanel Delete Key — ✅ FIXED (2026-04-14)
- **Files:** `src/ui/panels/HistoryPanel.js:219`
- **Issue:** Delete key handler had no `INPUT/TEXTAREA/SELECT` focus guard.
- **Impact:** User typing in a text field and pressing Delete could inadvertently remove a history entry.
- **Resolution:** Added standard focus guard (`document.activeElement?.tagName` check for INPUT/TEXTAREA/SELECT) before `e.preventDefault()`. Same pattern as ViewportManager and prism-app.html keyboard handlers.

### H6. Mac Keyboard Shortcuts Incomplete — ✅ FIXED (2026-04-14)
- **Files:** `prism-app.html:4048-4070`
- **Issue:** Panel shortcuts use `ctrlOrCmd` (Mac-aware), but project shortcuts (Ctrl+N, Ctrl+O, Ctrl+S) hardcode `e.ctrlKey`. Mac users must use Ctrl+S instead of Cmd+S.
- **Impact:** Non-standard keyboard behavior on macOS.
- **Resolution:** Added `navigator.platform` Mac detection and `metaKey`/`ctrlKey` branching to project shortcut handler (Ctrl/Cmd+N, O, S, Shift+S). Same pattern as panel shortcuts at line 3188.

### H7. Clipping UI Shown for Non-Clippable Dataset Types — ✅ FIXED (2026-04-14)
- **Files:** `src/ui/bridges/ControlBridges.js:308`
- **Issue:** Clipping folder always visible, even for datasets with `supportsClipping: false`.
- **Impact:** Users adjusted clipping sliders expecting effect — nothing happened.
- **Resolution:** Added `clipFolder.element.style.display = aptitudes.supportsClipping ? '' : 'none'` in `syncGlobalControls()`, matching the existing lasso folder visibility pattern. Clipping folder now only shows for Volume and DEM datasets. Updated test to verify correct behavior.

### H8. prism-app.html Monolith — S-111 Block (849 LOC) — ✅ FIXED (2026-04-14)
- **Files:** `prism-app.html:1454-2303` → `src/rendering/renderers/S111Renderer.js`
- **Issue:** Coordinate transforms, filename parsing, timeline adapters, animated arrows, trail visualization, layer management — all in one inline block.
- **Impact:** Cannot be tested in isolation. Cannot be reused. Hard to maintain. Largest single logical block in the file.
- **Resolution:** Extracted to `S111Renderer.js` (829 LOC). Class takes APP as constructor dependency. Public coordinate helpers (`lonToSceneX`, `latToSceneZ`, `refreshScale`) shared with S-102/S-104 positioning. Tooltip, timeline adapter, and trail slider all encapsulated. prism-app.html delegates via `s111Renderer.*`. Zero behavior changes — 68/69 tests pass (1 pre-existing skip).

### H9. prism-app.html Monolith — TS Water Column Block (569 LOC) — ✅ FIXED (2026-04-14)
- **Files:** `prism-app.html:2304-2873` → `src/rendering/renderers/TSRenderer.js`
- **Issue:** Station mesh management, period/frame animation, timeline adapter creation, composite group animation — all inline.
- **Impact:** Same maintainability concern as H8. Tight coupling to APP global.
- **Resolution:** Extracted to `TSRenderer.js` (524 LOC). Multi-station registry, DVR shader, composite timeline (Operation Cascade Phase 3), all encapsulated. APP backward-compat delegates for ControlBridges and DataAnalysisPanel. prism-app.html reduced from 5664 to 4542 lines (-1,122). Zero behavior changes — 68/69 tests pass.

---

## 🟡 MEDIUM — Inconsistencies, Code Smell, Maintainability Risks

### M1. Spin-off Pipeline — 5 of 9 Dataset Types Unsupported — FIXED (4 of 5) (2026-04-14)
- **Files:** `src/ui/generators/SpinoffGenerator.js`, `src/app/AppInitializer.js`, `src/rendering/renderers/S111Renderer.js`, `src/rendering/renderers/TSRenderer.js`, `prism-app.html`
- **Issue:** SpinoffGenerator can export Volume, DEM, Tracking, basic Coastlines. Cannot export: S-102, S-104, S-111, TS Water Column, Coastlines HD.
- **Impact:** Users cannot create standalone spin-offs for any IHO or Tropical Signals data.
- **Resolution:** Added full spin-off support for S-111, S-102, S-104, and TS Water Column. SpinoffGenerator importmap now includes S111Renderer, S102Loader, S104Loader, TSRenderer. AppInitializer gained init methods for each type: S-111 (load/visualize/finalize/tooltip), S-102 (ShaderMaterial displacement surface), S-104 (animated frames + timeline adapter), TS (multi-station registry). Dataset creation now stores file paths in `dataSource` for spin-off config. Visibility handlers and per-frame render loop calls added. Coastlines HD deferred (tile system requires CoastlineTileRenderer integration).

### M2. Spin-off Missing Panels — Data Analysis, History, ERDDAP, PerfMon
- **Files:** `src/ui/generators/SpinoffGenerator.js` — no imports for these panels
- **Issue:** Four major panels completely absent from spin-off pipeline. No opt-in config exists.
- **Impact:** Spin-off users lose depth profiling, undo/redo, live data import, and performance metrics.

### M3. Data Analysis Panel Only Supports Volume & DEM
- **Files:** `src/ui/panels/DataAnalysisPanel.js:496-590`
- **Issue:** `_sampleVolumeAtMouse()` and `_sampleDEMAtMouse()` are the only sampling methods. No S-111, S-102, S-104, TS, Tracking, or Coastline sampling.
- **Impact:** Hover probe and sting ray profiler silently do nothing over non-Volume/DEM data.

### M4. S-102 & S-104 Bounds Not Exposed to "Go to Layer" — ✅ VERIFIED CORRECT (2026-04-14)
- **Files:** `prism-app.html:725-743`
- **Issue (audit):** `_updateGoToBar()` has no handler for S-102 or S-104.
- **Investigation result:** FALSE POSITIVE. `_getDatasetGeoBounds()` already has cases for both S-102 (line 734, uses `_s102Meta.bounds`) and S-104 (lines 737-743, aggregates `_s104Layers[].geoBounds`). `_updateGoToBar()` delegates to this function. Go-to-layer works correctly for these datasets.

### M5. S-102 & S-104 Never Update Projection Cache — ✅ VERIFIED CORRECT (2026-04-14)
- **Files:** `prism-app.html:1189-1382`, `src/app/ClippingManager.js:488`
- **Issue (audit):** Position update functions never call `saveToCache()`.
- **Investigation result:** FALSE POSITIVE. `saveToCache()` saves *clipping slider values* (west/east/south/north/top/bottom) for the volume renderer, not mesh positions. S-102/S-104 are planar-only overlay surfaces that don't participate in the clipping system. Their positions are computed from viewport state via `s111Renderer.lonToSceneX/latToSceneZ` and automatically update via `viewportManager.onViewportChanged` callback.

### M6. APP Object — Namespace vs State Container Confusion
- **Files:** `prism-app.html:345-455` (APP definition), 702+ mutations throughout
- **Issue:** APP serves as both a namespace for references (`APP.scene`, `APP.renderer`) and a mutable state container (`APP.currentView`, `APP.volumeTexture`). State mutations bypass ProjectManager with no change notifications.
- **Impact:** Hard to track what triggers re-renders; impossible to serialize state; new features must manually wire APP mutations.

### M7. Four ProjectManager Events Emitted But Never Listened To — ✅ FIXED (2026-04-14)
- **Files:** `src/project/ProjectManager.js`
- **Issue:** `DATASET_SELECTED`, `PROJECT_SAVED`, `PROJECT_LOADING`, `PROJECT_MODIFIED` — emitted but zero listeners in the codebase.
- **Impact:** Wasted CPU emitting events nobody handles.
- **Resolution:** Removed all 4 emit calls and their corresponding `ProjectEvents` constant entries. Remaining events (`NEW_PROJECT`, `PROJECT_LOADED`, `DATASET_ADDED`, `DATASET_REMOVED`, `ACTIVE_DATASET_CHANGED`, `ACTIVE_GROUP_CHANGED`) all have active listeners.

### M8. FORMATTERS Object Duplicated — ✅ FIXED (2026-04-14)
- **Files:** `src/ui/Formatters.js` (new), `src/ui/components/ControlFactory.js`, `src/ui/panels/SpinoffPanel.js`
- **Issue:** Identical `FORMATTERS` object defined in two places.
- **Impact:** Spin-off controls could diverge from main app formatters.
- **Resolution:** Extracted `FORMATTERS` and `resolveFormatter()` to shared `src/ui/Formatters.js`. Both ControlFactory and SpinoffPanel now import from the single source. Cache buster added to importmap.

### M9. Tooltip Implementations Fragmented (3 Different Systems)
- **Files:** `prism-app.html:4336-4380` (Tracking), `prism-app.html:4489-4540` (S-111), `src/ui/panels/DataAnalysisPanel.js:500+` (Volume)
- **Issue:** Three separate tooltip systems with different raycasters, timing logic, DOM elements, and positioning. No shared tooltip component.
- **Impact:** Inconsistent hover behavior across dataset types. DEM, S-102, S-104, TS have no tooltip at all.

### M10. Dock Layout & Panel State Not Persisted — ✅ FIXED (2026-04-14)
- **Files:** `src/ui/DockManager.js`, `prism-app.html`
- **Issue:** No localStorage save/restore for dock layout. Every session starts from defaults.
- **Impact:** Users must re-arrange panels every session.
- **Resolution:** Added `_saveLayout()` (auto-called on dock/undock) and `restoreLayout()` to DockManager. Layout saved as JSON to `localStorage` key `'prism-dock-layout'`. `restoreLayout()` called after all panels registered in init sequence, overriding defaults with user's last arrangement. Silently skips on quota errors.

### M11. Hardcoded Auto-Load File Paths
- **Files:** `prism-app.html:2309-2440`
- **Issue:** `_IHO_S111_FILES` (12 paths), `_IHO_S104_FILES` (5 paths) hardcoded. Auto-load runs unconditionally.
- **Impact:** Cannot disable auto-load; data paths tied to app code; switching servers requires code change.

### M12. Inline S-102 Shaders (51 LOC GLSL in JS)
- **Files:** `prism-app.html:1030-1081`
- **Issue:** Vertex and fragment shaders embedded as JavaScript template strings. No syntax highlighting, hard to debug.
- **Impact:** Shader development workflow is degraded compared to externalized `.glsl` files used by Volume renderer.

### M13. Spin-off Missing Curtain Clipping Mode — FIXED (2026-04-14)
- **Files:** `src/app/AppInitializer.js`
- **Issue:** Curtain mode exists in main app but `APP.clippingManager` was never set in AppInitializer, making `syncGlobalControls()` unable to sync curtain toggle/slider state.
- **Impact:** Spin-off users cannot do side-by-side dataset comparison.
- **Resolution:** Set `APP.clippingManager = this.cm` in AppInitializer's `initialize()`. ClippingManager's `createFolder()` already creates the curtain toggle + slider callbacks. `syncGlobalControls()` now finds the clipping manager and syncs curtain state correctly.

### M14. Spin-off Missing Smooth Camera Animations — FIXED (2026-04-14)
- **Files:** `src/app/AppInitializer.js`
- **Issue:** Camera transitions are instant in spin-offs. No tweening/lerp.
- **Impact:** Camera preset changes are jarring in spin-offs vs smooth in main app.
- **Resolution:** Added `animateCameraTo()`, `_tickCameraAnimation()`, and `switchCameraView()` methods to AppInitializer — same ease-in-out quadratic lerp as prism-app.html. Camera dropdown updated to use `switchCameraView()` with view names matching main app (persp, top, bottom, front, rear, left, right). Render loop calls `_tickCameraAnimation()` each frame and guards `controls.update()` during animation. Functions exposed on APP object.

### M15. Multi-Child Group Controls Use Only First Child's Schema
- **Files:** `src/ui/bridges/ControlBridges.js:211-270`, `prism-app.html:4906-4908`
- **Issue:** When a group has N children, controls are built from `firstChild.getControlSchema()`. If children have different schemas (e.g., different slider ranges), only first child's values apply.
- **Impact:** Heterogeneous groups cannot have per-child control ranges. All children forced to first child's schema.

---

## 🟢 LOW — Polish, Minor UX Friction, Nice-to-Haves

### L1. TS Depth Range Variable Naming Confusing — ✅ FIXED (2026-04-14)
- **Files:** `src/ui/panels/DataAnalysisPanel.js:647`
- **Issue:** `depthRange.min = -5m`, `depthRange.max = -20m` — violates min < max convention.
- **Resolution:** Renamed to `surfaceDepth` / `bottomDepth`. All references updated (creation, axis labels, destructuring).

### L2. Button Color Inconsistency — ✅ FIXED (2026-04-14)
- **Files:** `src/ui/panels/TimelinePanel.js:149`
- **Issue:** Play button `#4CAF50` (green) vs PRISM cyan `#4fc3f7` everywhere else.
- **Resolution:** Changed to `#4fc3f7`. Visual identity now consistent.

### L3. Panel Header Styling Variations — ✅ FIXED (2026-04-14)
- **Files:** `src/ui/panels/DataAnalysisPanel.js:170`
- **Issue:** DataAnalysisPanel uses gradient header; all others use flat.
- **Resolution:** Changed to `rgba(30,30,50,0.8)` matching other panels.

### L4. Debug Log Level Hardcoded — ✅ FIXED (2026-04-14)
- **Files:** `prism-app.html:344`
- **Issue:** `setLogLevel(LogLevel.DEBUG)` always on.
- **Resolution:** Changed to `LogLevel.WARN` for production.

### L5. Tooltip Viewport Edge Clipping — ✅ VERIFIED CORRECT (2026-04-14)
- **Files:** `src/rendering/renderers/S111Renderer.js:666-673`, `prism-app.html:3398-3408`
- **Issue (audit):** Fixed offset positioning doesn't account for viewport edges.
- **Investigation result:** FALSE POSITIVE. Both S-111 and tracking tooltips have `positionTooltip()` functions that check `window.innerWidth`/`innerHeight` and flip the tooltip to the opposite side when it would clip. Edge clamping already implemented.

### L6. No In-App Keyboard Shortcut Reference — ✅ FIXED (2026-04-14)
- **Files:** `prism-app.html`, `src/ui/components/MenuBar.js`
- **Issue:** No help overlay or shortcut documentation exists.
- **Resolution:** Added keyboard shortcut help overlay triggered by "?" key. Shows all shortcuts organized by category (File, Panels, Navigation, Edit, Window). Dark-themed modal with click-outside-to-close. Added "Keyboard Shortcuts" menu item under About menu with "?" shortcut hint.

### L7. Spin-off Blocks Spin-off-from-Spin-off
- **Files:** `src/ui/generators/SpinoffGenerator.js:179`
- **Issue:** Deliberately skips `create:spinoff` menu action. Intentional but limiting.
- **Impact:** Cannot create derivative spin-offs.

### L8. Kelvin Zero Display Shows "+0K" — ✅ FIXED (2026-04-14)
- **Files:** `src/ui/panels/DataAnalysisPanel.js:73`
- **Issue:** `val >= 0 ? '+' : ''` shows "+0K" for exactly zero.
- **Resolution:** Changed to `val > 0 ? '+' : ''` — zero now displays as "0K".

---

## Summary Statistics

| Severity | Count | Categories |
|----------|-------|------------|
| 🔴 CRITICAL | 7 (5 fixed, 2 false positive) | Memory leaks, WebGL crash, wrong science output, missing methods |
| 🟠 HIGH | 9 (9 fixed) | Broken projections, no loading feedback, silent failures, monolith debt |
| 🟡 MEDIUM | 15 (7 fixed, 2 false positive) | Spin-off gaps, inconsistent patterns, dead events, duplicated code |
| 🟢 LOW | 8 (6 fixed, 1 false positive) | Visual polish, naming, tooltips, documentation |
| **TOTAL** | **39 (27 fixed, 5 false positive, 7 deferred)** | |

---

## Recommended Attack Order

### Phase 1 — Scientific Integrity (C3, C4)
Fix temperature range and epoch unit issues. These produce silently wrong scientific output.

### Phase 2 — Crash Prevention (C1, C2, C5, C6, C7) — ✅ DONE (2026-04-13)
C1 fixed (listener leak), C2 fixed (context loss), C5 fixed (S-111 schema). C6 and C7 were false positives — methods and emitters already existed.

### Phase 3 — Missing Functionality (H1, H2, H5, H7) — ✅ DONE (2026-04-14)
H1 fixed (S-102/S-104 planar-only aptitudes), H2 fixed (TS mesh hiding on projection switch), H5 fixed (HistoryPanel focus guard), H7 fixed (clipping folder hidden for non-clippable datasets).

### Phase 4 — User Experience (H3, H4, H6) — ✅ DONE (2026-04-14)
H3 fixed (global loading overlay), H4 fixed (import error dialog), H6 fixed (Mac Cmd+key shortcuts). M9 (tooltip unification) and M10 (layout persistence) moved to Phase 7 — Medium priority.

### Phase 5 — Architecture (H8-H9, M6, M11-M12) — ✅ H8-H9 DONE (2026-04-14)
H8 fixed (S-111 → S111Renderer.js, 829 LOC), H9 fixed (TS → TSRenderer.js, 524 LOC). prism-app.html reduced from 5664 to 4542 lines (-1,122). M6 (APP state), M11 (hardcoded paths), M12 (inline shaders) remain for future work.

### Phase 6 — Spin-off Parity (M1-M2, M13-M14) — ✅ M1/M13/M14 DONE (2026-04-14)
M14 fixed (smooth camera animations via animateCameraTo/switchCameraView in AppInitializer). M13 fixed (APP.clippingManager exposed, curtain sync works). M1 fixed (4 of 5: S-111, S-102, S-104, TS Water Column — full load/visualize/timeline/visibility). SpinoffPanel icons added for all IHO/TS types. Coastlines HD deferred. M2 (panels) deferred to Phase 7.

### Phase 7 — Polish + Remaining Medium (M4-M5, M7-M8, M10, L1-L6, L8) — ✅ DONE (2026-04-14)
M4 verified correct (false positive — Go-to-layer already works for S-102/S-104). M5 verified correct (false positive — saveToCache is for clipping, not mesh positioning). M7 fixed (4 dead events removed). M8 fixed (FORMATTERS extracted to shared module). M10 fixed (dock layout persists to localStorage). L1 fixed (depth range naming). L2 fixed (play button color). L3 fixed (panel header style). L4 fixed (log level → WARN). L5 verified correct (false positive — edge clamping exists). L6 fixed (keyboard shortcut help overlay). L8 fixed ("+0K" → "0K"). L7 intentionally deferred (spin-off-from-spin-off is by design).

### Phase 8 — Deferred
M2 (spin-off panels), M3 (Data Analysis sampling), M6 remainder (full APP decomposition), M1 remainder (Coastlines HD).
~~M9~~ (tooltip unification — done d0fbf674), ~~M11~~ (auto-load config — done 245b8b27), ~~M12~~ (external shaders — done 5a637f6c), ~~M15~~ (multi-child schema merge — done d0fbf674).

---

*End of transmission. Snake out.*
