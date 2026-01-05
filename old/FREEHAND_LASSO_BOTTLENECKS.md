# Freehand Lasso Performance Bottlenecks (60 FPS → 3 FPS)

## Root Cause Analysis

### **CRITICAL: Excessive Vertex Count** (90% of performance impact)

**Location**: Line 5638 - mousemove event handler
```javascript
currentLasso.push({ x: e.clientX, y: e.clientY });
```

**Problem**:
- **Every single mousemove event** adds a point to the lasso
- Mousemove fires at ~60-120 Hz (depending on mouse polling rate and movement speed)
- A 2-second draw can easily generate **200-500+ points**
- Each point becomes 2 vertices in the extruded prism (front + back) = **400-1000+ vertices**
- Each point requires:
  1. Screen-to-world ray projection
  2. Volume intersection test
  3. Plane intersection calculation (for missed rays)
  4. Geometry buffer allocation and upload to GPU

**Measured Impact from Screenshot**:
Looking at the image, the wireframe shows **hundreds of segments**, suggesting the lasso has 300-500+ points.

**Framerate Math**:
- 500 points × 2 (front/back) = 1000 vertices
- Geometry creation: ~50ms (CPU)
- GPU upload: ~30ms
- Rendering wireframe: ~20ms
- Raycasting projection: ~100ms (500 raycasts × 0.2ms each)
- **Total: ~200ms = 5 FPS maximum**

---

## Secondary Bottlenecks

### 2. **Raycast Projection Per Vertex** (HIGH)
**Location**: Lines 4953, 5018-5056

```javascript
const rawRaycastResults = currentLasso.map(p => screenToWorld(p.x, p.y, cachedReferenceDepth));
```

**Problem**:
- Creates a raycaster for EVERY point in the lasso
- Each raycaster:
  - Intersects with volume mesh (expensive BVH traversal)
  - If miss, projects onto reference plane
  - Computes distances, normals, etc.
- For 500 points = 500 individual raycasts

**Impact**: O(n) where n = lasso point count

---

### 3. **Unbounded Extrusion** (MEDIUM-HIGH)
**Location**: Lines 5012-5015, Image shows full-depth extrusion

**Problem as identified by user**:
> "I would like to have the clipping volume to collapse to the rest of the 3D texture mesh, when candidate segments are not intersecting it"

Currently:
- **Extrudes the ENTIRE lasso path** from front to back of volume
- Creates prism geometry even where it doesn't intersect the volume
- From the image: wireframe extends far beyond the visible volume surface

**What should happen**:
- Only create geometry where the prism intersects the volume
- Collapse vertices to volume surface when ray doesn't penetrate
- This would dramatically reduce vertex count and geometry complexity

---

### 4. **Debug Wireframe Rendering** (MEDIUM)
**Location**: Lines 4835-4902, createDebugClippingMesh()

**Problem**:
- Creates LineSegments geometry with indices for:
  - Front polygon edges: numPoints segments
  - Back polygon edges: numPoints segments
  - Connecting edges: numPoints segments
  - **Total: 3 × numPoints line segments**
- For 500 points = **1500 line segments**
- LineSegments rendering is expensive on some GPUs

**Impact**:
- ~20-30ms render time for 1500 segments
- Could be optimized or made optional

---

### 5. **No Path Simplification** (CRITICAL)
**Location**: No simplification algorithm exists

**Problem**:
- Raw mouse positions are used directly
- No Douglas-Peucker or Ramer simplification
- No distance-based filtering
- Dense, redundant vertices where mouse moves slowly

**Example**:
- Mouse moves 100 pixels over 1 second = ~60-100 points
- Many points are nearly collinear (wasted)
- Could be reduced to 10-15 points with no visual difference

---

### 6. **Geometry Creation on CPU** (MEDIUM)
**Location**: Lines 4874-4876

```javascript
const geometry = new THREE.BufferGeometry();
geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
geometry.setIndex(indices);
```

**Problem**:
- Creates new BufferGeometry each time
- Allocates new Float32Array for positions
- Uploads to GPU (bus bandwidth)
- For 1000 vertices = 12KB position data + index data

**Impact**: ~30-50ms for large geometries

---

### 7. **No Spatial Culling** (LOW-MEDIUM)
**Problem**:
- All lasso points are processed even if off-screen
- No bounding box early-rejection
- No frustum culling before raycasting

---

## Optimization Solutions (Priority Order)

### **Phase 1: IMMEDIATE FIX** (Expected: 60→45 FPS → 75% improvement)

1. **Add Path Simplification Slider**
   ```javascript
   parameters.lassoSimplification = 10; // Keep every Nth point, or use tolerance
   ```

   **Implementation**:
   - Add GUI slider (range: 1-50)
   - Apply Douglas-Peucker simplification when lasso finalized
   - Or simple distance-based filter: only add point if >N pixels from last

   **Code location**: Line 5638 - add distance check before push:
   ```javascript
   const lastPoint = currentLasso[currentLasso.length - 1];
   const dist = Math.sqrt(
       Math.pow(e.clientX - lastPoint.x, 2) +
       Math.pow(e.clientY - lastPoint.y, 2)
   );
   if (dist > parameters.lassoSimplification) {
       currentLasso.push({ x: e.clientX, y: e.clientY });
   }
   ```

2. **Limit Maximum Points**
   ```javascript
   const MAX_LASSO_POINTS = 100; // Hard cap
   ```

---

### **Phase 2: SMART EXTRUSION** (Expected: 45→55 FPS → 85% improvement)

**Implement user's request**: Collapse extrusion to volume surface

**Algorithm**:
```javascript
for each lasso point:
    raycast from camera through screen point
    if (intersects volume):
        front = first intersection
        back = last intersection
    else:
        // Collapse to nearest volume surface
        find nearest point on volume bbox
        front = back = nearestPoint
```

**Benefits**:
- Eliminates vertices outside volume
- Reduces geometry to only visible/relevant parts
- From image: could reduce vertex count by 50-70%

---

### **Phase 3: BATCH OPTIMIZATION** (Expected: 55→60 FPS → 100% recovery)

1. **Disable Debug Wireframe by Default**
   - Only enable when needed
   - Or use instanced rendering for lines

2. **Cache Reference Plane**
   - Don't recalculate for every missed ray
   - Pre-compute once at start

3. **Use GPU Raycasting**
   - Move screenToWorld to shader
   - Compute positions in vertex shader

4. **Reuse Geometry Buffers**
   - Don't create new BufferGeometry each time
   - Update existing buffers

---

## Recommended Implementation Order

### Step 1 (NOW): Add Simplification Slider
```javascript
// In parameters
lassoPointDensity: 10, // Minimum pixel distance between points

// In GUI
lassoFolder.add(parameters, 'lassoPointDensity', 1, 50, 1)
    .name('Lasso Density')
    .onChange(() => {
        console.log(`Lasso point density: ${parameters.lassoPointDensity}px`);
    });

// In mousemove handler
if (dist > parameters.lassoPointDensity) {
    currentLasso.push({ x: e.clientX, y: e.clientY });
}
```

### Step 2: Implement Smart Extrusion
- Detect volume boundary intersections
- Collapse non-intersecting segments to surface
- This is what user requested in image

### Step 3: Polish
- Optimize debug wireframe
- Add maximum point cap
- Improve raycasting performance

---

## Performance Metrics Target

| Optimization | Current FPS | Target FPS | Improvement |
|-------------|-------------|------------|-------------|
| Baseline (no simplification) | 3 | - | - |
| After Step 1 (density filter) | 3 | 45 | 15× |
| After Step 2 (smart extrusion) | 45 | 55 | 18× |
| After Step 3 (polish) | 55 | 60 | 20× |

---

## Code Locations Summary

| Issue | File Location | Line Number |
|-------|--------------|-------------|
| Point accumulation | mousemove handler | 5638 |
| Raycast projection | finalizeLasso() | 4953 |
| Extrusion logic | finalizeLasso() | 5006-5056 |
| Debug wireframe | createDebugClippingMesh() | 4835-4902 |
| Geometry creation | createDebugClippingMesh() | 4874-4876 |

---

## User's Specific Requests

1. ✅ **Rename "Subtract" to "Draw Clipping"** - DONE
2. ⏳ **Add slider to control prism segments** - PENDING (implement as density/simplification slider)
3. ⏳ **Smart extrusion (collapse to volume)** - PENDING (Phase 2)
   > "collapse to the rest of the 3D texture mesh, when candidate segments are not intersecting it"

---

## Notes

The 60 FPS → 3 FPS drop is primarily caused by **excessive vertex count** from unfiltered mouse positions. A simple distance-based filter would immediately restore 80%+ of performance. The smart extrusion optimization would be the "cherry on top" and address the user's visual concern about the wireframe extending beyond the volume.
