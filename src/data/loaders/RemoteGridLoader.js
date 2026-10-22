/**
 * RemoteGridLoader.js - A 2-D grid read from a gridded data service
 * (ERDDAP griddap, OPeNDAP/DAP2): one surface per time frame, returned as
 * a 2-D field grid (rows south → north, columns west → east, CF-unpacked,
 * missing cells NaN). The request is plain data: the dataset keeps it, so
 * a saved project can read the grid again.
 */
import { ERDDAPStreamLoader, runWithConcurrency } from './ERDDAPStreamLoader.js';
import { OPeNDAPStreamLoader } from './OPeNDAPStreamLoader.js';
import { cfUnpack, sceneLongitudes } from '../cf.js';

const CONCURRENCY = 3;

/**
 * @param {Object} request
 * @param {'erddap'|'opendap'} request.loader
 * @param {string} request.serverUrl
 * @param {string} request.datasetId
 * @param {string} request.variable
 * @param {(string|null)[]} request.times - ISO time per frame (null: no time axis)
 * @param {{min: number, max: number}} request.lat
 * @param {{min: number, max: number}} request.lon
 * @param {{lat: number, lon: number}} request.strides
 * @param {{lat: number|null, lon: number|null}} [request.spacing] - Degrees per axis value (size check)
 * @param {boolean} [request.latAscending=true] - Server storage order
 * @param {boolean} [request.lonAscending=true]
 * @param {Record<string, string>} [request.axes] - The dataset's axis variable per kind
 * @param {{timeEpochMs: number, timeUnitMs: number}} [request.timeAxis] - DAP time anchor
 * @param {Object} [request.cf] - Packed values (DAP2; cf.cfUnpack)
 * @param {{signal?: AbortSignal, onFrame?: (done: number, total: number) => void}} [opts]
 * @returns {Promise<{meta: Object, data: Float32Array}>} meta: {grid, bounds, time?}
 */
export async function fetchRemoteGrid(request, { signal, onFrame } = {}) {
    const Loader = request.loader === 'opendap' ? OPeNDAPStreamLoader : ERDDAPStreamLoader;
    const loader = new Loader({
        ...(request.timeAxis && { timeAxis: request.timeAxis }),
        ...(request.axes && { axes: request.axes }),
    });
    signal?.addEventListener('abort', () => loader.abort(), { once: true });
    let done = 0;
    const tasks = request.times.map((timeISO) => async () => {
        const surface = await loader.fetchSurface({
            serverUrl: request.serverUrl,
            datasetId: request.datasetId,
            variable: request.variable,
            timeISO,
            latMin: request.lat.min,
            latMax: request.lat.max,
            lonMin: request.lon.min,
            lonMax: request.lon.max,
            latStride: request.strides.lat,
            lonStride: request.strides.lon,
            latSpacing: request.spacing?.lat,
            lonSpacing: request.spacing?.lon,
            latAscending: request.latAscending !== false,
            lonAscending: request.lonAscending !== false,
        });
        onFrame?.(++done, request.times.length);
        return surface;
    });
    const results = await runWithConcurrency(tasks, CONCURRENCY, signal);
    if (signal?.aborted) throw new DOMException('Grid fetch aborted', 'AbortError');
    for (const r of results) if (!r || r.error) throw r?.error || new Error('Grid frame missing');
    const times = request.times.map((t) => (t ? Date.parse(t) : NaN));
    return surfaceGrid(results, times, request.cf);
}

/**
 * Surfaces of one grid (same lats/lons) as a 2-D field grid: frames one after
 * another; frame times when there are several.
 * @param {Object[]} frames
 * @param {number[]} times
 * @param {Object} [cf] - Packed values (cf.cfUnpack)
 */
export function surfaceGrid(frames, times, cf) {
    const { lats, lons, nLat, nLon } = frames[0];
    const flipLat = lats[0] > lats[nLat - 1];
    const flipLon = lons[0] > lons[nLon - 1];
    const frameSize = nLat * nLon;
    const data = new Float32Array(frameSize * frames.length);
    frames.forEach((f, k) => {
        if (cf) cfUnpack(f.values, cf);
        for (let r = 0; r < nLat; r++) {
            const row = flipLat ? nLat - 1 - r : r;
            for (let c = 0; c < nLon; c++) {
                const col = flipLon ? nLon - 1 - c : c;
                data[k * frameSize + row * nLon + col] = f.values[r * nLon + c];
            }
        }
    });
    const [south, north] = cellEdges(lats);
    // An axis running 0–360: a window east of 180 sits west of Greenwich
    const shift = sceneLongitudes(lons[0], lons[nLon - 1])[0] - lons[0];
    const [west, east] = cellEdges(lons).map((x) => x + shift);
    const timed = frames.length > 1 && times.every(Number.isFinite);
    return {
        meta: {
            grid: { nLon, nLat },
            bounds: { west, east, south, north },
            ...(timed && { time: { steps: frames.length, times } }),
        },
        data,
    };
}

/** Outer edges of cells centred on the axis values. */
export function cellEdges(axis) {
    const lo = Math.min(axis[0], axis[axis.length - 1]);
    const hi = Math.max(axis[0], axis[axis.length - 1]);
    const half = axis.length > 1 ? (hi - lo) / (axis.length - 1) / 2 : 0.05;
    return [lo - half, hi + half];
}
