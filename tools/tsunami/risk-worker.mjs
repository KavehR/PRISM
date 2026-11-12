/**
 * risk-worker.mjs — One worker of risk.mjs: the flood of each tile of a block
 * (an area of 16 × 16 tiles of the finest level), its PNG tiles at the levels
 * inside the block, and the block's coarsest tile for the levels above.
 *
 * @license MIT
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { parentPort, workerData } from 'node:worker_threads';
import { floodGrid, openSea } from './flood.mjs';
import { classReader, gateReader, groundReader, isLand, isSeaAtHighWater } from './ground.mjs';
import { highWaterAt } from './tide.mjs';
import { TILE, depthByte, depthTilePNG, parentTile } from './tiles.mjs';

const { tileDir, groundDir, z, n, halo, outDir, depthDir, cells, bins, highWater } = workerData;
const { lon: cLon, lat: cLat, shore: cShore } = cells;
const MOSAIC = TILE * 2 ** z; // GEBCO's square mosaic at level z (the 180° of latitude in its middle half)
const PX = 360 / MOSAIC;
const Y_PAD = MOSAIC / 4;
const M_PER_DEG = (Math.PI / 180) * 6371000;
const SEARCH = 0.15; // degrees: how far a shore pixel looks for its coastal cell
const DEEP = -10; // m: the sea itself, never a pond inland

// The ground of level z (raw Float32, 256 × 256): ground.mjs's tiles (DeltaDTM on coastal land), else GEBCO's;
// and what each pixel is (land, sea, inland water) where DeltaDTM tells
const gebco = groundReader([groundDir, tileDir], z);
const classes = classReader(groundDir, z);
const gates = gateReader(groundDir, z); // low land's crests: the flood gets in only above them
const NEVER = 1e9; // m: a level no ground reaches, nor sinks below

/** The coastal cell nearest a point within SEARCH degrees: its index, or −1. */
function nearestCell(lon, lat) {
    const { size, nx, ny, start, list } = bins;
    const bi = Math.floor((lon + 180) / size),
        bj = Math.floor((lat + 90) / size);
    const k = Math.cos((lat * Math.PI) / 180) ** 2;
    let best = -1,
        bestD = SEARCH * SEARCH;
    for (let dj = -1; dj <= 1; dj++) {
        const j = bj + dj;
        if (j < 0 || j >= ny) continue;
        for (let di = -1; di <= 1; di++) {
            const i = (((bi + di) % nx) + nx) % nx;
            const b = j * nx + i;
            for (let p = start[b]; p < start[b + 1]; p++) {
                const q = list[p];
                let dl = cLon[q] - lon;
                dl -= 360 * Math.round(dl / 360);
                const d = dl * dl * k + (cLat[q] - lat) ** 2;
                if (d < bestD) [best, bestD] = [q, d];
            }
        }
    }
    return best;
}

/** The pixels holding a coastal cell's centre in a window of R × R pixels from GEBCO's pixel (px0, py0). */
function coastalPixels(R, px0, py0) {
    const seeds = [];
    const { size, nx, ny, start, list } = bins;
    const lonW = -180 + px0 * PX,
        latN = 90 - (py0 - Y_PAD) * PX;
    const bj0 = Math.max(0, Math.floor((latN - R * PX + 90) / size)),
        bj1 = Math.min(ny - 1, Math.floor((latN + 90) / size));
    for (let bj = bj0; bj <= bj1; bj++) {
        for (let k = Math.floor((lonW + 180) / size); k <= Math.floor((lonW + R * PX + 180) / size); k++) {
            const b = bj * nx + (((k % nx) + nx) % nx);
            for (let p = start[b]; p < start[b + 1]; p++) {
                const q = list[p];
                let dl = cLon[q] - lonW;
                dl -= 360 * Math.floor(dl / 360);
                const c = Math.floor(dl / PX),
                    r = Math.floor((latN - cLat[q]) / PX);
                if (c >= 0 && c < R && r >= 0 && r < R) seeds.push(r * R + c);
            }
        }
    }
    return seeds;
}

/** The flood over tile (x, y) of the overlay grid at level z, as depth bytes (null: dry), and its area per band. */
function floodTile(x, y) {
    const R = TILE + 2 * halo;
    const px0 = x * TILE - halo,
        py0 = (y + 2 ** (z - 2)) * TILE - halo; // the overlay's row y is GEBCO's row y + 2^(z−2)
    const ground = new Float32Array(R * R);
    const cls = new Uint8Array(R * R);
    let gate = null;
    for (let r = 0; r < R; r++) {
        const py = py0 + r;
        const ty = Math.floor(py / TILE);
        for (let c = 0; c < R; c++) {
            const px = (((px0 + c) % MOSAIC) + MOSAIC) % MOSAIC;
            const tx = Math.floor(px / TILE),
                p = (py % TILE) * TILE + (px % TILE);
            const t = gebco(tx, ty);
            ground[r * R + c] = t ? t[p] : 9999;
            const k = classes(tx, ty);
            if (k) cls[r * R + c] = k[p];
            const g = gates(tx, ty);
            if (g && g[p] > -Infinity) (gate ??= new Float32Array(R * R).fill(-Infinity))[r * R + c] = g[p];
        }
    }
    const latOf = (r) => 90 - (py0 + r - Y_PAD + 0.5) * PX;
    const lonOf = (c) => -180 + (px0 + c + 0.5) * PX;
    // High water, sampled every 8 pixels (its grid is 1/8°, 45 pixels)
    const hw = new Float32Array(R * R);
    for (let r = 0; r < R; r += 8) {
        for (let c = 0; c < R; c += 8) {
            const v = highWaterAt(highWater, lonOf(c + 4), latOf(r + 4));
            for (let rr = r; rr < Math.min(R, r + 8); rr++) hw.fill(v, rr * R + c, rr * R + Math.min(R, c + 8));
        }
    }
    // What the flood sees, as levels against the ground (ground.mjs `isLand`, `isSeaAtHighWater`): the sea at
    // high water, the land (dry land below mean sea level too), and inland water (neither: no flood crosses it,
    // none rises out of it)
    const seaLevel = new Float32Array(R * R),
        landLevel = new Float32Array(R * R);
    for (let i = 0; i < R * R; i++) {
        const k = cls[i],
            g = ground[i];
        seaLevel[i] = isSeaAtHighWater(k, g, hw[i]) ? NEVER : -NEVER; // ground ≤ it: the sea
        landLevel[i] = isLand(k, g, hw[i]) ? -NEVER : NEVER; // ground > it: land
    }
    // The open sea: sea pixels joined to deep water or to a coastal cell's own pixel. A pond, a polder or a
    // depression inland is not the sea: the tsunami does not rise out of it
    const open = openSea({
        ground,
        w: R,
        h: R,
        highWater: seaLevel,
        seeds: coastalPixels(R, px0, py0),
        deep: DEEP,
    });
    // The water level each sea pixel beside land gives the shore: high water + the coast's tsunami height
    const startLevel = new Float32Array(R * R).fill(NaN);
    let any = false;
    const landAt = (j) => ground[j] > landLevel[j];
    for (let r = 1; r < R - 1; r++) {
        for (let c = 1; c < R - 1; c++) {
            const i = r * R + c;
            if (!open[i]) continue;
            if (!landAt(i - 1) && !landAt(i + 1) && !landAt(i - R) && !landAt(i + R)) continue;
            const q = nearestCell(lonOf(c), latOf(r));
            if (q < 0 || !(cShore[q] > 0)) continue;
            startLevel[i] = hw[i] + cShore[q];
            any = true;
        }
    }
    if (!any) return null;
    const latMid = latOf(R / 2);
    const dy = PX * M_PER_DEG;
    const dx = dy * Math.cos((latMid * Math.PI) / 180);
    // The flood crosses land only (`landLevel`), low land behind a line only above its crest (`gate`); it starts
    // from the open sea, at high water + the wave
    const depth = floodGrid({ ground, w: R, h: R, highWater: landLevel, start: startLevel, dx, dy, n, gate });
    const bytes = new Uint8Array(TILE * TILE);
    const area = [0, 0, 0, 0]; // m², by band: < 0.3, 0.3–1, 1–2, ≥ 2 m
    let wet = false;
    for (let r = 0; r < TILE; r++) {
        const pxArea = dy * dy * Math.cos((latOf(r + halo) * Math.PI) / 180);
        for (let c = 0; c < TILE; c++) {
            const d = depth[(r + halo) * R + c + halo];
            if (!(d > 0)) continue;
            bytes[r * TILE + c] = depthByte(d);
            area[d < 0.3 ? 0 : d < 1 ? 1 : d < 2 ? 2 : 3] += pxArea;
            wet = true;
        }
    }
    return wet ? { bytes, area } : null;
}

function writeTile(level, x, y, bytes) {
    const dir = path.join(outDir, String(level), String(x));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${y}.png`), depthTilePNG(bytes));
}

parentPort.on('message', ({ bx, by, tiles }) => {
    try {
        const span = 16; // block = 16 × 16 tiles at level z, one tile at level z − 4
        const have = new Map();
        const index = {};
        const area = [0, 0, 0, 0];
        for (const [x, y] of tiles) {
            const f = floodTile(x, y);
            if (!f) continue;
            have.set(`${x},${y}`, f.bytes);
            f.area.forEach((a, k) => (area[k] += a));
            writeTile(z, x, y, f.bytes);
            (index[z] ??= []).push(y * 2 ** z + x);
            // The finest depths kept for the population counts (zlib, mostly zeros)
            const dd = path.join(depthDir, String(x));
            fs.mkdirSync(dd, { recursive: true });
            fs.writeFileSync(path.join(dd, `${y}.u8.gz`), zlib.gzipSync(f.bytes));
        }
        // The levels inside the block, down to its single tile
        let level = z,
            cur = have,
            x0 = bx * span,
            y0 = by * span,
            size = span;
        while (size > 1) {
            const next = new Map();
            for (let y = y0 / 2; y < (y0 + size) / 2; y++) {
                for (let x = x0 / 2; x < (x0 + size) / 2; x++) {
                    const kids = [
                        cur.get(`${2 * x},${2 * y}`),
                        cur.get(`${2 * x + 1},${2 * y}`),
                        cur.get(`${2 * x},${2 * y + 1}`),
                        cur.get(`${2 * x + 1},${2 * y + 1}`),
                    ].map((k) => k ?? null);
                    const p = parentTile(kids);
                    if (!p) continue;
                    next.set(`${x},${y}`, p);
                    writeTile(level - 1, x, y, p);
                    (index[level - 1] ??= []).push(y * 2 ** (level - 1) + x);
                }
            }
            [cur, level, x0, y0, size] = [next, level - 1, x0 / 2, y0 / 2, size / 2];
        }
        const top = cur.get(`${bx},${by}`) ?? null;
        parentPort.postMessage({ bx, by, top, index, area, tiles: have.size }, top ? [top.buffer] : []);
    } catch (err) {
        parentPort.postMessage({ bx, by, error: String(err?.stack ?? err) });
    }
});
