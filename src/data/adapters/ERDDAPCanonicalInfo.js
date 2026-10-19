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
 *   document) and parses it with DASParser: the raw `actual_range` tuples in
 *   their native order give `ascending = first <= second`; the CF resolver
 *   (cf.js) says which of the dataset's axis variables is which axis.
 *
 * Shape of returned object:
 *   {
 *     axes: {
 *       time?:  { name, actual_range: [min,max], storageOrder: [first,last], ascending, units,
 *                 timeEpochMs, timeUnitMs },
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
import { parseDAS } from '../parsers/dap/DASParser.js';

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
     * @param {string[]} [axisNames] - The dataset's axis variables (.info dimension rows)
     * @returns {Promise<Object>} canonical info (see file header for shape)
     */
    async fetch(serverUrl, datasetId, signal, axisNames) {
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
            const parsed = parseDAS(text, axisNames);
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
}

export default ERDDAPCanonicalInfo;
