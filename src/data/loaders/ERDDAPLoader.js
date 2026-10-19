/**
 * ERDDAPLoader.js - ERDDAP server API client
 *
 * Fetches dataset catalogs and variable metadata from ERDDAP servers.
 * Transforms ERDDAP JSON responses into a format compatible with
 * Dataset.inferControlSchema().
 *
 * @license MIT
 */

import { createLogger } from '../../utils/Logger.js';
import { resolveAxes } from '../cf.js';

const log = createLogger('ERDDAPLoader');

export class ERDDAPLoader {
    constructor() {
        this._abortController = null;
    }

    /**
     * Fetch the dataset catalog from an ERDDAP server.
     * @param {string} serverUrl - Base ERDDAP URL (e.g. https://coastwatch.pfeg.noaa.gov/erddap)
     * @returns {Promise<Array<{id: string, title: string, institution: string}>>}
     */
    async fetchCatalog(serverUrl) {
        this.abort(); // Cancel any pending request
        this._abortController = new AbortController();

        const url = `${serverUrl.replace(/\/$/, '')}/info/index.json`;
        log.info(`Fetching catalog from: ${url}`);

        try {
            const response = await fetch(url, {
                signal: this._abortController.signal
            });

            if (!response.ok) {
                throw new Error(`ERDDAP server returned ${response.status}: ${response.statusText}`);
            }

            const json = await response.json();
            return this._parseCatalog(json);
        } catch (err) {
            if (err.name === 'AbortError') {
                log.info('Catalog fetch aborted');
                return [];
            }
            log.error('Failed to fetch catalog:', err);
            throw err;
        }
    }

    /**
     * Fetch detailed metadata for a specific dataset.
     * @param {string} serverUrl - Base ERDDAP URL
     * @param {string} datasetId - ERDDAP dataset ID
     * @returns {Promise<{variables: Array, dimensions: Object, globalAttributes: Object}>}
     */
    async fetchDatasetInfo(serverUrl, datasetId) {
        this.abort();
        this._abortController = new AbortController();

        const url = `${serverUrl.replace(/\/$/, '')}/info/${datasetId}/index.json`;
        log.info(`Fetching dataset info: ${url}`);

        try {
            const response = await fetch(url, {
                signal: this._abortController.signal
            });

            if (!response.ok) {
                throw new Error(`Failed to fetch dataset info: ${response.status}`);
            }

            const json = await response.json();
            return this._parseDatasetInfo(json);
        } catch (err) {
            if (err.name === 'AbortError') {
                log.info('Dataset info fetch aborted');
                return null;
            }
            log.error('Failed to fetch dataset info:', err);
            throw err;
        }
    }

    /**
     * Abort any pending fetch operation.
     */
    abort() {
        if (this._abortController) {
            this._abortController.abort();
            this._abortController = null;
        }
    }

    /**
     * Parse ERDDAP catalog JSON into a dataset list.
     * ERDDAP index.json has: { table: { columnNames: [...], rows: [[...], ...] } }
     * @private
     */
    _parseCatalog(json) {
        const table = json.table;
        if (!table || !table.columnNames || !table.rows) {
            log.warn('Unexpected catalog format');
            return [];
        }

        const cols = table.columnNames;
        const idxId = cols.indexOf('Dataset ID');
        const idxTitle = cols.indexOf('Title');
        const idxInst = cols.indexOf('Institution');

        if (idxId === -1) {
            log.warn('No "Dataset ID" column in catalog');
            return [];
        }

        const datasets = [];
        for (const row of table.rows) {
            const id = row[idxId];
            if (!id || id === 'allDatasets') continue;
            datasets.push({
                id,
                title: idxTitle >= 0 ? (row[idxTitle] || id) : id,
                institution: idxInst >= 0 ? (row[idxInst] || '') : ''
            });
        }

        log.info(`Parsed ${datasets.length} datasets from catalog`);
        return datasets;
    }

    /**
     * Parse ERDDAP dataset info JSON into variable/axis metadata. Griddap
     * lists its axis variables as 'dimension' rows and each data variable's
     * dimensions as the Value of its 'variable' row; which axis variable is
     * which axis is the CF resolver's call (cf.js).
     * @private
     */
    _parseDatasetInfo(json) {
        const table = json.table;
        if (!table || !table.columnNames || !table.rows) {
            log.warn('Unexpected dataset info format');
            return { variables: [], dimensions: {}, axes: {}, axisNames: [], axisSizes: {}, globalAttributes: {} };
        }

        const cols = table.columnNames;
        const idxType = cols.indexOf('Row Type');
        const idxVarName = cols.indexOf('Variable Name');
        const idxAttrName = cols.indexOf('Attribute Name');
        const idxDataType = cols.indexOf('Data Type');
        const idxValue = cols.indexOf('Value');

        const variables = new Map();
        const globalAttributes = {};
        const axisNames = [];
        const axisSizes = {};
        const variable = (name) => {
            if (!variables.has(name)) {
                variables.set(name, {
                    name,
                    longName: null,
                    units: null,
                    dataType: null,
                    dimensions: [],
                    range: null,
                    attributes: {},
                });
            }
            return variables.get(name);
        };

        for (const row of table.rows) {
            const rowType = row[idxType];
            const varName = row[idxVarName];
            const attrName = row[idxAttrName];
            const dataType = row[idxDataType];
            const value = row[idxValue];

            if (rowType === 'attribute' && varName === 'NC_GLOBAL') {
                globalAttributes[attrName] = value;
            } else if (rowType === 'dimension') {
                axisNames.push(varName);
                variable(varName).dataType = dataType;
                // "nValues=4320, evenlySpaced=true, averageSpacing=0.041666666666666664"
                const n = Number(/nValues=(\d+)/.exec(String(value || ''))?.[1]);
                if (n > 0) axisSizes[varName] = n;
            } else if (rowType === 'variable') {
                const v = variable(varName);
                v.dataType = dataType;
                v.dimensions = String(value || '')
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean);
            } else if (rowType === 'attribute') {
                const v = variable(varName);
                v.attributes[attrName] = value;
                switch (attrName) {
                    case 'long_name':
                    case 'standard_name':
                        if (!v.longName) v.longName = value;
                        break;
                    case 'units':
                        v.units = value;
                        break;
                    case 'actual_range':
                        // ERDDAP returns range as comma-separated string
                        if (typeof value === 'string') {
                            const parts = value.split(',').map(s => parseFloat(s.trim()));
                            if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
                                v.range = parts;
                            }
                        }
                        break;
                }
            }
        }

        const attributes = Object.fromEntries([...variables].map(([name, v]) => [name, v.attributes]));
        const axes = resolveAxes(attributes, axisNames.length ? axisNames : undefined);
        const dimensions = Object.fromEntries(Object.keys(axes).map((kind) => [kind, true]));

        const result = {
            variables: Array.from(variables.values()),
            dimensions,
            axes,
            axisNames,
            axisSizes,
            globalAttributes
        };

        log.info(`Parsed dataset info: ${result.variables.length} variables, axes: ${Object.keys(axes).join(',')}`);
        return result;
    }
}

export default ERDDAPLoader;
