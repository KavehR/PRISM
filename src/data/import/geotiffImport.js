/**
 * geotiffImport.js - GeoTIFF files in the Import Data panel (the importer of
 * types/coreTypes.js loads this module once a file is picked). Each band of
 * values is a row, drawn as a 2-D field: on a latitude × longitude grid in
 * degrees on WGS 84 (or a datum placed as it) as it is; in another system
 * (an EPSG number, or a projection or datum of the file's own geo keys)
 * redrawn onto latitude/longitude, each node the value of the cell it
 * falls in (Kaveh, [5/8]). Pictures (RGB, colour tables) are listed with
 * why they are not read yet. A row reads the copy that keeps a frame within the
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
import { coordinateSystem, known } from '../projections.js';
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
/** Linear units (EPSG): metres in one (metre, foot, US survey foot, kilometre) */
const LINEAR = { 9001: 1, 9002: 0.3048, 9003: 1200 / 3937, 9036: 1000 };
/** Projection methods (ProjCoordTransGeoKey) read, by name */
const METHODS = {
    1: 'Transverse Mercator',
    7: 'Mercator',
    8: 'Lambert conformal conic',
    9: 'Lambert conformal conic',
    10: 'Lambert azimuthal equal-area',
    11: 'Albers equal-area',
    15: 'polar stereographic',
    16: 'oblique stereographic',
    17: 'equirectangular',
};
/** Points per edge taken to degrees for a redrawn grid's box */
const EDGE_POINTS = 64;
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

/**
 * The datum part of a proj string for a file's geographic system: that of
 * its EPSG number (the table's) or of its datum's number (EPSG numbers
 * geographic systems 4xxx after their datums 6xxx); else its ellipsoid with
 * the shift the file gives, one of WGS 84's shape without a shift placed as
 * WGS 84 (as a datum "based on" it).
 * @returns {{def: string}|{reason: string}}
 */
function datumOf(keys) {
    const gcs = keys.GeographicTypeGeoKey;
    const datum = keys.GeogGeodeticDatumGeoKey;
    const code = gcs && gcs !== USER_DEFINED ? gcs : datum >= 6000 && datum < 7000 ? datum - 2000 : null;
    const pm = keys.GeogPrimeMeridianLongGeoKey ? ` +pm=${keys.GeogPrimeMeridianLongGeoKey}` : '';
    if (code) {
        const def = known(code);
        if (!def?.includes('+proj=longlat')) return { reason: `the datum of EPSG:${code}: not known yet` };
        return { def: def.replace(/\+proj=longlat|\+no_defs/g, '').trim() + pm };
    }
    const a = keys.GeogSemiMajorAxisGeoKey;
    const rf = keys.GeogInvFlatteningGeoKey;
    const b = keys.GeogSemiMinorAxisGeoKey;
    if (!(a > 0) || !(rf > 0 || b > 0)) return { reason: 'a datum of its own, not described: not read yet' };
    const shape = rf > 0 ? `+a=${a} +rf=${rf}` : `+a=${a} +b=${b}`;
    const shift = keys.GeogTOWGS84GeoKey;
    if (shift?.length >= 3) return { def: `${shape} +towgs84=${Array.from(shift).join(',')}${pm}` };
    const wgs84Shape = Math.abs(a - 6378137) < 1 && (rf > 0 ? Math.abs(rf - 298.2572) < 0.001 : true);
    if (wgs84Shape) return { def: shape + pm };
    return { reason: 'a datum of its own without its shift to WGS 84: not read yet' };
}

/**
 * A projection of a file's own (ProjectedCSTypeGeoKey user-defined, as GDAL
 * writes one without an EPSG number): its method and parameters as a proj
 * string, the false origins (in the file's linear unit) in metres, its
 * coordinates in its unit.
 * @returns {{def: string, name: string}|{reason: string}}
 */
function projectionOf(keys) {
    const method = keys.ProjCoordTransGeoKey;
    if (!METHODS[method]) return { reason: `a projection (method ${method ?? 'not named'}): not read yet` };
    const toMetre = LINEAR[keys.ProjLinearUnitsGeoKey ?? METRE];
    if (!toMetre) return { reason: `a linear unit (EPSG:${keys.ProjLinearUnitsGeoKey}): not read yet` };
    const datum = datumOf(keys);
    if (datum.reason) return datum;
    const k = (name) => keys[`Proj${name}GeoKey`];
    const origin = (lat, lon) => `+lat_0=${k(lat) ?? 0} +lon_0=${k(lon) ?? 0}`;
    const xy = (e, n) => `+x_0=${(k(e) ?? 0) * toMetre} +y_0=${(k(n) ?? 0) * toMetre}`;
    const natural = `${origin('NatOriginLat', 'NatOriginLong')} ${xy('FalseEasting', 'FalseNorthing')}`;
    const scale = `+k=${k('ScaleAtNatOrigin') ?? 1}`;
    const lat = k('NatOriginLat') ?? 90;
    const proj = {
        1: `+proj=tmerc ${natural} ${scale}`,
        7: `+proj=merc ${natural} ${k('StdParallel1') != null ? `+lat_ts=${k('StdParallel1')}` : scale}`,
        8:
            `+proj=lcc +lat_1=${k('StdParallel1')} +lat_2=${k('StdParallel2')} ` +
            `${origin('FalseOriginLat', 'FalseOriginLong')} ${xy('FalseOriginEasting', 'FalseOriginNorthing')}`,
        9: `+proj=lcc +lat_1=${lat} ${natural} ${scale}`,
        10: `+proj=laea ${origin('CenterLat', 'CenterLong')} ${xy('FalseEasting', 'FalseNorthing')}`,
        11: `+proj=aea +lat_1=${k('StdParallel1')} +lat_2=${k('StdParallel2')} ${natural}`,
        // Polar: the latitude of true scale, or the pole's own scale
        15:
            `+proj=stere +lat_0=${lat < 0 ? -90 : 90} ${Math.abs(lat) < 90 ? `+lat_ts=${lat}` : scale} ` +
            `+lon_0=${k('StraightVertPoleLong') ?? k('NatOriginLong') ?? 0} ${xy('FalseEasting', 'FalseNorthing')}`,
        16: `+proj=sterea ${natural} ${scale}`,
        17: `+proj=eqc +lat_ts=${k('StdParallel1') ?? 0} ${origin('CenterLat', 'CenterLong')} ${xy('FalseEasting', 'FalseNorthing')}`,
    }[method];
    const citation = [keys.PCSCitationGeoKey, keys.GTCitationGeoKey]
        .map((t) => (typeof t === 'string' ? t.replace(/\0+$/, '').trim() : ''))
        .find((t) => t && t.length <= 80 && !/^unknown$|\|/i.test(t));
    return {
        def: `${proj} ${datum.def} ${toMetre === 1 ? '+units=m' : `+to_meter=${toMetre}`} +no_defs`,
        name: citation || `a ${METHODS[method]} projection of its own`,
    };
}

/**
 * A file's coordinate system: degrees on WGS 84 (or a datum placed as it),
 * read as they are; another (a projection, degrees on a shifted datum),
 * redrawn onto latitude/longitude; or why it is not read.
 * @returns {{crs: Object, definition: number|string, name: string, redraw: boolean}|{reason: string}}
 */
function systemOf(keys) {
    if (!keys) return { reason: 'no coordinate system (no geo keys)' };
    if (keys.GTModelTypeGeoKey === 3) return { reason: 'geocentric coordinates: not read' };
    let definition;
    let name = null;
    if (keys.GTModelTypeGeoKey === 1 || keys.ProjectedCSTypeGeoKey != null) {
        const pcs = keys.ProjectedCSTypeGeoKey;
        if (pcs && pcs !== USER_DEFINED) definition = pcs;
        else {
            const own = projectionOf(keys);
            if (own.reason) return own;
            ({ def: definition, name } = own);
        }
    } else {
        if ((keys.GeogAngularUnitsGeoKey ?? DEGREE) !== DEGREE)
            return { reason: 'angles not in degrees: not read yet' };
        const gcs = keys.GeographicTypeGeoKey;
        if (gcs && gcs !== USER_DEFINED) definition = gcs;
        else {
            const datum = datumOf(keys);
            if (datum.reason) return datum;
            definition = `+proj=longlat ${datum.def} +no_defs`;
            name = 'degrees on a datum of its own';
        }
    }
    let crs;
    try {
        crs = coordinateSystem(definition);
    } catch (err) {
        return { reason: err.message };
    }
    return { crs, definition, name: name || crs.name, redraw: !crs.geographic || crs.shifted };
}

/**
 * The latitude/longitude box of a grid in another system: points of its
 * edges and inner rows taken to degrees; a pole inside it opens the box to
 * every longitude and that pole.
 * @returns {{west: number, east: number, south: number, north: number}|{reason: string}}
 */
function lonLatExtent(crs, { x0, y0, dx, dy }, width, height) {
    const lons = [];
    const lats = [];
    const add = (u, v) => {
        const [lon, lat] = crs.toLonLat(x0 + u * dx, y0 + v * dy);
        if (Number.isFinite(lon) && Number.isFinite(lat)) {
            lons.push(lon);
            lats.push(lat);
        }
    };
    for (let i = 0; i <= EDGE_POINTS; i++) {
        const t = i / EDGE_POINTS;
        for (let j = 0; j <= 8; j++) add(t * width, (j / 8) * height);
        add(0, t * height);
        add(width, t * height);
    }
    if (!lons.length) return { reason: 'not placed: its corners lie outside its projection' };
    const south = Math.min(...lats);
    const north = Math.max(...lats);
    const holds = (lat) => {
        const [x, y] = crs.fromLonLat(0, lat);
        const [u, v] = [(x - x0) / dx, (y - y0) / dy];
        return u >= 0 && u <= width && v >= 0 && v <= height;
    };
    if (holds(90)) return { west: -180, east: 180, south, north: 90 };
    if (holds(-90)) return { west: -180, east: 180, south: -90, north };
    const west = Math.min(...lons);
    const east = Math.max(...lons);
    // Wider than half the world: across 180° when its longitudes from 0 to 360 are narrower
    const east360 = lons.map((l) => (l < 0 ? l + 360 : l));
    if (east - west > 180 && Math.max(...east360) - Math.min(...east360) < 180) {
        return { reason: 'crosses 180° (the date line): not placed in one piece yet' };
    }
    return { west, east, south, north };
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
 * A row in another system as redrawn ([5/8]): its copy and step chosen as a
 * latitude/longitude row's, then a latitude/longitude grid over its box
 * with as many cells as the copy read, shaped as the box is on the ground
 * (its width at its middle latitude; GDAL's equal-diagonal rule gives a
 * polar grid two rows) — degrees on a shifted datum keep their own cells —
 * within the budget; each node takes the value of the cell it falls in.
 * @param {Object} row - A row with a kind whose grid has a system to redraw and a box (geotiffRows)
 */
export function redrawnRow(row) {
    const { grid } = row;
    const { copy, step } = chooseCopy(grid.copies, grid.budget);
    const { west, east, south, north } = grid.box;
    let nLon;
    let nLat;
    if (grid.system.crs.geographic) {
        // Degrees on a shifted datum: cells of the copy's own size
        nLon = Math.max(1, Math.round((east - west) / Math.abs((grid.place.dx * grid.width * step) / copy.width)));
        nLat = Math.max(1, Math.round((north - south) / Math.abs((grid.place.dy * grid.height * step) / copy.height)));
    } else {
        const cells = Math.ceil(copy.width / step) * Math.ceil(copy.height / step);
        const middle = (((north + south) / 2) * Math.PI) / 180;
        const aspect = ((east - west) * Math.max(Math.cos(middle), 0.01)) / Math.max(north - south, 1e-9);
        nLat = Math.max(1, Math.round(Math.sqrt(cells / aspect)));
        nLon = Math.max(1, Math.round(cells / nLat));
    }
    while (nLon * nLat * TEXEL_BYTES > grid.budget) {
        nLat = Math.max(1, Math.floor(nLat * 0.95));
        nLon = Math.max(1, Math.floor(nLon * 0.95));
    }
    const dlon = (east - west) / nLon;
    const dlat = (north - south) / nLat;
    const frameBytes = nLon * nLat * TEXEL_BYTES;
    const parts = [row.unit ? `${row.label} (${row.unit})` : row.label, `${nLon} × ${nLat}`];
    parts.push(`redrawn from ${grid.system.name}`);
    if (copy.index > 0) parts.push(`the file's overview 1:${+copy.factor.toFixed(2)}`);
    if (step > 1) parts.push(`1 value in ${step}`);
    parts.push(`≈ ${bytesText(frameBytes)}`);
    const { x0, y0, dx, dy } = grid.place;
    return {
        ...row,
        frameBytes,
        description: parts.join(' · '),
        plan: {
            copy,
            step,
            lats: Array.from({ length: nLat }, (_, j) => north - (j + 0.5) * dlat),
            lons: Array.from({ length: nLon }, (_, i) => west + (i + 0.5) * dlon),
            redraw: {
                definition: grid.system.definition,
                // The copy's own cells: a reduced copy covers the full image's area
                source: {
                    x0,
                    y0,
                    dx: (dx * grid.width) / copy.width,
                    dy: (dy * grid.height) / copy.height,
                    width: copy.width,
                    height: copy.height,
                },
                grid: { west, north, dlon, dlat, nLon, nLat },
            },
        },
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
    const system = systemOf(keys);
    if (system.reason) return refuse(system.reason);
    const grid = { width: full.width, height: full.height, place, copies: copiesOf(reader.images), budget, system };
    if (system.redraw) {
        grid.box = lonLatExtent(system.crs, place, full.width, full.height);
        if (grid.box.reason) return refuse(grid.box.reason);
    } else {
        const lons = Float64Array.from({ length: full.width }, (_, c) => place.x0 + (c + 0.5) * place.dx);
        if (!sceneAxis(lons)) return refuse('crosses 180° (the date line): not placed in one piece yet');
    }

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
        return (system.redraw ? redrawnRow : geotiffRow)({ ...row, kind: 'field', grid });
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
    const { copy, step, lats, lons, runs, cols, redraw } = row.plan;
    const nLat = lats.length;
    const nLon = lons.length;
    let values;
    if (redraw) {
        values = (await reader.warp(copy.index, row.band, step, redraw)).values;
    } else {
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
        values = new Float32Array(nLat * nLon);
        for (let r = 0; r < nLat; r++) {
            for (let c = 0; c < nLon; c++) {
                const k = cols[c];
                const read = reads[runOf[k]];
                values[r * nLon + c] = read.values[r * read.width + inRun[k]];
            }
        }
    }
    if (!values.some((v) => v === v)) throw new Error(`${row.label}: no values`);

    const tile = surfaceGrid([{ lats, lons, nLat, nLon, values }], [NaN]);
    const { west, east, south, north } = tile.meta.bounds;
    return {
        name: `${fileName.replace(/\.[^.]+$/, '')} — ${row.label}`,
        dataSource: {
            type: 'file',
            format: 'geotiff',
            path: fileName,
            band: row.band,
            image: copy.index,
            step,
            ...(redraw && { redrawnFrom: row.grid.system.name }),
        },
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
