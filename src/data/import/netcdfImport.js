/**
 * netcdfImport.js - NetCDF files in the Import Data panel (the importer of
 * types/coreTypes.js loads this module once a file is picked). Each data
 * variable on a latitude × longitude grid is a row: a 3-D volume when it has
 * depth levels in metres, else a 2-D field. Its frames are its time steps
 * (up to MAX_TIME_FRAMES, spread evenly); other dimensions stay at their
 * first index. A frame is read at the step (every Nth value along latitude
 * and longitude) that keeps it within the frame budget. Subset… narrows a
 * row to an area, levels and times, at a step no finer than that
 * (subsetRow). Axes, packing, depths and times read by CF (cf.js); grids
 * placed as Remote Data Stream grids are (scaleVolume, surfaceGrid), by
 * their cell edges: a grid east of 180° moved west, a global one on 0–360
 * turned to −180..180, one across 180° refused.
 *
 * @license MIT
 */
import { openNetCDF } from '../decoders/netcdf.js';
import { defaultFill } from '../decoders/NetCDF3Reader.js';
import { altitudeMetres, cfPacking, cfUnpack, resolveAxis, timeToIso, timeUnits, verticalAxis } from '../cf.js';
import { scaleVolume } from '../loaders/RemoteVolumeLoader.js';
import { cellEdges, surfaceGrid } from '../loaders/RemoteGridLoader.js';
import { IMPORT_FRAME_BYTES, MAX_TIME_FRAMES } from '../../utils/EngineConfig.js';
import { TEXEL_MIN } from '../../utils/volumeTexels.js';

const GROUP = Object.freeze({ group: 'Imported NetCDF', groupIcon: 'globe' });
const ICON = '\u{1F310}'; // 🌐
const TEXEL_BYTES = 4; // a frame's values as Float32 texels
const NUMBERS = new Set(['byte', 'ubyte', 'short', 'ushort', 'int', 'uint', 'int64', 'uint64', 'float', 'double']);

const text = (value) => (typeof value === 'string' ? value.trim() : '');
const isCoordinate = (v) => v.dims.length === 1 && v.dims[0] === v.name;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Up to `max` of the indices 0..n-1, spread evenly (the first and last kept) */
function spread(n, max) {
    if (n <= max) return Array.from({ length: n }, (_, i) => i);
    const stride = (n - 1) / (max - 1);
    return Array.from({ length: max }, (_, i) => Math.round(i * stride));
}

/** The smallest step along latitude and longitude that keeps a frame within the budget */
function frameStep(nLat, nLon, levels, budget) {
    const bytes = (step) => Math.ceil(nLat / step) * Math.ceil(nLon / step) * levels * TEXEL_BYTES;
    let step = 1;
    while (bytes(step) > budget && step < Math.max(nLat, nLon)) step++;
    return step;
}

export function bytesText(bytes) {
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

const degrees = (v) => `${+Math.abs(v).toFixed(2)}°`;

/** An area as read: "31°N–33°N 4°W–2°W" */
export function areaText({ west, east, south, north }) {
    const lat = (v) => degrees(v) + (v < 0 ? 'S' : 'N');
    const lon = (v) => degrees(v) + (v < 0 ? 'W' : 'E');
    return `${lat(south)}–${lat(north)} ${lon(west)}–${lon(east)}`;
}

/** Metres of a level along its axis (down a depth axis, up a height one) */
const metres = (value, vertical) => +(value * vertical.metres).toFixed(1);

/** A level as read: "10 m" */
export function levelText(value, vertical) {
    return `${metres(value, vertical)} m`;
}

/** A time as read, UTC: "2020-01-02 12:00" */
export function timeText(ms) {
    return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') : '?';
}

/** Position of the value nearest `x` (the first of equals) */
function nearest(values, x) {
    let best = 0;
    for (let i = 1; i < values.length; i++) if (Math.abs(values[i] - x) < Math.abs(values[best] - x)) best = i;
    return best;
}

/** Positions of the values nearest `a` and `b`, the lower first */
function between(values, a, b) {
    const i = nearest(values, a);
    const j = nearest(values, b);
    return i <= j ? [i, j] : [j, i];
}

/** Positions of the values nearest those picked [a, b], else of all */
const positions = (values, picked) => (picked ? between(values, ...picked) : [0, values.length - 1]);

/**
 * A longitude axis as the scene runs it, −180..180: its file indices west
 * to east and their longitudes. East of 180° moves 360° west; a global axis
 * on 0–360 turns at 180°; null for one crossing 180° without going round
 * the world (it cannot be placed in one piece).
 * @param {Float64Array} all - The axis values, in file order
 * @returns {{order: number[], values: number[]}|null}
 */
function sceneAxis(all) {
    let min = Infinity;
    let max = -Infinity;
    for (const l of all) {
        if (l < min) min = l;
        if (l > max) max = l;
    }
    let scene = (l) => l;
    if (min >= 180) scene = (l) => l - 360;
    else if (max > 180) {
        const n = all.length;
        const edgeToEdge = n > 1 ? (Math.abs(all[n - 1] - all[0]) * n) / (n - 1) : 0;
        if (edgeToEdge < 359.9) return null;
        scene = (l) => (l > 180 ? l - 360 : l);
    }
    const order = Array.from(all.keys()).sort((a, b) => scene(all[a]) - scene(all[b]));
    return { order, values: order.map((i) => scene(all[i])) };
}

/** Ascending file indices as runs at `step`: {start, count} each */
function runsOf(sorted, step) {
    const runs = [];
    for (const i of sorted) {
        const last = runs[runs.length - 1];
        if (last && i === last.start + last.count * step) last.count++;
        else runs.push({ start: i, count: 1 });
    }
    return runs;
}

/** Why a variable without latitude/longitude axes is not read */
function noGridReason(v) {
    if (v.attributes.coordinates) return 'latitude and longitude are 2-D (a curvilinear grid): not read yet';
    if (v.attributes.grid_mapping) return 'a projected grid (x/y): not read yet';
    return 'no latitude/longitude axes';
}

/**
 * A data variable as a row: its grid (its axes as read) and how the whole
 * of it is read (subsetRow), or why it cannot be (`reason`, kind null).
 */
async function describe(nc, v, budget) {
    const row = { variable: v.name, label: text(v.attributes.long_name) || v.name, unit: text(v.attributes.units) };
    const refuse = (reason) => ({ ...row, kind: null, reason });
    if (v.unreadable) return refuse(v.unreadable);

    // Each dimension's axis, read from its coordinate variable (else its name)
    const axes = {};
    v.dims.forEach((dim, index) => {
        const coord = nc.variable(dim);
        const own = coord && isCoordinate(coord) ? coord : null;
        const kind = resolveAxis(dim, own?.attributes || {});
        if (kind && !axes[kind]) axes[kind] = { dim, index, size: v.shape[index], coord: own };
    });
    if (!axes.lat || !axes.lon) return refuse(noGridReason(v));
    if (!axes.lat.coord || !axes.lon.coord) return refuse('no latitude/longitude values');
    if (v.shape.some((size) => size === 0)) return refuse('no values');

    // Depth levels make a volume, in metres only (pressure and model levels are not placed yet)
    let depth = null;
    if (axes.depth?.size > 1) {
        if (!axes.depth.coord) return refuse('no depth values');
        const vertical = verticalAxis(axes.depth.coord.attributes, axes.depth.dim);
        if (vertical.metres == null) {
            const units = vertical.units ? ` (${vertical.units})` : '';
            return refuse(`levels are ${vertical.pressure ? 'pressure' : 'no depth'}${units}, not metres`);
        }
        depth = { index: axes.depth.index, vertical };
        depth.values = Array.from(await nc.read(axes.depth.dim, {}, Float64Array));
    }

    const lon = sceneAxis(await nc.read(axes.lon.dim, {}, Float64Array));
    if (!lon) return refuse('crosses 180° (the date line): not placed in one piece yet');
    const lats = Array.from(await nc.read(axes.lat.dim, {}, Float64Array));

    // Time steps in time order; a time axis without units: its first step
    let time = null;
    if (axes.time) {
        const units = timeUnits(axes.time.coord?.attributes.units);
        if (units) {
            const values = await nc.read(axes.time.dim, {}, Float64Array);
            const order = Array.from(values.keys()).sort((a, b) => values[a] - values[b]);
            time = { order, ms: order.map((i) => Date.parse(timeToIso(values[i], units))) };
        }
    }

    // Other dimensions stay at their first index
    const used = new Set([axes.lat.index, axes.lon.index, depth?.index, axes.time?.index]);
    const extras = [];
    v.dims.forEach((dim, i) => {
        if (!used.has(i) && v.shape[i] > 1) extras.push(`first of ${v.shape[i]} ${dim}`);
    });

    const grid = {
        ndim: v.dims.length,
        lat: { index: axes.lat.index, values: lats },
        lon: { index: axes.lon.index, ...lon },
        depth,
        time,
        timeIndex: axes.time ? axes.time.index : null,
        untimed: !time && axes.time?.size > 1,
        extras,
        budget,
    };
    return subsetRow({ ...row, kind: depth ? 'volume' : 'field', grid });
}

/** The area of a row's whole grid, by its outer nodes */
function wholeArea({ lat, lon }) {
    const [first, last] = [lat.values[0], lat.values[lat.values.length - 1]];
    return {
        west: lon.values[0],
        east: lon.values[lon.values.length - 1],
        south: Math.min(first, last),
        north: Math.max(first, last),
    };
}

/**
 * A row read as chosen (Subset…): along latitude and longitude, the nodes
 * nearest the area's edges and those between; the levels and times between
 * those nearest the chosen (times spread evenly to MAX_TIME_FRAMES); at the
 * step chosen, never finer than the finest that keeps a frame within the
 * budget, which is the step when none is chosen. Columns are stepped from
 * the area's west edge; across the seam of an axis on 0–360 they are read
 * in two runs.
 * @param {Object} row - A row with a kind (netcdfRows, or subsetRow)
 * @param {Object} [choice] - What differs from the whole grid: area {west, east, south, north}
 *   (degrees; longitudes as the scene runs, −180..180), levels [a, b] (values of the depth axis),
 *   times [a, b] (ms), step (null: the finest that fits)
 * @returns {Object} The row as chosen: choice (at the nodes found), step, finest, frameBytes, bytes,
 *   gridNote, timeNote, description, plan
 */
export function subsetRow(row, choice = {}) {
    const { grid } = row;
    const area = { ...wholeArea(grid), ...choice.area };
    const lat = grid.lat.values;
    const lon = grid.lon.values;

    // Rows from the first in file order, columns from the west, levels, times in time order
    const [j0, j1] = between(lat, area.south, area.north);
    const [p0, p1] = between(lon, area.west, area.east);
    const [k0, k1] = grid.depth ? positions(grid.depth.values, choice.levels) : [0, 0];
    const [t0, t1] = grid.time ? positions(grid.time.ms, choice.times) : [0, 0];
    const levels = k1 - k0 + 1;

    const finest = frameStep(j1 - j0 + 1, p1 - p0 + 1, levels, grid.budget);
    const step = Math.min(Math.max(finest, choice.step || 1), Math.max(j1 - j0 + 1, p1 - p0 + 1));
    const lats = [];
    for (let j = j0; j <= j1; j += step) lats.push(lat[j]);
    const picked = []; // file indices of the columns, west to east
    const lons = [];
    for (let p = p0; p <= p1; p += step) {
        picked.push(grid.lon.order[p]);
        lons.push(lon[p]);
    }
    // Read in file order, a run at a time; cols: each column's place in what is read
    const sorted = [...picked].sort((a, b) => a - b);
    const runs = runsOf(sorted, step);
    const rank = new Map(sorted.map((i, r) => [i, r]));
    const cols = picked.map((i) => rank.get(i));

    let times = [{ index: 0, ms: NaN }];
    let timeNote = grid.untimed ? 'time without units: its first step' : '';
    if (grid.time) {
        const n = t1 - t0 + 1;
        times = spread(n, MAX_TIME_FRAMES).map((k) => ({ index: grid.time.order[t0 + k], ms: grid.time.ms[t0 + k] }));
        timeNote = times.length < n ? `${times.length} of ${n} times` : plural(n, 'time');
    }

    // The window: latitude and longitude at the step, the levels, a time set per frame, others first
    const window = {
        start: new Array(grid.ndim).fill(0),
        count: new Array(grid.ndim).fill(1),
        step: new Array(grid.ndim).fill(1),
    };
    const set = (i, start, count, at = 1) => {
        window.start[i] = start;
        window.count[i] = count;
        window.step[i] = at;
    };
    set(grid.lat.index, j0, lats.length, step);
    set(grid.lon.index, runs[0].start, picked.length, step);
    if (grid.depth) set(grid.depth.index, k0, levels);

    const chosen = {
        area: { west: lon[p0], east: lon[p1], south: Math.min(lat[j0], lat[j1]), north: Math.max(lat[j0], lat[j1]) },
        levels: grid.depth && [grid.depth.values[k0], grid.depth.values[k1]],
        times: grid.time && [grid.time.ms[t0], grid.time.ms[t1]],
        step: choice.step || null,
    };
    const frameBytes = lats.length * lons.length * levels * TEXEL_BYTES;
    const bytes = frameBytes * times.length;
    const gridNote = `${lons.length} × ${lats.length}${grid.depth ? ` × ${plural(levels, 'level')}` : ''}`;
    const parts = [row.unit ? `${row.label} (${row.unit})` : row.label, gridNote];
    // What a subset leaves out of the whole grid
    if (j0 > 0 || j1 < lat.length - 1 || p0 > 0 || p1 < lon.length - 1) parts.push(areaText(chosen.area));
    if (grid.depth && (k0 > 0 || k1 < grid.depth.values.length - 1)) {
        const [top, bottom] = chosen.levels.map((d) => metres(d, grid.depth.vertical)).sort((a, b) => a - b);
        parts.push(k0 === k1 ? `${top} m` : `${top}–${bottom} m`);
    }
    if (timeNote) parts.push(timeNote);
    if (grid.time && (t0 > 0 || t1 < grid.time.ms.length - 1)) {
        const [first, last] = chosen.times.map(timeText);
        parts.push(t0 === t1 ? first : `${first} → ${last}`);
    }
    if (step > 1) parts.push(`1 value in ${step}`);
    parts.push(...grid.extras, `≈ ${bytesText(bytes)}`);
    return {
        ...row,
        choice: chosen,
        step,
        finest,
        frameBytes,
        bytes,
        gridNote,
        timeNote,
        description: parts.join(' · '),
        plan: {
            window,
            step,
            lat: grid.lat.index,
            lon: grid.lon.index,
            time: grid.timeIndex,
            depth: grid.depth && { ...grid.depth, size: levels, values: grid.depth.values.slice(k0, k1 + 1) },
            lats,
            lons,
            cols,
            runs,
            times,
        },
    };
}

/**
 * The rows of a NetCDF file: one per data variable of numbers on two or more
 * dimensions (not a coordinate or a cell bounds). Rows that cannot be read
 * or placed say why (`reason`, kind null).
 * @param {Blob} file
 * @param {number} [budget=IMPORT_FRAME_BYTES] - Bytes of a frame, at most
 * @returns {Promise<{nc: Object, rows: Object[]}>} nc: the file's reader
 */
export async function netcdfRows(file, budget = IMPORT_FRAME_BYTES) {
    const nc = await openNetCDF(file);
    const bounds = new Set(nc.variables.flatMap((v) => [v.attributes.bounds, v.attributes.climatology]));
    const rows = [];
    for (const v of nc.variables) {
        if (v.dims.length < 2 || isCoordinate(v) || bounds.has(v.name) || !NUMBERS.has(v.type)) continue;
        rows.push(await describe(nc, v, budget));
    }
    return { nc, rows };
}

/**
 * A frame's window read, its longitude runs side by side (two across the
 * seam of an axis on 0–360) as the values of one window.
 */
async function readWindow(nc, name, window, { lon, runs }) {
    if (runs.length === 1) return nc.read(name, window);
    const pieces = [];
    for (const run of runs) {
        const start = [...window.start];
        const count = [...window.count];
        start[lon] = run.start;
        count[lon] = run.count;
        pieces.push(await nc.read(name, { ...window, start, count }));
    }
    // Block by block of the dimensions before longitude, each run's values in turn
    const inner = window.count.slice(lon + 1).reduce((a, b) => a * b, 1);
    const outer = window.count.slice(0, lon).reduce((a, b) => a * b, 1);
    const out = new Float32Array(outer * window.count[lon] * inner);
    let o = 0;
    for (let a = 0; a < outer; a++) {
        runs.forEach((run, r) => {
            const n = run.count * inner;
            out.set(pieces[r].subarray(a * n, a * n + n), o);
            o += n;
        });
    }
    return out;
}

/**
 * A frame's values in the order the grid builders take: levels, rows,
 * columns as the file stores them, the columns in scene order.
 */
function gridOrder(raw, { window, lat, lon, depth, cols }) {
    const count = window.count;
    const strides = count.map((_, k) => count.slice(k + 1).reduce((a, b) => a * b, 1));
    const nz = depth ? count[depth.index] : 1;
    const ny = count[lat];
    const nx = count[lon];
    const [sz, sy, sx] = [depth ? strides[depth.index] : 0, strides[lat], strides[lon]];
    const inOrder = cols.every((c, k) => c === k) && sx === 1 && sy === nx && (nz === 1 || sz === ny * nx);
    if (inOrder) return raw;
    const out = new Float32Array(nz * ny * nx);
    let o = 0;
    for (let z = 0; z < nz; z++) {
        for (let y = 0; y < ny; y++) {
            const base = z * sz + y * sy;
            for (let x = 0; x < nx; x++) out[o++] = raw[base + cols[x] * sx];
        }
    }
    return out;
}

/**
 * Dataset options of a row: its frames read, unpacked (NaN where no data)
 * and placed — a volume's as texels over the values' range.
 * @param {Object} nc - The file's reader (netcdfRows)
 * @param {Object} row - A row with a kind
 * @param {string} fileName
 * @returns {Promise<Object>} Options of a volume or 2-D field dataset
 */
export async function netcdfDataset(nc, row, fileName) {
    const { plan } = row;
    const v = nc.variable(row.variable);
    // A variable without _FillValue holds the type's fill where nothing was written
    const packing = cfPacking({ _FillValue: defaultFill(v.type), ...v.attributes });
    const frames = [];
    let min = Infinity;
    let max = -Infinity;
    for (const t of plan.times) {
        const start = [...plan.window.start];
        if (plan.time !== null) start[plan.time] = t.index;
        const raw = await readWindow(nc, row.variable, { ...plan.window, start }, plan);
        const values = gridOrder(cfUnpack(raw, packing), plan);
        for (let i = 0; i < values.length; i++) {
            const x = values[i];
            if (x < min) min = x;
            if (x > max) max = x;
        }
        frames.push({ values, ms: t.ms });
    }
    if (!(max >= min)) throw new Error(`${row.variable}: no values`);

    const timed = frames.length > 1 && frames.every((f) => Number.isFinite(f.ms));
    const timeRange = timed ? { min: frames[0].ms, max: frames[frames.length - 1].ms } : null;
    const nLat = plan.lats.length;
    const nLon = plan.lons.length;
    const [south, north] = cellEdges(plan.lats);
    const [west, east] = cellEdges(plan.lons);
    const common = {
        name: `${fileName.replace(/\.[^.]+$/, '')} — ${row.label}`,
        dataSource: { type: 'file', format: 'netcdf', path: fileName, variable: row.variable, step: plan.step },
    };
    const description = `${row.label}, read from ${fileName}`;

    if (row.kind === 'field') {
        const tile = surfaceGrid(
            frames.map((f) => ({ lats: plan.lats, lons: plan.lons, nLat, nLon, values: f.values })),
            frames.map((f) => f.ms)
        );
        return {
            ...common,
            dataSpec: '2d-field',
            dataMetadata: { description, unit: row.unit, ...GROUP, bounds: { lon: [west, east], lat: [south, north] } },
            fieldMetadata: {
                // Heights in metres follow the shared vertical rule; other values lie flat
                relief: /^(m|meters?|metres?)$/i.test(row.unit) ? 'height' : 'flat',
                timeRange,
            },
            visualization: { visible: true, opacity: 1 },
            localData: { tiles: [tile] },
        };
    }

    // Volume: levels top first, as signed metres (S8: up positive)
    const { values: depths, vertical, size: nDepth } = plan.depth;
    const alts = depths.map((d) => altitudeMetres(d, vertical));
    const topFirst = alts[0] >= alts[nDepth - 1] ? alts : [...alts].reverse();
    const span = max - min > 1e-9 ? max - min : 1;
    const info = { nLon, nLat, nDepth, lats: plan.lats, lons: plan.lons, depths };
    const positive = vertical.down === false ? 'up' : 'down';
    return {
        ...common,
        dataSpec: 'volume',
        dataMetadata: {
            dimensions: { x: nLon, y: nLat, z: nDepth },
            bounds: { lon: [west, east], lat: [south, north], depth: [topFirst[0], topFirst[nDepth - 1]] },
            // Depth of each level, metres down, top first (as the volume's levels)
            depthLevels: topFirst.map((a) => 0 - a),
            actualRange: { min, max },
            valueRange: { min, max },
            unit: row.unit,
            description,
            ...GROUP,
            ...(timeRange && { timeRange }),
        },
        visualization: {
            visible: true,
            renderMode: 'iso',
            // Every real value; no data (texel 0) stays transparent
            thresholdMin: TEXEL_MIN,
            thresholdMax: 1.0,
            opacity: 0.8,
            lighting: 1.0,
            raySteps: 300,
        },
        localData: {
            frames: frames.map((f) => ({
                data: scaleVolume(f.values, info, min, span, positive),
                ...(timed && { timeMs: f.ms }),
            })),
            // The first frame fills in over a few frames
            reveal: true,
        },
    };
}

/**
 * Import Data: the rows of the candidate's file, the candidate becoming the
 * first (ctx.appendAfter takes the others); the first importable one ticked.
 * @param {Object} c - The file's candidate (types/coreTypes.js scan)
 * @param {{appendAfter: Object[]}} ctx
 */
export async function sniffNetcdf(c, ctx) {
    const file = c.files.nc;
    const unread = { format: 'netcdf', disabled: true, checked: false };
    let found;
    try {
        found = await netcdfRows(file);
    } catch (err) {
        Object.assign(c, unread, { type: 'NetCDF — not read', description: err.message });
        return;
    }
    if (!found.rows.length) {
        Object.assign(c, unread, { type: 'NetCDF — no gridded variables' });
        return;
    }
    const ticked = found.rows.findIndex((r) => r.kind);
    found.rows.forEach((row, i) => {
        const target = i === 0 ? c : { files: c.files };
        Object.assign(target, {
            id: `${c.id.split('#')[0]}#${row.variable}`,
            name: `${row.variable} — ${file.name}`,
            type: row.kind === 'volume' ? 'NetCDF — 3-D volumes' : row.kind ? 'NetCDF — 2-D fields' : 'NetCDF — not read',
            description: row.kind ? row.description : `${row.label}: ${row.reason}`,
            icon: ICON,
            format: 'netcdf',
            checked: i === ticked,
            disabled: !row.kind,
            _netcdf: { nc: found.nc, row },
        });
        if (i > 0) ctx.appendAfter.push(target);
    });
}

/**
 * Import Data: the dataset of a ticked row.
 * @returns {Promise<Object|null>} null: not importable as it stands
 */
export async function loadNetcdf(c) {
    const found = c._netcdf;
    if (c.format !== 'netcdf' || !found?.row.kind) return null;
    return { candidate: c, format: 'netcdf', dataset: await netcdfDataset(found.nc, found.row, c.files.nc.name) };
}
