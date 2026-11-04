/**
 * GEOTRACES stations: a dataset per station of a section file (written by
 * tools/geotraces_convert.py: section.json, one bottle file per parameter),
 * in its leg's Outliner folder under GEOTRACES › the section. A section and
 * each of its parameters are read once for all their stations; a station's
 * column is its bottles resampled down a regular depth grid.
 */
import { DataSpec } from '../../project/Dataset.js';
import { dataUrl } from '../../utils/appUrls.js';

export const SECTION_FORMAT = 'prism-geotraces/v1';
export const GROUP = 'GEOTRACES';
export const GROUP_ICON = 'flask';
/** The parameter a station shows before one is chosen. */
export const DEFAULT_PARAMETER = 'CTDTMP';
/** Depth levels of a column, sea level to its deepest sample. */
export const COLUMN_LEVELS = 512;
/** A first sample this shallow (m) stands for the water above it, up to the surface. */
const SURFACE_MIXED_M = 25;
/** Cast kinds of the bottle files (geotraces_convert.py CAST_CODES). */
export const CASTS = ['ultraclean CTD', 'rosette', 'brine sampler'];
/** A station's look before any control sets it: opaque, blended between bottles. */
export const STARTING_LOOK = Object.freeze({ opacity: 1, renderMode: 'linear' });

const sections = new Map(); // path → Promise of the section file
const parameters = new Map(); // path|id → Promise of its bottles per station

/** @returns {string} The folder of a section file (with its slash) */
function folderOf(path) {
    return path.slice(0, path.lastIndexOf('/') + 1);
}

/**
 * The section file (read once per page).
 * @param {string} path - e.g. data/GEOTRACES/GA04N/section.json
 * @returns {Promise<Object>}
 */
export function readSection(path) {
    if (!sections.has(path)) {
        const reading = fetch(dataUrl(path))
            .then((res) => {
                if (!res.ok) throw new Error(`HTTP ${res.status} for ${path}`);
                return res.json();
            })
            .then((json) => {
                if (json?.format !== SECTION_FORMAT) throw new Error(`${path} is not a ${SECTION_FORMAT} file`);
                return json;
            });
        reading.catch(() => sections.delete(path));
        sections.set(path, reading);
    }
    return sections.get(path);
}

/**
 * One parameter's bottles of a section, by station index: {depth, value, cast}
 * arrays in depth order (read once per page).
 * @param {string} path - The section file
 * @param {Object} parameter - Its entry in the section's parameters
 * @returns {Promise<Map<number, {depth: Float64Array, value: Float64Array, cast: Uint8Array}>>}
 */
export function readParameter(path, parameter) {
    const key = `${path}|${parameter.id}`;
    if (!parameters.has(key)) {
        const file = folderOf(path) + parameter.file;
        const reading = fetch(dataUrl(file))
            .then((res) => {
                if (!res.ok) throw new Error(`HTTP ${res.status} for ${file}`);
                return res.json();
            })
            .then((json) => byStation(json.bottles || []));
        reading.catch(() => parameters.delete(key));
        parameters.set(key, reading);
    }
    return parameters.get(key);
}

/** Bottles [station, depth, value, cast] (station then depth order) → per station arrays. */
function byStation(bottles) {
    const runs = new Map();
    for (const b of bottles) {
        let run = runs.get(b[0]);
        if (!run) runs.set(b[0], (run = []));
        run.push(b);
    }
    const out = new Map();
    for (const [s, run] of runs) {
        run.sort((a, b) => a[1] - b[1]);
        out.set(s, {
            depth: Float64Array.from(run, (b) => b[1]),
            value: Float64Array.from(run, (b) => b[2]),
            cast: Uint8Array.from(run, (b) => b[3] ?? 1),
        });
    }
    return out;
}

/** Samples at one depth averaged: [{depth, value}] in depth order. */
function merged(bottles) {
    const out = [];
    for (let i = 0; i < bottles.depth.length; i++) {
        const last = out[out.length - 1];
        if (last && Math.abs(last.depth - bottles.depth[i]) < 0.5) {
            last.sum += bottles.value[i];
            last.n++;
            last.value = last.sum / last.n;
        } else {
            out.push({ depth: bottles.depth[i], value: bottles.value[i], sum: bottles.value[i], n: 1 });
        }
    }
    return out;
}

/**
 * A station's values down its column: `levels` levels from sea level to
 * `bottomM`, each the value at its middle depth; NaN where no sample
 * reaches. Each sample holds from halfway to the one above to halfway to
 * the one below (the first from the surface when shallower than 25 m);
 * 'linear' blends the two samples around a depth, 'nearest' takes the
 * closer one.
 * @param {{depth: Float64Array, value: Float64Array}} bottles
 * @param {number} bottomM
 * @param {'linear'|'nearest'} mode
 * @param {number} [levels]
 * @returns {Float32Array}
 */
export function columnValues(bottles, bottomM, mode, levels = COLUMN_LEVELS) {
    const out = new Float32Array(levels).fill(NaN);
    const s = bottles ? merged(bottles) : [];
    if (!s.length || !(bottomM > 0)) return out;
    const n = s.length;
    const gapAbove = n > 1 ? s[1].depth - s[0].depth : 0;
    const gapBelow = n > 1 ? s[n - 1].depth - s[n - 2].depth : 0;
    const top = s[0].depth <= SURFACE_MIXED_M ? 0 : Math.max(0, s[0].depth - gapAbove / 2);
    const bottom = Math.min(bottomM, s[n - 1].depth + gapBelow / 2);
    let j = 0;
    for (let k = 0; k < levels; k++) {
        const z = ((k + 0.5) / levels) * bottomM;
        if (z < top || z > bottom) continue;
        while (j + 1 < n && s[j + 1].depth < z) j++;
        if (z <= s[0].depth) out[k] = s[0].value;
        else if (j + 1 >= n) out[k] = s[n - 1].value;
        else {
            const a = s[j];
            const b = s[j + 1];
            const t = (z - a.depth) / (b.depth - a.depth);
            out[k] = mode === 'nearest' ? (t < 0.5 ? a.value : b.value) : a.value + t * (b.value - a.value);
        }
    }
    return out;
}

/**
 * Values to 0..1 over a range (NaN kept): linear, or by their logarithms
 * (a range from zero or below: from a ten-thousandth of its high end).
 * @param {Float32Array} values
 * @param {{min: number, max: number}} range
 * @param {'linear'|'log'} scale
 * @returns {Float32Array}
 */
export function normalized(values, range, scale) {
    const out = new Float32Array(values.length);
    const log = scale === 'log' && range.max > 0;
    const lo = log ? Math.log10(range.min > 0 ? range.min : range.max / 1e4) : range.min;
    const hi = log ? Math.log10(range.max) : range.max;
    const span = hi - lo || 1;
    for (let i = 0; i < values.length; i++) {
        const v = values[i];
        if (Number.isNaN(v)) {
            out[i] = NaN;
            continue;
        }
        const x = log ? Math.log10(Math.max(v, 10 ** lo)) : v;
        out[i] = Math.min(1, Math.max(0, (x - lo) / span));
    }
    return out;
}

/** The section's parameter entry of that id (else its first). */
export function parameterOf(section, id) {
    return section?.parameters?.find((p) => p.id === id) ?? section?.parameters?.[0] ?? null;
}

/** A cast's own length (ms): a station known by its casts' starts ends 3 h after its last. */
export const CAST_MS = 3 * 3600e3;

/**
 * When a station was sampled: its span (the IDP: its casts' middle ± half
 * its duration), else its first cast to 3 h after its last.
 * @returns {[number, number]} Epoch ms
 */
export function sampled(station) {
    if (Array.isArray(station?.span) && station.span.length === 2) return station.span;
    const casts = station?.casts?.length ? station.casts : [station?.time ?? 0];
    return [casts[0], casts[casts.length - 1] + CAST_MS];
}

/** "27 May 2013 04:16–12:01 UTC" (one day) or "15 May 19:26 – 16 May 13:18 2013 UTC". */
export function castTimes(times) {
    if (!times?.length) return '';
    const day = (t) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
    const hm = (t) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
    const year = new Date(times[0]).getUTCFullYear();
    const first = times[0];
    const last = times[times.length - 1];
    if (day(first) === day(last)) {
        return `${day(first)} ${year} ${hm(first)}${last > first ? `–${hm(last)}` : ''} UTC`;
    }
    return `${day(first)} ${hm(first)} – ${day(last)} ${hm(last)} ${year} UTC`;
}

/** The leg of a station in its section. */
function legOf(section, station) {
    return section.legs?.find((l) => l.id === station.leg) ?? { id: station.leg, label: station.leg };
}

/** A station's dataset name: "Station 08 · 64PE370" (two digits: the Outliner orders rows by name). */
export function stationName(station) {
    return `Station ${String(station.number).padStart(2, '0')} · ${station.leg}`;
}

/**
 * Dataset options of a section's station.
 * @param {Object} section - The section file
 * @param {Object} station - Its entry in section.stations
 * @param {string} path - The section file's path
 */
export function stationDataset(section, station, path) {
    const leg = legOf(section, station);
    return {
        name: stationName(station),
        dataSpec: DataSpec.GEOTRACES_STATION,
        dataSource: { type: 'geotraces-section', path, station: station.id },
        dataMetadata: stationMetadata(section, station, leg),
        geotracesMetadata: geotracesMetadata(section, station),
        visualization: { ...STARTING_LOOK },
    };
}

function stationMetadata(section, station, leg) {
    return {
        group: GROUP,
        groupIcon: GROUP_ICON,
        subgroup: section.label || section.name,
        leg: leg.label,
        description: `${leg.label}: station ${station.number}, ${castTimes(station.span ?? station.casts)}, deepest sample ${Math.round(station.maxDepth).toLocaleString('en-US')} m`,
        credits: section.credits,
        // The whole section's span: every station reveals on one timeline
        timeRange: { ...section.timeRange },
    };
}

function geotracesMetadata(section, station) {
    return {
        section: { id: section.id, name: section.name, label: section.label },
        station: { ...station },
        parameters: (section.parameters || []).map(({ id, label, unit, group }) => ({ id, label, unit, group })),
    };
}

/**
 * Fill a station dataset named by its source alone (a restored entry) from
 * its section file.
 * @param {Object} dataset
 * @param {Object} section
 * @returns {Object|null} Its station entry
 */
export function describeStation(dataset, section) {
    const id = dataset.dataSource?.station;
    const station = section.stations?.find((s) => s.id === id);
    if (!station) return null;
    const leg = legOf(section, station);
    if (!dataset.name || dataset.name === 'Untitled Dataset') dataset.name = stationName(station);
    Object.assign(dataset.dataMetadata, stationMetadata(section, station, leg));
    Object.assign((dataset.geotracesMetadata ??= {}), geotracesMetadata(section, station));
    return station;
}

/**
 * A bundle's section list (registration listEntries): an entry per station
 * of the section file, read from the list's path.
 * @param {Object} json - The section file
 * @param {{path: string, state?: Object}} list - The bundle's list item
 * @returns {Object[]}
 */
export function stationListEntries(json, { path, state }) {
    if (json?.format !== SECTION_FORMAT) return [];
    return (json.stations || []).map((station) => {
        const {
            name,
            dataSource,
            dataMetadata,
            geotracesMetadata: meta,
            visualization,
        } = stationDataset(json, station, path);
        return {
            type: DataSpec.GEOTRACES_STATION,
            name,
            source: { dataSource, dataMetadata, geotracesMetadata: meta, visualization },
            state: { ...state },
        };
    });
}
