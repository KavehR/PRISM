# Phase 4 — Scar Tissue Register

Every construct here looks wrong, redundant, or over-complicated but is deliberate. Removing it reintroduces a bug.

---

## 1. Ortho ghost-copy: BackSide material in orthographic mode

| Field | Content |
|-------|---------|
| **Location** | `src/rendering/renderers/VolumeRenderer.js`, `update()` method, ~line 2506 |
| **What it looks like** | The material's `side` property flips between `THREE.BackSide` (ortho) and `THREE.DoubleSide` (perspective) every frame. Looks like a leftover debug toggle. |
| **What it actually prevents** | In orthographic projection, the volume cube's front and back faces are both visible at the same screen pixels. With DoubleSide, Three.js renders both faces, producing a doubled "ghost copy" of the isosurface — a semi-transparent duplicate shifted by the box thickness. BackSide forces only the rear face to render, which produces correct single-pass raymarching. |
| **Evidence** | Commit `5fec595b`: "fix(volume): eliminate ortho ghost-copy artifact — BackSide in ortho mode" |
| **Symptom if removed** | A translucent double-image of the volume appears whenever orthographic mode is active. Most noticeable in ISO-surface mode with sharp isosurfaces. Takes immediate effect — visible the moment you toggle ortho. |

---

## 2. Ortho ray origin: vOrigin moved behind the box

| Field | Content |
|-------|---------|
| **Location** | VolumeRenderer.js, planar vertex shader ~line 814: `vOrigin = position - normalize(localDir) * 1.8;` and spherical vertex shader ~line 1543: `vOrigin = worldPos.xyz - dir * 3.0;` |
| **What it looks like** | The ray origin is pushed 1.8 (planar) or 3.0 (spherical) units *behind* the mesh surface along the view direction. Seems like an arbitrary hack. |
| **What it actually prevents** | In orthographic projection, all rays are parallel. If the origin is on the box surface (as in perspective), surface-origin edge artifacts appear — rays that should enter the box start exactly at the boundary and miss due to float rounding. Moving the origin behind the box ensures every ray cleanly enters through the front face. |
| **Evidence** | Commit `3adb57ca`: "fix: orthographic volume rendering — move ray origin behind the box" |
| **Symptom if removed** | Black or flickering edges on the volume box in orthographic mode, especially at grazing angles. The artifact is view-dependent — you might not see it from the default angle but it appears when rotating to top-down or side views. |

---

## 3. Depth-clear sentinel mesh (renderOrder=2)

| Field | Content |
|-------|---------|
| **Location** | `src/app/SceneFactory.js`, ~lines 142-155 |
| **What it looks like** | A tiny 0.001×0.001 invisible mesh with `frustumCulled: false` whose only job is to call `renderer.clearDepth()` in `onBeforeRender`. Looks like forgotten debug geometry. |
| **What it actually prevents** | DEM tiles use `depthWrite: true` (renderOrder=1) so they depth-sort correctly against each other at oblique camera angles. Without the sentinel, this DEM depth information would occlude the volume (renderOrder=100+), which is transparent and needs to composite freely. The sentinel clears the depth buffer between the DEM pass and the volume pass. |
| **Evidence** | SceneFactory.js inline comment. No single commit — it was part of the DEM/volume coexistence architecture. |
| **Symptom if removed** | Volume becomes invisible whenever DEM tiles are visible at oblique camera angles. At top-down view it might look fine (DEM depth ≈ volume depth), making the bug intermittent and camera-dependent. |

---

## 4. `_exagSyncing` re-entrancy guard

| Field | Content |
|-------|---------|
| **Location** | prism-app.html, ~lines 746-794 |
| **What it looks like** | A boolean flag wrapped in try/finally that prevents `setSurfaceExaggeration()` and `setDepthExaggeration()` from calling each other or themselves recursively. Over-defensive. |
| **What it actually prevents** | The exaggeration setters call `controlPanel.setValue()` to sync the UI slider. The slider's onChange callback calls the setter. Without the guard, this is an infinite loop: `setExag → setValue → onChange → setExag → setValue → ...`. Stack overflow. |
| **Evidence** | The pattern is obvious from reading the code. The try/finally ensures the flag is always cleared even if the fan-out throws. |
| **Symptom if removed** | Instant stack overflow on any exaggeration slider interaction. Immediate, 100% reproducible. |

---

## 5. `_skipNextRender` on DEM during LayerSync

| Field | Content |
|-------|---------|
| **Location** | `src/app/LayerSync.js` ~line 211, `src/rendering/renderers/DEMTileRenderer.js` ~line 3062 |
| **What it looks like** | LayerSync sets `dem._skipNextRender = true` before calling `dem.centerOnLatLon()`. DEMTileRenderer checks and clears it. Looks like a fragile flag-passing protocol. |
| **What it actually prevents** | `centerOnLatLon()` internally triggers a render. But LayerSync controls render timing via a 500ms throttle. If `centerOnLatLon()` also triggers a render, you get double tile fetches on every viewport update. The flag suppresses the renderer's self-triggered render so only LayerSync's throttled `renderTiles()` fires. |
| **Evidence** | Undocumented — reconstructed from the code pattern and the 500ms throttle logic at LayerSync ~lines 224-228. |
| **Symptom if removed** | DEM tile fetches double, causing visible flicker during pan/zoom (old tiles replaced prematurely) and 2x network load. Subtle — you'd notice the tile shimmer during pan but might not immediately connect it to this flag. |

---

## 6. `_renderedOffset` sync after zoom change

| Field | Content |
|-------|---------|
| **Location** | `src/app/LayerSync.js` ~lines 231-238 |
| **What it looks like** | After a zoom change, `dem._renderedOffset` is forcibly synced to `dem.offset`. Looks redundant — why would they differ? |
| **What it actually prevents** | During zoom, `setZoomForProjection()` calls its own `centerOnLatLon()` which updates `dem.offset`. Then LayerSync calls `centerOnLatLon()` again with the viewport center (slightly different value). Without the sync, `getOffsetDelta()` returns a nonzero delta (the difference between the two centers), causing the DEM mesh to jump by one grid cell on zoom. |
| **Evidence** | LayerSync.js inline comment: "Sync _renderedOffset so getOffsetDelta() returns 0 instead of a cross-zoom delta that causes a mesh jump." |
| **Symptom if removed** | DEM mesh jumps by a small amount on every zoom change. Most visible at high zoom levels where one grid cell is a significant fraction of the viewport. |

---

## 7. `_isActiveSlotRegional()` guard in ViewportWorker

| Field | Content |
|-------|---------|
| **Location** | `src/app/ViewportManager.js` ~lines 127-131, 160 |
| **What it looks like** | Before applying extracted viewport data to a texture, the code checks if the active slot has `viewportGeo != null`. If so, it skips the update. Seems like a "just in case" check. |
| **What it actually prevents** | Regional volumes (e.g., NCOM ocean data streamed via RDS) have their own pre-loaded texture that covers a geographic subset. The ViewportWorker extracts from the global `worldData` (UU-P07's full-Earth grid). Without this guard, every pan/zoom would overwrite the NCOM regional texture with UU-P07 global data. |
| **Evidence** | Commit `95c560e3`: "fix(viewport): guard ALL three texture-overwrite paths for regional volumes" and `dfe5e1fd`: "fix(viewport): skip worldData texture extraction for regional volumes" |
| **Symptom if removed** | Any streamed regional volume (ERDDAP, OPeNDAP) would display UU-P07 mantle data instead of its own data the moment the user pans or zooms. Extremely confusing — the correct data flashes briefly on load then gets replaced. |

---

## 8. `_reaccessSeeding` gate in RemoteDataPanel

| Field | Content |
|-------|---------|
| **Location** | `src/ui/panels/RemoteDataPanel.js` ~lines 225-233, 509, 4311-4664 |
| **What it looks like** | A boolean that gates dropdown change events during programmatic cascade seeding. Three separate set/clear sites. Fragile state machine. |
| **What it actually prevents** | When the user double-clicks a streamed dataset in the Outliner, RemoteDataPanel programmatically selects each dropdown to re-seed the cascade (protocol → server → dataset → parameter → extents). Each dropdown fires a `change` event that would normally trigger the next step AND check whether to auto-exit the panel. Without the gate, the programmatic seeding fights with the auto-exit logic, and the cascade terminates prematurely. |
| **Evidence** | The code comments at line 225: "_reaccessSeeding gates the programmatic cascade nudges from auto-exiting." |
| **Symptom if removed** | Double-click re-access of a streamed dataset would fail — the panel would flash open, populate one dropdown, then immediately close or show wrong state. Users would have to manually re-enter all cascade parameters. |

---

## 9. `depthToTexFrac` as single shared function

| Field | Content |
|-------|---------|
| **Location** | `src/utils/depthMapping.js` (the function), imported by `GeoTectonicRenderer.js` and `prism-app.html` (depth ruler) |
| **What it looks like** | A trivial 12-line function that could easily be inlined. Why put it in its own module? |
| **What it actually prevents** | Before commit `6e838263`, the depth ruler and GeoTectonicRenderer each had their own depth-to-texture mapping implementations. They disagreed at non-uniform depth level boundaries, causing earthquake dots to be visually offset from their depth ruler markings by 1-2 pixels at certain depths. The shared function makes agreement structural. |
| **Evidence** | Commit `6e838263`: "refactor: unify depthToTexFrac into single shared utility" |
| **Symptom if removed** | If you reimplement the function locally in a new consumer, it will work perfectly until someone changes the interpolation formula in one place but not the other. The symptom is a subtle depth mismatch that only appears at non-uniform depth level boundaries — easily mistaken for a rendering artifact rather than a logic bug. |

---

## 10. Volume texture clamping to [0.002, 0.998]

| Field | Content |
|-------|---------|
| **Location** | VolumeRenderer.js, volume fragment shader, raymarching loop |
| **What it looks like** | Raymarching coordinates are clamped to avoid the exact edges of [0, 1]. Looks like unnecessary conservatism. |
| **What it actually prevents** | With LinearFilter, sampling at exactly 0.0 or 1.0 can bleed in values from the neighboring texel (or zero, depending on wrapping mode). For a 29-slice depth texture, sampling at z=1.0 could pull in garbage from beyond the last slice, producing a faint ghost layer or color fringe at the bottom of the volume. |
| **Evidence** | Undocumented — reconstructed from standard 3D texture sampling practice. The 0.002/0.998 values give half a texel's worth of margin for typical texture dimensions. |
| **Symptom if removed** | A faint color fringe or ghost isosurface at the bottom face of the volume box, visible only in ISO-surface mode with specific threshold settings. Easy to miss in testing. |

---

## 11. Coastline auto-activation before event handler

| Field | Content |
|-------|---------|
| **Location** | AppInitializer.js `initCoastlineRenderer()` ~line 180, prism-app.html init sequence ~line 996 |
| **What it looks like** | Coastline renderer is set visible and coastline dataset is activated during `initCoastlineRenderer()`, which runs before `initProjectEventListeners()` wires the `ACTIVE_DATASET_CHANGED` handler. This seems like an init-order bug. |
| **What it actually prevents** | It's deliberate. The coastline dataset doesn't need schema-driven controls — it has no "Rendering" or "Appearance" folder. Activating it before the handler avoids an unnecessary control panel rebuild. If the coastline were activated AFTER the handler, the ControlPanel would briefly build a coastline schema then immediately rebuild when UU-P07 loads. |
| **Evidence** | Memory file `architecture.md`: "Coastline dataset auto-activated during initCoastlineRenderer() before handler exists. Volume activated in autoLoadTestData() after handler." |
| **Symptom if removed** | No breakage, but a brief UI flash as the control panel builds a coastline schema then immediately replaces it with the volume schema. Incidental, not load-bearing. |

---

## 12. WMS drape overlay composite chain

| Field | Content |
|-------|---------|
| **Location** | `src/rendering/renderers/WMSOverlayRenderer.js`, approximately 40 commits of fix(WMS) between `1edb3451` and `0fa7331c` |
| **What it looks like** | Extraordinarily complex tile compositing with generation counters, debounced composites, LOD fallback, coverage gates, zoom-skip logic, settle-only refresh, pan-skip grid-key gate, and dual-mode shader sampling. Looks massively over-engineered. |
| **What it actually prevents** | Each of the ~40 WMS fix commits addresses a specific visual artifact: zoom-rewind flicker, tile fighting, pan wobble (longitude and latitude separately), zoom-out flicker, stale composites, orphaned tiles, LOD flash during zoom transitions. The complexity is the accumulated cost of eliminating every visual glitch in a tile-compositing system that runs asynchronously against both DEM zoom changes and user viewport pan. |
| **Evidence** | The 40-commit trail from `1edb3451` to `0fa7331c`, each fixing a specific named artifact. |
| **Symptom if removed** | Each removed piece reintroduces its specific artifact. The most visible: pan wobble (tiles shift 1-2 pixels during pan), zoom flicker (momentary flash to wrong LOD during zoom), tile fighting (two LOD levels alternate every frame). These are all **subtle and intermittent** — they only appear during specific interaction sequences (zoom in, pause, zoom out). |

---

## 13. `_continuousSizeX/Y` float vs integer grid size

| Field | Content |
|-------|---------|
| **Location** | `src/app/ViewportManager.js` ~lines 59-64 |
| **What it looks like** | Two float counters that shadow the integer `sourceRegion.sizeX/Y`. The mesh scale uses the floats; the texture extraction uses the integers. Why maintain two? |
| **What it actually prevents** | The mesh scale must change smoothly during zoom (no snapping). But the 3D texture must have integer dimensions. Before this was added (commit `f00c666d`), the mesh scale was derived from integer sizes, causing visible mesh-scale jitter on every zoom step where the integer rounded differently from the previous step. |
| **Evidence** | Commit `f00c666d`: "fix(viewport): smooth zoom scale via continuous float size, restore pan sync" and `4451bf8d`: "fix(viewport): derive integer grid size from continuous float to prevent drift" |
| **Symptom if removed** | Mesh scale jitters by ~1 pixel on each zoom step. Visible as a slight "breathing" of the volume boundary during smooth zoom. More noticeable at high zoom levels. |
