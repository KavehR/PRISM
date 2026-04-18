/**
 * ERDDAPCanonicalInfo.js — Pre-flight canonical metadata fetcher for ERDDAP datasets.
 *
 * Why this exists:
 *   ERDDAP's `.info/index.json` (used by ERDDAPLoader) gives us variable ranges
 *   but does NOT surface axis storage ORDER. Some datasets store latitude
 *   descending (90° → −90°), and if we send an URL with latitude ascending
 *   the server either rejects it (HTTP 400) or silently returns an empty grid.
 *
 *   This loader fetches `.das` (the Dataset Attribute Structure — a small text
 *   document) and parses the raw `actual_range` tuples in their native order.
 *   From that we derive `ascending = first <= second`.
 *
 * Shape of returned object:
 *   {
 *     axes: {
 *       time?:  { name, actual_range: [min,max], storageOrder: [first,last], ascending, units },
 *       depth?: { ... },
 *       lat?:   { ... },
 *       lon?:   { ... },
 *     },
 *     variables: { <varName>: { actual_range?, _FillValue?, units?, long_name? } },
 *     global: { <attrName>: <value> },
 *   }
 *
 * Caching: keyed by `${serverUrl}||${datasetId}` for the lifetime of this
 * instance (typically the ERDDAPAdapter lives for the whole session).
 *
 * @license MIT
 */

import { createLogger } from '../../utils/Logger.js';

const log = createLogger('ERDDAPCanonicalInfo');

export class ERDDAPCanonicalInfo {
    constructor() {
        this._cache = new Map();
        this._inflight = new Map(); // dedupe concurrent requests for the same key
    }

    _key(serverUrl, datasetId) {
        return `${serverUrl}||${datasetId}`;
    }

    /**
     * Fetch and parse the .das document for a dataset.
     * Returns the cached result if previously fetched.
     * @param {string} serverUrl
     * @param {string} datasetId
     * @param {AbortSignal} [signal]
     * @returns {Promise<Object>} canonical info (see file header for shape)
     */
    async fetch(serverUrl, datasetId, signal) {
        const key = this._key(serverUrl, datasetId);
        if (this._cache.has(key)) return this._cache.get(key);
        if (this._inflight.has(key)) return this._inflight.get(key);

        const base = serverUrl.replace(/\/$/, '');
        const url = `${base}/griddap/${datasetId}.das`;
        log.info(`Fetching canonical info: ${url}`);

        const p = (async () => {
            const res = await fetch(url, { signal });
            if (!res.ok) {
                const body = await res.text().catch(() => '<unreadable>');
                const err = new Error(
                    `ERDDAPCanonicalInfo: ${datasetId}.das → HTTP ${res.status}: ${res.statusText}`
                );
                err.queryUrl = url;
                err.httpStatus = res.status;
                err.responseBody = body;
                err.contentType = res.headers.get('content-type');
                if (/text\/html/i.test(err.contentType || '')) err.responseBodyHTML = body;
                throw err;
            }
            const text = await res.text();
            const parsed = this._parseDas(text);
            this._cache.set(key, parsed);
            return parsed;
        })();

        this._inflight.set(key, p);
        try {
            return await p;
        } finally {
            this._inflight.delete(key);
        }
    }

    /** Return cached entry without fetching (or null). */
    getCached(serverUrl, datasetId) {
        return this._cache.get(this._key(serverUrl, datasetId)) || null;
    }

    clear() {
        this._cache.clear();
    }

    // ───────────────────────────────────────────────────────────────────
    // DAS parser
    // ───────────────────────────────────────────────────────────────────

    /**
     * Parse the ERDDAP DAS (Dataset Attribute Structure) text format.
     *
     * Format (simplified):
     *   Attributes {
     *    s {
     *     <varName> {
     *       <Type> <attrName> <value>[, <value> ...];
     *       ...
     *     }
     *     ...
     *    }
     *    NC_GLOBAL {
     *       ...
     *    }
     *   }
     *
     * The parser is a tiny brace-depth state machine. It handles one block
     * open/close per line — the canonical ERDDAP DAS output respects that
     * shape, so no token-level parser is needed.
     *
     * @private
     */
    _parseDas(text) {
        const result = { axes: {}, variables: {}, global: {} };
        const stack = []; // names of currently-open blocks, bottom→top
        const lines = text.split(/\r?\n/);

        for (let raw of lines) {
            const line = raw.trim();
            if (!line) continue;

            // Block open: "name {" (name is \w+, underscores allowed)
            const open = line.match(/^([A-Za-z_][\w.]*)\s*\{$/);
            if (open) {
                stack.push(open[1]);
                continue;
            }
            // Block close: "}" (sometimes with trailing semicolon)
            if (line === '}' || line === '};') {
                stack.pop();
                continue;
            }

            // Identify the current containing block.
            //
            // ERDDAP emits two DAS layouts in the wild:
            //   (A) `Attributes { <varName> { ... } NC_GLOBAL { ... } }`       ← NCOM, most gridded datasets
            //   (B) `Attributes { s { <varName> { ... } } NC_GLOBAL { ... } }` ← DAP2 DDS-style, some tabledap
            // We accept both. NC_GLOBAL is always 1 level under Attributes; any
            // other direct or s-wrapped child is a variable block.
            if (stack.length < 2 || stack[0] !== 'Attributes') continue;
            const parent = stack[stack.length - 1];

            if (parent === 'NC_GLOBAL') {
                const attr = this._parseAttrLine(line);
                if (attr) result.global[attr.name] = attr.value;
                continue;
            }
            if (parent === 's' || parent === 'Attributes') {
                // Attribute line sits directly in a wrapper — skip (no var context).
                continue;
            }
            // Must be a variable block (layout A: depth 2, or layout B: depth 3 under `s`).
            const inVariableBlock =
                stack.length === 2 ||
                (stack.length === 3 && stack[1] === 's');
            if (!inVariableBlock) continue;

            const varName = parent;
            const attr = this._parseAttrLine(line);
            if (attr) {
                if (!result.variables[varName]) result.variables[varName] = {};
                result.variables[varName][attr.name] = attr.value;
            }
        }

        // Post-process: classify each variable as a coordinate axis.
        for (const [name, attrs] of Object.entries(result.variables)) {
            const axis = this._axisClassify(name, attrs);
            if (!axis) continue;
            const raw = attrs.actual_range;
            if (!Array.isArray(raw) || raw.length < 2) continue;
            const first = Number(raw[0]);
            const second = Number(raw[1]);
            if (!Number.isFinite(first) || !Number.isFinite(second)) continue;
            const ascending = first <= second;
            result.axes[axis] = {
                name,
                actual_range: [Math.min(first, second), Math.max(first, second)],
                storageOrder: [first, second],
                ascending,
                units: typeof attrs.units === 'string' ? attrs.units : null,
            };
        }

        // Observability: parsing returning zero axes almost always means the
        // DAS layout was unrecognized, not that the dataset has no coords.
        // Cascades silently into broken depth units, lat-flip, empty-bracket
        // date dialogs. Surface it.
        if (Object.keys(result.axes).length === 0) {
            log.warn(
                `DAS parse yielded 0 coordinate axes (${Object.keys(result.variables).length} variables seen). ` +
                    `Downstream code will use .info fallback extents without unit/ordering info.`
            );
        }

        return result;
    }

    /**
     * Parse a single DAS attribute line, e.g.:
     *   Float64 actual_range 44.625, 70.0;
     *   String units "degrees_north";
     *   Float32 _FillValue -30000.0;
     *
     * @private
     * @returns {{name: string, value: any} | null}
     */
    _parseAttrLine(line) {
        if (!line.endsWith(';')) return null;
        const body = line.slice(0, -1).trim();
        // Match: TYPE NAME REST
        const m = body.match(/^(\S+)\s+([A-Za-z_][\w.]*)\s+(.*)$/);
        if (!m) return null;
        const type = m[1];
        const name = m[2];
        const rest = m[3].trim();

        let value;
        if (type === 'String') {
            // Strip surrounding quotes; ERDDAP escapes embedded quotes as \"
            if (rest.startsWith('"') && rest.endsWith('"')) {
                value = rest.slice(1, -1).replace(/\\"/g, '"');
            } else {
                value = rest;
            }
        } else if (/^(Float|Int|UInt|Byte|Short|Long|Double)/.test(type)) {
            // Numeric: may be comma-separated tuple (e.g. actual_range)
            const nums = rest.split(',').map((s) => parseFloat(s.trim()));
            value = nums.length === 1 ? nums[0] : nums;
        } else {
            value = rest;
        }
        return { name, value };
    }

    /**
     * Classify a variable as a coordinate axis based on its name and
     * _CoordinateAxisType attribute.
     * @private
     * @returns {'time'|'depth'|'lat'|'lon'|null}
     */
    _axisClassify(name, attrs) {
        const lname = name.toLowerCase();
        const cat = attrs._CoordinateAxisType;
        if (cat === 'Time' || lname === 'time' || lname === 't') return 'time';
        if (
            cat === 'Height' ||
            lname === 'depth' ||
            lname === 'altitude' ||
            lname === 'z' ||
            lname === 'lev' ||
            lname === 'level'
        ) {
            return 'depth';
        }
        if (cat === 'Lat' || lname === 'latitude' || lname === 'lat' || lname === 'y') return 'lat';
        if (cat === 'Lon' || lname === 'longitude' || lname === 'lon' || lname === 'x') return 'lon';
        return null;
    }
}

export default ERDDAPCanonicalInfo;
