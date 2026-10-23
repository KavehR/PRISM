/**
 * geotiffImport.js - GeoTIFF files in the Import Data panel (the importer of
 * types/coreTypes.js loads this module once a file is picked). Each band of
 * values on a latitude × longitude grid in degrees on WGS 84 (or a datum
 * placed as it) is a row, drawn as a 2-D field; pictures (RGB, colour
 * tables), projected grids and grids on other datums are listed with why
 * they are not read yet. A row reads the copy that keeps a frame within the
 * budget, whole: the full data when it fits, else the file's finest reduced
 * copy (an overview, its maker's resampling: the row names it) that fits,
 * else the coarsest copy at the step that fits, 1 value in N (Kaveh: the
 * file's overviews when it has them). Placed by cell edges as NetCDF grids
 * are (a point raster's cells centred on its tie points): a grid east of
 * 180° moved west, a global one on 0–360 turned to −180..180, one across
 * 180° refused. A band is named by GDAL's description, else (one band) the
 * file's own; its unit is GDAL's, else metres when the file's vertical
 * system is in metres; metres lift as relief, down for a depth system.
 *
 * @license MIT
 */
import { GeoTIFFReader } from '../decoders/GeoTIFFReader.js';
import { coordinateSystem } from '../projections.js';
import { surfaceGrid } from '../loaders/RemoteGridLoader.js';
import { IMPORT_FRAME_BYTES } from '../../utils/EngineConfig.js';
import { TEXEL_BYTES, bytesText, frameStep, runsOf, sceneAxis } from './gridArea.js';

const GROUP = Object.freeze({ group: 'Imported GeoTIFF', groupIcon: 'globe' });
const ICON = '\u{1F30D}'; // 🌍
/** Photometric interpretations of pictures */
const PICTURES = { 2: 'RGB', 3: 'a colour table', 5: 'CMYK', 6: 'YCbCr', 8: 'CIE L*a*b*' };
const DEGREE = 9102; // EPSG angle unit
const METRE = 9001; // EPSG length unit
const USER_DEFINED = 32767;
const WGS84_DATUM = 6326;
/** Vertical systems in metres (EPSG; checked with pyproj): heights up (EGM2008, EGM96, MSL, NAVD88 …), depths down */
const HEIGHTS = new Set([3855, 5773, 5798, 5714, 5703, 5701, 5711, 5705, 5783, 5720, 7839]);
const DEPTHS = new Set([5715, 5866, 5831, 9672]);
const METRES = /^(m|meters?|metres?)$/i;

/** A file's own short description as a band's name: one line, not markup or key=value text */
const asName = (text) => (text && text.length <= 80 && !/[\n<=]/.test(text) ? text : '');

/**
 * Where the full image lies: the corner of its first cell (x0, y0) and the
 * cell size (dx, dy; dy < 0 when rows run south), from ModelTransformation
 * or a tie point and pixel scale; a point raster's tags place cell centres.
 * @returns {{x0: number, y0: number, dx: number, dy: number}|{reason: string}}
 */
function placement({ keys, tiepoint, scale, transform }) {
    const half = keys?.GTRasterTypeGeoKey === 2 ? 0.5 : 0;
    if (transform?.length >= 16) {
        const [a, b, , d, e, f, , h] = transform;
        if (b !== 0 || e !== 0) return { reason: 'a rotated grid: not read yet' };
        return { x0: d - half * a, y0: h - half * f, dx: a, dy: f };
    }
    if (tiepoint?.length >= 6 && scale?.length >= 2) {
        if (tiepoint.length > 6) return { reason: 'placed by several tie points: not read yet' };
        const [i, j, , x, y] = tiepoint;
        const [sx, sy] = scale;
        return { x0: x - (i + half) * sx, y0: y + (j + half) * sy, dx: sx, dy: -sy };
    }
    return { reason: 'no placement (no GeoTIFF tags)' };
}

/** Why a file's coordinate system is not read yet, or null: degrees on WGS 84 or a datum placed as it */
function systemReason(keys) {
    if (!keys) return 'no coordinate system (no geo keys)';
    if (keys.GTModelTypeGeoKey === 1 || keys.ProjectedCSTypeGeoKey != null) {
        const code = keys.ProjectedCSTypeGeoKey;
        let name = code && code !== USER_DEFINED ? `EPSG:${code}` : 'its own projection';
        try {
            name = coordinateSystem(code).name;
        } catch {
            /* named by its number */
        }
        return `a projected grid (${name}): not read yet`;
    }
    if (keys.GTModelTypeGeoKey === 3) return 'geocentric coordinates: not read';
    if ((keys.GeogAngularUnitsGeoKey ?? DEGREE) !== DEGREE) return 'angles not in degrees: not read yet';
    const code = keys.GeographicTypeGeoKey;
    if (code === USER_DEFINED) {
        return keys.GeogGeodeticDatumGeoKey === WGS84_DATUM ? null : 'a datum of its own: not read yet';
    }
    if (!code) return 'no coordinate system named';
    try {
        const crs = coordinateSystem(code);
        return crs.shifted ? `EPSG:${code}, a datum shifted to WGS 84: not read yet` : null;
    } catch (err) {
        return err.message;
    }
}

/** The copies a band can be read from, finest first: the full data, then its overviews */
function copiesOf(images) {
    const [full] = images;
    const overviews = images
        .map((image, index) => ({ ...image, index }))
        .filter((im) => im.overview && im.samples === full.samples && im.width < full.width)
        .sort((a, b) => b.width - a.width);
    return [{ ...full, index: 0 }, ...overviews].map(({ index, width, height }) => ({
        index,
        width,
        height,
        factor: full.width / width,
    }));
}

/**
 * The copy a row reads and its step (Kaveh: the file's overviews when it has
 * them): the finest copy whose values fit the budget, whole; else the
 * coarsest at the step that fits.
 */
export function chooseCopy(copies, budget) {
    const found = copies.find((c) => c.width * c.height * TEXEL_BYTES <= budget);
    if (found) return { copy: found, step: 1 };
    const last = copies[copies.length - 1];
    return { copy: last, step: frameStep(last.height, last.width, 1, budget) };
}

/**
 * A row as read: its copy and step, the nodes' latitudes (first row first)
 * and longitudes (scene order, read in runs of file columns), its sizes and
 * description.
 * @param {Object} row - A row with a kind (geotiffRows)
 */
export function geotiffRow(row) {
    const { grid } = row;
    const { copy, step } = chooseCopy(grid.copies, grid.budget);
    const { x0, y0, dx, dy } = grid.place;
    // A reduced copy covers the full image's area with fewer, larger cells
    const cdx = (dx * grid.width) / copy.width;
    const cdy = (dy * grid.height) / copy.height;
    const axis = sceneAxis(Float64Array.from({ length: copy.width }, (_, c) => x0 + (c + 0.5) * cdx));
    const picked = []; // file columns, west to east
    const lons = [];
    for (let p = 0; p < copy.width; p += step) {
        picked.push(axis.order[p]);
        lons.push(axis.values[p]);
    }
    const sorted = [...picked].sort((a, b) => a - b);
    const rank = new Map(sorted.map((i, r) => [i, r]));
    const lats = [];
    for (let r = 0; r < copy.height; r += step) lats.push(y0 + (r + 0.5) * cdy);
    const frameBytes = lats.length * lons.length * TEXEL_BYTES;
    const parts = [row.unit ? `${row.label} (${row.unit})` : row.label, `${lons.length} × ${lats.length}`];
    if (copy.index > 0) parts.push(`the file's overview 1:${+copy.factor.toFixed(2)}`);
    if (step > 1) parts.push(`1 value in ${step}`);
    parts.push(`≈ ${bytesText(frameBytes)}`);
    return {
        ...row,
        frameBytes,
        description: parts.join(' · '),
        plan: { copy, step, lats, lons, runs: runsOf(sorted, step), cols: picked.map((i) => rank.get(i)) },
    };
}

/**
 * The rows of a GeoTIFF file: one per band of values; a file that cannot be
 * read or placed is one row saying why (`reason`, kind null).
 * @param {Blob} file
 * @param {number} [budget=IMPORT_FRAME_BYTES] - Bytes of a frame, at most
 * @returns {Promise<{reader: GeoTIFFReader, rows: Object[]}>}
 */
export async function geotiffRows(file, budget = IMPORT_FRAME_BYTES) {
    const reader = await GeoTIFFReader.open(file);
    const [full] = reader.images;
    const { keys } = reader.geo;
    const refuse = (reason) => ({ reader, rows: [{ band: null, label: file.name, kind: null, reason }] });

    if (full.photometric in PICTURES) return refuse(`a picture (${PICTURES[full.photometric]}): not read yet`);
    if (full.photometric === 4) return refuse('a transparency mask: not read');
    const place = placement(reader.geo);
    if (place.reason) return refuse(place.reason);
    const reason = systemReason(keys);
    if (reason) return refuse(reason);
    const lons = Float64Array.from({ length: full.width }, (_, c) => place.x0 + (c + 0.5) * place.dx);
    if (!sceneAxis(lons)) return refuse('crosses 180° (the date line): not placed in one piece yet');

    const grid = { width: full.width, height: full.height, place, copies: copiesOf(reader.images), budget };
    // A vertical unit or system of the file's own: its bands' when they name none; a depth system's lie as depths
    const vertical = keys?.VerticalCSTypeGeoKey;
    const fileUnit = keys?.VerticalUnitsGeoKey === METRE || HEIGHTS.has(vertical) || DEPTHS.has(vertical) ? 'm' : '';
    // One band named by nothing else: the file's own description
    const fileLabel = reader.bands.length === 1 ? asName(reader.description) : '';
    const rows = reader.bands.map((band, b) => {
        const unit = band.unit || fileUnit;
        const row = {
            band: b,
            label: band.description || fileLabel || `band ${b + 1}`,
            unit,
            // Metres lift as relief: heights, or depths where the file's system counts down
            relief: METRES.test(unit) ? (DEPTHS.has(vertical) ? 'depth' : 'height') : 'flat',
        };
        // Sample formats: 1 unsigned, 2 signed, 3 float, 4 undefined; 5 and 6 complex
        if (full.formats[b] === 5 || full.formats[b] === 6)
            return { ...row, kind: null, reason: 'complex values: not read' };
        return geotiffRow({ ...row, kind: 'field', grid });
    });
    return { reader, rows };
}

/**
 * Dataset options of a row: its band read at its copy and step (no data
 * NaN, scale and offset applied) as a 2-D field placed by its cell edges.
 * @param {GeoTIFFReader} reader - The file's reader (geotiffRows)
 * @param {Object} row - A row with a kind
 * @param {string} fileName
 * @returns {Promise<Object>} Options of a 2-D field dataset
 */
export async function geotiffDataset(reader, row, fileName) {
    const { copy, step, lats, lons, runs, cols } = row.plan;
    const nLat = lats.length;
    const nLon = lons.length;
    // Each run of file columns read at the step; read column k: its run and place in it
    const reads = [];
    const runOf = [];
    const inRun = [];
    for (const run of runs) {
        const x1 = run.start + (run.count - 1) * step + 1;
        reads.push(await reader.read(copy.index, row.band, [run.start, 0, x1, copy.height], step));
        for (let k = 0; k < run.count; k++) {
            runOf.push(reads.length - 1);
            inRun.push(k);
        }
    }
    const values = new Float32Array(nLat * nLon);
    let any = false;
    for (let r = 0; r < nLat; r++) {
        for (let c = 0; c < nLon; c++) {
            const k = cols[c];
            const read = reads[runOf[k]];
            const v = read.values[r * read.width + inRun[k]];
            values[r * nLon + c] = v;
            if (v === v) any = true;
        }
    }
    if (!any) throw new Error(`${row.label}: no values`);

    const tile = surfaceGrid([{ lats, lons, nLat, nLon, values }], [NaN]);
    const { west, east, south, north } = tile.meta.bounds;
    return {
        name: `${fileName.replace(/\.[^.]+$/, '')} — ${row.label}`,
        dataSource: { type: 'file', format: 'geotiff', path: fileName, band: row.band, image: copy.index, step },
        dataSpec: '2d-field',
        dataMetadata: {
            description: `${row.label}, read from ${fileName}`,
            unit: row.unit,
            ...GROUP,
            bounds: { lon: [west, east], lat: [south, north] },
        },
        // Metres follow the shared vertical rule (heights, or depths); other values lie flat
        fieldMetadata: { relief: row.relief, timeRange: null },
        visualization: { visible: true, opacity: 1 },
        localData: { tiles: [tile] },
    };
}

/**
 * Import Data: the rows of the candidate's file, the candidate becoming the
 * first (ctx.appendAfter takes the others); the first importable one ticked.
 * @param {Object} c - The file's candidate (types/coreTypes.js scan)
 * @param {{appendAfter: Object[]}} ctx
 */
export async function sniffGeotiff(c, ctx) {
    const file = c.files.tif;
    let found;
    try {
        found = await geotiffRows(file);
    } catch (err) {
        Object.assign(c, { format: 'geotiff', disabled: true, checked: false, type: 'GeoTIFF — not read' });
        c.description = err.message;
        return;
    }
    const ticked = found.rows.findIndex((r) => r.kind);
    found.rows.forEach((row, i) => {
        const target = i === 0 ? c : { files: c.files };
        Object.assign(target, {
            id: `${c.id.split('#')[0]}#${row.band ?? 'file'}`,
            name: row.band === null ? file.name : `${row.label} — ${file.name}`,
            type: row.kind ? 'GeoTIFF — 2-D fields' : 'GeoTIFF — not read',
            description: row.kind ? row.description : row.reason,
            icon: ICON,
            format: 'geotiff',
            checked: i === ticked,
            disabled: !row.kind,
            _geotiff: { reader: found.reader, row },
        });
        if (i > 0) ctx.appendAfter.push(target);
    });
}

/**
 * Import Data: the dataset of a ticked row.
 * @returns {Promise<Object|null>} null: not importable as it stands
 */
export async function loadGeotiff(c) {
    const found = c._geotiff;
    if (c.format !== 'geotiff' || !found?.row.kind) return null;
    return {
        candidate: c,
        format: 'geotiff',
        dataset: await geotiffDataset(found.reader, found.row, c.files.tif.name),
    };
}
