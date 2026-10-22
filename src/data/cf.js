/**
 * cf.js - CF conventions read in one place: which coordinate variable is
 * the latitude, longitude, vertical or time axis of a dataset, how a
 * vertical axis reads as signed metres, and time units ("<unit> since
 * <epoch>"). Attributes decide (standard_name, _CoordinateAxisType or
 * axis, units, positive); variable names only when no attribute does.
 *
 * Axis kinds: 'lat' | 'lon' | 'depth' (the vertical, whatever its
 * direction) | 'time'.
 *
 * @license MIT
 */

const KINDS = ['lat', 'lon', 'depth', 'time'];

/** Names that mean an axis when no attribute says which */
const NAMES = {
    lat: /^(lat|latitude|y)$/i,
    lon: /^(lon|longitude|x)$/i,
    depth: /^(depth|altitude|z|lev|level|pressure|plev)$/i,
    time: /^(time|t)$/i,
};

const LAT_UNITS = /^degrees?_?n(orth)?$/i;
const LON_UNITS = /^degrees?_?e(ast)?$/i;
const PRESSURE_UNITS = /^(pa|hpa|kpa|mbar|millibars?|bar|dbar|decibars?|atm)$/i;
const METRES = [
    [/^(m|meters?|metres?)$/i, 1],
    [/^(km|kilometers?|kilometres?)$/i, 1000],
    [/^(cm|centimeters?|centimetres?)$/i, 0.01],
];

/** _CoordinateAxisType values; GeoX/GeoY (projected), RunTime and Ensemble are no axis of ours */
const AXIS_TYPES = {
    Lat: 'lat',
    Lon: 'lon',
    Time: 'time',
    Height: 'depth',
    Pressure: 'depth',
    GeoZ: 'depth',
    GeoX: null,
    GeoY: null,
    RunTime: null,
    Ensemble: null,
};

/** Coordinates of another frame (projected, rotated) and forecast times: none of our axes */
const NOT_AXIS = /^(projection_[xy]_(angular_)?coordinate|grid_latitude|grid_longitude|forecast_reference_time|forecast_period)$/;

function text(value) {
    return typeof value === 'string' ? value.trim() : '';
}

function isVerticalName(sn) {
    return (
        /^(depth|altitude|height|air_pressure|sea_water_pressure|model_level_number)$/.test(sn) ||
        /^(height|depth|altitude)_(above|below)_/.test(sn) ||
        /^(atmosphere|ocean)_\w*coordinate/.test(sn)
    );
}

/** Metres in one unit of a length, or null when the units are no length */
function metresPer(units) {
    for (const [rx, m] of METRES) if (rx.test(units)) return m;
    return null;
}

/**
 * Which axis a variable is.
 * @param {string} name
 * @param {Record<string, any>} [attrs] - Its attributes
 * @returns {'lat'|'lon'|'depth'|'time'|null}
 */
export function resolveAxis(name, attrs) {
    const a = attrs || {};
    const sn = text(a.standard_name).toLowerCase();
    if (sn === 'latitude') return 'lat';
    if (sn === 'longitude') return 'lon';
    if (sn === 'time') return 'time';
    if (isVerticalName(sn)) return 'depth';
    if (NOT_AXIS.test(sn)) return null;

    const type = text(a._CoordinateAxisType);
    if (type in AXIS_TYPES) return AXIS_TYPES[type];

    const units = text(a.units);
    const inMetres = metresPer(units) != null;
    const axis = text(a.axis).toUpperCase();
    if (axis === 'T') return 'time';
    if (axis === 'Z') return 'depth';
    if (axis === 'X') return inMetres ? null : 'lon';
    if (axis === 'Y') return inMetres ? null : 'lat';

    if (LAT_UNITS.test(units)) return 'lat';
    if (LON_UNITS.test(units)) return 'lon';
    if (timeUnits(units)) return 'time';
    if (PRESSURE_UNITS.test(units)) return 'depth';
    const positive = text(a.positive).toLowerCase();
    if (positive === 'up' || positive === 'down') return 'depth';

    const kind = KINDS.find((k) => NAMES[k].test(name || ''));
    // x / y in metres are projected coordinates
    if ((kind === 'lat' || kind === 'lon') && inMetres) return null;
    return kind || null;
}

/**
 * A dataset's axes: for each kind, the first coordinate variable that is it.
 * @param {Record<string, Record<string, any>>} variables - Attributes by variable name
 * @param {Iterable<string>} [coordinateNames] - Its coordinate variables (one dimension,
 *   named as the variable); without them every variable but bounds is a candidate
 * @returns {Partial<Record<'lat'|'lon'|'depth'|'time', string>>} Variable name per kind
 */
export function resolveAxes(variables, coordinateNames) {
    const vars = variables || {};
    let names;
    if (coordinateNames) {
        names = [...coordinateNames];
    } else {
        const bounds = new Set(Object.values(vars).map((a) => a?.bounds));
        names = Object.keys(vars).filter((n) => !bounds.has(n));
    }
    const axes = {};
    for (const name of names) {
        const kind = resolveAxis(name, vars[name]);
        if (kind && !axes[kind]) axes[kind] = name;
    }
    return axes;
}

/**
 * How a vertical axis reads: which way its values grow (`positive`, else
 * its standard name or name, else down as in the ocean) and the metres in
 * one of its units — null when they are no length (pressure, level numbers),
 * 1 when the axis names no units.
 * @param {Record<string, any>} [attrs]
 * @param {string} [name]
 * @returns {{down: boolean, metres: number|null, pressure: boolean, units: string}}
 */
export function verticalAxis(attrs, name = '') {
    const a = attrs || {};
    const units = text(a.units);
    const sn = text(a.standard_name).toLowerCase();
    const pressure = PRESSURE_UNITS.test(units) || /pressure/.test(sn);
    const positive = text(a.positive).toLowerCase();
    let down = true;
    if (positive === 'up' || positive === 'down') down = positive === 'down';
    else if (!pressure && (/^(altitude|height)/.test(sn) || /^(altitude|height)$/i.test(name))) down = false;
    const metres = pressure ? null : units ? metresPer(units) : 1;
    return { down, metres, pressure, units };
}

/**
 * Signed metres (up positive) of a value of a vertical axis; NaN when its
 * units are no length.
 * @param {number} value
 * @param {{down: boolean, metres: number|null}} vertical - verticalAxis()
 */
export function altitudeMetres(value, vertical) {
    if (vertical.metres == null) return NaN;
    const m = value * vertical.metres;
    return vertical.down ? 0 - m : m; // 0 - m: the surface is 0, never -0
}

// ─────────────────────────────────────────────────────────────────────────
// Longitudes — an axis may run 0–360; the scene's run −180..180
// ─────────────────────────────────────────────────────────────────────────

/**
 * A longitude span as the scene places it: one lying east of 180 (an axis
 * running 0–360) moves 360° west, 262..280 → −98..−80; any other comes back
 * as is. A span across 180 cannot be placed in one piece (streams refuse it).
 * @param {number} west
 * @param {number} east
 * @returns {[number, number]}
 */
export function sceneLongitudes(west, east) {
    return Math.min(west, east) >= 180 ? [west - 360, east - 360] : [west, east];
}

// ─────────────────────────────────────────────────────────────────────────
// Packed values — _FillValue, missing_value, valid range, scale and offset
// ─────────────────────────────────────────────────────────────────────────

/**
 * A variable's packing from its attributes (cfUnpack's argument): scale_factor
 * and add_offset, _FillValue, missing_value, the valid range (valid_range,
 * else valid_min / valid_max).
 * @param {Record<string, any>} [attrs]
 * @returns {{scale: number, offset: number, fill: number|null, missing?: number[], valid?: (number|null)[]}}
 */
export function cfPacking(attrs) {
    const a = attrs || {};
    const number = (v) => (Number.isFinite(v) ? v : null);
    const missing = [].concat(a.missing_value ?? []).filter(Number.isFinite);
    const range = [].concat(a.valid_range ?? []).filter(Number.isFinite);
    const valid = range.length === 2 ? range : [number(a.valid_min), number(a.valid_max)];
    return {
        scale: number(a.scale_factor) ?? 1,
        offset: number(a.add_offset) ?? 0,
        fill: number(a._FillValue),
        ...(missing.length && { missing }),
        ...(valid.some(Number.isFinite) && { valid }),
    };
}

/**
 * A variable's packing undone, in place: cells equal to its _FillValue or
 * missing_value (compared as stored, float32 too) or outside its valid range
 * (packed units) become NaN; the others scale × value + offset.
 * @param {Float32Array|number[]} values
 * @param {{scale?: number, offset?: number, fill?: number|null, missing?: number[]|null,
 *   valid?: (number|null)[]|null}} [cf] - Absent bounds of `valid` are open
 * @returns {Float32Array|number[]} values
 */
export function cfUnpack(values, { scale = 1, offset = 0, fill = null, missing = null, valid = null } = {}) {
    const absent = [fill, ...(missing || [])].filter(Number.isFinite).flatMap((v) => [v, Math.fround(v)]);
    const lo = Number.isFinite(valid?.[0]) ? valid[0] : -Infinity;
    const hi = Number.isFinite(valid?.[1]) ? valid[1] : Infinity;
    for (let i = 0; i < values.length; i++) {
        const v = values[i];
        values[i] = v < lo || v > hi || absent.includes(v) ? NaN : v * scale + offset;
    }
    return values;
}

// ─────────────────────────────────────────────────────────────────────────
// Time units — "<unit> since <epoch>"
// ─────────────────────────────────────────────────────────────────────────

const DAY_MS = 86400000;
const YEAR_MS = 365.242198781 * DAY_MS; // udunits' year (tropical); a month is a twelfth

const UNIT_MS = {
    millisecond: 1,
    milliseconds: 1,
    msec: 1,
    msecs: 1,
    ms: 1,
    second: 1000,
    seconds: 1000,
    sec: 1000,
    secs: 1000,
    s: 1000,
    minute: 60000,
    minutes: 60000,
    min: 60000,
    mins: 60000,
    hour: 3600000,
    hours: 3600000,
    hr: 3600000,
    hrs: 3600000,
    h: 3600000,
    day: DAY_MS,
    days: DAY_MS,
    d: DAY_MS,
    week: 7 * DAY_MS,
    weeks: 7 * DAY_MS,
    month: YEAR_MS / 12,
    months: YEAR_MS / 12,
    year: YEAR_MS,
    years: YEAR_MS,
    yr: YEAR_MS,
    yrs: YEAR_MS,
    common_year: 365 * DAY_MS,
    common_years: 365 * DAY_MS,
};

const EPOCH =
    /^(-?\d{1,4})-(\d{1,2})-(\d{1,2})(?:[T\s]+(\d{1,2})(?::(\d{1,2})(?::(\d{1,2}(?:\.\d*)?))?)?)?\s*(?:Z|UTC|GMT)?\s*([+-]\d{1,2}(?::?\d{2})?)?$/i;

/** UTC ms of a CF epoch ("1800-1-1 00:00:0.0", "1970-01-01T00:00:00Z"); time zone UTC unless given */
function epochMs(value) {
    const m = value.trim().match(EPOCH);
    if (!m) return null;
    const d = new Date(0);
    d.setUTCFullYear(+m[1], +m[2] - 1, +m[3]);
    d.setUTCHours(+(m[4] || 0), +(m[5] || 0), 0, 0);
    let ms = d.getTime() + Number(m[6] || 0) * 1000;
    if (m[7]) {
        const [, sign, hh, mm] = m[7].match(/^([+-])(\d{1,2}):?(\d{2})?$/);
        ms -= (sign === '-' ? -1 : 1) * (+hh * 60 + +(mm || 0)) * 60000;
    }
    return Number.isFinite(ms) ? ms : null;
}

/**
 * A time axis's units, "<unit> since <epoch>".
 * @param {string} units
 * @returns {{epochMs: number, unitMs: number}|null} null when not time units
 */
export function timeUnits(units) {
    const m = text(units).match(/^(\w+)\s+since\s+(.+)$/i);
    if (!m) return null;
    const unitMs = UNIT_MS[m[1].toLowerCase()];
    const epoch = unitMs ? epochMs(m[2]) : null;
    return epoch == null ? null : { epochMs: epoch, unitMs };
}

/**
 * ISO time of a value of a time axis.
 * @param {number} value
 * @param {{epochMs: number, unitMs: number}} units - timeUnits()
 * @returns {string|null}
 */
export function timeToIso(value, { epochMs: epoch, unitMs }) {
    const ms = epoch + Number(value) * unitMs;
    return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : null;
}

/**
 * Extents of a dataset's axes from their variables' ranges: {min, max}
 * per kind; times as ISO by the axis's units (none when it has no readable
 * units).
 * @param {Partial<Record<string, string>>} axes - Variable name per kind (resolveAxes)
 * @param {(name: string) => {range?: number[]|null, units?: string|null}|undefined} variableOf
 * @returns {Object}
 */
export function axisExtents(axes, variableOf) {
    const out = {};
    for (const [kind, name] of Object.entries(axes || {})) {
        const v = variableOf(name);
        const a = Number(v?.range?.[0]);
        const b = Number(v?.range?.[1]);
        if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
        const min = Math.min(a, b);
        const max = Math.max(a, b);
        if (kind !== 'time') {
            out[kind] = { min, max };
            continue;
        }
        const t = timeUnits(v.units);
        const iso = t && [timeToIso(min, t), timeToIso(max, t)];
        if (iso?.[0] && iso[1]) out.time = { min: iso[0], max: iso[1] };
    }
    return out;
}
