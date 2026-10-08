/**
 * GebcoDepth.js — bilinear (lon, lat) → seabed-depth sampler against a
 * DEMTileRenderer's currently assembled Float32 elevation grid.
 *
 * Used to cull S-111 arrows + 3D particles that would otherwise render
 * below the seabed. Replaces the sub-threshold-velocity bandaid that only
 * worked because NCOM emits exact u=v=0 for below-bottom cells; any
 * dataset that ships non-zero garbage below the seabed would leak arrows
 * through the bathymetry.
 *
 * Shape of the `dem` argument (a DEMTileRenderer instance — or a test
 * stub with the same shape):
 *   - currentAssembledData: Float32Array (length = size × size, NaN = no cov.)
 *   - currentAssembledSize: integer (edge length in mosaic pixels)
 *   - assemblyOriginX / assemblyOriginY: top-left mosaic-pixel coords of the grid
 *   - tileSize: pixels per tile
 *   - zoom: active zoom level
 *   - metadata: { minX, maxY, resX, resY, width, height }  (GEBCO JSON contract)
 *
 * Returns seabed depth in POSITIVE metres below sea level. Returns
 * `Infinity` when sampling is impossible (no dem, no data, out of loaded
 * range, or all 4 bilinear corners NaN) — callers treat Infinity as "no
 * masking applied here."  Land (elev ≥ 0) returns 0.
 *
 * Convention: the pure math is shape-only. The APP-bound wrapper in
 * prism-app.html adds the `seabedMaskingEnabled` kill-switch + injects
 * the terrain DEM (APP.terrainDem()).
 */

/**
 * @param {Object|null} dem - DEMTileRenderer-like object (see shape above)
 * @param {number} lon - geographic longitude in degrees
 * @param {number} lat - geographic latitude in degrees
 * @returns {number} positive metres below sea level, or Infinity when unknown
 */
export function sampleGebcoDepthFromDem(dem, lon, lat) {
    if (!dem) return Infinity;
    const meta = dem.metadata;
    if (!meta) return Infinity;
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return Infinity;

    const origW = meta.width;
    const origH = meta.height;
    const tileSize = dem.tileSize;
    const zoom = dem.zoom;
    if (!origW || !origH || !tileSize || !Number.isFinite(zoom)) return Infinity;

    const mosaicSize = tileSize * Math.pow(2, zoom);
    const scale = mosaicSize / origW;
    const scaledH = origH * scale;
    const offsetY = (mosaicSize - scaledH) / 2;

    // lon/lat → source-space col/row (mirrors DEMTileRenderer.centerOnLatLon)
    let srcCol = (lon - meta.minX) / meta.resX;
    let srcRow = (lat - meta.maxY) / meta.resY;
    const mod = (x, n) => {
        const m = x - Math.floor(x / n) * n;
        return m < 0 ? m + n : m;
    };
    srcCol = mod(srcCol, origW);
    srcRow = mod(srcRow, origH);

    const mosaicX = srcCol * scale;
    const mosaicY = srcRow * scale + offsetY;

    // Bilinear sample — source depends on atlas vs CPU path
    const useTileCache = dem.useAtlas && dem.sampleAtMosaic;
    const data = !useTileCache ? dem.currentAssembledData : null;
    const size = !useTileCache ? dem.currentAssembledSize : 0;

    if (!useTileCache && (!data || !size)) return Infinity;

    // Sample function: tile-cache-direct (atlas) or assembled buffer (CPU)
    const sample = useTileCache
        ? (mx, my) => dem.sampleAtMosaic(mx, my)
        : (mx, my) => {
              const lx = mx - (dem.assemblyOriginX || 0);
              const ly = my - (dem.assemblyOriginY || 0);
              if (lx < 0 || ly < 0 || lx > size - 1 || ly > size - 1) return NaN;
              return data[Math.floor(ly) * size + Math.floor(lx)];
          };

    const x0 = Math.floor(mosaicX);
    const y0 = Math.floor(mosaicY);
    const fx = mosaicX - x0;
    const fy = mosaicY - y0;

    const v00 = sample(x0, y0);
    const v10 = sample(x0 + 1, y0);
    const v01 = sample(x0, y0 + 1);
    const v11 = sample(x0 + 1, y0 + 1);
    const ok00 = !Number.isNaN(v00);
    const ok10 = !Number.isNaN(v10);
    const ok01 = !Number.isNaN(v01);
    const ok11 = !Number.isNaN(v11);
    const okCount = (ok00 ? 1 : 0) + (ok10 ? 1 : 0) + (ok01 ? 1 : 0) + (ok11 ? 1 : 0);
    if (okCount === 0) return Infinity;

    let elev;
    if (okCount === 4) {
        elev = v00 * (1 - fx) * (1 - fy) + v10 * fx * (1 - fy) + v01 * (1 - fx) * fy + v11 * fx * fy;
    } else {
        let bestD = Infinity;
        elev = NaN;
        if (ok00) {
            const d = Math.hypot(fx, fy);
            if (d < bestD) {
                bestD = d;
                elev = v00;
            }
        }
        if (ok10) {
            const d = Math.hypot(1 - fx, fy);
            if (d < bestD) {
                bestD = d;
                elev = v10;
            }
        }
        if (ok01) {
            const d = Math.hypot(fx, 1 - fy);
            if (d < bestD) {
                bestD = d;
                elev = v01;
            }
        }
        if (ok11) {
            const d = Math.hypot(1 - fx, 1 - fy);
            if (d < bestD) {
                bestD = d;
                elev = v11;
            }
        }
    }

    return elev < 0 ? -elev : 0;
}
