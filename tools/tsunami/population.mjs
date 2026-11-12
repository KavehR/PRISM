/**
 * population.mjs — The people living where the risk map floods, by its
 * colour bands (C6 World Tsunami Risk, phase 3; Kaveh 2026-11-10: "Depth
 * colours, people counted"): the world's total, and each big city's (the
 * Places names of Examples > C6: Natural Earth's capitals and cities).
 *
 *   node tools/tsunami/population.mjs --depth <risk.mjs's depth folder> --ghsl <GHS_POP …_4326_30ss_V1_0.tif>
 *        --places data/PlaceLabels/places.json --out <people.json> [--high-water <risk.mjs's grid .json>]
 *        [--ground <ground.mjs's folder>] [--radius 50]
 *
 * People: GHS-POP R2023A, epoch 2025, 30″ (Schiavina, M., Freire, S., &
 * MacManus, K., 2023, "GHS-POP R2023A - GHS population grid multitemporal
 * (1975-2030)", European Commission, Joint Research Centre,
 * doi:10.2905/2FF68A52-5B5B-4A22-8F40-C41DA8332CFE;
 * reuse authorised provided the source is acknowledged, Commission Decision
 * 2011/833/EU). Each 30″ cell's people live on its land pixels of the finest
 * level (DeltaDTM's land, below sea level too; elsewhere ground above high
 * water: as risk.mjs's flood, give it the same high water and ground), shared
 * evenly (`landPeople`); a place counts the flooded pixels
 * nearer to it than to any other place, within `radius` km.
 *
 * @license MIT
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import zlib from 'node:zlib';
import { parseArgs } from 'node:util';
import { CLASS, classReader, groundReader, isLand } from './ground.mjs';
import { highWaterAt, readHighWater } from './tide.mjs';
import { TILE, byteDepth } from './tiles.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..', '..');

/** The bands counted: the ramp's marks (tiles.mjs). */
export const BANDS = Object.freeze([
    { id: 'under03', label: 'under 0.3 m' },
    { id: '03to1', label: '0.3 to 1 m' },
    { id: '1to2', label: '1 to 2 m' },
    { id: 'over2', label: '2 m and more' },
]);
export const bandOf = (d) => (d < 0.3 ? 0 : d < 1 ? 1 : d < 2 ? 2 : 3);

const DEG = Math.PI / 180;

/**
 * The people each pixel of a tile holds: its 30″ cell's, shared among the
 * cell's land pixels only. GHSL places people on built-up land, so a coastal
 * cell's live on its land part, none on its sea; an area's share alone gave
 * the sea pixels theirs (Japan's 2011 coast: 16 % fewer flooded people).
 * @param {ArrayLike<number>} pop - People per cell of the GHSL window
 * @param {Int32Array} cellOf - Each pixel's cell in the window (−1: outside it)
 * @param {Uint8Array} land - 1 where the pixel is land
 * @param {number} share - A pixel's area over a cell's
 * @returns {Float32Array} People per pixel (0 at sea, and where the cell has no land pixel)
 */
export function landPeople(pop, cellOf, land, share) {
    const seen = new Uint16Array(pop.length),
        onLand = new Uint16Array(pop.length);
    for (let p = 0; p < cellOf.length; p++) {
        const k = cellOf[p];
        if (k < 0) continue;
        seen[k]++;
        if (land[p]) onLand[k]++;
    }
    // A cell partly in the tile: its pixels here hold the part here (share × seen)
    const out = new Float32Array(cellOf.length);
    for (let p = 0; p < cellOf.length; p++) {
        const k = cellOf[p];
        if (k < 0 || !land[p] || !(pop[k] > 0)) continue;
        out[p] = (pop[k] * share * seen[k]) / onLand[k];
    }
    return out;
}

/** Pixels within `r` of a flooded one (a square around each). */
export function nearFlood(bytes, r) {
    const rows = new Uint8Array(TILE * TILE),
        near = new Uint8Array(TILE * TILE);
    for (let y = 0; y < TILE; y++) {
        let last = -1;
        for (let x = 0; x < TILE; x++) {
            if (!bytes[y * TILE + x]) continue;
            for (let k = Math.max(0, x - r, last + 1); k <= Math.min(TILE - 1, x + r); k++)
                rows[y * TILE + (last = k)] = 1;
        }
    }
    for (let x = 0; x < TILE; x++)
        for (let y = 0; y < TILE; y++)
            if (rows[y * TILE + x])
                for (let k = Math.max(0, y - r); k <= Math.min(TILE - 1, y + r); k++) near[k * TILE + x] = 1;
    return near;
}

/**
 * The people of the low land beside the flood that the map takes for sea: 30″ cells with no land pixel (land the
 * sea reaches at high water with no wall DeltaDTM sees: Georgetown; without DeltaDTM, any land at or below high
 * water) touching a pixel `near` the flood. Polders and depressions behind a line are land (ground.mjs).
 * @returns {Float32Array} People per cell (0 elsewhere)
 */
export function lowLandPeople(pop, cellOf, land, near, share) {
    const seen = new Uint16Array(pop.length),
        onLand = new Uint16Array(pop.length),
        touched = new Uint8Array(pop.length);
    for (let p = 0; p < cellOf.length; p++) {
        const k = cellOf[p];
        if (k < 0) continue;
        seen[k]++;
        if (land[p]) onLand[k]++;
        if (near[p]) touched[k] = 1;
    }
    const out = new Float32Array(pop.length);
    for (let k = 0; k < pop.length; k++)
        if (seen[k] && !onLand[k] && touched[k] && pop[k] > 0) out[k] = pop[k] * share * seen[k];
    return out;
}

async function main() {
    const { values } = parseArgs({
        options: {
            depth: { type: 'string' },
            ghsl: { type: 'string' },
            places: { type: 'string' },
            out: { type: 'string' },
            'high-water': { type: 'string' },
            tiles: { type: 'string', default: path.join(ROOT, 'data/GEBCO_2024_tile_lz4') },
            ground: { type: 'string' }, // ground.mjs's tiles (DeltaDTM on coastal land); GEBCO's where it has none
            z: { type: 'string', default: '9' },
            radius: { type: 'string', default: '50' },
        },
    });
    if (!values.depth || !values.ghsl || !values.places || !values.out)
        throw new Error('--depth, --ghsl, --places and --out are required');
    const z = +values.z,
        radius = +values.radius;
    const hw = values['high-water'] ? readHighWater(values['high-water']) : null;
    const groundOfTile = groundReader([values.ground, values.tiles], z);
    const classesOfTile = classReader(values.ground, z); // land below sea level is land
    const t0 = performance.now();
    await import('../../libs/geotiff/geotiff.min.js'); // MIT; sets globalThis.GeoTIFF (as PRISM's GeoTIFF worker)
    const buf = fs.readFileSync(values.ghsl);
    const img = await (
        await globalThis.GeoTIFF.fromArrayBuffer(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length))
    ).getImage();
    const [gx0, , , gy1] = img.getBoundingBox();
    const [grx, gry] = img.getResolution(); // gry < 0: rows from the north
    const GW = img.getWidth(),
        GH = img.getHeight();

    // The places: capitals and cities, in 1° bins
    const P = JSON.parse(fs.readFileSync(values.places, 'utf8'));
    const places = [];
    for (let i = 0; i < P.count; i++) if (P.kinds[P.kind[i]] !== 'country') places.push(i);
    const bins = new Map();
    for (const i of places) {
        const key = `${Math.floor(P.lon[i])},${Math.floor(P.lat[i])}`;
        if (!bins.has(key)) bins.set(key, []);
        bins.get(key).push(i);
    }
    const reachDeg = Math.ceil(radius / 111) + 1;
    function nearestPlace(lon, lat) {
        let best = -1,
            bestKm = radius;
        const k = Math.cos(lat * DEG);
        for (let dj = -reachDeg; dj <= reachDeg; dj++) {
            for (let di = -reachDeg; di <= reachDeg; di++) {
                let bi = Math.floor(lon) + di;
                bi = ((((bi + 180) % 360) + 360) % 360) - 180;
                const list = bins.get(`${bi},${Math.floor(lat) + dj}`);
                if (!list) continue;
                for (const i of list) {
                    let dl = P.lon[i] - lon;
                    dl -= 360 * Math.round(dl / 360);
                    const km = 111.195 * Math.hypot(dl * k, P.lat[i] - lat);
                    if (km < bestKm) [best, bestKm] = [i, km];
                }
            }
        }
        return best;
    }

    const PX = 360 / (TILE * 2 ** z);
    const share = (PX / grx) ** 2; // a pixel's share of the 30″ cell (both square in degrees)
    const world = [0, 0, 0, 0];
    const byPlace = new Map();
    // The low land beside the flood (within NEAR pixels, about 2 km) that the map takes for sea
    const NEAR = 7;
    let lowLand = 0;
    const lowByPlace = new Map();
    let tiles = 0;
    for (const xs of fs.readdirSync(values.depth)) {
        for (const f of fs.readdirSync(path.join(values.depth, xs))) {
            const x = +xs,
                y = +f.split('.')[0];
            const bytes = zlib.gunzipSync(fs.readFileSync(path.join(values.depth, xs, f)));
            // The GHSL window under the tile
            const lonW = -180 + x * TILE * PX,
                latN = 90 - y * TILE * PX;
            const c0 = Math.max(0, Math.floor((lonW - gx0) / grx)),
                c1 = Math.min(GW, Math.ceil((lonW + TILE * PX - gx0) / grx) + 1);
            const r0 = Math.max(0, Math.floor((latN - gy1) / gry)),
                r1 = Math.min(GH, Math.ceil((latN - TILE * PX - gy1) / gry) + 1);
            const [pop] = await img.readRasters({ window: [c0, r0, c1, r1] });
            const ww = c1 - c0,
                wh = r1 - r0;
            // Each pixel's cell, and whether it is land (as the flood took it)
            const ground = groundOfTile(x, y + 2 ** (z - 2)); // GEBCO's numbering: the overlay's row + 2^(z−2)
            const cls = classesOfTile(x, y + 2 ** (z - 2));
            const cellOf = new Int32Array(TILE * TILE).fill(-1);
            const land = new Uint8Array(TILE * TILE);
            for (let r = 0; r < TILE; r++) {
                const lat = latN - (r + 0.5) * PX;
                const gr = Math.floor((lat - gy1) / gry) - r0;
                if (gr < 0 || gr >= wh) continue;
                for (let c = 0; c < TILE; c++) {
                    const lon = lonW + (c + 0.5) * PX;
                    const gc = Math.floor((lon - gx0) / grx) - c0;
                    if (gc < 0 || gc >= ww) continue;
                    const p = r * TILE + c;
                    cellOf[p] = gr * ww + gc;
                    land[p] =
                        !ground || isLand(cls ? cls[p] : CLASS.unknown, ground[p], highWaterAt(hw, lon, lat)) ? 1 : 0;
                }
            }
            const held = landPeople(pop, cellOf, land, share);
            for (let r = 0; r < TILE; r++) {
                const lat = latN - (r + 0.5) * PX;
                for (let c = 0; c < TILE; c++) {
                    const b = bytes[r * TILE + c];
                    if (!b) continue;
                    const people = held[r * TILE + c];
                    if (!(people > 0)) continue;
                    const lon = lonW + (c + 0.5) * PX;
                    const band = bandOf(byteDepth(b));
                    world[band] += people;
                    const p = nearestPlace(lon, lat);
                    if (p < 0) continue;
                    if (!byPlace.has(p)) byPlace.set(p, [0, 0, 0, 0]);
                    byPlace.get(p)[band] += people;
                }
            }
            const low = lowLandPeople(pop, cellOf, land, nearFlood(bytes, NEAR), share);
            for (let k = 0; k < low.length; k++) {
                if (!low[k]) continue;
                lowLand += low[k];
                const p = nearestPlace(gx0 + (c0 + (k % ww) + 0.5) * grx, gy1 + (r0 + Math.floor(k / ww) + 0.5) * gry);
                if (p >= 0) lowByPlace.set(p, (lowByPlace.get(p) ?? 0) + low[k]);
            }
            if (++tiles % 500 === 0) console.log(`${tiles} tiles (${((performance.now() - t0) / 1000).toFixed(0)} s)`);
        }
    }
    const round = (a) => a.map((v) => Math.round(v));
    const rows = [...byPlace.entries()]
        .map(([i, people]) => ({
            name: P.name[i],
            kind: P.kinds[P.kind[i]],
            country: P.info[i]?.country ?? null,
            lat: P.lat[i],
            lon: P.lon[i],
            population: P.pop[i],
            people: round(people),
        }))
        .filter((p) => p.people.some((v) => v > 0))
        .sort(
            (a, b) =>
                b.people[3] + b.people[2] - (a.people[3] + a.people[2]) ||
                b.people.reduce((s, v) => s + v, 0) - a.people.reduce((s, v) => s + v, 0)
        );
    const out = {
        format: 'prism-tsunami-people/v1',
        made: new Date().toISOString(),
        source: 'GHS-POP R2023A, epoch 2025, 30″ (European Commission, Joint Research Centre)',
        bands: BANDS,
        radiusKm: radius,
        world: round(world),
        places: rows,
        // People beside the flood on land the map takes for sea (`lowLandPeople`; not in `world`)
        lowLand: {
            people: Math.round(lowLand),
            withinKm: Math.round(NEAR * PX * 111.195),
            places: [...lowByPlace.entries()]
                .sort((a, b) => b[1] - a[1])
                .slice(0, 5)
                .map(([i, v]) => ({ name: P.name[i], people: Math.round(v) })),
        },
    };
    fs.writeFileSync(values.out, JSON.stringify(out));
    console.log(
        `${tiles} tiles; world ${JSON.stringify(out.world)}; ${rows.length} places (${((performance.now() - t0) / 1000).toFixed(0)} s)`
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
