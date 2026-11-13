/**
 * tileGrid.js — A tile of PRISM's overlay grid cut from a tile set kept on
 * another grid (Kaveh 2026-11-12, "Our own copy": NASA's Blue Marble kept as
 * GIBS's WMTS serves it, tools/bluemarble.mjs). The set (`prism-tile-grid/v1`,
 * its tiles.json): `tiles` (a path with {level}, {row}, {col}), `tileSize`
 * (px), `west` and `north` (its top-left corner, degrees), `span0` (a level-0
 * tile's side, degrees; level n's is span0 / 2^n) and `matrices` ([columns,
 * rows] per level). No THREE here: WMSOverlayRenderer draws the pieces.
 *
 * @license MIT
 */
import { dataUrl } from '../../utils/appUrls.js';

/** The format of a tile set's description (tiles.json). */
export const TILE_GRID_FORMAT = 'prism-tile-grid/v1';

/**
 * A tile set's description, read through the data home (asked again each time: a cached old one could name
 * tiles no longer there), with `url(level, row, col)` for its tiles. Used by WmsLayer and the flight's drape.
 * @param {string} path - Its tiles.json, from the data root
 * @returns {Promise<Object>}
 */
export async function readTileGrid(path) {
    const res = await fetch(dataUrl(path), { cache: 'no-cache' });
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    const grid = await res.json();
    if (grid.format !== TILE_GRID_FORMAT || !Array.isArray(grid.matrices))
        throw new Error(`${path} is not a ${TILE_GRID_FORMAT} file`);
    return { ...grid, url: (level, row, col) => dataUrl(gridTilePath(grid, level, row, col)) };
}

/**
 * The set's level for an overlay tile: the coarsest whose pixels are at least as fine as the tile's.
 * @param {Object} grid - prism-tile-grid/v1
 * @param {number} degPerPx - The overlay tile's degrees of longitude per pixel
 * @returns {number}
 */
export function gridLevel(grid, degPerPx) {
    for (let n = 0; n < grid.matrices.length; n++) {
        if (grid.span0 / 2 ** n / grid.tileSize <= degPerPx * (1 + 1e-9)) return n;
    }
    return grid.matrices.length - 1;
}

/**
 * The pieces of an overlay tile: the set's tiles under its box, each with where it is drawn on the tile (its
 * whole image, from (x, y), w × h pixels: the canvas clips what falls outside). On whole pixels, each edge
 * from its own column or row line, so neighbours share it exactly: pieces meeting inside a pixel would each
 * half-cover it and leave it part clear, a dark seam over the black ground along the set's tile edges
 * (Kaveh 2026-11-13, on the globe at 54°N and 36°E).
 * @param {Object} grid - prism-tile-grid/v1
 * @param {{west: number, east: number, south: number, north: number}} bbox - The overlay tile, degrees
 * @param {number} w - Its width, px
 * @param {number} h - Its height, px
 * @returns {{level: number, row: number, col: number, x: number, y: number, w: number, h: number}[]}
 */
export function gridPieces(grid, bbox, w, h) {
    const level = gridLevel(grid, (bbox.east - bbox.west) / w);
    const span = grid.span0 / 2 ** level;
    const [cols, rows] = grid.matrices[level];
    const eps = 1e-9;
    const c0 = Math.max(0, Math.floor((bbox.west - grid.west) / span + eps));
    const c1 = Math.min(cols - 1, Math.floor((bbox.east - grid.west) / span - eps));
    const r0 = Math.max(0, Math.floor((grid.north - bbox.north) / span + eps));
    const r1 = Math.min(rows - 1, Math.floor((grid.north - bbox.south) / span - eps));
    const sx = w / (bbox.east - bbox.west),
        sy = h / (bbox.north - bbox.south);
    // The tile's pixel on a column line (west edge of that column) and on a row line (north edge of that row)
    const colX = (col) => Math.round((grid.west + col * span - bbox.west) * sx);
    const rowY = (row) => Math.round((bbox.north - (grid.north - row * span)) * sy);
    const out = [];
    for (let row = r0; row <= r1; row++) {
        for (let col = c0; col <= c1; col++) {
            const x = colX(col),
                y = rowY(row);
            out.push({ level, row, col, x, y, w: colX(col + 1) - x, h: rowY(row + 1) - y });
        }
    }
    return out;
}

/** A tile of the set's path: its template with level, row and column. */
export function gridTilePath(grid, level, row, col) {
    return grid.tiles.replace('{level}', level).replace('{row}', row).replace('{col}', col);
}
