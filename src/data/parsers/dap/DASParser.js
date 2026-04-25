/**
 * DASParser.js — Parse the OPeNDAP DAP2 "Dataset Attribute Structure" text.
 *
 * The .das document carries variable attributes (units, long_name, actual_range,
 * _FillValue, …) plus global attributes (CF-convention metadata). We reuse the
 * same output shape ERDDAPCanonicalInfo produces so the RemoteDataPanel's
 * `fetchCanonicalInfo` contract is satisfied for free.
 *
 * Format (DAP2, common variants):
 *   Attributes {
 *       <varName> {
 *           Float64 actual_range 44.5, 70.0;
 *           String units "degrees_north";
 *           Float32 _FillValue -9.96921e+36;
 *       }
 *       NC_GLOBAL {
 *           String title "...";
 *       }
 *   }
 *
 * ERDDAP wraps variables under a `s { ... }` block; Hyrax emits them flat.
 * Both are handled.
 *
 * Time axes use CF convention: `units = "<unit> since <epoch>"`. The parser
 * extracts an epoch + unit multiplier so the adapter can convert numeric time
 * values to ISO-8601 without re-parsing the string.
 *
 * @license MIT
 */

import { createLogger } from '../../../utils/Logger.js';

const log = createLogger('DASParser');

/**
 * Parse a DAS document and return canonical-info-shaped metadata.
 *
 * Axis classification and range derivation are independent concerns: the
 * parser always emits an axis entry for any classified coordinate variable
 * (so downstream adapters know what axes exist) but leaves `actual_range`
 * / `storageOrder` / `ascending` as `null` when the DAS doesn't carry an
 * `actual_range` attribute. ERDDAP-served DAP2 carries it; bare DAP2
 * (HYCOM, plain THREDDS, Hyrax) typically doesn't, in which case the
 * adapter is expected to enrich the axis records via coord-vector
 * endpoint fetches before the panel reads them.
 *
 * @param {string} text
 * @returns {{
 *   axes: Record<'lat'|'lon'|'depth'|'time', {
 *       name: string,
 *       actual_range: [number, number] | null,
 *       storageOrder: [number, number] | null,
 *       ascending: boolean | null,
 *       units: string|null,
 *       timeEpochMs?: number,
 *       timeUnitMs?: number,
 *   }>,
 *   variables: Record<string, Record<string, any>>,
 *   global: Record<string, any>,
 * }}
 */
export function parseDAS(text) {
    const result = { axes: {}, variables: {}, global: {} };
    const stack = [];
    const lines = text.split(/\r?\n/);

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) continue;
        if (line.startsWith('//')) continue;

        const open = line.match(/^([A-Za-z_][\w.]*)\s*\{$/);
        if (open) {
            stack.push(open[1]);
            continue;
        }
        if (line === '}' || line === '};') {
            stack.pop();
            continue;
        }

        if (stack.length < 1 || stack[0] !== 'Attributes') continue;
        const parent = stack[stack.length - 1];

        if (parent === 'NC_GLOBAL') {
            const attr = _parseAttrLine(line);
            if (attr) result.global[attr.name] = attr.value;
            continue;
        }
        if (parent === 's' || parent === 'Attributes') {
            // Wrapper — no var context on a bare attr line.
            continue;
        }

        const inVarBlock =
            (stack.length === 2) || // Attributes { <var> { ... } }
            (stack.length === 3 && stack[1] === 's'); // Attributes { s { <var> { ... } } }
        if (!inVarBlock) continue;

        const attr = _parseAttrLine(line);
        if (!attr) continue;
        const v = (result.variables[parent] ||= {});
        v[attr.name] = attr.value;
    }

    // Classify variables as axes. Range information is derived from the
    // `actual_range` tuple when present; otherwise the entry is emitted
    // with null ranges and the adapter enriches it via coord-vector
    // endpoint fetches. Splitting "is this an axis?" from "what's its
    // range?" lets callers see the topology even when the server omits
    // `actual_range` (HYCOM, most plain THREDDS deployments).
    for (const [name, attrs] of Object.entries(result.variables)) {
        const axis = classifyAxis(name, attrs);
        if (!axis) continue;

        const units = typeof attrs.units === 'string' ? attrs.units : null;
        const entry = { name, actual_range: null, storageOrder: null, ascending: null, units };

        const raw = attrs.actual_range;
        if (Array.isArray(raw) && raw.length >= 2) {
            const a = Number(raw[0]);
            const b = Number(raw[1]);
            if (Number.isFinite(a) && Number.isFinite(b)) {
                entry.actual_range = [Math.min(a, b), Math.max(a, b)];
                entry.storageOrder = [a, b];
                entry.ascending = a <= b;
            }
        }

        if (axis === 'time' && entry.units) {
            const ep = parseTimeUnits(entry.units);
            if (ep) {
                entry.timeEpochMs = ep.epochMs;
                entry.timeUnitMs = ep.unitMs;
            }
        }

        result.axes[axis] = entry;
    }

    const totalAxes = Object.keys(result.axes).length;
    const totalVars = Object.keys(result.variables).length;
    const rangeless = Object.values(result.axes).filter((a) => a.actual_range == null);

    if (totalAxes === 0 && totalVars > 0) {
        log.warn(
            `DAS parse classified 0 coordinate axes from ${totalVars} variables — ` +
                `downstream extents will use .dds dimension sizes only`,
        );
    } else if (rangeless.length > 0) {
        log.info(
            `DAS parse: ${totalAxes} axes classified, ${rangeless.length} need range enrichment ` +
                `(${rangeless.map((a) => a.name).join(', ')}) — adapter will fetch endpoint coord values`,
        );
    }

    return result;
}

/**
 * Parse a single DAS attribute line.
 * Examples:
 *   Float64 actual_range 44.625, 70.0;
 *   String units "degrees_north";
 *   Float32 _FillValue -30000.0;
 *   String long_name "Monthly mean SST";
 *
 * @returns {{name: string, value: any} | null}
 */
function _parseAttrLine(line) {
    if (!line.endsWith(';')) return null;
    const body = line.slice(0, -1).trim();
    const m = body.match(/^(\S+)\s+([A-Za-z_][\w.]*)\s+(.*)$/);
    if (!m) return null;
    const type = m[1];
    const name = m[2];
    const rest = m[3].trim();

    let value;
    if (type === 'String') {
        value = _parseStringValue(rest);
    } else if (/^(Float|Int|UInt|Byte|Short|Long|Double)/.test(type)) {
        const nums = rest.split(',').map((s) => parseFloat(s.trim()));
        value = nums.length === 1 ? nums[0] : nums;
    } else if (type === 'URL' || type === 'Url') {
        value = _parseStringValue(rest);
    } else {
        value = rest;
    }
    return { name, value };
}

/**
 * Strip the outer quotes from a DAS String value and unescape `\"` sequences.
 * Unquoted values (some servers emit them) pass through as-is.
 * @private
 */
function _parseStringValue(rest) {
    if (rest.startsWith('"') && rest.endsWith('"') && rest.length >= 2) {
        return rest.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
    return rest;
}

// ─────────────────────────────────────────────────────────────────────────
// CF time-units parsing — "<unit> since <epoch>"
// ─────────────────────────────────────────────────────────────────────────

const UNIT_MS = {
    second: 1000,
    seconds: 1000,
    sec: 1000,
    secs: 1000,
    s: 1000,
    minute: 60 * 1000,
    minutes: 60 * 1000,
    min: 60 * 1000,
    hour: 3600 * 1000,
    hours: 3600 * 1000,
    hr: 3600 * 1000,
    hrs: 3600 * 1000,
    h: 3600 * 1000,
    day: 86400 * 1000,
    days: 86400 * 1000,
    d: 86400 * 1000,
};

/**
 * Parse a CF-convention time-units string into `{epochMs, unitMs}`.
 * Returns null if the string doesn't match the pattern.
 *
 * Examples the parser accepts:
 *   "days since 1800-01-01 00:00:0.0"   → epoch=1800-01-01 UTC, unitMs=86400e3
 *   "hours since 1980-01-01T00:00:00Z"  → epoch=1980-01-01 UTC, unitMs=3600e3
 *   "seconds since 1970-01-01"          → epoch=1970-01-01 UTC, unitMs=1000
 *
 * @param {string} units
 * @returns {{epochMs: number, unitMs: number} | null}
 */
export function parseTimeUnits(units) {
    if (typeof units !== 'string') return null;
    const m = units.match(/^(\w+)\s+since\s+(.+?)\s*$/i);
    if (!m) return null;
    const unitKey = m[1].toLowerCase();
    const unitMs = UNIT_MS[unitKey];
    if (!unitMs) return null;

    // Normalize the epoch string: accept ISO-ish and loose CF forms.
    // Replace first space between date & time with 'T' so Date.parse accepts.
    let epochStr = m[2].trim().replace(/\s+/, 'T');
    // Strip trailing "UTC"/"GMT" labels so we can force UTC unambiguously.
    const hadExplicitTz = /Z$|[+-]\d{2}:?\d{2}$/.test(epochStr) || /\s+(UTC|GMT)$/i.test(epochStr);
    epochStr = epochStr.replace(/\s+(UTC|GMT)$/i, '');
    // CF convention: time axes are UTC unless the units string says
    // otherwise. An epoch without explicit TZ would otherwise be read as
    // local time by Date.parse — anchor it to UTC by appending 'Z'.
    if (!hadExplicitTz) epochStr += 'Z';
    const epochMs = Date.parse(epochStr);
    if (!Number.isFinite(epochMs)) {
        const dateOnly = epochStr.replace(/Z$/, '').split('T')[0];
        const alt = Date.parse(dateOnly + 'T00:00:00Z');
        if (!Number.isFinite(alt)) return null;
        return { epochMs: alt, unitMs };
    }
    return { epochMs, unitMs };
}

// ─────────────────────────────────────────────────────────────────────────
// Axis classification
// ─────────────────────────────────────────────────────────────────────────

/**
 * Classify a variable as a coordinate axis based on its name and
 * _CoordinateAxisType attribute. Returns null when the variable is not a
 * coordinate axis.
 *
 * @param {string} name
 * @param {Record<string, any>} attrs
 * @returns {'lat'|'lon'|'depth'|'time'|null}
 */
export function classifyAxis(name, attrs) {
    const lname = (name || '').toLowerCase();
    const cat = attrs?._CoordinateAxisType || attrs?.axis;
    if (cat === 'Time' || cat === 'T' || lname === 'time' || lname === 't') return 'time';
    if (
        cat === 'Height' ||
        cat === 'Z' ||
        lname === 'depth' ||
        lname === 'altitude' ||
        lname === 'z' ||
        lname === 'lev' ||
        lname === 'level' ||
        lname === 'pressure' ||
        lname === 'plev'
    ) {
        return 'depth';
    }
    if (cat === 'Lat' || cat === 'Y' || lname === 'latitude' || lname === 'lat' || lname === 'y') return 'lat';
    if (cat === 'Lon' || cat === 'X' || lname === 'longitude' || lname === 'lon' || lname === 'x') return 'lon';
    return null;
}

export default { parseDAS, parseTimeUnits, classifyAxis };
