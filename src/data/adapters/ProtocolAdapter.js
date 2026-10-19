/**
 * ProtocolAdapter.js - Abstract interface for remote data protocol adapters
 *
 * Each adapter wraps a specific protocol (ERDDAP, OPeNDAP, THREDDS, WMS, etc.)
 * and exposes a uniform cascading API: servers → datasets → parameters → extents.
 * It also describes itself (`static protocol`); the Remote Data panel reads
 * that description instead of testing protocol names.
 *
 * @license MIT
 */

import { presetServers } from '../servers.js';

export class ProtocolAdapter {
    /**
     * What the adapter is, read by the Remote Data panel:
     *   id          - its protocol id (menu value; its servers in data/servers.json)
     *   label       - its menu label, also naming its errors
     *   kind        - 'grid': streams numbers through `loader`; else the import it
     *                 makes: 'wms-layer' | 'feature-type' | 'coverage' | 'stations' |
     *                 'stac-item' | 'query'
     *   loader      - grid: the stream loader, 'erddap' | 'opendap' (saved in requests)
     *   savedName   - dataSource.type of what it makes ('<savedName>-stream' for streams)
     *   datasetType - type id of what it imports (not grid)
     *   version     - service version saved when the server names none
     *   signIn      - {service, label} its data asks for (servers name their own in data/servers.json)
     *   importLabel - action button label (not grid)
     *   urlExample  - the Custom URL example
     * @type {Object}
     */
    static protocol = {};

    /** @returns {Object} The adapter's description (static protocol) */
    get protocol() {
        return this.constructor.protocol;
    }

    /** @returns {string} Human-readable protocol name */
    get name() {
        throw new Error('ProtocolAdapter.name must be overridden');
    }

    /**
     * The servers this install lists for the protocol (data/servers.json).
     * @returns {Promise<Array<{id: string, name: string, url: string, status?: string}>>}
     */
    async fetchServers() {
        return presetServers(this.protocol.id);
    }

    /**
     * Where a dataset of a server is read, saved as its path. The dataset id
     * is its URL unless the adapter says otherwise.
     * @param {string} serverUrl
     * @param {string} datasetId
     * @returns {string}
     */
    datasetPath(serverUrl, datasetId) {
        return datasetId;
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
