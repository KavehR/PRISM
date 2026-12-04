/**
 * web_globe_data.mjs - The light copies the website's background globe reads
 * (programs/web-globe/): small enough for a page's background, made from the
 * data the app already has.
 *   coastlines.json       data/coastlines.json simplified (Douglas-Peucker),
 *                         the same nesting, coordinates to 3 decimals
 *   ga04n-stations.geojson GEOTRACES GA04N's stations (points) and its legs
 *                         (lines, stations in order), from its section file
 *   jellywatch-sites.geojson JellyWatch's release points (bloom sites and
 *                         source zones), from its two CSV files
 *   medsea-currents.json + .bin  the MEDSEA high-resolution currents of
 *                         15 February 2025 at their surface (1.02 m) only:
 *                         the app's file holds 12 depths (40 MB), the globe
 *                         draws the surface (3 MB, its speed scale kept)
 *   litter.zarr           the C3 card's marine litter drift (Kaveh 2026-12-03,
 *                         "place it spherically projected for the C3 card"):
 *                         every 6th parcel of the app's run (tools/litter:
 *                         data/Litter/run/litter_2025.zarr, by country then
 *                         release, so each country keeps its share), its
 *                         arrays as they are (0.9 MB)
 *   jellywatch.zarr + jellywatch-currents.json/.bin  the C5 card's jellyfish
 *                         drift (Kaveh 2026-12-04, "tu montres les flèches
 *                         des courants et la sim jellys"): the app's example
 *                         run (summer 2013, source zones), every 3rd
 *                         jellyfish, a record every 6 h; its currents
 *                         averaged 2 x 2 (2/3 degree)
 *   tsunami-waves.json + tsunami-fronts.bin  the C6 card's waves (Kaveh
 *                         2026-12-04, "focus plutôt sur la Med et Black
 *                         sea"): the Mediterranean and the Black Sea's, from
 *                         the potential and recorded sets (tools/tsunami)
 * Not made here: the C4 card's (Kaveh 2026-12-04) pelagia-obis.geojson,
 * pelagia-gbif.geojson, pelagia-records.json, pelagia-noctiluca.jpg and
 * venn-legionella.json, read in a browser by MetaCube's own code (its Geo
 * markers' OBIS, GBIF and Wikipedia fetches; its view's Venn flower, MetaCube
 * > Examples > Legionella, Venn analysis on), 2026-12-04.
 * Usage: node tools/web_globe_data.mjs [--out data/WebGlobe] [--tolerance 0.08]
 *
 * @license MIT
 */
import fs from 'node:fs';
import path from 'node:path';
import { Buffer } from 'node:buffer';
import process from 'node:process';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : fallback;
};
const OUT = arg('out', 'data/WebGlobe');
const TOLERANCE = Number(arg('tolerance', '0.08')); // degrees: about a pixel of a 1,000-pixel globe at its middle
const MIN_EXTENT = 0.25; // degrees: smaller islands and lakes left out

fs.mkdirSync(OUT, { recursive: true });

const round = (v) => Math.round(v * 1000) / 1000;

/** Douglas-Peucker on [lon, lat] points (degrees), the ends kept */
function simplify(points, tolerance) {
    if (points.length < 3) return points;
    const keep = new Uint8Array(points.length);
    keep[0] = keep[points.length - 1] = 1;
    const stack = [[0, points.length - 1]];
    const t2 = tolerance * tolerance;
    while (stack.length) {
        const [a, b] = stack.pop();
        const [ax, ay] = points[a];
        const [bx, by] = points[b];
        const dx = bx - ax;
        const dy = by - ay;
        const len2 = dx * dx + dy * dy;
        let worst = -1;
        let at = -1;
        for (let i = a + 1; i < b; i++) {
            const [px, py] = points[i];
            let d2;
            if (len2 === 0) d2 = (px - ax) ** 2 + (py - ay) ** 2;
            else {
                const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
                d2 = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2;
            }
            if (d2 > worst) {
                worst = d2;
                at = i;
            }
        }
        if (worst > t2) {
            keep[at] = 1;
            stack.push([a, at], [at, b]);
        }
    }
    return points.filter((_, i) => keep[i]);
}

function extent(points) {
    let w = Infinity;
    let e = -Infinity;
    let s = Infinity;
    let n = -Infinity;
    for (const [x, y] of points) {
        w = Math.min(w, x);
        e = Math.max(e, x);
        s = Math.min(s, y);
        n = Math.max(n, y);
    }
    return Math.max(e - w, n - s);
}

// ── Coastlines ─────────────────────────────────────────────────────
{
    const source = JSON.parse(fs.readFileSync('data/coastlines.json', 'utf8'));
    let before = 0;
    let after = 0;
    const out = [];
    for (const feature of source) {
        const rings = [];
        for (const ring of feature) {
            before += ring.length;
            if (extent(ring) < MIN_EXTENT) continue;
            const kept = simplify(ring, TOLERANCE).map(([x, y]) => [round(x), round(y)]);
            if (kept.length < 3) continue;
            after += kept.length;
            rings.push(kept);
        }
        if (rings.length) out.push(rings);
    }
    const file = path.join(OUT, 'coastlines.json');
    fs.writeFileSync(file, JSON.stringify(out));
    console.log(`${file}: ${out.length} lines, ${after} of ${before} points, ${fs.statSync(file).size} bytes`);
}

// ── GEOTRACES GA04N: stations and legs ────────────────────────────
{
    const section = JSON.parse(fs.readFileSync('data/GEOTRACES/GA04N/section.json', 'utf8'));
    const features = [];
    for (const leg of section.legs) {
        const stations = section.stations.filter((s) => s.leg === leg.id).sort((a, b) => a.time - b.time);
        features.push({
            type: 'Feature',
            properties: { name: leg.label },
            geometry: { type: 'LineString', coordinates: stations.map((s) => [round(s.lon), round(s.lat)]) },
        });
        for (const s of stations) {
            features.push({
                type: 'Feature',
                properties: { name: `Station ${String(s.number).padStart(2, '0')} · ${s.leg}` },
                geometry: { type: 'Point', coordinates: [round(s.lon), round(s.lat)] },
            });
        }
    }
    const file = path.join(OUT, 'ga04n-stations.geojson');
    fs.writeFileSync(file, JSON.stringify({ type: 'FeatureCollection', features }));
    console.log(`${file}: ${features.length} features, ${fs.statSync(file).size} bytes`);
}

// ── JellyWatch: release points ────────────────────────────────────
{
    const features = [];
    for (const name of ['release_points_backtracking.csv', 'release_points_forward.csv']) {
        const [head, ...rows] = fs.readFileSync(`data/JellyWatch/release_points/${name}`, 'utf8').trim().split(/\r?\n/);
        const cols = head.split(',');
        const lat = cols.indexOf('latitude');
        const lon = cols.indexOf('longitude');
        const zone = cols.indexOf('zone_name');
        for (const row of rows) {
            const v = row.split(',');
            features.push({
                type: 'Feature',
                properties: { name: v[zone] === 'jellywatch_bloom' ? 'Bloom site' : `Source zone: ${v[zone]}` },
                geometry: { type: 'Point', coordinates: [round(Number(v[lon])), round(Number(v[lat]))] },
            });
        }
    }
    const file = path.join(OUT, 'jellywatch-sites.geojson');
    fs.writeFileSync(file, JSON.stringify({ type: 'FeatureCollection', features }));
    console.log(`${file}: ${features.length} points, ${fs.statSync(file).size} bytes`);
}

// ── MEDSEA currents, high resolution: the surface ─────────────────
// A PRISM grid file (VectorFieldLayer gridFromValues): the speed frames, the
// direction frames, then the whole column's; the first two kept
{
    const from = 'data/MEDSEA/converted_daily_cur_hires/medsea_currents';
    const meta = JSON.parse(fs.readFileSync(`${from}.json`, 'utf8'));
    const n = meta.time.steps * meta.grid.nLon * meta.grid.nLat;
    const bytes = fs.readFileSync(`${from}.bin`);
    const surface = bytes.subarray(0, 2 * n * 4);
    const { depths, ...rest } = meta;
    const out = {
        ...rest,
        grid: { ...meta.grid, nDepth: 1 },
        layout: 'surface',
        surfaceDepth: depths?.[0] ?? null,
        note: `The surface of ${from}.json, for the website's globe`,
    };
    const file = path.join(OUT, 'medsea-currents');
    fs.writeFileSync(`${file}.json`, JSON.stringify(out, null, 2));
    fs.writeFileSync(`${file}.bin`, surface);
    console.log(`${file}.bin: ${meta.grid.nLon} x ${meta.grid.nLat} cells, ${surface.length} bytes`);
}

// ── The marine litter drift: every 6th parcel ─────────────────────
{
    const { ZarrReader } = await import('../src/data/decoders/ZarrReader.js');
    const { writeZarr } = await import('./litter/run.mjs');
    const EVERY = 6;
    const from = 'data/Litter/run/litter_2025.zarr';
    const store = {
        get: async (key) =>
            fs.existsSync(`${from}/${key}`) ? new Uint8Array(fs.readFileSync(`${from}/${key}`)) : null,
    };
    const zr = await ZarrReader.open(store, { format: 2 });
    const [count, steps] = zr.variable('lon').shape;
    const keep = Array.from({ length: Math.ceil(count / EVERY) }, (_, k) => k * EVERY);
    const take = async (name, Kind) => {
        const all = await zr.read(name, {}, name === 'time' ? Float64Array : Float32Array);
        const out = new Kind(keep.length * steps);
        keep.forEach((p, k) => out.set(all.subarray(p * steps, (p + 1) * steps), k * steps));
        return out;
    };
    // Their own attributes; writeZarr gives the dimensions
    const attrs = (name) => {
        const rest = { ...zr.variable(name).attributes };
        delete rest._ARRAY_DIMENSIONS;
        return rest;
    };
    const file = path.join(OUT, 'litter.zarr');
    writeZarr(
        file,
        keep.length,
        steps,
        {
            lon: { data: await take('lon', Float32Array), dtype: '<f4', fill: 'NaN', attrs: attrs('lon') },
            lat: { data: await take('lat', Float32Array), dtype: '<f4', fill: 'NaN', attrs: attrs('lat') },
            time: { data: await take('time', Float64Array), dtype: '<f8', fill: 'NaN', attrs: attrs('time') },
            alive: { data: await take('alive', Int8Array), dtype: '|i1', fill: 1, attrs: attrs('alive') },
            age: { data: await take('age', Int16Array), dtype: '<i2', fill: -1, attrs: attrs('age') },
            trajectory: {
                data: Int32Array.from(keep, (_, k) => k),
                dtype: '<i4',
                fill: -1,
                attrs: {},
                oneD: true,
            },
        },
        {
            ...zr.attributes,
            title: `${zr.attributes.title}: every ${EVERY}th parcel, for the website's globe`,
            tonnes_per_particle: zr.attributes.tonnes_per_particle * EVERY,
        }
    );
    const bytes = fs
        .readdirSync(file, { recursive: true })
        .reduce(
            (sum, f) => sum + (fs.statSync(path.join(file, f)).isFile() ? fs.statSync(path.join(file, f)).size : 0),
            0
        );
    console.log(`${file}: ${keep.length} of ${count} parcels, ${(bytes / 1e6).toFixed(2)} MB`);
}

// ── JellyWatch: the C5 card's drift and its currents ───────────────
// The app's example run (Examples > C5, summer 2013, released from the 9 source zones): every JELLY_EVERY-th
// jellyfish (each zone keeps its share), a record every JELLY_HOURS hours (the app's: every hour; its last four records
// are empty), their survival in whole percent; the currents that moved them (5.5 m, daily, 1/3°) averaged 2 x 2 to
// 2/3°, their sea cells, as u and v: arrows about 12 px apart on the globe, a quarter of the bytes
{
    const { ZarrReader } = await import('../src/data/decoders/ZarrReader.js');
    const { writeZarr } = await import('./litter/run.mjs');
    const JELLY_EVERY = 3;
    const JELLY_HOURS = 6;
    const from = 'data/JellyWatch/output/2013/summer/forward/trajectories_2013_summer_forward.zarr';
    const store = {
        get: async (key) =>
            fs.existsSync(`${from}/${key}`) ? new Uint8Array(fs.readFileSync(`${from}/${key}`)) : null,
    };
    const zr = await ZarrReader.open(store, { format: 2 });
    const [count, steps] = zr.variable('lon').shape;
    const time0 = await zr.read('time', {}, Float64Array);
    // Its records up to the last that holds a time (the first jellyfish's: they all start together)
    let last = steps - 1;
    while (last > 0 && Number.isNaN(time0[last])) last--;
    const obs = Array.from({ length: Math.floor(last / JELLY_HOURS) + 1 }, (_, k) => k * JELLY_HOURS);
    const keep = Array.from({ length: Math.ceil(count / JELLY_EVERY) }, (_, k) => k * JELLY_EVERY);
    const take = async (name, Kind, map = (v) => v) => {
        const all = name === 'time' ? time0 : await zr.read(name, {}, Float32Array);
        const out = new Kind(keep.length * obs.length);
        keep.forEach((p, k) => obs.forEach((o, j) => (out[k * obs.length + j] = map(all[p * steps + o]))));
        return out;
    };
    const attrs = (name) => {
        const rest = { ...zr.variable(name).attributes };
        delete rest._ARRAY_DIMENSIONS;
        return rest;
    };
    const file = path.join(OUT, 'jellywatch.zarr');
    writeZarr(
        file,
        keep.length,
        obs.length,
        {
            lon: { data: await take('lon', Float32Array), dtype: '<f4', fill: 'NaN', attrs: attrs('lon') },
            lat: { data: await take('lat', Float32Array), dtype: '<f4', fill: 'NaN', attrs: attrs('lat') },
            time: { data: await take('time', Float64Array), dtype: '<f8', fill: 'NaN', attrs: attrs('time') },
            alive: { data: await take('alive', Int8Array, (v) => (v === 0 ? 0 : 1)), dtype: '|i1', fill: 1, attrs: {} },
            survival: {
                data: await take('survival_prob', Uint8Array, (v) => (Number.isFinite(v) ? Math.round(v * 100) : 0)),
                dtype: '|u1',
                fill: 0,
                attrs: { long_name: 'survival probability', units: '%' },
            },
            trajectory: {
                data: Int32Array.from(keep, (_, k) => k),
                dtype: '<i4',
                fill: -1,
                attrs: {},
                oneD: true,
            },
        },
        {
            ...zr.attributes,
            title:
                `JellyWatch, summer 2013, source zones (C. Barrier): every ${JELLY_EVERY}rd jellyfish, a record ` +
                `every ${JELLY_HOURS} h, for the website's globe`,
        }
    );
    const bytes = fs
        .readdirSync(file, { recursive: true })
        .reduce(
            (sum, f) => sum + (fs.statSync(path.join(file, f)).isFile() ? fs.statSync(path.join(file, f)).size : 0),
            0
        );
    console.log(`${file}: ${keep.length} of ${count} jellyfish, ${obs.length} records, ${(bytes / 1e6).toFixed(2)} MB`);

    // Their currents, 2 x 2 cells averaged (a grid's last odd row or column alone)
    const src = 'data/JellyWatch/currents/currents_2013_summer';
    const meta = JSON.parse(fs.readFileSync(`${src}.json`, 'utf8'));
    const values = new Float32Array(new Uint8Array(fs.readFileSync(`${src}.bin`)).buffer);
    const { nLon, nLat } = meta.grid;
    const days = meta.time.steps;
    const cells = nLon * nLat;
    const noData = meta.noDataValue;
    const lon2 = Math.ceil(nLon / 2);
    const lat2 = Math.ceil(nLat / 2);
    const cells2 = lon2 * lat2;
    const out = new Float32Array(2 * days * cells2).fill(noData);
    const speeds = [];
    for (let d = 0; d < days; d++) {
        for (let r = 0; r < lat2; r++) {
            for (let c = 0; c < lon2; c++) {
                let u = 0;
                let v = 0;
                let n = 0;
                for (const [dr, dc] of [
                    [0, 0],
                    [0, 1],
                    [1, 0],
                    [1, 1],
                ]) {
                    const row = 2 * r + dr;
                    const col = 2 * c + dc;
                    if (row >= nLat || col >= nLon) continue;
                    const i = d * cells + row * nLon + col;
                    const speed = values[i];
                    if (!(speed > noData + 1)) continue;
                    const rad = (values[days * cells + i] * Math.PI) / 180; // compass, toward
                    u += speed * Math.sin(rad);
                    v += speed * Math.cos(rad);
                    n++;
                }
                if (!n) continue;
                const k = d * cells2 + r * lon2 + c;
                const speed = Math.hypot(u / n, v / n);
                out[k] = speed;
                out[days * cells2 + k] = ((Math.atan2(u, v) * 180) / Math.PI + 360) % 360;
                speeds.push(speed);
            }
        }
    }
    speeds.sort((a, b) => a - b);
    // The cells' centres: the first pair's middle, 2/3° apart (rows south to north)
    const dLon = (meta.bounds.east - meta.bounds.west) / (nLon - 1);
    const dLat = (meta.bounds.north - meta.bounds.south) / (nLat - 1);
    const west = meta.bounds.west + dLon / 2;
    const south = meta.bounds.south + dLat / 2;
    const light = {
        ...meta,
        grid: { ...meta.grid, nLon: lon2, nLat: lat2 },
        bounds: {
            west: round(west),
            east: round(west + (lon2 - 1) * 2 * dLon),
            south: round(south),
            north: round(south + (lat2 - 1) * 2 * dLat),
        },
        // The app's scale kept (its colours and lengths); these cells' own range
        speed: {
            ...meta.speed,
            min: round(speeds[0]),
            max: round(speeds.at(-1)),
            p95: round(speeds[Math.floor(0.95 * (speeds.length - 1))]),
        },
        averaged: `${meta.averaged}, then 2 x 2 of those (2/3 degree), their sea cells, for the website's globe`,
    };
    const name = path.join(OUT, 'jellywatch-currents');
    fs.writeFileSync(`${name}.json`, JSON.stringify(light, null, 2));
    fs.writeFileSync(`${name}.bin`, new Uint8Array(out.buffer));
    console.log(`${name}.bin: ${lon2} x ${lat2} cells, ${days} days, ${out.byteLength} bytes`);
}

// ── World Tsunami Risk: the C6 card's waves ───────────────────────
// The waves of the Mediterranean and the Black Sea (Kaveh 2026-12-04, "C6 : même principe sur le globe ... focus
// plutôt sur la Med et Black sea"): the potential set's in the region, and the recorded set's from the zones the
// potential set has none of (Amorgos, Catania, Messina, Marmara, Corinth; the others' recorded wave lies under its
// potential one), their rasters as they are (tools/tsunami: waves.json + fronts.bin, prism-tsunami-waves/v2)
{
    const zlib = await import('node:zlib');
    const REGION = { west: -8, east: 44, south: 28, north: 48 };
    const RECORDED_ALONE = new Set([
        'aegean-1956',
        'sicily-1693',
        'messina-strait-1908',
        'sea-of-marmara-1509',
        'gulf-of-corinth-373bc',
    ]);
    const inRegion = ({ box: [west, south, east, north] }) =>
        east > REGION.west && west < REGION.east && north > REGION.south && south < REGION.north;
    const sets = [
        ['data/Tsunami/potential/waves.json', (fan) => inRegion(fan)],
        ['data/Tsunami/waves.json', (fan) => inRegion(fan) && RECORDED_ALONE.has(fan.id)],
    ];
    const fans = [];
    const parts = [];
    let bytes = 0;
    let first = null;
    for (const [file, keep] of sets) {
        const json = JSON.parse(fs.readFileSync(file, 'utf8'));
        first ??= json;
        const rasters = zlib.inflateRawSync(fs.readFileSync(path.join(path.dirname(file), json.fronts.file)));
        if (rasters.length !== json.fronts.bytes)
            throw new Error(`${file}: its rasters are not ${json.fronts.bytes} bytes`);
        for (const fan of json.fans.filter(keep)) {
            const n = json.fronts.planes * fan.size[0] * fan.size[1];
            parts.push(rasters.subarray(fan.offset, fan.offset + n));
            fans.push({ ...fan, offset: bytes });
            bytes += n;
        }
    }
    const out = {
        ...first,
        made: `${first.made}; the Mediterranean and the Black Sea's waves for the website's globe`,
        events: fans.length,
        worstOf: 'the 104',
        fronts: { ...first.fronts, file: 'tsunami-fronts.bin', bytes },
        fans,
    };
    const file = path.join(OUT, 'tsunami-waves.json');
    fs.writeFileSync(file, JSON.stringify(out));
    fs.writeFileSync(path.join(OUT, 'tsunami-fronts.bin'), zlib.deflateRawSync(Buffer.concat(parts), { level: 9 }));
    console.log(
        `${file}: ${fans.length} waves (${fans.map((f) => f.id).join(', ')}), ` +
            `${fs.statSync(path.join(OUT, 'tsunami-fronts.bin')).size} bytes of rasters`
    );
}
