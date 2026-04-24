/**
 * csvColumnDetect.js — header-based column classification for CSV import.
 *
 * Pure functions: given a chunk of CSV text (header + 1-2 rows is enough),
 * return whether the file looks like a tracking trajectory and which columns
 * map to lat / lon / time / device-id.
 *
 * Used by DataImportPanel's CSV scanner to route a file through the existing
 * TrackingDataLoader pipeline without asking the user to pick columns.
 *
 * Tested by tests/import/csv-column-detect.spec.mjs (no browser required).
 *
 * @license MIT
 */

/**
 * Default mapping that mirrors TrackingDataLoader.DEFAULT_COLUMN_MAPPING.
 * Re-exported here so the importer doesn't import the loader (which pulls
 * in browser-only deps) just to merge defaults.
 */
export const DEFAULT_TRACKING_COLUMN_MAP = {
    dataset: 'dataset',
    deviceId: 'device_id',
    datetime: 'UTC_datetime',
    latitude: 'Latitude',
    longitude: 'Longitude',
    altitude: 'Altitude_m',
    speed: 'speed_km_h',
    direction: 'direction_deg',
};

// Header-name heuristics. Match against a normalized form (lowercase, no
// punctuation, spaces collapsed). Order matters within each list — the
// first match wins, so the most specific candidates come first.
const HEURISTICS = {
    latitude: ['latitude', 'lat', 'lat deg', 'latdeg', 'y'],
    longitude: ['longitude', 'long', 'lon', 'lng', 'lon deg', 'londeg', 'x'],
    datetime: [
        'utc datetime',
        'utcdatetime',
        'datetime',
        'date time',
        'timestamp',
        'iso8601',
        'iso 8601',
        'utc',
        'time',
        'date',
    ],
    deviceId: [
        'device id',
        'deviceid',
        'device',
        'track id',
        'trackid',
        'track',
        'tag id',
        'tagid',
        'tag',
        'individual',
        'bird id',
        'birdid',
        'animal id',
        'animalid',
        'dataset',
    ],
};

/**
 * Normalize a header name for heuristic matching: lowercase, drop everything
 * inside parentheses ("Lat (deg)" → "lat"), collapse separators (_/-/spaces)
 * into single spaces, and trim. Punctuation like ° / # is dropped.
 *
 * @param {string} name
 * @returns {string}
 */
export function normalizeHeader(name) {
    if (typeof name !== 'string') return '';
    return name
        .toLowerCase()
        .replace(/\([^)]*\)/g, ' ') // strip "(deg)"-style annotations
        .replace(/[^a-z0-9]+/g, ' ') // any non-alphanum becomes a space
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Sniff the delimiter used in a CSV's first non-empty line.
 * Looks at comma / semicolon / tab and returns the most frequent.
 * Defaults to comma when nothing wins.
 *
 * @param {string} firstLine
 * @returns {','|';'|'\t'}
 */
export function sniffDelimiter(firstLine) {
    if (typeof firstLine !== 'string' || !firstLine) return ',';
    const counts = {
        ',': (firstLine.match(/,/g) || []).length,
        ';': (firstLine.match(/;/g) || []).length,
        '\t': (firstLine.match(/\t/g) || []).length,
    };
    let best = ',';
    let bestCount = counts[','];
    for (const d of [';', '\t']) {
        if (counts[d] > bestCount) {
            best = d;
            bestCount = counts[d];
        }
    }
    return best;
}

/**
 * Split a CSV line by delimiter, stripping surrounding double-quotes from
 * each field. Matches TrackingDataLoader._parseCsvLine — intentionally
 * simple, doesn't handle embedded delimiters inside quoted fields.
 *
 * @param {string} line
 * @param {string} delimiter
 * @returns {string[]}
 */
export function splitCsvLine(line, delimiter) {
    return line.split(delimiter).map((v) => v.replace(/^"|"$/g, '').trim());
}

/**
 * Match the heuristic lists against a list of normalized header names and
 * return the original header (not normalized) that wins for each role.
 *
 * @param {string[]} headers
 * @returns {{latitude?:string, longitude?:string, datetime?:string, deviceId?:string}}
 */
export function matchTrackingColumns(headers) {
    const normalized = headers.map((h) => normalizeHeader(h));
    const result = {};
    for (const [role, candidates] of Object.entries(HEURISTICS)) {
        for (const cand of candidates) {
            const idx = normalized.indexOf(cand);
            if (idx !== -1) {
                result[role] = headers[idx];
                break;
            }
        }
    }
    return result;
}

/**
 * Classify a CSV chunk for tracking import. Returns a detection object the
 * scanner can stick on the candidate.
 *
 * @param {string} csvHead - first ~few KB of CSV text (header + ≥1 data row)
 * @returns {{
 *   kind: 'tracking'|'unknown',
 *   reason?: string,
 *   delimiter?: string,
 *   headers?: string[],
 *   columnMap?: object
 * }}
 */
export function detectTrackingColumns(csvHead) {
    if (typeof csvHead !== 'string' || !csvHead.trim()) {
        return { kind: 'unknown', reason: 'Empty file' };
    }

    // Find the first non-empty line as the header
    const lines = csvHead.split(/\r?\n/);
    let headerLine = null;
    for (const ln of lines) {
        if (ln.trim().length > 0) {
            headerLine = ln;
            break;
        }
    }
    if (!headerLine) {
        return { kind: 'unknown', reason: 'No header row' };
    }

    const delimiter = sniffDelimiter(headerLine);
    const headers = splitCsvLine(headerLine, delimiter);
    if (headers.length < 2) {
        return { kind: 'unknown', reason: 'Single-column file', delimiter, headers };
    }

    const matched = matchTrackingColumns(headers);

    if (!matched.latitude || !matched.longitude) {
        return {
            kind: 'unknown',
            reason: 'No lat/lon columns detected',
            delimiter,
            headers,
        };
    }
    if (!matched.datetime) {
        return {
            kind: 'unknown',
            reason: 'lat/lon detected but no time column',
            delimiter,
            headers,
        };
    }

    // Build a TrackingDataLoader-shaped column map. deviceId/dataset are
    // optional — fall back to defaults so a file with just lat/lon/time
    // still imports as a single-track dataset.
    const columnMap = {
        latitude: matched.latitude,
        longitude: matched.longitude,
        datetime: matched.datetime,
    };
    if (matched.deviceId) columnMap.deviceId = matched.deviceId;
    return {
        kind: 'tracking',
        delimiter,
        headers,
        columnMap,
    };
}
