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
 * (GlobeQuadtree qtSampleUp: between its texels' centres, bilinear, across its edges from the tiles beside it, its own
 * edge texels where there are none), so a mosaic tile and the base's parent read beside it meet without a step (Kaveh
 * 2026-11-26, "Fix before deploying": clamped to its own edge texels, every ancestor's edge showed as a dark line).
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

/** The ancestor read, a texel all round it (its neighbours' edge texels, else its own): one row of it */
const SIDE = TILE + 2;
const apron = new Float32Array(SIDE * SIDE);

/** Per column of a tile read `up` levels above it: the apron's two texels and the second's weight */
const lerps = new Map();

/**
 * The apron texels a tile's columns (or rows) fall between when read from `up` levels above, at the tile's offset
 * among the parent's (its column modulo 2^up): the ancestor's texel j is the apron's j + 1, its centre at j + 0.5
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
        // The pixel's centre in the ancestor's texels (0.5 / k to 256 - 0.5 / k): between apron texels 0 and 257
        const X = (offset * TILE + i + 0.5) / k;
        const a = Math.floor(X + 0.5);
        j0[i] = a;
        j1[i] = a + 1;
        f[i] = X + 0.5 - a;
    }
    l = { j0, j1, f };
    if (lerps.size > 512) lerps.clear();
    lerps.set(key, l);
    return l;
}

/**
 * The ancestor into the apron: its texels, round them its neighbours' edge texels (`around(dx, dy)`: the tile beside
 * it, null where there is none: its own edge texel, as the shader keeps it)
 */
function fillApron(parent, around) {
    const at = (dx, dy) => (around ? around(dx, dy) : null);
    const w = at(-1, 0);
    const e = at(1, 0);
    const n = at(0, -1);
    const s = at(0, 1);
    const last = TILE - 1;
    for (let r = 0; r < TILE; r++) {
        const o = (r + 1) * SIDE;
        apron.set(parent.subarray(r * TILE, r * TILE + TILE), o + 1);
        apron[o] = w ? w[r * TILE + last] : parent[r * TILE];
        apron[o + TILE + 1] = e ? e[r * TILE] : parent[r * TILE + last];
    }
    const bottom = (TILE + 1) * SIDE;
    for (let c = 0; c < TILE; c++) {
        apron[c + 1] = n ? n[last * TILE + c] : parent[c];
        apron[bottom + c + 1] = s ? s[c] : parent[last * TILE + c];
    }
    // Its corners: the diagonal neighbour's, else the nearest texel of a neighbour beside (east or west first), else its
    // own corner texel
    const nw = at(-1, -1);
    const ne = at(1, -1);
    const sw = at(-1, 1);
    const se = at(1, 1);
    const corner = (diagonal, d, side, s, above, a, own) =>
        diagonal ? diagonal[d] : side ? side[s] : above ? above[a] : own;
    apron[0] = corner(nw, CELLS - 1, w, last, n, last * TILE, parent[0]);
    apron[TILE + 1] = corner(ne, last * TILE, e, 0, n, CELLS - 1, parent[last]);
    apron[bottom] = corner(sw, last, w, CELLS - 1, s, 0, parent[last * TILE]);
    apron[bottom + TILE + 1] = corner(se, 0, e, last * TILE, s, last, parent[CELLS - 1]);
}

/**
 * Tile (x, y)'s pixels read from its ancestor `up` levels above, as the shader reads them: its texels exactly at 0;
 * above, bilinear between the ancestor's texels' centres, past its edge ones towards the tiles beside it
 * @param {Float32Array} parent - The ancestor's 256 x 256 values
 * @param {number} up - Levels above
 * @param {number} x - The tile's column at its own level
 * @param {number} y - Its row
 * @param {Float32Array} [out]
 * @param {((dx: number, dy: number) => ArrayLike<number>|null)|null} [around] - The ancestor's neighbour dx, dy (-1,
 *   0, 1) at its level, null where there is none (then its own edge texels: none given, the read is clamped to them)
 * @returns {Float32Array}
 */
export function readFrom(parent, up, x, y, out = new Float32Array(CELLS), around = null) {
    if (up === 0) {
        out.set(parent);
        return out;
    }
    const k = 1 << up;
    const cx = lerpOf(up, x & (k - 1));
    const cy = lerpOf(up, y & (k - 1));
    fillApron(parent, around);
    for (let r = 0; r < TILE; r++) {
        const a = cy.j0[r] * SIDE;
        const b = cy.j1[r] * SIDE;
        const fy = cy.f[r];
        const o = r * TILE;
        for (let c = 0; c < TILE; c++) {
            const c0 = cx.j0[c];
            const c1 = cx.j1[c];
            const fx = cx.f[c];
            const top = apron[a + c0] + (apron[a + c1] - apron[a + c0]) * fx;
            const bottom = apron[b + c0] + (apron[b + c1] - apron[b + c0]) * fx;
            out[o + c] = top + (bottom - top) * fy;
        }
    }
    return out;
}

/**
 * Which neighbours of the ancestor a tile read `up` levels above it reads past its edges: those beside the edges it
 * touches (its offset among the ancestor's first or last), the corner between two
 * @param {number} up
 * @param {number} x - The tile's column at its own level
 * @param {number} y - Its row
 * @returns {number[][]} [dx, dy] pairs
 */
export function neighboursRead(up, x, y) {
    if (up === 0) return [];
    const k = 1 << up;
    const dxs = [];
    const dys = [];
    if ((x & (k - 1)) === 0) dxs.push(-1);
    if ((x & (k - 1)) === k - 1) dxs.push(1);
    if ((y & (k - 1)) === 0) dys.push(-1);
    if ((y & (k - 1)) === k - 1) dys.push(1);
    const out = [];
    for (const dx of dxs) out.push([dx, 0]);
    for (const dy of dys) out.push([0, dy]);
    for (const dx of dxs) for (const dy of dys) out.push([dx, dy]);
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
