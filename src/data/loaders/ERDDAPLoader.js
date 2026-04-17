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

const log = createLogger('ERDDAPLoader');

/**
 * Well-known ERDDAP server presets
 */
export const ERDDAP_PRESETS = [
    {
        name: 'NOAA NCEI',
        url: 'https://www.ncei.noaa.gov/erddap'
    },
    {
        name: 'NOAA CoastWatch',
        url: 'https://coastwatch.pfeg.noaa.gov/erddap'
    },
    {
        name: 'NOAA IOOS',
        url: 'https://erddap.sensors.ioos.us/erddap'
    },
    {
        name: 'EMODNET Physics',
        url: 'https://erddap.emodnet-physics.eu/erddap'
    },
    {
        name: 'Copernicus Marine',
        url: 'https://erddap.marine.copernicus.eu/erddap'
    }
];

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
     * Parse ERDDAP dataset info JSON into variable/dimension metadata.
     * @private
     */
    _parseDatasetInfo(json) {
        const table = json.table;
        if (!table || !table.columnNames || !table.rows) {
            log.warn('Unexpected dataset info format');
            return { variables: [], dimensions: {}, globalAttributes: {} };
        }

        const cols = table.columnNames;
        const idxType = cols.indexOf('Row Type');
        const idxVarName = cols.indexOf('Variable Name');
        const idxAttrName = cols.indexOf('Attribute Name');
        const idxDataType = cols.indexOf('Data Type');
        const idxValue = cols.indexOf('Value');

        const variables = new Map();
        const globalAttributes = {};
        const dimensions = {};

        for (const row of table.rows) {
            const rowType = row[idxType];
            const varName = row[idxVarName];
            const attrName = row[idxAttrName];
            const dataType = row[idxDataType];
            const value = row[idxValue];

            if (rowType === 'attribute' && varName === 'NC_GLOBAL') {
                // Global attribute
                globalAttributes[attrName] = value;
            } else if (rowType === 'variable') {
                // Variable definition
                if (!variables.has(varName)) {
                    variables.set(varName, {
                        name: varName,
                        longName: null,
                        units: null,
                        dataType: dataType,
                        dimensions: [],
                        range: null
                    });
                }
            } else if (rowType === 'attribute' && varName !== 'NC_GLOBAL') {
                // Variable attribute
                if (!variables.has(varName)) {
                    variables.set(varName, {
                        name: varName,
                        longName: null,
                        units: null,
                        dataType: null,
                        dimensions: [],
                        range: null
                    });
                }
                const v = variables.get(varName);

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
                    case '_CoordinateAxisType':
                        // Identify dimension variables
                        if (value === 'Lat' || value === 'Lon' || value === 'Height' || value === 'Time') {
                            const dimKey = value.toLowerCase();
                            dimensions[dimKey] = true;
                        }
                        break;
                }
            }
        }

        // Identify dimension variables by convention
        for (const [name, v] of variables) {
            const ln = name.toLowerCase();
            if (ln === 'time' || ln === 't') dimensions.time = true;
            if (ln === 'latitude' || ln === 'lat' || ln === 'y') dimensions.y = true;
            if (ln === 'longitude' || ln === 'lon' || ln === 'x') dimensions.x = true;
            if (ln === 'depth' || ln === 'altitude' || ln === 'z' || ln === 'lev' || ln === 'level') dimensions.z = true;
        }

        const result = {
            variables: Array.from(variables.values()),
            dimensions,
            globalAttributes
        };

        log.info(`Parsed dataset info: ${result.variables.length} variables, dims: ${Object.keys(dimensions).join(',')}`);
        return result;
    }
}

export default ERDDAPLoader;
