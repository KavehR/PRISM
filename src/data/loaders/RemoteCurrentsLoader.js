/**
 * RemoteCurrentsLoader.js - Currents (paired u, v components) read from a
 * gridded data service (ERDDAP griddap, OPeNDAP/DAP2) as a vector-field
 * grid: speed and compass direction (flow-to, degrees) per cell and frame,
 * rows south → north, and the whole water column when the request picks
 * depth levels. The request is plain data: a dataset keeps it, so a saved
 * project reads the currents again.
 */
import { ERDDAPStreamLoader, runWithConcurrency } from './ERDDAPStreamLoader.js';
import { OPeNDAPStreamLoader } from './OPeNDAPStreamLoader.js';
import { cfUnpack, sceneLongitudes } from '../cf.js';

const NO_DATA = -9999; // a vector-field grid's no-data speed
const CONCURRENCY = 3;

/**
 * @param {Object} request
 * @param {'erddap'|'opendap'} request.loader
 * @param {string} request.serverUrl
 * @param {string} request.datasetId
 * @param {string[]} request.variables - [u, v]
 * @param {{iso: string, ms: number}[]} request.times - One frame each
 * @param {{min: number, max: number}} request.lat
 * @param {{min: number, max: number}} request.lon
 * @param {{lat: number, lon: number, depth?: number}} request.strides
 * @param {{lat: number|null, lon: number|null}} [request.spacing] - Degrees per axis value (size check)
 * @param {boolean} [request.latAscending=true] - Server storage order (the URL's bracket order)
 * @param {boolean} [request.lonAscending=true]
 * @param {Record<string, string>} [request.axes] - The dataset's axis variable per kind
 * @param {number|null} [request.surfaceDepth] - Depth level of a surface stream (null: no depth axis)
 * @param {{values: number[], indices: number[], ascending: boolean}} [request.column] - Depth levels of a 3-D stream
 * @param {{timeEpochMs: number, timeUnitMs: number}} [request.timeAxis] - DAP time anchor
 * @param {Object} [request.cf] - Packed values (cf.cfUnpack)
 * @param {{signal?: AbortSignal, onFrame?: (done: number, total: number) => void,
 *   concurrency?: number, loaderOptions?: Object}} [opts] - loaderOptions: e.g. auth headers (never saved)
 * @returns {Promise<{meta: Object, speed: Float32Array, direction: Float32Array,
 *   speed3D?: Float32Array, direction3D?: Float32Array}>}
 */
export async function fetchRemoteCurrents(request, { signal, onFrame, concurrency = CONCURRENCY, loaderOptions } = {}) {
    const Loader = request.loader === 'opendap' ? OPeNDAPStreamLoader : ERDDAPStreamLoader;
    const loader = new Loader({
        ...loaderOptions,
        ...(request.timeAxis && { timeAxis: request.timeAxis }),
        ...(request.axes && { axes: request.axes }),
    });
    signal?.addEventListener('abort', () => loader.abort(), { once: true });
    const column = request.column;
    const strides = request.strides || {};
    let done = 0;
    const tasks = request.times.map((tf) => async () => {
        let frame = null;
        const args = {
            serverUrl: request.serverUrl,
            datasetId: request.datasetId,
            variables: request.variables,
            timeISO: tf.iso,
            latMin: request.lat.min,
            latMax: request.lat.max,
            lonMin: request.lon.min,
            lonMax: request.lon.max,
            latStride: strides.lat,
            lonStride: strides.lon,
            latSpacing: request.spacing?.lat,
            lonSpacing: request.spacing?.lon,
            latAscending: request.latAscending !== false,
            lonAscending: request.lonAscending !== false,
            onFrameReady: (parsed) => {
                frame = { ...parsed, timeMs: tf.ms };
            },
        };
        if (column) {
            await loader.streamCurrentsVolume({
                ...args,
                depthValues: column.values,
                depthIndices: column.indices,
                depthStride: Math.max(1, strides.depth || 1),
                depthAscending: column.ascending !== false,
            });
        } else {
            await loader.streamCurrentsSurface({ ...args, surfaceDepth: request.surfaceDepth ?? null });
        }
        onFrame?.(++done, request.times.length);
        return frame;
    });
    const results = await runWithConcurrency(tasks, concurrency, loader._ensureController().signal);
    if (signal?.aborted) throw new DOMException('Currents fetch aborted', 'AbortError');
    const frames = [];
    for (const r of results) {
        if (!r) continue;
        if (r.error) throw r.error;
        frames.push(r);
    }
    if (!frames.length) throw new DOMException('No currents frames', 'AbortError');
    frames.sort((a, b) => (a.timeMs || 0) - (b.timeMs || 0));
    return currentsFromFrames(frames, request);
}

/**
 * Frames of paired u, v (server order, `{u, v, lats, lons, nLat, nLon,
 * timeMs}`, plus `depths`, `nDepth` for a column) as a vector-field grid:
 * speed |(u, v)|, direction atan2(u, v) in compass degrees, missing cells
 * (NaN, or packed fill: cf) no-data, rows south first and columns west first
 * whatever order the latitudes and longitudes came in. A column keeps its
 * surface slice for the arrows and the whole column for particles and smoke.
 * @param {Object[]} frames - Time order (their u, v unpacked in place)
 * @param {{cf?: Object}} [opts] - Packed values (cf.cfUnpack)
 */
export function currentsFromFrames(frames, { cf } = {}) {
    const f0 = frames[0];
    const { nLat, nLon, lats, lons } = f0;
    const northFirst = nLat > 1 && lats[0] > lats[nLat - 1];
    const eastFirst = nLon > 1 && lons[0] > lons[nLon - 1];
    const nDepth = Array.isArray(f0.depths) && f0.nDepth > 1 ? f0.nDepth : 1;
    const slice = nLat * nLon;
    const volume = nDepth * slice;
    const steps = frames.length;
    const speed = new Float32Array(steps * slice);
    const direction = new Float32Array(steps * slice);
    const speed3D = nDepth > 1 ? new Float32Array(steps * volume) : null;
    const direction3D = nDepth > 1 ? new Float32Array(steps * volume) : null;
    let maxSpeed = 0;

    for (let f = 0; f < steps; f++) {
        const { u, v } = frames[f];
        if (cf) {
            cfUnpack(u, cf);
            cfUnpack(v, cf);
        }
        for (let z = 0; z < nDepth; z++) {
            for (let r = 0; r < nLat; r++) {
                const srcRow = northFirst ? nLat - 1 - r : r;
                for (let c = 0; c < nLon; c++) {
                    const src = z * slice + srcRow * nLon + (eastFirst ? nLon - 1 - c : c);
                    const uu = u[src];
                    const vv = v[src];
                    let spd = NO_DATA;
                    let dir = 0;
                    if (Number.isFinite(uu) && Number.isFinite(vv)) {
                        spd = Math.hypot(uu, vv);
                        dir = (Math.atan2(uu, vv) * 180) / Math.PI;
                        if (dir < 0) dir += 360;
                        if (spd > maxSpeed) maxSpeed = spd;
                    }
                    const cell = r * nLon + c;
                    if (speed3D) {
                        speed3D[f * volume + z * slice + cell] = spd;
                        direction3D[f * volume + z * slice + cell] = dir;
                    }
                    if (z === 0) {
                        speed[f * slice + cell] = spd;
                        direction[f * slice + cell] = dir;
                    }
                }
            }
        }
    }

    const firstMs = frames[0].timeMs;
    const lastMs = frames[steps - 1].timeMs;
    // Basic ISO 8601, as IHO files write it: 20250601T000000Z
    const compact = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    // An axis running 0–360: a window east of 180 sits west of Greenwich
    const [west, east] = sceneLongitudes(Math.min(lons[0], lons[nLon - 1]), Math.max(lons[0], lons[nLon - 1]));
    const meta = {
        grid: { nLon, nLat, nDepth },
        time: {
            steps,
            first: compact(firstMs),
            last: compact(lastMs),
            intervalSeconds: steps > 1 ? Math.max(1, Math.round((lastMs - firstMs) / 1000 / (steps - 1))) : 3600,
        },
        // Cell centres, as the arrows place them
        bounds: {
            west,
            east,
            south: Math.min(lats[0], lats[nLat - 1]),
            north: Math.max(lats[0], lats[nLat - 1]),
        },
        speed: { max: maxSpeed || 1 },
        // The arrows also skip the exact u = v = 0 below the seabed (1e-4 m/s floor)
        noDataValue: NO_DATA,
        ...(speed3D && { depths: [...f0.depths] }),
    };
    return { meta, speed, direction, ...(speed3D && { speed3D, direction3D }) };
}
