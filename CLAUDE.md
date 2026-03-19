# PRISM Project Guidelines

## Project Overview
PRISM (Platform for Real-time Interactive Scientific Multi-dimensional visualization) is a WebGL-based 3D volumetric data visualization application built with Three.js.

## Testing Protocol

### Automated Test Suite (`@playwright/test`)
PRISM uses Playwright for automated UI/integration testing. **Always run tests after making changes.**

```bash
npm test                  # Run all 40 tests (smoke + controls + panels)
npm run test:smoke        # 5 smoke tests (app loads, globals exist)
npm run test:controls     # 23 control tests (schema-driven UI per dataset type)
npm run test:panels       # 12 panel tests (ERDDAP, docking system)
npm run test:report       # Open HTML test report
```

**Prerequisites**: XAMPP Apache must be running (serves app at `http://localhost/prism/`). Chromium browser installed via `npx playwright install chromium`.

### Test Directory Structure
```
tests/
├── fixtures/
│   └── prism-app.fixture.mjs   # Shared fixture: navigates, waits for init, collects errors
├── helpers/
│   ├── app-helpers.mjs          # Reusable evaluate helpers (activateDataset, getVisibleFolders, etc.)
│   └── known-errors.mjs         # Known error patterns to filter (lz4, ResizeObserver, favicon)
├── smoke/                       # App initialization tests
├── controls/                    # Schema-driven control tests per dataset type
│   ├── global-controls.spec.mjs
│   ├── volume-controls.spec.mjs
│   ├── dem-controls.spec.mjs
│   ├── coastline-controls.spec.mjs
│   ├── tracking-controls.spec.mjs
│   └── rapid-switching.spec.mjs
└── panels/                      # Dockable panel tests
    ├── erddap-panel.spec.mjs
    └── docking.spec.mjs
```

### Adding a New Test
1. Create `tests/<category>/your-test.spec.mjs`
2. Import the shared fixture: `import { test, expect } from '../fixtures/prism-app.fixture.mjs';`
3. Use `prismPage` (not `page`) — it provides a fully-loaded PRISM page with console error collection
4. Use helpers from `app-helpers.mjs` for common operations (dataset switching, folder inspection)
5. Run `npm test` to verify

### Shared Fixture (`prismPage`)
- Navigates to `/prism/prism-app.html`
- Waits for `APP.controlPanel`, `APP.volumeDatasetId`, `APP.trackingDatasetId`, `APP.gebcoDatasetId` to exist (30s timeout)
- Collects console errors into `page._prismConsoleErrors`
- After each test, logs unexpected errors (filtered through `known-errors.mjs`)

### Visual / Rendering Testing
Automated tests verify structural correctness (folders, controls, panels exist with right content). **Visual and rendering concerns require manual verification** by the user in a live browser — the test suite cannot assess look-and-feel, shader output, or interaction ergonomics.

### Common Manual Test Scenarios
- New Project (File > New Project or Ctrl+N)
- Import Data (File > Import Data or Ctrl+I) with `data/sat_world.bin`
- Outliner panel (1 or Ctrl+Shift+1) for dataset management
- History panel (2 or Ctrl+Shift+2) for undo/redo
- Performance Monitor (3 or Ctrl+Shift+3), ERDDAP Connector (4 or Ctrl+Shift+4)
- Panel shortcuts use `e.code` (physical key) — both alpha and numpad digits work
- Plain digit shortcuts are skipped in input fields; Ctrl+Shift always fires
- NEVER use F-keys or Ctrl+H for shortcuts — they conflict with browser defaults (F5=reload, Ctrl+H=history)
- Projection switching (Planar/Spherical)
- Visibility toggles in Outliner

## Key Files
- `prism-app.html` - Main application entry point (bridge functions, init, event wiring)
- `src/project/Dataset.js` - Dataset model with `getControlSchema()` and `inferControlSchema()`
- `src/project/ProjectManager.js` - Dataset registry and active dataset management
- `src/rendering/renderers/VolumeRenderer.js` - Volume rendering
- `src/rendering/renderers/CoastlineRenderer.js` - Coastline overlay
- `src/rendering/renderers/DEMTileRenderer.js` - DEM tiled renderer (GEBCO, VGG)
- `src/ui/components/ControlPanel.js` - Visualization controls (global + dataset zones)
- `src/ui/components/ControlFactory.js` - Schema-to-UI factory (per-dataset controls)
- `src/ui/DockManager.js` - Dockable panel layout coordinator
- `src/ui/mixins/DockablePanelMixin.js` - Drag/resize/dock mixin for panels
- `src/ui/panels/OutlinerPanel.js` - Dataset browser panel
- `src/ui/panels/HistoryPanel.js` - Undo/redo history panel
- `src/ui/panels/ERDDAPConnectorPanel.js` - ERDDAP server browser panel
- `src/data/loaders/ERDDAPLoader.js` - ERDDAP API client
- `playwright.config.mjs` - Test configuration
- `tests/fixtures/prism-app.fixture.mjs` - Shared test fixture

## Shader Debugging with Spector.js
**IMPORTANT**: When ANY rendering issue occurs (visual artifacts, incorrect output, black screen, missing geometry, wrong colors, shader errors), proactively use Spector.js to capture a frame and inspect the WebGL state before asking the user for more details.

1. **Spector.js is available** at `libs/spectorjs/spector.bundle.js`

2. **To enable Spector.js for debugging**, add this to prism-app.html temporarily:
   ```html
   <script src="libs/spectorjs/spector.bundle.js"></script>
   <script>
       var spector = new SPECTOR.Spector();
       spector.displayUI(); // Shows floating UI to capture frames
   </script>
   ```

3. **What Spector.js captures**:
   - All WebGL draw calls in a frame
   - Shader source code (vertex + fragment)
   - Uniform values at each draw call
   - Texture states and framebuffer contents
   - WebGL state (blending, depth test, etc.)

4. **Common shader debugging workflow**:
   - Add Spector.js script to the page
   - Use Playwright to navigate and trigger the problematic rendering
   - Click "Capture" in Spector UI (or call `spector.captureNextFrame()`)
   - Analyze the captured frame for shader issues
   - Check uniform values, texture bindings, and draw call order

5. **Shader files location**:
   - `src/rendering/shaders/volume.vert` - Volume vertex shader
   - `src/rendering/shaders/volume.frag` - Volume fragment shader (ISO/MIP modes)
   - `src/rendering/shaders/coastline.vert/.frag` - Coastline shaders

## Architecture Notes
- **Dataset visibility** is controlled exclusively via the Outliner panel's eye toggle. There is no separate Display folder — the Outliner is the single authority for show/hide.
- VolumeRenderer visibility is controlled via `setProjection()`, not `.visible`
- CoastlineRenderer visibility is controlled via `setVisible()` method
- Datasets are managed by ProjectManager singleton
- EventBus is used for component communication
- Volume shaders use raymarching for ISO-surface and MIP rendering
- **Threshold sliders** use normalized 0-1 range (matching `VolumeRenderer.setRangeMin/Max`). The `'K'` formatter in ControlFactory converts 0-1 to display Kelvin. Never use physical value ranges (e.g., -400/400) for slider min/max.
- **Init activation order**: Coastline dataset is auto-activated during `initCoastlineRenderer()` before the `ACTIVE_DATASET_CHANGED` handler is registered. Volume dataset is explicitly activated in `autoLoadTestData()` after the handler exists. `OutlinerPanel._onDatasetSelected()` always fires `setActiveDataset` (no skip-if-same-ID optimization) to ensure controls rebuild.
- Site uses WordPress + Elementor — do NOT block wp-admin paths in security configs

## DEM Renderer Files
- `src/rendering/renderers/DEMTileRenderer.js` — All DEM shader and renderer logic
- `prism-app.html` — Visibility wiring, planar scale fix, cache busters

## DEM Session Status (2026-03-04)

### Commits on master (chronological)
1. `f50310344` — Fix coastline/GEBCO Y alignment, depth slider range, DEM positioning
2. `2a670701e` — Make toggle labels clickable, finalize DEM alignment
3. `b79cf8396` — Add coordinateScale to TrackingRenderer for alignment
4. `42485163e` — Fix DEM shader compilation errors in WebGL2/ESSL3
5. `e2c2b8fbb` — Fix DEM gradient colors, spherical rescaleY, connect grapick to DEM
6. `1c87677a0` — Fix DEM spherical projection, planar scale, visibility, and lighting
7. *(next commit)* — Fix globe rendering, projection switching, and GEBCO alignment

### Fixes in latest commit
- **Dark patches / sphere clipping**: Removed backface opacity fading, added `frustumCulled = false` to DEM + Volume sphere meshes
- **Pole holes**: Clamped `sphereUV.y` to `[0.002, 0.998]` in vertex shader
- **Latitude inversion**: Removed `1.0 - uv.y` flip — GEBCO north = high texture V = SphereGeometry uv.y=1
- **Longitude misalignment**: Added `uv.x + 0.25` (90° east shift, no fract) to match coastline/volume convention
- **Projection switch bug (FIXED)**: Root cause was `_loadGlobeTiles()` calling `_renderTilesInternal()` which destroyed the planar plane mesh (via `_updateSnapshotResolution` resizing from 4096→1024) and overwrote `planeMaterial` uniforms. Fix: complete state isolation — save ALL shared state before globe loading, render globe into temporary buffers, store result in `_globeDisplacementTexture`, then restore all planar state including material uniforms. Planar and spherical now use completely independent textures.

### Known remaining issues
1. **Firefox compatibility** — GEBCO reveal doesn't work in Firefox (works in Chrome). May be related to async tile loading or WebGL texture handling differences.
2. **lz4Worker errors** — `Uncaught (in promise) the offset to copy is not contained in the decompressed buffer` appears during tile loading. Doesn't break rendering but indicates some tiles fail to decompress.
3. **VGG spherical** — not separately tested
4. **Pole convergence artifacts** — mostly fixed by UV clamping, minor residual streaks possible
5. **Data Resolution dropdown (WIP)** — zoom level control partially working, still has issues after changing levels (see session 2026-03-04b below)

### Spherical UV Pipeline (current)
```
SphereGeometry UV (uv.x, uv.y)  where uv.y=1 north, uv.y=0 south
  → Clamp Y: clamp(uv.y, 0.002, 0.998)  (avoid pole singularity)
  → Shift longitude: uv.x + 0.25  (90° east, NO fract — RepeatWrapping handles wrap)
  → sphereUV = (shifted_x, clamped_y)
  → Remap to data range: texCoord.y = dataYMin + sphereUV.y * (dataYMax - dataYMin)
  → At north pole (uv.y≈1): texCoord.y ≈ dataYMax (top of texture = north) ✓
  → At south pole (uv.y≈0): texCoord.y ≈ dataYMin (bottom of texture = south) ✓
  → vUv = texCoord (passed to fragment shader)
  → Sample displacement texture at vUv
  → uvToSphereDir() uses sphereUV (NOT texCoord) for normal computation
```

### Key architectural decisions
- **Globe texture isolation**: `_loadGlobeTiles()` saves/restores ALL shared state around `_renderTilesInternal()`. Globe texture stored in `_globeDisplacementTexture`, never shared with planar pipeline.
- **No per-mode caching**: Removed `_globeTexture`/`_planarTexture` caching approach — was fundamentally broken because `_updateSnapshotResolution` recreated the plane mesh geometry, creating size mismatches.
- Globe uses planeSize=1024 (zoom 2), planar uses planeSize=4096 (zoom 8) — completely independent
- `setProjection('planar')` triggers fresh `renderTiles()` if no planar data exists (handles reveal-in-spherical-first scenario)
- Cache busting: Centralized via `<script type="importmap">` in `<head>` of prism-app.html. Bump version numbers there (not in import statements).

## Data Resolution Control — DONE (sessions 2026-03-04b, 2026-03-05)

### What was added
A "Data Resolution" dropdown in the Projection folder of ControlPanel, allowing users to select tile pyramid zoom levels 0–9 for tiled map renderers (GEBCO, VGG). Labels show effective texture size: "Level N (Xpx)". Works in both planar and spherical projection modes.

### Files modified
- **`prism-app.html`** (~line 1974): Dropdown calling `setZoomForProjection(zoom)` on both renderers, then `APP.updateDEMTrackingPosition()` to recompute mesh scale.
- **`DEMTileRenderer.js`**: Added `setZoomForProjection()`, `_getCurrentCenter()`, `_computeGlobePlaneSize()`, `getBestGlobeZoom()`, `_restorePlanarMesh()`. Modified `_loadGlobeTiles()`, `_computeOptimalSnapshotSize()`, `_updateDisplacementTexture()`, `_updateSnapshotResolution()`, `setProjection()`, sphere vertex/fragment shaders.

### Key methods
- **`setZoomForProjection(level)`** — Planar: preserves geographic center, pre-applies planeSize, re-centers. Spherical: caps at `getBestGlobeZoom()`, reloads globe tiles.
- **`_getCurrentCenter()`** — Exact lat/lon from current state (no rounding to avoid drift).
- **`_computeGlobePlaneSize(zoom)`** — `min(mosaicSize, maxTextureSize)` for full-world coverage.
- **`getBestGlobeZoom()`** — Max zoom where mosaicSize ≤ maxTextureSize.
- **`_restorePlanarMesh(saved)`** — Restores planeMesh/geometry after globe loading.

### All bugs fixed
1. **Dropdown initial value** — String vs number comparison. Fixed with `String(z)`.
2. **Offset desync on zoom change** — Pre-apply planeSize before `centerOnLatLon`.
3. **Mesh transform lost** — `_updateSnapshotResolution` preserves position/scale/rotation.
4. **Planar latitude drift** — Removed `Math.round` in `_getCurrentCenter`.
5. **Mesh scale not updated** — Exposed `APP.updateDEMTrackingPosition`, called from dropdown.
6. **Globe always 1024 quality** — `_computeOptimalSnapshotSize` now uses `_computeGlobePlaneSize`.
7. **Globe corrupted planeMesh** — Save/restore mesh+geometry in `_loadGlobeTiles`.
8. **Globe zoom unbounded** — Capped at `getBestGlobeZoom()`, `_computeGlobePlaneSize` uses mosaic size.
9. **Globe texture clobbered** — Only sync to sphereMaterial when `!_globeDisplacementTexture`.
10. **Cached globe size wrong** — `setProjection` uses stored `_globePlaneSize`.
11. **Per-vertex color bottleneck** — Sphere fragment shader now samples displacement texture per-fragment for pixel-resolution color mapping. Contours also computed per-fragment.
12. **Texture seam at ±180°** — Removed `fract()` from vertex shader longitude shift; `RepeatWrapping` handles wrapping seamlessly per-fragment.
13. **Globe zoom changes ignored** — `setZoomForProjection` now respects dropdown level (capped at best zoom). Pending-reload support prevents lost zoom changes during async loads.

### Architecture: planar zoom change
```
Dropdown → setZoomForProjection(N)
  → _getCurrentCenter() (exact, no drift)
  → Pre-apply optimal planeSize via _updateSnapshotResolution
  → centerOnLatLon(lat, lon, N) → renderTiles()
  → APP.updateDEMTrackingPosition() recomputes mesh scale/position
```

### Architecture: spherical globe
```
Dropdown → setZoomForProjection(N)
  → Cap N to getBestGlobeZoom() = floor(log2(maxTextureSize / tileSize))
  → If already at this zoom, no-op; else dispose + _loadGlobeTiles()
  → Saves all planar state (including planeMesh/geometry)
  → Renders globe tiles at capped zoom into globePlaneSize texture
  → Captures as _globeDisplacementTexture, restores planar state
  → Pending-reload: if called during load, queues and retries after

First switch: _globeZoom null → uses getBestGlobeZoom() as default
```

### Globe rendering pipeline
- **Texture**: `_computeGlobePlaneSize(zoom)` = `min(tileSize * 2^zoom, maxTextureSize)`
- **Color**: Per-fragment sampling of displacement texture → full texture resolution
- **Displacement**: Per-vertex, tessellation user-selectable (levels 1–10, default 3 = 256×128)
- **Normals/lighting**: Per-vertex displaced normals, per-fragment Gouraud
- **Contours**: Per-fragment with texture neighbor gradient (sharp lines)
- **NaN handling**: Fragment shader detects NaN (`x != x`), falls back to flat surface
- **Seam-free**: No `fract()` on longitude; `RepeatWrapping` handles wrap per-fragment
- **Cache buster**: DEMTileRenderer `?v=34`, ControlPanel `?v=3`

## Sphere Tessellation Control — DONE (session 2026-03-05)

### What was added
A "Sphere Detail" dropdown in the Projection folder of ControlPanel, allowing users to select sphere mesh tessellation levels 1–10. Higher levels produce smoother displacement at the cost of GPU memory and draw performance.

### Tessellation levels
| Level | Segments (W×H) | ~Vertices | Status |
|-------|----------------|-----------|--------|
| 1 | 64×32 | 2K | OK |
| 2 | 128×64 | 8K | OK |
| 3 | 256×128 | 33K | OK (default) |
| 4 | 512×256 | 131K | OK |
| 5 | 1024×512 | 524K | OK |
| 6 | 2048×1024 | 2.1M | OK |
| 7 | 4096×2048 | 8.4M | Firefox WebGL context lost |
| 8 | 8192×4096 | 33.6M | Chrome WebGL context lost |
| 9 | 16384×8192 | 134M | — |
| 10 | 32768×16384 | 537M | — |

### Files modified
- **`DEMTileRenderer.js`**: Added `TESSELLATION_LEVELS` static map, `_sphereTessellation` field, `setSphereTessellation(level)` method. Modified `_createSphericalGeometry()` to use current level.
- **`prism-app.html`**: Added "Sphere Detail" dropdown in Projection folder.

### Key method
- **`setSphereTessellation(level)`** — Clamps level 1–10, creates new `SphereGeometry`, swaps onto `sphereMesh`, disposes old geometry.

## Geographic Clipping — DONE (session 2026-03-06)

### What was added
Geographic clipping (East/West/South/North/Top/Bottom) extended from volume-only to all renderers. Shared UI folder visible for all layers with per-layer enable/disable checkbox.

### Files modified
- **`DEMTileRenderer.js`**: Added `setGeoClipping(geo)`, `setGeoClippingEnabled(enabled)`, `_geoClippingEnabled` field. Added `clippingValues[6]` uniform to both planar and spherical materials. Fragment shaders discard fragments outside clip bounds.
- **`prism-app.html`**: Added `APP.clipping.userWest/East/South/North` (absolute geographic, decoupled from volume viewport). Header checkbox on Geographic Clipping folder. Per-layer enable flags (`enableVolume`, `enableGEBCO`, `enableVGG`, `enableCoastlines`). `ACTIVE_DATASET_CHANGED` syncs checkbox state.
- **`ControlPanel.js`**: Added `setHeaderCheckbox(checked, onChange)` and `setHeaderCheckboxValue(checked)` to ControlFolder. Geographic Clipping folder always visible (not hidden by aptitudes). Fixed dropdown z-index (`overflow: visible` on open folders). Renamed projection dropdown from 'Mode' to 'Projection' (fixed name collision with Lasso Tool 'Mode').
- **`Dataset.js`**: Added `Spherical` to `DEM_TILED` projections, set `supportsClipping: true`.

### Key architecture
- **Volume clipping**: Viewport-relative normalized values `APP.clipping.values[0..5]` — computed from geographic degrees relative to current planar viewport or global extents in spherical.
- **DEM clipping**: Absolute geographic degrees via `setGeoClipping({west, east, south, north})` — each material converts to its own UV space internally.
- **Planar DEM UV**: `y=0` south, `y=1` north (Y-flipped from mosaic). Conversion uses mosaic pixel coordinates → normalized within planeSize.
- **Spherical DEM UV**: Three.js SphereGeometry `uv.y=1` north, `uv.y=0` south. Clipping maps lat to `(lat+90)/180`, lon to `(lon+180)/360`.
- **Per-layer enable**: `APP.clipping.enableGEBCO` etc. Header checkbox syncs to active dataset. Unchecked → `setGeoClippingEnabled(false)` resets to `[0,0,0,1,1,1]` (no clip).

### Bugs fixed
1. **Lasso 'Mode' dropdown collision** — Both projection and lasso had dropdown named 'Mode'. Flat `controls` Map caused overwrites. Fixed by renaming to 'Projection'.
2. **DEM N/S inverted, E/W misaligned** — Volume viewport-relative values don't work for DEM. Created `setGeoClipping()` with proper coordinate conversion.
3. **GEBCO invisible after clipping** — `updateClippingUniforms` was passing volume viewport bounds to DEM. Fixed by tracking `userWest/East/South/North` separately (default full globe).
4. **Spherical clipping at wrong latitude** — `setGeoClipping` used colatitude `(90-lat)/180` (north=0) but Three.js SphereGeometry has `uv.y=1` at north. Fixed to `(lat+90)/180`.
5. **Spherical longitude offset** — Fragment shader had `fract(vUv.x - 0.25)` which incorrectly undid alignment. Fixed to `fract(vUv.x)`.
6. **Geographic Clipping hidden for non-volume layers** — `updateForDataset` hid folder when `aptitudes.supportsClipping` was false. Removed; folder always visible.
7. **Dropdown popups clipped by folder overflow** — `.prism-folder-content` had `overflow: hidden` even when open. Added `overflow: visible` to `.open` state.
8. **Camera zoom locked** — `controls.minDistance = 1.2` prevented entering volume/globe. Reset to 0.
9. **'Spherical' missing from GEBCO dropdown** — `DEM_TILED` aptitudes only listed 'Planar'. Added 'Spherical'.

### Three.js SphereGeometry UV convention (IMPORTANT)
```
uv.x = ix / widthSegments                    (0→1 around sphere)
uv.y = 1 - (iy / heightSegments)             (1 at NORTH pole, 0 at SOUTH pole)
Vertex at uv.x=0: position = (-radius, 0, 0)  (−X axis at equator)
+0.25 shift: sphereUV.x = uv.x + 0.25 → (lon+180)/360 convention
```

### TODO: Lasso Tool for DEM meshes
Extend the Lasso Tool (currently volume-only) to work with DEM meshes (GEBCO, VGG). Requires:
- Set `supportsLasso: true` in `DEM_TILED` aptitudes
- Adapt `LassoTool` to target DEM plane/sphere meshes (not just volume mesh)
- Implement SDF clipping or equivalent for DEM shader materials
- Handle both planar and spherical DEM projections

## Mobile Compatibility Fix — DONE (session 2026-03-11)

### Problem
Volume renderer shader failed on mobile GPUs (Samsung S20) with "too many uniforms" error. Mobile GPUs typically support only 256 uniform vectors (1024 components), while `sdfClipVertices[256]` alone consumed 768 components.

### Fix
- Added mobile detection in `VolumeRenderer.createMaterials()`: `_sdfMaxVertices = isMobile ? 32 : 256`
- SDF clip vertex array size is now dynamic: `sdfClipVertices[${this._sdfMaxVertices}]`
- Vertex copy loop and count uniform capped to `_sdfMaxVertices`
- Lasso tool still works on mobile with up to 32 vertices (sufficient for freehand selection)

### Files modified
- **`VolumeRenderer.js`**: Dynamic `_sdfMaxVertices` based on user agent, shader template uses interpolated size
- **`prism-app.html`**: Added mobile console overlay (shows on mobile only, toggle button bottom-right)

### Mobile debug console
On mobile devices, a "Console" button appears bottom-right. Tapping it shows a scrollable overlay with all console.log/warn/error output plus unhandled exceptions. Only loads on mobile user agents.

## DEM Viewport Navigation Sync — DONE (sessions 2026-03-11, 2026-03-12)

### Problem
DEM tiles (GEBCO/VGG) stayed static when navigating with arrow keys and +/- zoom in planar mode. Volume and coastlines moved together but DEM was left behind. After initial fix, DEM moved but was "one step late" — visually lagging behind coastlines during panning, snapping to correct position when navigation stopped.

### Root cause (initial)
`recreateTexture()` (called on every arrow key / zoom) updated volume, coastlines, and mesh scale but never called `updateDEMTrackingPosition()`.

### Root cause (lockstep lag)
DEM tiles render asynchronously (debounced 16ms + async tile fetch/composite ~80ms), while volume and coastlines update synchronously. During the async gap, the DEM texture shows old data while coastlines already show new data.

### Fix
- Added `updateDEMTrackingPosition()` call in `recreateTexture()`
- Removed 0.1-degree re-center threshold — DEM re-centers on any viewport change
- **Offset delta compensation**: Track `_renderedOffset` (offset at last completed tile render) vs current offset. Shift mesh position by the pixel delta converted to world units during the async gap. `onTilesRendered` callback resets position to (0, y, 0) when tiles complete.
- **VGG null-guard**: `_renderedOffset` initialized to `null` (not `{0,0}`). `getOffsetDelta()` returns `{0,0}` when null. Prevents VGG position flyaway when tiles fail (lz4 decompression error).
- **Sign fix**: Position Z compensation uses `posZ = delta.dy * factor` (NO negation), matching X formula `posX = delta.dx * factor`. The negation was incorrect — the plane rotation is already accounted for by scale factors.

### Position compensation formula
```
// In updateDEMTrackingPosition(), for each DEM renderer:
delta = dem.getOffsetDelta()  // {dx, dy} in mosaic pixels
posX = delta.dx * (demScaleX / planeSize)  // world units
posZ = delta.dy * (demScaleZ / planeSize)  // world units (NO negation)
mesh.position.set(posX, yOffset, posZ)

// After tiles render (onTilesRendered callback):
mesh.position.set(0, yOffset, 0)  // reset compensation
```

### Files modified
- **`prism-app.html`**: `recreateTexture()` calls `updateDEMTrackingPosition()`, position delta compensation in GEBCO+VGG blocks, `onDEMTilesRendered` callback, VGG rendered viewport range logic removed
- **`DEMTileRenderer.js`**: Added `_renderedOffset` (null-initialized), `getOffsetDelta()`, `setViewportRange()`, `onTilesRendered` callback at end of `_renderTilesInternal()`

### Bugs fixed in this feature
1. **DEM static during navigation** — Added `updateDEMTrackingPosition()` in `recreateTexture()`
2. **Left/right lockstep lag** — Offset delta position compensation
3. **Up/down lockstep lag** — Removed incorrect sign negation on posZ
4. **VGG position flyaway** — `_renderedOffset` null-guard (VGG tiles fail with lz4 error)
5. **VGG scale mismatch on zoom** — Removed broken `renderedViewportRange` logic, use `viewportLonRange`/`viewportLatRange` directly
6. **Cache buster**: DEMTileRenderer `?v=34`

### Known remaining
- **Zoom lockstep**: Minor lag when zooming in/out (+/- keys) — DEM scale updates immediately but tile content doesn't change until re-render. No position compensation for zoom (scale-only change). Acceptable since zoom doesn't shift the center.
- **lz4Worker errors**: VGG tile decompression occasionally fails (`offset to copy not contained`). Doesn't break rendering but VGG tiles may be incomplete.

## PRISM Website — DONE (session 2026-03-11)

### What was built
Marketing/product website for CIESM PRISM at `C:\xampp\htdocs\prism_web\` using Astro 6.

### Pages
- **Home** (`/`) — Hero with Three.js wireframe globe, 6 feature cards, showcase stats, CTA
- **About** (`/about`) — CIESM mission, PRISM rationale, open source, technical foundation
- **Features** (`/features`) — 4 detailed feature sections with alternating layout
- **Download** (`/download`) — Source code + online launch, system requirements table
- **Learn** (`/learn`) — Documentation grid (13 topics in 4 categories)
- **Tutorials** (`/tutorials`) — 9 tutorials across 3 difficulty levels
- **Try Prism** (`/try`) — Full PRISM app embedded via iframe with slim nav bar

### Tech stack
- Astro 6 (static output)
- Three.js for hero globe animation
- Custom CSS (PRISM dark navy `#0c0c1d` + cyan `#4fc3f7` palette)
- Vite proxy to XAMPP for `/prism/*` in dev mode
- Play font, scroll-reveal animations, responsive with mobile hamburger

### Dev server
```bash
cd C:\xampp\htdocs\prism_web
npx astro dev --port 4321 --host  # LAN accessible
```
Requires XAMPP Apache running for the Try Prism iframe proxy.

### Deployment target
- Production: prism.ciesm.org (Rocky Linux 9, Node.js 22 installed)
- Static build: `npx astro build` → `dist/`
- Will need nginx reverse proxy or static file serving

### TODO: Website
- Add registration/auth layer (Astro SSR + Auth.js)
- Replace placeholder visuals with actual PRISM screenshots
- Write actual tutorial and documentation content
- Deploy to prism.ciesm.org

### TODO: Data Import Formats (suspended, planned)
Priority order for future implementation:
1. **NetCDF** (`.nc`) — `netcdfjs` library, lingua franca for ocean/climate data
2. **NRRD** (`.nrrd`) — Simple header + raw array, ~200 lines to implement
3. **Shapefile** (`.shp`) — `shapefile.js`, GIS vector overlays
4. **GeoPackage** (`.gpkg`) — `@ngageoint/geopackage`, SQLite-based GIS container
5. **Public APIs** — EMODNET (WMS/WCS), NOAA NCEI (ERDDAP), Copernicus Marine

## DEM Elevation Exaggeration — DONE (session 2026-03-14)

### What was added
Independent elevation exaggeration sliders for each DEM layer (GEBCO and VGG). A "DEM Elevation" folder in Visualization Controls shows an "Exaggeration" slider (0.1x–50x) that applies to the currently active DEM dataset.

### Files modified
- **`DEMTileRenderer.js`**: Added `_elevationExaggeration`, `_baseRescaleY`, `_baseSphericalRescaleY` fields. Added `setElevationExaggeration(mult)` method that multiplies base rescaleY values.
- **`prism-app.html`**: Added "DEM Elevation" folder with slider. `ACTIVE_DATASET_CHANGED` handler shows/hides folder and syncs slider value per dataset. Base rescaleY values set after metadata load: GEBCO `_baseRescaleY=0.005`, `_baseSphericalRescaleY=0.000005`.

### Key method
- **`setElevationExaggeration(mult)`** — Stores multiplier, applies `_baseRescaleY * mult` to `settings.rescaleY` and updates `planeMaterial`/`sphereMaterial` uniforms.

## DEM Auto-Zoom Coverage — DONE (session 2026-03-14)

### What was added
DEM tiles now auto-adjust zoom level when zooming out to ensure full viewport coverage. Previously, zooming out left a small DEM square not covering the full visible area.

### Files modified
- **`DEMTileRenderer.js`**: Added `getMaxZoomForCoverage(lonRange)` method that finds the highest zoom where planeSize/mosaicSize coverage ≥ viewport longitude range.
- **`prism-app.html`**: Added `autoAdjustDEMZoom(dem, viewportLonRange)` helper called in `updateDEMTrackingPosition()`. Tracks `_userZoom` per renderer (set by Data Resolution dropdown). Auto-lowers zoom for coverage while preserving user's preferred zoom for restoration when zooming back in.

### Architecture
```
updateDEMTrackingPosition() → autoAdjustDEMZoom(dem, viewportLonRange)
  → dem.getMaxZoomForCoverage(lonRange) → finds max zoom where coverage ≥ lonRange
  → effectiveZoom = min(_userZoom, maxZoomForCoverage)
  → if different from current zoom → dem.setZoomForProjection(effectiveZoom)
```

## Gradient Editor Resize & Drag — DONE (session 2026-03-14)

### What was added
The grapick gradient color editor is now 2x wider (60vw), draggable by title bar, and resizable from all 4 edges and 4 corners. The gradient ramp stretches vertically when the container is resized, and color stop handles are perfectly vertically centered inside the ramp.

### Files modified
- **`prism-app.html`**: CSS and HTML changes for gradient editor.

### CSS architecture
- `#gradient-editor-container`: `display: flex; flex-direction: column` — title + editor stack vertically, editor grows with container
- `#gradient-editor`: `flex: 1; min-height: 30px` — fills remaining height after title
- `.grp-wrapper`: Absolutely positioned (`top/left/right/bottom: 0`) to fill the editor — overrides grapick's inline `height: 30px`
- `.grp-handler`: `top: 50%; transform: translateY(-50%)` — perfectly centered regardless of ramp height
- `.temp-label`: `bottom: -18px` instead of fixed `top: 32px` — labels stay below ramp at any height
- 8 invisible resize hotspot `<div>`s for edges (n/s/e/w) and corners (nw/ne/sw/se)
- `initGradientEditorDrag()` handles both drag (title bar mousedown) and resize (edge/corner mousedown) with unified mousemove/mouseup

### Cache buster
- DEMTileRenderer `?v=34` (bumped from 33)

## Dockable Panel System — DONE (session 2026-03-14)

### What was added
A full docking panel system allowing any panel to be dragged, resized (8-direction), minimized, and docked to any of the 4 screen edges. When docked, the 3D renderer canvas auto-resizes. Multiple panels on the same edge stack naturally.

### New files
- **`src/ui/DockManager.js`** — Central coordinator: dock zone detection, panel registry, canvas-container inset recalculation, dock preview overlay
- **`src/ui/mixins/DockablePanelMixin.js`** — Reusable mixin adding drag/resize/minimize/dock behavior to any panel via `applyDockableBehavior(panel, dockManager)`

### Files modified
- **`ControlPanel.js`** — Added dockable interface (`panelId`, `panelElement`, `headerElement`, `dockWidth`, etc.), made header a draggable title bar
- **`OutlinerPanel.js`** — Replaced custom drag/minimize with dockable interface, removed jQuery UI resize dependency
- **`prism-app.html`** — Removed hardcoded `right: 300px` on canvas-container, imports DockManager + mixin, `initDockManager()` wires both panels, ControlPanel docks right by default

### Dockable panel interface
Any panel can be made dockable by exposing:
```js
{
    panelId: string,          // unique ID
    panelElement: HTMLElement, // root panel div
    headerElement: HTMLElement,// drag handle / title bar
    dockWidth: number,        // preferred width when docked left/right
    dockHeight: number,       // preferred height when docked top/bottom
    minWidth: number,
    minHeight: number
}
```
Then call:
```js
dockManager.registerPanel(panel);
applyDockableBehavior(panel, dockManager);
dockManager.dockPanel(panel, 'right'); // optional: dock by default
```

### Dock behavior
- **Drag** title bar near screen edge (40px proximity) → translucent blue preview → release to dock
- **Undock** by dragging title bar away from docked position
- **Double-click** title bar to toggle dock/float
- **Minimize** via `−` button or when docked
- **Resize** all 8 directions when floating; only outward edge when docked (canvas adjusts)
- **Stacking**: left/right panels stack by width; top/bottom by height
- **Canvas resize**: DockManager sets `top/left/right/bottom` CSS on `#canvas-container`, `onWindowResize()` reads dimensions automatically

### Layout algorithm
```
recalculateLayout():
  insets = { top: 28 (menu), left: 0, right: 0, bottom: 24 (status bar) }
  for each edge: sum docked panel widths/heights → update insets
  canvas-container.style = insets
  onWindowResize()
```

### Panel header convention
All panel headers must use identical styling for consistency:
- `padding: 12px 15px`, `font-size: 14px`, `font-weight: normal`
- `color: #4fc3f7`, `line-height: 1`, `letter-spacing: 1px`
- `background: rgba(30, 30, 50, 0.8)`, `cursor: move`, `user-select: none`
- Buttons: `font-size: 14px`, `line-height: 1`

## Control Schema System — DONE (session 2026-03-14)

### What was added
`Dataset.getControlSchema()` returns an array of control definitions that describe all UI controls for a dataset type. This enables ControlPanel to auto-generate its UI from data-driven schemas instead of hard-coded controls.

### Schema format
Each control definition:
```js
{
    id: string,       // unique key, e.g. 'threshold_min'
    label: string,    // display label
    type: string,     // 'slider' | 'checkbox' | 'dropdown' | 'colorRamp' | 'dateRange' | 'vec2Slider'
    group: string,    // folder name in UI
    valueKey: string, // dot-notation path into dataset (e.g. 'visualization.thresholdMin')
    options: object,  // type-specific config (min/max/step/unit for slider, choices for dropdown)
    lockable: boolean,// can be synced across datasets
    default: any      // default value
}
```

### DataSpec schemas (per-dataset only — global controls removed)
- **VOLUMETRIC_3D**: 10 controls — render mode, interpolation, thresholds (min/max), threshold to material, opacity, lighting, ray steps, trilinear, color ramp
- **DEM_TILED**: 4 controls — render mode, opacity, elevation exaggeration, color ramp
- **TRACKING_DATA**: 3 controls — render mode, opacity, time range (dateRange)
- **COASTLINES**: 1 control — opacity

Global controls (projection, data resolution, sphere detail, geographic clipping, lasso tool) remain hard-coded in `initControlPanel()` and are always visible regardless of active dataset.

### Static inference method
`Dataset.inferControlSchema(metadata)` takes arbitrary netCDF/ERDDAP metadata and returns a best-effort schema. Heuristics:
- `degrees_north`/`degrees_east` units → vec2Slider in Geographic Clipping
- `depth`/`elevation`/`m`/`km` → vec2Slider in Geographic Clipping
- `seconds since`/time variables → dateRange in Timeline
- 3D dimensions (depth/level) → adds projection dropdown
- Other data variables → threshold slider with auto-inferred step

### Files modified
- **`Dataset.js`**: `getControlSchema()`, `static inferControlSchema(metadata)`, `static _inferStep(min, max)`
- **`prism-app.html`**: `testControlSchema()` function, bridge functions, schema-driven `ACTIVE_DATASET_CHANGED` handler

## Schema-Driven Control Factory — DONE (session 2026-03-14)

### What was added
`ControlFactory.js` reads `Dataset.getControlSchema()` and auto-generates ControlPanel folders/widgets for per-dataset controls. Bridges connect control value changes to app-specific logic.

### Architecture: Global vs Per-Dataset Controls
- **Global controls** (always visible, hard-coded in `initControlPanel()`):
  - View: Camera preset, Orthographic toggle
  - Projection: Projection dropdown, Data Resolution, Sphere Detail
  - Display: Show Volume, Show Coastlines
  - Geographic Clipping: Shared folder with per-layer enable checkboxes
  - Lasso Tool
- **Per-dataset controls** (schema-driven, rebuilt on dataset switch via ControlFactory):
  - Rendering: render mode, interpolation, thresholds, opacity, lighting, ray steps, trilinear
  - DEM Elevation: exaggeration
  - Appearance: color ramp
  - Timeline: date range (tracking data)

### New files
- **`src/ui/components/ControlFactory.js`** — Schema-to-UI factory with type handlers for slider, checkbox, dropdown, colorRamp, dateRange, vec2Slider
- **`src/ui/panels/ERDDAPConnectorPanel.js`** — Dockable ERDDAP server browser (connect, browse, inspect variables, import)
- **`src/data/loaders/ERDDAPLoader.js`** — ERDDAP API client (fetchCatalog, fetchDatasetInfo)

### Files modified
- **`ControlPanel.js`** (`?v=4`): Added `datasetContentElement` div, `addDatasetFolder()`, `addVec2Slider()` methods
- **`Dataset.js`**: Schemas trimmed — removed projection, data_resolution, clip_lon, clip_lat, clip_depth (these are global controls). Added `interpolation` dropdown and `threshold_to_material` checkbox to VOLUMETRIC_3D.
- **`MenuBar.js`**: Added "Connect to ERDDAP..." menu item under File
- **`prism-app.html`**: Bridge functions (`createDEMBridge`, `createVolumeBridge`, `createTrackingBridge`, `createCoastlineBridge`, `createBridgeForDataset`), `syncGlobalControls()`, schema-driven `ACTIVE_DATASET_CHANGED` handler, ERDDAP panel init, removed hard-coded Volume folder and DEM Elevation folder

### Bridge pattern
```js
function createBridgeForDataset(dataset) {
    switch (dataset.dataSpec) {
        case DataSpec.VOLUMETRIC_3D: return createVolumeBridge(dataset.id);
        case DataSpec.DEM_TILED:     return createDEMBridge(dataset.id);
        case DataSpec.TRACKING_DATA: return createTrackingBridge(dataset.id);
        case DataSpec.COASTLINES:    return createCoastlineBridge(dataset.id);
    }
}
// Bridge: { applyValue(controlId, value) { switch(controlId) { ... } } }
```

### ACTIVE_DATASET_CHANGED flow
```
Outliner selection → ACTIVE_DATASET_CHANGED event
  → controlFactory.clearSchemaFolders()
  → schema = dataset.getControlSchema()
  → bridge = createBridgeForDataset(dataset)
  → controlFactory.buildFromSchema(schema, dataset, bridge)
  → syncGlobalControls(dataset) — projection dropdown, clipping checkbox, gradient editor
```

### ERDDAP Connector
- Dockable panel: File → "Connect to ERDDAP..."
- Server presets: NOAA CoastWatch, NOAA IOOS, EMODNET Physics, Copernicus Marine
- Flow: Connect → Browse catalog → Select dataset → Inspect variables → Import
- Import creates a Dataset with `inferControlSchema()`, adds to ProjectManager
- Controls auto-generate via ControlFactory on dataset selection

### Cache buster
- ControlPanel `?v=4` (bumped from 3)

## Outliner Redesign — Flat Root Folders — DONE (session 2026-03-17)

### What changed
Outliner tree restructured from nested category grouping (`DEMs > GEBCO`, `Volumetric > UU-P07`, etc.) to **flat root-level folders** — one per dataset. Each dataset is its own expandable folder at root level, with no project root or category wrappers.

### Structure
Each root folder shows: `[expand arrow] [signaletic icon] DatasetName [eye toggle]`
- Expand reveals metadata children (Info, Source, Grid, Depth, Unit, Projection) as italic dimmer text
- Tracking datasets additionally show country/individual hierarchy below metadata

### Icons by dataset type
| DataSpec | Icon | Color | CSS Class |
|----------|------|-------|-----------|
| COASTLINES | ⌇ | #ffcc80 (orange) | `dataspec-coastlines` |
| DEM_TILED | ☰ | #00d4ff (cyan) | `dataspec-dem-tiled` |
| TRACKING_DATA | ✈ | #ff9f43 (orange) | `dataspec-tracking` |
| VOLUMETRIC_3D | ▦ | #81d4fa (blue) | `dataspec-volumetric` |

### Sort order
Coastlines (0), DEM (1), Tracking (2), Volumetric (3), Overlay (4), then alphabetical within type.

### Key CSS fix
Fancytree uses `fancytree-custom-icon` class (not `fancytree-icon`) when the `icon` callback returns a string. All `::before` CSS selectors updated to use bare class names (e.g., `#outliner-tree .dataspec-coastlines::before`).

### Font sizes (session 2026-03-17b)
Dataset titles: 14px, signaletic icons: 14px, expander arrows: 12px, metadata text: 12px (italic), visibility toggles: 12px.

### Files modified
- **`OutlinerPanel.js`** (`?v=5`): Rewrote `_buildTreeData()` (flat sorted list), added `_buildMetadataChildren()`, renamed `_buildTrackingHierarchy` → `_buildTrackingChildren`, updated `icon`/`activate`/`renderNode`/`dnd5` callbacks, fixed CSS selectors for `fancytree-custom-icon`, removed category/project-root logic, increased font sizes +2px
- **`prism-app.html`**: Cache buster bump

## TODO: Create → Spin-off Pipeline (planned)

### Concept
The "Create → Spin-off" function generates a standalone HTML copy of the current PRISM project state, with user-selected features included/excluded.

### Architecture
1. **Dialog panel** (Create → Spin-off menu item) exposes ALL current scene settings as a live-editable control panel:
   - Every dataset with its current visibility, opacity, color ramp, thresholds, projection settings
   - Every active control (sliders, dropdowns, checkboxes) mirrored from the current Visualization Controls
   - Camera position, lighting, geographic clipping bounds
   - Timeline settings (duration, speed, current progress)
   - All loaded datasets with their sources, metadata, hierarchies

2. **Checkbox per setting**: Each control/setting has a checkbox. Unchecked = greyed out = excluded from the spin-off output. The user can fine-tune exactly which features to include.

3. **Live preview**: Settings in the spin-off dialog are **mirrored with the actual scene** in real-time. Adjusting a slider in the dialog immediately updates the 3D view, letting the user visually verify the spin-off configuration before generating.

4. **Output**: Generates a standalone HTML file (like `Yelkouan_Tracking.html`) that:
   - Uses PRISM modules via relative import paths
   - Contains only the checked datasets, renderers, and controls
   - Preserves exact state (colors, thresholds, camera position, etc.)
   - Includes simplified menu (File + About) with customizable About text
   - Supports XLSX import for tracking datasets

5. **History stack as tutorial**: Optionally include the undo/redo history stack in the spin-off, which could serve as an interactive PRISM tutorial — replaying the sequence of user actions that built the current visualization.

### Implementation approach
- Proof-of-concept: the manual `Yelkouan_Tracking.html` spin-off serves as the template
- The generator would serialize the current `APP` state + selected controls into an HTML template
- Use the existing `Dataset.getControlSchema()` to enumerate all controls per dataset
- Use `ProjectManager.getAllDatasets()` + `getVisualizationAptitudes()` for feature discovery
- The spin-off dialog could reuse `ControlFactory` to render the settings panel

### First manual spin-off (reference implementation)
- Location: `programs/HMS/Yelkouan_Shearwater/Yelkouan_Tracking.html`
- 2307 lines, standalone, reuses all PRISM modules
- GEBCO DEM + Coastlines + Yelkouan Tracking, gradient editor, timeline, XLSX import
- Created for Dr. Loriane Mendez (Head of CIESM HMS Program)

## Opacity Sliders Fix — DONE (session 2026-03-17)

### Problem
Opacity sliders had no effect for DEM, Tracking, and Volume (spherical mode) datasets.

### Root causes & fixes
| Renderer | Issue | Fix |
|----------|-------|-----|
| DEM (GEBCO/VGG) | No `setOpacity()` method existed | Added `setOpacity(value)` updating `settings.opacity` + both `planeMaterial`/`sphereMaterial` uniforms |
| Tracking | Bridge just logged, no action | Added `setOpacity(value)` setting opacity on all line/dot materials + marker element CSS opacity |
| Volume spherical | No `opacity` uniform in spherical material/shader | Added uniform to material, `uniform float opacity` to shader, applied to ISO (`vec4(samp.rgb, opacity)`) and MIP (`accColor.a * opacity`) outputs |
| Coastlines | Already worked | No change needed |

### Files modified
- **`DEMTileRenderer.js`** (`?v=36`): Added `setOpacity()` method
- **`TrackingRenderer.js`** (`?v=7`): Added `setOpacity()` method
- **`VolumeRenderer.js`** (`?v=16`): Added `opacity` uniform to spherical material, declared in shader, applied to both ISO/MIP output paths
- **`ControlBridges.js`** (`?v=2`): Connected DEM/tracking opacity to new methods, volume bridge now sets both planar and spherical materials

## Tracking Spherical Projection — DONE (session 2026-03-17)

### What was added
TrackingRenderer now supports spherical projection. Bird trajectories are properly projected onto the globe surface instead of staying flat.

### Implementation
- Added `projection` property (`'planar'` / `'spherical'`) and `setProjection(mode)` method
- `_latLonToScene()` branches on projection mode:
  - **Planar**: viewport-relative [0,1] → scene scale (existing)
  - **Spherical**: `x = R·cos(lat)·sin(lon)`, `y = R·sin(lat)`, `z = R·cos(lat)·cos(lon)` at `R = 1.015`
- Radius 1.015 is slightly above coastlines (1.01) to avoid z-fighting
- Projection dropdown in `prism-app.html` now calls `APP.trackingRenderer.setProjection(mode)`

### Files modified
- **`TrackingRenderer.js`** (`?v=6`): Added `SPHERICAL_TRACKING_RADIUS = 1.015`, `projection` field, `setProjection()`, spherical branch in `_latLonToScene()`
- **`prism-app.html`**: Added tracking to projection dropdown handler

## Tracking Point Hover Tooltip — DONE (session 2026-03-17)

### What was added
Hovering over any tracking position dot displays a floating tooltip showing all CSV record fields for that specific GPS point. The tooltip follows the cursor, repositions to stay within the viewport, and disappears on mouseout or updates when hovering a different point.

### Implementation
- **Raycaster** on `mousemove` against visible `THREE.Points` objects, throttled at 50ms (20Hz)
- **Adaptive threshold**: `raycaster.params.Points.threshold = 0.004 * cameraDistance` scales pick radius with zoom
- **Index mapping**: `intersection.index` maps directly to `individual.records[index]` (sequential fill in `_updatePositionDots`)
- **DOM tooltip**: `#tracking-tooltip` div with `position: fixed`, `pointer-events: none`, `z-index: 10000`
- **Content**: Dataset name, device ID (in track color), datetime, lat, lon, alt, speed, direction
- **Skip conditions**: lasso tool active, tracking not visible, no visible dots

### Files modified
- **`prism-app.html`**: Added `#tracking-tooltip` HTML element, `initTrackingTooltip()` function with raycaster/mousemove/tooltip logic, wired after `initTrackingRenderer()`

### Architecture note
The tooltip is a plain DOM element (not CSS2DObject) because it must follow the mouse cursor, not a 3D world position. The CSS2DRenderer already has `pointer-events: none` so it cannot interfere.

## Tracking Animation Ghost Points Fix — DONE (session 2026-03-17)

### Problem
During tracking animation playback, a "cloud of points" appeared at the upper-left corner of the screen (screen origin 0,0). Points seemed to be "shot from a canon" before reaching their correct positions. The cloud was only visible during active playback, not when paused.

### Root causes
1. **CSS transition on markers** — `transition: transform 0.1s linear` caused animated slide from (0,0,0) to target position
2. **Zero-initialized buffers** — `Float32Array` defaults to 0; `computeBoundingSphere()` includes all positions (not just drawRange), causing bounding sphere to extend to world origin
3. **All 96 individuals started simultaneously** — at any progress > 0, every bird showed its first point immediately, creating a burst of 96 markers in one frame
4. **CSS2DObject race condition** — TimelineAnimator runs in its own `requestAnimationFrame` loop; marker `visible=true` could be set between render frames, causing brief flash at previous DOM position (0,0) before CSS2DRenderer updates the transform

### Fixes applied
- **Removed CSS transition** from marker elements — instant positioning
- **Pre-filled all position buffers** with first record's geographic coordinates at creation time — no zeros in buffer, `computeBoundingSphere()` always covers valid positions
- **Pre-positioned CSS2D markers** at first record location on creation — even if race condition occurs, marker appears at correct geographic position
- **Progress=0 shows nothing** — `targetPoints = 0` when `currentProgress <= 0`; markers/dots explicitly hidden via else branch
- **Staggered individual reveal** — `newStartBudget = drawSmoothing` (5); only 5 new individuals can transition from 0→1 visible points per frame; others deferred to next frame
- Cache buster: `TrackingRenderer.js?v=5`

### Key architectural decision
Buffer pre-fill uses `_latLonToScene()` with the first record's lat/lon at creation time. Since viewport may not be set yet, the initial positions use the default viewport (full world). When `updatePositions()` is called after viewport sync, all positions are recalculated correctly. The pre-fill only prevents (0,0,0) artifacts — actual rendering uses live viewport-relative positions.

## Outliner Sub-Dataset Visibility Toggles — DONE (session 2026-03-16)

### What was added
Eye toggle icons on **country** and **individual** nodes in the Outliner panel, enabling per-country or per-individual trajectory visibility control for tracking datasets.

### Bugs fixed during implementation
1. **Fancytree never initialized** — `DATASET_ADDED` events during app startup called `_refreshTree()` → `_createFallbackTree()`, populating `treeElement.children`. The `show()` guard `!this.treeElement.children.length` then skipped `_initFancytree()` permanently. Fix: always try init if `this.fancytree` is null, clear fallback content first.
2. **`clickFolderMode: 4` (wrong)** — Mode 4 = "expand on double-click only." Changed to mode 3 = "activate and expand on single click."
3. **Tracking hierarchy stored in wrong property** — `prism-app.html` stored hierarchy in `dataMetadata.hierarchy` but OutlinerPanel reads `trackingMetadata.hierarchy`. Moved to correct property with proper format (object keyed by country, not transformed array).
4. **Expander/icon collapse in flex layout** — `.fancytree-expander` and `.fancytree-icon` lacked `flex-shrink: 0` and `min-width`, causing them to collapse to 0 size inside the `display: flex` node container.

### Files modified
- **`OutlinerPanel.js`**: Extended `renderNode` for country/individual eye toggles; added `_toggleCountryVisibility()` and `_toggleIndividualVisibility()` methods; fixed Fancytree init, clickFolderMode, CSS flex issues
- **`prism-app.html`**: Fixed tracking dataset creation to store hierarchy in `trackingMetadata.hierarchy` (not `dataMetadata.hierarchy`) with raw `getHierarchy()` format

### Architecture: sub-dataset visibility
```
Country eye click → _toggleCountryVisibility(datasetId, country)
  → dataLoader.setCountryVisible(country, !anyVisible)
  → trackingRenderer._updateVisualization()
  → Update Fancytree node data + re-render country & children

Individual eye click → _toggleIndividualVisibility(datasetId, individualKey)
  → trackingRenderer.setIndividualVisible(key, !visible)
  → Update Fancytree node data + re-render node
```

### Key: Fancytree initialization order
The OutlinerPanel constructor registers event handlers (`DATASET_ADDED` → `_refreshTree()`). If datasets are added before `show()` is called, `_refreshTree()` creates fallback DOM content. `show()` must clear this and init Fancytree regardless of existing children.

## Tracking Trajectory Coordinate Fix — DONE (session 2026-03-16)

### Problem
TrackingRenderer used tile-pixel-based `latLonToTiledScene()` with a fixed `coordinateScale = 1/1024`, producing positions in a completely different coordinate space than the volume/coastlines/DEM. Trajectories were misaligned and incorrectly scaled.

### Fix
Replaced with **viewport-relative coordinates** — the same approach used by `CoastlineRenderer`:
1. Normalize lat/lon to [0,1] relative to the current viewport bounds
2. Map to scene coordinates: `x = (normX - 0.5) * meshScale.x`, `z = (normY - 0.5) * meshScale.z`
3. Y fixed at `0.252` (just above GEBCO DEM surface at 0.251)

### Files modified
- **`TrackingRenderer.js`** (`?v=2`): Removed `latLonToTiledScene` import, tile-based params (`demMetadata`, `zoom`, `offset`, `planeSize`, `tileSize`, `rescaleY`, `coordinateScale`). Added `viewport`, `meshScale`, `yOffset` fields. Added `setViewport()`, `setMeshScale()`, `setYOffset()` methods. Rewrote `_latLonToScene()` for viewport-relative mapping.
- **`prism-app.html`**: Simplified `initTrackingRenderer()`. Updated `updateDEMTrackingPosition()` to sync viewport/meshScale to tracking renderer and call `updatePositions()`. Added cache busters for `OutlinerPanel.js?v=2` and `TrackingRenderer.js?v=2`.

### Architecture: tracking coordinate pipeline
```
updateDEMTrackingPosition() called (viewport change / pan / zoom)
  → trackingRenderer.setViewport(lonMin, lonMax, latMin, latMax)
  → trackingRenderer.setMeshScale(volumeScaleX, volumeScaleZ)
  → trackingRenderer.updatePositions()
    → _latLonToScene(lat, lon, alt):
        normX = (lon - viewport.lonMin) / (viewport.lonMax - viewport.lonMin)
        normY = (viewport.latMax - lat) / (viewport.latMax - viewport.latMin)
        x = (normX - 0.5) * meshScale.x
        z = (normY - 0.5) * meshScale.z
        y = 0.252 (above GEBCO DEM)
```

### Key insight
CoastlineRenderer and TrackingRenderer now use the **identical coordinate approach**: viewport-relative [0,1] → scene scale. This ensures perfect alignment between coastlines and tracking trajectories at any zoom/pan state.

### Bug also fixed
- **OutlinerPanel dock crash** — `applyDockableBehavior()` failed because browser cached stale `OutlinerPanel.js` without dockable interface properties (`panelElement`, `headerElement`). Fixed by adding `OutlinerPanel.js?v=2` cache buster to importmap.

### Cache busters
- `OutlinerPanel.js?v=2`, `TrackingRenderer.js?v=2`

### TODO (remaining): High-detail sphere strategies
Current brute-force tessellation hits WebGL buffer limits at level 7 (Firefox) / level 8 (Chrome). To achieve higher displacement detail, investigate:
- **LOD (Level of Detail)** — Subdivide sphere into tiles/patches, use higher tessellation only for visible/near patches
- **Tessellation shaders** — WebGL 2.0 does not support hardware tessellation; consider WebGPU migration path
- **Displacement in fragment shader** — Parallax occlusion mapping or relief mapping for visual detail without geometry
- **Adaptive mesh refinement** — CDLOD or geometry clipmaps adapted to spherical geometry
- **Chunked sphere** — Split sphere into quad-tree patches like planetary renderers (e.g., Cesium approach)
