/**
 * ProtocolAdapter.js - Abstract interface for remote data protocol adapters
 *
 * Each adapter wraps a specific protocol (ERDDAP, OPeNDAP, THREDDS, WMS, etc.)
 * and exposes a uniform cascading API: servers → datasets → parameters → extents.
 *
 * @license MIT
 */

export class ProtocolAdapter {
    /** @returns {string} Human-readable protocol name */
    get name() {
        throw new Error('ProtocolAdapter.name must be overridden');
    }

    /** @returns {string[]} Protocol identifiers (e.g. ['erddap']) */
    get protocols() {
        throw new Error('ProtocolAdapter.protocols must be overridden');
    }

    /**
     * Fetch available servers for this protocol.
     * @returns {Promise<Array<{id: string, name: string, url: string, status?: string}>>}
     */
    async fetchServers() {
        throw new Error('ProtocolAdapter.fetchServers() must be overridden');
    }

    /**
     * Fetch datasets from a server.
     * @param {string} serverUrl - Base server URL
     * @returns {Promise<Array<{id: string, title: string, institution?: string}>>}
     */
    async fetchDatasets(serverUrl) {
        throw new Error('ProtocolAdapter.fetchDatasets() must be overridden');
    }

    /**
     * Fetch parameters (variables) for a specific dataset.
     * @param {string} serverUrl - Base server URL
     * @param {string} datasetId - Dataset identifier
     * @returns {Promise<Array<{id: string, name: string, longName?: string, units?: string, dims: string[], range?: number[]}>>}
     */
    async fetchParameters(serverUrl, datasetId) {
        throw new Error('ProtocolAdapter.fetchParameters() must be overridden');
    }

    /**
     * Extract geographic/temporal extents from dataset metadata.
     * @param {string} serverUrl - Base server URL
     * @param {string} datasetId - Dataset identifier
     * @param {Object} metadata - Raw metadata from fetchParameters
     * @returns {{lat?: {min: number, max: number}, lon?: {min: number, max: number}, depth?: {min: number, max: number}, time?: {min: string, max: string}}}
     */
    getExtents(metadata) {
        throw new Error('ProtocolAdapter.getExtents() must be overridden');
    }

    /**
     * Abort any pending network requests.
     */
    abort() {
        // Default no-op; subclasses override if they have cancellable requests
    }
}

export default ProtocolAdapter;
