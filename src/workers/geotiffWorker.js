/**
 * geotiffWorker.js - GeoTIFF files read off the main thread by geotiff.js
 * 3.0.5 (libs/geotiff): a file is read where it lies, by byte ranges (only
 * the structure, then the tiles or strips a read needs), its images (the
 * full data, its reduced copies, masks) described, and a band read by a
 * window at a step: each tile holding a chosen row and column decoded once
 * (by geotiff.js's pool of decoders: a 677 MB file read at 1 value in 7 in
 * 4 s, 10 s on one thread), 1 value in N kept, no data NaN, the band's
 * scale and offset applied.
 * GeoTIFFReader.js speaks to it; requests run one at a time.
 *
 *   {id, op: 'open', key, blob}  → {id, result: {images, description, geo, noData, bands}}
 *   {id, op: 'read', key, blob, image, sample, window, step, noData, scale, offset}
 *                                → {id, result: {values, width, height}} (values transferred)
 *   a failure                    → {id, error}
 *
 * A read names its file again (key and blob): a worker started anew opens it.
 *
 * @license MIT
 */
import '../../libs/geotiff/geotiff.min.js';

const { fromBlob, Pool } = globalThis.GeoTIFF;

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

async function handle({ id, op, ...args }) {
    try {
        let reply;
        if (op === 'open') reply = { result: await describe(await open(args.key, args.blob)) };
        else if (op === 'read') reply = await read(args);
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
