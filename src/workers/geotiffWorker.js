/**
 * geotiffWorker.js - GeoTIFF files read off the main thread by geotiff.js
 * 3.0.5 (libs/geotiff): a file is read where it lies, by byte ranges (only
 * the structure, then the tiles or strips a read needs), its images (the
 * full data, its reduced copies, masks) described, and a band read by a
 * window at a step: each tile holding a chosen row and column decoded once
 * (by geotiff.js's pool of decoders: a 677 MB file read at 1 value in 7 in
 * 4 s, 10 s on one thread), 1 value in N kept, no data NaN, the band's
 * scale and offset applied. A picture is read as RGBA bytes: its colours
 * (geotiff.js converts colour tables, YCbCr, CMYK and CIE Lab), clear where
 * its alpha, no-data value or mask says so, at a step each block of N × N
 * pixels averaged (or its first pixel). A band or picture in another
 * coordinate system is redrawn onto a latitude/longitude grid: each node the
 * value of the cell it falls in (projections.js; positions exact every
 * LATTICE nodes, between them interpolated).
 * GeoTIFFReader.js speaks to it; requests run one at a time.
 *
 *   {id, op: 'open', key, blob}  → {id, result: {images, description, geo, noData, bands}}
 *   {id, op: 'read', key, blob, image, sample, window, step, noData, scale, offset}
 *                                → {id, result: {values, width, height}} (values transferred)
 *   {id, op: 'picture', key, blob, image, mask, window, step, nearest, noData}
 *                                → {id, result: {values, width, height}} (RGBA bytes, transferred)
 *   {id, op: 'warp', key, blob, image, sample, step, noData, scale, offset, definition, source, grid}
 *   {id, op: 'warpPicture', key, blob, image, mask, step, nearest, noData, definition, source, grid}
 *                                → {id, result: {values, width, height}} (rows from the north)
 *   a failure                    → {id, error}
 *
 * A read names its file again (key and blob): a worker started anew opens it.
 *
 * @license MIT
 */
import '../../libs/geotiff/geotiff.min.js';
import { coordinateSystem } from '../data/projections.js';

const { fromBlob, Pool } = globalThis.GeoTIFF;

/** Nodes between exact positions of a redrawn grid, and the source cells an interpolated one may miss by */
const LATTICE = 8;
const TOLERANCE = 0.01;

/** Threads decoding tiles (geotiff.js's pool, made at the first read), and tiles read at once */
const DECODERS = Math.max(1, Math.min(4, (self.navigator?.hardwareConcurrency || 2) - 1));
const CONCURRENCY = 2 * DECODERS;
let pool = null;

/** key → Promise of {tiff, images}: the files open */
const files = new Map();

/** The file of `key`, opened the first time: its images, full data first */
function open(key, blob) {
    if (!files.has(key)) {
        const opening = (async () => {
            const tiff = await fromBlob(blob);
            const images = [];
            for (let i = 0, n = await tiff.getImageCount(); i < n; i++) images.push(await tiff.getImage(i));
            return { tiff, images };
        })();
        opening.catch(() => files.delete(key));
        files.set(key, opening);
    }
    return files.get(key);
}

/** Image `index` of the file of `key` */
async function imageOf(key, blob, index) {
    const { images } = await open(key, blob);
    if (!images[index]) throw new Error(`No image ${index}`);
    return images[index];
}

/** geotiff.js's pool of decoders, made at the first read */
const decoders = () => (pool ??= new Pool(DECODERS));

/** A tag's value, or null (absent, or not loadable) */
async function tag(image, name) {
    try {
        return image.fileDirectory.hasTag(name) ? await image.fileDirectory.loadValue(name) : null;
    } catch {
        return null;
    }
}

const list = (v) => (v == null ? null : Array.from(v, Number));

/** What the import needs of a file: each image's shape and kind; the full image's placement and bands */
async function describe({ images }) {
    const [first] = images;
    const out = [];
    for (const image of images) {
        const samples = image.getSamplesPerPixel();
        const subfile = (await tag(image, 'NewSubfileType')) ?? 0;
        out.push({
            width: image.getWidth(),
            height: image.getHeight(),
            tileWidth: image.getTileWidth(),
            tileHeight: image.getTileHeight(),
            tiled: image.isTiled,
            samples,
            bits: Array.from({ length: samples }, (_, s) => image.getBitsPerSample(s)),
            formats: Array.from({ length: samples }, (_, s) => image.getSampleFormat(s)),
            photometric: await tag(image, 'PhotometricInterpretation'),
            extra: list(await tag(image, 'ExtraSamples')),
            compression: (await tag(image, 'Compression')) ?? 1,
            overview: !!(subfile & 1) && !(subfile & 4),
            mask: !!(subfile & 4),
        });
    }
    let keys = null;
    try {
        keys = first.getGeoKeys();
    } catch {
        /* no geo keys */
    }
    const bands = [];
    for (let s = 0; s < first.getSamplesPerPixel(); s++) {
        const meta = (await first.getGDALMetadata(s).catch(() => null)) || {};
        const number = (k) => (meta[k] != null && meta[k] !== '' && Number.isFinite(+meta[k]) ? +meta[k] : null);
        bands.push({
            description: typeof meta.DESCRIPTION === 'string' ? meta.DESCRIPTION.trim() : '',
            unit: typeof meta.UNITTYPE === 'string' ? meta.UNITTYPE.trim() : '',
            scale: number('SCALE'),
            offset: number('OFFSET'),
        });
    }
    let noData = null;
    try {
        noData = first.getGDALNoData();
    } catch {
        /* none */
    }
    const description = await tag(first, 'ImageDescription');
    return {
        images: out,
        // TIFF text ends with a NUL
        description: typeof description === 'string' ? description.replace(/\0+$/, '').trim() : '',
        geo: {
            keys,
            tiepoint: list(await tag(first, 'ModelTiepoint')),
            scale: list(await tag(first, 'ModelPixelScale')),
            transform: list(await tag(first, 'ModelTransformation')),
        },
        noData: Number.isFinite(noData) || Number.isNaN(noData) ? noData : null,
        bands,
    };
}

/** Run the tasks, `limit` at a time */
async function inTurn(tasks, limit) {
    let next = 0;
    const run = async () => {
        while (next < tasks.length) await tasks[next++]();
    };
    await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, run));
}

/**
 * Each tile of an image holding a chosen row and column of the window
 * [x0, y0, x1, y1) at the step (columns x0, x0 + step …, rows y0, y0 +
 * step …): visit(cols, rows) with the tile's chosen columns and rows,
 * {first, count} each, CONCURRENCY tiles at a time
 */
async function forTiles(image, [x0, y0, x1, y1], step, visit) {
    const tw = image.getTileWidth();
    const th = image.getTileHeight();
    // The chosen rows (columns) within [a, z): the first one and how many
    const chosen = (a, z, start) => {
        const first = start + Math.ceil(Math.max(0, a - start) / step) * step;
        return first < z ? { first, count: Math.ceil((z - first) / step) } : null;
    };
    const tasks = [];
    for (let ty = Math.floor(y0 / th); ty * th < y1; ty++) {
        const rows = chosen(Math.max(y0, ty * th), Math.min(y1, (ty + 1) * th), y0);
        if (!rows) continue;
        for (let tx = Math.floor(x0 / tw); tx * tw < x1; tx++) {
            const cols = chosen(Math.max(x0, tx * tw), Math.min(x1, (tx + 1) * tw), x0);
            if (cols) tasks.push(() => visit(cols, rows));
        }
    }
    await inTurn(tasks, CONCURRENCY);
}

/** The window a tile's chosen columns and rows span (decoded with its tile) */
const spanOf = (cols, rows, step) => [
    cols.first,
    rows.first,
    cols.first + (cols.count - 1) * step + 1,
    rows.first + (rows.count - 1) * step + 1,
];

/**
 * A band's window [x0, y0, x1, y1) at a step: the values of its columns
 * x0, x0 + step … and rows y0, y0 + step …, row by row
 */
async function read({ key, blob, image: index, sample, window, step, noData, scale, offset }) {
    const image = await imageOf(key, blob, index);
    const [x0, y0, x1, y1] = window;
    const width = Math.ceil((x1 - x0) / step);
    const height = Math.ceil((y1 - y0) / step);
    const values = new Float32Array(width * height);
    const k = scale ?? 1;
    const b = offset ?? 0;
    const hasNoData = noData !== null && noData !== undefined;
    const noDataNaN = hasNoData && Number.isNaN(noData);
    const stored = hasNoData ? Math.fround(noData) : NaN;
    await forTiles(image, window, step, async (cols, rows) => {
        const part = spanOf(cols, rows, step);
        const [raw] = await image.readRasters({ window: part, samples: [sample], pool: decoders() });
        const rw = part[2] - part[0];
        for (let r = 0; r < rows.count; r++) {
            const out = ((rows.first - y0) / step + r) * width + (cols.first - x0) / step;
            const at = r * step * rw;
            for (let c = 0; c < cols.count; c++) {
                const v = raw[at + c * step];
                values[out + c] =
                    (hasNoData && (v === noData || v === stored)) || (noDataNaN && v !== v) ? NaN : v * k + b;
            }
        }
    });
    return { result: { values, width, height }, transfer: [values.buffer] };
}

/**
 * How a picture's pixels are read: (window, mask) → RGBA bytes of the
 * window, row by row. Colours as geotiff.js gives them (a colour table's
 * entries, YCbCr, CMYK and CIE Lab converted; RGB as stored, 16 bits brought
 * to 8); alpha from the alpha band (premultiplied colours restored); clear
 * where every colour band equals the no-data value (a colour table: where
 * the entry is it) or where the mask image (GDAL's: 0 no data) is 0.
 */
async function coloursOf(image, noData) {
    const fd = image.fileDirectory;
    const photometric = fd.getValue('PhotometricInterpretation');
    const hasNoData = noData !== null && noData !== undefined;
    const clearMasked = async (rgba, window, mask) => {
        if (!mask) return rgba;
        const [m] = await mask.readRasters({ window, samples: [0], pool: decoders() });
        for (let i = 0; i < m.length; i++) if (!m[i]) rgba[i * 4 + 3] = 0;
        return rgba;
    };
    if (photometric === 3) {
        // Colour table: 16-bit red, green and blue entries one after the other
        const map = await fd.loadValue('ColorMap');
        const n = map.length / 3;
        return async (window, mask) => {
            const [entries] = await image.readRasters({ window, samples: [0], pool: decoders() });
            const rgba = new Uint8ClampedArray(entries.length * 4);
            for (let i = 0; i < entries.length; i++) {
                const e = entries[i];
                rgba[i * 4] = map[e] >> 8;
                rgba[i * 4 + 1] = map[n + e] >> 8;
                rgba[i * 4 + 2] = map[2 * n + e] >> 8;
                rgba[i * 4 + 3] = hasNoData && e === noData ? 0 : 255;
            }
            return clearMasked(rgba, window, mask);
        };
    }
    // RGB comes as stored (its bits); the other kinds converted to 8 bits
    const k = photometric === 2 ? 255 / (2 ** image.getBitsPerSample(0) - 1) : 1;
    const premultiplied = fd.hasTag('ExtraSamples') && (await fd.loadValue('ExtraSamples'))[0] === 1;
    return async (window, mask) => {
        const rgb = await image.readRGB({ window, interleave: true, enableAlpha: true, pool: decoders() });
        const count = rgb.width * rgb.height;
        const per = rgb.length / count;
        const rgba = new Uint8ClampedArray(count * 4);
        for (let i = 0; i < count; i++) {
            const s = i * per;
            const [r, g, b] = [rgb[s], rgb[s + 1], rgb[s + 2]];
            const a = per > 3 ? rgb[s + 3] * k : 255;
            // Premultiplied (associated alpha): each colour divided by its alpha
            const f = premultiplied && a > 0 ? (255 / a) * k : k;
            rgba[i * 4] = r * f;
            rgba[i * 4 + 1] = g * f;
            rgba[i * 4 + 2] = b * f;
            rgba[i * 4 + 3] = hasNoData && r === noData && g === noData && b === noData ? 0 : a;
        }
        return clearMasked(rgba, window, mask);
    };
}

/**
 * A picture's window [x0, y0, x1, y1) at a step as RGBA bytes, row by row:
 * each output pixel a block of step × step pixels of the window (the last
 * ones cut by its edge), the block's average, its colours weighted by their
 * alpha, or with `nearest` its first pixel (no colour outside a colour
 * table). `mask`: the index of the image masking this one, or null.
 */
async function picture({ key, blob, image: index, mask, window, step, nearest, noData }) {
    const image = await imageOf(key, blob, index);
    const masks = mask == null ? null : await imageOf(key, blob, mask);
    const colours = await coloursOf(image, noData);
    const [x0, y0, x1, y1] = window;
    const width = Math.ceil((x1 - x0) / step);
    const height = Math.ceil((y1 - y0) / step);
    const values = new Uint8ClampedArray(width * height * 4);
    if (nearest || step === 1) {
        await forTiles(image, window, step, async (cols, rows) => {
            const part = spanOf(cols, rows, step);
            const rgba = await colours(part, masks);
            const rw = part[2] - part[0];
            for (let r = 0; r < rows.count; r++) {
                const out = ((rows.first - y0) / step + r) * width + (cols.first - x0) / step;
                for (let c = 0; c < cols.count; c++) {
                    const at = (r * step * rw + c * step) * 4;
                    const to = (out + c) * 4;
                    for (let q = 0; q < 4; q++) values[to + q] = rgba[at + q];
                }
            }
        });
        return { result: { values, width, height }, transfer: [values.buffer] };
    }
    // Each block's sums: its colours weighted by alpha, and its alpha
    const sums = new Float32Array(width * height * 4);
    await forTiles(image, window, 1, async (cols, rows) => {
        const part = spanOf(cols, rows, 1);
        const rgba = await colours(part, masks);
        for (let r = 0; r < rows.count; r++) {
            const block = Math.floor((rows.first + r - y0) / step) * width;
            for (let c = 0; c < cols.count; c++) {
                const p = (r * cols.count + c) * 4;
                const s = (block + Math.floor((cols.first + c - x0) / step)) * 4;
                const a = rgba[p + 3];
                sums[s] += rgba[p] * a;
                sums[s + 1] += rgba[p + 1] * a;
                sums[s + 2] += rgba[p + 2] * a;
                sums[s + 3] += a;
            }
        }
    });
    for (let j = 0; j < height; j++) {
        const rowsIn = Math.min(step, y1 - (y0 + j * step));
        for (let i = 0; i < width; i++) {
            const s = (j * width + i) * 4;
            const a = sums[s + 3];
            if (!(a > 0)) continue;
            values[s] = sums[s] / a;
            values[s + 1] = sums[s + 1] / a;
            values[s + 2] = sums[s + 2] / a;
            values[s + 3] = a / (rowsIn * Math.min(step, x1 - (x0 + i * step)));
        }
    }
    return { result: { values, width, height }, transfer: [values.buffer] };
}

/** The part of the copy a redrawn grid's source is read from (the whole by default) */
const sourceWindow = (source) => source.window ?? [0, 0, source.width, source.height];

/**
 * A band in another system redrawn onto a latitude/longitude grid: the
 * source part read at its step, then each node (west to east, north to
 * south) the value of the source cell it falls in, the nearest node read at
 * the step; outside the part NaN.
 * @param {{x0, y0, dx, dy, width, height, window?}} args.source - The read part's corner, the copy's
 *   cells and the part's size, in its system; window: that part of the copy (the whole by default)
 * @param {{west, north, dlon, dlat, nLon, nLat}} args.grid - The nodes' grid, cell centres
 */
async function warp({ definition, source, grid, ...args }) {
    const { values: src, width: sw, height: sh } = (await read({ ...args, window: sourceWindow(source) })).result;
    const nodes = nodesOf(definition, source, grid, args.step, sw, sh, false);
    const values = new Float32Array(nodes.length);
    for (let i = 0; i < nodes.length; i++) values[i] = nodes[i] < 0 ? NaN : src[nodes[i]];
    return { result: { values, width: grid.nLon, height: grid.nLat }, transfer: [values.buffer] };
}

/**
 * A picture in another system redrawn the same way: the source part read
 * at its step (blocks averaged, or their first pixels with `nearest`), each
 * node the colour of the block it falls in; outside the part clear.
 */
async function warpPicture({ definition, source, grid, ...args }) {
    const { values: src, width: sw, height: sh } = (await picture({ ...args, window: sourceWindow(source) })).result;
    const nodes = nodesOf(definition, source, grid, args.step, sw, sh, !args.nearest);
    const values = new Uint8ClampedArray(nodes.length * 4);
    for (let i = 0; i < nodes.length; i++) {
        if (nodes[i] < 0) continue;
        for (let q = 0; q < 4; q++) values[i * 4 + q] = src[nodes[i] * 4 + q];
    }
    return { result: { values, width: grid.nLon, height: grid.nLat }, transfer: [values.buffer] };
}

/**
 * Where each node of a latitude/longitude grid (west to east, north to
 * south) takes its value: the index of the source node read at the step
 * nearest the cell it falls in (with `blocks`, the block holding it), -1
 * outside the source part.
 * @returns {Int32Array}
 */
function nodesOf(definition, source, grid, step, sw, sh, blocks) {
    const crs = coordinateSystem(definition);
    const { west, north, dlon, dlat, nLon, nLat } = grid;
    const { x0, y0, dx, dy, width, height } = source;
    // A node's place among the source's cells (column, row; fractions), exact
    const cell = (i, j) => {
        const [x, y] = crs.fromLonLat(west + (i + 0.5) * dlon, north - (j + 0.5) * dlat);
        return [(x - x0) / dx, (y - y0) / dy];
    };
    // Exact every LATTICE nodes (and at the last), interpolated between; a lattice cell whose middle the
    // interpolation misses by more than TOLERANCE, or with a corner outside the projection, exact throughout
    const at = (n) => Array.from({ length: Math.ceil((n - 1) / LATTICE) + 1 }, (_, a) => Math.min(a * LATTICE, n - 1));
    const ai = at(nLon);
    const aj = at(nLat);
    const lattice = aj.map((j) => ai.map((i) => cell(i, j)));
    const last = (list, k) => Math.min(k + 1, list.length - 1);
    const interpolated = (i, j, a, b) => {
        const ti = ai.length > 1 ? (i - ai[a]) / (ai[a + 1] - ai[a]) : 0;
        const tj = aj.length > 1 ? (j - aj[b]) / (aj[b + 1] - aj[b]) : 0;
        const [c00, c10] = [lattice[b][a], lattice[b][last(ai, a)]];
        const [c01, c11] = [lattice[last(aj, b)][a], lattice[last(aj, b)][last(ai, a)]];
        const mix = (k) => (1 - tj) * ((1 - ti) * c00[k] + ti * c10[k]) + tj * ((1 - ti) * c01[k] + ti * c11[k]);
        return [mix(0), mix(1)];
    };
    const exact = aj.map((jb, b) =>
        ai.map((ia, a) => {
            const [i, j] = [Math.round((ia + ai[last(ai, a)]) / 2), Math.round((jb + aj[last(aj, b)]) / 2)];
            const [eu, ev] = cell(i, j);
            const [u, v] = interpolated(i, j, a, b);
            return !(Math.abs(eu - u) <= TOLERANCE && Math.abs(ev - v) <= TOLERANCE);
        })
    );
    const nodes = new Int32Array(nLon * nLat).fill(-1);
    // The node read at the step nearest a cell (the cell itself at step 1), or the block holding it
    const toRead = blocks ? (u) => Math.floor(u / step) : (u) => Math.round((u - 0.5) / step);
    for (let j = 0, b = 0; j < nLat; j++) {
        while (b < aj.length - 2 && j > aj[b + 1]) b++;
        for (let i = 0, a = 0; i < nLon; i++) {
            while (a < ai.length - 2 && i > ai[a + 1]) a++;
            const [u, v] = exact[b][a] ? cell(i, j) : interpolated(i, j, a, b);
            if (!(u >= 0 && u < width && v >= 0 && v < height)) continue;
            nodes[j * nLon + i] = Math.min(sh - 1, toRead(v)) * sw + Math.min(sw - 1, toRead(u));
        }
    }
    return nodes;
}

async function handle({ id, op, ...args }) {
    try {
        let reply;
        if (op === 'open') reply = { result: await describe(await open(args.key, args.blob)) };
        else if (op === 'read') reply = await read(args);
        else if (op === 'picture') reply = await picture(args);
        else if (op === 'warp') reply = await warp(args);
        else if (op === 'warpPicture') reply = await warpPicture(args);
        else throw new Error(`Unknown request ${op}`);
        self.postMessage({ id, result: reply.result }, reply.transfer ?? []);
    } catch (err) {
        self.postMessage({ id, error: err?.message || String(err) });
    }
}

let queue = Promise.resolve();
self.onmessage = ({ data }) => {
    queue = queue.then(() => handle(data));
};
