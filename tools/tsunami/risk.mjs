/**
 * risk.mjs — The risk map's tile pyramid from the scenarios' runs (C6 World
 * Tsunami Risk, phase 3; Kaveh 2026-11-10: "Each tsunami alone" — at each
 * coast the worst of the earthquakes run one by one).
 *
 *   node tools/tsunami/risk.mjs --runs <run.mjs's folder> --scenarios tools/tsunami/scenarios.json
 *        --out <tiles folder> [--depth <folder>] [--high-water <grid .json>] [--ground <ground.mjs's folder>]
 *        [--record <record.mjs's .json>] [--z 9] [--n 0.017] [--min-shore 0.05] [--workers n]
 *        [--only lon0,lat0,lon1,lat1] [--also <another catalogue> --also-runs <its runs' folder>]
 *
 * The potential map (scenarios-potential.json) passes the recorded catalogue
 * with --also: at each coast the worst of both, so it never shows less than
 * what happened (mapScenarios).
 *
 * The land's roughness n = 0.017 makes Tohoku 2011's own run, on DeltaDTM's
 * bare ground (ground.mjs), flood 324 km² of Miyagi's coast at mean sea level
 * (338 km² at EOT20's high water), where the Geospatial Information Authority
 * of Japan mapped 327 km² (Kawase, 2012, 19th UNRCC-AP, E/CONF.102/IP.12:
 * "561km2 was inundated … Miyagi prefecture (327km2)"); the flood reaches
 * about 3.9 km inland at Arahama and covers Sendai airport (3.8 m), as in
 * 2011. A smooth value: it also carries what the model leaves out (the wave
 * on a 3.7 km grid, Hills & Mader's loss on flat ground).
 *
 * At each coastal sea cell the highest wave of all runs at its reference point
 * offshore (about 50 m deep: coast.mjs), each run's raised to its record where
 * one is given (record.mjs), carried to the shore by Green's law until it
 * breaks (shoreHeight); plus the sea's high water where a grid is given
 * (tide.mjs); the flood inland (flood.mjs) on the ground of level z, tile by
 * tile: ground.mjs's (DeltaDTM's bare ground on coastal land) where given,
 * else PRISM's GEBCO tiles; depth to colour (tiles.mjs). Writes
 * <out>/{level}/{x}/{y}.png (levels 0..z, only tiles with water),
 * <out>/index.json (prism-tile-index/v1), level z's depths (--depth, default
 * <out>/../depth/: for population.mjs) and <out>/../risk.json (what was done:
 * flooded area by band, settings, the worst scenario per coast counted).
 *
 * @license MIT
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { Worker } from 'node:worker_threads';
import { shoreHeight } from './coast.mjs';
import { readHighWater } from './tide.mjs';
import { TILE, parentTile, depthTilePNG } from './tiles.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..', '..');

/** A Float32Array / Int32Array from a file. */
function readArray(file, Type) {
    const buf = fs.readFileSync(file);
    return new Type(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length));
}

/** A typed array in shared memory: the workers read it without a copy each. */
function shared(a) {
    const out = new a.constructor(new SharedArrayBuffer(a.byteLength));
    out.set(a);
    return out;
}

/**
 * A raised coast held to its own record: at most `cap`, never below its unraised height.
 * @param {number} raw - The shore height of the run as it is, m
 * @param {number} raised - Its shore height with the event's factor, m
 * @param {number|undefined} cap - The coast's record (record.mjs `nearestCap`), m; none: no hold
 */
export function heldShore(raw, raised, cap) {
    return cap == null || Number.isNaN(cap) ? raised : Math.max(raw, Math.min(raised, cap));
}

/**
 * The coasts: each coastal sea cell's place and the height the worst scenario gives its shore.
 * @param {Object<string, {factor: number, caps?: [number, number][]}>} [raised] - record.mjs's events: each
 *   run's waves × its factor, its coasts held to their record (`heldShore`)
 * @returns {{lon: Float32Array, lat: Float32Array, shore: Float32Array, offshore: Float32Array, by: Int16Array, held: number, runs: string[]}}
 */
export function coastHeights(runsDir, scenarios, raised = {}) {
    const meta = JSON.parse(fs.readFileSync(path.join(runsDir, 'coast.json'), 'utf8'));
    const { nx } = meta.grid;
    const res = meta.grid.res;
    const coast = readArray(path.join(runsDir, 'coast.i32'), Int32Array);
    const refDepth = readArray(path.join(runsDir, 'coast-ref-depth.f32'), Float32Array);
    // A scenario run in another folder (mapScenarios' --also) must share these coastal cells
    for (const dir of new Set(scenarios.map((sc) => sc.runsDir).filter(Boolean))) {
        const other = readArray(path.join(dir, 'coast.i32'), Int32Array);
        if (other.length !== coast.length || other.some((c, q) => c !== coast[q]))
            throw new Error(`${dir}: its coastal cells differ from ${runsDir}'s`);
    }
    const offshore = new Float32Array(coast.length);
    const shore = new Float32Array(coast.length);
    const by = new Int16Array(coast.length).fill(-1);
    const cap = new Float32Array(coast.length);
    const runs = [];
    let held = 0;
    scenarios.forEach((sc, k) => {
        const file = path.join(sc.runsDir ?? runsDir, `${sc.id}.ref.f32`);
        if (!fs.existsSync(file)) return;
        runs.push(sc.id);
        const peak = readArray(file, Float32Array);
        const f = raised[sc.id]?.factor ?? 1; // the waves are linear: a source × f, its waves × f
        cap.fill(NaN);
        for (const [q, m] of raised[sc.id]?.caps ?? []) cap[q] = m;
        for (let q = 0; q < coast.length; q++) {
            if (!(peak[q] > 0)) continue;
            const up = shoreHeight(peak[q] * f, refDepth[q]);
            const s = f > 1 ? heldShore(shoreHeight(peak[q], refDepth[q]), up, cap[q]) : up;
            if (s < up) held++;
            if (s > shore[q]) {
                shore[q] = s;
                offshore[q] = peak[q] * f;
                by[q] = k;
            }
        }
    });
    const lon = new Float32Array(coast.length),
        lat = new Float32Array(coast.length);
    for (let q = 0; q < coast.length; q++) {
        const c = coast[q];
        const i = c % nx,
            j = (c - i) / nx;
        lon[q] = meta.grid.lon0 + (i + 0.5) * res;
        lat[q] = meta.grid.lat0 + (j + 0.5) * res;
    }
    return { lon, lat, shore, offshore, by, held, runs };
}

/**
 * The scenarios a map keeps the worst of: its catalogue's and, with `alsoFile`, another catalogue's run in
 * `alsoRuns` (Kaveh 2026-11-11: the potential map keeps the recorded runs, so it never shows less than what
 * happened). Those carry `runsDir` and `also: true` (counted, not drawn: origins.mjs).
 * @returns {Object[]}
 */
export function mapScenarios(file, alsoFile = null, alsoRuns = null) {
    const own = JSON.parse(fs.readFileSync(file, 'utf8')).scenarios;
    if (!alsoFile) return own;
    if (!alsoRuns) throw new Error('--also needs --also-runs: the folder its scenarios were run in');
    const also = JSON.parse(fs.readFileSync(alsoFile, 'utf8')).scenarios;
    return [...own, ...also.map((sc) => ({ ...sc, runsDir: alsoRuns, also: true }))];
}

/** Coastal cells binned by `size` degrees: start offsets per bin (CSR) and the cells listed. */
function binCells(lon, lat, size) {
    const nx = Math.round(360 / size),
        ny = Math.round(180 / size);
    const binOf = (q) =>
        Math.min(ny - 1, Math.floor((lat[q] + 90) / size)) * nx + (Math.floor((lon[q] + 180) / size) % nx);
    const count = new Int32Array(nx * ny + 1);
    for (let q = 0; q < lon.length; q++) count[binOf(q) + 1]++;
    for (let b = 0; b < nx * ny; b++) count[b + 1] += count[b];
    const fill = count.slice();
    const list = new Int32Array(lon.length);
    for (let q = 0; q < lon.length; q++) list[fill[binOf(q)]++] = q;
    return { size, nx, ny, start: count, list };
}

async function main() {
    const { values } = parseArgs({
        options: {
            runs: { type: 'string' },
            scenarios: { type: 'string' },
            out: { type: 'string' },
            'high-water': { type: 'string' },
            ground: { type: 'string' }, // ground.mjs's tiles (DeltaDTM on coastal land); GEBCO's where it has none
            record: { type: 'string' }, // record.mjs's factors: each event raised to its record
            z: { type: 'string', default: '9' },
            // Calibrated on 2011, DeltaDTM's ground and classes: Tohoku's run floods 324 km² inside Miyagi's
            // coast (GSI measured 327 km²; 0.02: 267)
            n: { type: 'string', default: '0.017' },
            'min-shore': { type: 'string', default: '0.05' },
            workers: { type: 'string' },
            only: { type: 'string' }, // "lon0,lat0,lon1,lat1": a box, to try a region
            depth: { type: 'string' }, // where level z's depths go (default: beside --out)
            also: { type: 'string' }, // another catalogue whose runs count too (the potential map: the recorded)
            'also-runs': { type: 'string' }, // the folder it was run in
        },
    });
    if (!values.runs || !values.scenarios || !values.out) throw new Error('--runs, --scenarios and --out are required');
    const z = +values.z,
        n = +values.n,
        minShore = +values['min-shore'];
    const t0 = performance.now();
    const scenarios = mapScenarios(values.scenarios, values.also, values['also-runs']);
    const record = values.record ? JSON.parse(fs.readFileSync(values.record, 'utf8')) : null;
    if (record && record.format !== 'prism-tsunami-record/v1') throw new Error(`${values.record}: not a record`);
    const cells = coastHeights(values.runs, scenarios, record?.events);
    if (record && record.coastCells !== cells.lon.length)
        throw new Error(
            `${values.record}: made for ${record.coastCells} coastal cells, these runs have ${cells.lon.length}`
        );
    console.log(
        `${cells.runs.length} runs; ${cells.lon.length} coastal cells${record ? `; ${cells.held} raised heights held to their coast's record` : ''}`
    );
    const groundMeta = values.ground
        ? JSON.parse(fs.readFileSync(path.join(values.ground, 'ground.json'), 'utf8'))
        : null;

    // The tiles of level z within reach of a coast high enough to flood (the flood stays within 0.3°)
    const box = values.only ? values.only.split(',').map(Number) : null;
    const px = 360 / (TILE * 2 ** z);
    const tilesX = 2 ** z,
        tilesY = 2 ** (z - 1);
    const wanted = new Set();
    const reach = 0.3;
    for (let q = 0; q < cells.lon.length; q++) {
        if (!(cells.shore[q] >= minShore)) continue;
        const lon = cells.lon[q],
            lat = cells.lat[q];
        if (box && (lon < box[0] || lon > box[2] || lat < box[1] || lat > box[3])) continue;
        const x0 = Math.floor((lon - reach + 180) / px / TILE),
            x1 = Math.floor((lon + reach + 180) / px / TILE);
        const y0 = Math.max(0, Math.floor((90 - lat - reach) / px / TILE)),
            y1 = Math.min(tilesY - 1, Math.floor((90 - lat + reach) / px / TILE));
        for (let y = y0; y <= y1; y++)
            for (let x = x0; x <= x1; x++) wanted.add(y * tilesX + (((x % tilesX) + tilesX) % tilesX));
    }
    // Blocks of 16 × 16 tiles, one worker's job each
    const blocks = new Map();
    for (const key of wanted) {
        const x = key % tilesX,
            y = (key - x) / tilesX;
        const b = `${x >> 4},${y >> 4}`;
        if (!blocks.has(b)) blocks.set(b, { bx: x >> 4, by: y >> 4, tiles: [] });
        blocks.get(b).tiles.push([x, y]);
    }
    console.log(`${wanted.size} tiles of level ${z} to flood, in ${blocks.size} blocks`);

    let highWater = null;
    if (values['high-water']) {
        const hw = readHighWater(values['high-water']);
        highWater = { ...hw, data: shared(hw.data) };
    }
    const bins = binCells(cells.lon, cells.lat, 0.25);
    fs.mkdirSync(values.out, { recursive: true });
    const depthDir = values.depth ?? path.join(path.dirname(values.out), 'depth');
    const data = {
        tileDir: path.join(ROOT, 'data/GEBCO_2024_tile_lz4'),
        groundDir: values.ground ?? null,
        z,
        n,
        halo: 160,
        outDir: values.out,
        depthDir,
        cells: { lon: shared(cells.lon), lat: shared(cells.lat), shore: shared(cells.shore) },
        bins: { ...bins, start: shared(bins.start), list: shared(bins.list) },
        highWater,
    };
    const count = values.workers ? +values.workers : Math.max(1, os.availableParallelism() - 2);
    const workers = Array.from(
        { length: count },
        () => new Worker(new URL('./risk-worker.mjs', import.meta.url), { workerData: data })
    );
    // Larger blocks first, so the last ones are short
    const queue = [...blocks.values()].sort((a, b) => b.tiles.length - a.tiles.length);
    const tops = new Map();
    const index = {};
    const area = [0, 0, 0, 0];
    let done = 0,
        flooded = 0;
    await Promise.all(
        workers.map(
            (w) =>
                new Promise((resolve, reject) => {
                    const next = () => {
                        const job = queue.shift();
                        if (!job) return resolve();
                        w.postMessage(job);
                    };
                    w.on('message', (m) => {
                        if (m.error) return reject(new Error(`block ${m.bx},${m.by}: ${m.error}`));
                        if (m.top) tops.set(`${m.bx},${m.by}`, m.top);
                        for (const [lv, list] of Object.entries(m.index)) (index[lv] ??= []).push(...list);
                        m.area.forEach((a, k) => (area[k] += a));
                        flooded += m.tiles;
                        if (++done % 20 === 0 || !queue.length)
                            console.log(
                                `${done}/${blocks.size} blocks, ${flooded} tiles flooded (${((performance.now() - t0) / 1000).toFixed(0)} s)`
                            );
                        next();
                    });
                    w.on('error', reject);
                    next();
                })
        )
    );
    await Promise.all(workers.map((w) => w.terminate()));

    // The levels above the blocks', from their tiles
    let cur = tops,
        level = z - 4;
    while (level > 0) {
        const next = new Map();
        const keys = new Set(
            [...cur.keys()].map((k) =>
                k
                    .split(',')
                    .map((v) => Math.floor(+v / 2))
                    .join(',')
            )
        );
        for (const key of keys) {
            const [x, y] = key.split(',').map(Number);
            const p = parentTile(
                [
                    cur.get(`${2 * x},${2 * y}`),
                    cur.get(`${2 * x + 1},${2 * y}`),
                    cur.get(`${2 * x},${2 * y + 1}`),
                    cur.get(`${2 * x + 1},${2 * y + 1}`),
                ].map((k) => k ?? null)
            );
            if (!p) continue;
            next.set(key, p);
            const dir = path.join(values.out, String(level - 1), String(x));
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, `${y}.png`), depthTilePNG(p));
            (index[level - 1] ??= []).push(y * 2 ** (level - 1) + x);
        }
        [cur, level] = [next, level - 1];
    }
    for (const list of Object.values(index)) list.sort((a, b) => a - b);
    fs.writeFileSync(
        path.join(values.out, 'index.json'),
        JSON.stringify({ format: 'prism-tile-index/v1', zooms: index })
    );
    const km2 = area.map((a) => Math.round(a / 1e6));
    const summary = {
        made: new Date().toISOString(),
        runs: cells.runs,
        z,
        n,
        minShore,
        highWater: values['high-water'] ? path.basename(values['high-water']) : null,
        ground: groundMeta?.source ?? null,
        // The events raised to their record: factor and measurements (record.mjs)
        record: record
            ? {
                  measurements: Object.values(record.events).reduce((s, e) => s + e.n, 0),
                  events: Object.values(record.events).filter((e) => e.n > 0).length,
                  raised: Object.fromEntries(
                      Object.entries(record.events)
                          .filter(([, e]) => e.factor > 1)
                          .map(([id, e]) => [id, { factor: e.factor, n: e.n }])
                  ),
                  held: cells.held, // coastal cells whose raised height their own record held lower
                  capKm: record.rule.capKm,
                  capNearest: record.rule.capNearest,
              }
            : null,
        tiles: Object.fromEntries(Object.entries(index).map(([lv, l]) => [lv, l.length])),
        floodedKm2: {
            under03: km2[0],
            '03to1': km2[1],
            '1to2': km2[2],
            over2: km2[3],
            total: km2.reduce((s, v) => s + v, 0),
        },
        seconds: Math.round((performance.now() - t0) / 1000),
    };
    fs.writeFileSync(path.join(path.dirname(values.out), 'risk.json'), JSON.stringify(summary, null, 1));
    console.log(JSON.stringify(summary));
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
