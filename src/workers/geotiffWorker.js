/**
 * geotiffWorker.js - GeoTIFF files read off the main thread by geotiff.js
 * 3.0.5 (libs/geotiff): a file is read where it lies, by byte ranges (only
 * the structure, then the tiles or strips a read needs), its images (the
 * full data, its reduced copies, masks) described, and a band read by a
 * window at a step: each tile holding a chosen row and column decoded once
 * (by geotiff.js's pool of decoders: a 677 MB file read at 1 value in 7 in
 * 4 s, 10 s on one thread), 1 value in N kept, no data NaN, the band's
 * scale and offset applied. A band in another coordinate system is redrawn
 * onto a latitude/longitude grid: each node the value of the cell it falls
 * in (projections.js; positions exact every LATTICE nodes, between them
 * interpolated).
 * GeoTIFFReader.js speaks to it; requests run one at a time.
 *
 *   {id, op: 'open', key, blob}  → {id, result: {images, description, geo, noData, bands}}
 *   {id, op: 'read', key, blob, image, sample, window, step, noData, scale, offset}
 *                                → {id, result: {values, width, height}} (values transferred)
 *   {id, op: 'warp', key, blob, image, sample, step, noData, scale, offset, definition, source, grid}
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
 * A band's window [x0, y0, x1, y1) at a step: the values of its columns
 * x0, x0 + step … and rows y0, y0 + step …, row by row
 */
async function read({ key, blob, image: index, sample, window, step, noData, scale, offset }) {
    const { images } = await open(key, blob);
    const image = images[index];
    if (!image) throw new Error(`No image ${index}`);
    const [x0, y0, x1, y1] = window;
    const width = Math.ceil((x1 - x0) / step);
    const height = Math.ceil((y1 - y0) / step);
    const values = new Float32Array(width * height);
    const tw = image.getTileWidth();
    const th = image.getTileHeight();
    const k = scale ?? 1;
    const b = offset ?? 0;
    const hasNoData = noData !== null && noData !== undefined;
    const noDataNaN = hasNoData && Number.isNaN(noData);
    const stored = hasNoData ? Math.fround(noData) : NaN;
    // The chosen rows (columns) within [a, b): the first one and how many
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
            if (!cols) continue;
            tasks.push(async () => {
                // The tile's part spanning its chosen rows and columns, decoded with its tile
                const wx1 = cols.first + (cols.count - 1) * step + 1;
                const wy1 = rows.first + (rows.count - 1) * step + 1;
                const [raw] = await image.readRasters({
                    window: [cols.first, rows.first, wx1, wy1],
                    samples: [sample],
                    pool: (pool ??= new Pool(DECODERS)),
                });
                const rw = wx1 - cols.first;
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
        }
    }
    await inTurn(tasks, CONCURRENCY);
    return { result: { values, width, height }, transfer: [values.buffer] };
}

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
    const {
        values: src,
        width: sw,
        height: sh,
    } = (await read({ ...args, window: source.window ?? [0, 0, source.width, source.height] })).result;
    const crs = coordinateSystem(definition);
    const { west, north, dlon, dlat, nLon, nLat } = grid;
    const { x0, y0, dx, dy, width, height } = source;
    const { step } = args;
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
    const values = new Float32Array(nLon * nLat).fill(NaN);
    for (let j = 0, b = 0; j < nLat; j++) {
        while (b < aj.length - 2 && j > aj[b + 1]) b++;
        for (let i = 0, a = 0; i < nLon; i++) {
            while (a < ai.length - 2 && i > ai[a + 1]) a++;
            const [u, v] = exact[b][a] ? cell(i, j) : interpolated(i, j, a, b);
            if (!(u >= 0 && u < width && v >= 0 && v < height)) continue;
            // The node read at the step nearest the cell (the cell itself at step 1)
            const c = Math.min(sw - 1, Math.round((u - 0.5) / step));
            const r = Math.min(sh - 1, Math.round((v - 0.5) / step));
            values[j * nLon + i] = src[r * sw + c];
        }
    }
    return { result: { values, width: nLon, height: nLat }, transfer: [values.buffer] };
}

async function handle({ id, op, ...args }) {
    try {
        let reply;
        if (op === 'open') reply = { result: await describe(await open(args.key, args.blob)) };
        else if (op === 'read') reply = await read(args);
        else if (op === 'warp') reply = await warp(args);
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
