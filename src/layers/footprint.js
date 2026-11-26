/**
 * footprint.js - Where a tile pyramid has data, as an outline (Kaveh 2026-11-26, "highlight the extents of a layer
 * when I hover it in the Outliner", "Its data footprint"): marching squares over its tiles' no-data mask at one level,
 * the line between a pixel with data and one without (halfway between their centres, a corner cut diagonally), across
 * tile edges as one picture; its holes outlined too. PRISM's pyramid: level z has 2^z × 2^z tiles of 256 × 256 pixels
 * over 360° by 360°, a pixel 360 / (256 × 2^z) degrees, rows from 90°N offset by a quarter (GEBCO's grid;
 * tools/dem_tiles.py), values at the pixels' centres, NaN where there is no data.
 *
 * @license MIT
 */

/** A tile's side, pixels */
const SIDE = 256;

/** A footprint is traced only from this many tiles at most (EMODnet's 178 at its level 6 are not: 45 MB to read) */
export const MAX_FOOTPRINT_TILES = 64;

// Per cell case (its corners with data: top-left 8, top-right 4, bottom-right 2, bottom-left 1), the segments joining
// its sides' midpoints, two side numbers each: top 0, right 1, bottom 2, left 3 (the saddles 5 and 10: two corners)
const CASES = [
    [],
    [3, 2],
    [2, 1],
    [3, 1],
    [0, 1],
    [0, 1, 3, 2],
    [0, 2],
    [0, 3],
    [0, 3],
    [0, 2],
    [0, 3, 2, 1],
    [0, 1],
    [3, 1],
    [2, 1],
    [3, 2],
    [],
];
// The sides' midpoints within a cell (its corners the pixel centres u, u + 1 and v, v + 1)
const MID_U = [0.5, 1, 0.5, 0];
const MID_V = [0, 0.5, 1, 0.5];

/**
 * @param {Map<string, ArrayLike<number>>} tiles - "x/y" → the tile's 256 × 256 values, rows from the north (NaN: none)
 * @param {number} z - Their level
 * @returns {Float64Array} The outline's segments: lon, lat of one end, then of the other, degrees
 */
export function footprintSegments(tiles, z) {
    const keys = [...tiles.keys()].map((key) => key.split('/').map(Number));
    if (!keys.length) return new Float64Array(0);
    let x0 = Infinity,
        x1 = -Infinity,
        y0 = Infinity,
        y1 = -Infinity;
    for (const [x, y] of keys) {
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
    }
    // The tiles' mask with an empty pixel round it: every outline closes
    const w = (x1 - x0 + 1) * SIDE + 2;
    const h = (y1 - y0 + 1) * SIDE + 2;
    const mask = new Uint8Array(w * h);
    for (const [key, values] of tiles) {
        const [tx, ty] = key.split('/').map(Number);
        const c0 = (tx - x0) * SIDE + 1;
        const r0 = (ty - y0) * SIDE + 1;
        for (let i = 0; i < SIDE; i++) {
            const row = (r0 + i) * w + c0;
            for (let j = 0; j < SIDE; j++) if (!Number.isNaN(values[i * SIDE + j])) mask[row + j] = 1;
        }
    }
    // A mask point (u, v) as degrees: its pixel's centre at this level
    const pixel = 360 / (SIDE * 2 ** z);
    const first = (SIDE * 2 ** z) / 4;
    const lon0 = -180 + (x0 * SIDE - 1 + 0.5) * pixel;
    const lat0 = 90 - (y0 * SIDE - 1 - first + 0.5) * pixel;
    const out = [];
    for (let v = 0; v < h - 1; v++) {
        for (let u = 0; u < w - 1; u++) {
            const k = v * w + u;
            const cell = (mask[k] << 3) | (mask[k + 1] << 2) | (mask[k + w + 1] << 1) | mask[k + w];
            if (cell === 0 || cell === 15) continue;
            const sides = CASES[cell];
            for (let s = 0; s < sides.length; s++) {
                const side = sides[s];
                out.push(lon0 + (u + MID_U[side]) * pixel, lat0 - (v + MID_V[side]) * pixel);
            }
        }
    }
    return Float64Array.from(out);
}
