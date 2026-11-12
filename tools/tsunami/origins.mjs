/**
 * origins.mjs — Where the World Tsunami Risk's tsunamis come from (C6; Kaveh
 * 2026-11-11: "features at the origin of the seismic shock"): each scenario's
 * fault as a red line ("Red line with thrust teeth") and the triangle of its
 * wave toward the coast it floods ("Toward the coast it floods"), with arrows.
 *
 * The fault: the rupture's top edge — the up-dip edge of its shallowest
 * sub-faults (sources.mjs), chained along the strike (`ruptureTrace`) — drawn
 * against the strike, so GeoTectonicRenderer's teeth, left of a line, stand
 * over the side the fault dips under. Thrusts (rake 45°–135°) in one file,
 * normal and strike-slip faults in another (a plain line).
 *
 * The wave (Kaveh 2026-11-12, "C: real wave speed"): from its moved plate to
 * the coasts the map's flood comes from it — the coastal cells where it is
 * the worst of all scenarios (risk.mjs coastHeights, raised to the record),
 * 1 m or more at the shore, within 1,500 km — its fronts at the speed of a
 * long wave over the runs' world grid, the water it crosses to reach them,
 * and 3 or 4 arrows (fronts.mjs `waveFronts`).
 *
 *   node tools/tsunami/origins.mjs --scenarios tools/tsunami/scenarios.json --runs <run.mjs's folder>
 *        --record <record.mjs's .json> --slab-dir … --ffm-dir … --efsm20 … --out data/Tsunami
 *
 * Writes <out>/faults-thrust.geojson, <out>/faults-other.geojson (LineStrings:
 * the event, year, magnitude, mechanism, rupture), <out>/waves.json
 * (prism-tsunami-waves/v2: the number of scenarios, and per event its name,
 * year (negative BC), magnitude and place (its tooltip), its raster's box,
 * size and place in the fronts file, the minutes its wave takes to reach its
 * coasts, its arrows) and <out>/fronts.bin (the rasters' planes, one after
 * another, deflated: fronts.mjs PLANES).
 *
 * @license MIT
 */
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';
import zlib from 'node:zlib';
import { FRONTS, PLANES, frontsWorld, waveFronts } from './fronts.mjs';
import { buildElevationGrid } from './grid.mjs';
import { coastHeights, mapScenarios } from './risk.mjs';
import { GRID } from './run.mjs';
import { scenarioSubfaults } from './sources.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..', '..');

/** The waves' rasters, beside waves.json. */
const FRONTS_FILE = 'fronts.bin';

const DEG = Math.PI / 180;
const R_KM = 6371.0088;
const KM_PER_DEG = 111.195;

/** A point `east`, `north` km from (lon, lat), on a local plane. */
function offset(lon, lat, east, north) {
    return [lon + east / (KM_PER_DEG * Math.cos(lat * DEG)), lat + north / KM_PER_DEG];
}

/** Distance (km) and bearing (° from north) from a to b, on the sphere. */
export function bearing(a, b) {
    const [l1, p1, l2, p2] = [a[0] * DEG, a[1] * DEG, b[0] * DEG, b[1] * DEG];
    const dl = l2 - l1;
    const h = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    const km = 2 * R_KM * Math.asin(Math.min(1, Math.sqrt(h)));
    const az = Math.atan2(
        Math.sin(dl) * Math.cos(p2),
        Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl)
    );
    return { km, az: (((az / DEG) % 360) + 360) % 360 };
}

/** The point `km` from `a` along bearing `az` (°), on the sphere. */
export function destination(a, km, az) {
    const d = km / R_KM,
        t = az * DEG,
        p1 = a[1] * DEG,
        l1 = a[0] * DEG;
    const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(t));
    const l2 = l1 + Math.atan2(Math.sin(t) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
    return [((((l2 / DEG + 180) % 360) + 360) % 360) - 180, p2 / DEG];
}

/** A sub-fault's top edge: its ends along the strike (a → b), its middle, its top's depth (km). */
export function topEdge(f) {
    const up = (f.width / 2) * Math.cos(f.dip * DEG); // km, horizontally, up the dip
    const upAz = (f.strike - 90) * DEG;
    const mid = offset(f.lon, f.lat, up * Math.sin(upAz), up * Math.cos(upAz));
    const s = f.strike * DEG,
        h = f.length / 2;
    return {
        a: offset(mid[0], mid[1], -h * Math.sin(s), -h * Math.cos(s)),
        b: offset(mid[0], mid[1], h * Math.sin(s), h * Math.cos(s)),
        mid,
        top: f.depth - (f.width / 2) * Math.sin(f.dip * DEG),
    };
}

/** The slip-weighted mean of angles (°), in (−180, 180]. */
function meanAngle(values, weights) {
    let x = 0,
        y = 0;
    values.forEach((v, i) => {
        x += weights[i] * Math.cos(v * DEG);
        y += weights[i] * Math.sin(v * DEG);
    });
    return Math.atan2(y, x) / DEG;
}

/**
 * A line's parts on the map: longitudes in −180…180, cut where the line crosses the date line (an end at ±180 on
 * each side), so no part runs the long way round.
 * @param {number[][]} line - [[lon, lat], …], longitudes continuous or not
 * @returns {number[][][]}
 */
export function splitAtDateline(line) {
    const wrap = (lon) => ((((lon + 180) % 360) + 360) % 360) - 180;
    const parts = [[[wrap(line[0][0]), line[0][1]]]];
    for (let i = 1; i < line.length; i++) {
        const [l0, p0] = parts.at(-1).at(-1);
        let l1 = wrap(line[i][0]);
        const p1 = line[i][1];
        const d = l1 - l0;
        if (Math.abs(d) > 180) {
            // Across ±180: the shorter way, through the date line
            const edge = d < 0 ? 180 : -180; // where the current part ends
            const span = d < 0 ? d + 360 : d - 360; // the step going the short way
            const f = (edge - l0) / span;
            const p = p0 + (p1 - p0) * f;
            parts.at(-1).push([edge, p]);
            parts.push([[-edge, p]]);
        }
        parts.at(-1).push([l1, p1]);
    }
    return parts.filter((part) => part.length > 1);
}

/** A rake's mechanism: thrust (45°–135°), normal (−135°–−45°), else strike-slip. */
export function mechanismOf(rake) {
    const r = ((((rake + 180) % 360) + 360) % 360) - 180;
    if (r >= 45 && r <= 135) return 'thrust';
    if (r >= -135 && r <= -45) return 'normal';
    return 'strike-slip';
}

/**
 * A rupture's top edge: the shallowest sub-fault of each stretch along the strike, their top edges chained,
 * drawn against the strike (the side the fault dips under on the left).
 * @param {Object[]} subfaults - Okada rectangles: lon, lat, depth (centroid, km), strike, dip, length, width (km), slip
 * @returns {{trace: number[][], strike: number, rake: number}} trace [[lon, lat], …]
 */
export function ruptureTrace(subfaults) {
    const w = subfaults.map((f) => Math.max(f.slip, 1e-6) * f.length * f.width);
    const strike =
        (meanAngle(
            subfaults.map((f) => f.strike),
            w
        ) +
            360) %
        360;
    const rake = meanAngle(
        subfaults.map((f) => f.rake),
        w
    );
    const edges = subfaults.map(topEdge);
    const o = edges[0].mid;
    const s = strike * DEG;
    const along = (p) => {
        const east = (p[0] - o[0]) * KM_PER_DEG * Math.cos(o[1] * DEG),
            north = (p[1] - o[1]) * KM_PER_DEG;
        return east * Math.sin(s) + north * Math.cos(s);
    };
    // The shallowest edge of each stretch as long as the sub-faults
    const step = [...subfaults.map((f) => f.length)].sort((a, b) => a - b)[subfaults.length >> 1] || 1;
    const best = new Map();
    for (const e of edges) {
        const k = Math.round(along(e.mid) / step);
        if (!best.has(k) || e.top < best.get(k).top) best.set(k, e);
    }
    const row = [...best.values()].sort((a, b) => along(a.mid) - along(b.mid));
    const line = row.length === 1 ? [row[0].a, row[0].b] : [row[0].a, ...row.map((e) => e.mid), row.at(-1).b];
    return { trace: line.reverse(), strike, rake };
}

async function main() {
    const { values } = parseArgs({
        options: {
            scenarios: { type: 'string' },
            runs: { type: 'string' },
            record: { type: 'string' },
            'slab-dir': { type: 'string' },
            'ffm-dir': { type: 'string' },
            efsm20: { type: 'string' },
            out: { type: 'string' },
            also: { type: 'string' }, // another catalogue whose runs compete (counted, not drawn): risk.mjs --also
            'also-runs': { type: 'string' },
        },
    });
    for (const k of ['scenarios', 'runs', 'slab-dir', 'ffm-dir', 'efsm20', 'out'])
        if (!values[k]) throw new Error(`--${k} is required`);
    const scenarios = mapScenarios(values.scenarios, values.also, values['also-runs']);
    const where = { slabDir: values['slab-dir'], ffmDir: values['ffm-dir'], efsm20: values.efsm20 };
    const record = values.record ? JSON.parse(fs.readFileSync(values.record, 'utf8')) : null;
    const coasts = coastHeights(values.runs, scenarios, record?.events);
    // The waves' world: the runs' grid and coastal cells (fronts.mjs)
    const coastFile = fs.readFileSync(path.join(values.runs, 'coast.i32'));
    const coast = new Int32Array(coastFile.buffer, coastFile.byteOffset, coastFile.length / 4);
    const world = frontsWorld(
        buildElevationGrid({ tileDir: path.join(ROOT, 'data/GEBCO_2024_tile_lz4'), ...GRID }),
        coast
    );
    const cache = new Map();
    const files = { thrust: [], other: [] };
    const fans = [];
    const rasters = [];
    let offset = 0;
    scenarios.forEach((sc, k) => {
        // Another catalogue's (--also): it competes for the coasts, its own map draws it
        if (sc.also) return;
        const { subfaults, note, recipe } = scenarioSubfaults(sc, where, cache);
        const { trace, rake } = ruptureTrace(subfaults);
        const mechanism = mechanismOf(rake);
        const event = eventName(sc);
        const parts = splitAtDateline(trace).map((part) =>
            part.map(([lon, lat]) => [+lon.toFixed(4), +lat.toFixed(4)])
        );
        (mechanism === 'thrust' ? files.thrust : files.other).push({
            type: 'Feature',
            geometry:
                parts.length === 1
                    ? { type: 'LineString', coordinates: parts[0] }
                    : { type: 'MultiLineString', coordinates: parts },
            properties: {
                Earthquake: event,
                // One decimal (Kaveh 2026-11-12, "Always one decimal": Mw 9.0, not Mw 9)
                Magnitude: magnitudeText(sc.mw),
                // Kaveh 2026-11-11: "keep cautious value just below in the tooltip"
                ...(sc.cautious != null ? { Cautious: magnitudeText(sc.cautious) } : {}),
                ...(sc.place ? { Place: sc.place } : {}),
                ...(sc.coasts ? { Coasts: sc.coasts } : {}),
                ...(sc.tier ? { Basis: TIERS[sc.tier] ?? sc.tier } : {}),
                Fault: `${mechanism === 'strike-slip' ? 'Strike-slip' : mechanism === 'normal' ? 'Normal' : 'Thrust'}; ${note}`,
                _id: sc.id,
                // Laid with the Tsunami Recipe's slip (bundle.mjs counts them; `_` fields stay out of the tooltip)
                ...(recipe ? { _recipe: true } : {}),
            },
        });
        // Its wave: from its moved plate to the coasts where it is the worst
        const cells = [];
        for (let q = 0; q < coasts.by.length; q++)
            if (coasts.by[q] === k) cells.push({ q, lon: coasts.lon[q], lat: coasts.lat[q], shore: coasts.shore[q] });
        const wave = waveFronts(world, subfaults, trace, cells);
        if (!wave) return;
        const round = (v) => +v.toFixed(4);
        fans.push({
            id: sc.id,
            event,
            year: sc.year,
            mw: sc.mw,
            ...(sc.cautious != null ? { cautious: sc.cautious } : {}),
            ...(sc.place ? { place: sc.place } : {}),
            ...(sc.coasts ? { coasts: sc.coasts } : {}),
            box: wave.box.map(round),
            size: wave.size,
            offset,
            minutes: wave.minutes,
            arrows: wave.arrows.map((a) => ({
                at: a.at.map(round),
                az: +a.az.toFixed(1),
                km: +a.km.toFixed(1),
            })),
            cells: wave.cells,
        });
        rasters.push(wave.planes);
        offset += wave.planes.length;
    });
    const drawn = scenarios.filter((sc) => !sc.also).length;
    fs.mkdirSync(values.out, { recursive: true });
    for (const [kind, features] of Object.entries(files))
        fs.writeFileSync(
            path.join(values.out, `faults-${kind}.geojson`),
            JSON.stringify({ type: 'FeatureCollection', features })
        );
    // The rasters one after another, deflated (the page inflates them: DecompressionStream 'deflate-raw')
    const raw = Buffer.concat(rasters.map((r) => Buffer.from(r.buffer, r.byteOffset, r.length)));
    const packed = zlib.deflateRawSync(raw, { level: 9 });
    fs.writeFileSync(path.join(values.out, FRONTS_FILE), packed);
    fs.writeFileSync(
        path.join(values.out, 'waves.json'),
        JSON.stringify({
            format: 'prism-tsunami-waves/v2',
            made: new Date().toISOString(),
            events: scenarios.length, // the earthquakes the map keeps the worst of
            // Its tooltip's "the worst of …"
            worstOf: values.also ? `all ${scenarios.length}, recorded and potential` : `the ${scenarios.length}`,
            // Each fan's raster: `size` columns × rows (from the north) over its `box`, from `offset` in the
            // inflated file, PLANES planes: along (the wave's time ÷ its `minutes`, 255 = aMax), shape, moved
            // plate, way (how far along its way to the nearest of its coasts)
            fronts: { file: FRONTS_FILE, bytes: raw.length, planes: PLANES, aMax: FRONTS.aMax },
            fans,
        })
    );
    console.log(
        `${files.thrust.length} thrust faults, ${files.other.length} others; ${fans.length} waves (${drawn - fans.length} of the ${drawn} drawn worst nowhere at 1 m within 1,500 km${values.also ? `, against all ${scenarios.length}` : ''}); ${FRONTS_FILE} ${(raw.length / 1e6).toFixed(1)} MB → ${(packed.length / 1e6).toFixed(2)} MB`
    );
}

/** What a source's basis was (scenarios-potential.json `tier`). */
const TIERS = Object.freeze({
    model: 'A national or regional hazard model',
    study: 'A peer-reviewed study of the zone',
    global: "GEM's global subduction characterisation (Berryman et al. 2015)",
});

/** A magnitude as the tooltips write it: "Mw 9.0". */
export function magnitudeText(mw) {
    return `Mw ${Number(mw).toFixed(1)}`;
}

/** An earthquake's name: its zone and year (BC when negative); a potential one its zone alone. */
export function eventName(sc) {
    if (sc.year == null) return sc.zone;
    return `${sc.zone} ${sc.year < 0 ? `${-sc.year} BC` : sc.year}`;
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
