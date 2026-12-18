#!/usr/bin/env node
/**
 * outlines.mjs - The flood bands' outlines (C6 World Tsunami Risk; Kaveh
 * 2026-11-11, "Outlines over clear bands": crisp lines of constant screen
 * width around each band, visible at every zoom, loaded by view). Around each
 * band of the map (water on land from 0.3, 1 and 2 m: tiles.mjs RAMP), lines
 * traced on the finest depths risk.mjs keeps (--depth: <x>/<y>.u8.gz, depth
 * bytes of level z) by marching squares on the pixel centres, each crossing
 * halfway between two centres (where the drape's colour changes), diagonal
 * neighbours joined; joined across tiles; simplified for each level
 * (Douglas-Peucker, half a pixel of that level) and cut into the overlay
 * grid's tiles (level z: 2^z x 2^(z-1) tiles from 180°W, 90°N; one at level
 * 0). Writes <out>/{level}/{x}/{y}.bin (prism-line-tile/v1, read by
 * src/modules/tsunami/lineTiles.js), <out>/index.json (prism-tile-index/v1)
 * and <out>/outlines.json (prism-flood-outlines/v1: bands, levels, lengths).
 *
 * Usage: node tools/tsunami/outlines.mjs --depth <risk.mjs's depth folder> --out data/Tsunami/outlines [--z 9]
 *
 * @license MIT
 * Copyright ©2006-2026 International Commission for the Scientific Exploration of the Mediterranean Sea
 * (CIESM Monaco - Paris). Author: Kaveh Rassoulzadegan.
 * Released under the MIT License.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { RAMP, TILE, byteDepth } from './tiles.mjs';

export const FORMAT = 'prism-flood-outlines/v1';
export const LINE_TILE = 'prism-line-tile/v1';
const SPAN = TILE + 2; // a tile's mask with one pixel of its neighbours all round
const PACK = 2 ** 18; // a point: (x2 + 2) * PACK + (y2 + 2), doubled pixel coordinates
const Q = 65535; // tile-local coordinates, 0..Q across the tile

const tileKey = (x, y) => `${x},${y}`;

/** The first depth byte of each band (the map's colours read the bytes: tiles.mjs). */
export function bandBytes(ramp = RAMP) {
    return ramp.map(({ depth }) => {
        let b = 1;
        while (byteDepth(b) < depth) b++;
        return b;
    });
}

// Marching squares: corners TL 8, TR 4, BR 2, BL 1; edges T, R, B, L (0..3).
// Diagonal pixels at or above the limit stay joined (the saddles cut off the others).
const CASES = [
    [],
    [[3, 2]],
    [[2, 1]],
    [[3, 1]],
    [[0, 1]],
    [
        [3, 0],
        [1, 2],
    ],
    [[0, 2]],
    [[3, 0]],
    [[3, 0]],
    [[0, 2]],
    [
        [0, 1],
        [3, 2],
    ],
    [[0, 1]],
    [[3, 1]],
    [[1, 2]],
    [[3, 2]],
    [],
];

/** The packed point of a cell's edge (cell = its top-left pixel gx, gy). */
function edgePoint(gx, gy, edge) {
    let x2 = 2 * gx,
        y2 = 2 * gy;
    if (edge === 0) x2 += 1;
    else if (edge === 1) {
        x2 += 2;
        y2 += 1;
    } else if (edge === 2) {
        x2 += 1;
        y2 += 2;
    } else y2 += 1;
    return (x2 + 2) * PACK + (y2 + 2);
}

/** @returns {[number, number]} The doubled pixel coordinates of a packed point */
export function unpackPoint(p) {
    return [Math.floor(p / PACK) - 2, (p % PACK) - 2];
}

/**
 * The edge between the pixels at or above `limit` and the others. Absent
 * tiles are dry; the world's edges close what touches them.
 * @param {Map<string, Uint8Array>} tiles - "x,y" → TILE × TILE depth bytes
 * @param {number} limit - Depth byte
 * @returns {number[]} Segments: pairs of packed points
 */
export function bandSegments(tiles, limit) {
    const out = [];
    const mask = new Uint8Array(SPAN * SPAN);
    const has = (x, y) => tiles.has(tileKey(x, y));
    for (const [k, own] of tiles) {
        const [tx, ty] = k.split(',').map(Number);
        fillMask(mask, tiles, tx, ty, own, limit);
        for (let cy = -1; cy < TILE; cy++) {
            for (let cx = -1; cx < TILE; cx++) {
                const i = (cy + 1) * SPAN + cx + 1;
                const index = (mask[i] << 3) | (mask[i + 1] << 2) | (mask[i + SPAN + 1] << 1) | mask[i + SPAN];
                if (index === 0 || index === 15) continue;
                // A cell on the tile's left or top edge: the first tile holding one of its corners draws it
                if ((cx < 0 || cy < 0) && !ownsCell(has, tx, ty, cx, cy)) continue;
                const gx = tx * TILE + cx,
                    gy = ty * TILE + cy;
                for (const [a, b] of CASES[index]) out.push(edgePoint(gx, gy, a), edgePoint(gx, gy, b));
            }
        }
    }
    return out;
}

/** A tile's mask (1: at or above the limit) with one pixel of its neighbours all round. */
function fillMask(mask, tiles, tx, ty, own, limit) {
    mask.fill(0);
    for (let r = 0; r < TILE; r++) {
        const row = (r + 1) * SPAN + 1;
        for (let c = 0; c < TILE; c++) mask[row + c] = own[r * TILE + c] >= limit ? 1 : 0;
    }
    const at = (dx, dy) => tiles.get(tileKey(tx + dx, ty + dy));
    const set = (mr, mc, t, r, c) => (mask[mr * SPAN + mc] = t[r * TILE + c] >= limit ? 1 : 0);
    const last = TILE - 1,
        end = SPAN - 1;
    // The neighbours' pixels next to this tile: their last or first row, column or corner
    const up = at(0, -1),
        down = at(0, 1),
        left = at(-1, 0),
        right = at(1, 0);
    for (let k = 0; k < TILE; k++) {
        if (up) set(0, k + 1, up, last, k);
        if (down) set(end, k + 1, down, 0, k);
        if (left) set(k + 1, 0, left, k, last);
        if (right) set(k + 1, end, right, k, 0);
    }
    const nw = at(-1, -1),
        ne = at(1, -1),
        sw = at(-1, 1),
        se = at(1, 1);
    if (nw) set(0, 0, nw, last, last);
    if (ne) set(0, end, ne, last, 0);
    if (sw) set(end, 0, sw, 0, last);
    if (se) set(end, end, se, 0, 0);
}

/** Whether tile (tx, ty) draws the cell at local (cx, cy): the first tile present among its corners' TL, TR, BL, BR. */
function ownsCell(has, tx, ty, cx, cy) {
    const corners = [
        [cx, cy],
        [cx + 1, cy],
        [cx, cy + 1],
        [cx + 1, cy + 1],
    ];
    for (const [c, r] of corners) {
        const ox = tx + Math.floor(c / TILE),
            oy = ty + Math.floor(r / TILE);
        if (has(ox, oy)) return ox === tx && oy === ty;
    }
    return false;
}

/**
 * Segments joined into lines; a ring ends on its first point.
 * @param {number[]} segs - Pairs of packed points
 * @returns {number[][]} Lines of packed points
 */
export function joinSegments(segs) {
    const next = new Map();
    const link = (p, q) => {
        const n = next.get(p);
        if (n) n.push(q);
        else next.set(p, [q]);
    };
    for (let i = 0; i < segs.length; i += 2) {
        link(segs[i], segs[i + 1]);
        link(segs[i + 1], segs[i]);
    }
    const seen = new Set();
    const walk = (start) => {
        const line = [start];
        seen.add(start);
        let prev = null,
            cur = start;
        for (;;) {
            const n = next.get(cur);
            const to = n[0] !== prev ? n[0] : n[1];
            if (to === undefined) break;
            if (to === start) {
                line.push(start);
                break;
            }
            if (seen.has(to)) break;
            line.push(to);
            seen.add(to);
            prev = cur;
            cur = to;
        }
        return line;
    };
    const lines = [];
    // Lines open at the world's edges first, then the rings
    for (const [p, n] of next) if (n.length === 1 && !seen.has(p)) lines.push(walk(p));
    for (const p of next.keys()) if (!seen.has(p)) lines.push(walk(p));
    return lines;
}

/** A line of packed points in degrees at level z ([lon, lat, …], pixel centres at their middle). */
export function lineDegrees(line, z) {
    const deg = 360 / (TILE * 2 ** z);
    const flat = new Array(line.length * 2);
    line.forEach((p, i) => {
        const [x2, y2] = unpackPoint(p);
        flat[i * 2] = -180 + (x2 / 2 + 0.5) * deg;
        flat[i * 2 + 1] = 90 - (y2 / 2 + 0.5) * deg;
    });
    return flat;
}

/**
 * Douglas-Peucker on [lon, lat, …] (degrees, flat). A ring (first point =
 * last) keeps its farthest point from the first and at least 3 points; a
 * line its ends.
 * @returns {number[]}
 */
export function simplify(flat, tol) {
    const n = flat.length / 2;
    if (n <= 2) return flat.slice();
    const ring = flat[0] === flat[(n - 1) * 2] && flat[1] === flat[(n - 1) * 2 + 1];
    const keep = new Uint8Array(n);
    keep[0] = keep[n - 1] = 1;
    const stack = [];
    if (ring) {
        let far = 1,
            best = -1;
        for (let i = 1; i < n - 1; i++) {
            const d = (flat[i * 2] - flat[0]) ** 2 + (flat[i * 2 + 1] - flat[1]) ** 2;
            if (d > best) {
                best = d;
                far = i;
            }
        }
        keep[far] = 1;
        stack.push([0, far], [far, n - 1]);
    } else {
        stack.push([0, n - 1]);
    }
    while (stack.length) {
        const [a, b] = stack.pop();
        if (b - a < 2) continue;
        const ax = flat[a * 2],
            ay = flat[a * 2 + 1];
        const dx = flat[b * 2] - ax,
            dy = flat[b * 2 + 1] - ay;
        const len2 = dx * dx + dy * dy;
        let worst = -1,
            at = -1;
        for (let i = a + 1; i < b; i++) {
            const px = flat[i * 2] - ax,
                py = flat[i * 2 + 1] - ay;
            let d;
            if (len2 === 0) d = px * px + py * py;
            else {
                const t = Math.max(0, Math.min(1, (px * dx + py * dy) / len2));
                d = (px - t * dx) ** 2 + (py - t * dy) ** 2;
            }
            if (d > worst) {
                worst = d;
                at = i;
            }
        }
        if (worst > tol * tol) {
            keep[at] = 1;
            stack.push([a, at], [at, b]);
        }
    }
    const out = [];
    for (let i = 0; i < n; i++) if (keep[i]) out.push(flat[i * 2], flat[i * 2 + 1]);
    return out;
}

/** The overlay grid at level z: tiles across, down, and their size in degrees. */
export function gridOf(z) {
    const nx = 2 ** z,
        ny = Math.max(1, nx / 2);
    return { nx, ny, dLon: 360 / nx, dLat: 180 / ny };
}

/**
 * Lines cut into the tiles of level z, each piece ending on the tile's edge.
 * @param {{band: number, pts: number[]}[]} lines - Degrees
 * @returns {Map<string, {band: number, pts: number[]}[]>} "x,y" → pieces
 */
export function cutIntoTiles(lines, z) {
    const { nx, ny, dLon, dLat } = gridOf(z);
    const tileX = (lon) => Math.min(nx - 1, Math.max(0, Math.floor((lon + 180) / dLon)));
    const tileY = (lat) => Math.min(ny - 1, Math.max(0, Math.floor((90 - lat) / dLat)));
    const tiles = new Map();
    for (const { band, pts } of lines) {
        let piece = null,
            pieceKey = null;
        const add = (k, x0, y0, x1, y1) => {
            if (k !== pieceKey) {
                piece = { band, pts: [x0, y0] };
                pieceKey = k;
                if (!tiles.has(k)) tiles.set(k, []);
                tiles.get(k).push(piece);
            }
            piece.pts.push(x1, y1);
        };
        if (pts.length === 2) {
            add(tileKey(tileX(pts[0]), tileY(pts[1])), pts[0], pts[1], pts[0], pts[1]);
            continue;
        }
        for (let i = 0; i + 3 < pts.length; i += 2) {
            const ax = pts[i],
                ay = pts[i + 1],
                bx = pts[i + 2],
                by = pts[i + 3];
            const ts = [0, 1];
            crossings(ax, bx, -180, dLon, ts);
            crossings(-ay, -by, -90, dLat, ts);
            ts.sort((p, q) => p - q);
            for (let k = 0; k + 1 < ts.length; k++) {
                const t0 = ts[k],
                    t1 = ts[k + 1];
                if (t1 - t0 < 1e-12) continue;
                const tm = (t0 + t1) / 2;
                const key = tileKey(tileX(ax + (bx - ax) * tm), tileY(ay + (by - ay) * tm));
                add(key, ax + (bx - ax) * t0, ay + (by - ay) * t0, ax + (bx - ax) * t1, ay + (by - ay) * t1);
            }
        }
    }
    return tiles;
}

/** Where a segment from a to b crosses the grid lines start + k·step (parameters 0..1, pushed to ts). */
function crossings(a, b, start, step, ts) {
    if (a === b) return;
    const lo = Math.min(a, b),
        hi = Math.max(a, b);
    for (let k = Math.ceil((lo - start) / step); start + k * step < hi; k++) {
        const v = start + k * step;
        if (v > lo) ts.push((v - a) / (b - a));
    }
}

/**
 * One tile's lines (prism-line-tile/v1, little-endian): Uint32 lines, points;
 * Uint8 band per line (padded to 4 bytes); Uint32 end per line (its last
 * point + 1); Uint16 x, y per point, 0..65535 across the tile (west → east,
 * north → south). A line shorter than a step keeps two points a step apart
 * (drawn as a dot).
 * @param {{band: number, pts: number[]}[]} pieces - Degrees
 * @param {{west: number, north: number, dLon: number, dLat: number}} box
 * @returns {Buffer}
 */
export function encodeLineTile(pieces, box) {
    const lines = [];
    for (const { band, pts } of [...pieces].sort((a, b) => a.band - b.band)) {
        const q = [];
        for (let i = 0; i < pts.length; i += 2) {
            const x = Math.round(Math.min(1, Math.max(0, (pts[i] - box.west) / box.dLon)) * Q);
            const y = Math.round(Math.min(1, Math.max(0, (box.north - pts[i + 1]) / box.dLat)) * Q);
            if (q.length && q[q.length - 2] === x && q[q.length - 1] === y) continue;
            q.push(x, y);
        }
        if (q.length === 2) q.push(q[0] < Q ? q[0] + 1 : q[0] - 1, q[1]);
        lines.push({ band, q });
    }
    const nLines = lines.length;
    const nPoints = lines.reduce((s, l) => s + l.q.length / 2, 0);
    const bandBytesLen = Math.ceil(nLines / 4) * 4;
    const buf = Buffer.alloc(8 + bandBytesLen + nLines * 4 + nPoints * 4);
    buf.writeUInt32LE(nLines, 0);
    buf.writeUInt32LE(nPoints, 4);
    let end = 0;
    lines.forEach(({ band, q }, i) => {
        buf.writeUInt8(band, 8 + i);
        end += q.length / 2;
        buf.writeUInt32LE(end, 8 + bandBytesLen + i * 4);
    });
    let o = 8 + bandBytesLen + nLines * 4;
    for (const { q } of lines) {
        for (const v of q) {
            buf.writeUInt16LE(v, o);
            o += 2;
        }
    }
    return buf;
}

/** Length of a line in km (degrees on the sphere, segment by segment). */
export function lengthKm(flat) {
    let km = 0;
    for (let i = 0; i + 3 < flat.length; i += 2) {
        const lat = (((flat[i + 1] + flat[i + 3]) / 2) * Math.PI) / 180;
        const dx = (flat[i + 2] - flat[i]) * Math.cos(lat),
            dy = flat[i + 3] - flat[i + 1];
        km += Math.hypot(dx, dy) * 111.195;
    }
    return km;
}

/** The depth tiles of a folder (<x>/<y>.u8.gz). */
export function readDepthTiles(dir) {
    const tiles = new Map();
    for (const xd of fs.readdirSync(dir)) {
        if (!/^\d+$/.test(xd)) continue;
        for (const f of fs.readdirSync(path.join(dir, xd))) {
            const m = f.match(/^(\d+)\.u8\.gz$/);
            if (m) tiles.set(tileKey(+xd, +m[1]), new Uint8Array(zlib.gunzipSync(fs.readFileSync(path.join(dir, xd, f)))));
        }
    }
    return tiles;
}

function main() {
    const { values } = parseArgs({
        options: { depth: { type: 'string' }, out: { type: 'string' }, z: { type: 'string', default: '9' } },
    });
    if (!values.depth || !values.out) {
        console.error('Usage: node tools/tsunami/outlines.mjs --depth <depth folder> --out <outlines folder> [--z 9]');
        process.exit(1);
    }
    const z = Number(values.z);
    const t0 = Date.now();
    const tiles = readDepthTiles(values.depth);
    const { nx } = gridOf(z);
    const atEdge = [...tiles.keys()].filter((k) => k.startsWith('0,') || k.startsWith(`${nx - 1},`)).length;
    console.log(`${tiles.size} depth tiles of level ${z} read (${atEdge} on the date line)`);

    const lines = [];
    const km = [];
    bandBytes().forEach((limit, band) => {
        const segs = bandSegments(tiles, limit);
        const joined = joinSegments(segs);
        let total = 0;
        for (const line of joined) {
            const pts = lineDegrees(line, z);
            total += lengthKm(pts);
            lines.push({ band, pts });
        }
        km.push(Math.round(total));
        console.log(`band ${band} (from byte ${limit}): ${segs.length / 2} segments, ${joined.length} lines, ${Math.round(total)} km`);
    });

    // A fresh pyramid: earlier levels' tiles go
    for (let lz = 0; lz <= z; lz++) fs.rmSync(path.join(values.out, String(lz)), { recursive: true, force: true });
    const index = {};
    let files = 0,
        bytes = 0;
    for (let lz = z; lz >= 0; lz--) {
        const { nx: lnx, dLon, dLat } = gridOf(lz);
        const tol = (0.5 * Math.min(dLon, dLat)) / TILE;
        const simplified = lines.map(({ band, pts }) => ({ band, pts: simplify(pts, tol) }));
        const cut = cutIntoTiles(simplified, lz);
        let points = 0;
        for (const [k, pieces] of cut) {
            const [x, y] = k.split(',').map(Number);
            const buf = encodeLineTile(pieces, { west: -180 + x * dLon, north: 90 - y * dLat, dLon, dLat });
            const dir = path.join(values.out, String(lz), String(x));
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, `${y}.bin`), buf);
            (index[lz] ??= []).push(y * lnx + x);
            points += buf.readUInt32LE(4);
            files++;
            bytes += buf.length;
        }
        index[lz]?.sort((a, b) => a - b);
        console.log(`level ${lz}: ${cut.size} tiles, ${points} points`);
    }
    fs.writeFileSync(path.join(values.out, 'index.json'), JSON.stringify({ format: 'prism-tile-index/v1', zooms: index }));
    const meta = {
        format: FORMAT,
        tiles: '{z}/{x}/{y}.bin',
        tileFormat: LINE_TILE,
        index: 'index.json',
        maxZoom: z,
        bands: RAMP.map(({ depth, rgb }, band) => ({
            depth,
            color: `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`,
            km: km[band],
        })),
        pixelMetres: Math.round((360 / (TILE * 2 ** z)) * 111195),
    };
    fs.writeFileSync(path.join(values.out, 'outlines.json'), `${JSON.stringify(meta, null, 2)}\n`);
    console.log(`${files} tiles, ${(bytes / 1e6).toFixed(1)} MB, ${((Date.now() - t0) / 1000).toFixed(1)} s → ${values.out}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
