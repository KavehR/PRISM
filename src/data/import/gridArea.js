/**
 * gridArea.js - What the gridded imports share (NetCDF, GeoTIFF): the step
 * that keeps a frame within the budget, a longitude axis as the scene runs
 * it (−180..180), the nodes nearest an area's edges, columns read in runs,
 * and how a size and an area read.
 *
 * @license MIT
 */

/** Bytes of a value as a Float32 texel */
export const TEXEL_BYTES = 4;

/** The smallest step along latitude and longitude that keeps a frame within the budget */
export function frameStep(nLat, nLon, levels, budget) {
    const bytes = (step) => Math.ceil(nLat / step) * Math.ceil(nLon / step) * levels * TEXEL_BYTES;
    let step = 1;
    while (bytes(step) > budget && step < Math.max(nLat, nLon)) step++;
    return step;
}

export function bytesText(bytes) {
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

const degrees = (v) => `${+Math.abs(v).toFixed(2)}°`;

/** An area as read: "31°N–33°N 4°W–2°W" */
export function areaText({ west, east, south, north }) {
    const lat = (v) => degrees(v) + (v < 0 ? 'S' : 'N');
    const lon = (v) => degrees(v) + (v < 0 ? 'W' : 'E');
    return `${lat(south)}–${lat(north)} ${lon(west)}–${lon(east)}`;
}

/** Position of the value nearest `x` (the first of equals) */
export function nearest(values, x) {
    let best = 0;
    for (let i = 1; i < values.length; i++) if (Math.abs(values[i] - x) < Math.abs(values[best] - x)) best = i;
    return best;
}

/** Positions of the values nearest `a` and `b`, the lower first */
export function between(values, a, b) {
    const i = nearest(values, a);
    const j = nearest(values, b);
    return i <= j ? [i, j] : [j, i];
}

/**
 * A longitude axis as the scene runs it, −180..180: its file indices west
 * to east and their longitudes. East of 180° moves 360° west; a global axis
 * on 0–360 turns at 180°; null for one crossing 180° without going round
 * the world (it cannot be placed in one piece).
 * @param {Float64Array|number[]} all - The axis values, in file order
 * @returns {{order: number[], values: number[]}|null}
 */
export function sceneAxis(all) {
    let min = Infinity;
    let max = -Infinity;
    for (const l of all) {
        if (l < min) min = l;
        if (l > max) max = l;
    }
    let scene = (l) => l;
    if (min >= 180) scene = (l) => l - 360;
    else if (max > 180) {
        const n = all.length;
        const edgeToEdge = n > 1 ? (Math.abs(all[n - 1] - all[0]) * n) / (n - 1) : 0;
        if (edgeToEdge < 359.9) return null;
        scene = (l) => (l > 180 ? l - 360 : l);
    }
    const order = Array.from(all.keys()).sort((a, b) => scene(all[a]) - scene(all[b]));
    return { order, values: order.map((i) => scene(all[i])) };
}

/** Ascending file indices as runs at `step`: {start, count} each */
export function runsOf(sorted, step) {
    const runs = [];
    for (const i of sorted) {
        const last = runs[runs.length - 1];
        if (last && i === last.start + last.count * step) last.count++;
        else runs.push({ start: i, count: 1 });
    }
    return runs;
}
