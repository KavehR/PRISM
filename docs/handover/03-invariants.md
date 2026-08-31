# Phase 3 — Invariants

These are rules the code obeys but never states as rules. Each entry gives: the rule, where it is relied on, and the symptom if violated.

---

## Units and Ranges

### Threshold sliders are normalized [0, 1]

**Rule**: Volume threshold sliders (`rangeMin`, `rangeMax`) operate in normalized [0, 1] space, where 0 maps to the coldest data value and 1 to the hottest. The shader compares against the raw texture value (already normalized to [0, 1] during data loading). Display formatters (the `'K'` formatter in ControlFactory) convert 0-1 to physical units (e.g., Kelvin) for the label.

**Relied on**: VolumeRenderer.setRangeMin/setRangeMax, ControlFactory `'K'` formatter, .prism file serialization, ControlBridges threshold callbacks.

**Symptom if violated**: Using physical value ranges (e.g., -400 to +400) as slider min/max would make the slider appear to work but the shader comparison would be wrong — the entire volume would either be fully visible or fully invisible.

### Elevation exaggeration is a dimensionless multiplier

**Rule**: `elevationExaggerationSurface` and `elevationExaggerationDepth` are multipliers (default 103 and 250). They scale world-Y positions. They are NOT physical values — they're amplification factors.

**Relied on**: `_fanOutElevationExaggeration()`, DEM `setElevationExaggeration()`, ViewportManager `updateMeshScale()`, IHO surface `rescaleY` uniforms, GeoTectonic `setSeismicityExaggeration()`.

**Symptom if violated**: Treating as physical values would cause all datasets to render at wildly wrong vertical positions.

### WORLD_Y_PER_METER is the single conversion constant

**Rule**: `APP.WORLD_Y_PER_METER = VOLUME_SCALE.y / SCENE_DEPTH_METERS` ≈ 8.33e-8. All conversions from physical metres to world-Y units go through this constant (directly or via `APP.metersToWorldY()`).

**Relied on**: Every renderer that positions geometry vertically — DEM, IHO surfaces, S-111 particles, earthquake dots, depth ruler, volume mesh scaling.

**Symptom if violated**: Inventing a local conversion factor would cause that layer to be at a different vertical scale from everything else. At 1x exaggeration this might be invisible; at 250x it would be dramatic.

### Depth levels are in kilometres, positive downward

**Rule**: Depth levels in `Dataset._depthLevels` are stored in km, positive downward (surface = 0, CMB ≈ 2815.5). The `depthToTexFrac()` function takes `Math.abs()` of its input, so it accepts both signs, but the canonical form is positive.

**Relied on**: `depthToTexFrac()`, depth ruler positioning, earthquake dot placement, VolumeRenderer depth remap LUT.

**Symptom if violated**: Passing metres instead of km would place earthquake dots at 1/1000th of their correct depth. Passing negative values would be tolerated (abs) but could confuse comparisons with the level array.

---

## Coordinate Spaces

### Geographic space (degrees)

- Longitude: [-180, 180] degrees
- Latitude: [-90, 90] degrees
- Depth: km, positive downward

### Texture UV space [0, 1]

**Planar (viewport-relative)**:
- U (X): `(lon - lonMin) / (lonMax - lonMin)` — 0 at west edge, 1 at east edge
- V (Y): `(latMax - lat) / (latMax - latMin)` — **INVERTED**: 0 at north, 1 at south
- W (Z): depth fraction, either linear or via depthRemapTex

**Spherical (globe)**:
- U (X): `(lon + 180) / 360` — 0 at dateline, 1 at dateline (wraps)
- V (Y): `(90 - lat) / 180` — **INVERTED**: 0 at north pole, 1 at south pole
- W (Z): `(outerRadius - r) / (outerRadius - innerRadius)` — 0 at surface, 1 at CMB

**The Y inversion is load-bearing.** Geographic data is stored north-first (row 0 = northernmost latitude). The texture samples the same way. If the inversion is removed, the world renders upside-down.

### Scene/world space (Three.js)

- X: east-west (Three.js X)
- Y: altitude (Three.js Y, up). Y=0 = sea level.
- Z: north-south (Three.js Z)

The volume mesh is a unit cube centered at origin, scaled by `VOLUME_SCALE`. All other layers position themselves relative to this.

### Coordinate conversion ownership

| Conversion | Owner module | Do NOT reimplement |
|-----------|-------------|-------------------|
| lon/lat → texture UV | ViewportManager (`lonToX`, `latToY`, `xToLon`, `yToLat`) | |
| lon/lat → scene position (viewport-relative) | CoordinateTransforms.js, LayerSync | Both coastlines and tracking use: `normX = (lon - lonMin) / lonRange`, `normY = (latMax - lat) / latRange`, then `(norm - 0.5) * meshScale` |
| geographic → clipping uniforms | ClippingManager | Planar and spherical have different normalization formulas |
| depth km → texture Z fraction | `depthToTexFrac()` in `src/utils/depthMapping.js` | This is the **single source of truth**. GeoTectonicRenderer and the depth ruler both import it. |
| altitude metres → world Y | `APP.metersToWorldY()` | Defined once in prism-app.html |

---

## The Depth Pipeline

End-to-end, from data file to rendered depth position:

### For volume data (UU-P07)

1. **Import**: Binary file loaded as Float32Array. Values normalized to [0, 1] during loading.
2. **3D texture**: Data stored as `Data3DTexture(width, height, depth)` with `RedFormat`, `FloatType`. Z-axis = depth levels.
3. **Non-uniform depth levels**: Ocean models (MEDSEA, NCOM) have exponentially-spaced levels (many near surface, sparse at depth). `VolumeRenderer.buildDepthRemapLUT(depthLevels)` builds a 1D lookup texture. If max deviation from uniform spacing < 2%, the LUT is skipped.
4. **Shader sampling**: `sampleVolume()` checks clipping in physical space first, then remaps Z via the LUT: `tc.z = texture(depthRemapTex, vec2(coord.z, 0.5)).r`.
5. **Mesh vertical scale**: `ViewportManager.updateMeshScale()` sets `mesh.scale.y = |topAlt - bottomAlt| * WORLD_Y_PER_METER * exag` and `mesh.position.y = midAlt * WORLD_Y_PER_METER * exag`.

### For earthquake dots (GeoTectonicRenderer)

1. **Position**: Each earthquake has a depth in km.
2. **Texture fraction**: `depthToTexFrac(depthKm, levels)` maps to [0, 1] in the volume's depth-level space.
3. **World Y**: `topY + (botY - topY) * texFrac` where topY/botY are the volume mesh's world-Y bounds.
4. **Agreement**: Because GeoTectonicRenderer and the depth ruler both call the same `depthToTexFrac()`, a dot at 100km and the ruler tick at 100km are at the same Y position. This agreement is structural (shared function), not coincidental.

### The caption convention

For publication-facing captions (the "layer-interval" format): a depth of 100km in a dataset with levels [50, 100, 200] is reported as "between layers 2 and 3 (50-200 km)", using 1-based layer indices. The `depthToTexFrac` function is used for placement; the caption uses the raw level array for human-readable bounds.

---

## Shader Contracts

### Volume shader uniforms (load-bearing)

| Uniform | Type | Range | Notes |
|---------|------|-------|-------|
| `map` | `sampler3D` | — | RedFormat, FloatType, LinearFilter |
| `gradientMap` | `sampler2D` | — | Sampled at y=0.5 |
| `rangeMin`, `rangeMax` | `float` | [0, 1] | Threshold range |
| `clippingValues[6]` | `float[]` | [0, 1] | [minX, minY, minZ, maxX, maxY, maxZ] |
| `raycastMode` | `int` | 0/1/2 | ISO=0, MIP=1, MIDA=2 |
| `interpMode` | `int` | 0/1/2 | GPU=0, bilinear Z-snap=1, tricubic=2 |
| `isOrthographic` | `bool` | — | Changes ray origin computation |
| `depthRemapTex` | `sampler2D` | — | 1D LUT for non-uniform depth levels |
| `useDepthRemap` | `bool` | — | Enable LUT sampling |
| `cameraPos` | `vec3` | world space | For ray direction computation |

### Material side depends on camera mode

The volume material's `side` property is set to `THREE.BackSide` in orthographic mode and `THREE.DoubleSide` in perspective mode. This is the fix for the "ortho ghost-copy artifact" (commit 5fec595b). See scar tissue register for details.

### IHO surface shader uniforms

| Uniform | Type | Notes |
|---------|------|-------|
| `elevationMap` | `sampler2D` | RedFormat, FloatType |
| `elevMin`, `elevMax` | `float` | Physical bounds in metres |
| `rescaleY` | `float` | Vertical exaggeration (synced globally) |
| `noDataValue` | `float` | Sentinel (-999 typical), discarded in fragment |

### Volume texture layout

Data is stored as `data[z * W * H + y * W + x]` where W=lon points, H=lat points, z=depth level. This is row-major, depth-first. The 3D texture's Z axis maps to depth.

### Texture filtering modes

| Texture | Min/Mag Filter | Why |
|---------|---------------|-----|
| Volume 3D | LinearFilter | Smooth interpolation between voxels |
| Gradient ramp | LinearFilter | Smooth color transitions |
| Depth remap LUT | LinearFilter | Smooth interpolation between depth levels |
| DEM elevation | LinearFilter | Smooth surface heights |
| Earthquake quake map | NearestFilter | Exact per-quake data, no blending |

---

## Ordering Constraints

### Init order

1. SceneFactory before everything (scene must exist)
2. ViewportManager before LayerSync (LayerSync reads viewport)
3. VolumeRenderer before autoload (autoload creates textures)
4. `startRenderLoop()` before autoload (textures need rendering)
5. Outliner before `setActiveDataset()` (selection triggers UI rebuild)

### Dataset activation

- `ACTIVE_DATASET_CHANGED` must **never** move the camera. Only "Go to layer" repositions.
- `ACTIVE_DATASET_CHANGED` rebuilds the ControlPanel schema and syncs global controls.
- `ACTIVE_GROUP_CHANGED` and `ACTIVE_DATASET_CHANGED` are mutually exclusive — activating a group clears the dataset, and vice versa.

### Render order

DEM (order=1) → depth-clear sentinel (order=2) → volume (order=100+) → overlays (order=999+) → grid (order=9998).

The depth-clear sentinel MUST be between DEM and volume. Moving it breaks depth compositing.

---

## Numerical Assumptions

### Volume shader edge clamping

Raymarching coordinates are clamped to `[0.002, 0.998]` to avoid sampling at the exact texture boundary, where filtering can produce artifacts from neighboring-texel bleed.

### Gradient normal computation step size

The shader computes normals via central differences with `h = 0.01` (1% of volume extent). This is a tradeoff — smaller h gives sharper normals but amplifies noise.

### Depth remap uniformity threshold

If the maximum deviation from uniform depth spacing is less than 2% (`maxDeviation < 0.02`), the depth remap LUT is skipped and the shader samples Z linearly. This avoids the cost of the extra texture lookup for datasets that don't need it.

### SDF clipping epsilon

The SDF polygon clipping system uses `EPSILON_BIAS = 0.001` for edge stability in the winding-number algorithm. This was tuned from 0.15 (commit b7a8765b) — the larger value caused visible gaps in lasso cuts.

### Float precision in geographic coordinates

The app uses Float32 for geographic coordinates in textures and Float64 (JS numbers) for geographic computations. At global scale (720×360 grid), each grid cell is 0.5° — Float32 precision is adequate. At zoomed-in regional scales, the continuous-zoom float (`_continuousSizeX/Y`) prevents integer truncation from causing mesh scale jitter (commit f00c666d).

---

## The Depth-Glue Invariant

This is the most important cross-layer invariant in the codebase.

**Rule**: In planar projection, every dataset that participates in shared elevation exaggeration maps metres to world-Y through the **same** `WORLD_Y_PER_METER × exaggeration` factor. This means -5000m on a DEM surface sits at the same world-Y as -5000m in a streamed NCOM volume, at every exaggeration multiplier.

**Enforced by**:
1. DEM: `settings.rescaleY = WORLD_Y_PER_METER × exag` (set at init, updated by `setElevationExaggeration`)
2. `LayerSync._syncDEM` pins `planeMesh.scale.z = 1.0` — viewport zoom does NOT re-scale the vertical axis
3. `ViewportManager.updateMeshScale` writes `meshScale.z = |topM - bottomM| × WORLD_Y_PER_METER × exag` per volumetric slot
4. S-111 particles use `depth × WORLD_Y_PER_METER × exag` for particle Y positions

**Regression test**: `tests/controls/exaggeration-sync.spec.mjs` — "Depth-Glue invariant". Verifies that DEM and volume use the same metres-to-worldY conversion.

**Symptom if violated**: Layers visually separate at high exaggeration — ocean currents floating above the seafloor, earthquake dots not aligned with volume isosurfaces. Subtle at 1x, dramatic at 250x.

**Exception**: Spherical projection uses a different base (`sphericalRescaleY ≈ 5e-6`) tuned for globe visibility. The planar glue contract does not apply in spherical mode.
