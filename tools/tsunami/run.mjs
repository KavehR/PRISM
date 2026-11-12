/**
 * run.mjs — The tsunami scenarios' runs (C6 World Tsunami Risk, phase 3):
 * each scenario alone on the world grid (grid.mjs, swe.mjs), its highest sea
 * surface at every coastal sea cell kept; the risk map takes, at each coast,
 * the worst of them (Kaveh 2026-11-10: "Each tsunami alone").
 *
 *   node tools/tsunami/run.mjs --scenarios <scenarios.json> --out <folder>
 *        [--slab-dir <Slab2_TXT>] [--ffm-dir <folder of <usgsId>.param>]
 *        [--efsm20 <efsm20_cf_top.json>] [--only id,id] [--hours h] [--workers n]
 *
 * Writes in <folder>: coast.json + coast.i32 (the coastal sea cells: sea cells
 * with land beside them, as grid indices) + coast-depth.f32, coast-ref.i32 +
 * coast-ref-depth.f32 (each one's reference point offshore, coast.mjs); per
 * scenario <id>.coast.f32 (its highest surface at the coastal cells, m),
 * <id>.ref.f32 and <id>.arrival.f32 (its highest surface and first arrival,
 * s, at their reference points) and <id>.json; then envelope.coast.f32 (the
 * highest of all at the coastal cells) and envelope.by.u8 (whose).
 * A scenario already run is skipped.
 *
 * @license MIT
 */
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { buildElevationGrid } from './grid.mjs';
import { coastReference } from './coast.mjs';
import { addUplift } from './okada.mjs';
import { scenarioSubfaults } from './sources.mjs';
import { createSolver } from './swe.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..', '..');

/** The world grid the runs share: 2′, 68°S–66°N, from PRISM's GEBCO tiles (level 6). */
export const GRID = Object.freeze({ z: 6, res: 1 / 30, lat0: -68, lat1: 66 });

/** How long a scenario runs: the great ones cross oceans (a day), the others their basin. */
export function hoursOf(sc) {
    if (sc.hours) return sc.hours;
    if (sc.mw >= 8.6) return 24;
    if (sc.mw >= 8.0) return 12;
    return 6;
}

/**
 * The coastal sea cells: wet cells with a dry neighbour (east, west, north, south).
 * @returns {Int32Array} Grid indices
 */
export function coastCells(grid, h) {
    const { nx, ny } = grid;
    const out = [];
    for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
            const c = j * nx + i;
            if (h[c] <= 0) continue;
            const w = j * nx + ((i + nx - 1) % nx),
                e = j * nx + ((i + 1) % nx);
            const s = j > 0 ? c - nx : c,
                n = j < ny - 1 ? c + nx : c;
            if (h[w] <= 0 || h[e] <= 0 || h[s] <= 0 || h[n] <= 0) out.push(c);
        }
    }
    return Int32Array.from(out);
}

async function main() {
    const { values } = parseArgs({
        options: {
            scenarios: { type: 'string' },
            out: { type: 'string' },
            'slab-dir': { type: 'string' },
            'ffm-dir': { type: 'string' },
            efsm20: { type: 'string' },
            only: { type: 'string' },
            hours: { type: 'string' },
            workers: { type: 'string' },
        },
    });
    if (!values.scenarios || !values.out) throw new Error('--scenarios and --out are required');
    const scenarios = JSON.parse(fs.readFileSync(values.scenarios, 'utf8')).scenarios;
    const only = values.only ? new Set(values.only.split(',')) : null;
    fs.mkdirSync(values.out, { recursive: true });

    let t = performance.now();
    const grid = buildElevationGrid({ tileDir: path.join(ROOT, 'data/GEBCO_2024_tile_lz4'), ...GRID });
    const solver = await createSolver(grid, { workers: values.workers ? +values.workers : undefined, snap: 60 });
    const coast = coastCells(grid, solver.h);
    console.log(
        `grid ${grid.nx}×${grid.ny}, ${coast.length} coastal sea cells, dt ${solver.dt} s, ${solver.workers} workers (${((performance.now() - t) / 1000).toFixed(1)} s)`
    );
    const coastDepth = Float32Array.from(coast, (c) => solver.h[c]);
    // Each coastal cell's reference point offshore (coast.mjs): where the linear wave is read
    const { ref, refDepth } = coastReference(grid, solver.h, coast);
    fs.writeFileSync(path.join(values.out, 'coast.i32'), Buffer.from(coast.buffer));
    fs.writeFileSync(path.join(values.out, 'coast-depth.f32'), Buffer.from(coastDepth.buffer));
    fs.writeFileSync(path.join(values.out, 'coast-ref.i32'), Buffer.from(ref.buffer));
    fs.writeFileSync(path.join(values.out, 'coast-ref-depth.f32'), Buffer.from(refDepth.buffer));
    fs.writeFileSync(
        path.join(values.out, 'coast.json'),
        JSON.stringify(
            {
                format: 'prism-tsunami-coast/v1',
                grid: { lon0: grid.lon0, ...GRID, nx: grid.nx, ny: grid.ny },
                cells: coast.length,
            },
            null,
            1
        )
    );

    const where = { slabDir: values['slab-dir'], ffmDir: values['ffm-dir'], efsm20: values.efsm20 };
    const slabs = new Map();
    const uplift = new Float32Array(grid.nx * grid.ny);
    for (const sc of scenarios) {
        if (only && !only.has(sc.id)) continue;
        const file = path.join(values.out, `${sc.id}.coast.f32`);
        if (fs.existsSync(file)) {
            console.log(`${sc.id}: already run`);
            continue;
        }
        t = performance.now();
        const { subfaults, note } = scenarioSubfaults(sc, where, slabs);
        uplift.fill(0);
        for (const f of subfaults) addUplift({ ...grid, data: uplift }, f);
        let up = 0,
            down = 0;
        for (const v of uplift) {
            if (v > up) up = v;
            if (v < down) down = v;
        }
        solver.setInitial(uplift);
        const hours = values.hours ? +values.hours : hoursOf(sc);
        await solver.run(hours * 3600);
        const peak = Float32Array.from(coast, (c) => solver.etaMax[c]);
        fs.writeFileSync(file, Buffer.from(peak.buffer));
        // At the reference points offshore: the highest surface and the first arrival (s; −1: none)
        const atRef = Float32Array.from(ref, (c) => solver.etaMax[c]);
        const arrival = Float32Array.from(ref, (c) => solver.arrival[c]);
        fs.writeFileSync(path.join(values.out, `${sc.id}.ref.f32`), Buffer.from(atRef.buffer));
        fs.writeFileSync(path.join(values.out, `${sc.id}.arrival.f32`), Buffer.from(arrival.buffer));
        let coastMax = 0;
        for (const v of peak) if (v > coastMax) coastMax = v;
        const meta = {
            id: sc.id,
            hours,
            note,
            upliftM: [down, up],
            coastMaxM: coastMax,
            seconds: (performance.now() - t) / 1000,
        };
        fs.writeFileSync(path.join(values.out, `${sc.id}.json`), JSON.stringify(meta, null, 1));
        console.log(
            `${sc.id}: ${note}; uplift ${down.toFixed(2)}…${up.toFixed(2)} m; ${hours} h; coast max ${coastMax.toFixed(2)} m (${meta.seconds.toFixed(0)} s)`
        );
    }
    await solver.dispose();

    // The envelope: at each coastal cell, the highest of the scenarios run, and whose it is
    const envelope = new Float32Array(coast.length);
    const by = new Uint8Array(coast.length).fill(255);
    scenarios.forEach((sc, k) => {
        const file = path.join(values.out, `${sc.id}.coast.f32`);
        if (!fs.existsSync(file)) return;
        const buf = fs.readFileSync(file);
        const peak = new Float32Array(buf.buffer, buf.byteOffset, coast.length);
        for (let q = 0; q < coast.length; q++) {
            if (peak[q] > envelope[q]) {
                envelope[q] = peak[q];
                by[q] = k;
            }
        }
    });
    fs.writeFileSync(path.join(values.out, 'envelope.coast.f32'), Buffer.from(envelope.buffer));
    fs.writeFileSync(path.join(values.out, 'envelope.by.u8'), Buffer.from(by.buffer));
    console.log('envelope written');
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
