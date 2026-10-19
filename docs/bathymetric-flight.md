# Bathymetric Free Flight

Desktop-only free-flight camera experience over a tiled DEM with continuous DEM tile streaming. The page's manifest names what it flies; the shipped page flies GEBCO 2024 bathymetric terrain. Default mode uses the DEM's own colour ramp. Append `?imagery=1` (older links: `?imagery=nasa`) for the manifest's imagery drape — NASA Blue Marble WMS on the shipped page.

## Launch

Default (the DEM's own colour ramp):

    http://localhost/prism/programs/bathymetric-flight/

Imagery drape (NASA Blue Marble WMS on the shipped page):

    http://localhost/prism/programs/bathymetric-flight/?imagery=1

Requires the PRISM repository served by Apache/XAMPP (any folder: code and data paths are relative to the checkout).

### URL parameters

| Parameter | Values | Effect |
|---|---|---|
| `imagery` | anything but `0` (`1`, `nasa`) | Starts on the manifest's imagery drape (default: the DEM's own ramp); ignored when the manifest names none |
| `mosaic` | `2048` \| `4096` \| `8192` \| `16384` | DEM mosaic size in texels per side (default 8192). Also settable from the HUD, which applies it by reloading with this parameter. See [Mosaic resolution](#mosaic-resolution-2026-09-28). |
| `log` | `none` \| `error` \| `warn` \| `info` \| `debug` \| `trace` | Re-enables PRISM logging, which this page silences by default. See [Logging](#logging). |

## Manifest (E3, 2026-10-19)

The page holds what it flies in `<script type="application/json" id="manifest">` (`prism-manifest/v1`), read by `FlightManifest.js`:

| Part | Field | Shipped page |
|---|---|---|
| DEM | `entries[]` of type `dem`: `source.dataSource.metadataPath` | GEBCO_2024 — `data/GEBCO_2024_metadata.json` |
| Imagery drape (optional) | `entries[]` of type `wms`: `source.wmsMetadata` with `drapeOnTerrain` | NASA Blue Marble (GIBS WMS) |
| Start pose | `view.flight`: `lat`, `lon`, `heading` (degrees from north), `scale` (degrees of longitude) | 42.9, 5.9, 135, 30 |
| Exaggerations | `view.elevationExaggerationSurface` / `elevationExaggerationDepth` | 4 / 4 |
| Name files | `spinoff.labels[]`: `kind` (`undersea` \| `places`), `path`, `details` | features.json + details.json, places.json |
| Credits | `spinoff.about.credits` (one line each) | help panel |

The DEM's tile pyramid comes from its metadata's `pyramid` block (`src/utils/demPyramid.js`: tile folder, zoom range, formats, alignment), as the app's DEM layer reads it; a pyramid PRISM cannot draw is refused with the reason on the status overlay, and so is a manifest without a DEM. Any tiled DEM flies, its values drawn as heights the way the app draws them (VGG's Eötvös as metres). Another DEM = another page with its own manifest. A name kind the manifest leaves out is not loaded and its HUD and help rows are hidden; name heights come from their files (sampled from GEBCO when they were built). The flight's tuning stays in code: speeds, camera, mesh and mosaic sizes, shading, the support law, the Quest profile.

## Surface Mode

A HUD `<select>` in the bottom-left panel (id `surface-select`) switches the terrain surface between three modes at runtime (two when the manifest names no imagery drape); the ramp and drape choices are named after the manifest's entries. The select control has `pointer-events: auto` within the `pointer-events: none` HUD overlay. No camera, navigation, geometry, or DEM streaming state is modified by mode changes.

### Modes

| Value | Label | Behaviour |
|-------|-------|-----------|
| `ramp` | the DEM's name (GEBCO_2024) | Default. The DEM's own colour ramp (its metadata's stops). `overlayOpacity=0`, `debugRampStops=0`, `wireframe=false`. |
| `imagery` | the drape's name (NASA Blue Marble) | Only with a drape in the manifest. WMS draped on DEM. Lazy WMS init on first selection. Immediate black fallback (`overlayOpacity=1`, null overlay texture — shader suppresses gradient to `vec3(0.0)`). `setOverlayTexture(null)` clears stale composites on entry. Fresh tile fetch guarded by `_tilesRendered` — during init the first refresh comes via `onTilesRendered`; runtime switches refresh immediately. |
| `wireframe` | Wireframe (Debug) | Same mesh/displacement rendered via a `THREE.LineSegments` companion (native `gl.LINES`). Companion shares vertex attributes (position/normal/uv) with DEM geometry — same GPU buffers, no duplication — and owns its own edge index with `drawRange`. 7-stop debug ramp. `overlayOpacity=0`, `debugRampStops=7`. |

### Surface mode URL parameter

`?imagery=1` (or the older `?imagery=nasa`) sets the initial mode to `imagery` at boot when the manifest names a drape. The select element syncs to the URL-derived mode before the first render. Without the parameter, mode defaults to `ramp`. See [URL parameters](#url-parameters) for the full list.

### State management

`TerrainScene._surfaceMode` is the single authoritative mode enum (`'ramp'|'imagery'|'wireframe'`; `terrain.surfaceModes` lists the ones this terrain offers). Read-only via `terrain.surfaceMode` getter. `setSurfaceMode(mode)` records the mode immediately (even before DEM metadata loads), applies material changes if `_ownRamp` is ready, and fires `onSurfaceModeChange` for DOM sync; `imagery` without a drape is refused.

`_applySurfaceMode()` requires `_ownRamp` (set in `init()` after metadata) and `this.dem`. During init, it runs once after `_ownRamp` is saved. The `_tilesRendered` guard inside the imagery case prevents premature `refreshFromDEM` before the DEM has committed its first tiles with valid `mosaicOrigin`.

### Debug wireframe ramp

7 equidistant stops at positions `i/6` for `i=0..6`, stored in a 7-texel `THREE.DataTexture` (Uint8x4, `LinearFilter`). The fragment shader remaps UV via `debugRampStops` uniform: `rampU = (0.5 + fragElev * 6.0) / 7.0`, placing each stop at a texel center. GPU `LINEAR` filter gives mathematically exact lerp between adjacent stops.

| Stop | Position | RGB (float) | RGB (Uint8) | Color |
|------|----------|-------------|-------------|-------|
| 0 | 0/6 | (0, 0, 0.4) | (0, 0, 102) | dark blue |
| 1 | 1/6 | (0, 0, 1.0) | (0, 0, 255) | blue |
| 2 | 2/6 | (0, 1, 1) | (0, 255, 255) | cyan |
| 3 | 3/6 | (0, 1, 0) | (0, 255, 0) | green |
| 4 | 4/6 | (1, 1, 0) | (255, 255, 0) | yellow |
| 5 | 5/6 | (1, 0, 0) | (255, 0, 0) | red |
| 6 | 6/6 | (1, 1, 1) | (255, 255, 255) | white |

Domain: the DEM metadata's `normMin`/`normMax` (GEBCO: fixed −10984..8849 m; midpoint at `fragElev=0.5` = −1067.5 m, sea level above it). The DEM's own palette is not affected — `debugRampStops=0` bypasses the remap branch entirely.

### Material-swap resilience

`_applySurfaceMode` swaps `dem.gradientTexture` to the active ramp (the DEM's own `_ownRamp` or the debug ramp). Since `_ensurePlanarMaterial(false)` reads `this.gradientTexture` for the CPU material's `rampTexture`, and `_ensurePlanarMaterial(true)` preserves atlas uniforms, CPU↔atlas material swaps automatically pick up the correct ramp. The `debugRampStops` uniform is synced explicitly in `_ensurePlanarMaterial` (line 470).

### Wireframe edge cache

`TerrainScene` uses a PRISM-owned `THREE.LineSegments` companion mesh for wireframe rendering (native `gl.LINES`). The companion borrows vertex attributes (position/normal/uv) from the DEM geometry — same `BufferAttribute` objects, same GPU buffers, no vertex data duplication — and owns its own edge index. GPU resource accounting: vertex buffers = `32 × N × N` bytes (3 shared attrs), edge buffer = `48 × (N−1)²` bytes (companion-owned). `_computeWireEdges` writes edge data in-place into a lazily allocated fixed-capacity `Uint32Array(SEGMENTS² × 12)`; `drawRange` limits active entries and `addUpdateRange` scopes GPU sub-uploads. `_syncWireCompanion` centralizes full-pose, material, and render-policy sync from the DEM planeMesh to the companion on creation, mode switch, and every `update()` exit.

**Historical context**: an earlier implementation patched Three.js `WebGLGeometries` with a `_precomputedWireframe` hook to bypass `updateWireframeAttribute` stalls. That vendor intervention has been removed and Three.js restored to stock r176 (commit `bc58fecba18150103b95fbde5aaa3cc7cddf95a7`). Restored files — SHA256 from `restored-vendor-hashes.json`:
- `libs/three.js-master/src/renderers/webgl/WebGLGeometries.js`: `eccc56454c15928169c19dde94c13ae4ea2db8711d2f074a14b0fa41ddcd8992`
- `libs/three.js-master/build/three.module.js`: `d513a6de314b2c32d0a11a209bc1ec06b528ae95c0f841a1c1761aa9248c814a`
- `libs/three.js-master/build/three.module.min.js`: `7118161511990dbfa895dcdb0f70bda9899d4238021aa0202fcc462ae6344554`


All 712 engine files verified: 4 exact byte matches + 708 CRLF-only differences; no functional deviations.

**Migration performance comparison** (Astra, Chrome 153, ANGLE/RTX 5080 Laptop GPU D3D11, 1280×720 DPR 1; matched 6-second windows, 20 km/s north from 42.9°N 9.6°E, viewScale 30). Accepted patched BEFORE → stock r176 + companion AFTER; comparable, not claimed faster:

| Metric | N=1024 BEFORE | N=1024 AFTER | N=1536 BEFORE | N=1536 AFTER |
|--------|--------------|-------------|--------------|-------------|
| Submit p95/p99/max (ms) | 0.2/2.9/3.4 | 0.2/2.8/3.5 | 0.2/6.8/7.4 | 0.2/6.7/7.5 |
| Frame interval p95/p99/max (ms) | 9.1/19.2/23.0 | 9.0/18.3/21.8 | 9.1/32.5/39.9 | 9.1/30.3/36.6 |
| Topology updates | 14 | 14 | 19 | 19 |

Zero `bufferData`/deletes during measurement in both phases; stable buffer IDs; edge `subData` count matches disk rebuild count. Evidence: `performance-comparison.json` in the wireframe migration audit directory.

Switching to a filled mode (GEBCO/NASA) hides the companion and makes `planeMesh` visible; filled-mode disk rebuilds skip edge work. The backing array and attribute are retained. Re-entering wireframe: `_applySurfaceMode` calls `_computeWireEdges` from the current disk index into the existing array (catch-up), updates the companion's shared vertex attrs and `drawRange`, and makes it visible. Each `_buildDiskIndex` creates a new `BufferAttribute` (identity change); while the companion is visible, `_buildDiskIndex` calls `_computeWireEdges` after each rebuild.

Edge cache capacity persists until resolution replacement or final `dispose()`. In `setResolution`, the old companion+owner retire as a pair: `oldCompanion.geometry.dispose()` runs with borrowed attrs still attached so its registered listener deletes shared GPU buffers; then `oldGeom.dispose()` finds them absent (safe no-op). The candidate companion is then adopted as the live companion. On rollback (GL error), the candidate companion is removed and disposed (with borrowed attrs, cleaning candidate GPU buffers), the old companion is restored visible, and `candidate.dispose()` cleans the never-rendered owner geometry. Final `dispose()` calls `_disposeWireCompanion(false)` (same pair-retirement pattern), then nulls `_wireEdgeAttr` and `_wireEdgeArray`.

**Context restoration**: local GEBCO wireframe — companion survives context loss, GPU buffers are reuploaded, line count is correct; TileAtlas tile content is lost (pre-existing), producing flat terrain. Full atlas recovery was not verified. NASA bounded check (separate from context test): 4 allowed requests over 4 seconds, no fresh responses arrived.

**Geometry counter**: 3 after the filled owner has rendered and the companion is created (DEM geometry + companion geometry + grid/sentinel); 2 after a wire-only resolution replacement where the owner geometry was never rendered and thus never registered by Three.js.

### Lifecycle

- `dispose()` restores `dem.gradientTexture = _ownRamp`, clears `onSurfaceModeChange`, disposes the debug ramp, and nulls `_ownRamp`/`_debugRamp`.
- `setSurfaceMode()` after dispose is a no-op (`_disposed` flag prevents `_applySurfaceMode` from running; `_ownRamp` is also null as a secondary guard).
- `forceSinglePass` is never modified (ShaderMaterial defaults `true`).

## Controls

| Input | Action |
|-------|--------|
| Mouse drag | Yaw and pitch |
| W / S (Z / S on AZERTY) | Increase / decrease forward speed (hold to ramp); S from zero enters reverse |
| Mouse wheel | Adjust forward speed |
| Q / E (A / E on AZERTY) | Roll left / right |
| A / D (Q / D on AZERTY) | Strafe left / right (while held) |
| Arrow Left / Right | Yaw left / right (while held) |
| F / + / = / NumpadAdd | Zoom in / descend (while held) |
| R / - / NumpadSubtract | Zoom out / ascend (while held) |
| Space | Stop all motion |
| P | Pause / resume (the only pause trigger — focus loss and tab switches do not pause) |
| Escape | Leave the full-screen spy view |
| Home | Reset to starting pose |
| Debug mode (HUD checkbox) | Free observer camera: left-drag orbit, right-drag pan, wheel/middle dolly |

All keys use physical key codes (`event.code`), so they work on both QWERTY and AZERTY without system-level layout detection.

Speed domain is [−1000, +1000] km/s. Positive = forward along heading, negative = reverse. Speed is maintained when W/S are released. S from zero enters −0.5 (reverse); W from negative increases toward positive. Holding W/S ramps speed continuously (0.3s delay, quadratic 2–400 km/s² over 6s, analytic integral, frame-rate independent). Both keys held cancels ramp without stopping flight. Releasing A/D/Q/E/F/R/Arrow stops that axis immediately. Space stops all motion; held keys are ignored until released and re-pressed. P pauses the loop and clears held state on both pause and resume. Focus or visibility loss only drops held keys (speed and pause are kept); the frame delta is clamped to 0.1 s so returning to a hidden tab does not jump the flight. HUD displays sign for negative speeds (e.g. "−0.5").

## Debug mode (2026-09-28)

A HUD checkbox (id `debug-mode-toggle`, unchecked at startup and never persisted — `autocomplete="off"` plus an explicit reset defeat browser form restoration) swaps the rendering camera for a free observer driven by the **stock** `three/addons/controls/OrbitControls.js`, at default mouse mappings. It is an observation tool: nothing about how the scene is built changes.

**Ownership.** The flight camera is never handed to the controls. `DebugObserver` owns a dedicated observer `PerspectiveCamera`; `TerrainScene._camera` stays the flight camera, so the frustum footprint and DEM level selection cannot follow the observer. `TerrainScene.setViewCamera()` / `viewCamera` separate the *render-time* camera (observer) from the *logical geographic reference* (flight camera) — the resolution-probe render uses the former, `_computeFootprint()` the latter.

**Entry** (order is load-bearing): capture the flight return state → `input.clearTransientState()` → `input.setFlightSuspended(true)` → `nav.setInspecting(true)` → seed the observer → pick the orbit target → construct `OrbitControls`. Flight pointer listeners are detached before the addon's are attached, so only one system owns canvas pointer/wheel at any instant. The orbit target must be computed **before** construction: `OrbitControls`' constructor runs its own `update()` against the default `(0,0,0)` target, which `lookAt()`s the observer and would otherwise be the direction read.

**While inspecting.** `FlightNavigation.setInspecting(true)` suspends travel and pose integration but keeps applying F/R zoom (`_applyZoomInput`, shared with normal flight), so geographic zoom stays usable as a diagnostic. `forwardSpeed`, `paused` and `_frozen` are untouched. `DesktopInput.setFlightSuspended(true)` detaches mouse/wheel/contextmenu entirely and gates the keyboard to zoom actions only; blur drops transient gesture state (as it now does in normal flight too). Terrain keeps streaming and publishing from the frozen geographic state — the observer never recentres the sheet.

**Exit.** Controls disposed (`dispose()` → `disconnect()` restores the canvas `touch-action` it set) → `restoreReturnState()` puts back geo reference, heading, pitch/roll, camera pose and stored signed speed with `_speedHold = null` (no elapsed-time catch-up) → input ownership returned → transient state cleared again. **`viewScale` and exaggeration are deliberately not restored** — deliberate changes made while inspecting are retained. The terrain yaw pivot is re-derived from the restored heading by the next `terrain.update()`, before any render.

Stock `OrbitControls` maintains `object.up` and re-aims with `lookAt()`, so flight roll is flattened in the observer; the original roll is in the snapshot and returns on exit. The addon is used unmodified.

**Stored inspection viewpoint.** Re-checking resumes the viewpoint the last inspection ended on (`_lastView` = position, quaternion, orbit target), captured *before* the controls are torn down because the target lives on the controls. Meaningful because the world frame is stable: the flight camera never leaves `(0, cameraY, 0)` and the sheet stays centred on the origin — geographic travel moves the terrain, not the camera. Session-scoped; `resetView()` forgets it and re-seeds from the flight camera.

### Flight-camera gizmo

While inspecting, a stock `THREE.CameraHelper` draws the flight camera's frustum: exact fov, aspect, near and world pose, bound to a **proxy** camera so the helper can never write to the flight camera. Only the drawn depth is truncated — `gizmoRange` defaults to the baseline support radius, because at the real far distance the far rectangle is several times the sheet's size and the gizmo becomes unreadable. Colours: cyan = cone body and far rectangle (the dominant lines, drawn in `CameraHelper`'s `frustum` colour), pink = centre aim ray, orange = up/roll, dim blue = crosshairs. `depthTest: false`, `renderOrder 9997`.

It lives in world space like the flight camera itself, so it holds a fixed world direction while the sheet rotates beneath it — making the rigid-parent-yaw architecture directly visible. It deliberately does **not** scale with the progressively growing terrain support; `TerrainScene.baseSupportRadius` (static, constant) feeds it and the orbit-target clamp, while `supportRadius` (instance) is the live value.

## Navigation model

The camera is fixed at scene position (0, 2, 0). Terrain streams underneath the camera via a rigid-parent-yaw system: a `_yawPivot` THREE.Group at the world origin applies geographic heading as a Y-rotation, while the camera quaternion contains only pitch and roll (`Rx(pitch) * Rz(roll)`) with no world-Y heading component. This separation ensures the camera orientation is independent of heading — verified by the invariant `M[0][2] = 2*(qx*qz + qw*qy) = 0`. Geographic state (lat, lon, heading, viewScale) drives DEM tile loading and mesh positioning. Forward speed is signed geographic km/s ∈ [−1000, +1000]; negative reverses displacement along heading. Speed is independent of zoom level or tile LOD.

### Zoom / descent

F and + zoom in (decrease viewScale); R and - zoom out. The zoom factor uses `ViewportManager.zoomFactor(direction, rate, dt)` — the same shared static method that the main PRISM viewport uses for its +/- keyboard zoom. The flight passes its own rate constant and frame-rate-independent dt. Geographic zoom is independent of vertical gain — Scale30's vertical presentation is preserved at all zoom levels, and horizontal zoom no longer proportionally magnifies relief. The existing topography/bathymetry exaggeration sliders are the sole authority for vertical gain.

As viewScale decreases, the DEM mesh grows (continuous descent effect) and finer-resolution tiles load (higher zoom level). The DEM LOD selection uses `getMaxZoomForCoverage()` via `DemSync.syncStandaloneDEM()` (`src/spinoffs/bathymetric-flight/DemSync.js`, the flight's own DEM streaming since S6).

### Camera frustum footprint

The displayed geographic footprint is computed conservatively from the four far-plane frustum edges. Each edge is subdivided into 8 segments and sampled; additionally, the analytical horizon-crossing point on each edge (where the ray direction dy crosses zero) is computed and sampled just inside the horizon for the maximal finite ground hit. This captures near-horizon grazing rays that discrete corner/mid-edge sampling can miss. Ground distance is capped at the scene extent (SCENE_EXTENT = 16 units). A single `maxDist` scalar drives LOD selection — heading-independent because the terrain pivot can rotate to any heading, so the farthest scene-space hit can align with any geographic axis. Both axes use the same uniform scale (no per-latitude cos correction — the fixed clip circle defines the visible boundary).

## Coordinate system

- **Frame**: east (X) / up (Y) / south (Z) — matches the DEMTileRenderer's planar mesh after its -PI/2 rotation.
- **Heading**: 0 = north, PI/2 = east, PI = south (radians, clockwise from above). Heading rotates the `_yawPivot` group around world Y; the camera itself has no Y-rotation.
- **Scene angular mapping**: `viewScale / SCENE_EXTENT` degrees per scene unit on both axes (uniform). At default viewScale=30, SCENE_EXTENT=16: 1.875°/unit. North-south metre equivalent: `viewScale * 111320 / SCENE_EXTENT` ≈ 208,725 m/unit. East-west geographic distances are latitude-dependent (physical km per degree shrinks with cos(lat)), but the visible circle does not use a latitude-dependent metric. The cos(lat) floor (0.01) applies only to navigation km→degree conversion.
- **Vertical**: 1 mesh Y unit = 100 km (`METRES_PER_SCENE_UNIT = 100000`), further scaled by independent surface/depth exaggeration factors (default 4/4, range 0–500, 0.1 precision). Mesh scale.z is fixed at 1.0 — geographic zoom (F/R keys) does not affect vertical gain. Y=2 is a presentation anchor, not a physical altitude.
- **Circular viewport support**: mesh scaleX = scaleZ (uniform, no cos(lat) correction). A circular clip in world XZ (fragment `discard` on `vWorldPosition`) defines the visible boundary at all latitudes, replacing the former per-latitude mesh scaling. The backing grid covers `reprDiameter * COVERAGE_MARGIN` degrees in both axes. FlightNavigation uses a cos(lat) floor (0.01) only for geographic km→degree translation, not for mesh scaling. The radius is no longer fixed — see below.

### Progressive horizontal support (2026-09-28)

The support radius grows with geographic zoom so the terrain boundary recedes instead of holding a constant apparent size:

```
m(S) = clamp((S_ref / S)^alpha, m_min, m_max)
R(S) = FIXED_SUPPORT_RADIUS * m(S)
```

| constant | value | source |
|---|---|---|
| `S_ref` | 30° | `TerrainScene` `DEFAULT_SUPPORT_REF_VIEW_SCALE` (the flight's canonical startup scale; `supportRefViewScale` overrides it) — a fixed constant, never a runtime capture, not the manifest's start scale |
| `FIXED_SUPPORT_RADIUS` | 35.162 (`48·cos 42.9°`) | existing baseline, the value at `m = 1` |
| `SUPPORT_ALPHA` | 0.5 | provisional visual tuning, not an optimum |
| `SUPPORT_M_MIN` / `MAX` | 1.0 / 4.0 | never below the established baseline; clamp engages at S = 1.88 |

`R(S)` is **absolute in S** — never accumulated on key events — so it is monotonic, exactly reversible, continuous (no staircase), and re-entering Debug mode cannot reset or compound it. Invalid or non-positive S falls back to `m = 1` rather than producing NaN or collapsing the support.

Applied **once**, to one value, feeding exactly two consumers: the world-space XZ clip radius (`setCircularClipping`, re-asserted every frame because a surface-mode swap changes which material is live) and `reprDiameter = 2R` for the backing demand. **`mesh.scale` is never touched**, which is what keeps this horizontal-only: vertical relief stays owned by the exaggeration uniforms, and the geographic mapping stays `viewScale / SCENE_EXTENT` degrees per scene unit regardless of R or DEM level — growth reveals more ground, it does not rescale the picture. The wireframe companion shares `dem.planeMaterial`, so it inherits the same clip uniform.

The geometry-covers-clip invariant holds automatically because both sides derive from the same R: mesh half-extent ≥ clip radius at every S, tightest ratio 1.0124 (the `COVERAGE_MARGIN` headroom).

**Cost.** The backing demand grows with R against a fixed mosaic, so each doubling of the radius costs one DEM level. Measured at `m_max = 4`: 2 levels at full growth (e.g. S = 1.1 requests z7 where the baseline requested z9). That trade is deliberate and visible in the HUD's `z` readout. Clipping is *not* the limit — even `m = 5.25` (R ≈ 185) fits `far = 200`; the DEM level cost is what bounds `m_max`.

### Far-plane fitting (2026-09-28)

The flight camera sits at the sheet centre, so a fixed `far` only ever had to cover the radius. The Debug observer can orbit outside it, where the far corner is `|P_xz| + radius` away — a fixed far then slices the terrain along a straight chord. The render loop fits the far plane of whichever camera is rendering:

```
far = max(FLIGHT_FAR, hypot(|P_xz| + supportRadius, max(|P_y − yMin|, |P_y − yMax|)) * 1.08)
```

`TerrainScene.getSupportBounds()` supplies the vertical envelope from `ELEV_ENVELOPE_M = 11000` × the live exaggerations — an upper bound, not a measurement, because displacement happens on the GPU and over-estimating is harmless while under-estimating clips terrain. `FLIGHT_FAR = 200` is a **floor**: the plane is only ever fitted upward, so normal flight keeps its established projection (verified unchanged across S ∈ [120, 0.5] and both exaggerations 0–500). Grows immediately, shrinks only at 70% slack so orbiting does not rebuild the projection matrix every frame.

Depth precision is unaffected: resolvable depth goes as `z²·(far−near)/(2·far·near·2^bits)`, and with `far ≫ near` that factor collapses to ~`1/near` — 49.9950 at far 200 versus 49.9995 at far 2000. `near` governs precision here and is left at `FLIGHT_NEAR = 0.02`.

### Mesh resolution

The HUD "Mesh resolution" select sets the backing vertex count per side: 256, 512, 1024 (default), 1536, 2048, 4096. Segments = N−1. The disk index clips the backing grid to the inscribed circle (uniform at all latitudes; see [DEM tile streaming](#dem-tile-streaming)); geographic footprint, DEM tile detail, NASA imagery resolution, and render-target size are all unchanged by resolution.

`setResolution(n)` builds a complete candidate (BufferGeometry with bounded typed arrays matching PlaneGeometry positions/UV/winding, arithmetic disk index, wire cache if wireframe active) before mutating any live state. A GPU upload test render forces buffer allocation; on recoverable GL error or renderer exception the old geometry is restored (kept alive until the probe succeeds). True WebGL context loss is reported but not claimed as JS-recoverable. CPU allocation failure (try/catch around typed-array construction) also preserves old state. Performance sampling is invalidated before any allocation so no prior-resolution Potential FPS persists even on failed transitions.

After successful commit: in-flight DEM renders are invalidated (`_renderVersion++`) and a fresh `renderTiles()` is explicitly scheduled at the new stride. `dem._planarSegments` is updated so `_snapMosaicOrigin` snaps to the new lattice. Committed atlas/offset/cold-LOD state is preserved until the new render completes. Surface mode is unchanged. `setResolution` is synchronous; rapid sequential calls commit in order, so the latest selection wins.

**Per-draw index cap.** Firefox validates each `drawElements` against `webgl.max-vert-ids-per-draw` (default 30,000,000) before it reaches the driver ([bug 2024851 comment 7](https://bugzilla.mozilla.org/show_bug.cgi?id=2024851#c7)). It is a browser robustness policy, not a GPU or VRAM limit — the N=2048 wireframe index buffer is only ~151 MB. The cap applies to any draw; only the wireframe companion is large enough to reach it, because `LineSegments` emits 3 edges × 2 endpoints per triangle — exactly twice the solid index count:

| N | triangles | solid draw | wireframe draw |
|---|---|---|---|
| N | triangles | solid draw | wireframe draw | wire edge cache |
|---|---|---|---|---|
| 1024 | 1,643,954 | 4.93M | 9.86M | 48 MB |
| 1536 | 3,701,242 | 11.10M | 22.21M | 108 MB |
| 2048 | 6,581,986 | 19.75M | **39.49M** | 192 MB |
| 4096 | 26,327,944 | 79.0M | 158.0M | **768 MB** |

So on Firefox 2048 is refused **only for Wireframe**; GEBCO and NASA keep it. `resolutionUnsupportedReason(n, surfaceMode)` and `surfaceModeUnsupportedReason(mode, n)` are mirrors of one predicate, and both selects re-evaluate against the other control's live value, so the unsupported pairing cannot be entered from either direction. Counts come from the memoized `diskQuadCount()` the disk-index builder itself uses, so the guard cannot drift from the geometry. Detection is UA-based — the pref value is not readable from script, so a user who raised it is still treated as capped.

**Second ceiling: the wireframe edge cache** (2026-09-28). Unlike the vertex and index buffers it is allocated upfront at the worst case (`segs² × 12` Uint32) in one contiguous block, before any GPU work. `MAX_WIRE_CACHE_BYTES = 256 MB` admits every N through 2048 and refuses 4096 for Wireframe only — the solid mesh at 4096 is ~813 MB of GPU buffers, which is fine, but a 768 MB single CPU allocation on top of it is not worth risking. Both guards delegate to one `_exceededCeiling(n, mode)` returning `'draw' | 'wire' | null`.

Resulting availability: **Chrome** — 4096 for GEBCO/NASA, wireframe max 2048. **Firefox** — 4096 refused in all modes (79.0M > 30M, which it genuinely cannot draw), wireframe max 1536.

Note that 4096 issues its 79.0M-index solid mesh as a **single** draw call; the main viewport reaches 4096² by tiling into sub-planes (`MAX_SEGMENTS_PER_TILE = 1024`, hence its ~23 draw calls), which this spin-off's single-mesh disk-index and wireframe-companion design does not do.

### Mosaic resolution (2026-09-28)

A HUD "Mosaic resolution" select sets the DEM mosaic size in texels per side: 2048, 4096, **8192 (default)**, 16384. It is a **construction-time** setting, applied by reloading with `?mosaic=N` — a runtime change would take `_updateSnapshotResolution`'s fast path (segment count unchanged), which skips `_createPlaneGeometry()` and would leave `_geoPhysSize` stale against a mesh still built at the previous extent. Reloading also makes A/B comparison honest: identical start view, one variable changing. Options above the GPU's `MAX_TEXTURE_SIZE` (queried live) are disabled and labelled, never silently downgraded.

The flight displays far more geography per view than the main viewport — ~132° of longitude at the startup scale against ~22° there — so at the shared 2048 default it resolved ~11 px/° (≈9.8 km/texel) where the main app reaches ~186 px/° (≈0.6 km/texel). Precision at a fixed texture budget is inversely proportional to displayed extent:

| viewScale | sheet spans | 2048 | 4096 | 8192 | 16384 |
|---|---|---|---|---|---|
| 30 (startup) | 132° | z4 · 11 px/° | z5 · 23 | z6 · 46 | z7 · 91 |
| 4.4 | 50° | z5 · 23 | z6 · 46 | z7 · 91 | z8 · 182 |
| 1.1 | 19° | z7 · 91 | **z8 · 182** | z9 · 364 | z9 · 364 |

At comparable extent (19° vs the main app's 22°), mosaic 4096 gives 182 px/° = 0.61 km/texel against the main app's 186 px/° = 0.60 — effectively identical. The residual gap at wide zoom is extent, not settings: showing 132° at GEBCO native would need a ~31,600 px mosaic. The dataset caps at `maxZoom = 9`, and z9 (131,072 px world width) already supersamples the 86,400 px source, so native sits between z8 and z9.

`TerrainScene` passes the size as **both** `planeSize` and the new `snapshotSize` option, so `_computeOptimalSnapshotSize()` agrees with the constructed size and `_updateSnapshotResolution()` never fires. Costs per option: 64 / 256 / 1024 / 4096 tiles per view and 17 / 67 / 268 / 1074 MB of Float32 snapshot buffer.

### Per-fragment DEM sampling (2026-09-28)

`dem.setSamplingMode(1)` at init. The default (0 = per-vertex) reads elevation once per vertex and interpolates across the triangle, so the visible colour resolution was capped by the **mesh**, not the data: at N=1024 across a 2048 px mosaic only every 2nd texel was ever read. Per-fragment makes the shader read `displacementMap` per pixel, using the full mosaic already in memory at no extra streaming cost.

It sharpens the elevation colour ramp and the gradient term. It does **not** sharpen the Blinn-Phong hillshade — lighting uses `vNormal`, still a per-vertex varying — and displacement remains mesh-limited, being a vertex-shader operation. The main viewport can afford per-vertex Gouraud because its mesh (4096²) roughly matches its texel density; this spin-off's cannot. Cost is 5 texture fetches per fragment instead of interpolation.

**Tessellation is uniform.** A radially graded (centre-dense) variant was implemented and reverted on 2026-09-28. The law was `r'' = r * t^(exponent-1)` on the centred normalised coordinate (`t = r / rimRadius`), warping position and UV together so the displaced surface stayed geometrically identical and only sampling density changed; default exponent 2.0, baked into the vertex buffers, no shader change.

It worked as designed and was still reverted, because of a conflict with `_latticeAlignedPan`: that mechanism suppresses relief alternation by phase-locking the vertex sampling grid to a **single uniform stride**, and graded spacing has no single stride. Local spacing matches the uniform stride only where `f''(t) = 1` (t = 0.5 at exponent 2), so the grid drifts against the DEM everywhere else as the view pans — visible as topography/bathymetry perturbation while flying. Any future centre-dense attempt needs to preserve the phase lock, e.g. concentric rings whose strides are integer multiples of the base so one snap locks every ring at once (clipmap-style), rather than a smooth warp.

Default active counts (1024 default, fixed circle at all latitudes): 1,048,576 backing vertices, 1,643,956 active triangles, area ratio π/4. _Historical (latitude-shaped era, 42.9°N): 603,888 vertices, 1,204,230 triangles, 3,612,690 triangle indices, 7,225,380 wire indices; wire cache capacity 50.233 MB each CPU/GPU._

Current measured CPU typed-array allocations (fixed circle):

| N | no-wire CPU (bytes) | with-wire CPU (bytes) |
|---|--------------------|-----------------------|
| 1024 | 53,281,880 | 103,515,272 |
| 1536 | 119,912,376 | 233,011,176 |

N=1024 no-wire breakdown: positions 12,582,912 + normals 12,582,912 + UV 8,388,608 + index 19,727,448 = 53,281,880. With-wire adds 50,233,392 (wire edge cache).

_Historical (latitude-shaped era, 42.9°N) — CPU typed-array allocations in decimal MB (bytes / 1,000,000). "no-wire" = positions + UV + normals + disk index. "with-wire" adds wire edge cache (48×(N−1)² bytes). GPU buffer accounting: vertex = `32 × N × N` bytes (3 shared attrs), edge = `48 × (N−1)²` bytes (companion-owned); triangle index GPU buffer exists only when the filled mesh has drawn. Excludes atlas textures, driver overhead, and delayed GC temporaries._

| _N_ | _no-wire CPU (MB)_ | _with-wire CPU (MB)_ |
|---|------------------|--------------------|
| _256_ | _2.995_ | _6.116_ |
| _512_ | _11.994_ | _24.528_ |
| _1024_ | _48.005_ | _98.239_ |
| _1536_ | _108.034_ | _221.132_ |
| _2048_ | _192.076_ | _393.207_ |

_Historical: At equator (cos(lat)=1, maximum disk fill): largest single N=2048 with wire was 414.332 MB CPU; other latitudes were smaller._

_Historical: Neighbor 1536→2048 transition with wire: ~614.339 MB total CPU (old + new alive simultaneously during GPU probe). Equator peak: ~647.343 MB total CPU._ GPU buffers = shared vertex `32 × N × N` + edge `48 × (N−1)²` per grid, summed old + new during probe, plus uploaded triangle indices. Excludes atlas textures, driver overhead, and delayed GC temporaries; not a device VRAM measurement. Delayed GC of the old geometry after commit means transient peak may exceed this; no high-water retention after switching down — each N builds exact-capacity typed arrays and the old geometry is disposed immediately after commit. The retained `_originalIndex` copy (~25 MB at 1024) was eliminated by the arithmetic disk index; old geometry is spliced from `_disposables` and the new geometry tracked in its place.

Historical accepted patched measurement — Verified: Chrome 153.0.8010.53, ANGLE/RTX 5080 Laptop GPU D3D11, 1280×720 DPR 1. 5.2-second moving route at 20 km/s, 42.9°N 5.9°E SE. N=1536: 11 topology updates, 11 edge sub-uploads, 0 edge bufferData, 1 GL buffer; CPU Submit p95/max 0.2/8.0 ms, CPU work 0.5/27.1 ms, GPU 1.265/5.034 ms, Potential median 1206 ideal-overlap estimate (no 120 cap). N=1024 return: 7/7/0/1 buffer; CPU Submit 0.2/3.2, work 0.4/14.8, GPU 0.643/2.216, Potential median 2418. Switch cost 186.6/77.5 ms (separate). No GL errors, no page errors, 2 geometries, 7 disposables throughout.

### Speed

Displayed speed is in km/s geographic ground speed, range [−1000, +1000]. Positive = forward along heading; negative = reverse (opposite geographic displacement along the same heading). Negative speed lets the pilot revisit a location already passed without turning; cached and asynchronous streaming state is not rewound. Held W/S ramps speed via analytic integral of a quadratic rate curve (`SPEED_RAMP`: delay 0.3s, rateMin 2, rateMax 400 km/s², rampTime 6s). S from zero enters −0.5; W from negative increases toward positive; both cross zero smoothly. Both W+S held cancels ramp (derived from `_liveSpeedDir`). Ramp clears on release, stop, pause/resume, blur/hidden, Home, and dispose. Forward/strafe use heading-based geographic translation: `dLat = km * cos(heading) / 111.32`, `dLon = km * sin(heading) / (111.32 * cos(lat))` — the `km = speed * dt` term is signed, so negative speed reverses displacement without heading or camera changes. W/S tap increments are ±0.5 km/s; wheel notches ±0.25 km/s. At ±1000 km/s with `maxDt=0.1`, per-frame displacement is at most 100 km (≈0.898° at the equator). The cos(lat) floor at 0.01 caps E-W displacement near the poles; raw `geoLat`/`geoLon` are continuous (no clamping); HUD and source addressing use `canonLat` (180° period) and `canonLon` (360° period). Speed clamps at ±1000 (taps, wheel, and held ramp all respect the signed bounds). Default/recovery speed is 0 (stop, goHome, blur all reset to 0). HUD displays sign for negative speeds (e.g. "−0.5").

## Architecture

### Files

| Path | Role |
|------|------|
| `programs/bathymetric-flight/index.html` | Entry HTML; import map for Three.js |
| `programs/bathymetric-flight/flight.css` | Layout and HUD styling |
| `src/spinoffs/bathymetric-flight/main.js` | Bootstrap: scene, terrain, nav, input, render loop |
| `src/spinoffs/bathymetric-flight/TerrainScene.js` | DEM/WMS setup, frustum footprint, mesh scale |
| `src/spinoffs/bathymetric-flight/FlightNavigation.js` | Geographic state: speed, heading, viewScale, zoom |
| `src/spinoffs/bathymetric-flight/DesktopInput.js` | Keyboard + mouse binding to FlightNavigation; Debug-mode input suspension |
| `src/spinoffs/bathymetric-flight/DebugObserver.js` | Debug mode: observer camera, stock OrbitControls lifecycle, flight-camera gizmo |
| `tests/unit/bathymetric-flight-speed-hold.spec.mjs` | Held-speed ramp: tap values, ramp integral, Hz equivalence, lifecycle, input isolation (20 cases) |
| `tests/unit/bathymetric-flight-exaggeration.spec.mjs` | Exaggeration API: validation, clamping, precision, independence, disposed guard, callback; shared DEM split-uniform sync (13 cases) |
| `tests/unit/wms-overlay-streaming.spec.mjs` | WMS tile scheduling, cache, recovery, compositor, registration, seam unit tests (26 cases) |
| `tests/camera/bathymetric-flight-nasa.spec.mjs` | NASA browser integration: WMS opt-in, disposal, uniform alignment, simulated flight scenario (5 cases) |
| `tests/camera/bathymetric-flight-surface.spec.mjs` | Surface Mode selector: HUD select, mode transitions, ramp texels, wireframe cache, material-swap resilience, NASA fallback, navigation preservation, input isolation |
| `tests/unit/flight-manifest.spec.mjs` | The page's manifest read into the flight's content; no DEM refused; what a manifest leaves out (3 cases) |
| `tests/camera/bathymetric-flight-any-dem.spec.mjs` | VGG flown from a routed copy of the page (own tiles, levels 0-7, alignment, no drape, no names); the page's own manifest (2 cases) |

### Shared modules (cumulative streaming history)

The table below records all shared-module changes across the full bathymetric streaming development history (multiple increments). This nine-file mission modified only `LayerSync.js` (modified the existing `syncStandaloneDEM` pan integration — replaced the flight-only frequent `updateAtlasView` path with `centerOnLatLon`/`getOffsetDelta` and preserved compensation) and `DEMTileRenderer.js` (flight opt-in `_latticeAlignedPan`). The other shared modules (`ViewportManager.js`, `TileAtlas.js`, `WMSOverlayRenderer.js`) were modified in prior increments and are listed here for completeness.

| Path | Change |
|------|--------|
| `src/app/ViewportManager.js` | Added `static zoomFactor(direction, rate, dt)` and `ZOOM_RATE` constant. Main +/- zoom now uses `zoomFactor(-1, ZOOM_RATE, 1/60)` (produces same 0.97/1.0309 per-frame factors). |
| `src/app/LayerSync.js` | Added `syncStandaloneDEM()` — shares `_scheduleRender`, `_demCoverage`, and throttle with main `_syncDEM()`. Fixed throttle key mismatch: `_gebcoLastRender`/`_vggLastRender` match `onResetDEMThrottle`. |
| `src/rendering/renderers/DEMTileRenderer.js` | Fixed `centerOnLatLon` row clamping (was modulo, wrapped +/-90 to opposite pole). In-flight fetch dedup (`_inFlightFetches` Map) — renderer-wide budget across all render/prefetch batches. Tiles cached individually on successful fetch completion (not deferred to batch end). `_schedulePrefetch` respects `_inFlightFetches.size`. Owned `_lifetimeAbort` controller cancels physical HTTP fetch() requests on disposal independently of per-view aborts. Disposal sets `_disposed=true`, aborts both controllers, guards prefetch callbacks. `_renderedOffset = alignPixels - mosaicOrigin` identity in both commit paths. Opt-in `_latticeAlignedPan`: `_snapMosaicOrigin` quantizes to vertex stride instead of integer; tile range derived from snapped origin with UV=1 endpoint coverage; default off preserves original range for all other callers. |
| `src/rendering/TileAtlas.js` | `initGL()`: `dataReady` stays false permanently. `setFilter()`: direct GL `texParameteri` (no Three.js re-upload). |
| `src/rendering/renderers/DEMTileRenderer.js` _(2026-09-28)_ | **Atlas indirection map moved from `uniform int[256]` arrays to an RGBA32F lookup texture** (`_tileMapTex`), removing the 256-visible-tile cap; both `> 256` gates now test `_tileAtlas.maxLayers`; both shader stages use `texelFetch(tileMap, ivec2(gx, gy), 0)`. Assembly reuse in `publishCachedCPUView` keyed on zoom/tile-range/size/wrap + `_tileEpoch` + buffer identity; `_tileEpoch` bumped at all four `tileCache.set` sites; `_renderTilesInternal` invalidates the key. Additive opt-in `snapshotSize` option honoured by `_computeOptimalSnapshotSize()` in auto mode (`_pinnedSnapshotSize`, null for every existing caller). |
| `src/app/LayerSync.js` _(2026-09-28)_ | Cadence gate on pan-driven CPU snapshot publication in `syncStandaloneDEM` (`CPU_PUBLISH_MIN_INTERVAL_MS = 100`); zoom changes exempt and commit immediately. Flight-only path — `_syncDEM` is untouched. |
| `src/rendering/renderers/WMSOverlayRenderer.js` | `_clipBBox` handles dateline crossings by returning both halves via `_parts` array. `_tilesForClip` enumerates tiles for all parts with deduplication. Composite placement wraps tile coordinates into a contiguous unwrapped view frame. `_fetchMissingTiles` uses a shared owned work queue (`_fetchQueue`) with renderer-wide `TILE_CONCURRENCY` budget. `setStyle()`/`setTime()` abort active fetches to prevent stale responses entering new cache. NASA stabilization (2026-09-23): single pump scheduling (`_pumpQueue`/`_runTileLoad`), visible-first centre-near priority (`_tilePriorityScore`), demand-scoped A-B-A requeue, regional recovery timer (`_scheduleRecovery`), bounded cache-scan descendant fallback (`_findCachedDescendants`), idempotent `_loadImage` cleanup (no recursive onerror), `continuousTravel` opt-in throttled scheduling. |

### DEM tile streaming

- **Tile atlas**: up to 2048-layer `TEXTURE_2D_ARRAY` (capped by hardware `MAX_ARRAY_TEXTURE_LAYERS`), 256x256 R32F per layer. LRU eviction. Nominal 512 MiB at full 2048-layer capacity (256x256x4 bytes x 2048); this is nominal GPU allocation, not measured physical VRAM usage.
- **Height storage**: DEM init allocates `snapshotRawData` = Float32Array(2048x2048) = 16 MiB for CPU-side assembly. Atlas mode samples 256x256 Float32 source tiles directly via `tileToLayer` indirection; the assembled CPU texture is not the atlas sampling path.
- **Mesh**: Default 1024×1024 backing vertices, 1023×1023 subdivisions; selectable via HUD (see [Mesh resolution](#mesh-resolution)). Active index uses a fixed arithmetic disk: inscribed circle in grid space, test `nx² + nz² ≤ 0.25` (uniform at all latitudes, no per-latitude rebuild). Default 1024: 1,048,576 backing vertices, 1,643,956 active triangles; area ratio = π/4. Fragment shader enforces circular clip via `FIXED_SUPPORT_RADIUS ≈ 35.162`. _Historical (latitude-shaped era): grid-space ellipse `nx² + (ny/cosLat)² ≤ 0.25` with rebuild when `|cosLat - _diskCosLat| > 1/segments`; at 42.9°N: 603,888 active vertices, 1,204,230 triangles; area ratio = π*cosLat/4._ Buffer allocations at default (trial-visible.json): positions 12,582,912 bytes, UV 8,388,608 bytes, active index 19,727,448 bytes, normal array 12,582,912 bytes, snapshotRawData 16,777,216 bytes. Scene geometry (fixed circle, uniform degrees): scale 30/z4 — disk R=35.162 scene units, cell spacing ≈0.069° per axis at N=1024. _Historical (latitude-shaped, 42.9°N): half-reach 90° lon / 65.929° lat, spacing X=0.0687/Z=0.0938 (non-uniform due to cos(lat) mesh scale)._
- **Tile source**: raw Float32 `.bin` at zoom 0-9 (RAW_TILE_MAX_ZOOM=9), fetched directly without worker pool via `_fetchTilesRaw` (concurrency 6). Owned `_lifetimeAbort` controller cancels physical HTTP fetch() requests on disposal independently of per-view aborts. Higher zooms use LZ4 worker decompression.
- **Prefetch**: border tiles (5-tile omnidirectional ring) + parent tiles (z-1 parents, z-2 grandparents, and 3x3 centre area expanded to 6x6 children at z+1). Scheduled via `requestIdleCallback`. Guarded by both `workerPool.getPendingCount()` and `_inFlightFetches.size`. Checks `_disposed` before and after idle delay. Uses frozen `renderZoom` (not live `this.zoom`) to prevent zoom/coordinate mismatches after async tile fetching.
- **In-flight dedup**: `_inFlightFetches` Map (URL -> Promise) shared across all concurrent render and prefetch batches. Each URL has at most one concurrent physical HTTP request; additional callers share the existing Promise. Results cached in `tileCache` immediately on successful completion. After cache entry, subsequent access is a cache hit with no network request. The validated return route (prior delivery) produced zero additional DEM requests, all served from LRU cache.
- **LRU cache**: `tileCache` stores CPU-side Float32 tile data with adaptive capacity (200-4000 entries). `_enforceTileBudget` targets 200-entry release, exempting low-level tiles and tiles absent from the atlas. The 200-entry CPU budget is a release target with exemptions, not a hard 50 MiB ceiling.

### DEM/overlay alignment

`mosaicOrigin` is committed in two paths: `updateAtlasView` (synchronous fast path, called per frame during pan) and `_renderTilesAtlas` (async path, fetches missing tiles). Both paths compute `mosaicOrigin` via `_snapMosaicOrigin`, which snaps the raw value (`-offset + alignmentPixels`) to either the nearest integer (default) or the nearest vertex stride (`planeSize / _planarSegments`, opt-in). Both paths derive `_renderedOffset = alignPixels - mosaicOrigin` from the committed origin, so `getOffsetDelta()` returns the snapping residual for mesh displacement. This identity holds for both integer rounding and stride snapping.

**Frozen origin in `_renderTilesAtlas`**: `renderOffset` and `renderZoom` are frozen at the start of the method. The snapped mosaicOrigin (`moX`, `moY`) and alignment are computed before the await boundary. The tile range, tile-filling loop, and final uniform commit all use these frozen values — `this.offset` (which mutates across the await via `centerOnLatLon`) is never read after the freeze.

**Lattice-aligned pan** (opt-in, `_latticeAlignedPan = true`): quantizes `mosaicOrigin` to the nearest vertex stride (`planeSize / _planarSegments`; at default 1024: 2048/1023 ≈ 2.002 source pixels) instead of the nearest integer pixel, keeping the vertex sampling grid phase-locked across origin changes. Stride varies with resolution. Enabled in the flight spinoff via `dem._latticeAlignedPan = true` after `dem.init()` (TerrainScene.js). Default `false` preserves standard integer rounding for all other PRISM callers. Snap residual increases from ≤0.5 to ≤stride/2 pixels but remains sub-vertex-cell, covered by mesh displacement.

**Tile range**: when `_latticeAlignedPan` is true, the visible tile range is derived from the snapped mosaicOrigin and includes the UV=1 vertex endpoint (`floor((moX + planeSize) / tileSize)`, not `moX + planeSize - 1`). This prevents a boundary tile from being omitted when the snapped origin crosses a 256-pixel tile boundary. When `_latticeAlignedPan` is false, the original offset-based tile range is preserved exactly (`floor(-offset.x / tileSize)` through `floor((planeSize - offset.x - 1) / tileSize)`).

Mesh position is set from `offsetDelta` within the yaw pivot's local frame. During zoom transitions, an older rendered level may remain visible while requested tiles arrive; `_renderedZoom` tracks which level the shader actually displays. The cold-LOD path in `syncStandaloneDEM` derives displacement directly from committed `mosaicOrigin` via metadata conversion, avoiding cross-zoom-space pixel mixing. Dateline crossings are normalized in the warm branch (offset delta > mosaicSize/2 wraps to nearest world copy).

The overlay (WMS imagery) pan offset uses geographic centre comparison: each atlas commit derives the current mesh geographic centre from `mosaicOrigin` via metadata (`minX + col * resX`, `maxY + row * resY`), and compares it to the composite geographic centre stored by `setOverlayTexture`. This avoids mixing mosaic pixel values from different zoom levels. When `setOverlayTexture` receives explicit `compositeBounds`, those bounds are authoritative for the imagery canvas centre. The null-bounds fallback derives the composite centre from `mosaicOrigin` at the committed zoom level.

### Ownership

- **Camera transform**: owned by FlightNavigation. Camera quaternion = `Rx(pitch) * Rz(roll)` — explicit angles, no lookAt, no up-vector reset, no world-Y heading component. Heading applied only to `_yawPivot.rotation.y`.
- **Animation frame**: single RAF loop in main.js.
- **DEM lifecycle**: TerrainScene creates and disposes DEMTileRenderer. Not registered in Dataset/Outliner.
- **Mesh displacement**: `getOffsetDelta()` sub-pixel residual drives mesh position within the yaw pivot. No per-frame `updateAtlasView()` call.

### Cleanup

`dispose()` cancels RAF, disposes DesktopInput, terrain (DEM + WMS + atlas), and SceneFactory. DEMTileRenderer.dispose() sets `_disposed=true`, aborts in-flight fetch controller, clears timers and prefetch. Disposal during init is safe — guard after metadata await prevents resurrection.

## Data

Shipped page (its [manifest](#manifest-e3-2026-10-19)): GEBCO 2024 Grid — 15 arc-second continuous terrain model. Tiles: `data/GEBCO_2024_tile_lz4/` (the folder its metadata's `pyramid` block names) — raw Float32 `.bin` at zoom 0-9 (256x256 px). Metadata: `data/GEBCO_2024_metadata.json` (EPSG:4326, 86400x43200, +/-180 lon, +/-90 lat, alignment −1/−1 source px). Also flown in the tests: SWOT VGGA (`data/vgg_smooth_Oct16_metadata.json`, Eötvös, ±80° lat, zoom 0-7).

NASA Blue Marble WMS (the shipped manifest's drape; opt-in via `?imagery=1`): `https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi`, layer `BlueMarble_ShadedRelief_Bathymetry`, WMS 1.1.1, draped on DEM via `onTileComposite`. Not instantiated in default ramp mode.

## Tests

Unit tests (navigation, streaming, input):

    npm test -- tests/unit/bathymetric-flight-navigation.spec.mjs tests/unit/bathymetric-flight-streaming.spec.mjs

Browser tests (terrain loading, controls, screenshots):

    npm run test:camera

WMS unit and NASA browser tests use the external config and output commands described in the [Executable checks](#executable-checks) section below. The WMS unit file includes a real 16s `_loadImage` timeout test.

## Validation

### Current validation (rigid-parent-yaw + lattice alignment, 2026-09-22)

Independent browser checks (Astra, same hardware as prior delivery):

- **Yaw sweep (scale 6/z7, post-alignment)**: 9 headings 0-360, both locked-level and normal-production sweeps passed. Camera [0,2,0], pivot [0,0,0], centre coordinates, scale, position/UV/index buffers, source coordinates, and heights fixed throughout. Full-turn quaternion error 1.22465e-16. Production LOD stayed z7 without lock; 1025/1025 finite height probes. Zero DEM requests in every sweep. NASA imagery requests 4/6 as existing imagery filled (mesh bounds, imagery bounds, and pan offset stayed constant; only texture version changed). No GL errors.
- **Yaw sweep (scale 30/z4, post-alignment)**: same 9-heading locked-level and normal-production sweeps. Production LOD stayed z4; 935/1025 finite probes. Zero DEM requests. NASA imagery requests 6/8 as existing imagery filled. No GL errors.
- **Normal-LOD sweep (scale 30/z4)**: default scale 30 now selects z4 at every heading because the heading-independent footprint is conservative for the circular view; previous cardinal headings could choose z5. This is not a permanent level lock: scale 6 selects z7, scale 2 selects z8, and normal zoom remains enabled.
- **Evidence (yaw)**: review-yaw-aligned-scale6.json, review-yaw-aligned-scale30.json.
- **Motion/pivot continuity** (final: long return route below): 10251 frames, fixed camera [0,2,0] and pivot [0,0,0] throughout, maximum reconstructed geographic centre error 1.24345e-13 degrees. Max finite disk shift 0.583325 scene units (mesh displacement from `offsetDelta`). An earlier 8713-frame run (1.11e-13 error, 0.5908 shift) was superseded by this final result.
- **Pre-alignment pan-relief baseline** (integer mosaicOrigin): scale 6/z7, heading east, 5 km/s, 9 seconds, 32 mosaic-origin commits. Across 221 fixed geographic landmarks, direct source-height changes were exactly 0 — no missing sampled-landmark DEM layers (this confirms immutable source data for those landmarks, not universal tile coverage). Reconstructed triangle interpolation (CPU reconstruction: actual Float32 UVs + resident sampleAtMosaic values + linear texel filtering equivalent to GPU atlas path) showed height changes up to 162.0003 m at 43.5N/7E on single-pixel origin changes; two-pixel commits changed ≤0.632 m. This is a CPU-side interpolation reconstruction, not a GPU readback.
- **Post-alignment pan-relief diagnostic** (lattice-aligned mosaicOrigin, 4 headings): same route configuration, 221 landmarks, origin commits now in 2048/1023-stride multiples. Maximum reconstructed height changes (CPU reconstruction): east 0.0111 m, north 0.0182 m, oblique 0.0170 m, turning 0.0094 m. Source height changes 0, missing landmark DEM layers 0, no page errors, rendered z7 throughout across all headings. Fixed camera [0,2,0], pivot [0,0,0]. Stopped finite-disk offsets (retained sub-cell mesh displacement after motion stops, distinct from transient moving-window lag during flight): east 0.005824, north 0.026617, oblique 0.018577, turning 0.008495 scene units. Served renderer SHA256 722b464e...b85f.
- **User feedback (2026-09-22)**: Kaveh reports near relief is "Way better" — much more stable. Remaining trembling is farther away, with rarer flickers and small jumps. This is partial visual improvement, not acceptance that every artifact is fixed. Remaining far-distance artifacts are unassigned; the cause is not determined. Kaveh requested a local GEBCO baseline (default page without NASA imagery streaming) as the next comparison step.
- **Long return route** (post-alignment): 10251 frames, 5 tile crossings, outbound to 13.5216E. Camera [0,2,0] and pivot [0,0,0] fixed throughout. Maximum centre error 1.24345e-13 degrees. Finite-disk movement peak 0.583325 scene units. Zoom levels 2-9 and Home exercised. Return leg produced zero additional DEM requests — all tiles served from PRISM LRU cache (browser HTTP caching disabled throughout).
- **Local GEBCO baseline comparison** (Astra, post-local-baseline change): default local mode — zero NASA requests, WMS absent, overlayOpacity 0, GEBCO metadata palette matches, 23 commits, max reconstructed height delta 0.0109 m, source unchanged, no page errors. NASA opt-in (`?imagery=nasa`) — WMS present, opacity 1, 71 NASA requests, 23 commits, max 0.0111 m, no page errors. Shared renderer SHA256 unchanged (722b464e...b85f).
- **Evidence**: `C:/Users/kv/AppData/Local/Temp/prism-bathymetric-rigid-yaw-20260922/` — review-pan-relief.json, review-pan-relief.mjs, trial-visible.json (baseline); review-pan-relief-aligned-{east,north,oblique,turning}.json (post-alignment); review-yaw-aligned-scale6.json, review-yaw-aligned-scale30.json (yaw sweeps); review-motion-aligned.json (long return route); review-pan-relief-local-gebco.json, review-pan-relief-nasa-comparison.json (local baseline); review-depth-precision.json, depth-scale6-near0.0001.png, depth-scale6-near0.02.png (frozen-frame depth); review-pan-near002.json (pre-production moving); review-pan-depth-production.json (production pan); review-yaw-depth-scale6.json, review-yaw-depth-scale30.json (corrected-camera yaw); astra-flight-depth.log, astra-flight-depth/.last-run.json (depth-correction regression).

### Prior delivery validation (streaming, 2026-09-21)

Independent browser checks (Astra, Chrome 153.0.8010.52, ANGLE/NVIDIA GeForce RTX 5080 Laptop GPU D3D11, 1440x900, browser HTTP cache disabled):

- **Route**: 42.9N from ~5.9E to ~13.5E, beyond old 11.975E boundary. Six z8 centre tiles (132/97 through 137/97). Camera [0,2,0], geometry UUID unchanged. ~3910 RAF intervals, median 8.3 ms, p95 8.4 ms (sampled RAF timing on this machine, not a universal GPU benchmark).
- **Streaming**: prefetched 8/137/97 entered atlas without refetch. Return leg zero additional DEM requests — all tiles served from LRU cache (cache hits 11284 to 21328). Outbound/return ~994 CPU buffers, ~361 atlas layers each; sampled JS heap ~345-348 MB (not physical VRAM). 1665 DEM + 386 WMS requests total; 0 simultaneous same-URL duplicates (concurrent in-flight dedup); peaks DEM 6, WMS 8.
- **Alignment**: DEM centre max error ~1.15e-13 degrees. Overlay pan offset stays valid through z9-to-z8 ascent and z8-to-z9 descent (geographic centre comparison, no cross-zoom pixel mixing). Dateline NASA pixel samples at 179.4/-179.4 around centre 179.9 at 16.5S pass. Browser latitude-82 check retains location; navigation clamped at +/-90 at the time of this run. Polar terrain/coverage was not comprehensively tested. (Note: navigation was changed to continuous coordinates with canonical 180° Y wrap after this evidence was collected; this paragraph records the then-current clamped behavior.)
- **Tiles**: local GEBCO level directories 0-9 exist; the real flight used raw `.bin` tiles through z9 (`RAW_TILE_MAX_ZOOM=9`). The retained LZ4/worker fallback was not exercised by this route.
- **User acceptance**: Kaveh replied "Handling and scale feel right" (user-observed acceptance of handling and scale, not blanket technical or scientific acceptance).
- **No flight page errors, WebGL errors, or startup atlas warnings.** Main cardinal/+/- and NASA recipe checks pass. Main logs retain CSS color input-format warnings (not corrected). Visible screenshots show temporary dark imagery gaps while NASA tiles arrive; bathymetric relief remains present. Distant finite grid edges may be visible.
- **Evidence**: `C:/Users/kv/AppData/Local/Temp/prism-bathymetric-streaming-20260921/` — review-transition.json, review-dateline.json, review-visible.json, review-main.json, experience-acceptance.json, astra-regression-console.txt, writer-camera-final-console.txt.

### Regression suite results (lattice-alignment increment, 2026-09-22)

| Suite | Count | Result |
|-------|------:|--------|
| Unit (navigation + streaming) | 51 | 51 passed |
| Camera (full suite, 6 workers) | 33 | exit 1; 6 trace-confirmed teardown failures (full stdout counts truncated) |
| Camera (isolated rerun, 1 worker) | 6 | 5 passed, 1 skipped (51.8s, exit 0) |
| Flight camera (lattice-alignment, 1 worker) | 20 | 20 passed (5.1m, exit 0) |
| Flight camera (depth-correction, 1 worker) | 21 | 21 passed (5.4m, exit 0) |
| Controls (dem-controls + exaggeration-sync) | 10 | 10 passed |
| Smoke (app-loads + minimal-autoload) | 7 | 7 passed (53.1s combined) |

Flight camera lattice-alignment (Astra, 1 worker, 5.1m): all 20 tests passed. Tests include default local mode (zero outgoing NASA requests + exact metadata ramp match), explicit NASA option (WMS present + GIBS requests), controls/lifecycle, rigid yaw, production LOD invariance, circular disk, forward motion. Log: astra-flight-final.log, artifacts: astra-flight-final/.

Flight camera depth-correction (Astra, 1 worker, 5.4m): all 21 tests passed, 0 failed, 0 skipped. Adds depth-precision regression test (three-render comparison at near=0.05/0.02/0.0001 with Float32 projection invariance verification). Log: astra-flight-depth.log, artifacts: astra-flight-depth/.last-run.json.

Camera full suite: `.last-run.json` lists 6 test IDs with trace-confirmed teardown failures. Terminal stdout was truncated before the final summary line; exact pass/skip/fail counts from stdout are not available. The failed-run browser traces also include invalid shader-program messages; the isolated rerun log did not reproduce them — cause unassigned. Isolated rerun (Astra, 1 worker, 51.8s): all 6 tests re-ran, 5 passed and 1 skipped, no teardown failures. The six teardown failures and shader-program messages remain unresolved; the isolated rerun is not claimed as a root-cause fix. Log: astra-camera-isolated.log. Console warnings: CSS rgb() color format in grapick.min.js (not corrected).

New unit tests in this increment: default-off integer-rounding preservation, opt-in stride-multiple alignment, phase consistency across adjacent commits, committed snap residual bounded by half-stride, production renderer lattice snap with UV=1 endpoint boundary coverage and default-off range preservation. The z9-to-z8 production fixture now uses `DEMTileRenderer.prototype._snapMosaicOrigin` (no mock formula duplication).

### Prior regression suite results (rigid-parent-yaw increment, 2026-09-22)

| Suite | Count | Result |
|-------|------:|--------|
| Unit (navigation + streaming) | 46 | 46 passed |
| Camera (full suite, 6 workers) | 33 | 32 passed, 1 skipped (5.1m) |
| Controls (dem-controls + exaggeration-sync) | 10 | 10 passed |
| Smoke (app-loads + minimal-autoload) | 7 | 7 passed (45.2s combined) |

Camera skipped: `camera-transitions.spec.mjs:284` "Go to layer frames camera smoothly" — conditionally skipped when the goto-layer-bar element is hidden. No failures, no teardown timeouts in this run.

New unit tests in that increment: explicit pitch/roll quaternion invariant, heading-independent camera quaternion, goHome pitch/roll restore, zoom-change cold-LOD centre tracking, dateline normalization. New browser tests: rigid-yaw camera independence (5 headings), heading-invariant LOD (6 headings), circular disk metric boundary (actual vertex positions × mesh scale), forward motion geographic displacement with pivot at origin.

### Prior regression suite results

| Suite | Count | Result |
|-------|------:|--------|
| Unit (navigation + streaming) | 41 | 41 passed |
| Camera | 29 | 27 passed, 1 context-teardown timeout, 1 skipped |
| Controls | 10 | 10 passed |
| Smoke | 7 | 7 passed |

Camera teardown timeout: `camera-transitions.spec.mjs:172` "tracking visibility toggle does not move camera" — context teardown exceeded 60 s in the 6-worker full run. Controls: `dem-controls.spec.mjs:45` "VGG switch rebuilds same DEM controls" logged a `THREE.WebGLProgram: Shader Error 0 - VALIDATE_STATUS false` console error. Skipped case: `camera-transitions.spec.mjs:284` "Go to layer frames camera smoothly" — conditionally skipped at line 294 when the goto-layer-bar element is hidden.

Astra's isolated rerun (1 worker, 16.6 s, exit 0) re-ran "tracking visibility toggle" and "VGG switch rebuilds same DEM controls"; both passed with no shader error logged. The teardown timeout and shader error were not reproduced in isolation.

## Known visual issue: pan-relief trembling

**Status**: two corrections applied — lattice-aligned pan (sampling stability) and near-clip depth precision (depth-buffer resolution). User accepted the corrected local GEBCO experience for locally loaded tiles. Bounded local double-checks complete. NASA streaming/prefetch/cache is a separately scoped future phase.

At forward speed > 0, bathymetric relief was observed to ping-pong between two apparent sampled landscapes within 1-2 seconds, with or without heading changes.

**Root cause**: the vertex shader samples at `mosaicOrigin + uv * planeSize` (atlas vertex shader `main()` in DEMTileRenderer.js). With vertex spacing of `planeSize / (N−1)` source pixels (≈ 2.002 at default 1024; varies with resolution), an integer `mosaicOrigin` shift of 1 pixel moves the sampling grid by ~0.5 vertex intervals at default — the worst case for sub-Nyquist aliasing. Adjacent origin values sample different source pixel neighborhoods on steep gradients.

**Baseline diagnostic** (Astra, scale 6/z7, heading east, 5 km/s, 9 seconds, 32 mosaic-origin commits): across 221 fixed geographic landmarks, immutable source tile heights were unchanged (direct sampleAtMosaic returned identical values). No landmark's DEM tile layer was missing from the atlas during the capture — this confirms source data stability for those specific probed landmarks, not universal coverage. The trembling was caused by reconstructed triangle interpolation: CPU reconstruction of vertex shader sampling (actual Float32 UVs and resident `sampleAtMosaic` values, with linear texel filtering equivalent to the GPU atlas path) showed height changes up to 162.0003 m at 43.5N/7E on single-pixel origin shifts. This is a CPU-side reconstruction of the interpolation mechanism, not a GPU readback or measured screen-space pixel comparison.

**Implementation**: `_latticeAlignedPan` opt-in (default false) causes `_snapMosaicOrigin` to quantize `mosaicOrigin` to the nearest vertex stride (`planeSize / _planarSegments`; ≈ 2.002 at default 1024, varies with resolution) instead of the nearest integer pixel. Both commit paths (`updateAtlasView` and `_renderTilesAtlas`) use the snapped origin, with tile range derived from the snapped value (including the UV=1 endpoint) to prevent boundary-tile omission. The `_renderedOffset = alignPixels - mosaicOrigin` identity holds for both rounding modes, so `getOffsetDelta()` returns the correct mesh displacement residual. Snap residual increases from ≤0.5 to ≤ half stride, covered by mesh displacement. Default-off preserves the original integer-rounded tile range for all non-flight callers. Enabled in the flight spinoff via `dem._latticeAlignedPan = true` (TerrainScene.js). No shader change was required.

**Post-implementation diagnostic** (Astra, same route — scale 6/z7, heading east, 5 km/s, 9 seconds, 221 landmarks): 23 origin changes now in 2048/1023-stride multiples. Maximum reconstructed height change across commits was 0.0111 m (CPU reconstruction), versus 162.0003 m at baseline. Source height changes 0, missing landmark layers 0. This is a CPU-side interpolation measurement; it does not constitute GPU readback or visual acceptance.

**Visual feedback (lattice alignment)**: Kaveh reports near relief "Way better" with the lattice-aligned fix — much more stable near terrain. Remaining trembling artifacts are farther away, rarer, with small jumps. This is partial improvement, not blanket acceptance. Kaveh requested a local GEBCO baseline as the next comparison step (see below).

**Visual feedback (pre-depth-correction, local GEBCO baseline)**: Kaveh reports texture is now stable. Lower third is greatly improved. Remaining flicker follows large height differences between neighbouring vertices — steep adjacent-vertex gradients on distant terrain — and is consistent across F/R zoom scales. This feedback was collected before the near-clip depth-precision correction.

**Visual feedback (post-depth-correction acceptance)**: Kaveh: "Clearly steadier.. Attach your seat-belt, no noticeable flickering, whatever F or R values.. Stick to this. We reached a great consensus for locally loaded tiles." This is user acceptance of the corrected local GEBCO experience for locally loaded tiles, not a claim of worldwide coverage or sustained performance under all conditions.

## Local GEBCO baseline (2026-09-22)

Following Kaveh's visual feedback, the default flight page now uses the local GEBCO elevation-colour gradient without NASA imagery streaming. NASA Blue Marble WMS is retained as an explicit comparison option via `?imagery=nasa`.

**Change**: `TerrainScene.js` uses `_surfaceMode` enum (`'gebco'|'nasa'|'wireframe'`), replacing the earlier `_imagery` string. WMS overlay is lazy-initialized on first NASA selection via `setSurfaceMode('nasa')`. Default mode (`gebco`) keeps `overlayOpacity=0`, revealing the GEBCO gradient. `main.js` reads `?imagery=nasa` from the URL and passes it as `opts.imagery` to set the initial mode. See the [Surface Mode](#surface-mode) section for full details.

**Imagery modes**:
- Default (`/programs/bathymetric-flight/`): local GEBCO tiles with elevation-colour gradient. No WMS instance, no NASA/GIBS network requests.
- Explicit (`/programs/bathymetric-flight/?imagery=nasa`): NASA Blue Marble WMS draped on DEM terrain. Same registration, disposal, and `refreshFromDEM` path as before.
- Wireframe debug: same geometry rendered via LineSegments companion (native `gl.LINES`) with 7-stop debug ramp (selected via HUD dropdown or `setSurfaceMode('wireframe')`).

**Browser test coverage**: `bathymetric-flight.spec.mjs` includes tests for both modes: default local mode verifies GEBCO gradient active (overlayOpacity=0, no WMS instance) and zero GIBS requests during load and motion; `?imagery=nasa` verifies WMS overlay creation and GIBS requests.

**Validation** (Astra, 2026-09-22): first local/NASA comparison completed. Local mode: zero NASA requests, WMS absent, overlayOpacity 0, GEBCO metadata palette matches, 23 mosaic-origin commits, max reconstructed height delta 0.0109 m, source unchanged, no page errors. NASA opt-in (`?imagery=nasa`): WMS present, opacity 1, 71 NASA requests, 23 commits, max reconstructed height delta 0.0111 m, no page errors. Shared renderer unchanged (SHA256 722b464e...b85f). Evidence: review-pan-relief-local-gebco.json, review-pan-relief-nasa-comparison.json.

## Depth-precision correction (2026-09-22)

Flight camera near clip changed from 0.0001 to 0.02 (main.js). Far clip remains 200. No shared module, shader, sampler, filtering, exaggeration, LOD, or grid changes.

**Mechanism**: with 24-bit depth buffer and near/far ratio 5e-7 (0.0001/200), the depth buffer has poor precision at mid-to-far screen distances. The frozen-frame diagnostic shows this produces visible pixel changes concentrated on distant steep terrain without any change to geometry or sampling. near=0.02 improves the near/far ratio to 1e-4 (200x better precision). Surfaces within 0.02 scene units of the camera are clipped. The frozen-frame evidence supports depth ordering as a contributor to distant-terrain flicker; it does not exclude other artifact sources.

**Frozen-frame evidence** (Astra, review-depth-precision.json): same geometry, indices, source, Float32 X/Y projection — only near clip changed. Hardware 24-bit depth, RTX 5080/D3D11. At scale6, near=0.02 vs 0.0001: >8/255 channel changes in 17,450 middle-third pixels but only 13 bottom-third pixels. At scale30: 10,414 middle vs 5 bottom. Repeated baseline renders differed by at most 1 channel level (one 9-level pixel at scale6). near=0.005, 0.02, and 0.05 all produced comparable improvements. This demonstrates changed visibility without any resampling; it does not by itself prove all motion artifacts are resolved. Evidence: review-depth-precision.json, depth-scale6-near0.0001.png, depth-scale6-near0.02.png.

**Moving diagnostic (pre-production, near=0.02)** (Astra, heading 135°, scale6): 21 mosaic-origin commits, source height change 0, missing landmarks 0, maximum reconstructed height delta 0.0268 m (CPU reconstruction on this route), z7 throughout, fixed camera [0,2,0] and pivot [0,0,0], 0 NASA requests, no page errors. Evidence: review-pan-near002.json.

**Moving diagnostic (production source, near=0.02)** (Astra, heading 135°, scale6): 22 mosaic-origin commits, source height change 0, missing landmarks 0, maximum reconstructed height delta 0.0270 m (CPU reconstruction), z7 throughout, fixed camera [0,2,0] and pivot [0,0,0], 0 NASA requests, no page errors. Route-specific maxima are not universal bounds; prior east-heading routes showed 0.0111–0.0182 m.

**Browser test**: `bathymetric-flight.spec.mjs` "depth precision: near=0.02 reduces distant steep-terrain artifacts vs 0.0001" — renders at near=0.05 (high-precision reference), near=0.02 (production), and near=0.0001 (old), all with identical geometry and verified Float32 X/Y projection entries. Counts distant-terrain pixel errors (>8/255 channel delta) against the reference. Asserts old near=0.0001 produces >100 distant errors and production near=0.02 produces <10% of old errors. Camera restored in finally block.

**Corrected-camera yaw sweeps** (Astra, near=0.02/far=200): scale6/z7 and scale30/z4, 9 headings 0-360°, both locked-level and production sweeps. Fixed camera [0,2,0], pivot [0,0,0]. Zero DEM requests in every sweep. No GL errors. Evidence: review-yaw-depth-scale6.json, review-yaw-depth-scale30.json.

**Production pan check (corrected camera)** (Astra, heading 135°, scale6, production source): 22 mosaic-origin commits, source height change 0, missing landmarks 0, maximum reconstructed height delta 0.0269756936 m (CPU reconstruction), z7 throughout, fixed camera [0,2,0] and pivot [0,0,0], 0 NASA requests, no page errors. Evidence: review-pan-depth-production.json.

**Flight camera regression** (Astra, 1 worker, depth-correction increment): 21 tests, 21 passed, 0 failed, 0 skipped (5.4m, exit 0). Evidence: astra-flight-depth.log, astra-flight-depth/.last-run.json.

## NASA imagery stabilization (2026-09-23)

Working-tree WIP on master HEAD 5ea767dd (parent 5bc2a63e). Not a clean release or staged commit. Five files modified: `WMSOverlayRenderer.js` (ce10432d), flight `TerrainScene.js` (771e4f2d, NASA callbacks/getter only), two new test files, this note. All protected file hashes match the accepted baseline, including DEMTileRenderer, navigation, main, LayerSync, SceneFactory, and three original flight tests. TerrainScene's update/navigation/geometry tail is byte-identical to pre-authoring. NASA remains explicitly opt-in (`?imagery=nasa`); default local GEBCO mode makes zero NASA requests. Missing valid NASA coverage remains BLACK by user decision.

### Mechanism

Reuses the existing NASA GIBS WMS 1.1.1 EPSG:4326 BlueMarble source, geographic z/x/y/style/time tile identities, decoded Image LRU (1024 cap), and persistent 2048x2048 CanvasTexture.

- **Single pump scheduling**: `_pumpQueue` synchronous loop starts fire-and-forget `_runTileLoad` calls. Each load's `finally` block deletes pending, and if the tile is uncached, still at the current zoom, not disposed, and its key is in `_lastDemandKeys` (current demand), requeues it with priority re-sort; then pumps again. Replaces per-call waiting workers.
- **Visible-first priority**: `_tilePriorityScore` scores tiles by visibility (intersects current drape bounds) and centre distance. Visible tiles load before margin tiles. Same scoring for initial sort and requeue re-sort. Settled margin capped at one source tile width.
- **Continuous travel**: `continuousTravel` opt-in (flight only, default off for shared callers) checks visible demand at 500 ms throttle while geography is changing.
- **Image loader**: anonymous `_loadImage` with 15s timeout. A recursive onerror loop was introduced during this review (empty-src error callback re-entering onerror; reproduced at 82069 src assignments in 250ms) and caught/fixed before delivery: handlers detached before clearing `img.src`; onerror no longer resets src. Exponential 2s-to-30s capped retry backoff; no permanent blacklist. Bounded failure map (1024 cap).
- **Regional recovery**: `_scheduleRecovery` scopes wakeups to current regional demand tiles (not all failures). Permits earlier timer to preempt a later one via `_recoveryTarget` comparison. Called in both the `needed === 0` early return and normal queue scheduling paths (cooldown-pan-stop coverage).
- **Compositor**: defers canvas clear until drawable coverage exists, preserving pending GPU upload. Existing ancestor fallback plus bounded cache scan for finer tiles (`_findCachedDescendants`, including >2-level jumps). Finer paints over coarser. Publishes square canvas geography (centred at requested latitude) via `onTileComposite`.
- **Registration**: `_demCommittedBounds` reads committed `mosaicOrigin`/`_renderedZoom`/metadata. Both NASA `onTilesRendered` callback and the live `_getDrapeGeoBounds` getter use it. DEM shader, setter, terrain sampling, geometry, depth, and controls untouched.
- **Disposal**: clears `_fetchQueue`, `_lastDemandKeys`, `_recoveryTimer`, `_recoveryTarget`, `_fetchQueueBounds`. Guards deferred work in `_runTileLoad` catch (disposed/aborted check) and finally (demand-scoped requeue only).
- **Texel-grid alignment**: canvas geographic origin snapped via `Math.round(west / texelDeg) * texelDeg` where `texelDeg = lonRange / 2048`. Shared tile edges land on integer canvas pixels, eliminating Canvas2D edge-antialiasing seams from fractional draw positions. `_settleComposite` uses the current committed DEM extent for presentation while retaining extended tiles for demand/prefetch. Flight `onTileComposite` applies the matching `overlayPanOffset` correction after the DEM setter. Alignment is gated by `continuousTravel` (default false); shared PRISM callers retain unmodified compositor behaviour.
- **Ping-pong resolution**: travel/settle presentation widths had alternated between committed and extended extents (e.g. 180/225 or 22.5/28.125 degrees); combined with rounded tile positions from an unsnapped canvas origin, this shifted actual source pixels by ~0.4-0.49 terrain grid units. Bounds-only checks had missed that. Settle now consistently uses committed extent for presentation. Uniform #808080 tile composites reproduced 4,055 dark seam pixels (minimum channel 99) under fractional placement; aligned placement produces zero deviations.

### Verified checks

All execution by Astra. Production source frozen throughout testing.

- **WMS unit (final aligned)**: 26 passed (32.4s, hash ac6d1a18). Adds drawImage-observer registration oracle (exact/ancestor/descendant source BBOX mapping through recorded crop/dest/transform into canvas pixel, error < 1e-6 both axes), seam regression (alpha != 255 treated as failure, zero deviant pixels), and tightened settle demand (fractional drape bounds, all margin keys in demand, live keys in demand, both direct and warm-cache publications). Plus prior 23 cases: real Image timeout/error/abort cleanup, stopped retry, regional recovery, full delayed A-B-A with positive drain/priority/dedup/held transports, reversed arrivals with exact canvas RGB, dateline/black gaps, ancestor/finer reuse through 3 levels, cache/failure bounds, disposal. Log: nasa-unit-aligned.log.
- **NASA browser (final aligned)**: 5 passed (25.5s, hash 959d87f7). Adds uniform geographic alignment case: fixed scale 6, speeds 1 and 20 km/s, warm gate requiring all demand keys cached with zero pending/queue, shader uniform registration in both lon and lat axes, separate speed-1/speed-20/stop frame counts, single width at fixed zoom. Plus prior 4 cases: WMS opt-in construction, default local zero-NASA, disposal, simulated flight scenario (motion decode/publication, held reverse arrivals after stop, strict equal-size mapping < 1e-6, changed-size canvas/bounds coherence, no concurrent duplicate URL). Log: nasa-browser-aligned.log.
- **Local regression (final aligned)**: 71 passed (1.1m). 51 navigation/streaming unit + 20 original flight browser excluding old NASA smoke. Includes default zero-NASA, rigid yaw, LOD, lattice alignment, lifecycle, and depth assertion. Log: regression-local-aligned.log.
- **Shared DEM controls** (first-delivery evidence): 10 passed (2.3m). Log: regression-dem-controls.log. Live main WMS/GEBCO recipe: 63 responses, no page/GL errors, `continuousTravel=false`, same persistent texture, 13 geometries / 3 textures stable, disposal cache 0 / texture false / pending 0. Evidence: review-main-wms-verified.json.

### Live/simulated evidence

Evidence directory: `C:/Users/kv/AppData/Local/Temp/prism-nasa-stabilization-20260923`. Playwright 1.58.2; isolated Chrome 153.0.8010.52, ANGLE RTX 5080 Laptop GPU / D3D11, 1440x900, DPR 1; HTTP cache disabled.

**Live NASA delivery** (real HTTP requests to NASA GIBS, subject to remote service latency):
- **review-travel-aligned.json** (final aligned source, live regional route 46.858s): arrival → 20 km/s oblique travel → turn → moving zoom 6 to 0.5 → 8s stopped pending → return → pause/recovery. 204 request events, 201 HTTP 200 responses, 3 cancellations, 0 simultaneous duplicate URLs, 0 page/GL errors. Peak 6 concurrent request events during same-millisecond cancellation ordering; 4 logical loader slots. 81/81 exact visible tiles on return; 64/81 at close-zoom stop (coarser imagery). 18 return request events, none already decoded at return start. 2 geometries / 3 textures stable.
- **review-ping-aligned-live.json** (23.970s): 152 request events, 145 observed HTTP 200, 4 aborted, 3 unrecorded at cutoff. Positive moving/stopped source-pixel mapping at scales 30/6. Max adjacent mapping jump below 8e-12 grid units. No page/GL errors.
- **review-browser-arrival-verified.json** (first-delivery evidence): default scale 30 entry, local GEBCO zero NASA; NASA mode 4 decoded at 1.4s, 44 decoded at 6.6s; 49 request events, 0 page errors, coherent viewed screenshot. Initial black regions visible; later capture shows continuous imagery. Not a controlled speed benchmark against earlier service timing.

**Synthetic / simulated** (Playwright-driven, NASA requests intercepted or absent, uniform fill tiles):
- **review-ping-aligned-sim.json**: explicitly simulated; max adjacent jump below 9e-12.
- **review-ping-seams.json**: zero deviant interior pixels (uniform #808080 tiles, fractional view origin).
- **review-dateline-aligned.json**: simulated 179.4E → 179.663W, 191 events, 0 duplicates/errors; moving/zoom/stopped-arrival mapping error below 7e-15 UV. Intentional origin shift below half texel is compensated. Visible-key counter is not wrap-aware; its zero is not zero imagery.

**Summary record**:
- **astra-nasa-pixel-review.json**: compact review record covering both live and simulated runs, seam verification, and test results.

**Settings**: Astra gpt-6-astra/max confirmed by Kaveh's current UI indicator (not tool-introspected). Writer: Claude Code CLI 2.1.79, full claude-opus-4-6 verified via `/status`, max from runtime banner/status footer. Logical session c59f829c-08b9-42bb-88ca-7a2d1f44d6aa. One pinned writer, Astra reviews/checks; writer held after delivery, not exited.

### Acceptance status

**Engineering validation**: complete for the scoped tile scheduling, cache, compositor, recovery, disposal, registration, texel-grid alignment, and seam corrections. Verified by Astra across 26 unit, 5 browser, 71 local regression tests, and live/simulated evidence.

**Seam and motion stability**: resolved. User confirmed after reload: "Lines gone; motion remains stable." Uniform #808080 tile composites that reproduced 4,055 dark seam pixels under fractional placement now produce zero deviations. Adjacent source-pixel mapping jump below 8e-12 grid units. This confirms the two reported symptoms (seam lines and presentation-width ping-pong) are fixed; it is not universal service/performance acceptance.

**User experience**: Kaveh accepted the GEBCO terrain (see depth-precision correction above). NASA imagery seams and motion instability confirmed resolved. Broader NASA imagery experience acceptance (service latency, coverage gaps, performance under all conditions) remains subject to continued use. The two URLs for comparison:

    http://localhost/prism/programs/bathymetric-flight/
    http://localhost/prism/programs/bathymetric-flight/?imagery=nasa

### Executable checks

Requires the PRISM repository served at `/prism/` (Apache/XAMPP). All Astra runs used the locally installed Playwright 1.58.2 and installed Chrome 153.0.8010.52 (channel `chrome`, not downloaded Chromium), with an external config at the evidence directory that sets channel chrome, 1440x900 DPR 1, retries 0, no webServer. PowerShell syntax:

```powershell
$nasaEvidence = 'C:/Users/kv/AppData/Local/Temp/prism-nasa-stabilization-20260923'
```

WMS unit tests (26 cases, includes real 16s `_loadImage` timeout):

```powershell
node node_modules/@playwright/test/cli.js test tests/unit/wms-overlay-streaming.spec.mjs `
  --config="$nasaEvidence/review-playwright.config.mjs" `
  --workers=1 --reporter=line --output="$nasaEvidence/wms-unit"
```

NASA browser tests (5 cases, uniform alignment + simulated scenario):

```powershell
node node_modules/@playwright/test/cli.js test tests/camera/bathymetric-flight-nasa.spec.mjs `
  --config="$nasaEvidence/review-playwright.config.mjs" `
  --workers=1 --reporter=line --output="$nasaEvidence/nasa-browser"
```

Local regression (71 tests: 51 unit + 20 original flight browser, excludes old NASA smoke):

```powershell
node node_modules/@playwright/test/cli.js test `
  tests/unit/bathymetric-flight-navigation.spec.mjs `
  tests/unit/bathymetric-flight-streaming.spec.mjs `
  tests/camera/bathymetric-flight.spec.mjs `
  --config="$nasaEvidence/review-playwright.config.mjs" `
  --workers=1 --reporter=line --output="$nasaEvidence/regression" `
  --grep-invert "imagery=nasa"
```

The external config (`review-playwright.config.mjs`) isolates these runs from the repo-global `playwright.config.mjs` (which defaults to 6 workers, `outputDir: './test-results'`, and CI webServer).

## Stable DEM target zoom (2026-09-26)

_Historical (latitude-shaped era):_ At latitude ±36.87°, `lodRange = 72 / cos(lat)` (the viewScale 30 reference case) crossed 90°, causing `getMaxZoomForCoverage` to select z4 (180° coverage) or z5 (90° coverage) depending on which side of the boundary the camera sat. The old selector re-evaluated each `syncStandaloneDEM` call; panning at constant viewScale across the boundary switched the zoom level, producing visible mesh scale jumps. With fixed circle at scale 30, the lodRange exceeds z5 coverage at all latitudes, so z4 is consistently selected; the z4/z5 oscillation is no longer possible.

`syncStandaloneDEM` now treats `dem.zoom` as a stable target when a `viewScale` parameter is passed. Zoom is re-evaluated at initialization (first call) and when viewScale actually changes (R/F keys); `_targetLocked` stays true throughout. Pure panning preserves the current zoom. The 100ms cadence-gated dirty consumer commits partial atlas fills while stationary, publishing available tiles with parent LOD fallback via `_findParentInAtlas`. Parent fallback retains the current target's domain — z4 parent data do not expand a z5 target to 180°; usable children replace parent tiles while stationary. Missing-data retaining fallback shows parent tiles at coarser resolution — this is not target convergence; the target zoom is fixed until viewScale changes. The approved target domains are z4 (180°) and z5 (90°); at viewScale 30 and the default startup latitude (~42.9°N), the flight initializes at z4 (poleward of the boundary), but latitudes equatorward of ±36.87° legitimately initialize to finer z5 at the same viewScale. When viewScale changes, explicit detail and fallback replacement can change the visible surface. Shared atlas publication (`updateAtlasView`) gained a `useAtlas` guard, parent-fallback path, `tileAtlas` binding, `_renderedOffset` identity commit, and GL-not-ready dirty marking — these affect all callers. `_renderVersion` invalidation was modified: the version now bumps at `renderTiles()` entry before scheduling timers. The main viewport's existing `_syncDEM` selection policy is untouched.

Regression suite: 18 tests in `tests/unit/dem-stable-target.spec.mjs` covering stable pan across the LOD boundary, viewScale re-evaluation, immediate target-domain publication with parent fallback, production `updateAtlasView` guards/binding/parent maps, dirty consumption cadence, stale version guard, GL-not-ready dirty marking, and disposal. Combined with 39 existing focused tests: 57 passed. At N=1536 the extra routes were Wireframe; GEBCO and Wireframe both at N=1024. Full evidence: `C:\Users\kv\AppData\Local\Temp\prism-stable-dem-target-20260926-3476ea91\REPORT.md`.

## Atlas indirection map and CPU-path cost (2026-09-28)

Raising the mosaic exposed a hard architectural cliff, diagnosed by instrumenting the live page.

**Symptom.** At mosaic 8192, moving or streaming pinned the main thread at **98.5% blocked, 3 FPS**, releasing only once tiles settled. At 4096 the same effect was mild; at 2048 absent.

**Cause chain.** The GPU atlas shader carried a fixed `uniform int tileLayerMap[256]` (plus `parentLayerMap`, `parentZoomDiff`), and `_renderTilesAtlas` fell back to CPU whenever `tilesX * tilesY > 256`. Visible tile counts are `mosaic/256 + 1` per side: 2048 → 81 (atlas), **4096 → 289**, **8192 → 1089** — so every mosaic ≥ 4096 fell permanently onto the CPU path. There, `syncStandaloneDEM` called `publishCachedCPUView()` **once per frame, ungated** (unlike the atlas dirty-consume branch beside it, already gated to 100 ms), and each call did a full `fill(NaN)` + per-tile re-copy + resample + full texture upload — O(mosaic²). Measured: `terrain.update` 281.6 ms/frame, 99.1% of wall time, with the 8192² texture re-uploaded every frame. Main PRISM is immune because `publishCachedCPUView` has exactly two callers, both inside `syncStandaloneDEM` — the flight's own path.

**Fixes, in order of effect.**

1. **Indirection map as a lookup texture** (`_tileMapTex`, RGBA32F, `r` = tile layer, `g` = parent layer, `b` = parent zoom diff). Dimensions track the visible grid exactly (`width = tilesX`), so the shader's `texelFetch(tileMap, ivec2(gx, gy), 0)` and the JS flat index `fi = gy * tilesX + gx` address the same texel — which let the scratch arrays and `_findParentInAtlas` stay unchanged, with packing only at commit. Both `> 256` gates now test `_tileAtlas.maxLayers` instead: the real, physical limit, since every visible tile needs its own atlas layer.
2. **Assembly reuse** in `publishCachedCPUView`: the assembly depends only on zoom, tile range, buffer size, wrap mode and which tiles are cached — never on `renderOffset` — so panning within one tile range re-derived identical content. Keyed on all of those plus a `_tileEpoch` counter (bumped at all four `tileCache.set` sites) and a buffer-identity check; `_renderTilesInternal` clears the key since it overwrites the same buffer in place.
3. **Cadence gate** on pan-driven CPU publishes in `syncStandaloneDEM` (`CPU_PUBLISH_MIN_INTERVAL_MS = 100`), zoom changes exempt so no frame renders at the wrong level.

**Measured** (Chrome 5080, panning with tiles settled):

| mosaic | before | after |
|---|---|---|
| 8192 | 5.8 FPS, 98% blocked, CPU path | **120 FPS, 0% blocked**, atlas path |
| 4096 | 117 FPS, 1.2% blocked, CPU path | **120 FPS, 0% blocked**, atlas path |

At 8192 the atlas path is now entered with 1056 visible tiles, a 33×32 map texture, `terrain.update` at 0.02 ms, and **zero** CPU publishes or CPU assemblies over a 10 s pan.

Fixes 2 and 3 alone were measured and found insufficient — assembly reuse hit only 22% even over settled tiles (prefetch keeps bumping `_tileEpoch`), and each publish still cost ~207 ms because `_sampleToSnapshot` plus a 256 MB upload is irreducible. They are retained as the CPU-path floor; the texture map is what removed the cliff.

**Remaining limit — a hardware ceiling.** Every visible tile needs its own atlas layer, and `GL_MAX_ARRAY_TEXTURE_LAYERS` is **2048** on this GPU (D3D11/ANGLE caps array slices there; `TileAtlas` already allocates the hardware maximum and reports "2048 layers (hw max 2048)"). Visible counts are `(⌊mosaic/256⌋ + 1)²`: 2048 → 81, 4096 → 289, 8192 → 1089 — all fit. **16384 → 4225 does not**, so it falls back to CPU assembly. Measured 2026-09-28 at 16384: `useAtlas: false`, 1.5 FPS, 99.7% blocked, `terrain.update` 307 ms, 1 GB snapshot buffer (allocation succeeds — no OOM halving). The mosaic select labels that option accordingly rather than disabling it, since it renders correctly, just slowly.

Raising it further would need 2×2 tile packing (4 source tiles per 512×512 atlas layer → 4225/4 ≈ 1057 layers, which fits), touching `TileAtlas` layout and the shader's layer/quadrant UV maths. Not obviously worth it: against 8192, a 16384 mosaic is 2× sharper at wide and medium zoom but **identical at deep zoom**, where both saturate at the dataset's `maxZoom = 9` — for 4× the tiles, buffer and VRAM. The residual wide-zoom softness is an *extent* problem (132° of Earth in one flat raster), whose proper fix is per-tile LOD, not a larger flat mosaic.

### Logging

`main.js` calls `setLogLevel(LogLevel.NONE)` and `configureLogger({ keepHistory: false })` at startup. `Logger.js` auto-configures to `LogLevel.DEBUG` when the hostname is `localhost`, and the shared streaming modules are chatty on the hot path (`DEMTileRenderer` alone has ~49 call sites), each doing a styled `console.*` plus a history-ring push plus a timestamp. Module-level config, so it affects only this document — `prism-app.html` loads its own instance. `?log=<none|error|warn|info|debug|trace>` re-enables it; direct `console.error` calls are unaffected either way.

## Exaggeration Controls

Two HUD slider+number pairs — **Topography exaggeration** (surface) and **Bathymetry exaggeration** (depth). Range 0–500, step 0.1, initial factors 4/4.

`TerrainScene.setExaggeration(surface, depth)` is the validated authoritative boundary:
- Rejects non-number types, NaN, Infinity (no-op, preserves previous values)
- Clamps finite values to 0..500, rounds to 0.1 precision
- Skips unchanged values (no callback, no dirty flag, no DEM call)
- Respects disposed state (silently rejects)
- Delegates to `DEM.setElevationExaggeration(surface, depth)` for split-uniform shader update
- Sets `_exagSamplingDirty` flag — coalesced once per frame before `perfMonitor.begin()`, avoids repeated sampling resets during slider drag
- Fires `onExaggerationChange(surface, depth)` callback — used by HUD to sync programmatic updates (skips focused number fields to preserve draft typing)

1× leaves source elevations unmultiplied before the existing metres-to-scene conversion (`1/METRES_PER_SCENE_UNIT`). 0 flattens only its corresponding domain (surface or depth independently). Geographic zoom (F/R keys) changes only horizontal extent; vertical gain is controlled exclusively by the exaggeration factors.

Number inputs preserve draft typing: `input` event applies finite values live without rewriting the field; `change`/`blur` normalize display and restore last valid on blank/NaN. Controls disabled until boot completes; all listeners cleaned at teardown.

**NASA imagery limit**: fresh GIBS imagery did not arrive in the bounded screenshot window during visual testing (no completed GIBS responses); prior bounded mode/state check issued 4 requests. NASA surface mode startup alignment (uniforms, frustumCulled, near/far) verified structurally; black imagery fallback is expected without tile delivery.

## Performance Monitor

PRISM's `PerformanceMonitor` (`src/ui/components/PerformanceMonitor.js`) integrated via direct import — no adapter, second context, or RAF loop. Toggle with the **Performance** button (top-right HUD). Opens in `all` mode at top-left; height capped at `calc(100vh - 244px)` with internal scroll.

### Metrics

| Label | Source | Unit/scope |
|-------|--------|------------|
| FPS | Frame count / elapsed (100ms window) | frames/s — RAF cadence |
| CPU work | `begin()` to `end()` delta | ms — CPU callback duration |
| CPU submit | `beginRender()` to `endRender()` delta | ms — CPU render-submission duration |
| JS Heap | `performance.memory.usedJSHeapSize` / 1024² | MB — approximate browser heap; N/A if API unavailable |
| GPU Time | `EXT_disjoint_timer_query_webgl2` async query | ms — actual GPU execution; N/A if extension unavailable |
| Potential FPS (est.) | `1000 / max(cpuWork, gpuTime)` paired from same issuing frame | fps — hypothetical estimate assuming ideal pipeline overlap; N/A when invalid |
| GPU %60fps | min(100, gpuTime / 16.67ms × 100) | % — capped at 100%; GPU time as share of fixed 60 FPS frame budget, not hardware occupancy or display utilization |
| VRAM | — | N/A (no allocation tracking wired) |
| Draw Calls | `renderer.info.render.calls` | count — latest `renderer.render()` invocation (auto-reset) |
| Triangles | `renderer.info.render.triangles` | K (rounded) — separate primitive count; present in all modes including wireframe (non-terrain sentinel geometry) |
| Lines | `renderer.info.render.lines` | K (rounded, `showLines` opt-in) — separate primitive count |
| Textures | `renderer.info.memory.textures` | count — object count, not bytes |
| Geometries | `renderer.info.memory.geometries` | count — object count, not bytes |
| GPU | `WEBGL_debug_renderer_info` | string — hardware or software backend identifier |

`renderer.info.autoReset` ownership unchanged (Three.js default `true`). CPU Load fallback suppressed (`showGpuFallback: false`), including its graph — separate from the estimate mode adaptation.

### Potential FPS (estimate mode)

The flight previously used `excludeModes: ['potential']` because the legacy `1000/renderTime` formula covered CPU submission time alone and was not a meaningful throughput indicator. The estimate mode replaces the exclusion with an explicit opt-in combined CPU/GPU formula.

Flight uses `potentialMode: 'estimate'`. Formula: `1000 / max(cpuWork, gpuTime)` where both values are paired from the same issuing frame. This is a hypothetical estimate assuming ideal CPU/GPU pipeline overlap — it is not a sustained-throughput guarantee, not a headroom measurement, and not capped by or predictive of the display refresh rate. On a 120 Hz display the RAF interval is ~8.33ms; the estimate may exceed 120 FPS — it reflects the compute bottleneck, not the achievable display cadence.

**Same-frame pairing**: `endGpuTimer()` stores a reference to the pending query entry. `end()` stamps the actual `begin()`-to-`end()` frame time (`this.frameTime`) on that reference as `cpuWork`. When the async GPU result arrives, `_processGpuQueries` pairs it with the CPU work already recorded on the same entry. CPU work already includes render submission; it is not added separately.

**Exclusions**: CPU work and submit are wall-clock `performance.now` durations that include any driver stalls or OS descheduling within the measured interval. GPU timer scopes only `renderer.render()`; texture uploads, buffer creation, and other GPU work outside that bracket are not captured. Display/scheduling overhead and work outside the `begin()`/`end()` boundaries are omitted.

**Rejection and invalidation**: stale queries (>500ms from issuing timestamp) and epoch-mismatched queries are silently discarded without replacing a still-fresh valid sample. Invalid GPU results (nonpositive, non-finite), invalid paired CPU durations (nonpositive, non-finite), disjoint events, unsupported timer, and displayed-sample expiry (>500ms since last valid issuing timestamp) call `_invalidateEstimate()`, which clears `potentialFps`, `gpuTime`, `gpuUsage`, and `_potentialValid`. `_lastValidTime` records the issuing-frame timestamp (not retrieval time); delayed GPU delivery does not extend freshness. Unmatched CPU work (no GPU query issued) does not produce an estimate.

**Display**: shown as "Potential FPS (est.)" in a full-width row with tooltip. Displays N/A (gray) when invalid. The tooltip paraphrases: paired from the same issuing frame; CPU work already includes submission; values may differ from the current CPU/GPU rows, which show the latest sample independently.

**GPU %60fps label**: the flight labels GPU usage as "GPU %60fps" with a tooltip clarifying it is GPU time as a percentage of the 16.67ms fixed 60 FPS frame budget, not hardware occupancy or display utilization.

**Legacy default**: main PRISM retains `potentialMode: 'legacy'` (`1000/renderTime` from CPU submission alone). The legacy formula and default UI are unchanged.

### Lifecycle

- **Mount**: once at boot after `createScene`; `setWebGLContext` called immediately.
- **Hidden by default**: sampling and UI refresh pause while invisible (one `isVisible()` check per frame remains); main PRISM's always-on hidden sampling is unchanged.
- **Show/hide reset** (estimate mode): `show()` and `hide()` call `resetSampling()`, which increments the epoch (rejecting in-flight queries from the prior session), ends and recycles any active query, clears all GPU/potential histories, and refreshes the DOM immediately if visible so N/A appears without waiting for the 100ms tick.
- **Surface mode reset**: `terrain.onSurfaceModeChange` calls `perfMonitor.resetSampling()` when visible, clearing stale estimates across mode transitions.
- **Dispose**: named isolation listeners removed from panel and button, then `perfMonitor.dispose()` cancels timers, deletes GPU query objects, nulls GL/renderer refs, removes DOM.
- **No re-registration**: mount and dispose happen once; show/hide changes `display` and calls `resetSampling()` in estimate mode.

### Input isolation

- `tabIndex=-1` on the panel; `mousedown` handler focuses it so subsequent keypresses target the isolated subtree.
- Named `_perfKeyIsolate` on panel and Performance button: `keydown` stopPropagation prevents flight key actions when focused.
- `keyup` not blocked — `DesktopInput` held-key cleanup reaches `document`.
- Browser shortcuts preserved: `stopPropagation` does not `preventDefault`, so default browser actions still fire.

### Opt-in options (backward-compatible)

All defaults preserve main PRISM behavior.

| Option | Default | Flight value | Effect |
|--------|---------|-------------|--------|
| `potentialMode` | `'legacy'` | `'estimate'` | Potential FPS formula: legacy `1000/renderTime` or paired CPU/GPU estimate |
| `frameLabel` | `'Frame'` | `'CPU work'` | Label for begin/end duration |
| `renderLabel` | `'Render'` | `'CPU submit'` | Label for beginRender/endRender |
| `gpuUsageLabel` | `'GPU Usage'` | `'GPU %60fps'` | Label for GPU percentage metric |
| `gpuUsageTooltip` | `''` | _(60 FPS budget clarification)_ | Tooltip on GPU usage label |
| `excludeModes` | `[]` | `[]` | Removes mode from cycling and `all` display |
| `showLines` | `false` | `true` | Show Lines row when `info.render.lines > 0` |
| `showVRAM` | `true` | `false` | N/A instead of tracked VRAM estimate |
| `showGpuFallback` | `true` | `false` | Suppress CPU Load row and graph when GPU timer unavailable |

## Bounded limitations

- Desktop only. No WebXR, VR, or touch input.
- Approximate flat metric projection; cos(lat) retained only for geographic navigation distance (km→degree translation), not for mesh scaling. Tested along Mediterranean east-west routes (approx 42-43N), dateline crossing at 16.5S, and latitude-82 location retention. Metric distortion increases near poles where cos(lat) floors at 0.01. Not a geodesic navigation system.
- **Planar XY coordinate model** (flight mode, `_wrapLatitude = true`):
  - **Raw continuous navigation**: `geoLat`/`geoLon` accumulate without clamping or wrapping. No pole rotation — this is a flat tablecloth with opposite-edge Y repeat, not a sphere.
  - **Canonical source and HUD**: `canonLon` (360° period, [-180,180)) and `canonLat` (180° period, [-90,90]) provide the display and tile-addressing coordinates. The atlas shader, CPU assembly (`_copyTileYWrap`), `sampleAtMosaic`, and WMS compositor (`_clipWithLatWrap`, `_drawTileCopies`) all canonicalize per-pixel.
  - **Phase-preserving rebase**: `mosaicOrigin` is rebased at `L = max(planeSize, mosaicSize)`, which is both stride-integral and a multiple of `dataHeight` at every zoom, so the sampling lattice phase is preserved across rebases. `_snapMosaicOrigin` quantizes to vertex stride when lattice-aligned pan is active.
  - **Stable target + bounded prefetch**: `dem.zoom` is a stable target re-evaluated only on viewScale change (not pan). Prefetch uses canonical tile coordinates with deduplication; tile cache keys are always canonical (tyMin..tyMax). Usable target tiles supersede parents in the same target domain; no fade.
  - **Atlas + CPU paths**: GPU path publishes `visibleTileCount.x × visibleTileCount.y` active slots with viewport-anchored `gy = mod(canonTY - anchorTileY, dataTilesY)`. CPU path uses row-level `_copyTileYWrap` with per-canonical-tile parent fallback. WMS overlay uses `overlayPanOffset` (both axes normalized) and `setMeshGeoBounds` (normalized to overlay frame).
  - **Main app**: `_wrapLatitude` is opt-in (flight mode only); standard PRISM retains latitude clamped at ±90 (GEBCO dataset boundary). Outside GEBCO coverage, the atlas shader returns dataset mean elevation.
  - **Deferred**: center-dense tessellation (a smooth radial warp was attempted and reverted on 2026-09-28 — see Mesh resolution; a phase-lock-preserving ring/clipmap scheme remains the open route); unrelated zoom and control redesign. _Support-resizing component of small-disk/viewScale resolved by fixed circle._ No new NASA HTTP delivery is claimed by this change.
- **Longitude / canonical source X**: Flight raw `geoLon` is continuous (no wrapping); `canonLon` (360° period) addresses source tiles. Phase-preserving rebase uses `L = max(planeSize, mosaicSize)`. WMS `_clipBBox` returns both dateline halves via `_parts`; `_tilesForClip` deduplicates across halves; composite placement shifts cross-dateline tiles into the contiguous view frame. Main app (non-flight) wraps at ±180.
- Planar DEM only; no spherical projection.
- No collision detection, terrain clearance, or flight dynamics.
- Default 1023 subdivisions per axis (1,048,576 backing vertices); selectable 256–4096 via HUD (see [Mesh resolution](#mesh-resolution)). Fixed circular disk: 1,643,956 active triangles at default N=1024 (π/4 ratio, uniform at all latitudes). _Historical: ~604K active vertices at lat 42.9 with latitude-shaped ellipse._ Frame-rate is hardware-dependent.
- Lattice-aligned pan (flight opt-in) quantizes `mosaicOrigin` to vertex stride `planeSize / (N−1)` (varies with both mesh resolution and mosaic size; ≈ 2.002 px at N=1024 with a 2048 mosaic, ≈ 8.008 px at N=1024 with the 8192 default). CPU-reconstructed interpolation trembling reduced from 162 m to route-dependent maxima: 0.0111 m (east), 0.0182 m (north), 0.0170 m (oblique), 0.0094 m (turning), 0.0270 m (heading 135°, production source). Snap residual (≤ half stride) is preserved as mesh displacement via `getOffsetDelta()`. Standard PRISM retains integer mosaicOrigin rounding (opt-in is default off).
- Flight camera near clip is 0.02; far is fitted upward from a floor of 200 to contain the displaced support (see Far-plane fitting). Surfaces within 0.02 scene units of the camera are clipped. This improves 24-bit depth buffer precision on distant steep terrain where the high vertical-to-horizontal scale ratio causes overlapping triangle projections. No collision detection or terrain clearance is implemented.
- NASA imagery (`?imagery=nasa`): opt-in only. Missing valid coverage stays BLACK (user-chosen placeholder). Tile arrivals depend on remote NASA GIBS service latency; coarser cached imagery fills gaps during motion. After a stopped view, cooling tiles retry on bounded backoff (2s-30s exponential). 4 concurrent loader slots (`_runTileLoad`); no permanent tile blacklist. `continuousTravel` scheduling is flight-only; shared PRISM callers retain default-off timing. Live evidence shows 201 completed 200 responses out of 204 request events in 46.9s; close-zoom stopped views may retain coarser coverage while exact-level tiles arrive. Seam lines and presentation-width ping-pong confirmed resolved by user; broader service/performance acceptance subject to continued use.
- In-flight fetch dedup (`_inFlightFetches` Map) prevents concurrent duplicate HTTP requests: while a tile URL is being fetched, any additional request for the same URL shares the existing Promise. After a tile response completes and enters the LRU cache, subsequent requests are served from cache without network access — the validated return route produced zero additional DEM requests with browser HTTP caching disabled (all served from PRISM LRU cache, hits 11284 to 21328). Separate first-time requests for the same URL (after the first fetch completes and if the tile is later evicted from cache) are legitimate cache misses, not dedup failures.
