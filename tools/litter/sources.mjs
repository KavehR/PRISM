/**
 * sources.mjs — Where the litter comes from (Examples > C3, marine litter; Kaveh 2026-12-03: "Try to see the
 * principal litter emission points in the med, also based on recent papers"): the river outlets of Meijer et al.
 * 2021, "More than 1000 rivers account for 80% of global riverine plastic emissions into the ocean" (Science
 * Advances 7, eaaz5803, doi:10.1126/sciadv.aaz5803), each with its modelled emission of floating macroplastic
 * (mid-point scenario, tonnes a year; dataset doi:10.6084/m9.figshare.14515590.v1, CC BY 4.0), kept where the
 * currents' grid (currents.mjs) has the sea: within SNAP_KM of one of its sea cells, east of Cape Spartel. The Black
 * Sea, the Sea of Marmara and the Red Sea are not on it. Each outlet's litter starts at the centre of the
 * sea cell nearest it; the outlet is named by the nearest town of Natural Earth's populated places and placed in
 * its country by Natural Earth's countries (the nearest one when the generalised coast leaves it at sea).
 *
 *   node tools/litter/sources.mjs [--meijer D:/PRISM_Litter/Meijer2021_midpoint_emissions.zip]
 *        [--currents D:/PRISM_Litter/currents] [--out data/Litter/sources.json]
 *
 * The zip is fetched from figshare when missing. Writes prism-litter-sources/v1: the outlets kept, largest first.
 *
 * @license MIT
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { zipEntries } from '../../src/data/decoders/zipEntries.js';
import { parseDbf, parseShp } from '../../src/data/loaders/ShapefileLoader.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..', '..');
const MEIJER_URL = 'https://ndownloader.figshare.com/files/27807774';
export const MEIJER = Object.freeze({
    citation:
        'Meijer, L. J. J., van Emmerik, T., van der Ent, R., Schmidt, C., Lebreton, L. (2021). More than 1000 rivers ' +
        'account for 80% of global riverine plastic emissions into the ocean. Science Advances 7(18), eaaz5803.',
    doi: '10.1126/sciadv.aaz5803',
    dataset: '10.6084/m9.figshare.14515590.v1',
    licence: 'CC BY 4.0',
    field: 'dots_exten',
});
// An outlet farther from the grid's sea is not on the Mediterranean it draws; 30 km reaches the bays and lagoons its
// coast closes (the inner bay of İzmir, 25 km; lakes Burullus and Bizerte), not the Sea of Marmara or the Black Sea
const SNAP_KM = 30;
const ATLANTIC_LON = -5.92; // Cape Spartel: west of it, the Atlantic's outlets
const EARTH_KM = 6371;
const RAD = Math.PI / 180;

// Read when the tool runs (its parts are imported by the tests)
const parse = () =>
    parseArgs({
        options: {
            meijer: { type: 'string', default: 'D:/PRISM_Litter/Meijer2021_midpoint_emissions.zip' },
            currents: { type: 'string', default: 'D:/PRISM_Litter/currents' },
            out: { type: 'string', default: path.join(ROOT, 'data', 'Litter', 'sources.json') },
        },
    }).values;

export function km(lon1, lat1, lon2, lat2) {
    const dLat = (lat2 - lat1) * RAD;
    const dLon = (lon2 - lon1) * RAD;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2;
    return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

async function meijerOutlets(file) {
    if (!fs.existsSync(file)) {
        console.log(`Fetching ${MEIJER_URL}`);
        const res = await fetch(MEIJER_URL);
        if (!res.ok) throw new Error(`figshare: HTTP ${res.status}`);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, new Uint8Array(await res.arrayBuffer()));
    }
    const entries = await zipEntries(new Blob([fs.readFileSync(file)]));
    const find = (ext) => [...entries.values()].find((e) => e.name.toLowerCase().endsWith(ext));
    const shp = parseShp(await find('.shp').arrayBuffer());
    const dbf = parseDbf(await find('.dbf').arrayBuffer());
    if (shp.shapes.length !== dbf.records.length) throw new Error('shp and dbf disagree');
    return shp.shapes.map((s, i) => ({ lon: s.x, lat: s.y, tonnes: Number(dbf.records[i][MEIJER.field]) }));
}

/** The grid's sea cells (a day's u finite) and their centres */
function seaGrid(folder) {
    const grid = JSON.parse(fs.readFileSync(path.join(folder, 'grid.json'), 'utf8'));
    const day = fs.readdirSync(folder).find((f) => f.endsWith('.f32'));
    const bytes = fs.readFileSync(path.join(folder, day));
    const u = new Float32Array(bytes.buffer, bytes.byteOffset, grid.nLon * grid.nLat);
    const sea = new Uint8Array(grid.nLon * grid.nLat);
    for (let i = 0; i < sea.length; i++) sea[i] = Number.isFinite(u[i]) ? 1 : 0;
    return { ...grid, sea, dLon: grid.lon[1] - grid.lon[0], dLat: grid.lat[1] - grid.lat[0] };
}

/** The sea cell nearest (lon, lat) within SNAP_KM: {i, j, km} or null */
function nearestSea(g, lon, lat) {
    const ci = Math.round((lon - g.lon[0]) / g.dLon);
    const cj = Math.round((lat - g.lat[0]) / g.dLat);
    const reach = Math.ceil(SNAP_KM / (g.dLat * 111)) + 1;
    let best = null;
    for (let j = cj - reach; j <= cj + reach; j++) {
        if (j < 0 || j >= g.nLat) continue;
        for (let i = ci - reach; i <= ci + reach; i++) {
            if (i < 0 || i >= g.nLon || !g.sea[j * g.nLon + i]) continue;
            const d = km(lon, lat, g.lon[i], g.lat[j]);
            if (d <= SNAP_KM && (!best || d < best.km)) best = { i, j, km: d };
        }
    }
    return best;
}

/** Natural Earth's countries as rings with their boxes */
function countries() {
    const file = path.join(ROOT, 'data', 'PlaceLabels', 'source', 'ne_50m_admin_0_countries.geojson');
    const gj = JSON.parse(fs.readFileSync(file, 'utf8'));
    return gj.features.map((f) => {
        const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
        const rings = polys.map((p) => p[0]);
        let w = Infinity;
        let s = Infinity;
        let e = -Infinity;
        let n = -Infinity;
        for (const ring of rings) {
            for (const [x, y] of ring) {
                w = Math.min(w, x);
                e = Math.max(e, x);
                s = Math.min(s, y);
                n = Math.max(n, y);
            }
        }
        const p = f.properties;
        return { name: p.ADMIN ?? p.NAME, iso: p.ISO_A2_EH ?? p.ISO_A2, rings, box: [w, s, e, n] };
    });
}

function inside(ring, x, y) {
    let hit = false;
    for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
        const [xa, ya] = ring[a];
        const [xb, yb] = ring[b];
        if (ya > y !== yb > y && x < ((xb - xa) * (y - ya)) / (yb - ya) + xa) hit = !hit;
    }
    return hit;
}

/** The country holding (lon, lat), else the one whose border passes nearest (within 0.5°) */
function countryOf(list, lon, lat) {
    for (const c of list) {
        const [w, s, e, n] = c.box;
        if (lon < w || lon > e || lat < s || lat > n) continue;
        if (c.rings.some((r) => inside(r, lon, lat))) return c;
    }
    let best = null;
    let bestKm = Infinity;
    for (const c of list) {
        const [w, s, e, n] = c.box;
        if (lon < w - 0.5 || lon > e + 0.5 || lat < s - 0.5 || lat > n + 0.5) continue;
        for (const ring of c.rings) {
            for (const [x, y] of ring) {
                const d = km(lon, lat, x, y);
                if (d < bestKm) {
                    bestKm = d;
                    best = c;
                }
            }
        }
    }
    return best;
}

function towns() {
    const file = path.join(ROOT, 'data', 'PlaceLabels', 'source', 'ne_10m_populated_places_simple.geojson');
    return JSON.parse(fs.readFileSync(file, 'utf8')).features.map((f) => ({
        name: f.properties.name,
        iso: f.properties.iso_a2,
        lon: f.geometry.coordinates[0],
        lat: f.geometry.coordinates[1],
    }));
}

async function main() {
    const args = parse();
    const outlets = await meijerOutlets(path.resolve(args.meijer));
    const world = outlets.reduce((sum, o) => sum + o.tonnes, 0);
    const g = seaGrid(path.resolve(args.currents));
    const nations = countries();
    const places = towns();

    const kept = [];
    for (const o of outlets) {
        if (
            o.lon < ATLANTIC_LON ||
            o.lon > g.lon.at(-1) + 0.3 ||
            o.lat < g.lat[0] - 0.3 ||
            o.lat > g.lat.at(-1) + 0.3
        ) {
            continue;
        }
        const cell = nearestSea(g, o.lon, o.lat);
        if (!cell) continue;
        const nation = countryOf(nations, o.lon, o.lat);
        // Named by the nearest town of its own country (across a strait, another's may be nearer), else the nearest
        const nearestTown = (same) => {
            let best = null;
            let bestKm = Infinity;
            for (const p of places) {
                if (same && p.iso !== nation?.iso) continue;
                if (Math.abs(p.lat - o.lat) > 1.5 || Math.abs(p.lon - o.lon) > 2) continue;
                const d = km(o.lon, o.lat, p.lon, p.lat);
                if (d < bestKm) {
                    bestKm = d;
                    best = p;
                }
            }
            return best ? { town: best, km: bestKm } : null;
        };
        const named = nearestTown(true) ?? nearestTown(false);
        const town = named?.town ?? null;
        const townKm = named?.km ?? Infinity;
        kept.push({
            lon: +o.lon.toFixed(5),
            lat: +o.lat.toFixed(5),
            seaLon: +g.lon[cell.i].toFixed(5),
            seaLat: +g.lat[cell.j].toFixed(5),
            seaKm: +cell.km.toFixed(2),
            tonnes: +o.tonnes.toFixed(4),
            town: town?.name ?? null,
            townKm: town ? +townKm.toFixed(1) : null,
            country: nation?.name ?? null,
            iso: nation?.iso ?? null,
        });
    }
    kept.sort((a, b) => b.tonnes - a.tonnes);
    const total = kept.reduce((sum, o) => sum + o.tonnes, 0);
    let run = 0;
    const share = (k) => kept.slice(0, k).reduce((sum, o) => sum + o.tonnes, 0) / total;
    const toReach = (f) => kept.findIndex((o) => (run += o.tonnes) >= f * total) + 1;
    const out = path.resolve(args.out);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(
        out,
        JSON.stringify(
            {
                format: 'prism-litter-sources/v1',
                title: 'River outlets of floating macroplastic into the Mediterranean (Meijer et al. 2021, mid-point)',
                reference: MEIJER,
                unit: 'tonnes a year',
                grid: 'D:/PRISM_Litter/currents (tools/litter/currents.mjs)',
                snapKm: SNAP_KM,
                world: +world.toFixed(1),
                total: +total.toFixed(1),
                count: kept.length,
                top: { 10: +share(10).toFixed(3), 40: +share(40).toFixed(3), outletsFor80: toReach(0.8) },
                outlets: kept,
            },
            null,
            1
        )
    );
    console.log(`${kept.length} outlets, ${total.toFixed(0)} t/yr of the world's ${world.toFixed(0)}; ${out}`);
    const byCountry = new Map();
    for (const o of kept) byCountry.set(o.country, (byCountry.get(o.country) ?? 0) + o.tonnes);
    const ranked = [...byCountry].sort((a, b) => b[1] - a[1]);
    console.log(ranked.map(([c, t]) => `${c} ${((100 * t) / total).toFixed(1)}%`).join(', '));
    console.log(
        kept
            .slice(0, 12)
            .map((o) => `${o.town} (${o.iso}) ${o.tonnes.toFixed(0)}`)
            .join('; ')
    );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    main().catch((err) => {
        console.error(err);
        process.exit(1);
    });
}
