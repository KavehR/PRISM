/**
 * TrackingDataLoader.js - CSV tracking data loader with artifact filtering
 *
 * Parses CSV tracking data (GPS trajectories) by an import profile
 * (trackProfiles.js): its column mapping, time format and zone, excluded
 * artefact areas and altitude range; neutral without one. Organizes the
 * fixes by group (when a group column is bound) and individual.
 */

import { createLogger } from '../../utils/Logger.js';
import { NEUTRAL_TRACK_PROFILE, profileColumns } from '../import/trackProfiles.js';

const log = createLogger('TrackingDataLoader');

/** Date/time tokens of a profile's time format → their pattern */
const TIME_TOKENS = {
    YYYY: '(\\d{4})',
    MM: '(\\d{1,2})',
    DD: '(\\d{1,2})',
    HH: '(\\d{1,2})',
    mm: '(\\d{2})',
    ss: '(\\d{2})',
};

/**
 * The date-time an Excel cell shows, without a zone (read in the import
 * profile's zone like a CSV's): SheetJS gives it as a Date in local time.
 * @param {Date} date
 * @returns {string} 'YYYY-MM-DDTHH:mm:ss', '' for an invalid date
 */
export function sheetDateText(date) {
    if (isNaN(date.getTime())) return '';
    const two = (n) => String(n).padStart(2, '0');
    const day = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
    return `${day}T${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
}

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
     * @param {Object} [options.profile] - Import profile (trackProfiles.js); neutral by default
     * @param {Object} [options.columnMapping] - Column name mapping (over the profile's)
     * @param {Function} [options.artifactFilter] - Custom artifact filter function
     * @param {string[]} [options.qualityFlagColumns] - Headers to apply QF filtering against
     * @param {boolean} [options.qualityFilterEnabled=true] - Toggle QF filtering (no-op if qualityFlagColumns is empty)
     * @param {RegExp} [options.qualityFilterPattern] - "good value" regex; rows whose QF cells all match (or are empty) are kept
     */
    constructor(options = {}) {
        this.profile = options.profile || NEUTRAL_TRACK_PROFILE;
        this.columnMapping = {
            ...profileColumns(this.profile),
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
     * Read the next tables by a profile's rules; its columns replace the
     * mapping (a binding set after it overrides them).
     * @param {Object} profile - Import profile (trackProfiles.js)
     */
    setProfile(profile) {
        this.profile = profile || NEUTRAL_TRACK_PROFILE;
        this.columnMapping = profileColumns(this.profile);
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
            const lat = this._number(values, columnIndices.latitude) ?? NaN;
            const lon = this._number(values, columnIndices.longitude) ?? NaN;

            if (isNaN(lat) || isNaN(lon)) continue;

            // Apply artifact filter
            if (this.artifactFilter && this.artifactFilter(lat, lon)) {
                this.filteredRecords++;
                continue;
            }

            // Unbound roles stay empty: one group, one individual, no value
            const dataset = columnIndices.dataset >= 0 ? values[columnIndices.dataset] || 'Unknown' : '';
            const deviceId = columnIndices.deviceId >= 0 ? values[columnIndices.deviceId] || 'Unknown' : '';
            const datetime = columnIndices.datetime >= 0 ? values[columnIndices.datetime] || '' : '';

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
                alt: this._altitude(this._number(values, columnIndices.altitude)),
                speed: this._number(values, columnIndices.speed),
                direction: this._number(values, columnIndices.direction)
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
        // -1 for a role not bound or not in the file: it stays empty
        const indices = {
            dataset: -1,
            deviceId: -1,
            datetime: -1,
            latitude: -1,
            longitude: -1,
            altitude: -1,
            speed: -1,
            direction: -1,
        };
        for (const [key, columnName] of Object.entries(this.columnMapping)) {
            if (!columnName) continue;
            indices[key] = headers.indexOf(columnName);
            if (indices[key] === -1) log.warn(`Column not found: ${columnName}`);
        }
        return indices;
    }

    /**
     * @param {string[]} values - A row
     * @param {number} index - Column index, -1 when the role is unbound
     * @returns {number|null} The cell's number, null when unbound or not a number
     * @private
     */
    _number(values, index) {
        if (index < 0) return null;
        const n = parseFloat(values[index]);
        return Number.isFinite(n) ? n : null;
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
     * Excel dates become the date-time the cell shows, without a zone (read
     * in the profile's zone like a CSV's); numbers become their string form;
     * null/undefined become empty strings.
     * @param {*} cell
     * @returns {string}
     * @private
     */
    _coerceCell(cell) {
        if (cell === null || cell === undefined) return '';
        if (cell instanceof Date) return sheetDateText(cell);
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
     * Parse a timestamp: in the profile's format when it has one, else
     * DD/MM/YYYY HH:MM, YYYY/MM/DD HH:MM or ISO; times without a zone are in
     * the profile's zone (UTC, or 'local').
     * @param {string} datetime
     * @returns {number|null} Unix timestamp in milliseconds
     * @private
     */
    _parseTimestamp(datetime) {
        if (!datetime) return null;
        const { format, zone = 'UTC' } = this.profile.time || {};
        const at = (y, mo, d, h = 0, mi = 0, s = 0) =>
            zone === 'UTC' ? Date.UTC(y, mo - 1, d, h, mi, s) : new Date(y, mo - 1, d, h, mi, s).getTime();
        const valid = (t) => (Number.isFinite(t) ? t : null);

        if (format) {
            const tokens = [];
            const pattern = format.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/YYYY|MM|DD|HH|mm|ss/g, (token) => {
                tokens.push(token);
                return TIME_TOKENS[token];
            });
            const match = datetime.match(new RegExp(pattern));
            if (match) {
                const part = Object.fromEntries(tokens.map((token, i) => [token, +match[i + 1]]));
                return valid(at(part.YYYY, part.MM, part.DD, part.HH, part.mm, part.ss));
            }
        }

        // DD/MM/YYYY HH:MM first (European format, avoids MM/DD ambiguity)
        const match = datetime.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})/);
        if (match) {
            const [, day, month, year, hour, minute] = match;
            return valid(at(+year, +month, +day, +hour, +minute));
        }

        // YYYY/MM/DD HH:MM
        const match2 = datetime.match(/(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})/);
        if (match2) {
            const [, year, month, day, hour, minute] = match2;
            return valid(at(+year, +month, +day, +hour, +minute));
        }

        // ISO (or other Date-parseable strings); an ISO date-time without a zone is in the profile's
        const text = datetime.trim();
        const naive = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(text);
        return valid(new Date(naive && zone === 'UTC' ? `${text.replace(' ', 'T')}Z` : text).getTime());
    }

    /**
     * Altitude within the profile's range ({min, max} metres; outside it reads
     * as 0, e.g. seabirds at the sea surface); none without a value.
     * @param {number|null} alt - Altitude in metres
     * @returns {number|null}
     * @private
     */
    _altitude(alt) {
        const range = this.profile.altitude;
        if (alt === null || !range) return alt;
        return alt < range.min || alt > range.max ? 0 : alt;
    }

    /**
     * Default artifact filter: positions off the globe, the 0,0 fix, and the
     * profile's known artefact areas ({west, east, south, north} boxes).
     * @param {number} lat
     * @param {number} lon
     * @returns {boolean} True if point should be filtered out
     * @private
     */
    _defaultArtifactFilter(lat, lon) {
        // Filter points outside valid geographic range
        if (lat < -90 || lat > 90) return true;
        if (lon < -180 || lon > 180) return true;

        // Filter obvious GPS artifacts (e.g., 0,0)
        if (lat === 0 && lon === 0) return true;

        return (this.profile.exclude || []).some(
            (b) => lat >= b.south && lat <= b.north && lon >= b.west && lon <= b.east
        );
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
