/**
 * TrackingDataLoader.js - CSV tracking data loader with artifact filtering
 *
 * Parses CSV tracking data (GPS trajectories) with:
 * - Configurable column mapping
 * - Artifact filtering for bad GPS points
 * - Data organization by country/individual
 * - Timestamp parsing (ISO and DD/MM/YYYY formats)
 */

import { createLogger } from '../../utils/Logger.js';

const log = createLogger('TrackingDataLoader');

/**
 * Default column mapping for tracking CSV files
 */
export const DEFAULT_COLUMN_MAPPING = {
    dataset: 'dataset',
    deviceId: 'device_id',
    datetime: 'UTC_datetime',
    latitude: 'Latitude',
    longitude: 'Longitude',
    altitude: 'Altitude_m',
    speed: 'speed_km_h',
    direction: 'direction_deg'
};

/**
 * Color palette for individual tracks
 */
export const TRACK_COLOR_PALETTE = [
    '#FF6B6B', '#4ECDC4', '#45B7D1', '#FFA07A',
    '#98D8C8', '#F7DC6F', '#BB8FCE', '#82E0AA',
    '#F8B500', '#00CED1'
];

/**
 * Default set of values that mark a QF cell as "good" (row passes filter).
 * Case-insensitive. Rows whose QF cells all match this OR are empty are kept.
 * 0 and 1 both pass by default because QF conventions conflict across
 * domains (GTSPP/Argo: 1=good; some tracking schemes: 0=good).
 */
export const QF_GOOD_PATTERN = /^(0|1|good|valid|pass|ok)$/i;

/**
 * TrackingDataLoader class
 */
export class TrackingDataLoader {
    /**
     * Create a TrackingDataLoader
     * @param {Object} [options] - Configuration options
     * @param {Object} [options.columnMapping] - Column name mapping
     * @param {Function} [options.artifactFilter] - Custom artifact filter function
     * @param {string[]} [options.qualityFlagColumns] - Headers to apply QF filtering against
     * @param {boolean} [options.qualityFilterEnabled=true] - Toggle QF filtering (no-op if qualityFlagColumns is empty)
     * @param {RegExp} [options.qualityFilterPattern] - "good value" regex; rows whose QF cells all match (or are empty) are kept
     */
    constructor(options = {}) {
        this.columnMapping = {
            ...DEFAULT_COLUMN_MAPPING,
            ...options.columnMapping
        };

        this.artifactFilter = options.artifactFilter || this._defaultArtifactFilter;

        // Quality-flag filtering (V2). qualityFlagColumns is a list of
        // header *names* (original case) to apply filtering to. Filtering
        // applies when both qualityFilterEnabled is true AND at least one
        // column name resolves to a real column in the data.
        this.qualityFlagColumns = Array.isArray(options.qualityFlagColumns)
            ? options.qualityFlagColumns.slice()
            : [];
        this.qualityFilterEnabled = options.qualityFilterEnabled !== false;
        this.qualityFilterPattern = options.qualityFilterPattern || QF_GOOD_PATTERN;

        // Data storage
        this.allData = [];
        this.dataByCountry = {};
        this.dataByIndividual = {};
        this.individualColors = {};

        // Time range
        this.globalMinTime = Infinity;
        this.globalMaxTime = -Infinity;

        // Statistics
        this.totalRecords = 0;
        this.filteredRecords = 0;
        this.qualityFiltered = 0; // rows dropped because their QF flag wasn't "good"

        log.info('TrackingDataLoader created');
    }

    /**
     * Load tracking data from CSV URL
     * @param {string} url - CSV file URL
     * @returns {Promise<boolean>} Success status
     */
    async load(url) {
        try {
            log.info(`Loading tracking data from: ${url}`);

            const response = await fetch(url);
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }

            const text = await response.text();
            return this.parseCSV(text);
        } catch (error) {
            log.error('Failed to load tracking data:', error);
            return false;
        }
    }

    /**
     * Load tracking data from a local File / Blob (e.g. user-picked CSV).
     * @param {File|Blob} file
     * @returns {Promise<boolean>} Success status
     */
    async loadFromFile(file) {
        try {
            log.info(`Loading tracking data from file: ${file.name || '<blob>'} (${file.size} bytes)`);
            const text = await file.text();
            return this.parseCSV(text);
        } catch (error) {
            log.error('Failed to load tracking data from file:', error);
            return false;
        }
    }

    /**
     * Load tracking data from pre-parsed rows (e.g. XLSX sheet via SheetJS).
     * Skips CSV splitting entirely; `rows` is `string[][]` aligned with
     * `headers`. Values coming from Excel can be numbers or Date objects —
     * `_coerceCell` normalizes them to the strings the ingest loop expects.
     * @param {Array<Array<*>>} rows
     * @param {string[]} headers
     * @returns {boolean} Success status
     */
    loadFromRows(rows, headers) {
        if (!Array.isArray(rows) || !Array.isArray(headers)) {
            log.warn('loadFromRows: rows and headers must be arrays');
            return false;
        }
        log.info(`Loading tracking data from ${rows.length} pre-parsed rows, ${headers.length} columns`);
        const stringRows = rows.map((r) => r.map((cell) => this._coerceCell(cell)));
        return this.parseRows(stringRows, headers);
    }

    /**
     * Parse CSV text data
     * @param {string} csvText - Raw CSV text
     * @returns {boolean} Success status
     */
    parseCSV(csvText) {
        const lines = csvText.trim().split('\n');
        if (lines.length < 2) {
            log.warn('CSV has no data rows');
            return false;
        }

        // Auto-detect delimiter (semicolon or comma)
        const firstLine = lines[0];
        this._delimiter = firstLine.includes(';') ? ';' : ',';

        // Parse headers
        const headers = firstLine.split(this._delimiter).map(h => h.replace(/"/g, '').trim());

        // Parse data rows
        const rows = [];
        for (let i = 1; i < lines.length; i++) {
            rows.push(this._parseCsvLine(lines[i]));
        }

        return this.parseRows(rows, headers);
    }

    /**
     * Core ingest loop. Both parseCSV (after splitting) and loadFromRows
     * (after Excel cell coercion) feed into this.
     * @param {Array<Array<string>>} rows - parsed row values (already strings)
     * @param {string[]} headers - column header names
     * @returns {boolean} Success status
     */
    parseRows(rows, headers) {
        // Reset data
        this.allData = [];
        this.dataByCountry = {};
        this.dataByIndividual = {};
        this.individualColors = {};
        this.globalMinTime = Infinity;
        this.globalMaxTime = -Infinity;
        this.totalRecords = 0;
        this.filteredRecords = 0;
        this.qualityFiltered = 0;

        this._headers = headers;
        const columnIndices = this._getColumnIndices(headers);
        const qfIndices = this._getQualityFlagIndices(headers);
        const qfActive = this.qualityFilterEnabled && qfIndices.length > 0;

        // Pre-compute which extra columns are "built-in" so tooltips only
        // capture non-standard fields. Uses the column map's VALUES (the
        // names the user picked) so custom-bound files don't double-count.
        const builtInHeaders = new Set(Object.values(this.columnMapping).filter(Boolean));

        for (const values of rows) {
            if (!values || values.length < 3) continue;

            this.totalRecords++;

            // Quality-flag filter — drop rows where ANY QF column has a
            // value that doesn't match the "good" pattern (empty cells pass).
            if (qfActive) {
                let bad = false;
                for (const qi of qfIndices) {
                    const v = values[qi];
                    if (v === undefined || v === null) continue;
                    const s = String(v).trim();
                    if (s === '') continue; // empty cells = no flag applied
                    if (!this.qualityFilterPattern.test(s)) { bad = true; break; }
                }
                if (bad) { this.qualityFiltered++; continue; }
            }

            // Extract values
            const lat = parseFloat(values[columnIndices.latitude]);
            const lon = parseFloat(values[columnIndices.longitude]);

            if (isNaN(lat) || isNaN(lon)) continue;

            // Apply artifact filter
            if (this.artifactFilter && this.artifactFilter(lat, lon)) {
                this.filteredRecords++;
                continue;
            }

            const dataset = values[columnIndices.dataset] || 'Unknown';
            const deviceId = values[columnIndices.deviceId] || 'Unknown';
            const datetime = values[columnIndices.datetime] || '';

            // Parse timestamp
            const timestamp = this._parseTimestamp(datetime);
            if (timestamp === null) continue;

            const record = {
                dataset,
                deviceId,
                datetime,
                timestamp,
                lat,
                lon,
                alt: this._clampAltitude(parseFloat(values[columnIndices.altitude])),
                speed: parseFloat(values[columnIndices.speed]) || 0,
                direction: parseFloat(values[columnIndices.direction]) || 0
            };

            // Store all extra columns as record.extra for tooltip display
            const extra = {};
            for (let c = 0; c < headers.length; c++) {
                const h = headers[c];
                if (!builtInHeaders.has(h)) {
                    const v = values[c];
                    if (v !== undefined && v !== '') extra[h] = v;
                }
            }
            if (Object.keys(extra).length > 0) record.extra = extra;

            this.allData.push(record);

            // Organize by country/dataset
            if (!this.dataByCountry[dataset]) {
                this.dataByCountry[dataset] = [];
            }
            this.dataByCountry[dataset].push(record);

            // Organize by individual
            const individualKey = `${dataset}_${deviceId}`;
            if (!this.dataByIndividual[individualKey]) {
                this.dataByIndividual[individualKey] = {
                    dataset,
                    deviceId,
                    records: [],
                    visible: true
                };
            }
            this.dataByIndividual[individualKey].records.push(record);

            // Update time range
            if (timestamp < this.globalMinTime) this.globalMinTime = timestamp;
            if (timestamp > this.globalMaxTime) this.globalMaxTime = timestamp;
        }

        // Sort records by timestamp
        for (const key in this.dataByIndividual) {
            this.dataByIndividual[key].records.sort((a, b) => a.timestamp - b.timestamp);
        }

        // Assign colors
        let colorIdx = 0;
        for (const key in this.dataByIndividual) {
            this.individualColors[key] = TRACK_COLOR_PALETTE[colorIdx % TRACK_COLOR_PALETTE.length];
            colorIdx++;
        }

        const qfNote = qfActive ? `, ${this.qualityFiltered} QF-filtered` : '';
        log.info(
            `Loaded ${this.allData.length} records (${this.filteredRecords} filtered${qfNote}), ` +
                `${Object.keys(this.dataByIndividual).length} individuals`
        );

        return true;
    }

    /**
     * Get column indices from headers
     * @param {string[]} headers
     * @returns {Object}
     * @private
     */
    _getColumnIndices(headers) {
        const indices = {};
        for (const [key, columnName] of Object.entries(this.columnMapping)) {
            indices[key] = headers.indexOf(columnName);
            if (indices[key] === -1) {
                log.warn(`Column not found: ${columnName}`);
                indices[key] = 0; // Fallback
            }
        }
        return indices;
    }

    /**
     * Resolve quality-flag columns to column indices. Unknown headers are
     * silently dropped — caller may have passed names from a prior file.
     * @param {string[]} headers
     * @returns {number[]}
     * @private
     */
    _getQualityFlagIndices(headers) {
        if (!this.qualityFlagColumns.length) return [];
        const out = [];
        for (const name of this.qualityFlagColumns) {
            const i = headers.indexOf(name);
            if (i !== -1) out.push(i);
        }
        return out;
    }

    /**
     * Coerce a cell value from SheetJS (which returns numbers / Date / bool
     * in addition to strings) into the string form the CSV path produces.
     * Excel Dates become ISO strings; numbers become their string form;
     * null/undefined become empty strings.
     * @param {*} cell
     * @returns {string}
     * @private
     */
    _coerceCell(cell) {
        if (cell === null || cell === undefined) return '';
        if (cell instanceof Date) return isNaN(cell.getTime()) ? '' : cell.toISOString();
        if (typeof cell === 'number') return String(cell);
        if (typeof cell === 'boolean') return cell ? 'true' : 'false';
        return String(cell);
    }

    /**
     * Parse a single CSV line handling quoted values
     * @param {string} line
     * @returns {string[]}
     * @private
     */
    _parseCsvLine(line) {
        return line.split(this._delimiter || ',').map(v => v.replace(/"/g, '').trim());
    }

    /**
     * Parse timestamp from various formats
     * @param {string} datetime
     * @returns {number|null} Unix timestamp in milliseconds
     * @private
     */
    _parseTimestamp(datetime) {
        if (!datetime) return null;

        let timestamp;

        // Try DD/MM/YYYY HH:MM format FIRST (European format, avoids MM/DD ambiguity)
        const match = datetime.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})/);
        if (match) {
            const [, day, month, year, hour, minute] = match;
            timestamp = new Date(year, month - 1, day, hour, minute).getTime();
            if (!isNaN(timestamp)) {
                return timestamp;
            }
        }

        // Try YYYY/MM/DD format
        const match2 = datetime.match(/(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})/);
        if (match2) {
            const [, year, month, day, hour, minute] = match2;
            timestamp = new Date(year, month - 1, day, hour, minute).getTime();
            if (!isNaN(timestamp)) {
                return timestamp;
            }
        }

        // Fallback: ISO format (YYYY-MM-DD or other Date-parseable strings)
        timestamp = new Date(datetime).getTime();
        if (!isNaN(timestamp)) {
            return timestamp;
        }

        return null;
    }

    /**
     * Default artifact filter - removes obvious GPS errors
     * @param {number} lat
     * @param {number} lon
     * @returns {boolean} True if point should be filtered out
     * @private
     */
    /**
     * Clamp bird altitude to valid range (0-30m for seabirds)
     * @param {number} alt - Raw altitude in meters
     * @returns {number} Clamped altitude
     * @private
     */
    _clampAltitude(alt) {
        if (isNaN(alt) || alt < 0 || alt > 30) return 0;
        return alt;
    }

    _defaultArtifactFilter(lat, lon) {
        // Filter points outside valid geographic range
        if (lat < -90 || lat > 90) return true;
        if (lon < -180 || lon > 180) return true;

        // Filter obvious GPS artifacts (e.g., 0,0)
        if (lat === 0 && lon === 0) return true;

        // Filter Crimea artifact clusters (erroneous GPS positions)
        // Box 1: Central Crimea
        if (lat >= 44.836 && lat <= 45.131 && lon >= 33.873 && lon <= 34.466) return true;
        // Box 2: Northern Crimea
        if (lat >= 46.562 && lat <= 46.965 && lon >= 33.917 && lon <= 34.626) return true;
        // Box 3: Small Crimea cluster
        if (lat >= 45.358 && lat <= 45.405 && lon >= 33.666 && lon <= 33.732) return true;

        return false;
    }

    /**
     * Get all data
     * @returns {Array}
     */
    getAllData() {
        return this.allData;
    }

    /**
     * Get data organized by country/dataset
     * @returns {Object}
     */
    getDataByCountry() {
        return this.dataByCountry;
    }

    /**
     * Get data organized by individual
     * @returns {Object}
     */
    getDataByIndividual() {
        return this.dataByIndividual;
    }

    /**
     * Get individual colors
     * @returns {Object}
     */
    getIndividualColors() {
        return this.individualColors;
    }

    /**
     * Get time range
     * @returns {{min: number, max: number}}
     */
    getTimeRange() {
        return {
            min: this.globalMinTime,
            max: this.globalMaxTime
        };
    }

    /**
     * Get statistics
     * @returns {Object}
     */
    getStatistics() {
        return {
            totalRecords: this.totalRecords,
            validRecords: this.allData.length,
            filteredRecords: this.filteredRecords,
            qualityFiltered: this.qualityFiltered,
            countries: Object.keys(this.dataByCountry).length,
            individuals: Object.keys(this.dataByIndividual).length,
            timeRange: this.getTimeRange()
        };
    }

    /**
     * Get hierarchy structure for Outliner
     * @returns {Object}
     */
    getHierarchy() {
        const hierarchy = {};

        for (const country in this.dataByCountry) {
            hierarchy[country] = [];
            const individuals = Object.keys(this.dataByIndividual)
                .filter(key => key.startsWith(country + '_'));

            for (const key of individuals) {
                const individual = this.dataByIndividual[key];
                hierarchy[country].push({
                    key,
                    deviceId: individual.deviceId,
                    recordCount: individual.records.length,
                    color: this.individualColors[key]
                });
            }
        }

        return hierarchy;
    }

    /**
     * Set individual visibility
     * @param {string} individualKey
     * @param {boolean} visible
     */
    setIndividualVisible(individualKey, visible) {
        if (this.dataByIndividual[individualKey]) {
            this.dataByIndividual[individualKey].visible = visible;
        }
    }

    /**
     * Set country/dataset visibility (all individuals)
     * @param {string} country
     * @param {boolean} visible
     */
    setCountryVisible(country, visible) {
        for (const key in this.dataByIndividual) {
            if (key.startsWith(country + '_')) {
                this.dataByIndividual[key].visible = visible;
            }
        }
    }

    /**
     * Clear all data
     */
    clear() {
        this.allData = [];
        this.dataByCountry = {};
        this.dataByIndividual = {};
        this.individualColors = {};
        this.globalMinTime = Infinity;
        this.globalMaxTime = -Infinity;
        this.totalRecords = 0;
        this.filteredRecords = 0;
        this.qualityFiltered = 0;
    }
}

export default TrackingDataLoader;
