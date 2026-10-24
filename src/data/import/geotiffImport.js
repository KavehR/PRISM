/**
 * geotiffImport.js - GeoTIFF files in the Import Data panel (the importer of
 * types/coreTypes.js loads this module once a file is picked). Each band of
 * values is a row, drawn as a 2-D field: on a latitude × longitude grid in
 * degrees on WGS 84 (or a datum placed as it) as it is; in another system
 * (an EPSG number, or a projection or datum of the file's own geo keys)
 * redrawn onto latitude/longitude, each node the value of the cell it
 * falls in (Kaveh, [5/8]). A picture (RGB, a colour table, YCbCr, CMYK, CIE
 * Lab) is one row, all its bands: read as RGBA pixels, clear where its
 * alpha, no-data value or mask says so, and drawn as a WMS overlay whose
 * images are crops of it (Kaveh, [7/8]). A row reads the copy that keeps a
 * frame within the budget, whole: the full data when it fits, else the file's finest reduced
 * copy (an overview, its maker's resampling: the row names it) that fits,
 * else the coarsest copy at the step that fits, 1 value in N (Kaveh: the
 * file's overviews when it has them); a picture at a step averages each
 * block of N × N pixels (a colour table's: 1 pixel in N, no colour outside
 * the table). Placed by cell edges as NetCDF grids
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
import { TEXEL_BYTES, areaText, between, bytesText, frameStep, runsOf, sceneAxis } from './gridArea.js';

const GROUP = Object.freeze({ group: 'Imported GeoTIFF', groupIcon: 'globe' });
const ICON = '\u{1F30D}'; // 🌍
const PICTURE_ICON = '\u{1F5BC}'; // 🖼
/** Photometric interpretations of pictures, by name */
const PICTURES = { 2: 'RGB', 3: 'colour table', 5: 'CMYK', 6: 'YCbCr', 8: 'CIE L*a*b*' };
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

/**
 * The copies a band can be read from, finest first: the full data, then its
 * overviews; each with the image masking it (GDAL's, of its size), or null
 */
function copiesOf(images) {
    const [full] = images;
    const overviews = images
        .map((image, index) => ({ ...image, index }))
        .filter((im) => im.overview && im.samples === full.samples && im.width < full.width)
        .sort((a, b) => b.width - a.width);
    const maskOf = (width, height) => {
        const i = images.findIndex((im) => im.mask && im.width === width && im.height === height);
        return i < 0 ? null : i;
    };
    return [{ ...full, index: 0 }, ...overviews].map(({ index, width, height }) => ({
        index,
        width,
        height,
        factor: full.width / width,
        mask: maskOf(width, height),
    }));
}

/** A copy's cells: a reduced copy covers the full image's area with fewer, larger ones */
function cellsOf(grid, copy) {
    return { cdx: (grid.place.dx * grid.width) / copy.width, cdy: (grid.place.dy * grid.height) / copy.height };
}

/** A degrees row's axes in a copy: longitudes in scene order (with their file columns), latitudes first row first */
function axesOf(grid, copy) {
    const { cdx, cdy } = cellsOf(grid, copy);
    const lon = sceneAxis(Float64Array.from({ length: copy.width }, (_, c) => grid.place.x0 + (c + 0.5) * cdx));
    const lats = Array.from({ length: copy.height }, (_, r) => grid.place.y0 + (r + 0.5) * cdy);
    return { lon, lats };
}

/** The file's area (Subset… shows it): a degrees row's by its outer nodes, a redrawn row's box */
export const geotiffArea = (row) => wholeArea(row.grid);

function wholeArea(grid) {
    if (grid.system.redraw) return { ...grid.box };
    const { lon, lats } = axesOf(grid, grid.copies[0]);
    const [first, last] = [lats[0], lats[lats.length - 1]];
    return {
        west: lon.values[0],
        east: lon.values[lon.values.length - 1],
        south: Math.min(first, last),
        north: Math.max(first, last),
    };
}

/**
 * The part of a copy an area needs, [c0, c1] × [r0, r1]: a degrees row's
 * nodes nearest its edges (c in scene order), a redrawn row's source cells
 * the area's points fall in (17 × 17 of them), a cell around; the whole
 * copy for the whole file.
 */
function windowOf(grid, copy, area, whole) {
    if (!grid.system.redraw) {
        const { lon, lats } = axesOf(grid, copy);
        const [r0, r1] = between(lats, area.south, area.north);
        const [c0, c1] = between(lon.values, area.west, area.east);
        return { c0, c1, r0, r1, lon, lats };
    }
    if (whole) return { c0: 0, c1: copy.width - 1, r0: 0, r1: copy.height - 1 };
    const { crs } = grid.system;
    const { cdx, cdy } = cellsOf(grid, copy);
    let [u0, v0, u1, v1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (let a = 0; a <= 16; a++) {
        for (let b = 0; b <= 16; b++) {
            const [x, y] = crs.fromLonLat(
                area.west + ((area.east - area.west) * a) / 16,
                area.south + ((area.north - area.south) * b) / 16
            );
            const [u, v] = [(x - grid.place.x0) / cdx, (y - grid.place.y0) / cdy];
            if (!Number.isFinite(u) || !Number.isFinite(v)) continue;
            [u0, u1, v0, v1] = [Math.min(u0, u), Math.max(u1, u), Math.min(v0, v), Math.max(v1, v)];
        }
    }
    return {
        c0: Math.max(0, Math.floor(u0) - 1),
        c1: Math.min(copy.width - 1, Math.ceil(u1)),
        r0: Math.max(0, Math.floor(v0) - 1),
        r1: Math.min(copy.height - 1, Math.ceil(v1)),
    };
}

const valuesOf = (w) => Math.max(0, w.c1 - w.c0 + 1) * Math.max(0, w.r1 - w.r0 + 1);

/** An area within the file's (the file's when none, or none overlaps) */
function areaWithin(choice, whole) {
    if (!choice) return { ...whole };
    const area = {
        west: Math.max(choice.west, whole.west),
        east: Math.min(choice.east, whole.east),
        south: Math.max(choice.south, whole.south),
        north: Math.min(choice.north, whole.north),
    };
    return area.west < area.east && area.south < area.north ? area : { ...whole };
}

/**
 * The file's copies a row can read an area from (Subset…): the full data,
 * then its overviews, each with the values it holds there (at step 1).
 * @param {Object} row - A row with a kind
 * @param {{west, east, south, north}} [area] - Degrees; the file's whole area by default
 * @returns {{index: number, factor: number, cols: number, rows: number, bytes: number}[]}
 */
export function geotiffCopies(row, area) {
    const { grid } = row;
    const whole = wholeArea(grid);
    const within = areaWithin(area, whole);
    return grid.copies.map((copy) => {
        const w = windowOf(grid, copy, within, !area);
        const [cols, rows] = [w.c1 - w.c0 + 1, w.r1 - w.r0 + 1];
        return { index: copy.index, factor: copy.factor, cols, rows, bytes: cols * rows * TEXEL_BYTES };
    });
}

/**
 * A row read as chosen (Subset…): over the area (degrees, the scene's
 * −180..180; the file's when none), from the copy picked, else the finest
 * whose part there fits the budget whole, else the coarsest (Kaveh: the
 * file's overviews when it has them); at the step picked within that copy,
 * never finer than the finest that fits, which is the step when none is.
 * A row in degrees reads the nodes nearest the area's edges; one in another
 * system the source cells covering the area, redrawn over it ([5/8]) with
 * as many cells as they hold, shaped as the area is on the ground (its
 * width at its middle latitude; GDAL's equal-diagonal rule gives a polar
 * grid two rows) — degrees on a shifted datum keep their own cells —
 * within the budget, each node the value of the cell it falls in.
 * The choice keeps the area asked for (within the file's), not the nodes
 * one copy found there: another copy picked then reads that same area.
 * @param {Object} row - A row with a kind (geotiffRows, or subsetGeotiff)
 * @param {{area?: Object, copy?: number, step?: number}} [choice] - copy: an image index (none: the finest that fits)
 * @returns {Object} The row as chosen: choice (none: null), area (as read), copy, step, finest, frameBytes,
 *   gridNote, description, plan
 */
export function subsetGeotiff(row, choice = {}) {
    const { grid } = row;
    const whole = wholeArea(grid);
    const area = areaWithin(choice.area, whole);
    const all = !choice.area;
    const picked = grid.copies.find((c) => c.index === choice.copy);
    const copy =
        picked ??
        grid.copies.find((c) => valuesOf(windowOf(grid, c, area, all)) * TEXEL_BYTES <= grid.budget) ??
        grid.copies[grid.copies.length - 1];
    const w = windowOf(grid, copy, area, all);
    const [cols, rows] = [w.c1 - w.c0 + 1, w.r1 - w.r0 + 1];
    const finest = frameStep(rows, cols, 1, grid.budget);
    const step = Math.min(Math.max(finest, choice.step || 1), Math.max(rows, cols));
    const read = grid.system.redraw ? redrawnPlan(grid, copy, w, step, area) : degreesPlan(copy, w, step);
    const { lats, lons } = read.plan;
    // Less than the whole: a part of the copy (degrees), an area of the file's box (redrawn)
    const subset = grid.system.redraw
        ? !all && ['west', 'east', 'south', 'north'].some((k) => Math.abs(area[k] - whole[k]) > 1e-9)
        : w.c0 > 0 || w.c1 < copy.width - 1 || w.r0 > 0 || w.r1 < copy.height - 1;
    const frameBytes = lats.length * lons.length * TEXEL_BYTES;
    const gridNote = `${lons.length} × ${lats.length}`;
    const parts = [row.unit ? `${row.label} (${row.unit})` : row.label, gridNote];
    if (grid.system.redraw) parts.push(`redrawn from ${grid.system.name}`);
    if (subset) parts.push(areaText(read.area));
    if (copy.index > 0) parts.push(`the file's overview 1:${+copy.factor.toFixed(2)}`);
    if (step > 1) parts.push(stepText(row, step));
    parts.push(`≈ ${bytesText(frameBytes)}`);
    return {
        ...row,
        choice: { area: all ? null : area, copy: picked ? copy.index : null, step: choice.step || null },
        area: read.area,
        copy,
        step,
        finest,
        frameBytes,
        gridNote,
        description: parts.join(' · '),
        plan: { copy, step, ...read.plan },
    };
}

/** What a row reads at a step: 1 value in N; a picture's blocks averaged (a colour table's: 1 pixel in N) */
export function stepText(row, step) {
    if (row.kind !== 'picture') return `1 value in ${step}`;
    return row.nearest ? `1 pixel in ${step}` : `each ${step} × ${step} block averaged`;
}

/** A degrees row's plan: the window's nodes at the step, columns stepped from its west edge, read in runs */
function degreesPlan(copy, { c0, c1, r0, r1, lon, lats: all }, step) {
    const picked = []; // file columns, west to east
    const lons = [];
    for (let p = c0; p <= c1; p += step) {
        picked.push(lon.order[p]);
        lons.push(lon.values[p]);
    }
    const sorted = [...picked].sort((a, b) => a - b);
    const rank = new Map(sorted.map((i, r) => [i, r]));
    const lats = [];
    for (let r = r0; r <= r1; r += step) lats.push(all[r]);
    return {
        area: {
            west: lon.values[c0],
            east: lon.values[c1],
            south: Math.min(all[r0], all[r1]),
            north: Math.max(all[r0], all[r1]),
        },
        plan: {
            lats,
            lons,
            rows: { start: r0, end: r0 + (lats.length - 1) * step + 1 },
            runs: runsOf(sorted, step),
            cols: picked.map((i) => rank.get(i)),
        },
    };
}

/** A redrawn row's plan: a latitude/longitude grid over the area, its source the window read at the step */
function redrawnPlan(grid, copy, { c0, c1, r0, r1 }, step, area) {
    const { west, east, south, north } = area;
    const { cdx, cdy } = cellsOf(grid, copy);
    let nLon;
    let nLat;
    if (grid.system.crs.geographic) {
        // Degrees on a shifted datum: cells of the copy's own size
        nLon = Math.max(1, Math.round((east - west) / Math.abs(cdx * step)));
        nLat = Math.max(1, Math.round((north - south) / Math.abs(cdy * step)));
    } else {
        const cells = Math.ceil((c1 - c0 + 1) / step) * Math.ceil((r1 - r0 + 1) / step);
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
    return {
        area: { ...area },
        plan: {
            lats: Array.from({ length: nLat }, (_, j) => north - (j + 0.5) * dlat),
            lons: Array.from({ length: nLon }, (_, i) => west + (i + 0.5) * dlon),
            redraw: {
                definition: grid.system.definition,
                // The window's corner, the copy's cells, the window's size
                source: {
                    x0: grid.place.x0 + c0 * cdx,
                    y0: grid.place.y0 + r0 * cdy,
                    dx: cdx,
                    dy: cdy,
                    width: c1 - c0 + 1,
                    height: r1 - r0 + 1,
                    window: [c0, r0, c1 + 1, r1 + 1],
                },
                grid: { west, north, dlon, dlat, nLon, nLat },
            },
        },
    };
}

/**
 * A picture's row: all its bands, its kind named (and its alpha); colours
 * of whole numbers of 16 bits at most, else the reason.
 */
function pictureRow(full, grid) {
    const alpha = full.photometric === 2 && full.samples > 3 && full.extra?.length > 0 && full.extra[0] !== 0;
    const label = `picture (${PICTURES[full.photometric]}${alpha ? ' + alpha' : ''})`;
    if (full.formats.some((f) => f !== 1) || full.bits.some((b) => b > 16)) {
        return { band: null, label, kind: null, reason: `${label} of colours other than 8- or 16-bit: not read` };
    }
    return subsetGeotiff({ band: null, label, kind: 'picture', nearest: full.photometric === 3, grid });
}

/**
 * The rows of a GeoTIFF file: one per band of values, or one for a picture;
 * a file that cannot be read or placed is one row saying why (`reason`,
 * kind null).
 * @param {Blob} file
 * @param {number} [budget=IMPORT_FRAME_BYTES] - Bytes of a frame, at most
 * @returns {Promise<{reader: GeoTIFFReader, rows: Object[]}>}
 */
export async function geotiffRows(file, budget = IMPORT_FRAME_BYTES) {
    const reader = await GeoTIFFReader.open(file);
    const [full] = reader.images;
    const { keys } = reader.geo;
    const refuse = (reason) => ({ reader, rows: [{ band: null, label: file.name, kind: null, reason }] });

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
    if (full.photometric in PICTURES) return { reader, rows: [pictureRow(full, grid)] };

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
        return subsetGeotiff({ ...row, kind: 'field', grid });
    });
    return { reader, rows };
}

/**
 * Dataset options of a picture row: its pixels read at its copy and step
 * (RGBA, rows from the north) as a WMS overlay drawing them ([7/8]), on its
 * own plane or draped on the reference terrain, placed by the edges of its
 * blocks of step × step cells (a redrawn picture by its grid's).
 */
async function pictureDataset(reader, row, fileName, drape) {
    const { copy, step, lats, lons, rows, runs, cols, redraw } = row.plan;
    const nLat = lats.length;
    const nLon = lons.length;
    const options = { mask: copy.mask, nearest: row.nearest };
    let pixels;
    let bounds;
    if (redraw) {
        pixels = (await reader.warpPicture(copy.index, step, redraw, options)).values;
        bounds = { ...row.area };
    } else {
        // Each run of file columns read in blocks of the step, the last ones cut by the copy's edge
        const y1 = Math.min(rows.start + nLat * step, copy.height);
        const reads = [];
        const runOf = [];
        const inRun = [];
        for (const run of runs) {
            const x1 = Math.min(run.start + run.count * step, copy.width);
            reads.push(await reader.picture(copy.index, [run.start, rows.start, x1, y1], step, options));
            for (let k = 0; k < run.count; k++) {
                runOf.push(reads.length - 1);
                inRun.push(k);
            }
        }
        // Rows from the north: those of a file whose rows run north reversed
        const { cdx, cdy } = cellsOf(row.grid, copy);
        pixels = new Uint8ClampedArray(nLat * nLon * 4);
        for (let r = 0; r < nLat; r++) {
            const fileRow = cdy > 0 ? nLat - 1 - r : r;
            for (let c = 0; c < nLon; c++) {
                const k = cols[c];
                const read = reads[runOf[k]];
                const from = (fileRow * read.width + inRun[k]) * 4;
                for (let q = 0; q < 4; q++) pixels[(r * nLon + c) * 4 + q] = read.values[from + q];
            }
        }
        const west = lons[0] - Math.abs(cdx) / 2;
        const edge = lats[0] - cdy / 2;
        const far = edge + nLat * step * cdy;
        bounds = {
            west,
            east: west + nLon * step * Math.abs(cdx),
            south: Math.min(edge, far),
            north: Math.max(edge, far),
        };
    }
    let shown = false;
    for (let i = 3; i < pixels.length && !shown; i += 4) shown = pixels[i] > 0;
    if (!shown) throw new Error(`${row.label}: every pixel clear`);

    const { west, east, south, north } = bounds;
    return {
        name: fileName.replace(/\.[^.]+$/, ''),
        dataSource: {
            type: 'file',
            format: 'geotiff',
            path: fileName,
            image: copy.index,
            step,
            ...(redraw && { redrawnFrom: row.grid.system.name }),
        },
        dataSpec: 'wms',
        dataMetadata: {
            description: `${row.label}, read from ${fileName}`,
            ...GROUP,
            icon: { char: PICTURE_ICON, color: '#ce93d8' },
            bounds: { lon: [west, east], lat: [south, north] },
        },
        // Draped: composited on the terrain as WMS tiles are (no tile fetched)
        wmsMetadata: { layerName: fileName, ...(drape && { drapeOnTerrain: true, tileMode: true }) },
        visualization: { visible: true, opacity: 1 },
        localData: { picture: { width: nLon, height: nLat, pixels, bounds } },
    };
}

/**
 * Dataset options of a row: its band read at its copy and step (no data
 * NaN, scale and offset applied) as a 2-D field placed by its cell edges;
 * a picture's as a WMS overlay.
 * @param {GeoTIFFReader} reader - The file's reader (geotiffRows)
 * @param {Object} row - A row with a kind
 * @param {string} fileName
 * @param {{drape?: boolean}} [options] - drape: a picture draped on the reference terrain
 * @returns {Promise<Object>} Options of a 2-D field dataset, or of a WMS overlay
 */
export async function geotiffDataset(reader, row, fileName, { drape = false } = {}) {
    if (row.kind === 'picture') return pictureDataset(reader, row, fileName, drape);
    const { copy, step, lats, lons, rows, runs, cols, redraw } = row.plan;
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
            reads.push(await reader.read(copy.index, row.band, [run.start, rows.start, x1, rows.end], step));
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
            type: { field: 'GeoTIFF — 2-D fields', picture: 'GeoTIFF — pictures' }[row.kind] ?? 'GeoTIFF — not read',
            description: row.kind ? row.description : row.reason,
            icon: row.kind === 'picture' ? PICTURE_ICON : ICON,
            format: 'geotiff',
            checked: i === ticked,
            disabled: !row.kind,
            _geotiff: { reader: found.reader, row },
        });
        if (i > 0) ctx.appendAfter.push(target);
    });
}

/**
 * Import Data: the dataset of a ticked row (a picture draped when its Drape
 * box is ticked: candidate.drape).
 * @returns {Promise<Object|null>} null: not importable as it stands
 */
export async function loadGeotiff(c) {
    const found = c._geotiff;
    if (c.format !== 'geotiff' || !found?.row.kind) return null;
    return {
        candidate: c,
        format: 'geotiff',
        dataset: await geotiffDataset(found.reader, found.row, c.files.tif.name, { drape: !!c.drape }),
    };
}
