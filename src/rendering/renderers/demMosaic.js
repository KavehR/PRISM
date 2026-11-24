/**
 * demMosaic.js - A terrain drawn from several elevation sources as one surface (Kaveh 2026-11-24, "One surface,
 * finest wins": GEBCO under EMODnet under Ifremer's surveys). The terrain's own pyramid (GEBCO) is the base; each
 * source is a sparse pyramid on the same grid (its tiles where it has data, NaN outside its footprint), read at its
 * own levels and past its last one from its last level's tiles. A tile of the mosaic is the base's heights with each
 * source shown over it, coarsest first, the finer over the coarser: blended in by its weights (0 at the edge of its
 * footprint where the sea goes on past it, 1 a few pixels in: no wall where two sources disagree; none where its
 * footprint meets the land), its index noted per pixel (hover names the source).
 *
 * A tile read for a finer one (its parent's, `up` levels above) is read as the terrain's shader reads a parent
 * (GlobeQuadtree qtSampleUp: between its texels' centres, bilinear, clamped to its own edge texels), so a mosaic tile
 * and the base's parent read beside it meet without a step.
 *
 * Source pyramid (tools/dem_tiles.py --source): <folder>/{z}/{x}/{y}.bin, 256 x 256 float32 (NaN: no data); the
 * tiles with a blend edge carry <folder>/{z}/{x}/{y}.w, 256 x 256 bytes (weight x 255); its index (index.json,
 * prism-tile-index/v1): per level the tiles it has (y x 2^z + x) and those with weights.
 *
 * @license MIT
 */

/** A tile's side, pixels */
export const TILE = 256;

const CELLS = TILE * TILE;

/** Per column of a tile read `up` levels above it: the parent's two texels and the second's weight */
const lerps = new Map();

/**
 * The parent texels a tile's columns (or rows) fall between when read from `up` levels above, at the tile's offset
 * among the parent's (its column modulo 2^up)
 * @param {number} up
 * @param {number} offset - The tile's column (row) within the parent, 0..2^up - 1
 * @returns {{j0: Int32Array, j1: Int32Array, f: Float32Array}}
 */
function lerpOf(up, offset) {
    const key = up * 65536 + offset;
    let l = lerps.get(key);
    if (l) return l;
    const k = 1 << up;
    const j0 = new Int32Array(TILE);
    const j1 = new Int32Array(TILE);
    const f = new Float32Array(TILE);
    for (let i = 0; i < TILE; i++) {
        // The pixel's centre in the parent's texels (theirs at j + 0.5), clamped to the tile's edge texels
        const X = Math.min(TILE - 0.5, Math.max(0.5, (offset * TILE + i + 0.5) / k));
        const a = Math.min(TILE - 1, Math.floor(X - 0.5));
        j0[i] = a;
        j1[i] = Math.min(TILE - 1, a + 1);
        f[i] = X - 0.5 - a;
    }
    l = { j0, j1, f };
    if (lerps.size > 512) lerps.clear();
    lerps.set(key, l);
    return l;
}

/**
 * Tile (x, y)'s pixels read from its ancestor `up` levels above (its texels exactly at 0), as the shader reads them
 * @param {Float32Array} parent - The ancestor's 256 x 256 values
 * @param {number} up - Levels above
 * @param {number} x - The tile's column at its own level
 * @param {number} y - Its row
 * @param {Float32Array} [out]
 * @returns {Float32Array}
 */
export function readFrom(parent, up, x, y, out = new Float32Array(CELLS)) {
    if (up === 0) {
        out.set(parent);
        return out;
    }
    const k = 1 << up;
    const cx = lerpOf(up, x & (k - 1));
    const cy = lerpOf(up, y & (k - 1));
    for (let r = 0; r < TILE; r++) {
        const a = cy.j0[r] * TILE;
        const b = cy.j1[r] * TILE;
        const fy = cy.f[r];
        const o = r * TILE;
        for (let c = 0; c < TILE; c++) {
            const c0 = cx.j0[c];
            const c1 = cx.j1[c];
            const fx = cx.f[c];
            const top = parent[a + c0] + (parent[a + c1] - parent[a + c0]) * fx;
            const bottom = parent[b + c0] + (parent[b + c1] - parent[b + c0]) * fx;
            out[o + c] = top + (bottom - top) * fy;
        }
    }
    return out;
}

/** @returns {Float32Array} A weights tile (bytes) as 0..1 */
export function weightsOf(bytes) {
    const out = new Float32Array(CELLS);
    for (let i = 0; i < CELLS; i++) out[i] = bytes[i] / 255;
    return out;
}

/**
 * A mosaic tile: the base's heights, each source over it (coarsest first) blended in by its weights where it has data
 * @param {Float32Array} base - The base's heights for the tile (read from its ancestor past its last level)
 * @param {{heights: Float32Array, weights?: Float32Array|null, index: number}[]} layers - The sources' heights and
 *   weights for the tile (as read: readFrom), coarsest first; `index`: what the per-pixel record notes for it
 * @param {Float32Array} [out]
 * @param {Uint8Array} [drawn] - Receives per pixel the index of the source drawn there (the last over half its weight;
 *   0: the base)
 * @returns {Float32Array}
 */
export function composeTile(base, layers, out = new Float32Array(CELLS), drawn = null) {
    out.set(base);
    drawn?.fill(0);
    for (const layer of layers) {
        const h = layer.heights;
        const w = layer.weights ?? null;
        for (let i = 0; i < CELLS; i++) {
            const v = h[i];
            if (v !== v) continue;
            const a = w ? w[i] : 1;
            if (!(a > 0)) continue;
            const was = out[i];
            // Where the base has none (a gap of its own), the source alone
            out[i] = was === was ? was + (v - was) * a : v;
            if (drawn && a >= 0.5) drawn[i] = layer.index;
        }
    }
    return out;
}

/**
 * A source pyramid's index read into lookups (prism-tile-index/v1, its `weights` the tiles with a blend edge)
 * @param {{zooms: Object<string, number[]>, weights?: Object<string, number[]>}} index
 * @returns {{levels: number[], has: (z: number, x: number, y: number) => boolean,
 *   weighted: (z: number, x: number, y: number) => boolean}}
 */
export function sourceIndex(index) {
    const sets = new Map();
    const weighted = new Map();
    for (const [z, list] of Object.entries(index?.zooms ?? {})) sets.set(Number(z), new Set(list));
    for (const [z, list] of Object.entries(index?.weights ?? {})) weighted.set(Number(z), new Set(list));
    const levels = [...sets.keys()].sort((a, b) => a - b);
    return {
        levels,
        has: (z, x, y) => !!sets.get(z)?.has(y * 2 ** z + x),
        weighted: (z, x, y) => !!weighted.get(z)?.has(y * 2 ** z + x),
    };
}
