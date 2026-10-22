/**
 * netcdfImport.js - NetCDF files in the Import Data panel (the importer of
 * types/coreTypes.js loads this module once a file is picked). Each data
 * variable on a latitude × longitude grid is a row: a 3-D volume when it has
 * depth levels in metres, else a 2-D field. Its frames are its time steps
 * (up to MAX_TIME_FRAMES, spread evenly); other dimensions stay at their
 * first index. A frame is read at the step (every Nth value along latitude
 * and longitude) that keeps it within the frame budget. Axes, packing,
 * depths and times read by CF (cf.js); grids placed as Remote Data Stream
 * grids are (scaleVolume, surfaceGrid), by their cell edges: a grid east of
 * 180° moved west, a global one on 0–360° turned to −180..180, one across
 * 180° refused.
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

/** Indices 0, step, 2·step… of an axis of `size` values */
const stepped = (size, step) => Array.from({ length: Math.ceil(size / step) }, (_, k) => k * step);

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

function bytesText(bytes) {
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

/**
 * Where the longitudes read (every `step`-th of the axis) go in the scene,
 * which runs −180..180: the columns in scene order (positions in the read
 * window) and their longitudes. East of 180° moves 360° west; a global axis
 * on 0–360 turns at 180°; null for one crossing 180° without going round
 * the world (it cannot be placed in one piece).
 * @param {Float64Array} all - The axis values, in file order
 * @param {number} step
 * @returns {{cols: number[], lons: number[]}|null}
 */
function sceneColumns(all, step) {
    const lons = stepped(all.length, step).map((i) => all[i]);
    const cols = lons.map((_, k) => k);
    let min = Infinity;
    let max = -Infinity;
    for (const l of lons) {
        if (l < min) min = l;
        if (l > max) max = l;
    }
    if (min >= 180) return { cols, lons: lons.map((l) => l - 360) };
    if (max <= 180) return { cols, lons };
    const n = all.length;
    const edgeToEdge = n > 1 ? (Math.abs(all[n - 1] - all[0]) * n) / (n - 1) : 0;
    if (edgeToEdge < 359.9) return null;
    const west = (l) => (l > 180 ? l - 360 : l);
    cols.sort((a, b) => west(lons[a]) - west(lons[b]));
    return { cols, lons: cols.map((k) => west(lons[k])) };
}

/** Why a variable without latitude/longitude axes is not read */
function noGridReason(v) {
    if (v.attributes.coordinates) return 'latitude and longitude are 2-D (a curvilinear grid): not read yet';
    if (v.attributes.grid_mapping) return 'a projected grid (x/y): not read yet';
    return 'no latitude/longitude axes';
}

/**
 * A data variable as a row: how it is read (`plan`) and what the panel shows,
 * or why it cannot be (`reason`, kind null).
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
        depth = { index: axes.depth.index, size: axes.depth.size, vertical };
        depth.values = Array.from(await nc.read(axes.depth.dim, {}, Float64Array));
    }
    const levels = depth ? depth.size : 1;

    const step = frameStep(axes.lat.size, axes.lon.size, levels, budget);
    const place = sceneColumns(await nc.read(axes.lon.dim, {}, Float64Array), step);
    if (!place) return refuse('crosses 180° (the date line): not placed in one piece yet');
    const latsAll = await nc.read(axes.lat.dim, {}, Float64Array);
    const lats = stepped(latsAll.length, step).map((i) => latsAll[i]);

    // Time steps in time order, spread evenly; a time axis without units: its first step
    let times = [{ index: 0, ms: NaN }];
    let timeNote = '';
    if (axes.time) {
        const units = timeUnits(axes.time.coord?.attributes.units);
        if (units) {
            const values = await nc.read(axes.time.dim, {}, Float64Array);
            const order = Array.from(values.keys()).sort((a, b) => values[a] - values[b]);
            times = spread(order.length, MAX_TIME_FRAMES).map((k) => ({
                index: order[k],
                ms: Date.parse(timeToIso(values[order[k]], units)),
            }));
            const n = axes.time.size;
            timeNote = times.length < n ? `${times.length} of ${n} times` : plural(n, 'time');
        } else if (axes.time.size > 1) {
            timeNote = 'time without units: its first step';
        }
    }

    // The window: latitude and longitude at the step, every level, a time set per frame, others first
    const used = new Set([axes.lat.index, axes.lon.index, depth?.index, axes.time?.index]);
    const extras = [];
    v.dims.forEach((dim, i) => {
        if (!used.has(i) && v.shape[i] > 1) extras.push(`first of ${v.shape[i]} ${dim}`);
    });
    const window = { start: v.dims.map(() => 0), count: v.dims.map(() => 1), step: v.dims.map(() => 1) };
    for (const i of [axes.lat.index, axes.lon.index]) {
        window.count[i] = Math.ceil(v.shape[i] / step);
        window.step[i] = step;
    }
    if (depth) window.count[depth.index] = depth.size;

    const nLon = place.lons.length;
    const bytes = lats.length * nLon * levels * TEXEL_BYTES * times.length;
    const parts = [row.unit ? `${row.label} (${row.unit})` : row.label];
    parts.push(`${nLon} × ${lats.length}${depth ? ` × ${levels} levels` : ''}`);
    if (timeNote) parts.push(timeNote);
    if (step > 1) parts.push(`1 value in ${step}`);
    parts.push(...extras, `≈ ${bytesText(bytes)}`);
    return {
        ...row,
        kind: depth ? 'volume' : 'field',
        description: parts.join(' · '),
        bytes,
        plan: {
            window,
            step,
            lat: axes.lat.index,
            lon: axes.lon.index,
            time: axes.time ? axes.time.index : null,
            depth,
            lats,
            lons: place.lons,
            cols: place.cols,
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
        const raw = await nc.read(row.variable, { ...plan.window, start });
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
