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
 * Which variables are the axes is the CF resolver's call (cf.js); a time
 * axis carries its units' epoch + unit length so numeric times convert
 * without re-parsing the string.
 *
 * @license MIT
 */

import { createLogger } from '../../../utils/Logger.js';
import { resolveAxes, timeUnits, verticalAxis } from '../../cf.js';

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
 * @param {Iterable<string>} [coordinateNames] - The dataset's coordinate variables
 *   (from its DDS or ERDDAP .info); without them any variable but bounds may be an axis
 * @returns {{
 *   axes: Record<'lat'|'lon'|'depth'|'time', {
 *       name: string,
 *       actual_range: [number, number] | null,
 *       storageOrder: [number, number] | null,
 *       ascending: boolean | null,
 *       units: string|null,
 *       timeEpochMs?: number,
 *       timeUnitMs?: number,
 *       vertical?: {down: boolean, metres: number|null, pressure: boolean, units: string},
 *   }>,
 *   variables: Record<string, Record<string, any>>,
 *   global: Record<string, any>,
 * }}
 */
export function parseDAS(text, coordinateNames) {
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

    // Range information is derived from the `actual_range` tuple when
    // present; otherwise the entry is emitted with null ranges and the
    // adapter enriches it via coord-vector endpoint fetches. Splitting
    // "is this an axis?" from "what's its range?" lets callers see the
    // topology even when the server omits `actual_range` (HYCOM, most
    // plain THREDDS deployments).
    for (const [axis, name] of Object.entries(resolveAxes(result.variables, coordinateNames))) {
        const attrs = result.variables[name] || {};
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
            const ep = timeUnits(entry.units);
            if (ep) {
                entry.timeEpochMs = ep.epochMs;
                entry.timeUnitMs = ep.unitMs;
            }
        }
        if (axis === 'depth') entry.vertical = verticalAxis(attrs, name);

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

export default { parseDAS };
