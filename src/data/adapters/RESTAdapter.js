/**
 * RESTAdapter.js — Generic REST API adapter for Remote Data Streams.
 *
 * Fields-agnostic: each server definition declares its query parameters
 * and response format. The adapter discovers available fields from server
 * metadata and generates parameter controls dynamically.
 *
 * USGS FDSNWS Earthquake Event Query is the first test case.
 *
 * @license MIT
 */

import { ProtocolAdapter } from './ProtocolAdapter.js';
import { createLogger } from '../../utils/Logger.js';

const log = createLogger('RESTAdapter');

/**
 * Server catalog. Each entry describes a REST API endpoint with its
 * available query fields and response format.
 */
const SERVER_CATALOG = [
    {
        id: 'usgs-fdsnws',
        name: 'USGS Earthquake Hazards',
        url: 'https://earthquake.usgs.gov/fdsnws/event/1',
        status: 'active',
        endpoints: [
            {
                id: 'query',
                title: 'Earthquake Event Query',
                description: 'GeoJSON earthquake catalog (FDSNWS)',
                responseFormat: 'geojson',
                queryFields: [
                    { id: 'starttime', label: 'Start date', type: 'date', default: '2000-01-01' },
                    { id: 'endtime', label: 'End date', type: 'date', default: '' },
                    { id: 'minmagnitude', label: 'Min magnitude', type: 'number', default: 5, min: 0, max: 10, step: 0.1 },
                    { id: 'maxmagnitude', label: 'Max magnitude', type: 'number', default: '', min: 0, max: 10, step: 0.1 },
                    { id: 'mindepth', label: 'Min depth (km)', type: 'number', default: '', min: 0, max: 700 },
                    { id: 'maxdepth', label: 'Max depth (km)', type: 'number', default: '', min: 0, max: 700 },
                    { id: 'limit', label: 'Max results', type: 'number', default: 20000, min: 1, max: 50000, step: 1 },
                ],
                presets: [
                    {
                        id: 'surface-m5',
                        name: 'Surface M5+ (since 2000)',
                        params: { format: 'geojson', starttime: '2000-01-01', minmagnitude: '5', limit: '20000' },
                    },
                    {
                        id: 'deep-m4',
                        name: 'Deep M4+ >70km (since 1970)',
                        params: { format: 'geojson', starttime: '1970-01-01', minmagnitude: '4', mindepth: '70', limit: '20000' },
                    },
                    {
                        id: 'combined',
                        name: 'Combined catalog (surface + deep)',
                        multi: [
                            { format: 'geojson', starttime: '2000-01-01', minmagnitude: '5', limit: '20000' },
                            { format: 'geojson', starttime: '1970-01-01', minmagnitude: '4', mindepth: '70', limit: '20000' },
                        ],
                        mergeStrategy: 'dedupe-by-id',
                    },
                ],
            },
        ],
    },
];

export class RESTAdapter extends ProtocolAdapter {
    constructor() {
        super();
        this._controller = null;
        this._serverUrl = null;
        this._selectedEndpoint = null;
    }

    get name() {
        return 'REST API';
    }

    get protocols() {
        return ['rest'];
    }

    async fetchServers() {
        return SERVER_CATALOG.map((s) => ({
            id: s.id,
            name: s.name,
            url: s.url,
            status: s.status || 'active',
        }));
    }

    async fetchDatasets(serverUrl) {
        this._serverUrl = serverUrl;
        const server = SERVER_CATALOG.find((s) => s.url === serverUrl);
        if (!server?.endpoints?.length) {
            return [{ id: 'query', title: 'Query' }];
        }
        return server.endpoints.map((ep) => ({
            id: ep.id,
            title: ep.title,
            description: ep.description || '',
        }));
    }

    async fetchParameters(serverUrl, datasetId) {
        const server = SERVER_CATALOG.find((s) => s.url === serverUrl);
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
