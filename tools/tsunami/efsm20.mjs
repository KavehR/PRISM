/**
 * efsm20.mjs — Earthquake ruptures on the crustal faults of the European
 * Fault-Source Model 2020 (C6 World Tsunami Risk, phase 3): Basili, R., et al.,
 * 2024, "The European Fault-Source Model 2020 (EFSM20): geologic input data
 * for the European Seismic Hazard Model 2020", Nat. Hazards Earth Syst. Sci.
 * 24, 3945–3976, doi:10.5194/nhess-24-3945-2024; data doi:10.13127/efsm20
 * (CC BY 4.0). Each fault: its top trace (layer efsm20_cf_top, GeoJSON),
 * strike, dip, rake, depth range, width and rigidity.
 *
 * A rupture of a given magnitude follows the scaling the fault names
 * (Leonard, M., 2014, "Self-consistent earthquake fault-scaling relations:
 * update and extension to stable continental strike-slip faults", Bull.
 * Seism. Soc. Am. 104(6), 2953–2965; interplate: log A = Mw − 4.00 dip-slip,
 * Mw − 3.99 strike-slip, A in km²; width log W = (Mw − 3.63) / 2.5 dip-slip,
 * (Mw − 3.88) / 2.5 strike-slip, Mammarella et al. 2024 Table 1, as in
 * OpenQuake's leonard2014 module), its width held to the fault's, its length
 * to the trace's; centred on the trace's point nearest the epicentre; slip
 * from the moment, M0 = μ A D.
 *
 * @license MIT
 */
import fs from 'node:fs';
import { centredFault } from './rectangles.mjs';
import { destination, distanceKm, momentOf } from './slab2.mjs';

const DEG = Math.PI / 180;

/** Initial azimuth from one point to another, degrees. */
function azimuth(lon1, lat1, lon2, lat2) {
    const p1 = lat1 * DEG,
        p2 = lat2 * DEG,
        dl = (lon2 - lon1) * DEG;
    const y = Math.sin(dl) * Math.cos(p2);
    const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return (((Math.atan2(y, x) / DEG) % 360) + 360) % 360;
}

/** Smallest angle between two azimuths, degrees. */
function angleBetween(a, b) {
    const d = Math.abs((((a - b) % 360) + 360) % 360);
    return Math.min(d, 360 - d);
}

/**
 * The crustal faults of an efsm20_cf_top GeoJSON file.
 * @param {string} file
 * @returns {Object[]} {id, source, trace: [lon, lat][] (oriented along the strike: the fault dips to its right),
 *   strike, dip, rake, top, bottom (km), width (km), mu (Pa), scaling, mwMax}
 */
export function loadFaults(file) {
    return JSON.parse(fs.readFileSync(file, 'utf8')).features.map((f) => {
        const p = f.properties;
        let trace = f.geometry.coordinates.map(([lon, lat]) => [lon, lat]);
        // The trace's direction against the fault's strike (Aki & Richards: dipping to its right)
        const [a, b] = [trace[0], trace[trace.length - 1]];
        if (angleBetween(azimuth(a[0], a[1], b[0], b[1]), p.strikeavg) > 90) trace = trace.reverse();
        return {
            id: p.idfs,
            source: p.idsource,
            trace,
            strike: p.strikeavg,
            dip: p.dipavg,
            rake: p.rakeavg,
            top: p.mindepth,
            bottom: p.maxdepth,
            width: p.widthavg,
            mu: p.mu * 1e9,
            scaling: p.fslname,
            mwMax: p.mwmaxavg,
        };
    });
}

/** Strike-slip by rake (OpenQuake's convention: within 45° of 0 or 180). */
function isStrikeSlip(rake) {
    return (rake >= -45 && rake <= 45) || rake >= 135 || rake <= -135;
}

/**
 * Leonard (2014) interplate rupture area and width.
 * @returns {{area: number, width: number}} km², km
 */
export function leonardInterplate(mw, rake) {
    const ss = isStrikeSlip(rake);
    return { area: 10 ** (mw - (ss ? 3.99 : 4.0)), width: 10 ** ((mw - (ss ? 3.88 : 3.63)) / 2.5) };
}

/** The trace's length, km, and its points' distances along it. */
function measure(trace) {
    const at = [0];
    for (let k = 1; k < trace.length; k++) at.push(at[k - 1] + distanceKm(...trace[k - 1], ...trace[k]));
    return at;
}

/** The point `s` km along the trace, and the azimuth of its segment there. */
function along(trace, at, s) {
    let k = 0;
    while (k < trace.length - 2 && at[k + 1] < s) k++;
    const seg = at[k + 1] - at[k];
    const t = seg > 0 ? Math.min(1, Math.max(0, (s - at[k]) / seg)) : 0;
    const [a, b] = [trace[k], trace[k + 1]];
    const az = azimuth(a[0], a[1], b[0], b[1]);
    return { point: destination(a[0], a[1], az, t * seg), azimuth: az };
}

/**
 * The fault nearest a point (its top trace's nearest point), among `faults`.
 * @returns {{fault: Object, km: number, s: number}} The fault, its distance, and how far along its trace the nearest point is
 */
export function nearestFault(faults, lon, lat) {
    let best = null;
    for (const fault of faults) {
        const at = measure(fault.trace);
        const n = Math.max(2, Math.ceil(at[at.length - 1]));
        for (let q = 0; q <= n; q++) {
            const s = (q / n) * at[at.length - 1];
            const { point } = along(fault.trace, at, s);
            const km = distanceKm(lon, lat, ...point);
            if (!best || km < best.km) best = { fault, km, s };
        }
    }
    return best;
}

/**
 * A rupture on one fault: pieces of at most `pieceKm` along its trace.
 * @param {{mw: number, lon: number, lat: number}} ev - Magnitude and epicentre
 * @param {Object} fault - loadFaults() entry
 * @param {Object} [o]
 * @param {number} [o.pieceKm=10]
 * @returns {{subfaults: Object[], length: number, width: number, slip: number, capped: boolean, nearestKm: number}}
 *   `capped`: the scaled length was longer than the fault (the slip makes up the moment)
 */
export function faultRupture(ev, fault, { pieceKm = 10 } = {}) {
    if (fault.scaling !== 'Leonard2014_Interplate')
        throw new Error(`${fault.id}: scaling ${fault.scaling} not implemented`);
    const at = measure(fault.trace);
    const total = at[at.length - 1];
    const size = leonardInterplate(ev.mw, fault.rake);
    const width = Math.min(size.width, fault.width);
    const wanted = size.area / width;
    const length = Math.min(wanted, total);
    // Centred on the trace's point nearest the epicentre, kept on the trace
    const { km, s } = nearestFault([fault], ev.lon, ev.lat);
    const s0 = Math.min(Math.max(s - length / 2, 0), total - length);
    const n = Math.max(1, Math.ceil(length / pieceKm));
    const piece = length / n;
    const slip = momentOf(ev.mw) / (fault.mu * length * width * 1e6);
    const subfaults = [];
    for (let k = 0; k < n; k++) {
        const { point, azimuth: strike } = along(fault.trace, at, s0 + (k + 0.5) * piece);
        subfaults.push(
            centredFault({
                lon: point[0],
                lat: point[1],
                at: 'top-centre',
                depth: fault.top,
                depthAt: 'top',
                strike,
                dip: fault.dip,
                rake: fault.rake,
                length: piece,
                width,
                slip,
            })
        );
    }
    return { subfaults, length, width, slip, capped: wanted > total + 1e-6, nearestKm: km };
}
