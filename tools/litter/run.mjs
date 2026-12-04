/**
 * run.mjs — The litter's drift (Examples > C3, marine litter; Kaveh 2026-12-03: "a lightweight one based on recent
 * publications and simple particle drifting"): floating litter released through the year from the Mediterranean's
 * river outlets (sources.mjs: Meijer et al. 2021, as much from each as its emission), carried by the surface
 * currents of 2025 (currents.mjs), as Kaandorp, Dijkstra and van Sebille 2020 ("Closing the Mediterranean marine
 * floating plastic mass budget", Environmental Science & Technology 54, 11980, doi:10.1021/acs.est.0c01984) move
 * theirs: just below the surface (no wind drag), Runge-Kutta 4 through the daily currents (bilinear in space,
 * linear in time, land cells still), a random walk of diffusivity K = 10 m²/s, and in the sea cells next to land a
 * constant chance to beach, exponential with the time spent there, 24 days (their best fit), for good. A step
 * that would end on land is not taken. Sinking is left out: litter afloat stays afloat.
 *
 *   node tools/litter/run.mjs [--currents D:/PRISM_Litter/currents] [--sources data/Litter/sources.json]
 *        [--out data/Litter/run] [--particles 6000] [--seed 2025]
 *
 * Writes in <out>, as OceanParcels writes a run (TrajectoryLoader.js reads it): litter_2025.zarr (Zarr 2,
 * consolidated, zlib: lon, lat, time (seconds since 2025-01-01), alive (0 once beached), age (days) over
 * trajectory × obs, a record a day from each particle's release, none past its beaching or the year's end),
 * release_2025.csv (row i: particle i's outlet) and summary.json (fates, countries, the accumulation's scale).
 *
 * @license MIT
 */
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import zlib from 'node:zlib';
import { accumulate, densityGrid, densityScale } from '../../src/layers/particleDensity.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..', '..');
export const MODEL = Object.freeze({
    year: 2025,
    dtSeconds: 900, // 15 min (published runs: 6-15 min)
    diffusivity: 10, // m²/s (Kaandorp et al. 2020)
    beachDays: 24, // τ_beach (Kaandorp et al. 2020, best fit)
    recordDays: 1,
});
export const KAANDORP = Object.freeze({
    citation:
        'Kaandorp, M. L. A., Dijkstra, H. A., van Sebille, E. (2020). Closing the Mediterranean marine floating ' +
        'plastic mass budget: inverse modeling of sources and sinks. Environmental Science & Technology 54(19), 11980–11989.',
    doi: '10.1021/acs.est.0c01984',
});
// The accumulation map the bundle draws (particleDensity.js): its cells and smoothing
export const DENSITY = Object.freeze({ cellDeg: 1 / 12, sigmaKm: 10 });
const EARTH_M = 6371000;
const DEG = 180 / Math.PI;
const DAY_S = 86400;
const CHUNK = 500; // particles per chunk

// Read when the tool runs (its parts are imported by the tests)
const parse = () =>
    parseArgs({
        options: {
            currents: { type: 'string', default: 'D:/PRISM_Litter/currents' },
            sources: { type: 'string', default: path.join(ROOT, 'data', 'Litter', 'sources.json') },
            out: { type: 'string', default: path.join(ROOT, 'data', 'Litter', 'run') },
            particles: { type: 'string', default: '6000' },
            seed: { type: 'string', default: '2025' },
        },
    }).values;

/** A seeded generator: uniform in [0, 1), and normal (Box-Muller) */
export function generator(seed) {
    let a = seed >>> 0;
    const uniform = () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    let spare = NaN;
    const normal = () => {
        if (!Number.isNaN(spare)) {
            const s = spare;
            spare = NaN;
            return s;
        }
        let u = 0;
        while (u === 0) u = uniform();
        const r = Math.sqrt(-2 * Math.log(u));
        const th = 2 * Math.PI * uniform();
        spare = r * Math.sin(th);
        return r * Math.cos(th);
    };
    return { uniform, normal };
}

/** The currents' grid: sea and coastal cells, and its days read one at a time */
export function currentsGrid(folder) {
    const g = JSON.parse(fs.readFileSync(path.join(folder, 'grid.json'), 'utf8'));
    const nLon = g.nLon;
    const nLat = g.nLat;
    const cells = nLon * nLat;
    const day = (ms) => {
        const file = path.join(folder, `${new Date(ms).toISOString().slice(0, 10)}.f32`);
        const bytes = fs.readFileSync(file);
        const f = new Float32Array(bytes.buffer, bytes.byteOffset, 2 * cells);
        // Land still: its NaN read as no current
        const u = new Float32Array(cells);
        const v = new Float32Array(cells);
        for (let i = 0; i < cells; i++) {
            u[i] = Number.isFinite(f[i]) ? f[i] : 0;
            v[i] = Number.isFinite(f[cells + i]) ? f[cells + i] : 0;
        }
        return { u, v, sea: f };
    };
    const first = day(Date.parse(`${g.first}T00:00:00Z`));
    const sea = new Uint8Array(cells);
    for (let i = 0; i < cells; i++) sea[i] = Number.isFinite(first.sea[i]) ? 1 : 0;
    // A coastal cell: a sea cell with land among its eight neighbours (Kaandorp: "the mesh cell adjacent to the land")
    const coast = new Uint8Array(cells);
    for (let j = 0; j < nLat; j++) {
        for (let i = 0; i < nLon; i++) {
            if (!sea[j * nLon + i]) continue;
            let land = false;
            for (let dj = -1; dj <= 1 && !land; dj++) {
                for (let di = -1; di <= 1 && !land; di++) {
                    const jj = j + dj;
                    const ii = i + di;
                    if (jj < 0 || jj >= nLat || ii < 0 || ii >= nLon) continue;
                    if (!sea[jj * nLon + ii]) land = true;
                }
            }
            coast[j * nLon + i] = land ? 1 : 0;
        }
    }
    return {
        ...g,
        lon0: g.lon[0],
        lat0: g.lat[0],
        dLon: (g.lon.at(-1) - g.lon[0]) / (nLon - 1),
        dLat: (g.lat.at(-1) - g.lat[0]) / (nLat - 1),
        sea,
        coast,
        day,
    };
}

/** The cell holding (lon, lat), −1 outside the grid */
function cellOf(g, lon, lat) {
    const i = Math.round((lon - g.lon0) / g.dLon);
    const j = Math.round((lat - g.lat0) / g.dLat);
    if (i < 0 || i >= g.nLon || j < 0 || j >= g.nLat) return -1;
    return j * g.nLon + i;
}

/** u and v (m/s) at (lon, lat), the two days blended by f, into out */
function velocity(g, a, b, f, lon, lat, out) {
    const x = (lon - g.lon0) / g.dLon;
    const y = (lat - g.lat0) / g.dLat;
    const i0 = Math.max(0, Math.min(g.nLon - 2, Math.floor(x)));
    const j0 = Math.max(0, Math.min(g.nLat - 2, Math.floor(y)));
    const fx = Math.min(1, Math.max(0, x - i0));
    const fy = Math.min(1, Math.max(0, y - j0));
    const k00 = j0 * g.nLon + i0;
    const k10 = k00 + 1;
    const k01 = k00 + g.nLon;
    const k11 = k01 + 1;
    const w00 = (1 - fx) * (1 - fy);
    const w10 = fx * (1 - fy);
    const w01 = (1 - fx) * fy;
    const w11 = fx * fy;
    const ua = a.u[k00] * w00 + a.u[k10] * w10 + a.u[k01] * w01 + a.u[k11] * w11;
    const va = a.v[k00] * w00 + a.v[k10] * w10 + a.v[k01] * w01 + a.v[k11] * w11;
    const ub = b.u[k00] * w00 + b.u[k10] * w10 + b.u[k01] * w01 + b.u[k11] * w11;
    const vb = b.v[k00] * w00 + b.v[k10] * w10 + b.v[k01] * w01 + b.v[k11] * w11;
    out[0] = ua + (ub - ua) * f;
    out[1] = va + (vb - va) * f;
}

/**
 * Particles over the outlets as their emissions: systematic sampling of the emissions summed, so each particle
 * stands for the same mass; each outlet's spread evenly through the year (a random phase), released at midnight
 * (UTC): every particle's daily records fall on the same days, a beaching recorded at the next.
 */
export function releases(outlets, count, year, dtSeconds, rand) {
    const total = outlets.reduce((s, o) => s + o.tonnes, 0);
    const per = total / count;
    const startMs = Date.UTC(year, 0, 1);
    const yearSteps = Math.round((Date.UTC(year + 1, 0, 1) - startMs) / 1000 / dtSeconds);
    const stepsPerDay = DAY_S / dtSeconds;
    const days = Math.round(yearSteps / stepsPerDay);
    const byOutlet = new Map();
    let cum = 0;
    let k = 0;
    const offset = rand.uniform();
    outlets.forEach((o, index) => {
        cum += o.tonnes;
        while (k < count && (k + offset) * per < cum) {
            if (!byOutlet.has(index)) byOutlet.set(index, []);
            byOutlet.get(index).push(k);
            k++;
        }
    });
    const out = [];
    for (const [index, particles] of byOutlet) {
        const phase = rand.uniform();
        particles.forEach((_, j) => {
            const day = Math.min(days - 1, Math.floor(((j + phase) / particles.length) * days));
            out.push({ outlet: index, step: day * stepsPerDay });
        });
    }
    out.sort((a, b) => a.step - b.step || a.outlet - b.outlet);
    return { list: out, tonnesPerParticle: per, total, yearSteps, startMs };
}

function zarray(shape, chunks, dtype, fill) {
    return {
        chunks,
        compressor: { id: 'zlib', level: 9 },
        dtype,
        fill_value: fill,
        filters: null,
        order: 'C',
        shape,
        zarr_format: 2,
    };
}

/** A Zarr 2 store of trajectory × obs arrays (zlib chunks of CHUNK particles) with its consolidated metadata */
export function writeZarr(folder, count, steps, arrays, attributes) {
    fs.rmSync(folder, { recursive: true, force: true });
    fs.mkdirSync(folder, { recursive: true });
    const meta = { '.zgroup': { zarr_format: 2 }, '.zattrs': attributes };
    for (const [name, { data, dtype, fill, attrs, oneD }] of Object.entries(arrays)) {
        const dir = path.join(folder, name);
        fs.mkdirSync(dir);
        const shape = oneD ? [count] : [count, steps];
        const chunks = oneD ? [count] : [CHUNK, steps];
        meta[`${name}/.zarray`] = zarray(shape, chunks, dtype, fill);
        meta[`${name}/.zattrs`] = { _ARRAY_DIMENSIONS: oneD ? ['trajectory'] : ['trajectory', 'obs'], ...attrs };
        const per = oneD ? count : CHUNK * steps;
        const n = oneD ? 1 : Math.ceil(count / CHUNK);
        for (let c = 0; c < n; c++) {
            const chunk = new data.constructor(per);
            const from = c * per;
            const slice = data.subarray(from, Math.min(data.length, from + per));
            chunk.fill(typeof fill === 'number' ? fill : NaN);
            chunk.set(slice);
            const bytes = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
            fs.writeFileSync(path.join(dir, oneD ? '0' : `${c}.0`), zlib.deflateSync(bytes, { level: 9 }));
        }
    }
    for (const [key, value] of Object.entries(meta)) {
        const file = path.join(folder, key);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(value, null, 1));
    }
    fs.writeFileSync(
        path.join(folder, '.zmetadata'),
        JSON.stringify({ metadata: meta, zarr_consolidated_format: 1 }, null, 1)
    );
}

function main() {
    const args = parse();
    const sources = JSON.parse(fs.readFileSync(path.resolve(args.sources), 'utf8'));
    const outlets = sources.outlets;
    const count = Number(args.particles);
    const rand = generator(Number(args.seed));
    const g = currentsGrid(path.resolve(args.currents));
    const { year, dtSeconds, diffusivity, beachDays, recordDays } = MODEL;
    const rel = releases(outlets, count, year, dtSeconds, rand);
    const recordSteps = Math.round((recordDays * DAY_S) / dtSeconds);
    const stepsPerDay = DAY_S / dtSeconds;
    const days = Math.round(rel.yearSteps / stepsPerDay);
    const obs = Math.floor(rel.yearSteps / recordSteps) + 1;
    const pBeach = 1 - Math.exp(-dtSeconds / (beachDays * DAY_S));
    const kick = Math.sqrt(2 * diffusivity * dtSeconds); // m, per axis

    const N = rel.list.length;
    const lon = new Float32Array(N * obs).fill(NaN);
    const lat = new Float32Array(N * obs).fill(NaN);
    const time = new Float64Array(N * obs).fill(NaN);
    const alive = new Int8Array(N * obs).fill(1);
    const age = new Int16Array(N * obs).fill(-1);
    const x = new Float64Array(N); // lon
    const y = new Float64Array(N); // lat
    // 0 waiting, 1 afloat, 2 beached (its record at the next midnight), 3 left the grid, 4 afloat at the year's end,
    // 5 beached and recorded
    const state = new Uint8Array(N);
    const records = new Int32Array(N); // records written

    const record = (p, step, dead) => {
        const k = records[p]++;
        const i = p * obs + k;
        lon[i] = x[p];
        lat[i] = y[p];
        time[i] = step * dtSeconds;
        alive[i] = dead ? 0 : 1;
        age[i] = k * recordDays;
    };
    const toDeg = (lt) => DEG / (EARTH_M * Math.cos(lt / DEG)); // m eastward → degrees of longitude at lt

    rel.list.forEach((r, p) => {
        const o = outlets[r.outlet];
        // At the sea cell nearest its outlet, anywhere in it
        x[p] = o.seaLon + (rand.uniform() - 0.5) * g.dLon;
        y[p] = o.seaLat + (rand.uniform() - 0.5) * g.dLat;
    });

    const k1 = [0, 0];
    const k2 = [0, 0];
    const k3 = [0, 0];
    const k4 = [0, 0];
    const started = Date.now();
    let next = 0; // the next particle to release (rel.list is by step)
    let a = g.day(rel.startMs);
    for (let d = 0; d < days; d++) {
        const b = g.day(rel.startMs + (d + 1) * DAY_S * 1000);
        for (let s = 0; s < stepsPerDay; s++) {
            const step = d * stepsPerDay + s;
            while (next < N && rel.list[next].step === step) {
                state[next] = 1;
                record(next, step, false);
                next++;
            }
            const f0 = s / stepsPerDay;
            const fh = (s + 0.5) / stepsPerDay;
            const f1 = (s + 1) / stepsPerDay;
            const midnight = (step + 1) % recordSteps === 0;
            for (let p = 0; p < next; p++) {
                if (state[p] === 2) {
                    // Beached since the last record: recorded where it lies, dead, at midnight
                    if (midnight) {
                        record(p, step + 1, true);
                        state[p] = 5;
                    }
                    continue;
                }
                if (state[p] !== 1) continue;
                const lon0 = x[p];
                const lat0 = y[p];
                // Runge-Kutta 4 in degrees: u / (R cos φ), v / R
                velocity(g, a, b, f0, lon0, lat0, k1);
                let lx = lon0 + 0.5 * dtSeconds * k1[0] * toDeg(lat0);
                let ly = lat0 + 0.5 * dtSeconds * k1[1] * (DEG / EARTH_M);
                velocity(g, a, b, fh, lx, ly, k2);
                lx = lon0 + 0.5 * dtSeconds * k2[0] * toDeg(lat0);
                ly = lat0 + 0.5 * dtSeconds * k2[1] * (DEG / EARTH_M);
                velocity(g, a, b, fh, lx, ly, k3);
                lx = lon0 + dtSeconds * k3[0] * toDeg(lat0);
                ly = lat0 + dtSeconds * k3[1] * (DEG / EARTH_M);
                velocity(g, a, b, f1, lx, ly, k4);
                const u = (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]) / 6;
                const v = (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]) / 6;
                // The random walk (Kaandorp: a zeroth-order Markov model, constant K)
                const nx = lon0 + (u * dtSeconds + kick * rand.normal()) * toDeg(lat0);
                const ny = lat0 + (v * dtSeconds + kick * rand.normal()) * (DEG / EARTH_M);
                const cell = cellOf(g, nx, ny);
                if (cell < 0) {
                    // Out of the grid (the Atlantic past 6° W): its records end
                    x[p] = nx;
                    y[p] = ny;
                    state[p] = 3;
                    continue;
                }
                if (g.sea[cell]) {
                    x[p] = nx;
                    y[p] = ny;
                }
                // In a sea cell next to land: beached, for good, at its chance
                const here = cellOf(g, x[p], y[p]);
                if (here >= 0 && g.coast[here] && rand.uniform() < pBeach) {
                    state[p] = 2;
                    if (midnight) {
                        record(p, step + 1, true);
                        state[p] = 5;
                    }
                    continue;
                }
                if (midnight) record(p, step + 1, false);
            }
        }
        a = b;
        if ((d + 1) % 30 === 0 || d === days - 1) {
            const afloat = state.reduce((n, s) => n + (s === 1 ? 1 : 0), 0);
            console.log(
                `day ${d + 1}/${days}: ${next} released, ${afloat} afloat, ${((Date.now() - started) / 1000).toFixed(0)} s`
            );
        }
    }
    for (let p = 0; p < N; p++) if (state[p] === 1) state[p] = 4;
    if (state.includes(2)) throw new Error('A beaching left unrecorded at the year’s end');

    // Records as OceanParcels keeps them: each particle's own, from its release, a record a day. Written by
    // country, the largest emitters first (the Outliner lists the groups as they come), by release within each
    const steps = Math.max(...records);
    const countryTonnes = new Map();
    for (const o of outlets) countryTonnes.set(o.country, (countryTonnes.get(o.country) ?? 0) + o.tonnes);
    const countryOf = (p) => outlets[rel.list[p].outlet].country;
    const order = Array.from({ length: N }, (_, p) => p).sort(
        (p, q) =>
            countryTonnes.get(countryOf(q)) - countryTonnes.get(countryOf(p)) ||
            String(countryOf(p)).localeCompare(String(countryOf(q))) ||
            p - q
    );
    const pack = (src, Kind) => {
        const outArr = new Kind(N * steps);
        order.forEach((p, k) => outArr.set(src.subarray(p * obs, p * obs + steps), k * steps));
        return outArr;
    };
    const units = `seconds since ${year}-01-01 00:00:00`;
    const out = path.resolve(args.out);
    fs.mkdirSync(out, { recursive: true });
    const store = path.join(out, `litter_${year}.zarr`);
    const fates = { beached: 0, afloat: 0, left: 0 };
    for (let p = 0; p < N; p++) {
        if (state[p] === 5) fates.beached++;
        else if (state[p] === 3) fates.left++;
        else fates.afloat++;
    }
    writeZarr(
        store,
        N,
        steps,
        {
            lon: {
                data: pack(lon, Float32Array),
                dtype: '<f4',
                fill: 'NaN',
                attrs: { units: 'degrees_east', standard_name: 'longitude' },
            },
            lat: {
                data: pack(lat, Float32Array),
                dtype: '<f4',
                fill: 'NaN',
                attrs: { units: 'degrees_north', standard_name: 'latitude' },
            },
            time: {
                data: pack(time, Float64Array),
                dtype: '<f8',
                fill: 'NaN',
                attrs: { units, calendar: 'standard', standard_name: 'time' },
            },
            alive: {
                data: pack(alive, Int8Array),
                dtype: '|i1',
                fill: 1,
                attrs: { long_name: 'afloat (1) or beached (0)' },
            },
            age: {
                data: pack(age, Int16Array),
                dtype: '<i2',
                fill: -1,
                attrs: { units: 'days', long_name: 'days since its release' },
            },
            trajectory: {
                data: Int32Array.from({ length: N }, (_, p) => p),
                dtype: '<i4',
                fill: -1,
                attrs: {},
                oneD: true,
            },
        },
        {
            title: `Floating litter released from the Mediterranean's river outlets through ${year}`,
            sources: `${sources.reference.citation} doi:${sources.reference.doi}; outlets: doi:${sources.reference.dataset} (${sources.reference.licence})`,
            currents: `Copernicus Marine ${g.product} ${g.dataset} version ${g.version} (doi:${g.doi}), daily means at ${g.level.depth.toFixed(2)} m`,
            model: `${KAANDORP.citation} doi:${KAANDORP.doi}`,
            dt_seconds: dtSeconds,
            diffusivity_m2_s: diffusivity,
            beaching_timescale_days: beachDays,
            tonnes_per_particle: rel.tonnesPerParticle,
            seed: Number(args.seed),
        }
    );

    // The release table: row i, particle i's outlet
    const clean = (s) => String(s ?? '').replace(/[,"\r\n]/g, ' ');
    const lines = ['point_id,longitude,latitude,outlet_lon,outlet_lat,tonnes,town,country,iso'];
    order.forEach((p, k) => {
        const o = outlets[rel.list[p].outlet];
        // Where it was released: its first record
        const at = [lon[p * obs].toFixed(4), lat[p * obs].toFixed(4)];
        lines.push(
            [k + 1, ...at, o.lon, o.lat, o.tonnes.toFixed(1), clean(o.town), clean(o.country), o.iso ?? ''].join(',')
        );
    });
    fs.writeFileSync(path.join(out, `release_${year}.csv`), lines.join('\n') + '\n');

    // The accumulation at the year's end: its scale for the map (particleDensity.js, as the app draws it)
    const run = {
        count: N,
        steps,
        lon: pack(lon, Float32Array),
        lat: pack(lat, Float32Array),
        start: Float64Array.from(order, (p) => rel.startMs + rel.list[p].step * dtSeconds * 1000),
        stepMs: recordDays * DAY_S * 1000,
        last: Int32Array.from(order, (p) => records[p] - 1),
        death: Int32Array.from(order, (p) => (state[p] === 5 ? records[p] - 1 : -1)),
    };
    const grid = densityGrid({ west: g.lon0, east: g.lon.at(-1), south: g.lat0, north: g.lat.at(-1) }, DENSITY.cellDeg);
    const kg = rel.tonnesPerParticle * 1000;
    const values = accumulate(grid, run, rel.startMs + rel.yearSteps * dtSeconds * 1000, null, kg, DENSITY.sigmaKm);
    const scale = densityScale(values);
    const byCountry = {};
    rel.list.forEach((r, p) => {
        const c = outlets[r.outlet].country ?? '?';
        byCountry[c] ??= { particles: 0, beached: 0 };
        byCountry[c].particles++;
        if (state[p] === 5) byCountry[c].beached++;
    });
    const summary = {
        format: 'prism-litter-run/v1',
        year,
        particles: N,
        tonnesPerParticle: rel.tonnesPerParticle,
        tonnesPerYear: rel.total,
        fates,
        records: steps,
        model: { ...MODEL, citation: KAANDORP.citation, doi: KAANDORP.doi },
        density: { ...DENSITY, box: grid.box, kgPerParticle: kg, ...scale },
        byCountry,
        seconds: (Date.now() - started) / 1000,
    };
    fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 1));
    const mb = (dir) =>
        fs.readdirSync(dir, { recursive: true }).reduce((s, f) => {
            const st = fs.statSync(path.join(dir, f));
            return s + (st.isFile() ? st.size : 0);
        }, 0) / 1e6;
    console.log(
        `${N} particles (${rel.tonnesPerParticle.toFixed(2)} t each): ${fates.beached} beached, ${fates.afloat} afloat at` +
            ` the year's end, ${fates.left} left the grid; ${steps} records; store ${mb(store).toFixed(1)} MB; scale` +
            ` ${JSON.stringify(scale)}`
    );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
