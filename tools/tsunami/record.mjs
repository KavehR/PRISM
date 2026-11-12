/**
 * record.mjs — Each tsunami against its record (C6 World Tsunami Risk; Kaveh
 * 2026-11-11: "Raise each to its record"): the heights NOAA measured of the
 * event at the coast within 1,000 km of its source, against the shore height
 * its run gives at the nearest coastal cell (coast.mjs `shoreHeight`, within
 * 0.1°). With at least 20 of them and their median ratio (measured over
 * modelled) above 1, the event's waves are raised by that ratio: the waves are
 * linear, a source × f gives waves × f (where a wave breaks, its shore height
 * rises by f^0.8: McCowan's limit). Never lowered: Tohoku's run, the flood's
 * calibration, stays as it is. Along a coast the record varies (1703: 2 m in
 * inner Tokyo Bay, 10.5 m on Boso), so a raised coast with the event's
 * measurements within 50 km rises at most to the median of its 3 nearest,
 * never below its unraised height (Kaveh 2026-11-11: "Cap each coast at its
 * nearest record"): `caps`, per coastal cell, applied by risk.mjs.
 *
 *   node tools/tsunami/record.mjs --runs <run.mjs's folder> --scenarios tools/tsunami/scenarios.json
 *        --runups <folder: NOAA's records, one file per event> --out <record.json> [--fetch]
 *
 * Measurements: NOAA NCEI/WDS Global Historical Tsunami Database
 * (doi:10.7289/V5PN93H7; public domain), its run-ups by event (`noaa.hazelId`),
 * fetched with --fetch from NOAA's hazard service; kept: every height at the
 * coast but instruments and seiches (its typeMeasurementId 2 tide gauges, 3
 * deep-ocean gauges, 7 seiches, and the kinds it leaves unnumbered), not
 * doubtful. Writes prism-tsunami-record/v1: each event's measurements, median
 * ratio, factor and caps ([coastal cell, m], for the runs' coast.i32); risk.mjs
 * --record applies them.
 *
 * @license MIT
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { shoreHeight } from './coast.mjs';

/**
 * The rule: measurements within `km` of the source, at least `min` of them, the nearest coastal cell within
 * `nearestDeg`; a raised coast at most the median of its `capNearest` nearest measurements within `capKm`.
 */
export const RULE = Object.freeze({
    km: 1000,
    min: 20,
    nearestDeg: 0.1,
    kinds: Object.freeze([1, 4, 5, 8, 9, 10]),
    capKm: 50,
    capNearest: 3,
});

const median = (s) => (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2);

/** Great-circle-ish distance on a small scale, km. */
function kmBetween(lon1, lat1, lon2, lat2) {
    let dl = lon2 - lon1;
    dl -= 360 * Math.round(dl / 360);
    return 111.195 * Math.hypot(dl * Math.cos((((lat1 + lat2) / 2) * Math.PI) / 180), lat2 - lat1);
}

/**
 * A coast's own record: the median height of its `capNearest` nearest measurements within `capKm`.
 * @param {{lon: number, lat: number, h: number}[]} points - The event's measurements
 * @returns {number|null} m; null with fewer of them that near
 */
export function nearestCap(points, lon, lat) {
    const near = [];
    for (const p of points) {
        const d = kmBetween(lon, lat, p.lon, p.lat);
        if (d <= RULE.capKm) near.push([d, p.h]);
    }
    if (near.length < RULE.capNearest) return null;
    near.sort((a, b) => a[0] - b[0]);
    return median(
        near
            .slice(0, RULE.capNearest)
            .map((x) => x[1])
            .sort((a, b) => a - b)
    );
}

const API = 'https://www.ngdc.noaa.gov/hazel/hazard-service/api/v1/tsunamis/runups';

/**
 * An event's factor from its ratios (measured over modelled heights).
 * @param {number[]} ratios
 * @returns {{n: number, measuredOverModel: number|null, factor: number}} factor 1 unless at least `min` ratios and their median above 1
 */
export function recordFactor(ratios, min = RULE.min) {
    const s = ratios.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
    if (!s.length) return { n: 0, measuredOverModel: null, factor: 1 };
    const m = median(s);
    const round = (v) => Math.round(v * 100) / 100;
    return { n: s.length, measuredOverModel: round(m), factor: s.length >= min && m > 1 ? round(m) : 1 };
}

/** Whether a NOAA run-up record counts: a height at the coast, near enough, not doubtful. */
export function counts(r) {
    return (
        r.runupHt > 0 &&
        r.doubtful !== 'y' &&
        Number.isFinite(r.latitude) &&
        Number.isFinite(r.longitude) &&
        RULE.kinds.includes(r.typeMeasurementId) &&
        (r.distFromSource ?? Infinity) <= RULE.km
    );
}

function readArray(file, Type) {
    const buf = fs.readFileSync(file);
    return new Type(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length));
}

/** NOAA's run-ups of each event not yet in the folder, page by page, one request at a time. */
async function fetchRunups(scenarios, dir) {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    fs.mkdirSync(dir, { recursive: true });
    for (const s of scenarios) {
        const id = s.noaa?.hazelId;
        const file = path.join(dir, `${s.id}.json`);
        if (!id || fs.existsSync(file)) continue;
        const items = [];
        for (let page = 1; ; page++) {
            let j;
            for (let attempt = 0; ; attempt++) {
                try {
                    const r = await fetch(`${API}?tsunamiEventId=${id}&page=${page}`);
                    if (!r.ok) throw new Error(`HTTP ${r.status}`);
                    j = await r.json();
                    break;
                } catch (err) {
                    if (attempt >= 3) throw err;
                    await sleep(3000);
                }
            }
            items.push(...j.items);
            if (page >= (j.totalPages ?? 1)) break;
            await sleep(400);
        }
        fs.writeFileSync(file, JSON.stringify(items));
        console.log(`${s.id}: ${items.length} records`);
        await sleep(400);
    }
}

async function main() {
    const { values } = parseArgs({
        options: {
            runs: { type: 'string' },
            scenarios: { type: 'string' },
            runups: { type: 'string' },
            out: { type: 'string' },
            fetch: { type: 'boolean', default: false },
        },
    });
    if (!values.runs || !values.scenarios || !values.runups || !values.out)
        throw new Error('--runs, --scenarios, --runups and --out are required');
    const { scenarios } = JSON.parse(fs.readFileSync(values.scenarios, 'utf8'));
    if (values.fetch) await fetchRunups(scenarios, values.runups);

    // The coastal cells, binned by 0.25°
    const meta = JSON.parse(fs.readFileSync(path.join(values.runs, 'coast.json'), 'utf8'));
    const coast = readArray(path.join(values.runs, 'coast.i32'), Int32Array);
    const refDepth = readArray(path.join(values.runs, 'coast-ref-depth.f32'), Float32Array);
    const { nx, res, lon0, lat0 } = meta.grid;
    const N = coast.length,
        cLon = new Float32Array(N),
        cLat = new Float32Array(N);
    const B = 0.25,
        bins = new Map();
    for (let q = 0; q < N; q++) {
        const i = coast[q] % nx,
            j = (coast[q] - i) / nx;
        cLon[q] = lon0 + (i + 0.5) * res;
        cLat[q] = lat0 + (j + 0.5) * res;
        const k = `${Math.floor(cLon[q] / B)},${Math.floor(cLat[q] / B)}`;
        if (!bins.has(k)) bins.set(k, []);
        bins.get(k).push(q);
    }
    const nearest = (lon, lat) => {
        let best = -1,
            bd = RULE.nearestDeg ** 2;
        const kc = Math.cos((lat * Math.PI) / 180) ** 2;
        const bi = Math.floor(lon / B),
            bj = Math.floor(lat / B);
        for (let di = -1; di <= 1; di++)
            for (let dj = -1; dj <= 1; dj++)
                for (const q of bins.get(`${bi + di},${bj + dj}`) ?? []) {
                    const d = (cLon[q] - lon) ** 2 * kc + (cLat[q] - lat) ** 2;
                    if (d < bd) [best, bd] = [q, d];
                }
        return best;
    };

    const events = {};
    for (const s of scenarios) {
        const runFile = path.join(values.runs, `${s.id}.ref.f32`);
        const recFile = path.join(values.runups, `${s.id}.json`);
        if (!fs.existsSync(runFile)) continue;
        const peak = readArray(runFile, Float32Array);
        const ratios = [],
            points = [];
        if (fs.existsSync(recFile)) {
            for (const r of JSON.parse(fs.readFileSync(recFile, 'utf8'))) {
                if (!counts(r)) continue;
                let lon = r.longitude;
                lon -= 360 * Math.round(lon / 360);
                const q = nearest(lon, r.latitude);
                if (q < 0) continue;
                ratios.push(r.runupHt / Math.max(shoreHeight(peak[q], refDepth[q]), 0.01));
                points.push({ lon, lat: r.latitude, h: r.runupHt });
            }
        }
        const event = recordFactor(ratios);
        if (event.factor > 1) {
            // Each coastal cell near the measurements: its own record, the most it rises to
            const near = new Set();
            for (const p of points) {
                const dLat = RULE.capKm / 111 + B,
                    dLon = RULE.capKm / (111 * Math.max(0.05, Math.cos((p.lat * Math.PI) / 180))) + B;
                for (let bj = Math.floor((p.lat - dLat) / B); bj <= Math.floor((p.lat + dLat) / B); bj++)
                    for (let bi = Math.floor((p.lon - dLon) / B); bi <= Math.floor((p.lon + dLon) / B); bi++) {
                        const wrapped = Math.floor(((((bi * B + 180) % 360) + 360) % 360) / B) - Math.round(180 / B);
                        for (const q of bins.get(`${wrapped},${bj}`) ?? []) near.add(q);
                    }
            }
            event.caps = [];
            for (const q of [...near].sort((a, b) => a - b)) {
                const cap = nearestCap(points, cLon[q], cLat[q]);
                if (cap != null) event.caps.push([q, Math.round(cap * 100) / 100]);
            }
        }
        events[s.id] = event;
    }
    const out = {
        format: 'prism-tsunami-record/v1',
        made: new Date().toISOString(),
        source: 'NOAA NCEI/WDS Global Historical Tsunami Database, run-ups (doi:10.7289/V5PN93H7)',
        rule: RULE,
        coastCells: N, // the runs' coastal cells the caps number
        events,
    };
    fs.writeFileSync(values.out, JSON.stringify(out));
    for (const [id, e] of Object.entries(events))
        if (e.factor > 1)
            console.log(`${id.padEnd(26)} ×${e.factor} (${e.n} measurements), ${e.caps.length} coasts capped`);
    const all = Object.values(events);
    console.log(
        `${all.filter((e) => e.n).length} events measured, ${all.reduce((s, e) => s + e.n, 0)} measurements; ${all.filter((e) => e.factor > 1).length} raised`
    );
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
