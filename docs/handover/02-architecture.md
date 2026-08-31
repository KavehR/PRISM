# Phase 2 — Architecture and State Ownership

## Module Graph

### Foundation layer (nothing imports these; everything else does)

- `src/utils/EventBus.js` — Singleton event emitter. All cross-module communication goes through this. Exported as `eventBus`.
- `src/utils/Logger.js` — `createLogger(tag)` factory. Side-effect-free.
- `src/project/Dataset.js` — `Dataset` class, `DataSpec` enum, `DatasetEvents`. The data model.
- `src/project/ProjectManager.js` — Singleton `projectManager`. Owns the dataset registry. Exported as named instance.

### Core application layer (`src/app/`)

These modules take the `APP` global as a constructor argument and wire into it:

- `SceneFactory.js` — Creates Three.js scene, cameras, renderer, controls, lighting, grid. Also creates the **depth-clear sentinel** (renderOrder=2, clears depth buffer between DEM and volume passes).
- `ViewportManager.js` — Owns viewport state (sourceRegion, pan, zoom, continuous size). Owns volume-data world array. Manages the ViewportWorker for off-main-thread texture extraction.
- `ClippingManager.js` — Owns all clipping state (geographic box, per-dataset overrides, curtain mode). Converts geographic coordinates to normalized shader uniforms.
- `GradientManager.js` — Owns the gradient editor (Grapick), gradient texture creation, and label computation.
- `LayerSync.js` — Synchronizes coastline, DEM, tracking, and GeoTectonic positions with the viewport. Throttles DEM tile fetches (500ms).
- `CornerLabels.js` — Four CSS2DObject labels showing geographic coordinates at viewport corners.
- `AppInitializer.js` — Shared init sequence for renderers, controls, and event handlers. Used by both prism-app.html and spin-offs.
- `DatasetEventRouter.js` — Wires `ACTIVE_DATASET_CHANGED`, `VISIBILITY_CHANGED`, `ACTIVE_GROUP_CHANGED` events to the correct renderer/UI update calls.
- `AutoLoaders.js` — Orchestrates startup data loading (coastlines, GEBCO, UU-P07, IHO, TS, etc.)
- `IHOSurfaceManager.js` — Manages S-102 and S-104 IHO surface meshes (planar + spherical twins).
- `IHOHelpers.js` — Coordinate helpers for IHO sphere geometry.
- `NavigationHelpers.js` — Camera framing ("Go to layer"), dataset bounds computation.
- `PrismOrbitControls.js` — Custom orbit controller (no pole lock, dive-through enabled).

### Rendering layer (`src/rendering/`)

Each renderer extends `BaseRenderer` and owns its own Three.js meshes/materials:

- `VolumeRenderer.js` — Raymarching volume renderer with inline GLSL shaders. Per-dataset slot pool (`_datasetSlots` Map). Template materials cloned per slot.
- `DEMTileRenderer.js` — Tiled DEM with GPU tile atlas, Blinn-Phong shading, WMS overlay draping. 4468 lines — the single largest renderer.
- `CoastlineRenderer.js` — Low-res coastline overlay (single JSON file).
- `CoastlineTileRenderer.js` — HD coastline tile pyramid (z3-z9).
- `TrackingRenderer.js` — GPS tracking paths + arrow mode with motion trails.
- `S111Renderer.js` — S-111 surface current arrows (screen-space).
- `S111ParticleLayer.js` / `S111ParticleLayer3D.js` / `S111SmokeLayer.js` — Lagrangian particle visualization for currents.
- `TSRenderer.js` — Tropical Signals water column DVR (Data3DTexture per station).
- `GeoTectonicRenderer.js` — Shapefile/GeoPackage vector features + earthquake dots.
- `WMSOverlayRenderer.js` / `WFSVectorRenderer.js` / `WCSCoverageRenderer.js` / `SOSStationRenderer.js` — OGC service renderers.

### UI layer (`src/ui/`)

- `components/ControlPanel.js` — Schema-driven control panel. Receives a schema from `Dataset.getControlSchema()`, renders sliders/dropdowns/checkboxes.
- `components/ControlFactory.js` — Builds individual controls from schema entries.
- `bridges/ControlBridges.js` — `createBridgeForDataset()` returns an object with `onChange` callbacks that route slider changes to the correct renderer. Each dataset type has its own bridge factory.
- `panels/OutlinerPanel.js` — FancyTree-based dataset browser with eye toggles, groups, hierarchy.
- `panels/RemoteDataPanel.js` — Multi-protocol cascading panel (6238 lines). Protocol → Server → Dataset → Parameter → Extents → Time.
- `DockManager.js` — Layout coordinator for dockable panels (left/right/top/bottom).
- `mixins/DockablePanelMixin.js` — Drag/resize/dock mixin applied to panels.
- `TooltipDispatcher.js` — Single raycaster, priority-ordered tooltip provider registry.

### Data layer (`src/data/`)

- `adapters/` — Protocol adapters (ERDDAP, OPeNDAP, THREDDS, WMS, WFS, WCS, SOS, CMEMS, REST).
- `loaders/` — File loaders (VolumetricDataLoader, TrackingDataLoader, ERDDAPStreamLoader, S111Loader, etc.)
- `parsers/` — Protocol-specific parsers (DAS/DDS for OPeNDAP, capabilities for WMS/WFS/WCS/SOS, STAC catalogs, THREDDS catalogs).
- `import/` — Smart import pipeline (CSV column detection, XLSX handling).

---

## Boot Sequence

From page load to first frame, in exact order:

### Pre-module phase (synchronous `<script>` tags)
1. Spector.js loaded and `_spector` created (WebGL frame debugger, dormant)
2. Mobile debug console overlay created (intercepts `console.*`)
3. Grapick CSS/JS loaded
4. jQuery + jQuery UI + FancyTree loaded (for OutlinerPanel)
5. Import map declared (Three.js resolution + cache-bust versions)

### Module phase (`<script type="module">`)
6. All ES module imports resolve (Three.js, PRISM modules)
7. `window.APP` object created with initial state (constants, null refs, flags)
8. `APP.WORLD_Y_PER_METER` computed from `VOLUME_SCALE.y / SCENE_DEPTH_METERS`
9. `APP.metersToWorldY()` helper defined
10. Elevation exaggeration fan-out system wired (`_fanOutElevationExaggeration`)
11. Depth ruler system created (CSS2DObject labels for km markings)
12. Splash screen shown

### `initialize()` (async)
13. `createScene(APP)` — Scene, cameras, WebGL renderer, CSS2D renderer, PrismOrbitControls, lighting, grid, depth-clear sentinel, invisible floor mesh
14. `ViewportManager` created, attached to `APP.viewportManager`
15. `ClippingManager` created, attached to `APP.clippingManager`
16. `GradientManager` created, initializes gradient texture
17. `LayerSync` created
18. `initTextures()` — gradient + volume textures initialized
19. `initVolumeRenderer()` — VolumeRenderer created, template materials built, box/sphere geometry created
20. `await initCoastlineRenderer()` — CoastlineRenderer loads `coastlines.json`, coastline dataset auto-activated (NOTE: this fires before the ACTIVE_DATASET_CHANGED handler is wired)
21. `initLassoTool()` — LassoTool created
22. `initControlPanel()` — ControlPanel and ControlFactory created
23. `initMenuBar()` — MenuBar created
24. UI panels created (PerformanceMonitor, DataAnalysisPanel, LegendPanel, RawDataPanel, HistoryPanel, OutlinerPanel, DockManager)
25. `await initDEMRenderers()` — GEBCO and VGG DEMTileRenderers created (conditionally)
26. Tracking renderer created (only in 'full' autoload mode)
27. `TooltipDispatcher` created, providers registered (S-111, SOS, Tracking, GeoTectonic)
28. `initTimelineComponents()` — TimelineAnimator + TimelinePanel created
29. Dock layout restored from localStorage
30. `createYelkouanDatasets()` — Registers base datasets in ProjectManager (Coastlines, GEBCO, VGG, Yelkouan tracking)
31. `initProjectEventListeners()` — DatasetEventRouter wires event handlers
32. **`startRenderLoop()`** — `APP.running = true`, first `animate()` call. THE RENDER LOOP IS NOW RUNNING.
33. Corner labels created, keyboard controls wired
34. Auto-load begins (async, non-blocking):
    - UU-P07 volume (if mode='minimal' or 'full')
    - IHO surfaces (if mode='full')
    - Tropical Signals stations (if mode='full')
    - GeoTectonic layers (if mode='full')
35. Bundle loaders registered (lazy loaders for on-demand datasets)
36. `APP.demRendererGEBCO.setVisible(true)` — GEBCO revealed (deferred to after autoload)
37. `_fanOutElevationExaggeration()` — sync exaggeration sliders to all renderers
38. Splash hidden

### Critical ordering constraints
- Scene must exist before ViewportManager (LayerSync reads scene objects)
- VolumeRenderer must exist before autoload (autoload creates texture)
- **`startRenderLoop()` before autoload** — animate loop must be running so textures render when data arrives
- Outliner must exist before `projectManager.setActiveDataset()` — dataset selection triggers schema rebuild which needs the panel
- Coastline auto-activation happens BEFORE the ACTIVE_DATASET_CHANGED handler is wired (this is intentional; the coastline doesn't need schema-driven controls)

---

## Teardown / Disposal

There is no graceful teardown sequence. The app lives for the lifetime of the browser tab. `projectManager.newProject()` is the closest thing:

1. All datasets in `projectManager.datasets` have `dataset.dispose()` called
2. The dataset Map is cleared
3. All well-known dataset IDs reset to null
4. `_onClearScene` callback fires (clears scene objects, resets renderers)
5. `ProjectEvents.NEW_PROJECT` emitted

**What can go wrong**: If disposal runs while an async operation is in-flight (tile fetch, ERDDAP stream, worker message), the callback may try to use disposed state. There are no cancellation tokens or flight-tracking maps. In practice this rarely bites because new-project is rare and users wait for loads to complete.

WebGL context loss/restore is handled by SceneFactory (overlay + `APP.running` toggle + `startRenderLoop()` on restore).

---

## State Ownership

### APP object (`window.APP`)

The APP object is the central state container. It is NOT a class — it's a plain object that modules attach properties to during init. Categories:

| State | Owner | How to read | How to change |
|-------|-------|-------------|---------------|
| `scene`, `renderer`, `camera`, `controls`, `labelRenderer` | SceneFactory | Direct access | Don't. Set once. |
| `volumeRenderer` | prism-app.html (init) | `APP.volumeRenderer` | Don't. Set once. |
| `demRendererGEBCO`, `demRendererVGG` | AppInitializer | Direct access | Don't. Set once. |
| `worldData` (raw volume Float32Array) | ViewportManager | `APP.viewportManager.worldData` | `vm.worldData = ...` (setter marks worker-needs-sync) |
| `sourceRegion`, `viewportSize`, `fractionalOffset*` | ViewportManager | `APP.viewportManager.sourceRegion` | ViewportManager methods (panViewport, zoomViewport, etc.) |
| Dataset IDs (`volumeDatasetId`, `gebcoDatasetId`, etc.) | ProjectManager | `projectManager.volumeDatasetId` | Set during dataset registration |
| `activeDatasetId` | ProjectManager | `projectManager.activeDatasetId` | `projectManager.setActiveDataset(id)` |
| `activeGroupId`, `activeGroupChildren` | ProjectManager | Direct access | `projectManager.setActiveGroup(key, childIds)` |
| `currentProjection` ('planar'/'spherical') | prism-app.html | `APP.currentProjection` | `switchProjection()` (wires through all renderers) |
| `isOrthographic` | prism-app.html | `APP.isOrthographic` | `toggleOrthoCamera()` |
| `clipping` | ClippingManager | `APP.clippingManager` | `ClippingManager.setClippingValue()` |
| `rangeMin`, `rangeMax` | prism-app.html + VolumeRenderer | `APP.rangeMin` | `VolumeRenderer.setRangeMin()` + update APP |
| `elevationExaggerationSurface`, `elevationExaggerationDepth` | prism-app.html | Direct access | `APP.setSurfaceExaggeration()` / `APP.setDepthExaggeration()` |
| `running` | SceneFactory / render loop | `APP.running` | Set false to stop loop; true + `startRenderLoop()` to resume |
| Gradient texture | GradientManager | `APP.gradientTexture` | GradientManager methods |
| Per-dataset visibility | Dataset.visualization.visible | via OutlinerPanel | OutlinerPanel eye toggle → `DatasetEvents.VISIBILITY_CHANGED` |

### Per-dataset state

Each `Dataset` instance owns:
- `visualization` — render mode, interpolation, opacity, thresholds, gradient stops
- `clipping` — per-dataset geographic clipping box + `allSync` flag
- Type-specific metadata buckets (`tileMetadata`, `trackingMetadata`, `s111Metadata`, `wmsMetadata`, etc.)

### VolumeRenderer slot pool

`VolumeRenderer._datasetSlots` is a `Map<datasetId, slot>`. Each slot holds:
- Its own cloned materials (planar + spherical)
- Its own 3D textures (planar + spherical)
- Altitude bounds, depth levels, depth remap LUT
- Visibility flag, independent exaggeration multiplier

The top-level `volumeRenderer.meshPlanar`, `.materialPlanar`, `.volumeTexture` etc. are **pointers into the active slot**. `setActiveDataset(id)` swaps these pointers. This is the mechanism for multi-volume coexistence.

---

## Guard Flags, Re-entrancy Latches, and Dirty Flags

| Flag | Location | Protects against | Symptom if removed |
|------|----------|------------------|--------------------|
| `APP.running` | SceneFactory / render loop | Loop continuing after context loss or disposal | GPU errors, continued rendering into dead context |
| `APP._exagSyncing` | prism-app.html ~line 746 | Infinite loop: slider onChange → setExaggeration → setValue → onChange... | Stack overflow on any exaggeration slider interaction |
| `_renderBudget` | prism-app.html ~line 7503 | Idle detection skipping frames that need to render (async completions) | Visibility toggles, texture updates appearing to not work until user moves mouse |
| `_lastActivityTime` | prism-app.html ~line 7502 | Wasting GPU on idle scenes (3s timeout) | No breakage, just unnecessary GPU load |
| `_cameraAnim` | prism-app.html ~line 3835 | Camera animation state. Non-null = animation in progress, controls disabled | Without: controls fight with animation interpolation, camera jitters |
| `_isActiveSlotRegional()` | ViewportManager ~line 127 | Regional volume data (e.g., NCOM subset) being overwritten by worldData extraction | Streamed regional volumes display the global UU-P07 data instead |
| `_workerNeedsData` | ViewportManager ~line 85 | Lazy sync: worker gets worldData on first extract, not on assignment (data may be filled in-place after assignment) | Worker uses stale/empty data, produces blank textures |
| `_budgetSkippedTexture` | ViewportManager ~line 48 | Deferred texture recreation when frame budget is exhausted | Texture stays stale after zoom; not visible until next interaction |
| `dem._skipNextRender` | LayerSync ~line 211 / DEMTileRenderer ~line 3062 | LayerSync controls DEM renders — centerOnLatLon must NOT trigger its own render | Double render on every viewport update, wasted tile fetches |
| `_reaccessSeeding` | RemoteDataPanel ~line 233 | During programmatic cascade seeding (double-click re-access), dropdowns fire change events that would auto-exit the cascade | Re-access workflow breaks mid-way, panel shows wrong state |
| `_dbgVoxelLocked` | prism-app.html ~line 3122 | Voxel hover detection locked during camera rotation | Tooltip flickers during orbit, performance hit from unnecessary raycasts |
| `projectManager.isDirty` | ProjectManager ~line 79 | Tracks unsaved changes for "save before close" prompts | No breakage, but user loses unsaved-changes warning |

---

## Render Path

### Single-pass forward rendering

There are no render-to-texture passes, no post-processing (in PRISM proper — MetaCube has a bloom pass), and no multi-pass rendering. The entire scene renders in a single `renderer.render(scene, camera)` call per frame.

### Render order constraints

| Order | Layer | Why |
|-------|-------|-----|
| 0 (default) | Most scene objects | Standard depth-tested rendering |
| 1 | DEM tile meshes | `depthWrite: true` so displaced tiles depth-sort correctly against each other at oblique angles |
| 2 | **Depth-clear sentinel** | A tiny invisible mesh whose `onBeforeRender` calls `renderer.clearDepth()`. This erases the DEM depth buffer so everything after DEM is never occluded by terrain. |
| 100+ | Volume meshes | After depth clear, so volume is never hidden behind DEM |
| 999 | S-111 motion trails | `depthTest: false`, always visible |
| 9998 | Grid helper | `depthTest: false`, always visible as spatial reference |
| 9999 | Data Analysis sting lines | `depthTest: false, depthWrite: false`, always through volume |
| 99999 | Debug orbit crosshair | `depthTest: false`, diagnostic only |

The depth-clear sentinel at renderOrder=2 is the critical ordering constraint. Without it, DEM tiles (which write depth) would occlude the volume (which is transparent and needs to be composited). This is load-bearing.

### Per-frame work

The animate loop does the following each frame (when shouldRender is true):

1. Process keyboard input (pan/zoom) → may trigger `recreateTexture()`
2. Tick camera animation (if active)
3. Update orbit controls (if no animation)
4. S-111 position update (screen-space arrow sizing)
5. S-111 particle/smoke advection
6. TS station position update
7. Tracking arrow refresh (if arrow mode)
8. Data Analysis gizmo scale update
9. Volume renderer camera uniform sync
10. **`renderer.render(scene, camera)`** — single WebGL draw call
11. **`labelRenderer.render(scene, camera)`** — CSS2D label pass
12. FPS/status bar update (every 1000ms)

### CSS2DRenderer

A separate `CSS2DRenderer` renders HTML labels (corner coordinates, depth ruler, sting labels, tooltip anchors) as DOM elements positioned to match 3D coordinates. This is a second render pass but uses no WebGL — it just positions `<div>` elements.
