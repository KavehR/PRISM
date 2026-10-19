/**
 * RESTAdapter.js — Generic REST API adapter for Remote Data Streams.
 *
 * Fields-agnostic: each listed server (data/servers.json) declares its
 * endpoints with their query fields, query presets, response format and
 * the dataset type they make (default: vector features); the panel builds
 * the query form from the fields.
 *
 * @license MIT
 */

import { ProtocolAdapter } from './ProtocolAdapter.js';
import { createLogger } from '../../utils/Logger.js';
import { presetServers } from '../servers.js';

const log = createLogger('RESTAdapter');

/** The listed REST server at that URL, if any. */
async function listedServer(serverUrl) {
    return (await presetServers('rest')).find((s) => s.url === serverUrl);
}

export class RESTAdapter extends ProtocolAdapter {
    static protocol = {
        id: 'rest',
        label: 'REST API',
        kind: 'query',
        datasetType: 'vector-features',
        importLabel: 'Fetch & Import',
        urlExample: 'https://api.example.org/v1',
    };

    constructor() {
        super();
        this._controller = null;
        this._serverUrl = null;
        this._selectedEndpoint = null;
    }

    get name() {
        return 'REST API';
    }

    async fetchServers() {
        return (await presetServers('rest')).map((s) => ({
            id: s.id,
            name: s.name,
            url: s.url,
            status: s.status || 'active',
        }));
    }

    async fetchDatasets(serverUrl) {
        this._serverUrl = serverUrl;
        const server = await listedServer(serverUrl);
        if (!server?.endpoints?.length) {
            return [{ id: 'query', title: 'Query' }];
        }
        return server.endpoints.map((ep) => ({
            id: ep.id,
            title: ep.title,
            description: ep.description || '',
            ...(ep.datasetType && { datasetType: ep.datasetType }),
            ...(ep.style && { style: ep.style }),
        }));
    }

    async fetchParameters(serverUrl, datasetId) {
        const server = await listedServer(serverUrl);
        const endpoint = server?.endpoints?.find((ep) => ep.id === datasetId);
        this._selectedEndpoint = endpoint || null;

        if (!endpoint) return [];

        const params = [];

        // Preset queries
        if (endpoint.presets?.length) {
            for (const preset of endpoint.presets) {
                params.push({
                    id: preset.id,
                    name: preset.name,
                    isPreset: true,
                    presetConfig: preset,
                });
            }
        }

        // Custom query option
        if (endpoint.queryFields?.length) {
            params.push({
                id: '__custom__',
                name: 'Custom query...',
                isCustom: true,
                queryFields: endpoint.queryFields,
            });
        }

        return params;
    }

    getExtents() {
        return {};
    }

    /**
     * Fetch data from the REST API.
     * @param {string} serverUrl
     * @param {string} endpointId
     * @param {Object|Object[]} queryConfigs — single params object or array for multi-query
     * @param {string} [mergeStrategy] — 'dedupe-by-id' for multi-query
     * @returns {Promise<{features: Object[], metadata: Object}>}
     */
    async fetchData(serverUrl, endpointId, queryConfigs, mergeStrategy) {
        this._controller = new AbortController();
        const signal = this._controller.signal;

        const configs = Array.isArray(queryConfigs) ? queryConfigs : [queryConfigs];
        const allFeatures = [];
        const seen = new Set();

        for (const params of configs) {
            const qs = new URLSearchParams({ format: 'geojson', ...params }).toString();
            const url = `${serverUrl}/${endpointId}?${qs}`;
            log.info(`REST fetch: ${url}`);

            const res = await fetch(url, { signal });
            if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
            const json = await res.json();

            if (json.features) {
                for (const f of json.features) {
                    if (mergeStrategy === 'dedupe-by-id') {
                        const id = f.id || f.properties?.code;
                        if (id && seen.has(id)) continue;
                        if (id) seen.add(id);
                    }
                    allFeatures.push(f);
                }
            }
        }

        this._controller = null;
        return {
            features: allFeatures,
            metadata: { count: allFeatures.length, serverUrl, endpointId },
        };
    }

    /**
     * Build a remoteQuery object for storage on the dataset.
     * @param {Object} param — selected parameter descriptor
     * @param {Object} [customValues] — user-entered custom field values
     * @returns {Object}
     */
    buildRemoteQuery(param, customValues) {
        const q = {
            type: 'rest-api',
            baseUrl: this._serverUrl,
            savedAt: Date.now(),
        };

        if (param.isPreset) {
            const cfg = param.presetConfig;
            if (cfg.multi) {
                q.requests = cfg.multi.map((p, i) => ({ label: `Request ${i + 1}`, params: p }));
                q.mergeStrategy = cfg.mergeStrategy || 'dedupe-by-id';
            } else {
                q.requests = [{ label: param.name, params: cfg.params }];
            }
        } else if (param.isCustom && customValues) {
            const params = { format: 'geojson' };
            for (const [k, v] of Object.entries(customValues)) {
                if (v !== '' && v != null) params[k] = String(v);
            }
            q.requests = [{ label: 'Custom query', params }];
        }

        return q;
    }

    abort() {
        if (this._controller) {
            this._controller.abort();
            this._controller = null;
        }
    }
}

export default RESTAdapter;
