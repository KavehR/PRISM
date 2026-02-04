# DEM Coastline Alignment - Work in Progress

## Status: IN PROGRESS - Orthographic Testing Required

## ⚠️ RESUME TOMORROW FROM HERE

**Continue debugging the DEM coastline alignment with these steps:**

1. **Clear browser cache** (Ctrl+Shift+Delete or Hard Reload) to load the latest DEMTileRenderer.js with viewport clipping
2. **Enable GEBCO DEM** and debug coloring: `APP.demRendererGEBCO.planeMesh.visible = true; debugDEMLandWater();`
3. **Switch to top view** and **enable orthographic mode** (the "Orthographic" checkbox near Camera dropdown)
4. **Test alignment in orthographic top view** - this is the correct way to verify alignment without perspective distortion
5. **Fine-tune alignment offset** if needed using `APP.demRendererGEBCO.setAlignmentOffset(x, y)`

**Key insight from user:** "if you are on top view but activating 'orthographic' on the top view then coastlines are still slightly misaligned, but of course much better than with perspective top view!"

**Issue discovered:** The orthographic mode toggle may not be enabling properly - camera was still reporting as perspective after clicking the toggle. Investigate why.

---

## Summary

The DEM alignment has been improved through two main changes:
1. **Alignment offset (-1, -1)** compensates for GEBCO's pixel-area registration
2. **Viewport clipping** constrains the DEM to the viewport bounds (requires browser cache clear)

## Current Issue Explained

The user reported "DEM grid still looks bigger horizontally and vertically than the coastlines."

**Technical Analysis:**
- DEM covers **5.625° × 5.625°** (square in degrees)
- Viewport covers **7.49° × 4.49°** (rectangle)
- This means:
  - In **X direction (longitude)**: DEM is SMALLER than viewport (75% - DEM doesn't extend to edges)
  - In **Z direction (latitude)**: DEM is LARGER than viewport (125% - **this is the "bigger" appearance**)

The DEM extending beyond the viewport in the north-south direction is expected behavior given the geometry. The solution is **viewport clipping**.

## What Has Been Done

### 1. Alignment Offset (Previously Implemented)
```javascript
APP.demRendererGEBCO.setAlignmentOffset(-1, -1);
APP.demRendererVGG.setAlignmentOffset(-1, -1);
```
This compensates for GEBCO's pixel-area registration where pixel centers are at half-pixel positions.

### 2. Viewport Clipping (New - 2026-02-04)

Added custom viewport clipping to DEMTileRenderer.js:

**New uniforms in shader material:**
- `viewportClipEnabled` - Toggle clipping on/off
- `viewportClipMin` - Minimum X, Z bounds
- `viewportClipMax` - Maximum X, Z bounds

**Vertex shader** passes world position to fragment shader:
```glsl
vec4 worldPos = modelMatrix * vec4(displacedPosition, 1.0);
vWorldPosition = worldPos.xyz;
```

**Fragment shader** clips to viewport bounds:
```glsl
if (viewportClipEnabled > 0.5) {
    if (vWorldPosition.x < viewportClipMin.x || vWorldPosition.x > viewportClipMax.x) discard;
    if (vWorldPosition.z < viewportClipMin.y || vWorldPosition.z > viewportClipMax.y) discard;
}
```

**New method in DEMTileRenderer:**
```javascript
setViewportClipping(enabled, minX, maxX, minZ, maxZ)
```

**Usage in prism-app.html:**
```javascript
const halfVolZ = volumeScaleZ / 2;
const halfVolX = volumeScaleX / 2;
if (typeof dem.setViewportClipping === 'function') {
    dem.setViewportClipping(true, -halfVolX, halfVolX, -halfVolZ, halfVolZ);
}
```

## Files Modified

| File | Changes |
|------|---------|
| `src/rendering/renderers/DEMTileRenderer.js` | Added viewport clipping uniforms, shader code, and `setViewportClipping()` method |
| `prism-app.html` | Enabled `localClippingEnabled` on renderer; calls `setViewportClipping()` for both GEBCO and VGG DEMs |

## Testing Instructions

**IMPORTANT: Clear browser cache to see the viewport clipping changes.**

1. Open browser DevTools (F12)
2. Right-click the Reload button → "Empty Cache and Hard Reload"
3. Or press Ctrl+Shift+Delete and clear cached files

After cache clear:
1. Enable GEBCO DEM visibility
2. Run `debugDEMLandWater()` in console to enable debug coloring
3. Switch to top view
4. The DEM should now be clipped to the viewport bounds

## Debug Commands

```javascript
// Enable GEBCO DEM with debug coloring
APP.demRendererGEBCO.planeMesh.visible = true;
debugDEMLandWater();

// Check if viewport clipping is working
(() => {
    const dem = APP.demRendererGEBCO;
    const mat = dem.planeMaterial;
    console.log('Clipping uniforms:', {
        enabled: mat.uniforms.viewportClipEnabled?.value,
        min: mat.uniforms.viewportClipMin?.value,
        max: mat.uniforms.viewportClipMax?.value
    });
})();

// Check alignment offset
debugDEMAlignment();

// Get mesh bounds comparison
(() => {
    const dem = APP.demRendererGEBCO;
    const vol = APP.volumeRenderer.meshPlanar;
    const demScale = dem.planeMesh.scale;
    const volScale = vol.scale;

    console.log('DEM world size:', 1024 * demScale.x, '×', 1024 * demScale.y);
    console.log('Volume world size:', volScale.x, '×', volScale.z);
    console.log('Ratio (DEM/Vol):', {
        width: (1024 * demScale.x) / volScale.x,
        height: (1024 * demScale.y) / volScale.z
    });
})();
```

## Technical Details

### Scale Calculation
The DEM is scaled to maintain correct geographic proportions:
- `demScaleX = volumeScaleX * (demLonCoverage / viewportLonRange)`
- `demScaleZ = volumeScaleZ * (demLatCoverage / viewportLatRange)`

With current values:
- demLonCoverage = demLatCoverage = 5.625° (square)
- viewportLonRange = 7.49°
- viewportLatRange = 4.49°
- volumeScaleX = 0.834
- volumeScaleZ = 0.5

Result:
- DEM width = 0.627 (75% of viewport width)
- DEM height = 0.627 (125% of viewport height)

The DEM is square in world coordinates because it represents a square geographic region.

### Why the DEM Extends Beyond Viewport
The DEM samples a 5.625° × 5.625° square from GEBCO data. When the viewport is 7.49° × 4.49°:
- Less longitude than DEM covers → DEM is narrower than viewport in X
- Less latitude than DEM covers → DEM extends beyond viewport in Z

This is correct proportional rendering. The viewport clipping hides the overflow.

---

## Session Log

### 2026-02-04 - Session 1: Viewport Clipping Added
- Added custom shader-based viewport clipping to DEMTileRenderer.js
- Added `setViewportClipping()` method
- Added uniforms: `viewportClipEnabled`, `viewportClipMin`, `viewportClipMax`
- Modified vertex shader to pass world position to fragment shader
- Modified fragment shader to discard fragments outside viewport bounds
- Updated prism-app.html to enable clipping

### 2026-02-04 - Session 2: Orthographic Testing (INCOMPLETE)
- User clarified that alignment testing should be done in **orthographic top view**
- Perspective distortion makes alignment appear worse than it actually is
- Attempted to enable orthographic mode via UI toggle - needs investigation
- Browser caching may still be preventing viewport clipping from loading
- **Next step:** Clear cache, enable orthographic mode, test alignment, fine-tune offset

## Remaining Tasks

1. [ ] **Clear browser cache** to load latest DEMTileRenderer.js
2. [ ] **Verify viewport clipping is working** - check if `viewportClipEnabled` uniform exists
3. [ ] **Enable orthographic mode** properly in top view
4. [ ] **Test alignment in orthographic top view** - take screenshots
5. [ ] **Fine-tune alignment offset** if DEM and coastlines still don't match
6. [ ] **Consider scale adjustment** if alignment is consistently off in one direction

## Investigation Needed

- Why did clicking "Orthographic" toggle not switch to orthographic camera?
- Is the toggle connected to the correct event handler?
- Check `camera.isOrthographicCamera` after toggle

---

Last updated: 2026-02-04
Session: Orthographic testing incomplete - resume tomorrow
