/**
 * DemSample.js — bilinear (lon, lat) → value sampler against a
 * DEMTileRenderer's tiles: its tile cache (atlas path) or its currently
 * assembled Float32 grid (CPU path).
 *
 * Shape of the `dem` argument (a DEMTileRenderer instance — or a test
 * stub with the same shape):
 *   - currentAssembledData: Float32Array (length = size × size, NaN = no cov.)
 *   - currentAssembledSize: integer (edge length in mosaic pixels)
 *   - assemblyOriginX / assemblyOriginY: top-left mosaic-pixel coords of the grid
 *   - tileSize: pixels per tile
 *   - zoom: active zoom level; _renderedZoom: the level the assembled grid holds
 *   - metadata: { minX, maxY, resX, resY, width, height }  (pyramid JSON contract)
 *   - useAtlas + sampleAtMosaic(mx, my): tile-cache lookup (atlas path)
 *
 * Returns the pyramid's value in its own unit — for an elevation DEM, signed
 * metres (+ above sea level, − below). Returns NaN where it is unknown (no
 * dem, no data, out of the loaded range, or all 4 bilinear corners NaN).
 * `out.level` receives the zoom level read (the coarsest of the corners
 * used; the tile cache falls back to coarser tiles while finer ones load).
 */

/**
 * @param {Object|null} dem - DEMTileRenderer-like object (see shape above)
 * @param {number} lon - geographic longitude in degrees
 * @param {number} lat - geographic latitude in degrees
 * @param {{level: number}|null} [out] - Receives the zoom level read (-1 when unknown)
 * @returns {number} The value at (lon, lat), or NaN when unknown
 */
export function demValueAt(dem, lon, lat, out = null) {
    if (out) out.level = -1;
    if (!dem) return NaN;
    const meta = dem.metadata;
    if (!meta) return NaN;
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return NaN;

    const useTileCache = dem.useAtlas && dem.sampleAtMosaic;
    const origW = meta.width;
    const origH = meta.height;
    const tileSize = dem.tileSize;
    // The assembled grid holds the level last drawn; the tile cache answers at the live zoom
    const zoom = useTileCache ? dem.zoom : (dem._renderedZoom ?? dem.zoom);
    if (!origW || !origH || !tileSize || !Number.isFinite(zoom)) return NaN;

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
    const data = !useTileCache ? dem.currentAssembledData : null;
    const size = !useTileCache ? dem.currentAssembledSize : 0;

    if (!useTileCache && (!data || !size)) return NaN;

    // Sample function: tile-cache-direct (atlas) or assembled buffer (CPU);
    // levels[c] = the level corner c was read at
    const levels = [zoom, zoom, zoom, zoom];
    const read = { level: -1 };
    const sample = useTileCache
        ? (mx, my, c) => {
              read.level = -1;
              const v = dem.sampleAtMosaic(mx, my, read);
              levels[c] = read.level;
              return v;
          }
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

    const v00 = sample(x0, y0, 0);
    const v10 = sample(x0 + 1, y0, 1);
    const v01 = sample(x0, y0 + 1, 2);
    const v11 = sample(x0 + 1, y0 + 1, 3);
    const ok00 = Number.isFinite(v00);
    const ok10 = Number.isFinite(v10);
    const ok01 = Number.isFinite(v01);
    const ok11 = Number.isFinite(v11);
    const okCount = (ok00 ? 1 : 0) + (ok10 ? 1 : 0) + (ok01 ? 1 : 0) + (ok11 ? 1 : 0);
    if (okCount === 0) return NaN;
    if (okCount === 4) {
        if (out) out.level = Math.min(...levels);
        return v00 * (1 - fx) * (1 - fy) + v10 * fx * (1 - fy) + v01 * (1 - fx) * fy + v11 * fx * fy;
    }

    // Some corners missing: the nearest valid one
    let best = NaN;
    let bestD = Infinity;
    let bestC = -1;
    const nearest = (c, ok, v, dx, dy) => {
        const d = Math.hypot(dx, dy);
        if (ok && d < bestD) {
            bestD = d;
            best = v;
            bestC = c;
        }
    };
    nearest(0, ok00, v00, fx, fy);
    nearest(1, ok10, v10, 1 - fx, fy);
    nearest(2, ok01, v01, fx, 1 - fy);
    nearest(3, ok11, v11, 1 - fx, 1 - fy);
    if (out) out.level = levels[bestC];
    return best;
}
