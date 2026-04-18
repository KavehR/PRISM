/**
 * ERDDAPStreamLoader.js - Streaming griddap loader for progressive 3D texture fill
 *
 * Builds griddap URLs and fetches volumetric data one depth-slice at a time,
 * applying throttling and exponential backoff so public ERDDAP servers are not
 * overloaded. Each slice arrives as a 2D lat×lon grid that the caller copies
 * into a pre-allocated 3D Float32Array.
 *
 * Workflow:
 *   1. fetchCoordinate() — discover dimension values (e.g. 40 depth levels)
 *   2. stream() — sequential per-depth-slice GETs, each invokes onSliceReady()
 *
 * Cancellation: abort() stops any in-flight fetch and the throttling sleep.
 *
 * @license MIT
 */

import { createLogger } from '../../utils/Logger.js';

const log = createLogger('ERDDAPStreamLoader');

/** Default throttle: ~1 req/s to be courteous to public ERDDAP servers. */
const DEFAULT_REQUEST_DELAY_MS = 1100;
/** Max retries before giving up on a slice. */
const DEFAULT_MAX_RETRIES = 5;
/** Base for exponential backoff: 2s, 4s, 8s, 16s, 32s. */
const DEFAULT_BACKOFF_BASE_MS = 2000;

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
    constructor(options = {}) {
        this.requestDelayMs = options.requestDelayMs ?? DEFAULT_REQUEST_DELAY_MS;
        this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
        this.backoffBaseMs = options.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS;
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
     * @param {string} dimName - 'depth', 'latitude', 'longitude', 'time', etc.
     * @returns {Promise<Array<number|string>>}
     */
    async fetchCoordinate(serverUrl, datasetId, dimName) {
        const ctrl = this._ensureController();
        const base = serverUrl.replace(/\/$/, '');
        const url = `${base}/griddap/${datasetId}.json?${encodeURIComponent(dimName)}`;
        log.info(`Fetching coordinate: ${dimName}`);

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
        const t = `[(${timeISO}):1:(${timeISO})]`;
        const [latStart, latEnd] = latAscending ? [latMin, latMax] : [latMax, latMin];
        const [lonStart, lonEnd] = lonAscending ? [lonMin, lonMax] : [lonMax, lonMin];
        const lat = `[(${latStart}):${latStride}:(${latEnd})]`;
        const lon = `[(${lonStart}):${lonStride}:(${lonEnd})]`;
        return _encodeGriddapBrackets(`${base}/griddap/${datasetId}.json?${variable}${t}${lat}${lon}`);
    }

    // ───────────────────────────────────────────────────────────────────
    // Streaming: one fetch per depth slice with throttle + backoff
    // ───────────────────────────────────────────────────────────────────

    /**
     * Stream a 3D volume slice-by-slice.
     *
     * @param {Object} args
     * @param {string} args.serverUrl
     * @param {string} args.datasetId
     * @param {string} args.variable          - parameter name (e.g. 'water_temp')
     * @param {string} args.timeISO           - single ISO timestamp
     * @param {Array<number>} args.depthValues - all depth coord values (from fetchCoordinate)
     * @param {Array<number>} args.depthIndices - which depth indices to actually fetch
     * @param {number} args.latMin
     * @param {number} args.latMax
     * @param {number} args.lonMin
     * @param {number} args.lonMax
     * @param {number} args.latStride
     * @param {number} args.lonStride
     * @param {Function} [args.onSliceReady]  - (sliceOrdinal, valuesFlat, sliceInfo) => void
     *                                          sliceInfo = {nLat, nLon, lats, lons, depthValue, depthIdx, totalSlices}
     * @param {Function} [args.onProgress]    - (completed, total, message) => void
     * @returns {Promise<{slicesCompleted: number, totalSlices: number, aborted: boolean}>}
     */
    async stream({
        serverUrl,
        datasetId,
        variable,
        timeISO,
        depthValues,
        depthIndices,
        latMin,
        latMax,
        lonMin,
        lonMax,
        latStride,
        lonStride,
        latAscending = true,
        lonAscending = true,
        onSliceReady,
        onProgress,
    }) {
        // Fresh controller for this stream — abort() invalidates the old one.
        this.abort();
        const ctrl = this._ensureController();
        const signal = ctrl.signal;

        const total = depthIndices.length;
        let completed = 0;

        for (let i = 0; i < depthIndices.length; i++) {
            if (signal.aborted) break;

            const depthIdx = depthIndices[i];
            const depthValue = depthValues[depthIdx];

            const url = this.buildSliceUrl({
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
                latAscending,
                lonAscending,
            });

            onProgress?.(completed, total, `Slice ${completed + 1}/${total} — depth ${depthValue?.toFixed?.(0) ?? depthValue} m`);

            let response;
            try {
                response = await this._fetchWithRetry(url, signal);
            } catch (err) {
                if (err.name === 'AbortError') {
                    log.info('Stream aborted by user');
                    break;
                }
                log.error(`Slice ${depthIdx} failed permanently:`, err);
                throw err;
            }

            let json;
            try {
                json = await response.json();
            } catch (err) {
                log.error(`Slice ${depthIdx}: failed to parse JSON`, err);
                throw this._enrichError(new Error(`Slice ${depthIdx}: invalid JSON — ${err.message}`), { url });
            }

            let parsed;
            try {
                parsed = this._parseSlice(json, variable);
            } catch (err) {
                const snippet = JSON.stringify(json).slice(0, 500);
                throw this._enrichError(err, { url, responseBody: snippet });
            }
            onSliceReady?.(i, parsed.values, {
                nLat: parsed.nLat,
                nLon: parsed.nLon,
                lats: parsed.lats,
                lons: parsed.lons,
                depthValue,
                depthIdx,
                totalSlices: total,
            });

            completed++;

            // Throttle: wait between requests (skip after the last one)
            if (completed < total && !signal.aborted) {
                try {
                    await this._sleep(this.requestDelayMs, signal);
                } catch (err) {
                    if (err.name === 'AbortError') break;
                    throw err;
                }
            }
        }

        const aborted = signal.aborted;
        onProgress?.(completed, total, aborted ? 'Cancelled' : 'Done');

        return { slicesCompleted: completed, totalSlices: total, aborted };
    }

    // ───────────────────────────────────────────────────────────────────
    // Surface streaming (single 2D fetch, no chunking)
    // ───────────────────────────────────────────────────────────────────

    /**
     * Fetch a single 2D surface (no depth dimension). One request total.
     * @returns {Promise<{values: Float32Array, nLat: number, nLon: number, lats: number[], lons: number[]}>}
     */
    async fetchSurface(args) {
        const ctrl = this._ensureController();
        const url = this.buildSurfaceUrl(args);
        log.info('Fetching 2D surface:', url);
        const res = await this._fetchWithRetry(url, ctrl.signal);
        const json = await res.json();
        return this._parseSlice(json, args.variable);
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
        let attempt = 0;
        while (true) {
            if (signal.aborted) {
                throw new DOMException('Aborted', 'AbortError');
            }
            try {
                const res = await fetch(url, { signal });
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
                return res;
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
    _enrichError(err, { url, httpStatus, responseBody, contentType } = {}) {
        if (url !== undefined) err.queryUrl = url;
        if (httpStatus !== undefined) err.httpStatus = httpStatus;
        if (responseBody !== undefined) err.responseBody = responseBody;
        if (contentType !== undefined) err.contentType = contentType;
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
    _parseSlice(json, variable) {
        const table = json?.table;
        if (!table || !Array.isArray(table.rows) || !Array.isArray(table.columnNames)) {
            throw new Error('Invalid griddap JSON: missing table.rows or table.columnNames');
        }
        const cols = table.columnNames;
        const idxLat = this._findColumn(cols, ['latitude', 'lat', 'y']);
        const idxLon = this._findColumn(cols, ['longitude', 'lon', 'x']);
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
            const v = Number(row[idxVar]);
            const i = latSet.get(lat);
            const j = lonSet.get(lon);
            // NaN/fill values become 0 — the DVR shader treats 0 as transparent
            values[i * nLon + j] = Number.isFinite(v) ? v : 0;
        }

        return { values, lats, lons, nLat, nLon };
    }

    _findColumn(cols, candidates) {
        for (const c of candidates) {
            const i = cols.indexOf(c);
            if (i !== -1) return i;
        }
        // Try case-insensitive fallback
        const lc = cols.map((c) => c.toLowerCase());
        for (const c of candidates) {
            const i = lc.indexOf(c.toLowerCase());
            if (i !== -1) return i;
        }
        return -1;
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
