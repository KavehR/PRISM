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
import { axisExtents } from '../cf.js';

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
        this._lastDatasetId = null;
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
        this._lastDatasetId = datasetId;

        // The data variables: all but the axis variables (whatever their names)
        const axisNames = new Set(info.axisNames?.length ? info.axisNames : Object.values(info.axes || {}));
        return info.variables
            .filter((v) => !axisNames.has(v.name))
            .map((v) => ({
                id: v.name,
                name: v.name,
                longName: v.longName || v.name,
                units: v.units,
                dims: v.dimensions,
                range: v.range,
            }));
    }

    /**
     * Extract geographic and temporal extents from the last fetched dataset metadata:
     * each axis variable's actual_range (sorted; times as ISO by its units).
     * @param {Object} [metadata] - Optional override; defaults to last fetchParameters result
     * @returns {{lat?: {min, max}, lon?: {min, max}, depth?: {min, max}, time?: {min, max}}}
     */
    getExtents(metadata) {
        const info = metadata || this._lastDatasetInfo;
        if (!info) return {};
        return axisExtents(info.axes, (name) => info.variables.find((v) => v.name === name));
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
    async fetchCanonicalInfo(serverUrl, datasetId, signal) {
        const info = this._lastDatasetId === datasetId ? this._lastDatasetInfo : null;
        const canonical = await this._canonical.fetch(
            serverUrl,
            datasetId,
            signal,
            info?.axisNames?.length ? info.axisNames : undefined
        );
        // Each axis's number of values, from the .info dimension rows (estimates)
        for (const axis of Object.values(canonical.axes)) {
            const size = info?.axisSizes?.[axis.name];
            if (size > 0) axis.size = size;
        }
        return canonical;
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
