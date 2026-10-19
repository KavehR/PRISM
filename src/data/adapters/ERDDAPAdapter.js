/**
 * ERDDAPAdapter.js - ERDDAP protocol adapter
 *
 * Wraps ERDDAPLoader to expose the uniform ProtocolAdapter interface.
 * Lists this install's ERDDAP servers (data/servers.json), browses
 * catalogs, inspects variables and extracts geographic/temporal extents
 * from ERDDAP metadata.
 *
 * @license MIT
 */

import { ProtocolAdapter } from './ProtocolAdapter.js';
import { ERDDAPLoader } from '../loaders/ERDDAPLoader.js';
import { ERDDAPCanonicalInfo } from './ERDDAPCanonicalInfo.js';

export class ERDDAPAdapter extends ProtocolAdapter {
    static protocol = {
        id: 'erddap',
        label: 'ERDDAP',
        kind: 'grid',
        loader: 'erddap',
        savedName: 'erddap',
        urlExample: 'https://server.example.org/erddap',
    };

    constructor() {
        super();
        this._loader = new ERDDAPLoader();
        this._canonical = new ERDDAPCanonicalInfo();
        this._lastDatasetInfo = null;
    }

    get name() {
        return 'ERDDAP';
    }

    datasetPath(serverUrl, datasetId) {
        return `${serverUrl}/griddap/${datasetId}`;
    }

    /**
     * Fetch dataset catalog from an ERDDAP server.
     * @param {string} serverUrl
     * @returns {Promise<Array<{id: string, title: string, institution?: string}>>}
     */
    async fetchDatasets(serverUrl) {
        return this._loader.fetchCatalog(serverUrl);
    }

    /**
     * Fetch variables for a dataset, returning them as parameter descriptors.
     * @param {string} serverUrl
     * @param {string} datasetId
     * @returns {Promise<Array<{id: string, name: string, longName?: string, units?: string, dims: string[], range?: number[]}>>}
     */
    async fetchParameters(serverUrl, datasetId) {
        const info = await this._loader.fetchDatasetInfo(serverUrl, datasetId);
        if (!info) return [];
        this._lastDatasetInfo = info;

        // Identify which dimension names exist
        const dimNames = Object.keys(info.dimensions);

        return info.variables
            .filter(v => {
                // Skip pure coordinate variables (lat, lon, time, depth, etc.)
                const ln = v.name.toLowerCase();
                return !['time', 't', 'latitude', 'lat', 'y', 'longitude', 'lon', 'x',
                    'depth', 'altitude', 'z', 'lev', 'level'].includes(ln);
            })
            .map(v => ({
                id: v.name,
                name: v.name,
                longName: v.longName || v.name,
                units: v.units,
                dims: dimNames,
                range: v.range
            }));
    }

    /**
     * Extract geographic and temporal extents from the last fetched dataset metadata.
     * Scans coordinate variables for actual_range values.
     * @param {Object} [metadata] - Optional override; defaults to last fetchParameters result
     * @returns {{lat?: {min, max}, lon?: {min, max}, depth?: {min, max}, time?: {min, max}}}
     */
    getExtents(metadata) {
        const info = metadata || this._lastDatasetInfo;
        if (!info) return {};

        const extents = {};

        for (const v of info.variables) {
            const ln = v.name.toLowerCase();
            if (!v.range || v.range.length < 2) continue;

            if (ln === 'latitude' || ln === 'lat' || ln === 'y') {
                extents.lat = { min: v.range[0], max: v.range[1] };
            } else if (ln === 'longitude' || ln === 'lon' || ln === 'x') {
                extents.lon = { min: v.range[0], max: v.range[1] };
            } else if (ln === 'depth' || ln === 'altitude' || ln === 'z' || ln === 'lev' || ln === 'level') {
                extents.depth = { min: v.range[0], max: v.range[1] };
            } else if (ln === 'time' || ln === 't') {
                extents.time = { min: String(v.range[0]), max: String(v.range[1]) };
            }
        }

        return extents;
    }

    /**
     * Get the full dataset info from the last fetchParameters call.
     * Used by RemoteDataPanel for import (variables, dimensions, globalAttributes).
     */
    getLastDatasetInfo() {
        return this._lastDatasetInfo;
    }

    /**
     * Fetch canonical per-axis metadata (storage order + actual_range) from
     * the dataset's `.das` document. Results cached per-(server, dataset) for
     * the adapter's lifetime. Used by RemoteDataPanel to:
     *   - populate extent sliders from authoritative ranges,
     *   - validate date pickers against the time axis,
     *   - build griddap URLs in the axis's native storage order.
     * @param {string} serverUrl
     * @param {string} datasetId
     * @param {AbortSignal} [signal]
     * @returns {Promise<Object>} see ERDDAPCanonicalInfo for shape
     */
    fetchCanonicalInfo(serverUrl, datasetId, signal) {
        return this._canonical.fetch(serverUrl, datasetId, signal);
    }

    /** Return cached canonical info without fetching. */
    getCachedCanonicalInfo(serverUrl, datasetId) {
        return this._canonical.getCached(serverUrl, datasetId);
    }

    abort() {
        this._loader.abort();
    }
}

export default ERDDAPAdapter;
