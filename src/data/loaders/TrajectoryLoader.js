/**
 * TrajectoryLoader.js - The particles of a Lagrangian simulation run as a
 * Zarr store holds them (OceanParcels' output: CF "trajectory" arrays over
 * trajectory × obs, step 0 a particle's release, one record per output
 * interval, NaN once it has none): positions, depths, times, the values it
 * carries (survival, temperature …) and the step it died, read through
 * ZarrReader; and the table of its release points (row i: particle i).
 */
import { ZarrReader } from '../decoders/ZarrReader.js';
import { altitudeMetres, timeUnits, verticalAxis } from '../cf.js';

const SPACING_TOLERANCE_MS = 1000; // records evenly spaced to the second

/**
 * @param {{get: Function, keys?: Function}} store - A Zarr store (ZarrReader.js)
 * @param {Object} [options]
 * @param {{lon?: string, lat?: string, depth?: string, time?: string}} [options.variables] - The
 *   run's own names (default lon, lat, z, time)
 * @param {string[]} [options.fields] - Values the particles carry, read when the store has them
 * @param {{name: string, equals: number}|null} [options.deadWhen] - A particle is dead from the
 *   first step it holds that value (default: alive = 0, when the store has alive)
 * @param {2|3} [options.format] - The store's Zarr format when known
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<Object>} {count, steps, lon, lat, altitude (signed metres, or null), start
 *   (epoch ms of each particle's step 0), stepMs, last (its last step with a position), death
 *   (its first dead step, −1: none), fields {name: values}, attributes, timeRange {min, max}};
 *   values per particle and step at [p × steps + k]
 */
export async function readTrajectories(store, { variables = {}, fields = [], deadWhen, format, signal } = {}) {
    const zr = await ZarrReader.open(store, { format });
    const names = { lon: 'lon', lat: 'lat', depth: 'z', time: 'time', ...variables };
    const lonVar = zr.variable(names.lon);
    if (lonVar?.shape.length !== 2 || !zr.variable(names.lat) || !zr.variable(names.time)) {
        throw new Error('Not particle trajectories: no lon, lat and time over trajectory × obs');
    }
    const [count, steps] = lonVar.shape;
    const read = (name, Out) => zr.read(name, {}, Out, signal);

    const lon = await read(names.lon);
    const lat = await read(names.lat);
    const { start, stepMs } = clock(await read(names.time, Float64Array), zr.variable(names.time), count, steps);

    // Depths as signed metres (up positive), as the vertical rule places them
    let altitude = null;
    const depthVar = zr.variable(names.depth);
    if (depthVar) {
        altitude = await read(names.depth);
        const vertical = verticalAxis(depthVar.attributes, names.depth);
        for (let i = 0; i < altitude.length; i++) altitude[i] = altitudeMetres(altitude[i], vertical);
    }

    const last = new Int32Array(count).fill(-1);
    for (let p = 0; p < count; p++) {
        for (let k = steps - 1; k >= 0; k--) {
            if (Number.isFinite(lon[p * steps + k])) {
                last[p] = k;
                break;
            }
        }
    }

    const death = new Int32Array(count).fill(-1);
    const dead = deadWhen === undefined ? (zr.variable('alive') ? { name: 'alive', equals: 0 } : null) : deadWhen;
    if (dead && zr.variable(dead.name)) {
        const flags = await read(dead.name);
        for (let p = 0; p < count; p++) {
            for (let k = 0; k <= last[p]; k++) {
                if (flags[p * steps + k] === dead.equals) {
                    death[p] = k;
                    break;
                }
            }
        }
    }

    const carried = {};
    for (const name of fields) if (zr.variable(name)) carried[name] = await read(name);

    let min = Infinity;
    let max = -Infinity;
    for (let p = 0; p < count; p++) {
        if (last[p] < 0) continue;
        min = Math.min(min, start[p]);
        max = Math.max(max, start[p] + last[p] * stepMs);
    }
    return {
        count,
        steps,
        lon,
        lat,
        altitude,
        start,
        stepMs,
        last,
        death,
        fields: carried,
        attributes: zr.attributes,
        timeRange: min <= max ? { min, max } : null,
    };
}

/**
 * Each particle's release time (epoch ms) and the run's output interval:
 * records evenly spaced, the same interval for every particle.
 */
function clock(time, variable, count, steps) {
    const units = timeUnits(variable.attributes.units);
    if (!units) throw new Error(`Particle times without readable units (${variable.attributes.units ?? 'none'})`);
    const ms = (v) => units.epochMs + v * units.unitMs;
    const start = new Float64Array(count).fill(NaN);
    let stepMs = NaN;
    for (let p = 0; p < count; p++) {
        const row = p * steps;
        if (!Number.isFinite(time[row])) continue;
        start[p] = ms(time[row]);
        for (let k = 1; k < steps && Number.isFinite(time[row + k]); k++) {
            const dt = (time[row + k] - time[row + k - 1]) * units.unitMs;
            if (Number.isNaN(stepMs)) stepMs = dt;
            else if (Math.abs(dt - stepMs) > SPACING_TOLERANCE_MS) {
                throw new Error('Particle records not evenly spaced in time');
            }
        }
    }
    if (!(stepMs > 0)) throw new Error('Particle times do not run forward');
    return { start, stepMs };
}

/**
 * A release-point table (CSV with a header row; row i: particle i).
 * @param {string} text
 * @returns {Object<string, string>[]} Its rows, by column name
 */
export function readReleaseTable(text) {
    const lines = text.split(/\r?\n/).filter((line) => line.trim());
    const cells = (line) => line.split(',').map((v) => v.trim().replace(/^"(.*)"$/, '$1'));
    const header = cells(lines[0] ?? '');
    return lines.slice(1).map((line) => {
        const values = cells(line);
        return Object.fromEntries(header.map((name, i) => [name, values[i] ?? '']));
    });
}
