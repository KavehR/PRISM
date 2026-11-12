/**
 * ground.mjs — The flood's ground (C6 World Tsunami Risk; Kaveh 2026-11-11:
 * "DeltaDTM under the flood"): GEBCO's tiles of level 9 with DeltaDTM's bare
 * ground on coastal land. GEBCO's land heights are radar (SRTM15+): over
 * towns and forests they read roofs and treetops (Banda Aceh's Grand Mosque
 * 9.0 m, its bare ground 2.7 m), and its coast is about 450 m coarse.
 * DeltaDTM (Pronk, M., Hooijer, A., Eilander, D., et al., 2024, "DeltaDTM: A
 * global coastal digital terrain model", Scientific Data 11, 273,
 * doi:10.1038/s41597-024-03091-9; data v1.1, 4TU.ResearchData,
 * doi:10.4121/21997565.v4, CC BY 4.0) corrects Copernicus DEM with ICESat-2
 * and GEDI lidar: the bare ground of the world's coasts at 1″, up to 30 m.
 *
 * Each pixel of level 9 (9.9″, about 300 m) holds about 100 of DeltaDTM's
 * cells, each labelled by its mask: land, ocean, lake or river. Most of them
 * ocean: the pixel is sea. Otherwise the mean of its land cells (lakes and
 * rivers left out); where most of those stand at DeltaDTM's 30 m cap, GEBCO's
 * height when higher. No land cell, or outside DeltaDTM's tiles: GEBCO's. The
 * sea floor stays GEBCO's.
 *
 * Each pixel also keeps what it is (`classOf`): land, sea, inland water (lakes
 * and rivers alone), or land at or below high water, which DeltaDTM tells
 * apart at its own 30 m, where walls, dykes and ridges show (Kaveh 2026-11-11:
 * "Fix it now", "Hold until overtopped"): a priority flood from the ocean
 * (`fillLevels`) gives each cell the lowest sea level that reaches it. Low
 * land the sea reaches at high water is tidal (tidal flats: sea at high
 * water); behind a higher line (the Nile delta's depressions, polders) it is
 * low, and the flood enters it only when it stands above the line's crest,
 * the pixel's gate (`lowCells`; floodGrid `gate`): small waves stay out,
 * great ones go over, as in 2011 at Ishinomaki. A 300 m pixel cannot see the
 * line: by height alone, a depression joined to the coast through low ground
 * became a lagoon whose rim the full wave reached, 40 km inland, and a polder
 * below high tide filled from the tide alone. Rivers and lakes are no path,
 * nor a 1° tile's edge: in doubt, low land holds. Without DeltaDTM a pixel's
 * height alone tells (class 0: at or below high water, sea).
 *
 *   node tools/tsunami/ground.mjs --dtm <DeltaDTM tiles folder> --masks <its mask tiles folder>
 *        --high-water <tide.mjs's grid .json> --out <ground tiles folder> [--tiles data/GEBCO_2024_tile_lz4]
 *        [--z 9] [--workers n]
 *
 * Writes <out>/low/<DeltaDTM tile>.bin.gz (its low land by pixel: `lowCells`);
 * for each tile of level z DeltaDTM touches, <out>/<z>/<x>/<y>.cls (its
 * pixels' classes, 256 × 256 bytes, GEBCO's numbering: row y = the overlay's
 * + 2^(z−2)), <y>.gate (Float32 crests, where it has low land) and <y>.bin
 * (raw Float32 heights) where they differ from GEBCO's; and <out>/ground.json.
 * risk.mjs and population.mjs read them with --ground (`groundReader`,
 * `classReader`, `gateReader`), GEBCO's tiles where there is none; give them
 * the same high water.
 *
 * @license MIT
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { Worker } from 'node:worker_threads';
import { TILE } from './tiles.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..', '..');

/** DeltaDTM v1.1 stops at 30 m: higher land holds 30. */
export const CAP = 30;
/** DeltaDTM's mask: 0 land, 1 ocean, 2 lake, 3 river, 255 above the cap. */
export const MASK = Object.freeze({ land: 0, ocean: 1, lake: 2, river: 3, capped: 255 });
/**
 * What a pixel of the flood's ground is: unknown (no DeltaDTM: its height tells), land, sea, inland water,
 * tidal (low land the sea covers at high water), low (low land behind a higher line: land the flood enters
 * only above the line's crest, its gate).
 */
export const CLASS = Object.freeze({ unknown: 0, land: 1, sea: 2, water: 3, tidal: 4, low: 5 });

/**
 * A pixel's class from its DeltaDTM cells: mostly ocean, sea; no land cell, inland water; most land cells at
 * or below high water, tidal or low as most of those; else land.
 * @param {{all: number, ocean: number, land: number, tidal: number, held: number}} c - Counts: all cells, ocean,
 *   land, and of the land at or below high water, those the ocean reaches (tidal) and those behind a line (held)
 */
export function classOf(c) {
    if (!c.all) return CLASS.unknown;
    if (2 * c.ocean > c.all) return CLASS.sea;
    if (!c.land) return CLASS.water;
    if (2 * (c.tidal + c.held) <= c.land) return CLASS.land;
    return c.tidal >= c.held ? CLASS.tidal : CLASS.low;
}

/** A tile's classes from its pixel counts. */
export function classTile(acc) {
    const out = new Uint8Array(TILE * TILE);
    const c = { all: 0, ocean: 0, land: 0, tidal: 0, held: 0 };
    for (let p = 0; p < out.length; p++) {
        c.all = acc.all[p];
        c.ocean = acc.ocean[p];
        c.land = acc.land[p];
        c.tidal = acc.tidal[p];
        c.held = acc.held[p];
        out[p] = classOf(c);
    }
    return out;
}

/**
 * Whether a pixel stands above the sea for the flood: land, and low land behind its line (entered only above
 * its gate: floodGrid `gate`); without DeltaDTM, above high water.
 */
export function isLand(cls, ground, highWater) {
    if (cls === CLASS.land || cls === CLASS.low) return true;
    return cls === CLASS.unknown && ground > highWater;
}

/**
 * Whether a pixel is the sea at high water (the open sea's candidates): the sea, tidal land; without DeltaDTM,
 * at or below high water. Never inland water, nor low land behind its line.
 */
export function isSeaAtHighWater(cls, ground, highWater) {
    if (cls === CLASS.sea || cls === CLASS.tidal) return true;
    return cls === CLASS.unknown && ground <= highWater;
}

/** Fill levels' resolution: centimetres from FILL_MIN up to DeltaDTM's cap. */
const FILL_MIN = -50,
    FILL_STEP = 0.01;

/**
 * The lowest sea level that reaches each land cell, at DeltaDTM's 1″ (a priority flood from its ocean cells):
 * over the lowest of all paths, the highest ground on it. Low land the sea reaches at high water is tidal;
 * behind a wall, a dyke or a ridge, its fill is that line's crest. Rivers and lakes are no path, nor the
 * tile's edge; land above DeltaDTM's 30 m cap is reached at 30 m.
 * @param {ArrayLike<number>} v - Heights, m (row-major, w × h)
 * @param {ArrayLike<number>} m - DeltaDTM's mask (`MASK`)
 * @returns {Float32Array} m: −Infinity on the ocean, Infinity where the sea never gets
 */
export function fillLevels(v, m, w, h) {
    const N = w * h;
    const fill = new Float32Array(N).fill(Infinity);
    const buckets = Math.ceil((CAP - FILL_MIN) / FILL_STEP) + 2;
    const head = new Int32Array(buckets).fill(-1);
    const next = new Int32Array(N);
    const bucketOf = (L) => Math.max(0, Math.min(buckets - 1, Math.round((L - FILL_MIN) / FILL_STEP)));
    const push = (i, L) => {
        const b = bucketOf(L);
        next[i] = head[b];
        head[b] = i;
    };
    for (let i = 0; i < N; i++) {
        if (m[i] !== MASK.ocean) continue;
        fill[i] = -Infinity;
        push(i, FILL_MIN);
    }
    const visit = (j, L) => {
        if (fill[j] !== Infinity) return;
        const k = m[j];
        if (k !== MASK.land && k !== MASK.capped) return;
        const level = Math.max(L, k === MASK.capped ? CAP : v[j]);
        fill[j] = level;
        push(j, level);
    };
    for (let b = 0; b < buckets; b++) {
        while (head[b] >= 0) {
            const i = head[b];
            head[b] = next[i];
            const L = fill[i] === -Infinity ? FILL_MIN : fill[i];
            const r = (i / w) | 0,
                c = i - r * w;
            if (c > 0) visit(i - 1, L);
            if (c < w - 1) visit(i + 1, L);
            if (r > 0) visit(i - w, L);
            if (r < h - 1) visit(i + w, L);
        }
    }
    return fill;
}

/**
 * A DeltaDTM tile's low land counted into the pixels of level z its cells fall in: per pixel, its land cells at or
 * below high water the sea reaches at high water (tidal), those behind a line (held), and the lowest crest of
 * those (gate).
 * @param {{west: number, north: number, rx: number, ry: number, w: number, h: number}} geo - The tile's edges and cells
 * @returns {{x0: number, y0: number, w: number, h: number, tidal: Uint16Array, held: Uint16Array, gate: Float32Array}}
 *   Over the box of global pixels (x0, y0: overlay columns and rows of level z) the tile covers
 */
export function lowCells(v, m, fill, geo, highWaterAt, z, highWaterMax = Infinity) {
    const PX = 360 / (TILE * 2 ** z);
    const x0 = Math.floor((geo.west + 180) / PX),
        y0 = Math.floor((90 - geo.north) / PX);
    const bw = Math.floor((geo.west + geo.w * geo.rx + 180) / PX) - x0 + 1,
        bh = Math.floor((90 - (geo.north - geo.h * geo.ry)) / PX) - y0 + 1;
    const tidal = new Uint16Array(bw * bh),
        held = new Uint16Array(bw * bh),
        gate = new Float32Array(bw * bh).fill(Infinity);
    for (let r = 0; r < geo.h; r++) {
        const lat = geo.north - (r + 0.5) * geo.ry;
        const py = Math.floor((90 - lat) / PX) - y0;
        for (let c = 0; c < geo.w; c++) {
            const i = r * geo.w + c;
            if (m[i] !== MASK.land || !(v[i] <= highWaterMax)) continue;
            const lon = geo.west + (c + 0.5) * geo.rx;
            const hw = highWaterAt(lon, lat);
            if (!(v[i] <= hw)) continue;
            const p = py * bw + (Math.floor((lon + 180) / PX) - x0);
            if (fill[i] <= hw) tidal[p]++;
            else {
                held[p]++;
                if (fill[i] < gate[p]) gate[p] = fill[i];
            }
        }
    }
    return { x0, y0, w: bw, h: bh, tidal, held, gate };
}

/** Reads ground.mjs's gates of level z (null: none in the tile). */
export function gateReader(dir, z, keep = 64) {
    const cache = new Map();
    return (tx, ty) => {
        if (!dir) return null;
        const key = ty * 1e6 + tx;
        if (cache.has(key)) return cache.get(key);
        const file = path.join(dir, String(z), String(tx), `${ty}.gate`);
        let data = null;
        if (fs.existsSync(file)) {
            const buf = fs.readFileSync(file);
            data = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + TILE * TILE * 4));
        }
        if (cache.size > keep) cache.delete(cache.keys().next().value);
        cache.set(key, data);
        return data;
    };
}

/**
 * Reads the classes of ground.mjs's tiles of level z (null: none, every pixel's height tells).
 * @returns {(tx: number, ty: number) => Uint8Array | null}
 */
export function classReader(dir, z, keep = 64) {
    const cache = new Map();
    return (tx, ty) => {
        if (!dir) return null;
        const key = ty * 1e6 + tx;
        if (cache.has(key)) return cache.get(key);
        const file = path.join(dir, String(z), String(tx), `${ty}.cls`);
        const data = fs.existsSync(file) ? new Uint8Array(fs.readFileSync(file)) : null;
        if (cache.size > keep) cache.delete(cache.keys().next().value);
        cache.set(key, data);
        return data;
    };
}

/** A DeltaDTM tile's name for the 1° square from (lon, lat): N05E095. */
export function dtmName(lon, lat) {
    const L = ((((lon + 180) % 360) + 360) % 360) - 180;
    return `${lat < 0 ? 'S' : 'N'}${String(Math.abs(lat)).padStart(2, '0')}${L < 0 ? 'W' : 'E'}${String(Math.abs(L)).padStart(3, '0')}`;
}

/**
 * One pixel's ground from its DeltaDTM cells.
 * @param {number} gebco - GEBCO's height
 * @param {{all: number, ocean: number, land: number, sum: number, capped: number}} c - Its cells: all, ocean, land (their sum, those at the cap)
 * @returns {number} Metres
 */
export function groundOf(gebco, c) {
    if (!c.all) return gebco; // outside DeltaDTM
    if (2 * c.ocean > c.all) return gebco > 0 ? -1 : gebco; // sea: GEBCO's floor, −1 m where GEBCO had land
    if (!c.land) return gebco; // lakes and rivers only
    const mean = c.sum / c.land;
    return 2 * c.capped > c.land ? Math.max(mean, gebco) : mean;
}

/** Cell counts per pixel of a tile. */
export function cellCounts() {
    const n = TILE * TILE;
    return {
        all: new Uint16Array(n),
        ocean: new Uint16Array(n),
        land: new Uint16Array(n),
        capped: new Uint16Array(n),
        tidal: new Uint16Array(n), // low land cells the sea reaches at high water (`addLow`)
        held: new Uint16Array(n), // low land cells behind a line
        gate: new Float32Array(n).fill(Infinity), // the lowest crest of those lines
        sum: new Float32Array(n),
    };
}

/**
 * Adds a DeltaDTM tile's low land (`lowCells`) to the counts of a tile of level z.
 * @param {number} tx - The tile's column; ty its overlay row (GEBCO's − 2^(z−2))
 */
export function addLow(acc, low, tx, ty) {
    for (let r = 0; r < TILE; r++) {
        const y = ty * TILE + r - low.y0;
        if (y < 0 || y >= low.h) continue;
        for (let c = 0; c < TILE; c++) {
            const x = tx * TILE + c - low.x0;
            if (x < 0 || x >= low.w) continue;
            const q = y * low.w + x,
                p = r * TILE + c;
            acc.tidal[p] += low.tidal[q];
            acc.held[p] += low.held[q];
            if (low.gate[q] < acc.gate[p]) acc.gate[p] = low.gate[q];
        }
    }
}

/** A tile's gates: each low pixel's crest (`floodGrid` `gate`), −Infinity elsewhere; null when it has none. */
export function gateTile(acc, classes) {
    let any = false;
    const out = new Float32Array(TILE * TILE).fill(-Infinity);
    for (let p = 0; p < out.length; p++) {
        if (classes[p] !== CLASS.low) continue;
        out[p] = acc.gate[p];
        any = true;
    }
    return any ? out : null;
}

/**
 * Adds a window of DeltaDTM's cells to a tile's pixel counts: each cell to the pixel holding its centre.
 * @param {ReturnType<typeof cellCounts>} acc
 * @param {{west: number, north: number, px: number}} tile - The tile's west and north edges (°), its pixel size (°)
 * @param {{west: number, north: number, rx: number, ry: number, w: number, h: number, v: ArrayLike<number>,
 *   m: ArrayLike<number>}} win - The window's edges, cell size (° east, ° south), size, heights, mask
 */
export function addCells(acc, tile, win) {
    const { west, north, px } = tile;
    for (let r = 0; r < win.h; r++) {
        const lat = win.north - (r + 0.5) * win.ry;
        const py = Math.floor((north - lat) / px);
        if (py < 0 || py >= TILE) continue;
        for (let c = 0; c < win.w; c++) {
            const lon = win.west + (c + 0.5) * win.rx;
            let dl = lon - west;
            dl -= 360 * Math.floor(dl / 360); // across the date line
            const pxl = Math.floor(dl / px);
            if (pxl >= TILE) continue;
            const p = py * TILE + pxl,
                i = r * win.w + c,
                k = win.m[i];
            acc.all[p]++;
            if (k === MASK.ocean) acc.ocean[p]++;
            else if (k === MASK.land || k === MASK.capped) {
                const v = k === MASK.capped ? CAP : win.v[i];
                acc.land[p]++;
                acc.sum[p] += v;
                if (v >= CAP - 1e-3) acc.capped[p]++;
            }
        }
    }
}

/** A tile's ground: GEBCO's with the counted pixels replaced (`groundOf`). */
export function mergeTile(gebco, acc) {
    const out = Float32Array.from(gebco);
    const c = { all: 0, ocean: 0, land: 0, sum: 0, capped: 0 };
    for (let p = 0; p < out.length; p++) {
        if (!acc.all[p]) continue;
        c.all = acc.all[p];
        c.ocean = acc.ocean[p];
        c.land = acc.land[p];
        c.sum = acc.sum[p];
        c.capped = acc.capped[p];
        out[p] = groundOf(gebco[p], c);
    }
    return out;
}

/**
 * Reads ground tiles of level z (raw Float32, GEBCO's numbering) from the first folder that has each, the last few kept.
 * @param {string[]} dirs - Folders, first wins (ground.mjs's, then GEBCO's)
 * @returns {(tx: number, ty: number) => Float32Array | null} null: none (outside the mosaic)
 */
export function groundReader(dirs, z, keep = 64) {
    const cache = new Map();
    return (tx, ty) => {
        const key = ty * 1e6 + tx;
        if (cache.has(key)) return cache.get(key);
        let data = null;
        for (const dir of dirs) {
            if (!dir) continue;
            const file = path.join(dir, String(z), String(tx), `${ty}.bin`);
            if (!fs.existsSync(file)) continue;
            const buf = fs.readFileSync(file);
            data = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + TILE * TILE * 4));
            break;
        }
        if (cache.size > keep) cache.delete(cache.keys().next().value);
        cache.set(key, data);
        return data;
    };
}

async function main() {
    const { values } = parseArgs({
        options: {
            dtm: { type: 'string' },
            masks: { type: 'string' },
            out: { type: 'string' },
            tiles: { type: 'string', default: path.join(ROOT, 'data/GEBCO_2024_tile_lz4') },
            'high-water': { type: 'string' },
            z: { type: 'string', default: '9' },
            workers: { type: 'string' },
        },
    });
    if (!values.dtm || !values.masks || !values.out || !values['high-water'])
        throw new Error('--dtm, --masks, --high-water and --out are required');
    const z = +values.z;
    const t0 = performance.now();
    // DeltaDTM's tiles here, by their 1° square; each needs its mask
    const squares = new Map();
    for (const f of fs.readdirSync(values.dtm)) {
        const m = /([NS])(\d\d)([EW])(\d\d\d)\.tif$/.exec(f);
        if (!m) continue;
        if (!fs.existsSync(path.join(values.masks, f))) throw new Error(`${f}: no mask in ${values.masks}`);
        const lat = (m[1] === 'S' ? -1 : 1) * +m[2],
            lon = (m[3] === 'W' ? -1 : 1) * +m[4];
        squares.set(dtmName(lon, lat), f);
    }
    // The tiles of level z they touch (GEBCO's numbering), in rows of neighbours: a worker reuses its DeltaDTM tiles
    const deg = 360 / 2 ** z;
    const tiles = new Set();
    for (const name of squares.keys()) {
        const lat = (name[0] === 'S' ? -1 : 1) * +name.slice(1, 3),
            lon = (name[3] === 'W' ? -1 : 1) * +name.slice(4, 7);
        const x0 = Math.floor((lon + 180) / deg),
            x1 = Math.floor((lon + 1 + 180 - 1e-9) / deg);
        const y0 = Math.floor((90 - (lat + 1)) / deg),
            y1 = Math.floor((90 - lat - 1e-9) / deg);
        for (let y = y0; y <= y1; y++)
            for (let x = x0; x <= x1; x++) tiles.add(`${((x % 2 ** z) + 2 ** z) % 2 ** z},${y + 2 ** (z - 2)}`);
    }
    const list = [...tiles].map((k) => k.split(',').map(Number)).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    const jobs = [];
    for (let i = 0; i < list.length; i += 6) jobs.push(list.slice(i, i + 6));
    console.log(`${squares.size} DeltaDTM tiles → ${list.length} tiles of level ${z}, ${jobs.length} jobs`);

    const count = values.workers ? +values.workers : Math.max(1, os.availableParallelism() - 2);
    const workers = Array.from(
        { length: count },
        () =>
            new Worker(new URL('./ground-worker.mjs', import.meta.url), {
                workerData: {
                    dtmDir: values.dtm,
                    maskDir: values.masks,
                    gebcoDir: values.tiles,
                    outDir: values.out,
                    highWater: values['high-water'],
                    z,
                    squares: Object.fromEntries(squares),
                },
            })
    );
    /** Hands each job to the next free worker; `onResult` per answer. */
    const run = (queue, onResult) =>
        Promise.all(
            workers.map(
                (w) =>
                    new Promise((resolve, reject) => {
                        const next = () => {
                            const job = queue.shift();
                            if (!job) {
                                w.removeAllListeners('message');
                                return resolve();
                            }
                            w.postMessage(job);
                        };
                        w.on('message', (m) => {
                            if (m.error) return reject(new Error(m.error));
                            onResult(m, queue.length);
                            next();
                        });
                        w.once('error', reject);
                        next();
                    })
            )
        );

    // 1. Each DeltaDTM tile's low land at its 1″, by the pixels of level z (kept: a run stopped goes on from there)
    fs.mkdirSync(path.join(values.out, 'low'), { recursive: true });
    const lowJobs = [...squares.values()]
        .filter((f) => !fs.existsSync(path.join(values.out, 'low', `${f}.bin.gz`)))
        .map((f) => ({ low: f }));
    let lowDone = 0,
        tidalCount = 0,
        heldCount = 0;
    await run(lowJobs, (m, left) => {
        tidalCount += m.tidal;
        heldCount += m.held;
        if (++lowDone % 200 === 0 || !left)
            console.log(`${lowDone} DeltaDTM tiles' low land (${((performance.now() - t0) / 1000).toFixed(0)} s)`);
    });

    // 2. The tiles of level z: classes, gates and heights
    let done = 0,
        written = 0,
        classed = 0,
        pixels = 0;
    await run(jobs, (m, left) => {
        written += m.written;
        classed += m.classed;
        pixels += m.pixels;
        if (++done % 100 === 0 || !left)
            console.log(
                `${done} jobs, ${classed} tiles classed, ${written} with heights (${((performance.now() - t0) / 1000).toFixed(0)} s)`
            );
    });
    await Promise.all(workers.map((w) => w.terminate()));
    const manifest = {
        format: 'prism-tsunami-ground/v1',
        made: new Date().toISOString(),
        source: 'DeltaDTM v1.1 (Pronk et al. 2024, CC BY 4.0) on coastal land, GEBCO 2024 elsewhere',
        z,
        dtmTiles: squares.size,
        highWater: path.basename(values['high-water']),
        // This run's cells at or below high water: those the ocean reaches, those behind a line
        tidalCells: tidalCount,
        heldCells: heldCount,
        classed, // tiles with their pixels' classes (.cls)
        tiles: written, // of them, tiles whose heights differ from GEBCO's (.bin)
        pixels,
        seconds: Math.round((performance.now() - t0) / 1000),
    };
    fs.writeFileSync(path.join(values.out, 'ground.json'), JSON.stringify(manifest, null, 1));
    console.log(JSON.stringify(manifest));
}

if (
    process.argv[1] &&
    path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'))
) {
    main().catch((err) => {
        console.error(err);
        process.exit(1);
    });
}
