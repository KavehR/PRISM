/**
 * OPeNDAPStreamLoader.js — DAP2 streamer (ASCII transport).
 *
 * Drop-in compatible with ERDDAPStreamLoader's method signatures so the
 * RemoteDataPanel's single-loader pipeline can route protocol-specifically
 * without cascading surgery. Duck-typed contract:
 *   fetchCoordinate(server, dataset, dimName) → Array<number|string>
 *   stream({ ... onVolumeReady })             — whole-volume, one GET per frame
 *   streamCurrentsSurface({ ... onFrameReady }) — two vars, single depth
 *   streamCurrentsVolume({ ... onFrameReady })  — two vars, full depth column
 *   fetchSurface({ ... })                     — 2D slice (no depth)
 *   probeMinMax({ ... })                      — coarse extent probe
 *   abort(), _ensureController()
 *
 * Transport: DAP2 `.ascii?…` bracket syntax. Index-form brackets only —
 * value-form with parens (ERDDAP's `(val):stride:(val)` convention) is NOT
 * universal across DAP2 servers (Hyrax rejects it by default). The caller
 * still passes physical bounds (latMin, timeISO, …); we resolve those to
 * indices via fetchCoordinate (each coordinate read once, shared by every
 * loader). The axis variables are the caller's (options.axes) or read once
 * from the dataset's own DDS + DAS by the CF resolver (cf.js).
 *
 * Parsing: ASCII response format, e.g.
 *     Dataset: .../air.mon.mean.nc
 *     air.air[time][lat][lon]
 *     [0][0], 240.5, 241.2, ...
 *     [0][1], 239.8, ...
 *
 *     air.time[time]
 *     15.5
 *
 *     air.lat[lat]
 *     90.0, 87.5, ...
 *
 *     air.lon[lon]
 *     0.0, 2.5, ...
 * Blocks are separated by blank lines; each block's first line names the
 * variable + dim ordering; subsequent lines are comma-separated values.
 *
 * DRY follow-up: ERDDAPStreamLoader's throttle + retry + runWithConcurrency
 * share ~40% of their logic with this loader. Extract a BaseStreamLoader in
 * a follow-up session when a third protocol appears (THREDDS / WMS).
 *
 * @license MIT
 */

import { createLogger } from '../../utils/Logger.js';
import { NETWORK, MAX_RESPONSE_BYTES } from '../../utils/EngineConfig.js';
import { cfUnpack, resolveAxis } from '../cf.js';
import { parseDDS, flattenDDS, splitCoordsAndData } from '../parsers/dap/DDSParser.js';
import { parseDAS } from '../parsers/dap/DASParser.js';

const log = createLogger('OPeNDAPStreamLoader');

const DEFAULT_REQUEST_DELAY_MS = NETWORK.opendap.requestDelayMs;
const DEFAULT_MAX_RETRIES = NETWORK.opendap.maxRetries;
const DEFAULT_BACKOFF_BASE_MS = NETWORK.opendap.backoffBaseMs;

// Single-request size ceiling: MAX_RESPONSE_BYTES, shared with ERDDAP.
// OPeNDAP ASCII payloads are ~4× larger than the equivalent binary, but the
// budget check runs on the caller-estimated cell count × 4 B (binary size),
// so in practice we bail at ~5 MB ASCII which is still generous.

/** Axis kinds a caller may name instead of a variable */
const AXIS_KINDS = ['lat', 'lon', 'depth', 'time'];

/**
 * Coordinate reads shared by every loader (a stream makes several: the
 * panel's, the probe's, the frames'): `${datasetUrl}|${variable}` → Promise
 * of its values. A read that fails is dropped, so the next one asks again.
 */
const COORDINATE_READS = new Map();

/** Statuses tried once more: a server error, a gateway's (the proxy's) error or timeout */
const RETRY_ONCE = new Set([500, 502, 504]);

export class OPeNDAPStreamLoader {
    /**
     * @param {Object} [options]
     * @param {Record<string, string>} [options.axes] - The dataset's axis variable per kind
     *   ('lat' | 'lon' | 'depth' | 'time'); without it read from the dataset's DDS + DAS
     * @param {{timeEpochMs: number, timeUnitMs: number}} [options.timeAxis] - Units of a numeric time axis
     * @param {Object} [options.authHeaders]
     */
    constructor(options = {}) {
        this.requestDelayMs = options.requestDelayMs ?? DEFAULT_REQUEST_DELAY_MS;
        this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
        this.backoffBaseMs = options.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS;
        // CF time units `{timeEpochMs, timeUnitMs}` (DASParser): numeric
        // axis values (e.g. HYCOM's "hours since 2000-01-01") convert to
        // Unix ms by them; without them the times can't be read.
        this._timeAxis = options.timeAxis || null;
        this._axes = options.axes || null;
        /** Extra headers (e.g. Authorization) merged into every fetch. */
        this.authHeaders = options.authHeaders || null;
        this._abortController = null;
        this._readAxes = new Map(); // datasetUrl → Promise of its axes
    }

    /** Update the time-axis anchor after construction (e.g. when the panel
     *  finishes canonical-info enrichment). Stored separately from constructor
     *  so the same loader instance can be reused across operations. */
    setTimeAxis(timeAxis) {
        this._timeAxis = timeAxis || null;
    }

    abort() {
        if (this._abortController) {
            this._abortController.abort();
            this._abortController = null;
        }
    }

    _ensureController() {
        if (!this._abortController || this._abortController.signal.aborted) {
            this._abortController = new AbortController();
        }
        return this._abortController;
    }

    // ─────────────────────────────────────────────────────────────────
    // Coordinate discovery
    // ─────────────────────────────────────────────────────────────────

    /**
     * Fetch a 1D coordinate variable. `dimName` is an axis kind ('depth' /
     * 'lat' / 'lon' / 'time': the dataset's variable for it) or a variable
     * name.
     *
     * @param {string} serverUrl  — ignored (datasetId IS the URL)
     * @param {string} datasetId  — the full dataset URL
     * @param {string} dimName
     * @returns {Promise<Array<number|string>>}
     */
    async fetchCoordinate(serverUrl, datasetId, dimName) {
        const base = String(datasetId || '').replace(/\/$/, '');
        const name = AXIS_KINDS.includes(dimName) ? (await this._axesOf(base))[dimName] : dimName;
        if (!name) throw new Error(`No ${dimName} axis in ${base}`);
        const key = `${base}|${name}`;
        let reading = COORDINATE_READS.get(key);
        if (!reading) {
            // No loader's cancel stops a shared read; each caller stops waiting on its own
            reading = this._fetchTextWithRetry(`${base}.ascii?${encodeURIComponent(name)}`).then((text) => {
                const values = _parseCoordAscii(text, name);
                if (!values.length) throw new Error(`No values for coordinate "${name}" on ${base}`);
                return values;
            });
            COORDINATE_READS.set(key, reading);
            reading.catch(() => COORDINATE_READS.delete(key));
        }
        return _untilAborted(reading, this._abortController?.signal);
    }

    /**
     * The dataset's axis variable per kind: the loader's own when given,
     * else read once from the dataset's DDS + DAS (CF resolver). A DAS
     * also gives the time units a saved request may lack.
     * @param {string} datasetUrl
     * @returns {Promise<Record<string, string>>}
     * @private
     */
    _axesOf(datasetUrl) {
        if (this._axes) return Promise.resolve(this._axes);
        const base = String(datasetUrl || '').replace(/\/$/, '');
        if (!this._readAxes.has(base)) {
            const reading = (async () => {
                const [dds, das] = await Promise.all([
                    this._fetchText(`${base}.dds`),
                    this._fetchText(`${base}.das`).catch((err) => {
                        if (err.name === 'AbortError') throw err;
                        return ''; // names alone, then
                    }),
                ]);
                const { coords } = splitCoordsAndData(flattenDDS(parseDDS(dds)));
                const { axes } = parseDAS(das, Object.keys(coords));
                const t = axes.time;
                if (!this._timeAxis && Number.isFinite(t?.timeEpochMs)) {
                    this._timeAxis = { timeEpochMs: t.timeEpochMs, timeUnitMs: t.timeUnitMs };
                }
                return Object.fromEntries(Object.entries(axes).map(([kind, a]) => [kind, a.name]));
            })();
            reading.catch(() => this._readAxes.delete(base));
            this._readAxes.set(base, reading);
        }
        return this._readAxes.get(base);
    }

    // ─────────────────────────────────────────────────────────────────
    // URL construction — DAP2 index-form brackets
    // ─────────────────────────────────────────────────────────────────

    /**
     * Build an `.ascii?<var>[t:1:t][d:1:d][latS:latStr:latE][lonS:lonStr:lonE]` URL.
     *
     * Resolves physical bounds to indices using the caller-supplied `timeIdx`,
     * `latCoord`, `lonCoord`, and (optionally) `depthIdxStart`/`depthIdxEnd`.
     * Prefer this over the physical-bounds helper when you already know the
     * indices (saves a coord fetch).
     */
    buildSliceUrl({ serverUrl, datasetId, variable, timeIdx, depthIdx,
                    latIdxStart, latIdxEnd, latStride,
                    lonIdxStart, lonIdxEnd, lonStride }) {
        const base = String(datasetId).replace(/\/$/, '');
        const t = `[${timeIdx}:1:${timeIdx}]`;
        const d = `[${depthIdx}:1:${depthIdx}]`;
        const lat = `[${latIdxStart}:${latStride}:${latIdxEnd}]`;
        const lon = `[${lonIdxStart}:${lonStride}:${lonIdxEnd}]`;
        return `${base}.ascii?${encodeURIComponent(variable)}${t}${d}${lat}${lon}`;
    }

    buildSurfaceUrl({ serverUrl, datasetId, variable, timeIdx,
                      latIdxStart, latIdxEnd, latStride,
                      lonIdxStart, lonIdxEnd, lonStride }) {
        const base = String(datasetId).replace(/\/$/, '');
        // A grid without a time axis has no time bracket
        const t = timeIdx == null ? '' : `[${timeIdx}:1:${timeIdx}]`;
        const lat = `[${latIdxStart}:${latStride}:${latIdxEnd}]`;
        const lon = `[${lonIdxStart}:${lonStride}:${lonIdxEnd}]`;
        return `${base}.ascii?${encodeURIComponent(variable)}${t}${lat}${lon}`;
    }

    buildVolumeUrl({ serverUrl, datasetId, variable, timeIdx,
                     depthIdxStart, depthIdxEnd, depthStride,
                     latIdxStart, latIdxEnd, latStride,
                     lonIdxStart, lonIdxEnd, lonStride }) {
        const base = String(datasetId).replace(/\/$/, '');
        const t = `[${timeIdx}:1:${timeIdx}]`;
        const d = `[${depthIdxStart}:${depthStride}:${depthIdxEnd}]`;
        const lat = `[${latIdxStart}:${latStride}:${latIdxEnd}]`;
        const lon = `[${lonIdxStart}:${lonStride}:${lonIdxEnd}]`;
        return `${base}.ascii?${encodeURIComponent(variable)}${t}${d}${lat}${lon}`;
    }

    buildCurrentsSurfaceUrl({ serverUrl, datasetId, variables, timeIdx, depthIdx,
                              latIdxStart, latIdxEnd, latStride,
                              lonIdxStart, lonIdxEnd, lonStride }) {
        const base = String(datasetId).replace(/\/$/, '');
        const t = `[${timeIdx}:1:${timeIdx}]`;
        const d = depthIdx == null ? '' : `[${depthIdx}:1:${depthIdx}]`;
        const lat = `[${latIdxStart}:${latStride}:${latIdxEnd}]`;
        const lon = `[${lonIdxStart}:${lonStride}:${lonIdxEnd}]`;
        const brackets = t + d + lat + lon;
        const q = variables.map((v) => `${encodeURIComponent(v)}${brackets}`).join(',');
        return `${base}.ascii?${q}`;
    }

    buildCurrentsVolumeUrl({ serverUrl, datasetId, variables, timeIdx,
                              depthIdxStart, depthIdxEnd, depthStride,
                              latIdxStart, latIdxEnd, latStride,
                              lonIdxStart, lonIdxEnd, lonStride }) {
        const base = String(datasetId).replace(/\/$/, '');
        const t = `[${timeIdx}:1:${timeIdx}]`;
        const d = `[${depthIdxStart}:${depthStride}:${depthIdxEnd}]`;
        const lat = `[${latIdxStart}:${latStride}:${latIdxEnd}]`;
        const lon = `[${lonIdxStart}:${lonStride}:${lonIdxEnd}]`;
        const brackets = t + d + lat + lon;
        const q = variables.map((v) => `${encodeURIComponent(v)}${brackets}`).join(',');
        return `${base}.ascii?${q}`;
    }

    // ─────────────────────────────────────────────────────────────────
    // Streaming
    // ─────────────────────────────────────────────────────────────────

    /**
     * Stream one time-frame's whole volume in a single GET. Mirrors
     * ERDDAPStreamLoader.stream() — same signature, same onVolumeReady
     * payload shape (`{nLat, nLon, nDepth, lats, lons, depths}` plus a
     * Float32Array of shape `[z * nLat * nLon + y * nLon + x]`).
     */
    async stream({
        serverUrl, datasetId, variable, timeISO,
        depthValues, depthIndices, depthStride = 1,
        latMin, latMax, lonMin, lonMax, latStride, lonStride,
        latAscending = true, lonAscending = true, depthAscending = true,
        onVolumeReady, onProgress,
    }) {
        const ctrl = this._ensureController();
        const signal = ctrl.signal;
        if (!depthIndices?.length) {
            throw new Error('stream(): depthIndices is empty — nothing to fetch');
        }

        const timeIdx = await this._resolveTimeIndex(datasetId, timeISO);
        const latCoord = await this.fetchCoordinate(serverUrl, datasetId, 'lat');
        const lonCoord = await this.fetchCoordinate(serverUrl, datasetId, 'lon');

        const latRange = _indexRangeForPhysical(latCoord, latMin, latMax);
        const lonRange = _indexRangeForPhysical(lonCoord, lonMin, lonMax);
        const dIdxStart = depthIndices[0];
        const dIdxEnd = depthIndices[depthIndices.length - 1];

        // Rough size gate (4 B/cell binary estimate).
        const nDepthExpected = Math.floor((Math.abs(dIdxEnd - dIdxStart)) / Math.max(1, depthStride)) + 1;
        _checkSize(nDepthExpected * _cellCount(latRange, latStride, lonRange, lonStride), 'Volume subset');

        const url = this.buildVolumeUrl({
            serverUrl,
            datasetId,
            variable,
            timeIdx,
            depthIdxStart: dIdxStart,
            depthIdxEnd: dIdxEnd,
            depthStride,
            latIdxStart: latRange.start,
            latIdxEnd: latRange.end,
            latStride,
            lonIdxStart: lonRange.start,
            lonIdxEnd: lonRange.end,
            lonStride,
        });

        onProgress?.(0, 1, `Requesting volume (${nDepthExpected} depths)…`);
        const text = await this._fetchTextWithRetry(url, signal);
        const parsed = _parseDataAscii(text, variable, await this._axesOf(datasetId));

        // Strictly, parsed.values is laid out as [d*nLat*nLon + lat*nLon + lon]
        // when we request brackets in (t, d, lat, lon) order. We also
        // pull coord arrays from the same response's coord blocks when
        // present; fall back to the cached coords when not.
        const lats = parsed.coords.lat || _subsampleAxis(latCoord, latRange, latStride);
        const lons = parsed.coords.lon || _subsampleAxis(lonCoord, lonRange, lonStride);
        const depths = parsed.coords.depth || _subsampleIndices(depthValues, depthIndices, depthStride);

        const nLat = lats.length;
        const nLon = lons.length;
        const nDepth = depths.length;
        const values = _ensureFloat32(parsed.values, nDepth * nLat * nLon);

        onVolumeReady?.(values, { nLat, nLon, nDepth, lats, lons, depths });
        onProgress?.(1, 1, `Received ${(values.byteLength / 1024).toFixed(0)} KB`);

        if (!signal.aborted) await _sleep(this.requestDelayMs, signal).catch(() => {});
        return { slicesCompleted: 1, totalSlices: 1, aborted: false, bytes: values.byteLength };
    }

    /**
     * Fetch a 2D surface — no depth, single time. Returns the parsed slice
     * directly (no onFrameReady callback — same as ERDDAPStreamLoader).
     */
    async fetchSurface({ serverUrl, datasetId, variable, timeISO,
                        latMin, latMax, lonMin, lonMax, latStride, lonStride }) {
        const timeIdx = timeISO == null ? null : await this._resolveTimeIndex(datasetId, timeISO);
        const latCoord = await this.fetchCoordinate(serverUrl, datasetId, 'lat');
        const lonCoord = await this.fetchCoordinate(serverUrl, datasetId, 'lon');
        const latRange = _indexRangeForPhysical(latCoord, latMin, latMax);
        const lonRange = _indexRangeForPhysical(lonCoord, lonMin, lonMax);
        _checkSize(_cellCount(latRange, latStride, lonRange, lonStride), 'Surface subset');
        const url = this.buildSurfaceUrl({
            serverUrl, datasetId, variable, timeIdx,
            latIdxStart: latRange.start, latIdxEnd: latRange.end, latStride,
            lonIdxStart: lonRange.start, lonIdxEnd: lonRange.end, lonStride,
        });
        const ctrl = this._ensureController();
        const text = await this._fetchTextWithRetry(url, ctrl.signal);
        const parsed = _parseDataAscii(text, variable, await this._axesOf(datasetId));
        const lats = parsed.coords.lat || _subsampleAxis(latCoord, latRange, latStride);
        const lons = parsed.coords.lon || _subsampleAxis(lonCoord, lonRange, lonStride);
        return {
            values: _ensureFloat32(parsed.values, lats.length * lons.length),
            nLat: lats.length,
            nLon: lons.length,
            lats,
            lons,
        };
    }

    /**
     * Paired (u, v) at a single depth. DAP2 multi-variable syntax is the same
     * `,`-separated bracket list ERDDAP uses, so this works on any well-formed
     * DAP2 server (Hyrax, PyDAP, THREDDS).
     */
    async streamCurrentsSurface({
        serverUrl, datasetId, variables, timeISO, surfaceDepth,
        latMin, latMax, lonMin, lonMax, latStride, lonStride,
        onFrameReady, onProgress,
    }) {
        const ctrl = this._ensureController();
        const signal = ctrl.signal;
        if (!Array.isArray(variables) || variables.length < 2) {
            throw new Error('streamCurrentsSurface(): need at least 2 variables (u, v)');
        }
        const timeIdx = await this._resolveTimeIndex(datasetId, timeISO);
        const latCoord = await this.fetchCoordinate(serverUrl, datasetId, 'lat');
        const lonCoord = await this.fetchCoordinate(serverUrl, datasetId, 'lon');
        const latRange = _indexRangeForPhysical(latCoord, latMin, latMax);
        const lonRange = _indexRangeForPhysical(lonCoord, lonMin, lonMax);

        // A 2-D-native pair has no depth bracket
        let depthIdx = null;
        if (surfaceDepth != null && (await this._axesOf(datasetId)).depth) {
            const depthCoord = await this.fetchCoordinate(serverUrl, datasetId, 'depth');
            depthIdx = _indexOfClosest(depthCoord, surfaceDepth);
        }

        const url = this.buildCurrentsSurfaceUrl({
            serverUrl, datasetId, variables, timeIdx, depthIdx,
            latIdxStart: latRange.start, latIdxEnd: latRange.end, latStride,
            lonIdxStart: lonRange.start, lonIdxEnd: lonRange.end, lonStride,
        });

        onProgress?.(0, 1, 'Requesting currents (u, v)…');
        const text = await this._fetchTextWithRetry(url, signal);
        const parsed = _parseMultiVarAscii(text, variables, await this._axesOf(datasetId));
        const u = parsed.vars[variables[0]];
        const v = parsed.vars[variables[1]];
        if (!u || !v) throw new Error(`Response missing one of [${variables.join(', ')}]`);

        const lats = parsed.coords.lat || _subsampleAxis(latCoord, latRange, latStride);
        const lons = parsed.coords.lon || _subsampleAxis(lonCoord, lonRange, lonStride);
        const nLat = lats.length;
        const nLon = lons.length;

        onFrameReady?.({
            u: _ensureFloat32(u, nLat * nLon),
            v: _ensureFloat32(v, nLat * nLon),
            lats, lons, nLat, nLon,
        });
        const bytes = (u.length + v.length) * 4;
        onProgress?.(1, 1, `Received ${(bytes / 1024).toFixed(0)} KB`);
        if (!signal.aborted) await _sleep(this.requestDelayMs, signal).catch(() => {});
        return { aborted: false, bytes };
    }

    /**
     * Paired (u, v) across a depth column. Same shape as the ERDDAP twin.
     */
    async streamCurrentsVolume({
        serverUrl, datasetId, variables, timeISO,
        depthValues, depthIndices, depthStride = 1,
        latMin, latMax, lonMin, lonMax, latStride, lonStride,
        onFrameReady, onProgress,
    }) {
        const ctrl = this._ensureController();
        const signal = ctrl.signal;
        if (!Array.isArray(variables) || variables.length < 2) {
            throw new Error('streamCurrentsVolume(): need at least 2 variables (u, v)');
        }
        if (!depthIndices?.length) {
            throw new Error('streamCurrentsVolume(): depthIndices is empty — nothing to fetch');
        }
        const timeIdx = await this._resolveTimeIndex(datasetId, timeISO);
        const latCoord = await this.fetchCoordinate(serverUrl, datasetId, 'lat');
        const lonCoord = await this.fetchCoordinate(serverUrl, datasetId, 'lon');
        const latRange = _indexRangeForPhysical(latCoord, latMin, latMax);
        const lonRange = _indexRangeForPhysical(lonCoord, lonMin, lonMax);

        const url = this.buildCurrentsVolumeUrl({
            serverUrl, datasetId, variables, timeIdx,
            depthIdxStart: depthIndices[0],
            depthIdxEnd: depthIndices[depthIndices.length - 1],
            depthStride,
            latIdxStart: latRange.start, latIdxEnd: latRange.end, latStride,
            lonIdxStart: lonRange.start, lonIdxEnd: lonRange.end, lonStride,
        });

        onProgress?.(0, 1, 'Requesting currents column…');
        const text = await this._fetchTextWithRetry(url, signal);
        const parsed = _parseMultiVarAscii(text, variables, await this._axesOf(datasetId));
        const u = parsed.vars[variables[0]];
        const v = parsed.vars[variables[1]];
        if (!u || !v) throw new Error(`Response missing one of [${variables.join(', ')}]`);

        const lats = parsed.coords.lat || _subsampleAxis(latCoord, latRange, latStride);
        const lons = parsed.coords.lon || _subsampleAxis(lonCoord, lonRange, lonStride);
        const depths = parsed.coords.depth || _subsampleIndices(depthValues, depthIndices, depthStride);
        const nLat = lats.length;
        const nLon = lons.length;
        const nDepth = depths.length;
        onFrameReady?.({
            u: _ensureFloat32(u, nDepth * nLat * nLon),
            v: _ensureFloat32(v, nDepth * nLat * nLon),
            lats, lons, depths, nLat, nLon, nDepth,
        });
        const bytes = (u.length + v.length) * 4;
        onProgress?.(1, 1, `Received ${(bytes / 1024).toFixed(0)} KB`);
        if (!signal.aborted) await _sleep(this.requestDelayMs, signal).catch(() => {});
        return { aborted: false, bytes };
    }

    /**
     * Coarse min/max probe — same semantics as ERDDAPStreamLoader.probeMinMax,
     * over the values unpacked by `cf` (cf.cfUnpack: packed DAP2 variables).
     */
    async probeMinMax({
        serverUrl, datasetId, variable, timeISO,
        depthMin, depthMax, depthStride = 1,
        latMin, latMax, lonMin, lonMax, latStride, lonStride,
        minSamples = 50, cf,
    }) {
        const timeIdx = await this._resolveTimeIndex(datasetId, timeISO);
        const latCoord = await this.fetchCoordinate(serverUrl, datasetId, 'lat');
        const lonCoord = await this.fetchCoordinate(serverUrl, datasetId, 'lon');
        const latRange = _indexRangeForPhysical(latCoord, latMin, latMax);
        const lonRange = _indexRangeForPhysical(lonCoord, lonMin, lonMax);

        let url;
        if (depthMin === undefined || depthMax === undefined) {
            url = this.buildSurfaceUrl({
                serverUrl, datasetId, variable, timeIdx,
                latIdxStart: latRange.start, latIdxEnd: latRange.end, latStride,
                lonIdxStart: lonRange.start, lonIdxEnd: lonRange.end, lonStride,
            });
        } else {
            const depthCoord = await this.fetchCoordinate(serverUrl, datasetId, 'depth');
            const dIdxMin = _indexOfClosest(depthCoord, depthMin);
            const dIdxMax = _indexOfClosest(depthCoord, depthMax);
            url = this.buildVolumeUrl({
                serverUrl, datasetId, variable, timeIdx,
                depthIdxStart: Math.min(dIdxMin, dIdxMax),
                depthIdxEnd: Math.max(dIdxMin, dIdxMax),
                depthStride,
                latIdxStart: latRange.start, latIdxEnd: latRange.end, latStride,
                lonIdxStart: lonRange.start, lonIdxEnd: lonRange.end, lonStride,
            });
        }

        const ctrl = this._ensureController();
        const text = await this._fetchTextWithRetry(url, ctrl.signal);
        const parsed = _parseDataAscii(text, variable, await this._axesOf(datasetId));
        if (!parsed.values || parsed.values.length === 0) return null;
        if (cf) cfUnpack(parsed.values, cf);
        let min = Infinity;
        let max = -Infinity;
        let samples = 0;
        for (let i = 0; i < parsed.values.length; i++) {
            const v = parsed.values[i];
            if (!Number.isFinite(v)) continue;
            if (v < min) min = v;
            if (v > max) max = v;
            samples++;
        }
        if (samples < minSamples || !Number.isFinite(min) || !Number.isFinite(max) || !(max > min)) {
            return null;
        }
        return { min, max, samples };
    }

    // ─────────────────────────────────────────────────────────────────
    // Internals
    // ─────────────────────────────────────────────────────────────────

    /**
     * Index of the time step nearest `timeISO`. A time that can't be
     * matched (none given, an axis without readable units or times) is an
     * error, never step 0.
     * @private
     */
    async _resolveTimeIndex(datasetUrl, timeISO) {
        const ts = Date.parse(timeISO);
        if (!Number.isFinite(ts)) throw new Error(`No time to pick a step by (${timeISO})`);
        const times = await this._axisTimes(datasetUrl, datasetUrl);
        let best = -1;
        let bestDelta = Infinity;
        times.forEach((t, i) => {
            const d = Math.abs(t - ts);
            if (d < bestDelta) {
                bestDelta = d;
                best = i;
            }
        });
        if (best < 0) throw new Error(`The time axis of ${datasetUrl} has no readable times`);
        return best;
    }

    /**
     * Each value of the time axis as Unix ms (NaN where unreadable): ISO
     * strings parse; numbers convert by the axis's units, without which
     * they can't be read.
     * @private
     */
    async _axisTimes(serverUrl, datasetId) {
        const raw = await this.fetchCoordinate(serverUrl, datasetId, 'time');
        if (typeof raw[0] === 'string') return raw.map((v) => Date.parse(v));
        const t = this._timeAxis;
        if (!Number.isFinite(t?.timeEpochMs) || !Number.isFinite(t?.timeUnitMs)) {
            throw new Error('The time axis gives numbers without units that say what they count');
        }
        return raw.map((v) => t.timeEpochMs + Number(v) * t.timeUnitMs);
    }

    /**
     * Fetch the time coordinate as Unix milliseconds (ISO strings parsed,
     * numbers converted by the axis's CF units).
     *
     * @returns {Promise<number[]>} sorted Unix ms timestamps
     */
    async fetchTimestamps(serverUrl, datasetId) {
        return (await this._axisTimes(serverUrl, datasetId)).filter(Number.isFinite);
    }

    async _fetchText(url) {
        const ctrl = this._ensureController();
        const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'text/plain', ...this.authHeaders } });
        if (!res.ok) {
            const body = await res.text().catch(() => '');
            throw _enrichError(
                new Error(`OPeNDAP ${url} → HTTP ${res.status}: ${res.statusText}`),
                { url, httpStatus: res.status, responseBody: body.slice(0, 4096) },
            );
        }
        return res.text();
    }

    _fetchTextWithRetry(url, signal) {
        return fetchDapText(url, {
            signal,
            authHeaders: this.authHeaders,
            maxRetries: this.maxRetries,
            backoffBaseMs: this.backoffBaseMs,
        });
    }
}

/**
 * A DAP2 text answer, tried again on a server's or a gateway's (the proxy's)
 * error or timeout (500, 502, 504: once more), backed off while the server is
 * busy (429, 503) and, unless `retryNoAnswer` is false, when no answer comes.
 * @param {string} url
 * @param {{signal?: AbortSignal, authHeaders?: Object, maxRetries?: number, backoffBaseMs?: number, retryNoAnswer?: boolean}} [options]
 * @returns {Promise<string>}
 */
export async function fetchDapText(url, options = {}) {
    const {
        signal,
        authHeaders,
        maxRetries = DEFAULT_MAX_RETRIES,
        backoffBaseMs = DEFAULT_BACKOFF_BASE_MS,
        retryNoAnswer = true,
    } = options;
    let attempt = 0;
    let retriedError = false;
    while (true) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        try {
            const res = await fetch(url, { signal, headers: { Accept: 'text/plain', ...authHeaders } });
            if (res.status === 429 || res.status === 503) {
                attempt++;
                if (attempt > maxRetries) {
                    const body = await res.text().catch(() => '');
                    throw _enrichError(
                        new Error(`Server unavailable after ${attempt} retries (HTTP ${res.status})`),
                        { url, httpStatus: res.status, responseBody: body.slice(0, 4096) },
                    );
                }
                const wait = backoffBaseMs * Math.pow(2, attempt - 1);
                log.warn(`HTTP ${res.status}; backing off ${wait}ms (${attempt}/${maxRetries})`);
                await _sleep(wait, signal);
                continue;
            }
            if (RETRY_ONCE.has(res.status) && !retriedError) {
                retriedError = true;
                log.warn(`HTTP ${res.status}; trying once more in ${backoffBaseMs}ms`);
                await _sleep(backoffBaseMs, signal);
                continue;
            }
            if (!res.ok) {
                const body = await res.text().catch(() => '');
                throw _enrichError(
                    new Error(`HTTP ${res.status}: ${res.statusText}`),
                    { url, httpStatus: res.status, responseBody: body.slice(0, 4096) },
                );
            }
            return res.text();
        } catch (err) {
            if (err.name === 'AbortError') throw err;
            if (err.queryUrl) throw err; // already enriched
            if (!retryNoAnswer) throw err;
            attempt++;
            if (attempt > maxRetries) {
                throw _enrichError(new Error(`Network error: ${err.message}`), { url });
            }
            const wait = backoffBaseMs * Math.pow(2, attempt - 1);
            log.warn(`Network error: ${err.message}; retrying in ${wait}ms (${attempt}/${maxRetries})`);
            await _sleep(wait, signal);
        }
    }
}

// ─────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────

function _sleep(ms, signal) {
    return new Promise((resolve, reject) => {
        const t = setTimeout(resolve, ms);
        if (signal) {
            const onAbort = () => {
                clearTimeout(t);
                reject(new DOMException('Aborted', 'AbortError'));
            };
            if (signal.aborted) return onAbort();
            signal.addEventListener('abort', onAbort, { once: true });
        }
    });
}

/** A shared promise as one caller waits for it: rejected when that caller's signal aborts. */
function _untilAborted(promise, signal) {
    if (!signal) return promise;
    if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
    return new Promise((resolve, reject) => {
        const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
        signal.addEventListener('abort', onAbort, { once: true });
        promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
    });
}

/** Cells of a lat × lon index window at its strides. */
function _cellCount(latRange, latStride, lonRange, lonStride) {
    const n = (range, stride) => Math.floor(Math.abs(range.end - range.start) / Math.max(1, stride || 1)) + 1;
    return n(latRange, latStride) * n(lonRange, lonStride);
}

/** Refuse a request whose values (4 B each) pass the single-request budget. */
function _checkSize(values, what) {
    const estBytes = values * 4;
    if (estBytes <= MAX_RESPONSE_BYTES) return;
    const mb = (estBytes / (1024 * 1024)).toFixed(1);
    const budgetMb = (MAX_RESPONSE_BYTES / (1024 * 1024)).toFixed(0);
    throw _enrichError(
        new Error(
            `${what} too large: ~${mb} MB exceeds the ${budgetMb} MB single-request budget. ` +
                `Narrow the geographic extent, or increase the stride, and try again.`,
        ),
        { estimatedBytes: estBytes, budgetBytes: MAX_RESPONSE_BYTES },
    );
}

function _enrichError(err, { url, httpStatus, responseBody, estimatedBytes, budgetBytes } = {}) {
    if (url !== undefined) err.queryUrl = url;
    if (httpStatus !== undefined) err.httpStatus = httpStatus;
    if (responseBody !== undefined) err.responseBody = responseBody;
    if (estimatedBytes !== undefined) err.estimatedBytes = estimatedBytes;
    if (budgetBytes !== undefined) err.budgetBytes = budgetBytes;
    return err;
}

function _indexOfClosest(arr, target) {
    let bestIdx = 0;
    let bestDelta = Infinity;
    for (let i = 0; i < arr.length; i++) {
        const n = Number(arr[i]);
        if (!Number.isFinite(n)) continue;
        const d = Math.abs(n - target);
        if (d < bestDelta) { bestDelta = d; bestIdx = i; }
    }
    return bestIdx;
}

/**
 * Resolve physical min/max to a `{start, end}` index pair in the coord's
 * native storage order. Start/end are both inclusive and start may exceed
 * end if the axis is stored descending — DAP2 brackets accept `[N:stride:0]`
 * for a descending walk.
 */
function _indexRangeForPhysical(coord, physMin, physMax) {
    const iLo = _indexOfClosest(coord, physMin);
    const iHi = _indexOfClosest(coord, physMax);
    // Preserve storage-order direction: if coord is descending, larger
    // physical values sit at lower indices. start = index(min-in-storage)
    // = min(iLo, iHi).
    return { start: Math.min(iLo, iHi), end: Math.max(iLo, iHi) };
}

function _subsampleAxis(coord, range, stride) {
    const out = [];
    const s = Math.max(1, stride);
    for (let i = range.start; i <= range.end; i += s) out.push(Number(coord[i]));
    return out;
}

function _subsampleIndices(allValues, indices, stride) {
    const out = [];
    const s = Math.max(1, stride);
    for (let k = 0; k < indices.length; k += s) out.push(Number(allValues[indices[k]]));
    return out;
}

function _ensureFloat32(arr, expectedLen) {
    if (arr instanceof Float32Array) {
        return expectedLen && arr.length === expectedLen ? arr : new Float32Array(arr);
    }
    const out = new Float32Array(arr.length);
    for (let i = 0; i < arr.length; i++) out[i] = Number(arr[i]);
    return out;
}

// ─────────────────────────────────────────────────────────────────────────
// ASCII response parsers (exported for test consumption)
// ─────────────────────────────────────────────────────────────────────────

/**
 * Parse a DAP2 `.ascii` response for a single 1D coordinate variable.
 * Accepts both `<name>.<name>` (Grid-nested) and bare `<name>` block headers.
 */
export function _parseCoordAscii(text, varName) {
    const blocks = _splitAsciiBlocks(text);
    for (const block of blocks) {
        if (block.name === varName || block.name.endsWith(`.${varName}`)) {
            return block.values;
        }
    }
    // Some servers emit just the dim-variable block with no name qualifier.
    // Fall back to the first non-header block that has numeric values.
    for (const block of blocks) {
        if (block.values.length > 0) return block.values;
    }
    return [];
}

/**
 * Parse a DAP2 `.ascii` response for a single variable request. Returns
 * `{values, coords, dims}` where `coords` carries any embedded coord arrays
 * (lat, lon, time, depth) that showed up as sibling blocks — Hyrax + THREDDS
 * both echo the variable's maps after the data block in Grid responses.
 * @param {Record<string, string>} [axes] - The dataset's axis variable per kind
 */
export function _parseDataAscii(text, varName, axes) {
    const blocks = _splitAsciiBlocks(text);
    let dataValues = [];
    let dims = [];
    const coords = {};
    for (const block of blocks) {
        const last = block.name.split('.').pop();
        if (last === varName || block.name === varName) {
            dataValues = block.values;
            dims = block.dims || [];
            continue;
        }
        const axis = _axisKind(last, axes);
        if (axis) coords[axis] = block.values;
    }
    return { values: dataValues, coords, dims };
}

/**
 * Parse a multi-variable response (e.g. `?u[...],v[...]`). Returns
 * `{vars: {u: [...], v: [...]}, coords, dims}`.
 * @param {Record<string, string>} [axes] - The dataset's axis variable per kind
 */
export function _parseMultiVarAscii(text, varNames, axes) {
    const blocks = _splitAsciiBlocks(text);
    const vars = {};
    const coords = {};
    let dims = [];
    for (const block of blocks) {
        const last = block.name.split('.').pop();
        if (varNames.includes(last)) {
            vars[last] = block.values;
            dims = block.dims || dims;
            continue;
        }
        const axis = _axisKind(last, axes);
        if (axis) coords[axis] = block.values;
    }
    return { vars, coords, dims };
}

/** Which axis a coordinate block is: by the dataset's axes when known, else by the CF resolver */
function _axisKind(name, axes) {
    if (axes) return Object.keys(axes).find((kind) => axes[kind] === name) || null;
    return resolveAxis(name);
}

/**
 * Split the DAP2 ASCII response into per-variable blocks.
 *
 * Response structure:
 *   Dataset: <url>
 *   <varName>[dim1 = N][dim2 = M]...
 *   [idx1][idx2], v0, v1, v2, ...
 *   [idx1][idx2], ...
 *   (blank line)
 *   <coordVar>[dim = N]
 *   v0, v1, v2, ...
 *   (blank line)
 *
 * Some servers prefix the body with the DDS declarations and a dashed
 * separator line (`---------`). Skip both. Numeric lines may span multiple
 * physical lines when the row is long (Hyrax wraps at ~80 chars).
 *
 * @private
 */
function _splitAsciiBlocks(text) {
    // Drop a DDS-like header if present (everything up to the dashed separator).
    let body = text;
    const sepMatch = body.match(/^-+\r?\n/m);
    if (sepMatch && sepMatch.index !== undefined) {
        body = body.slice(sepMatch.index + sepMatch[0].length);
    }

    const lines = body.split(/\r?\n/);
    const blocks = [];
    let current = null;
    let pendingValues = ''; // accumulates wrapped numeric lines

    const flushCurrent = () => {
        if (!current) return;
        if (pendingValues.trim()) {
            // Last numeric line(s) — parse + push
            const nums = _parseValueLine(pendingValues);
            for (const n of nums) current.values.push(n);
            pendingValues = '';
        }
        blocks.push(current);
        current = null;
    };

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        if (!trimmed) {
            flushCurrent();
            continue;
        }
        if (trimmed.startsWith('Dataset:')) continue; // header
        if (/^-+$/.test(trimmed)) continue;

        const header = trimmed.match(/^([A-Za-z_][\w.]*)((?:\[[^\]]*\])+)\s*$/);
        if (header) {
            flushCurrent();
            const name = header[1];
            const dimsStr = header[2];
            const dims = [];
            for (const m of dimsStr.matchAll(/\[([^\]]*)\]/g)) {
                const inner = m[1].trim();
                const eq = inner.match(/^([A-Za-z_][\w.]*)\s*=\s*(\d+)$/);
                if (eq) dims.push({ name: eq[1], size: parseInt(eq[2], 10) });
                else dims.push({ name: null, size: parseInt(inner, 10) || null });
            }
            current = { name, dims, values: [] };
            continue;
        }

        if (!current) continue; // stray line before any block — skip

        // A row starts with `[i][j]..., v0, v1, ...` OR is a bare coord list.
        // Subsequent wrapped lines have no `[...]` prefix — accumulate them
        // until a blank line or a new header flushes.
        pendingValues += (pendingValues ? ' ' : '') + trimmed;
        // Heuristic: if the current block has multi-dim rows, each `[...]`
        // prefix marks a new row — flush previous row eagerly so memory
        // doesn't balloon on large grids.
        if (current.dims.length > 1 && trimmed.startsWith('[')) {
            const prev = pendingValues.slice(0, -trimmed.length).trim();
            pendingValues = trimmed;
            if (prev) {
                const nums = _parseValueLine(prev);
                for (const n of nums) current.values.push(n);
            }
        }
    }
    flushCurrent();
    return blocks;
}

/**
 * Parse a single data-row line or a wrapped coord-value line into numbers.
 * The row form is `[i][j], v0, v1, ..., vN` — strip the index prefix then
 * split on commas. Coord-only lines are just `v0, v1, ...`.
 * Non-finite tokens (`NaN`, missing) are converted to NaN so the caller
 * can decide how to handle them (probeMinMax filters them out; finalize
 * zero-fills land cells upstream).
 *
 * @private
 */
function _parseValueLine(line) {
    // Remove leading index-prefix `[...][...], ` — may be multiple brackets.
    let body = line;
    body = body.replace(/^\s*(?:\[[^\]]*\]\s*)+,?\s*/, '');
    const out = [];
    for (const tok of body.split(',')) {
        const s = tok.trim();
        if (!s) continue;
        if (s === 'NaN' || s === 'nan') { out.push(NaN); continue; }
        const n = Number(s);
        out.push(Number.isFinite(n) ? n : NaN);
    }
    return out;
}

/**
 * Re-export of ERDDAPStreamLoader's runWithConcurrency — the primitive is
 * protocol-agnostic, so we import it so callers can `import { runWithConcurrency }
 * from './OPeNDAPStreamLoader.js'` and not have to reach into the ERDDAP
 * module. The re-export keeps the module boundary clean for the DRY
 * follow-up session.
 */
export { runWithConcurrency } from './ERDDAPStreamLoader.js';

export default OPeNDAPStreamLoader;
