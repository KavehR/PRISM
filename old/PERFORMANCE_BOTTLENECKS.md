# Performance Bottlenecks in Polygonal Lasso Clipping

## Identified Issues (in order of severity)

### 1. **Winding Number Test Per Ray Sample** (CRITICAL)
**Location**: Fragment shader, lines 1525-1544 (planar), 1870-1889 (spherical)
**Problem**:
- The winding number algorithm runs for EVERY sample along EVERY ray
- For a polygon with N vertices, this requires N iterations per sample
- With 300 raymarching steps × potentially thousands of fragments × N vertices = millions of iterations per frame
- This is the primary performance killer

**Impact**: O(fragments × samples × vertices) complexity

**Potential Solutions**:
1. Pre-compute a 2D/3D distance field texture on CPU, sample in shader (fastest)
2. Use hardware-accelerated stencil buffer approach
3. Reduce vertex count via polygon simplification
4. Use spatial hashing to early-reject samples far from polygon

---

### 2. **Per-Fragment Coordinate Transformation** (HIGH)
**Location**: Fragment shader initClipping(), lines 1488-1503 (planar), 1833-1848 (spherical)
**Problem**:
- Bounding box computation runs ONCE per fragment (not per frame!)
- Iterates through ALL vertices to compute bbox for each fragment
- Creates coordinate system basis (perpDir1, perpDir2) per fragment
- Should be computed once on CPU and passed as uniforms

**Impact**: O(fragments × vertices) for bbox computation

**Potential Solutions**:
1. Move bbox computation to CPU (updatePolyLassoClipping function)
2. Pass precomputed bbox as uniforms
3. Pass precomputed basis vectors as uniforms
4. Cache these values across frames (only recompute when vertices change)

---

### 3. **Redundant worldToLocal Transformations** (MEDIUM)
**Location**: updatePolyLassoClipping(), lines 3340-3343
**Problem**:
- Each vertex is transformed from world to local space on EVERY call
- This happens during real-time dragging = potentially 60+ times per second
- Matrix multiplication per vertex is expensive

**Impact**: O(vertices) per update, called frequently during interaction

**Potential Solutions**:
1. Cache transformed vertices, only recompute when vertices actually move
2. Use dirty flags to track which vertices changed
3. Batch transform all vertices in a single operation

---

### 4. **Ray-Bbox Intersection Computed Per Fragment** (MEDIUM)
**Location**: Fragment shader, lines 1548-1561 (planar), 1893-1906 (spherical)
**Problem**:
- Ray-bbox intersection test runs for every fragment
- Uses bbox that was just computed in the same fragment (see issue #2)
- Could be optimized or eliminated if bbox was precomputed

**Impact**: O(fragments)

**Potential Solutions**:
1. If bbox is precomputed on CPU, this remains necessary and is relatively cheap
2. Could use conservative rasterization to only process fragments within bbox

---

### 5. **Clip Region Calculation in Raymarching Loop** (LOW-MEDIUM)
**Location**: Fragment shader, lines 1647-1649 (planar), 2097-2100 (spherical)
**Problem**:
- rayClipIntersection() is called once per fragment
- Not as severe as winding test, but still computed many times
- Returns early if sdfClipEnabled is false (good)

**Impact**: O(fragments)

**Potential Solutions**:
1. Already optimized with early return
2. Could potentially skip fragments entirely outside clip region using early-z

---

### 6. **Depth Calculation Using Distance to Camera** (LOW)
**Location**: updatePolyLassoClipping(), lines 3363-3369
**Problem**:
- Computes distance from each vertex to camera position
- Used for depth range calculation
- Not critical since this is JavaScript (not shader) and runs infrequently

**Impact**: O(vertices) per update, but on CPU and infrequent

**Potential Solutions**:
1. Could use dot product with camera forward vector instead of distance
2. Could cache if camera doesn't move

---

## Optimization Priority

### Phase 1 (Recommended First):
1. Move bbox computation to CPU (Issue #2)
2. Move basis vector computation to CPU (Issue #2)
3. Pass these as uniforms to shader

**Expected Gain**: ~30-50% improvement (eliminates per-fragment vertex iteration)

### Phase 2 (After Phase 1):
1. Implement 2D distance field pre-computation (Issue #1)
   - Compute signed distance field on CPU when polygon is validated
   - Upload as texture
   - Sample in shader instead of winding test

**Expected Gain**: ~70-90% improvement (eliminates winding number test)

### Phase 3 (Polish):
1. Cache transformed vertices (Issue #3)
2. Add dirty flags for vertex updates
3. Optimize depth calculation (Issue #6)

**Expected Gain**: ~10-20% improvement (reduces CPU overhead during interaction)

---

## Current Performance Characteristics

**Worst Case** (8 vertices, 300 steps, 1920×1080 viewport):
- ~2M fragments (full screen)
- ~600M winding tests per frame (2M × 300 × 8 vertices)
- This is unsustainable for 60 FPS

**Best Case** (small polygon, partial screen coverage):
- Bbox culling + clip region optimization reduces active fragments
- Early termination helps in iso-surface mode
- Still CPU-bound on winding test

---

## Notes

The current implementation prioritizes **correctness** and **resolution independence** over performance. The SDF-based clipping approach is mathematically elegant and produces sharp, perfect cuts, but the per-sample winding test is the bottleneck.

The recommended optimization path is:
1. **Quick win**: Move CPU-computable values out of shader (Phase 1)
2. **Big win**: Replace winding test with distance field lookup (Phase 2)
3. **Polish**: Cache and dirty-flag optimizations (Phase 3)
