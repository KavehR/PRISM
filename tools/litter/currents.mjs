/**
 * currents.mjs — The currents the litter drifts on (Examples > C3, marine litter; Kaveh 2026-12-03: "drifting
 * through MEDSEA currents that we already have", his choice "A year at 4.2 km"): the daily mean surface currents of
 * the Copernicus Mediterranean reanalysis (MEDSEA_MULTIYEAR_PHY_006_004, cmems_mod_med_phy-cur_my_4.2km_P1D-m,
 * version 202511, its level nearest the surface, 1.02 m), read from Copernicus Marine's public ARCO Zarr store (no sign-in) by
 * PRISM's own Zarr reader. The run's input, kept on this PC; nobody downloads it.
 *
 *   node tools/litter/currents.mjs [--out D:/PRISM_Litter/currents] [--from 2025-01-01] [--to 2026-01-01]
 *        [--workers 4]
 *
 * Writes in <out>: grid.json (longitudes, latitudes, the level's depth, the product) and a file a day from --from
 * to --to (both kept), <yyyy-mm-dd>.f32: u then v (m/s, east and north), Float32, rows as the store's latitudes
 * (south to north), NaN on land. A day already written is kept.
 *
 * @license MIT
 */
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ZarrReader, httpZarrStore } from '../../src/data/decoders/ZarrReader.js';

export const PRODUCT = 'MEDSEA_MULTIYEAR_PHY_006_004';
export const DATASET = 'cmems_mod_med_phy-cur_my_4.2km_P1D-m';
export const VERSION = '202511';
export const DOI = '10.48670/mds-00375';
const STORE = `https://s3.waw3-1.cloudferro.com/mdl-arco-time-035/arco/${PRODUCT}/${DATASET}_${VERSION}/timeChunked.zarr`;
const DAY_MS = 86400000;
const FILL_ABOVE = 1e10; // the store's fill value is 1e20

// Read when the tool runs (its parts are imported by the tests)
const parse = () =>
    parseArgs({
        options: {
            out: { type: 'string', default: 'D:/PRISM_Litter/currents' },
            from: { type: 'string', default: '2025-01-01' },
            to: { type: 'string', default: '2026-01-01' },
            workers: { type: 'string', default: '4' },
        },
    }).values;

const day = (ms) => new Date(ms).toISOString().slice(0, 10);

/** The store's days (epoch ms of each daily mean, stamped 00:00) from its time axis */
async function storeDays(zr) {
    const time = zr.variable('time');
    const [unit, origin] = String(time.attributes.units).split(' since ');
    const per = { seconds: 1000, minutes: 60000, hours: 3600000, days: DAY_MS }[unit.trim()];
    if (!per) throw new Error(`time units not read: ${time.attributes.units}`);
    const epoch = Date.parse(`${origin.trim().slice(0, 19).replace(' ', 'T')}Z`);
    const values = await zr.read('time', {}, Float64Array);
    return Array.from(values, (v) => epoch + v * per);
}

async function main() {
    const args = parse();
    const out = path.resolve(args.out);
    fs.mkdirSync(out, { recursive: true });
    const first = Date.parse(`${args.from}T00:00:00Z`);
    const last = Date.parse(`${args.to}T00:00:00Z`);
    const workers = Math.max(1, Number(args.workers) || 4);

    const zr = await ZarrReader.open(httpZarrStore(STORE), { format: 2 });
    const uo = zr.variable('uo');
    if (!uo || uo.shape.length !== 4) throw new Error('No uo (time, depth, latitude, longitude) in the store');
    const [, , nLat, nLon] = uo.shape;
    const lon = Array.from(await zr.read('longitude', {}, Float64Array));
    const lat = Array.from(await zr.read('latitude', {}, Float64Array));
    // The level nearest the surface: the store's vertical axis is its elevation, deepest first (−5,754 … −1.02 m)
    const vertical = await zr.read(uo.dims[1], {}, Float64Array);
    let LEVEL = 0;
    for (let k = 1; k < vertical.length; k++) if (Math.abs(vertical[k]) < Math.abs(vertical[LEVEL])) LEVEL = k;
    const depth = Math.abs(vertical[LEVEL]);
    const days = await storeDays(zr);
    const index = new Map(days.map((ms, i) => [day(ms), i]));

    const wanted = [];
    for (let ms = first; ms <= last; ms += DAY_MS) {
        if (!index.has(day(ms))) throw new Error(`The store has no daily mean for ${day(ms)}`);
        wanted.push(day(ms));
    }
    fs.writeFileSync(
        path.join(out, 'grid.json'),
        JSON.stringify(
            {
                format: 'prism-litter-currents/v1',
                product: PRODUCT,
                dataset: DATASET,
                version: VERSION,
                doi: DOI,
                store: STORE,
                level: { index: LEVEL, depth },
                nLon,
                nLat,
                lon,
                lat,
                first: args.from,
                last: args.to,
                layout: 'a file a day, <yyyy-mm-dd>.f32: u then v (m/s), rows as lat, NaN on land',
            },
            null,
            1
        )
    );

    const todo = wanted.filter((d) => !fs.existsSync(path.join(out, `${d}.f32`)));
    console.log(`${wanted.length} days ${args.from} → ${args.to}, ${todo.length} to fetch, level ${depth} m`);
    const cells = nLat * nLon;
    let done = 0;
    const started = Date.now();
    // Each worker its own reader (its chunk cache) and a run of consecutive days: a chunk holds two
    const share = Math.ceil(todo.length / workers);
    await Promise.all(
        Array.from({ length: workers }, async (_, w) => {
            const mine = todo.slice(w * share, (w + 1) * share);
            if (!mine.length) return;
            const reader = w === 0 ? zr : await ZarrReader.open(httpZarrStore(STORE), { format: 2 });
            for (const d of mine) {
                const t = index.get(d);
                const window = { start: [t, LEVEL, 0, 0], count: [1, 1, nLat, nLon] };
                const both = new Float32Array(2 * cells);
                for (const [k, name] of ['uo', 'vo'].entries()) {
                    const values = await reader.read(name, window, Float32Array);
                    for (let i = 0; i < cells; i++) {
                        const v = values[i];
                        both[k * cells + i] = Math.abs(v) < FILL_ABOVE ? v : NaN;
                    }
                }
                const file = path.join(out, `${d}.f32`);
                fs.writeFileSync(`${file}.part`, Buffer.from(both.buffer));
                fs.renameSync(`${file}.part`, file);
                done++;
                if (done % 10 === 0 || done === todo.length) {
                    const s = (Date.now() - started) / 1000;
                    console.log(`${done}/${todo.length} days, ${s.toFixed(0)} s`);
                }
            }
        })
    );
    console.log('done');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    main().catch((err) => {
        console.error(err);
        process.exit(1);
    });
}
