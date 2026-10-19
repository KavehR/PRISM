/**
 * ERDDAPStreamLoader.js - Volume-at-a-time griddap loader
 *
 * Builds griddap URLs and fetches a whole 3D volume per time-frame in a single
 * request, applying throttling and exponential backoff so public ERDDAP servers
 * are not overloaded. S9 collapsed the per-depth-slice loop — a NCOM Cyprus
 * stream used to be 40 depth GETs at 1.1 s each (~44 s wall-clock); it is now
 * one GET with all depths in the bracket `[(dMin):dStride:(dMax)]` form.
 *
 * Workflow:
 *   1. fetchCoordinate() — discover dimension values (e.g. 40 depth levels)
 *   2. stream() — ONE fetch per time-frame; invokes onVolumeReady(values, info)
 *
 * Size budget: single-request volumes are capped at MAX_RESPONSE_BYTES. Over-
 * budget requests throw a user-friendly warning so the caller can route it
 * through PrismDialog.showWarning instead of burning a doomed 50 MB GET.
 *
 * NCEI etiquette (S9):
 *   - X-PRISM-Client custom header identifies CIESM (browsers strip the
 *     standard User-Agent from fetch(), so we use a surrogate header that
 *     still shows up in NCEI access logs).
 *   - Per-instance throttle ~1 req/s; 2–4 concurrent requests are OK when
 *     coordinated via runWithConcurrency() in the caller.
 *
 * Cancellation: abort() stops any in-flight fetch and the throttling sleep.
 *
 * @license MIT
 */

import { createLogger } from '../../utils/Logger.js';
import { erddapResponseCache } from '../cache/ERDDAPResponseCache.js';
import { NETWORK, MAX_RESPONSE_BYTES } from '../../utils/EngineConfig.js';
import { resolveAxis } from '../cf.js';

const log = createLogger('ERDDAPStreamLoader');

/** Default throttle: ~1 req/s to be courteous to public ERDDAP servers. */
const DEFAULT_REQUEST_DELAY_MS = NETWORK.erddap.requestDelayMs;
/** Max retries before giving up on a slice. */
const DEFAULT_MAX_RETRIES = NETWORK.erddap.maxRetries;
/** Base for exponential backoff: 2s, 4s, 8s, 16s, 32s. */
const DEFAULT_BACKOFF_BASE_MS = NETWORK.erddap.backoffBaseMs;

/**
 * Tiny concurrency primitive — runs up to `limit` tasks in parallel, preserving
 * positional order in the returned results array. Used by RemoteDataPanel to
 * run 2–4 parallel frame fetches when streaming a multi-frame timeline; the
 * throttle clock lives on the shared ERDDAPStreamLoader instance so
 * concurrent requests still respect the ~1 req/s cadence in aggregate.
 *
 * Errors thrown inside a task are stored as `{ error }` in the result array
 * at the task's position; the loop continues so a single failure does not
 * cancel sibling frames. Callers inspect results for `{error}` shape.
 *
 * @param {Array<() => Promise<any>>} tasks
 * @param {number} limit
 * @param {AbortSignal} [signal]
 * @returns {Promise<Array<any | {error: Error}>>}
 */
export async function runWithConcurrency(tasks, limit, signal) {
    const results = new Array(tasks.length);
    let next = 0;
    const runners = Array.from({ length: Math.max(1, limit) }, async () => {
        while (next < tasks.length) {
            if (signal?.aborted) return;
            const i = next++;
            try {
                results[i] = await tasks[i]();
            } catch (err) {
                if (err?.name === 'AbortError') return;
                results[i] = { error: err };
            }
        }
    });
    await Promise.all(runners);
    return results;
}

/**
 * Encode the `[` and `]` delimiters that griddap queries use to bracket each
 * axis. Chrome's `fetch()` leaves brackets raw, and some ERDDAP servers run
 * behind Tomcat configurations that reject raw `[`/`]` in the query string
 * with a bare 400 (no ERDDAP error body). curl survives because it encodes
 * them to `%5B`/`%5D`; browsers need the same explicit encoding. Parens,
 * colons, and commas in griddap syntax are all safe to leave as-is.
 * @private
 */
function _encodeGriddapBrackets(url) {
    return url.replace(/\[/g, '%5B').replace(/\]/g, '%5D');
}

// ─────────────────────────────────────────────────────────────────────────
// Fixture replay (S8.1 — offline debug harness)
//
// When `?fixture=<key>` is present in the page URL (or
// `ERDDAPStreamLoader.enableFixture(key)` is called manually), griddap
// fetches check a local manifest `data/fixtures/<key>/manifest.json` first
// and, on a URL hit, return the recorded response instead of hitting the
// remote server. This lets us replay the exact Spakman-kills-itself repro
// against a captured NCOM Cyprus query without waiting on NCEI.
//
// Manifest shape:
//   { "entries": [ { "url": "<full griddap URL>", "file": "<relative path>" }, ... ] }
// Each response file is plain JSON captured from a real ERDDAP response.
// ─────────────────────────────────────────────────────────────────────────

const _FIXTURE_CACHE = new Map(); // url → parsed JSON (loaded lazily)
let _fixtureManifest = null;       // { key, entries: [{url, file}] }
let _fixtureKey = null;

async function _loadFixtureManifest(key) {
    if (_fixtureManifest && _fixtureKey === key) return _fixtureManifest;
    const base = `data/fixtures/${encodeURIComponent(key)}/`;
    try {
        const res = await fetch(base + 'manifest.json');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const manifest = await res.json();
        _fixtureManifest = { key, base, entries: manifest.entries || [] };
        _fixtureKey = key;
        log.info(`Fixture "${key}" loaded — ${_fixtureManifest.entries.length} entries`);
        return _fixtureManifest;
    } catch (err) {
        log.warn(`Fixture "${key}" manifest missing or unreadable (${err.message}); falling through to network`);
        _fixtureManifest = { key, base, entries: [] };
        _fixtureKey = key;
        return _fixtureManifest;
    }
}

async function _fixtureLookup(url) {
    if (!_fixtureKey) return null;
    const manifest = await _loadFixtureManifest(_fixtureKey);
    // Exact match against recorded URLs (already-encoded form).
    const hit = manifest.entries.find((e) => e.url === url);
    if (!hit) return null;
    if (_FIXTURE_CACHE.has(url)) return _FIXTURE_CACHE.get(url);
    const fileUrl = manifest.base + hit.file;
    const res = await fetch(fileUrl);
    if (!res.ok) {
        log.warn(`Fixture file ${hit.file} missing for ${url}`);
        return null;
    }
    const json = await res.json();
    _FIXTURE_CACHE.set(url, json);
    return json;
}

function _makeFixtureResponse(json) {
    return new Response(JSON.stringify(json), {
        status: 200,
        statusText: 'OK (fixture)',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
}

export class ERDDAPStreamLoader {
    /**
     * @param {Object} [options]
     * @param {Record<string, string>} [options.axes] - The dataset's axis variable per kind
     *   ('lat' | 'lon' | 'depth' | 'time'); without it response columns resolve by name and units
     * @param {{timeEpochMs: number, timeUnitMs: number}} [options.timeAxis] - Units of a numeric time axis
     */
    constructor(options = {}) {
        this.requestDelayMs = options.requestDelayMs ?? DEFAULT_REQUEST_DELAY_MS;
        this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
        this.backoffBaseMs = options.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS;
        this._axes = options.axes || null;
        this._timeAxis = options.timeAxis || null;
        this._abortController = null;
    }

    /**
     * Enable fixture replay for subsequent fetches. `key` selects a folder
     * under `data/fixtures/`. Pass null to disable.
     */
    static enableFixture(key) {
        if (_fixtureKey !== key) {
            _fixtureManifest = null;
            _FIXTURE_CACHE.clear();
        }
        _fixtureKey = key || null;
        log.info(`Fixture replay: ${_fixtureKey || 'DISABLED'}`);
    }

    /** True if the loader is currently replaying from a fixture. */
    static isFixtureActive() {
        return _fixtureKey != null;
    }

    /** Cancel any in-flight fetch + sleep. */
    abort() {
        if (this._abortController) {
            this._abortController.abort();
            this._abortController = null;
        }
    }

    /** Ensure we own an active AbortController (used for both discovery and stream). */
    _ensureController() {
        if (!this._abortController || this._abortController.signal.aborted) {
            this._abortController = new AbortController();
        }
        return this._abortController;
    }

    // ───────────────────────────────────────────────────────────────────
    // Discovery: fetch a single dimension's coordinate values
    // ───────────────────────────────────────────────────────────────────

    /**
     * Fetch a 1D coordinate variable (e.g. all depth values).
     * Returns the actual numeric values along the dimension.
     * Time values come back as ISO strings — the caller decides whether to
     * parse them.
     *
     * @param {string} serverUrl
     * @param {string} datasetId
     * @param {string} dimName - An axis kind ('depth', 'time', …: its variable when the loader
     *   knows the dataset's axes) or a variable name
     * @returns {Promise<Array<number|string>>}
     */
    async fetchCoordinate(serverUrl, datasetId, dimName) {
        const ctrl = this._ensureController();
        const base = serverUrl.replace(/\/$/, '');
        const name = this._axes?.[dimName] || dimName;
        const url = `${base}/griddap/${datasetId}.json?${encodeURIComponent(name)}`;
        log.info(`Fetching coordinate: ${name}`);

        // Fixture replay short-circuit — return the recorded JSON before
        // touching the network. Only active when enableFixture(key) has been
        // called (typically from prism-app's ?fixture=<key> URL param).
        if (_fixtureKey) {
            const fixtureJson = await _fixtureLookup(url);
            if (fixtureJson) {
                const rows = fixtureJson?.table?.rows || [];
                return rows.map((r) => (typeof r[0] === 'string' ? r[0] : Number(r[0])));
            }
        }

        let res;
        try {
            res = await fetch(url, { signal: ctrl.signal });
        } catch (err) {
            if (err.name === 'AbortError') throw err;
            throw this._enrichError(new Error(`Network error fetching ${dimName}: ${err.message}`), { url });
        }
        if (!res.ok) {
            const body = await res.text().catch(() => '<unreadable>');
            throw this._enrichError(
                new Error(`fetchCoordinate(${dimName}) HTTP ${res.status}: ${res.statusText}`),
                { url, httpStatus: res.status, responseBody: body, contentType: res.headers.get('content-type') }
            );
        }
        const json = await res.json();
        const rows = json?.table?.rows || [];
        // Each row is [value]; values may be numeric or ISO time strings.
        return rows.map((r) => (typeof r[0] === 'string' ? r[0] : Number(r[0])));
    }

    /**
     * Fetch the time coordinate as Unix milliseconds. Mirrors the
     * `OPeNDAPStreamLoader.fetchTimestamps` contract so the panel can call
     * the same method against either protocol. ERDDAP serves its time axis
     * as ISO strings; numeric values convert by the axis's units (the
     * loader's timeAxis) — without them the times can't be read.
     *
     * @returns {Promise<number[]>} Unix ms timestamps
     */
    async fetchTimestamps(serverUrl, datasetId) {
        const raw = await this.fetchCoordinate(serverUrl, datasetId, 'time');
        if (!Array.isArray(raw) || raw.length === 0) return [];

        if (typeof raw[0] === 'string') {
            return raw.map((v) => Date.parse(v)).filter(Number.isFinite);
        }

        const t = this._timeAxis;
        if (!Number.isFinite(t?.timeEpochMs) || !Number.isFinite(t?.timeUnitMs)) {
            throw new Error('The time axis gives numbers without units that say what they count');
        }
        return raw.map((v) => t.timeEpochMs + Number(v) * t.timeUnitMs).filter(Number.isFinite);
    }

    // ───────────────────────────────────────────────────────────────────
    // URL construction
    // ───────────────────────────────────────────────────────────────────

    /**
     * Build a griddap URL for a single depth slice.
     *
     * Pattern (NCOM example, dimension order time/depth/latitude/longitude):
     *   {server}/griddap/{datasetId}.json?
     *     {variable}[(time):1:(time)][(depthValue):1:(depthValue)]
     *               [(latStart):latStride:(latEnd)][(lonStart):lonStride:(lonEnd)]
     *
     * Time uses ISO-8601 with parens. Depth uses the VALUE form with parens
     * (matches the URL shape ERDDAP's human web form emits — an integer-index
     * form is accepted by most servers but some reject it). Lat/lon use
     * parens+stride for geographic range + voxel density.
     *
     * Native-ordering rule: lat/lon start/end are written in the axis's
     * native storage order. If `latAscending === false`, the URL emits
     * `[(latMax):stride:(latMin)]` so start > end, matching how ERDDAP stores
     * the axis. Same for lon. Our `latMin`/`latMax` inputs are always numeric
     * min/max (ascending), so the swap happens here in one place.
     *
     * @param {Object} args
     * @param {number} [args.depthValue] - Preferred: physical depth value (value form)
     * @param {number} [args.depthIdx]   - Fallback: integer index form [idx:1:idx]
     * @param {boolean} [args.latAscending=true]
     * @param {boolean} [args.lonAscending=true]
     * @returns {string} griddap query URL
     */
    buildSliceUrl({
        serverUrl,
        datasetId,
        variable,
        timeISO,
        depthIdx,
        depthValue,
        latMin,
        latMax,
        lonMin,
        lonMax,
        latStride,
        lonStride,
        latAscending = true,
        lonAscending = true,
    }) {
        const base = serverUrl.replace(/\/$/, '');
        const t = `[(${timeISO}):1:(${timeISO})]`;
        const d =
            depthValue !== undefined && depthValue !== null
                ? `[(${depthValue}):1:(${depthValue})]`
                : `[${depthIdx}:1:${depthIdx}]`;
        const [latStart, latEnd] = latAscending ? [latMin, latMax] : [latMax, latMin];
        const [lonStart, lonEnd] = lonAscending ? [lonMin, lonMax] : [lonMax, lonMin];
        const lat = `[(${latStart}):${latStride}:(${latEnd})]`;
        const lon = `[(${lonStart}):${lonStride}:(${lonEnd})]`;
        return _encodeGriddapBrackets(`${base}/griddap/${datasetId}.json?${variable}${t}${d}${lat}${lon}`);
    }

    /**
     * Build a 2D griddap URL (no depth dimension) — for surface datasets.
     * Honors native lat/lon ordering the same way `buildSliceUrl` does.
     * @param {Object} args
     * @returns {string}
     */
    buildSurfaceUrl({
        serverUrl,
        datasetId,
        variable,
        timeISO,
        latMin,
        latMax,
        lonMin,
        lonMax,
        latStride,
        lonStride,
        latAscending = true,
        lonAscending = true,
    }) {
        const base = serverUrl.replace(/\/$/, '');
        // A grid without a time axis (e.g. bathymetry) has no time bracket
        const t = timeISO ? `[(${timeISO}):1:(${timeISO})]` : '';
        const [latStart, latEnd] = latAscending ? [latMin, latMax] : [latMax, latMin];
        const [lonStart, lonEnd] = lonAscending ? [lonMin, lonMax] : [lonMax, lonMin];
        const lat = `[(${latStart}):${latStride}:(${latEnd})]`;
        const lon = `[(${lonStart}):${lonStride}:(${lonEnd})]`;
        return _encodeGriddapBrackets(`${base}/griddap/${datasetId}.json?${variable}${t}${lat}${lon}`);
    }

    /**
     * Build a whole-volume griddap URL — one URL covers every depth slice for
     * a single time-frame. Replaces the per-slice loop (S9).
     *
     * Pattern (NCOM example, dims time/depth/latitude/longitude):
     *   {server}/griddap/{datasetId}.json?
     *     {variable}[(time):1:(time)]
     *               [(depthMin):depthStride:(depthMax)]
     *               [(latStart):latStride:(latEnd)]
     *               [(lonStart):lonStride:(lonEnd)]
     *
     * Depth uses the VALUE form with an index stride — `:2:` means "take
     * every other cell between the two endpoints" in ERDDAP's semantics.
     * We supply the two endpoints (shallowest + deepest desired depth
     * values) and let the server do the striding.
     *
     * Descending axes: if `latAscending===false`, emit `[(max):stride:(min)]`
     * so start>end matches the server's native storage. Same rule applies to
     * `lonAscending` and (new in S9) `depthAscending` — NCOM's depth axis
     * ascends from 0 m at the surface; some HYCOM variants descend.
     *
     * @param {Object} args
     * @returns {string}
     */
    buildVolumeUrl({
        serverUrl,
        datasetId,
        variable,
        timeISO,
        depthMin,
        depthMax,
        depthStride = 1,
        latMin,
        latMax,
        lonMin,
        lonMax,
        latStride,
        lonStride,
        latAscending = true,
        lonAscending = true,
        depthAscending = true,
    }) {
        const base = serverUrl.replace(/\/$/, '');
        const t = `[(${timeISO}):1:(${timeISO})]`;
        const [dStart, dEnd] = depthAscending ? [depthMin, depthMax] : [depthMax, depthMin];
        const d = `[(${dStart}):${depthStride}:(${dEnd})]`;
        const [latStart, latEnd] = latAscending ? [latMin, latMax] : [latMax, latMin];
        const [lonStart, lonEnd] = lonAscending ? [lonMin, lonMax] : [lonMax, lonMin];
        const lat = `[(${latStart}):${latStride}:(${latEnd})]`;
        const lon = `[(${lonStart}):${lonStride}:(${lonEnd})]`;
        return _encodeGriddapBrackets(`${base}/griddap/${datasetId}.json?${variable}${t}${d}${lat}${lon}`);
    }

    /**
     * Build a griddap URL for multiple variables at a single depth level (the
     * surface, typically) — used by the Currents stream path, which fetches
     * water_u + water_v in ONE request per time-frame instead of two
     * back-to-back GETs.
     *
     * Each variable gets its own full bracket list (griddap's multi-variable
     * syntax doesn't share brackets across variables):
     *   .json?water_u[t][d][lat][lon],water_v[t][d][lat][lon]
     *
     * @param {Object} args
     * @param {string[]} args.variables - e.g. ['water_u', 'water_v']
     * @param {number} args.surfaceDepth - the exact depth value to pin
     *   (typically `depthValues[0]`). If omitted / null, the URL omits the
     *   depth bracket entirely for 2D-native datasets.
     * @returns {string}
     */
    buildCurrentsSurfaceUrl({
        serverUrl,
        datasetId,
        variables,
        timeISO,
        surfaceDepth,
        latMin,
        latMax,
        lonMin,
        lonMax,
        latStride,
        lonStride,
        latAscending = true,
        lonAscending = true,
    }) {
        const base = serverUrl.replace(/\/$/, '');
        const t = `[(${timeISO}):1:(${timeISO})]`;
        const d =
            surfaceDepth === undefined || surfaceDepth === null
                ? ''
                : `[(${surfaceDepth}):1:(${surfaceDepth})]`;
        const [latStart, latEnd] = latAscending ? [latMin, latMax] : [latMax, latMin];
        const [lonStart, lonEnd] = lonAscending ? [lonMin, lonMax] : [lonMax, lonMin];
        const lat = `[(${latStart}):${latStride}:(${latEnd})]`;
        const lon = `[(${lonStart}):${lonStride}:(${lonEnd})]`;
        const brackets = t + d + lat + lon;
        const varQuery = variables.map((v) => `${v}${brackets}`).join(',');
        return _encodeGriddapBrackets(`${base}/griddap/${datasetId}.json?${varQuery}`);
    }

    /**
     * Build a griddap URL for multiple variables across a full depth column
     * (C3 — 3D currents). Same multi-variable syntax as
     * `buildCurrentsSurfaceUrl`, but the depth bracket spans [dMin:stride:dMax]
     * instead of a single pinned value. Used by `streamCurrentsVolume` to
     * fetch water_u + water_v at every selected depth in ONE request per
     * time-frame.
     * @returns {string}
     */
    buildCurrentsVolumeUrl({
        serverUrl,
        datasetId,
        variables,
        timeISO,
        depthMin,
        depthMax,
        depthStride = 1,
        latMin,
        latMax,
        lonMin,
        lonMax,
        latStride,
        lonStride,
        latAscending = true,
        lonAscending = true,
        depthAscending = true,
    }) {
        const base = serverUrl.replace(/\/$/, '');
        const t = `[(${timeISO}):1:(${timeISO})]`;
        const [dStart, dEnd] = depthAscending ? [depthMin, depthMax] : [depthMax, depthMin];
        const d = `[(${dStart}):${depthStride}:(${dEnd})]`;
        const [latStart, latEnd] = latAscending ? [latMin, latMax] : [latMax, latMin];
        const [lonStart, lonEnd] = lonAscending ? [lonMin, lonMax] : [lonMax, lonMin];
        const lat = `[(${latStart}):${latStride}:(${latEnd})]`;
        const lon = `[(${lonStart}):${lonStride}:(${lonEnd})]`;
        const brackets = t + d + lat + lon;
        const varQuery = variables.map((v) => `${v}${brackets}`).join(',');
        return _encodeGriddapBrackets(`${base}/griddap/${datasetId}.json?${varQuery}`);
    }

    // ───────────────────────────────────────────────────────────────────
    // Streaming: one fetch per whole-volume frame (S9)
    // ───────────────────────────────────────────────────────────────────

    /**
     * Stream a whole 3D volume for a single time-frame in ONE request.
     *
     * Replaces the pre-S9 per-depth-slice loop. The caller supplies the list
     * of depth indices it wants (filtered + strided by the RemoteDataPanel UI);
     * we pick the shallowest and deepest, encode them as the endpoints of the
     * URL's depth bracket, and trust ERDDAP's server-side stride to return
     * every intermediate level at the requested density.
     *
     * Size budget: the estimated raw response size (nLon × nLat × nDepth ×
     * 4 bytes) is checked against MAX_RESPONSE_BYTES before the GET is issued.
     * Over-budget requests throw an enriched Error so the caller can route it
     * through PrismDialog.showWarning instead of burning a doomed request.
     *
     * onVolumeReady fires once with the parsed `Float32Array` of shape
     * `nLon × nLat × nDepth` in `[z * nLon * nLat + y * nLon + x]` layout —
     * the same layout the pre-S9 per-slice ingest produced, so downstream
     * consumers (progressive upload, normalisation, lat-flip) need no changes.
     *
     * @param {Object} args
     * @param {string} args.serverUrl
     * @param {string} args.datasetId
     * @param {string} args.variable          - parameter name (e.g. 'water_temp')
     * @param {string} args.timeISO           - single ISO timestamp
     * @param {Array<number>} args.depthValues - all depth coord values (from fetchCoordinate)
     * @param {Array<number>} args.depthIndices - which depth indices to actually fetch
     * @param {number} args.depthStride=1     - index stride for depth (ERDDAP-side)
     * @param {number} args.latMin
     * @param {number} args.latMax
     * @param {number} args.lonMin
     * @param {number} args.lonMax
     * @param {number} args.latStride
     * @param {number} args.lonStride
     * @param {boolean} [args.latAscending=true]
     * @param {boolean} [args.lonAscending=true]
     * @param {boolean} [args.depthAscending=true]
     * @param {Function} [args.onVolumeReady] - (values, volumeInfo) => void
     *                                          volumeInfo = {nLat, nLon, nDepth, lats, lons, depths}
     * @param {Function} [args.onProgress]    - (completed, total, message) => void
     *                                          fires: (0,1,'sending'), (1,1,'done')
     * @returns {Promise<{slicesCompleted: number, totalSlices: number, aborted: boolean, bytes: number}>}
     */
    async stream({
        serverUrl,
        datasetId,
        variable,
        timeISO,
        depthValues,
        depthIndices,
        depthStride = 1,
        latMin,
        latMax,
        lonMin,
        lonMax,
        latStride,
        lonStride,
        latAscending = true,
        lonAscending = true,
        depthAscending = true,
        onVolumeReady,
        onProgress,
    }) {
        // Preserve any in-flight controller (runWithConcurrency shares one
        // loader across N parallel tasks — do NOT abort siblings here).
        const ctrl = this._ensureController();
        const signal = ctrl.signal;

        if (!depthIndices?.length) {
            throw new Error('stream(): depthIndices is empty — nothing to fetch');
        }

        // Depth endpoints: shallowest + deepest in the user's selection.
        // ERDDAP fills the intermediate cells at `depthStride` density.
        const dFirst = depthValues[depthIndices[0]];
        const dLast = depthValues[depthIndices[depthIndices.length - 1]];
        const depthMin = Math.min(dFirst, dLast);
        const depthMax = Math.max(dFirst, dLast);
        const nDepthExpected = Math.max(
            1,
            Math.floor((depthIndices.length - 1) / Math.max(1, depthStride)) + 1,
        );

        // Crude voxel-count estimate for the size-budget check. lat/lon
        // counts are unknown pre-fetch (the caller's estimate is the only
        // signal we have) — but nDepth × est lat × est lon × 4 bytes is
        // accurate enough to gate pathologically-large whole-world queries
        // before the GET fires.
        const estLatCount = Math.max(1, Math.floor(Math.abs(latMax - latMin) * 8)); // 0.125° ≈ NCOM
        const estLonCount = Math.max(1, Math.floor(Math.abs(lonMax - lonMin) * 8));
        const estBytes = estLatCount * estLonCount * nDepthExpected * 4;
        if (estBytes > MAX_RESPONSE_BYTES) {
            const mb = (estBytes / (1024 * 1024)).toFixed(1);
            const budgetMb = (MAX_RESPONSE_BYTES / (1024 * 1024)).toFixed(0);
            throw this._enrichError(
                new Error(
                    `Volume subset too large: ~${mb} MB exceeds the ${budgetMb} MB single-request budget. ` +
                        `Narrow the geographic extent, or increase the stride, and try again.`,
                ),
                { estimatedBytes: estBytes, budgetBytes: MAX_RESPONSE_BYTES },
            );
        }

        const url = this.buildVolumeUrl({
            serverUrl,
            datasetId,
            variable,
            timeISO,
            depthMin,
            depthMax,
            depthStride,
            latMin,
            latMax,
            lonMin,
            lonMax,
            latStride,
            lonStride,
            latAscending,
            lonAscending,
            depthAscending,
        });

        onProgress?.(0, 1, `Requesting volume (${nDepthExpected} depths)...`);

        let response;
        try {
            response = await this._fetchWithRetry(url, signal);
        } catch (err) {
            if (err.name === 'AbortError') {
                log.info('Stream aborted by user');
                return { slicesCompleted: 0, totalSlices: 1, aborted: true, bytes: 0 };
            }
            log.error('Volume fetch failed permanently:', err);
            throw err;
        }
        const fromCache = response.statusText === 'OK (cache)';

        let json;
        try {
            json = await response.json();
        } catch (err) {
            throw this._enrichError(new Error(`Volume: invalid JSON — ${err.message}`), { url });
        }

        let parsed;
        try {
            parsed = this._parseVolume(json, variable);
        } catch (err) {
            const snippet = JSON.stringify(json).slice(0, 500);
            throw this._enrichError(err, { url, responseBody: snippet });
        }

        const bytes = parsed.values.byteLength;
        onVolumeReady?.(parsed.values, {
            nLat: parsed.nLat,
            nLon: parsed.nLon,
            nDepth: parsed.nDepth,
            lats: parsed.lats,
            lons: parsed.lons,
            depths: parsed.depths,
        });
        onProgress?.(1, 1, `Received ${(bytes / 1024).toFixed(0)} KB`);

        // Per-instance throttle: queue the next request by the configured delay
        // so back-to-back single-frame streams keep the ~1 req/s cadence.
        // `runWithConcurrency` reuses the same loader instance, so this
        // throttle naturally serialises competing frames without any extra
        // coordination. Cache hits skip the sleep — repeated streams of the
        // same subset should be instant (acceptance criterion 2).
        if (!signal.aborted && !fromCache) {
            try {
                await this._sleep(this.requestDelayMs, signal);
            } catch (err) {
                if (err.name !== 'AbortError') throw err;
            }
        }

        return { slicesCompleted: 1, totalSlices: 1, aborted: false, bytes, fromCache };
    }

    // ───────────────────────────────────────────────────────────────────
    // Currents (paired u+v) — single GET per time-frame, surface only
    // ───────────────────────────────────────────────────────────────────

    /**
     * Stream ONE time-frame of paired currents (water_u + water_v) at a
     * single depth level. Emits both component grids via `onFrameReady` —
     * downstream code converts to (speed, direction) and hands off to
     * S111Renderer. Shares the loader's throttle + cache with temp/sal
     * streaming so a Currents-then-Temp re-stream of the same subset is a
     * cache hit.
     *
     * Size budget: per-variable surface slab is `nLat × nLon × 4 B`; the
     * combined (u, v) response is roughly 2× that. We pre-gate against
     * MAX_RESPONSE_BYTES to refuse pathologically-large whole-world queries
     * before the GET fires.
     *
     * @param {Object} args
     * @param {string[]} args.variables            - e.g. ['water_u', 'water_v']
     * @param {number | null} args.surfaceDepth   - depth value to pin, or null for 2D-native
     * @param {Function} [args.onFrameReady]       - ({u, v, lats, lons, nLat, nLon}) => void
     * @param {Function} [args.onProgress]         - (completed, total, message) => void
     * @returns {Promise<{aborted: boolean, bytes: number, fromCache?: boolean}>}
     */
    async streamCurrentsSurface({
        serverUrl,
        datasetId,
        variables,
        timeISO,
        surfaceDepth,
        latMin,
        latMax,
        lonMin,
        lonMax,
        latStride,
        lonStride,
        latAscending = true,
        lonAscending = true,
        onFrameReady,
        onProgress,
    }) {
        // Share the loader's active controller with any sibling streams
        // (runWithConcurrency fires N of these in parallel per timeline).
        const ctrl = this._ensureController();
        const signal = ctrl.signal;

        if (!Array.isArray(variables) || variables.length < 2) {
            throw new Error('streamCurrentsSurface(): need at least 2 variables (u, v)');
        }

        const estLatCount = Math.max(1, Math.floor(Math.abs(latMax - latMin) * 8));
        const estLonCount = Math.max(1, Math.floor(Math.abs(lonMax - lonMin) * 8));
        // 2 variables × Float32 at a single depth level.
        const estBytes = estLatCount * estLonCount * variables.length * 4;
        if (estBytes > MAX_RESPONSE_BYTES) {
            const mb = (estBytes / (1024 * 1024)).toFixed(1);
            const budgetMb = (MAX_RESPONSE_BYTES / (1024 * 1024)).toFixed(0);
            throw this._enrichError(
                new Error(
                    `Currents subset too large: ~${mb} MB exceeds the ${budgetMb} MB single-request budget. ` +
                        `Narrow the geographic extent, or increase the stride, and try again.`,
                ),
                { estimatedBytes: estBytes, budgetBytes: MAX_RESPONSE_BYTES },
            );
        }

        const url = this.buildCurrentsSurfaceUrl({
            serverUrl,
            datasetId,
            variables,
            timeISO,
            surfaceDepth,
            latMin,
            latMax,
            lonMin,
            lonMax,
            latStride,
            lonStride,
            latAscending,
            lonAscending,
        });

        onProgress?.(0, 1, 'Requesting currents (u, v)...');

        let response;
        try {
            response = await this._fetchWithRetry(url, signal);
        } catch (err) {
            if (err.name === 'AbortError') {
                return { aborted: true, bytes: 0 };
            }
            throw err;
        }
        const fromCache = response.statusText === 'OK (cache)';

        let json;
        try {
            json = await response.json();
        } catch (err) {
            throw this._enrichError(new Error(`Currents: invalid JSON — ${err.message}`), { url });
        }

        let parsed;
        try {
            parsed = this._parseCurrentsSurface(json, variables);
        } catch (err) {
            const snippet = JSON.stringify(json).slice(0, 500);
            throw this._enrichError(err, { url, responseBody: snippet });
        }

        onFrameReady?.(parsed);
        const bytes = parsed.u.byteLength + parsed.v.byteLength;
        onProgress?.(1, 1, `Received ${(bytes / 1024).toFixed(0)} KB`);

        if (!signal.aborted && !fromCache) {
            try {
                await this._sleep(this.requestDelayMs, signal);
            } catch (err) {
                if (err.name !== 'AbortError') throw err;
            }
        }

        return { aborted: false, bytes, fromCache };
    }

    /**
     * Stream ONE time-frame of paired currents (water_u + water_v) across the
     * full selected depth column (C3 — 3D currents). Equivalent to
     * `streamCurrentsSurface` but emits `u` and `v` as 3D arrays in
     * `[z * nLat * nLon + y * nLon + x]` layout (same ordering as
     * ERDDAPStreamLoader._parseVolume) plus a `depths` axis that callers
     * use for trilinear interpolation inside the particle sampler.
     *
     * Size budget: `2 × nLat × nLon × nDepth × 4 B`. For NCOM Region 2 at
     * 2°×2° × 40 depths this is ~210 KB per frame — trivially within
     * MAX_RESPONSE_BYTES. We still pre-gate for pathological whole-world
     * queries.
     *
     * @param {Object} args
     * @param {string[]} args.variables
     * @param {Array<number>} args.depthValues  - all coord values from fetchCoordinate
     * @param {Array<number>} args.depthIndices - which indices to fetch (min..max span)
     * @param {number} [args.depthStride=1]     - server-side stride inside the span
     * @param {Function} [args.onFrameReady]    - ({u, v, lats, lons, depths, nLat, nLon, nDepth}) => void
     * @returns {Promise<{aborted: boolean, bytes: number, fromCache?: boolean}>}
     */
    async streamCurrentsVolume({
        serverUrl,
        datasetId,
        variables,
        timeISO,
        depthValues,
        depthIndices,
        depthStride = 1,
        latMin,
        latMax,
        lonMin,
        lonMax,
        latStride,
        lonStride,
        latAscending = true,
        lonAscending = true,
        depthAscending = true,
        onFrameReady,
        onProgress,
    }) {
        const ctrl = this._ensureController();
        const signal = ctrl.signal;

        if (!Array.isArray(variables) || variables.length < 2) {
            throw new Error('streamCurrentsVolume(): need at least 2 variables (u, v)');
        }
        if (!depthIndices?.length) {
            throw new Error('streamCurrentsVolume(): depthIndices is empty — nothing to fetch');
        }

        const dFirst = depthValues[depthIndices[0]];
        const dLast = depthValues[depthIndices[depthIndices.length - 1]];
        const depthMin = Math.min(dFirst, dLast);
        const depthMax = Math.max(dFirst, dLast);
        const nDepthExpected = Math.max(
            1,
            Math.floor((depthIndices.length - 1) / Math.max(1, depthStride)) + 1,
        );

        const estLatCount = Math.max(1, Math.floor(Math.abs(latMax - latMin) * 8));
        const estLonCount = Math.max(1, Math.floor(Math.abs(lonMax - lonMin) * 8));
        const estBytes = estLatCount * estLonCount * nDepthExpected * variables.length * 4;
        if (estBytes > MAX_RESPONSE_BYTES) {
            const mb = (estBytes / (1024 * 1024)).toFixed(1);
            const budgetMb = (MAX_RESPONSE_BYTES / (1024 * 1024)).toFixed(0);
            throw this._enrichError(
                new Error(
                    `Currents volume subset too large: ~${mb} MB exceeds the ${budgetMb} MB single-request budget. ` +
                        `Narrow the geographic extent or depth range, or increase a stride, and try again.`,
                ),
                { estimatedBytes: estBytes, budgetBytes: MAX_RESPONSE_BYTES },
            );
        }

        const url = this.buildCurrentsVolumeUrl({
            serverUrl,
            datasetId,
            variables,
            timeISO,
            depthMin,
            depthMax,
            depthStride,
            latMin,
            latMax,
            lonMin,
            lonMax,
            latStride,
            lonStride,
            latAscending,
            lonAscending,
            depthAscending,
        });

        onProgress?.(0, 1, `Requesting currents column (${nDepthExpected} depths)...`);

        let response;
        try {
            response = await this._fetchWithRetry(url, signal);
        } catch (err) {
            if (err.name === 'AbortError') return { aborted: true, bytes: 0 };
            throw err;
        }
        const fromCache = response.statusText === 'OK (cache)';

        let json;
        try {
            json = await response.json();
        } catch (err) {
            throw this._enrichError(new Error(`Currents volume: invalid JSON — ${err.message}`), { url });
        }

        let parsed;
        try {
            parsed = this._parseCurrentsVolume(json, variables);
        } catch (err) {
            const snippet = JSON.stringify(json).slice(0, 500);
            throw this._enrichError(err, { url, responseBody: snippet });
        }

        onFrameReady?.(parsed);
        const bytes = parsed.u.byteLength + parsed.v.byteLength;
        onProgress?.(1, 1, `Received ${(bytes / 1024).toFixed(0)} KB`);

        if (!signal.aborted && !fromCache) {
            try {
                await this._sleep(this.requestDelayMs, signal);
            } catch (err) {
                if (err.name !== 'AbortError') throw err;
            }
        }

        return { aborted: false, bytes, fromCache };
    }

    // ───────────────────────────────────────────────────────────────────
    // Surface streaming (single 2D fetch, no chunking)
    // ───────────────────────────────────────────────────────────────────

    /**
     * Fetch a single 2D surface (no depth dimension). One request total.
     * Missing cells are NaN.
     * @returns {Promise<{values: Float32Array, nLat: number, nLon: number, lats: number[], lons: number[]}>}
     */
    async fetchSurface(args) {
        const ctrl = this._ensureController();
        const url = this.buildSurfaceUrl(args);
        log.info('Fetching 2D surface:', url);
        const res = await this._fetchWithRetry(url, ctrl.signal);
        const json = await res.json();
        return this._parseSlice(json, args.variable, NaN);
    }

    // ───────────────────────────────────────────────────────────────────
    // Extent probe
    // ───────────────────────────────────────────────────────────────────

    /**
     * Coarse min/max probe — fire ONE griddap request at low stride and scan
     * the JSON response for the finite-value extent. Used by the RemoteDataPanel
     * Value-Range sub-slider when a parameter lacks actual_range metadata: the
     * probe seeds the slider with real, data-derived bounds instead of leaving
     * the user at a manual-entry dead-end.
     *
     * Does NOT zero-fill NaN the way `_parseVolume` / `_parseSlice` do — the
     * probe needs to honestly distinguish finite ocean values from land/fill
     * cells so a land-heavy probe region returns `samples < minSamples`
     * (triggering the caller's heuristic fallback) rather than an extent
     * polluted with a spurious 0.
     *
     * Surface vs volume: pass depthMin/depthMax to probe a single volume
     * slice (typically the surface — depth index 0); omit them to probe a
     * 2D surface dataset. The rest of the args mirrors `stream()`.
     *
     * @param {Object} args - Geographic/temporal subset + optional depth pin.
     *   `minSamples` defaults to 50 — below that the probe returns null.
     * @returns {Promise<{min: number, max: number, samples: number} | null>}
     *   Null when the response is unparseable, has no finite samples, or the
     *   finite span collapses to a single value (max <= min).
     */
    async probeMinMax({
        serverUrl,
        datasetId,
        variable,
        timeISO,
        depthMin,
        depthMax,
        depthStride = 1,
        latMin,
        latMax,
        lonMin,
        lonMax,
        latStride,
        lonStride,
        latAscending = true,
        lonAscending = true,
        depthAscending = true,
        minSamples = 50,
    }) {
        const ctrl = this._ensureController();
        const url =
            depthMin === undefined || depthMax === undefined
                ? this.buildSurfaceUrl({
                      serverUrl,
                      datasetId,
                      variable,
                      timeISO,
                      latMin,
                      latMax,
                      lonMin,
                      lonMax,
                      latStride,
                      lonStride,
                      latAscending,
                      lonAscending,
                  })
                : this.buildVolumeUrl({
                      serverUrl,
                      datasetId,
                      variable,
                      timeISO,
                      depthMin,
                      depthMax,
                      depthStride,
                      latMin,
                      latMax,
                      lonMin,
                      lonMax,
                      latStride,
                      lonStride,
                      latAscending,
                      lonAscending,
                      depthAscending,
                  });
        log.info(`Probing extents: ${url.slice(-160)}`);
        const res = await this._fetchWithRetry(url, ctrl.signal);
        let json;
        try {
            json = await res.json();
        } catch (err) {
            throw this._enrichError(new Error(`Probe: invalid JSON — ${err.message}`), { url });
        }
        const table = json?.table;
        if (!table || !Array.isArray(table.rows) || !Array.isArray(table.columnNames)) {
            return null;
        }
        const idxVar = table.columnNames.indexOf(variable);
        if (idxVar === -1) return null;
        let min = Infinity;
        let max = -Infinity;
        let samples = 0;
        for (const row of table.rows) {
            const raw = row[idxVar];
            // ERDDAP emits null for fill/NaN cells — `Number(null) === 0`
            // would sneak past `Number.isFinite` and poison the extent.
            if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
            if (raw < min) min = raw;
            if (raw > max) max = raw;
            samples++;
        }
        if (samples < minSamples || !Number.isFinite(min) || !Number.isFinite(max) || !(max > min)) {
            return null;
        }
        return { min, max, samples };
    }

    // ───────────────────────────────────────────────────────────────────
    // Internals
    // ───────────────────────────────────────────────────────────────────

    /**
     * Fetch with exponential backoff on 429 (Too Many Requests) and 503 (Service Unavailable).
     * Network errors also trigger backoff. Returns the Response on success.
     * @private
     */
    async _fetchWithRetry(url, signal) {
        // Fixture replay — return a fake Response wrapping the recorded JSON
        // before any retry logic runs. Skips throttle + backoff entirely.
        if (_fixtureKey) {
            const fixtureJson = await _fixtureLookup(url);
            if (fixtureJson) return _makeFixtureResponse(fixtureJson);
        }
        // Cache hit — replay the stored body as a synthetic Response. The
        // cache is a module-level singleton shared across all loader
        // instances, so parallel frame streams naturally benefit from one
        // another's writes (S9 commit 2).
        const cached = await erddapResponseCache.get(url).catch(() => null);
        if (cached) {
            log.info(`Cache hit (${(cached.byteLength / 1024).toFixed(0)} KB): ${url.slice(-120)}`);
            return new Response(cached, {
                status: 200,
                statusText: 'OK (cache)',
                headers: { 'Content-Type': 'application/json; charset=utf-8' },
            });
        }
        // Header policy: browsers strip `User-Agent` from fetch(), and
        // `Accept: application/json` is CORS-safelisted (no preflight). A
        // custom `X-PRISM-Client` header DOES trigger preflight, and NCEI's
        // Tomcat rejects OPTIONS for the griddap endpoint with a
        // NetworkError — tested S9, 2026-04-18. So client attribution is
        // effectively impossible from a browser fetch(); we send `Accept`
        // only.
        const fetchOpts = {
            signal,
            headers: {
                Accept: 'application/json',
            },
        };
        let attempt = 0;
        while (true) {
            if (signal.aborted) {
                throw new DOMException('Aborted', 'AbortError');
            }
            try {
                const res = await fetch(url, fetchOpts);
                if (res.status === 429 || res.status === 503) {
                    attempt++;
                    if (attempt > this.maxRetries) {
                        const body = await res.text().catch(() => '<unreadable>');
                        throw this._enrichError(
                            new Error(`Server unavailable after ${attempt} retries (HTTP ${res.status})`),
                            { url, httpStatus: res.status, responseBody: body, contentType: res.headers.get('content-type') }
                        );
                    }
                    const wait = this.backoffBaseMs * Math.pow(2, attempt - 1);
                    log.warn(`HTTP ${res.status}; backing off ${wait}ms (attempt ${attempt}/${this.maxRetries})`);
                    await this._sleep(wait, signal);
                    continue;
                }
                if (!res.ok) {
                    // Non-retriable HTTP error — capture body for debugging and stop.
                    const body = await res.text().catch(() => '<unreadable>');
                    throw this._enrichError(new Error(`HTTP ${res.status}: ${res.statusText}`), {
                        url,
                        httpStatus: res.status,
                        responseBody: body,
                        contentType: res.headers.get('content-type'),
                    });
                }
                // Consume the body once, cache it, and hand the caller a
                // fresh Response built from the buffer. Consuming here lets
                // us write-through without needing .clone() (the caller will
                // still call .json() on the synthetic Response).
                const buf = await res.arrayBuffer();
                erddapResponseCache.put(url, buf).catch(() => {});
                return new Response(buf, {
                    status: 200,
                    statusText: 'OK',
                    headers: { 'Content-Type': 'application/json; charset=utf-8' },
                });
            } catch (err) {
                if (err.name === 'AbortError') throw err;
                // Already-enriched HTTP errors (queryUrl present) are terminal — don't retry.
                if (err.queryUrl) throw err;
                attempt++;
                if (attempt > this.maxRetries) {
                    throw this._enrichError(new Error(`Network error: ${err.message}`), { url });
                }
                const wait = this.backoffBaseMs * Math.pow(2, attempt - 1);
                log.warn(`Network error: ${err.message}; retrying in ${wait}ms (attempt ${attempt}/${this.maxRetries})`);
                await this._sleep(wait, signal);
            }
        }
    }

    /**
     * Attach debugging context (queryUrl, httpStatus, responseBody, contentType)
     * to an Error so the UI can surface it in an error dialog. If the response
     * body is HTML (per Content-Type), duplicate it onto `responseBodyHTML` so
     * the dialog can render it in a sandboxed iframe instead of a raw `<pre>`.
     * @private
     */
    _enrichError(err, { url, httpStatus, responseBody, contentType, estimatedBytes, budgetBytes } = {}) {
        if (url !== undefined) err.queryUrl = url;
        if (httpStatus !== undefined) err.httpStatus = httpStatus;
        if (responseBody !== undefined) err.responseBody = responseBody;
        if (contentType !== undefined) err.contentType = contentType;
        if (estimatedBytes !== undefined) err.estimatedBytes = estimatedBytes;
        if (budgetBytes !== undefined) err.budgetBytes = budgetBytes;
        if (
            typeof responseBody === 'string' &&
            typeof contentType === 'string' &&
            /text\/html/i.test(contentType)
        ) {
            err.responseBodyHTML = responseBody;
        }
        return err;
    }

    /**
     * Parse one ERDDAP griddap JSON response into a flat lat-major Float32Array.
     * Response shape: { table: { columnNames, rows: [[time, depth, lat, lon, value], ...] } }
     * The lat/lon dimensions are inferred from distinct values in column order.
     *
     * @private
     */
    _parseSlice(json, variable, missing = 0) {
        const table = json?.table;
        if (!table || !Array.isArray(table.rows) || !Array.isArray(table.columnNames)) {
            throw new Error('Invalid griddap JSON: missing table.rows or table.columnNames');
        }
        const cols = table.columnNames;
        const { lat: idxLat = -1, lon: idxLon = -1 } = this._axisColumns(table, [variable]);
        const idxVar = cols.indexOf(variable);

        if (idxLat === -1 || idxLon === -1 || idxVar === -1) {
            throw new Error(`Missing expected columns in [${cols.join(',')}]; need latitude, longitude, ${variable}`);
        }

        // Rows arrive in row-major order (lat-major, lon innermost). Build distinct
        // coordinate lists by walking rows; each new value gets a sequential index.
        const latSet = new Map();
        const lonSet = new Map();
        for (const row of table.rows) {
            const lat = Number(row[idxLat]);
            const lon = Number(row[idxLon]);
            if (!latSet.has(lat)) latSet.set(lat, latSet.size);
            if (!lonSet.has(lon)) lonSet.set(lon, lonSet.size);
        }
        const lats = [...latSet.keys()];
        const lons = [...lonSet.keys()];
        const nLat = lats.length;
        const nLon = lons.length;

        const values = new Float32Array(nLat * nLon);
        for (const row of table.rows) {
            const lat = Number(row[idxLat]);
            const lon = Number(row[idxLon]);
            // ERDDAP writes NaN cells as null (Number(null) would be 0)
            const v = row[idxVar] === null ? NaN : Number(row[idxVar]);
            const i = latSet.get(lat);
            const j = lonSet.get(lon);
            // NaN/fill values become `missing` — 0 for the DVR shader, which treats 0 as transparent
            values[i * nLon + j] = Number.isFinite(v) ? v : missing;
        }

        return { values, lats, lons, nLat, nLon };
    }

    /**
     * Parse a whole-volume griddap response (S9) — a single request that
     * returns `nDepth × nLat × nLon` rows for one time-frame. The response
     * shape is identical to `_parseSlice` (same columnNames + row-per-voxel),
     * but now carries a third distinct-coordinate (`depth`).
     *
     * Griddap emits rows in outer→inner dim order: time outer, then depth,
     * then latitude, then longitude innermost. We walk rows twice — once to
     * discover the distinct coordinate lists (preserving server order), once
     * to populate the flat `Float32Array`. For 5M voxels this is ~15M Number()
     * conversions — heavy but one-shot per frame and well within budget.
     *
     * Output layout: `values[z * nLon * nLat + y * nLon + x]` — matches the
     * pre-S9 per-slice ingest layout so downstream consumers (lat-flip,
     * value normalisation, progressive upload) need no changes.
     *
     * @private
     */
    _parseVolume(json, variable) {
        const table = json?.table;
        if (!table || !Array.isArray(table.rows) || !Array.isArray(table.columnNames)) {
            throw new Error('Invalid griddap JSON: missing table.rows or table.columnNames');
        }
        const cols = table.columnNames;
        const { depth: idxDepth = -1, lat: idxLat = -1, lon: idxLon = -1 } = this._axisColumns(table, [variable]);
        const idxVar = cols.indexOf(variable);

        if (idxDepth === -1 || idxLat === -1 || idxLon === -1 || idxVar === -1) {
            throw new Error(
                `Missing expected columns in [${cols.join(',')}]; need depth, latitude, longitude, ${variable}`,
            );
        }

        // Distinct coordinate sets — preserve server storage order.
        const depthMap = new Map();
        const latMap = new Map();
        const lonMap = new Map();
        for (const row of table.rows) {
            const d = Number(row[idxDepth]);
            const la = Number(row[idxLat]);
            const lo = Number(row[idxLon]);
            if (!depthMap.has(d)) depthMap.set(d, depthMap.size);
            if (!latMap.has(la)) latMap.set(la, latMap.size);
            if (!lonMap.has(lo)) lonMap.set(lo, lonMap.size);
        }
        const depths = [...depthMap.keys()];
        const lats = [...latMap.keys()];
        const lons = [...lonMap.keys()];
        const nDepth = depths.length;
        const nLat = lats.length;
        const nLon = lons.length;

        const values = new Float32Array(nLon * nLat * nDepth);
        const sliceSize = nLon * nLat;
        for (const row of table.rows) {
            const d = Number(row[idxDepth]);
            const la = Number(row[idxLat]);
            const lo = Number(row[idxLon]);
            const v = Number(row[idxVar]);
            const zi = depthMap.get(d);
            const yi = latMap.get(la);
            const xi = lonMap.get(lo);
            // NaN/fill values become 0 — the DVR shader treats 0 as transparent
            values[zi * sliceSize + yi * nLon + xi] = Number.isFinite(v) ? v : 0;
        }

        return { values, depths, lats, lons, nDepth, nLat, nLon };
    }

    /**
     * Parse a paired (u, v) currents griddap response at a single time/depth
     * into two flat Float32Arrays in `[row * nLon + col]` layout. Row 0 is
     * the first latitude the server emitted (native storage order); callers
     * handle ascending-vs-descending flips as needed for rendering.
     *
     * NaN/fill cells become the IHO S-100 sentinel `-9999` so downstream
     * code can distinguish land/masked cells (truly no-data) from real
     * zero-flow water cells — both previously collapsed to `0`, which
     * forced the velocity samplers to rely on a `spd < 0.01 m/s`
     * threshold that also caught legitimate slow deep currents. With
     * the sentinel preserved, the downstream `spd <= noData + 1` gate
     * filters only real no-data cells; slow currents render as they
     * should.
     *
     * Expected columnNames: `[time, (depth,) latitude, longitude, water_u,
     * water_v]` — depth is optional for 2D-native datasets.
     *
     * @private
     */
    _parseCurrentsSurface(json, variables) {
        const table = json?.table;
        if (!table || !Array.isArray(table.rows) || !Array.isArray(table.columnNames)) {
            throw new Error('Invalid griddap JSON: missing table.rows or table.columnNames');
        }
        const cols = table.columnNames;
        const { lat: idxLat = -1, lon: idxLon = -1 } = this._axisColumns(table, variables);
        const idxU = cols.indexOf(variables[0]);
        const idxV = cols.indexOf(variables[1]);
        if (idxLat === -1 || idxLon === -1 || idxU === -1 || idxV === -1) {
            throw new Error(
                `Missing columns in [${cols.join(',')}]; need latitude, longitude, ${variables.join(', ')}`,
            );
        }

        const latMap = new Map();
        const lonMap = new Map();
        for (const row of table.rows) {
            const la = Number(row[idxLat]);
            const lo = Number(row[idxLon]);
            if (!latMap.has(la)) latMap.set(la, latMap.size);
            if (!lonMap.has(lo)) lonMap.set(lo, lonMap.size);
        }
        const lats = [...latMap.keys()];
        const lons = [...lonMap.keys()];
        const nLat = lats.length;
        const nLon = lons.length;

        const uArr = new Float32Array(nLat * nLon);
        const vArr = new Float32Array(nLat * nLon);
        for (const row of table.rows) {
            const la = Number(row[idxLat]);
            const lo = Number(row[idxLon]);
            const uv = Number(row[idxU]);
            const vv = Number(row[idxV]);
            const yi = latMap.get(la);
            const xi = lonMap.get(lo);
            uArr[yi * nLon + xi] = Number.isFinite(uv) ? uv : -9999;
            vArr[yi * nLon + xi] = Number.isFinite(vv) ? vv : -9999;
        }

        return { u: uArr, v: vArr, lats, lons, nLat, nLon };
    }

    /**
     * Parse a paired (u, v) 3D griddap response into two Float32Arrays in
     * `[z * nLat * nLon + y * nLon + x]` layout (same ordering as
     * `_parseVolume`). Expected columnNames:
     * `[time, depth, latitude, longitude, water_u, water_v]`.
     * NaN/fill cells become the IHO sentinel `-9999` so the downstream
     * velocity sampler can keep slow deep currents (e.g. 0.001 m/s thermo-
     * haline) visible while still rejecting land/masked cells.
     * @private
     */
    _parseCurrentsVolume(json, variables) {
        const table = json?.table;
        if (!table || !Array.isArray(table.rows) || !Array.isArray(table.columnNames)) {
            throw new Error('Invalid griddap JSON: missing table.rows or table.columnNames');
        }
        const cols = table.columnNames;
        const { depth: idxDepth = -1, lat: idxLat = -1, lon: idxLon = -1 } = this._axisColumns(table, variables);
        const idxU = cols.indexOf(variables[0]);
        const idxV = cols.indexOf(variables[1]);
        if (idxDepth === -1 || idxLat === -1 || idxLon === -1 || idxU === -1 || idxV === -1) {
            throw new Error(
                `Missing columns in [${cols.join(',')}]; need depth, latitude, longitude, ${variables.join(', ')}`,
            );
        }

        const depthMap = new Map();
        const latMap = new Map();
        const lonMap = new Map();
        for (const row of table.rows) {
            const d = Number(row[idxDepth]);
            const la = Number(row[idxLat]);
            const lo = Number(row[idxLon]);
            if (!depthMap.has(d)) depthMap.set(d, depthMap.size);
            if (!latMap.has(la)) latMap.set(la, latMap.size);
            if (!lonMap.has(lo)) lonMap.set(lo, lonMap.size);
        }
        const depths = [...depthMap.keys()];
        const lats = [...latMap.keys()];
        const lons = [...lonMap.keys()];
        const nDepth = depths.length;
        const nLat = lats.length;
        const nLon = lons.length;

        const total = nDepth * nLat * nLon;
        const uArr = new Float32Array(total);
        const vArr = new Float32Array(total);
        const sliceSize = nLat * nLon;
        for (const row of table.rows) {
            const d = Number(row[idxDepth]);
            const la = Number(row[idxLat]);
            const lo = Number(row[idxLon]);
            const uv = Number(row[idxU]);
            const vv = Number(row[idxV]);
            const zi = depthMap.get(d);
            const yi = latMap.get(la);
            const xi = lonMap.get(lo);
            const k = zi * sliceSize + yi * nLon + xi;
            uArr[k] = Number.isFinite(uv) ? uv : -9999;
            vArr[k] = Number.isFinite(vv) ? vv : -9999;
        }

        return { u: uArr, v: vArr, lats, lons, depths, nLat, nLon, nDepth };
    }

    /**
     * Column of each axis in a griddap response: the dataset's axis
     * variables when the loader knows them, else what the CF resolver makes
     * of each other column's name and units.
     * @param {{columnNames: string[], columnUnits?: string[]}} table
     * @param {string[]} variables - The data columns asked for
     * @returns {Partial<Record<'lat'|'lon'|'depth'|'time', number>>}
     * @private
     */
    _axisColumns(table, variables) {
        const cols = table.columnNames;
        const units = table.columnUnits || [];
        const found = {};
        for (const [kind, name] of Object.entries(this._axes || {})) {
            const i = cols.indexOf(name);
            if (i !== -1) found[kind] = i;
        }
        const taken = new Set(Object.values(found));
        cols.forEach((name, i) => {
            if (taken.has(i) || variables.includes(name)) return;
            const kind = resolveAxis(name, { units: units[i] });
            if (kind && found[kind] === undefined) found[kind] = i;
        });
        return found;
    }

    /** Cancellable sleep — rejects with AbortError if the signal aborts. */
    _sleep(ms, signal) {
        return new Promise((resolve, reject) => {
            const t = setTimeout(resolve, ms);
            if (signal) {
                if (signal.aborted) {
                    clearTimeout(t);
                    reject(new DOMException('Aborted', 'AbortError'));
                    return;
                }
                signal.addEventListener(
                    'abort',
                    () => {
                        clearTimeout(t);
                        reject(new DOMException('Aborted', 'AbortError'));
                    },
                    { once: true }
                );
            }
        });
    }
}

export default ERDDAPStreamLoader;
