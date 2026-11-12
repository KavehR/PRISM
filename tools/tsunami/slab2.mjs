/**
 * slab2.mjs — Earthquake ruptures on subduction interfaces, laid on USGS Slab2
 * (Hayes, G., 2018, "Slab2 – A Comprehensive Subduction Zone Geometry Model",
 * U.S. Geological Survey data release, doi:10.5066/F7PV6JNV; public domain):
 * its text grids give, every 0.05°, the interface's depth (km, negative down),
 * dip and strike (degrees; the slab dips to the right of its strike).
 *
 * A rupture's size comes from its magnitude (Thingbaijam, Mai & Goda, 2017,
 * "New empirical earthquake source-scaling laws", Bull. Seism. Soc. Am.
 * 107(5), 2225–2246, doi:10.1785/0120170017, subduction interface:
 * L = 10^(−2.412 + 0.583 Mw), W = 10^(−0.880 + 0.366 Mw) km), its width held
 * to the slab between `topDepth` and `maxDepth`; its slip from the moment,
 * M0 = 10^(1.5 Mw + 9.1) N·m = μ L W D. Patches of about `patchKm` follow the
 * slab: columns evenly spaced along its top (the trench), around the point
 * nearest the epicentre, each laid down the dip (Kaveh 2026-11-12, "Fix, both
 * groups": spaced along the 20-km contour and walked up, they fanned out and
 * bunched at the trench where it curves). The slip is uniform, or the three
 * levels of Japan's Tsunami Recipe (`TSUNAMI_RECIPE`; Kaveh 2026-11-12,
 * "Recipe, potential only").
 *
 * @license MIT
 */
import fs from 'node:fs';
import path from 'node:path';

const DEG = Math.PI / 180;
const EARTH_KM = 6371.0;

/**
 * One slab's grids.
 * @param {string} dir - Slab2_TXT folder
 * @param {string} code - Slab2 code (kur, sam, sum…)
 * @returns {{code: string, lon0: number, lat0: number, step: number, nx: number, ny: number,
 *   depth: Float32Array, dip: Float32Array, strike: Float32Array}} Depth in km, positive down; NaN outside
 */
export function loadSlab(dir, code) {
    const file = (kind) => {
        const name = fs.readdirSync(dir).find((f) => f.startsWith(`${code}_slab2_${kind}_`) && f.endsWith('.xyz'));
        if (!name) throw new Error(`Slab2 ${code}: no ${kind} grid in ${dir}`);
        return fs.readFileSync(path.join(dir, name), 'utf8');
    };
    const parse = (text) => {
        const rows = [];
        for (const line of text.split('\n')) {
            if (!line) continue;
            const [lon, lat, v] = line.split(',');
            rows.push([+lon, +lat, v === 'NaN' ? NaN : +v]);
        }
        return rows;
    };
    const dep = parse(file('dep'));
    let lonMin = Infinity,
        lonMax = -Infinity,
        latMin = Infinity,
        latMax = -Infinity;
    for (const [lon, lat] of dep) {
        if (lon < lonMin) lonMin = lon;
        if (lon > lonMax) lonMax = lon;
        if (lat < latMin) latMin = lat;
        if (lat > latMax) latMax = lat;
    }
    const step = 0.05;
    const nx = Math.round((lonMax - lonMin) / step) + 1;
    const ny = Math.round((latMax - latMin) / step) + 1;
    const grid = () => new Float32Array(nx * ny).fill(NaN);
    const slab = { code, lon0: lonMin, lat0: latMin, step, nx, ny, depth: grid(), dip: grid(), strike: grid() };
    const fill = (rows, target, sign = 1) => {
        for (const [lon, lat, v] of rows) {
            const i = Math.round((lon - lonMin) / step),
                j = Math.round((lat - latMin) / step);
            target[j * nx + i] = sign * v;
        }
    };
    fill(dep, slab.depth, -1);
    fill(parse(file('dip')), slab.dip);
    fill(parse(file('str')), slab.strike);
    return slab;
}

/** The grid node nearest (lon, lat): its index, or −1 outside the grid. */
function nodeAt(slab, lon, lat) {
    let x = lon - slab.lon0;
    x -= 360 * Math.floor(x / 360); // Slab2 longitudes run 0–360
    const i = Math.round(x / slab.step),
        j = Math.round((lat - slab.lat0) / slab.step);
    return i < 0 || j < 0 || i >= slab.nx || j >= slab.ny ? -1 : j * slab.nx + i;
}

/**
 * The slab under (lon, lat): its depth interpolated between the four nodes
 * around (bilinear; the nearest node where one of them is outside), dip and
 * strike of the nearest node.
 * @returns {{depth: number, dip: number, strike: number}|null} Null outside it
 */
export function slabAt(slab, lon, lat) {
    const n = nodeAt(slab, lon, lat);
    if (n < 0 || !Number.isFinite(slab.depth[n])) return null;
    let x = lon - slab.lon0;
    x -= 360 * Math.floor(x / 360);
    const fx = x / slab.step,
        fy = (lat - slab.lat0) / slab.step;
    const i0 = Math.floor(fx),
        j0 = Math.floor(fy);
    let depth = slab.depth[n];
    if (i0 >= 0 && j0 >= 0 && i0 + 1 < slab.nx && j0 + 1 < slab.ny) {
        const d = slab.depth;
        const a = d[j0 * slab.nx + i0],
            b = d[j0 * slab.nx + i0 + 1],
            c = d[(j0 + 1) * slab.nx + i0],
            e = d[(j0 + 1) * slab.nx + i0 + 1];
        if (Number.isFinite(a) && Number.isFinite(b) && Number.isFinite(c) && Number.isFinite(e)) {
            const u = fx - i0,
                v = fy - j0;
            depth = (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + e * u) * v;
        }
    }
    return { depth, dip: slab.dip[n], strike: slab.strike[n] };
}

/** A point `km` from (lon, lat) along azimuth `azDeg` (great circle). */
export function destination(lon, lat, azDeg, km) {
    const d = km / EARTH_KM,
        az = azDeg * DEG,
        p1 = lat * DEG;
    const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(az));
    const l2 =
        lon * DEG + Math.atan2(Math.sin(az) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
    let lonOut = l2 / DEG;
    lonOut -= 360 * Math.round(lonOut / 360);
    return [lonOut, p2 / DEG];
}

/** Great-circle distance, km. */
export function distanceKm(lon1, lat1, lon2, lat2) {
    const a =
        Math.sin(((lat2 - lat1) * DEG) / 2) ** 2 +
        Math.cos(lat1 * DEG) * Math.cos(lat2 * DEG) * Math.sin(((lon2 - lon1) * DEG) / 2) ** 2;
    return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * The slab node nearest (lon, lat) among those whose depth lies within `band`
 * km of `depth`, searched within `radiusKm`.
 * @returns {[number, number]|null} lon, lat
 */
function nearestAtDepth(slab, lon, lat, depth, radiusKm, band = 2) {
    const r = Math.ceil(radiusKm / (111.2 * slab.step));
    const c = nodeAt(slab, lon, lat);
    const ci =
        c >= 0 ? c % slab.nx : Math.round((lon - slab.lon0 - 360 * Math.floor((lon - slab.lon0) / 360)) / slab.step);
    const cj = Math.round((lat - slab.lat0) / slab.step);
    let best = null,
        bestD = Infinity;
    for (let j = Math.max(0, cj - r); j <= Math.min(slab.ny - 1, cj + r); j++) {
        for (let i = Math.max(0, ci - r * 3); i <= Math.min(slab.nx - 1, ci + r * 3); i++) {
            const v = slab.depth[j * slab.nx + i];
            if (!(Math.abs(v - depth) <= band)) continue;
            const plon = slab.lon0 + i * slab.step,
                plat = slab.lat0 + j * slab.step;
            const d = distanceKm(lon, lat, plon, plat);
            if (d < bestD && d <= radiusKm) [best, bestD] = [[plon - 360 * Math.round(plon / 360), plat], d];
        }
    }
    return best;
}

/** M0 (N·m) from Mw (Hanks & Kanamori 1979, IASPEI constant 9.1). */
export function momentOf(mw) {
    return 10 ** (1.5 * mw + 9.1);
}

/** Rupture length and width (km) of a subduction-interface earthquake (Thingbaijam et al., 2017). */
export function interfaceSize(mw) {
    return { length: 10 ** (-2.412 + 0.583 * mw), width: 10 ** (-0.88 + 0.366 * mw) };
}

/**
 * The slip of Japan's Tsunami Recipe for a rupture that reaches the trench (The Headquarters for Earthquake
 * Research Promotion, 2017, "Tsunami prediction method for earthquakes with characterized source faults",
 * §1.2): `levels` as [down to this fraction of the width from the top (each column's), × the mean slip]: super-large 4× on the
 * tenth nearest the trench, large 2× on the next fifth, the background (1 − 0.4 − 0.4)/0.7 on the rest, in bands
 * along the whole rupture. Only where the mean slip is at most `maxMean` m (the recipe: no great earthquake
 * averages much above about 10 m; above, four times that would be no earthquake's); each patch cut into
 * `strips` down its dip.
 */
export const TSUNAMI_RECIPE = Object.freeze({
    levels: Object.freeze([Object.freeze([0.1, 4]), Object.freeze([0.3, 2]), Object.freeze([1, 0.2 / 0.7])]),
    maxMean: 10,
    strips: 4,
});

/**
 * Patches of uniform slip given the recipe's: each cut into strips down its dip, each strip the mean of the
 * levels over its share of its column's width (from the top), so that every column keeps its moment and the
 * levels their ratios to the mean where the slab cuts some columns short.
 * @param {Object[][]} columns - Each column's patches, top first: lon, lat, depth (centre, km), strike, dip,
 *   length, width (km), slip (m)
 * @param {{levels: number[][], strips: number}} [recipe=TSUNAMI_RECIPE]
 * @returns {Object[]} The strips, as Okada rectangles
 */
export function recipeSlip(columns, { levels, strips } = TSUNAMI_RECIPE) {
    // The levels' mean over [a, b] (fractions of the width)
    const over = (a, b) => {
        let sum = 0,
            lo = 0;
        for (const [hi, k] of levels) {
            const x0 = Math.max(a, lo),
                x1 = Math.min(b, hi);
            if (x1 > x0) sum += (x1 - x0) * k;
            lo = hi;
        }
        return sum / (b - a);
    };
    const out = [];
    let moment = 0,
        weighted = 0;
    for (const column of columns) {
        const dw = column[0].width,
            W = column.length * dw;
        column.forEach((f, r) => {
            moment += f.slip * f.length * f.width;
            for (let i = 0; i < strips; i++) {
                const s = (i - (strips - 1) / 2) * (f.width / strips); // km down the dip from the patch's centre
                const [lon, lat] = destination(f.lon, f.lat, f.strike + 90, s * Math.cos(f.dip * DEG));
                const k = over((r * dw + (i * dw) / strips) / W, (r * dw + ((i + 1) * dw) / strips) / W);
                weighted += k * f.length * (f.width / strips);
                out.push({
                    ...f,
                    lon,
                    lat,
                    depth: f.depth + s * Math.sin(f.dip * DEG),
                    width: f.width / strips,
                    slip: k,
                });
            }
        });
    }
    for (const p of out) p.slip *= moment / weighted;
    return out;
}

/** Up the dip from (lon, lat) to the slab's top: its trench end, or `minTop` km. */
function walkUp(slab, lon, lat, minTop) {
    let depth = slabAt(slab, lon, lat).depth;
    for (let guard = 0; guard < 300; guard++) {
        const here = slabAt(slab, lon, lat);
        const prev = destination(lon, lat, here.strike - 90, 2);
        const above = slabAt(slab, prev[0], prev[1]);
        if (!above || above.depth < minTop || above.depth >= depth) break;
        [lon, lat, depth] = [prev[0], prev[1], above.depth];
    }
    return [lon, lat, depth];
}

/**
 * A rupture on the slab: patches of about `patchKm`, in columns `step` apart along the slab's top.
 * @param {{mw: number, lon: number, lat: number}} ev - Magnitude and epicentre
 * @param {Object} slab - loadSlab()
 * @param {Object} [o]
 * @param {number} [o.mu=4e10] - Rigidity, Pa
 * @param {number} [o.minTop=5] - Its top edge: the slab's up-dip end, not shallower than this (km)
 * @param {number} [o.maxDepth=55] - Its deepest, km
 * @param {number} [o.patchKm=50]
 * @param {number} [o.rake=90]
 * @param {number} [o.searchKm=600] - How far from the epicentre the rupture's middle may lie
 * @param {number} [o.walkDepth=20] - The contour that leads along the strike, km
 * @param {number} [o.length] - Along-strike length (km) of a whole segment given by its study (the potential
 *   set: a segment's middle as `ev`), instead of the scaling's; the moment is shared over the patches laid
 * @param {'uniform'|'herp2017'} [o.slip='uniform'] - The slip: uniform, or the Tsunami Recipe's levels
 *   (`TSUNAMI_RECIPE`) where its mean is at most `maxMean`
 * @returns {{subfaults: Object[], patches: number, length: number, width: number, slip: number, recipe: boolean,
 *   slipRange: [number, number], anchor: [number, number], topDepth: number}} `slip` the mean; `recipe` whether
 *   its levels were laid (then `subfaults` are the patches' strips)
 */
export function slabRupture(
    ev,
    slab,
    {
        mu = 4e10,
        minTop = 5,
        maxDepth = 55,
        patchKm = 50,
        rake = 90,
        searchKm = 600,
        walkDepth = 20,
        length,
        slip = 'uniform',
    } = {}
) {
    if (slip !== 'uniform' && slip !== 'herp2017') throw new Error(`slip: 'uniform' or 'herp2017', not ${slip}`);
    const size = interfaceSize(ev.mw);
    if (length > 0) size.length = length;
    // The slab's `walkDepth` contour leads along the strike (continuous, unlike its ragged top)
    const anchor = nearestAtDepth(slab, ev.lon, ev.lat, walkDepth, searchKm, 3);
    if (!anchor) throw new Error(`no slab at ${walkDepth} km within ${searchKm} km of ${ev.lon}, ${ev.lat}`);
    const nAlong = Math.max(1, Math.round(size.length / patchKm));
    const step = size.length / nAlong;

    // Points of the contour every 10 km both ways from the anchor, as far as the columns may need (the slab ends:
    // fewer), each walked up the dip: the slab's top, measured along
    const SUB = 10;
    const reach = size.length * 0.75 + 250;
    const contour = [[anchor[0], anchor[1], 0]];
    for (const dir of [1, -1]) {
        let [lon, lat] = anchor;
        let s = 0;
        for (let guard = 0; s < reach && guard < (3 * reach) / SUB + 10; guard++) {
            const here = slabAt(slab, lon, lat);
            if (!here) break;
            const next = destination(lon, lat, here.strike + (dir > 0 ? 0 : 180), SUB);
            const snapped = nearestAtDepth(slab, next[0], next[1], walkDepth, 2 * SUB, 2.5);
            if (!snapped) break;
            const moved = distanceKm(lon, lat, snapped[0], snapped[1]);
            if (moved < 1) break; // the contour ends here
            s += moved;
            [lon, lat] = snapped;
            contour.push([lon, lat, dir * s]);
        }
    }
    contour.sort((a, b) => a[2] - b[2]);
    const tops = contour.map(([lon, lat]) => walkUp(slab, lon, lat, minTop));
    const arc = [0];
    for (let i = 1; i < tops.length; i++)
        arc.push(arc[i - 1] + distanceKm(tops[i - 1][0], tops[i - 1][1], tops[i][0], tops[i][1]));
    const a0 = arc[contour.findIndex((c) => c[2] === 0)];

    // The columns' tops: `step` apart along that top, centred on the anchor's (past the slab's ends: fewer)
    const columnTops = [];
    for (let k = 0; k < nAlong; k++) {
        const a = a0 + (k - (nAlong - 1) / 2) * step;
        if (a < arc[0] || a > arc.at(-1)) continue;
        let i = 1;
        while (i < arc.length - 1 && arc[i] < a) i++;
        const t = Math.min(1, Math.max(0, (a - arc[i - 1]) / Math.max(arc[i] - arc[i - 1], 1e-9)));
        let lon0 = tops[i - 1][0],
            lon1 = tops[i][0];
        if (lon1 - lon0 > 180) lon1 -= 360;
        if (lon1 - lon0 < -180) lon1 += 360;
        let lon = lon0 + t * (lon1 - lon0);
        lon -= 360 * Math.round(lon / 360);
        const lat = tops[i - 1][1] + t * (tops[i][1] - tops[i - 1][1]);
        // Between two points of the top, back up to it (a curved trench); off the slab, the nearer of the two
        columnTops.push(slabAt(slab, lon, lat) ? walkUp(slab, lon, lat, minTop) : t < 0.5 ? tops[i - 1] : tops[i]);
    }

    // Down the dip from each top: rows of patches until the width or the depth runs out
    const columns = [];
    let rows = 0;
    const nDown = Math.max(1, Math.round(size.width / patchKm));
    const dw = size.width / nDown;
    let shallowest = Infinity;
    for (const top of columnTops) {
        let [lon, lat, depth] = top;
        shallowest = Math.min(shallowest, depth);
        let inPlane = 0,
            r = 0;
        const centres = [];
        while (r < nDown) {
            const here = slabAt(slab, lon, lat);
            if (!here || here.depth > maxDepth) break;
            const next = destination(lon, lat, here.strike + 90, 2);
            const below = slabAt(slab, next[0], next[1]);
            if (!below) break;
            inPlane += Math.hypot(2, below.depth - depth);
            [lon, lat, depth] = [next[0], next[1], below.depth];
            if (inPlane >= (r + 0.5) * dw) {
                centres.push({
                    lon,
                    lat,
                    depth,
                    dip: below.dip,
                    strike: below.strike,
                    rake,
                    slip: 0,
                    length: step,
                    width: dw,
                });
                r++;
            }
        }
        rows = Math.max(rows, centres.length);
        if (centres.length) columns.push(centres);
    }
    const patches = columns.reduce((n, c) => n + c.length, 0);
    if (!patches) throw new Error(`no rupture laid for ${ev.lon}, ${ev.lat}`);
    // The moment shared over the patches laid; the recipe's levels where their mean allows
    const mean = momentOf(ev.mw) / (mu * patches * step * dw * 1e6);
    for (const column of columns) for (const f of column) f.slip = mean;
    const recipe = slip === 'herp2017' && mean <= TSUNAMI_RECIPE.maxMean;
    const subfaults = recipe ? recipeSlip(columns) : columns.flat();
    const slips = subfaults.map((f) => f.slip);
    return {
        subfaults,
        patches,
        length: columnTops.length * step,
        width: rows * dw,
        slip: mean,
        recipe,
        slipRange: [Math.min(...slips), Math.max(...slips)],
        anchor,
        topDepth: shallowest,
    };
}
