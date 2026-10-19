/**
 * RemoteVolumeLoader.js - A 3-D volume read from a gridded data service
 * (ERDDAP griddap, OPeNDAP/DAP2): one volume per time frame, unpacked (CF),
 * as texels over the request's value range (missing cells transparent, see
 * volumeTexels.js), rows north first, columns west first and levels top
 * first (the volume texture's order), whatever order the service stores them
 * in. The request is plain data: the dataset keeps it, so a saved project
 * can read the volume again.
 */
import { ERDDAPStreamLoader, runWithConcurrency } from './ERDDAPStreamLoader.js';
import { OPeNDAPStreamLoader } from './OPeNDAPStreamLoader.js';
import { cfUnpack } from '../cf.js';
import { texelOf } from '../../utils/volumeTexels.js';

const CONCURRENCY = 3;

/**
 * @param {Object} request
 * @param {'erddap'|'opendap'} request.loader
 * @param {string} request.serverUrl
 * @param {string} request.datasetId
 * @param {string} request.variable
 * @param {string[]} request.times - ISO time per frame
 * @param {number[]} request.depthValues - The service's depth axis
 * @param {number[]} request.depthIndices - The levels read (indices into depthValues)
 * @param {number} request.depthStride
 * @param {{min: number, max: number}} request.lat
 * @param {{min: number, max: number}} request.lon
 * @param {{lat: number, lon: number}} request.strides
 * @param {{lat: number|null, lon: number|null}} [request.spacing] - Degrees per axis value (size check)
 * @param {{lat: boolean, lon: boolean, depth: boolean}} request.ascending - Server storage order
 * @param {{min: number, max: number}} request.range - Values scaled to 0..1
 * @param {Object} [request.cf] - Packed values (DAP2; cf.cfUnpack)
 * @param {Record<string, string>} [request.axes] - The dataset's axis variable per kind
 * @param {'up'|'down'} [request.positive='down'] - Which way the depth axis's values grow
 * @param {{timeEpochMs: number, timeUnitMs: number}} [request.timeAxis] - DAP time anchor
 * @param {Object} [opts]
 * @param {AbortSignal} [opts.signal]
 * @param {Object} [opts.loaderOptions] - e.g. authHeaders (never saved with the request)
 * @param {number} [opts.concurrency]
 * @param {(frame: number, done: number, total: number, message: string) => void} [opts.onProgress]
 * @param {(done: number, total: number) => void} [opts.onFrame]
 * @returns {Promise<{frames: {data: Float32Array, timeMs: number}[], nLon: number, nLat: number,
 *   nDepth: number, depths: number[]}>} Frames in time order; depths top first
 */
export async function fetchRemoteVolume(request, { signal, loaderOptions, concurrency, onProgress, onFrame } = {}) {
    const Loader = request.loader === 'opendap' ? OPeNDAPStreamLoader : ERDDAPStreamLoader;
    const loader = new Loader({
        ...loaderOptions,
        ...(request.timeAxis && { timeAxis: request.timeAxis }),
        ...(request.axes && { axes: request.axes }),
    });
    signal?.addEventListener('abort', () => loader.abort(), { once: true });
    const { min, max } = request.range;
    const span = max - min > 1e-9 ? max - min : 1;
    let done = 0;
    const tasks = request.times.map((timeISO, f) => async () => {
        let frame = null;
        await loader.stream({
            serverUrl: request.serverUrl,
            datasetId: request.datasetId,
            variable: request.variable,
            timeISO,
            depthValues: request.depthValues,
            depthIndices: request.depthIndices,
            depthStride: request.depthStride,
            latMin: request.lat.min,
            latMax: request.lat.max,
            lonMin: request.lon.min,
            lonMax: request.lon.max,
            latStride: request.strides.lat,
            lonStride: request.strides.lon,
            latSpacing: request.spacing?.lat,
            lonSpacing: request.spacing?.lon,
            latAscending: request.ascending.lat,
            lonAscending: request.ascending.lon,
            depthAscending: request.ascending.depth,
            onVolumeReady: (values, info) => {
                if (request.cf) cfUnpack(values, request.cf);
                frame = { data: scaleVolume(values, info, min, span, request.positive), info, timeMs: Date.parse(timeISO) };
            },
            onProgress: (d, total, message) => onProgress?.(f, d, total, message),
        });
        onFrame?.(++done, request.times.length);
        return frame;
    });
    // The loader's shared controller lets a cancel stop tasks not yet started
    const results = await runWithConcurrency(tasks, concurrency || CONCURRENCY, loader._ensureController().signal);
    if (signal?.aborted) throw new DOMException('Volume fetch aborted', 'AbortError');
    const frames = [];
    for (const r of results) {
        if (r?.error) throw r.error;
        if (r) frames.push(r);
    }
    if (!frames.length) throw new DOMException('Volume fetch aborted', 'AbortError');
    frames.sort((a, b) => (a.timeMs || 0) - (b.timeMs || 0));
    const { nLon, nLat, nDepth, depths } = frames[0].info;
    const topFirst = bottomFirst(depths, request.positive) ? [...depths].reverse() : depths;
    return { frames: frames.map(({ data, timeMs }) => ({ data, timeMs })), nLon, nLat, nDepth, depths: topFirst };
}

/** Whether levels come deepest first: values growing the other way than `positive` says down is */
function bottomFirst(depths, positive) {
    const n = depths?.length || 0;
    if (n < 2) return false;
    return positive === 'up' ? depths[0] < depths[n - 1] : depths[0] > depths[n - 1];
}

/**
 * Volume values as texels over [lo, lo + span] (volumeTexels.js: NaN = no
 * data): rows north first, columns west first, levels top first, flipped
 * from the order of the latitudes, longitudes and depths the service returned.
 * @param {Float32Array} values - Server order, `[z * nLat * nLon + y * nLon + x]`
 * @param {{nLon: number, nLat: number, nDepth: number, lats?: number[], lons?: number[], depths?: number[]}} info
 * @param {number} lo
 * @param {number} span
 * @param {'up'|'down'} [positive='down'] - Which way the depth axis's values grow
 */
export function scaleVolume(values, { nLon, nLat, nDepth, lats, lons, depths }, lo, span, positive = 'down') {
    const out = new Float32Array(nLon * nLat * nDepth);
    const slice = nLon * nLat;
    const southFirst = nLat > 1 && lats[0] < lats[nLat - 1];
    const eastFirst = nLon > 1 && lons[0] > lons[nLon - 1];
    const deepFirst = bottomFirst(depths, positive);
    for (let z = 0; z < nDepth; z++) {
        const srcZ = deepFirst ? nDepth - 1 - z : z;
        for (let row = 0; row < nLat; row++) {
            const src = srcZ * slice + (southFirst ? nLat - 1 - row : row) * nLon;
            const dst = z * slice + row * nLon;
            for (let col = 0; col < nLon; col++) out[dst + col] = texelOf(values[src + (eastFirst ? nLon - 1 - col : col)], lo, span);
        }
    }
    return out;
}
