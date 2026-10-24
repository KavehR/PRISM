/**
 * GeoTIFFReader.js - A GeoTIFF file read from a File or Blob by geotiff.js
 * in a background worker (src/workers/geotiffWorker.js): its images (the
 * full data, its reduced copies, masks), its placement tags and geo keys,
 * its bands (GDAL's descriptions, units, scales, offsets), its no-data
 * value, and a band or a picture read by a window at a step. The file is
 * read where it lies, so a file of any size opens. One worker serves every GeoTIFF: it
 * starts with the first, stops after a minute without work (its memory
 * freed), and a later read starts it again, reopening the file.
 *
 * @license MIT
 */
import { codeUrl } from '../../utils/appUrls.js';

const IDLE_MS = 60 * 1000;

let worker = null;
let idleTimer = null;
let lastId = 0;
let lastKey = 0;
const calls = new Map(); // request id → {resolve, reject}

/** Stop the worker now (as after a minute without work); the next request starts another */
export function stopGeoTIFFWorker() {
    clearTimeout(idleTimer);
    idleTimer = null;
    worker?.terminate();
    worker = null;
    const stopped = new Error('The GeoTIFF reader stopped');
    for (const call of calls.values()) call.reject(stopped);
    calls.clear();
}

function request(message) {
    if (!worker) {
        worker = new Worker(codeUrl('src/workers/geotiffWorker.js'), { type: 'module' });
        worker.onmessage = ({ data }) => {
            const call = calls.get(data.id);
            if (!call) return;
            calls.delete(data.id);
            if ('error' in data) call.reject(new Error(data.error));
            else call.resolve(data.result);
            if (!calls.size) idleTimer = setTimeout(stopGeoTIFFWorker, IDLE_MS);
        };
        // Its module failed to load, or it failed outside a request
        worker.onerror = (event) => {
            event.preventDefault();
            const failed = new Error(`The GeoTIFF reader could not start${event.message ? `: ${event.message}` : ''}`);
            for (const call of calls.values()) call.reject(failed);
            calls.clear();
            stopGeoTIFFWorker();
        };
    }
    clearTimeout(idleTimer);
    idleTimer = null;
    const id = ++lastId;
    return new Promise((resolve, reject) => {
        calls.set(id, { resolve, reject });
        worker.postMessage({ id, ...message });
    });
}

/** Whether the first bytes are a TIFF's (classic or BigTIFF, either byte order) */
export async function isTiff(blob) {
    const b = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
    const order = (b[0] === 0x49 && b[1] === 0x49) || (b[0] === 0x4d && b[1] === 0x4d);
    const magic = b[0] === 0x49 ? b[2] | (b[3] << 8) : (b[2] << 8) | b[3];
    return order && (magic === 42 || magic === 43);
}

export class GeoTIFFReader {
    /**
     * Read a GeoTIFF file's structure.
     * @param {Blob} blob - A File or Blob
     * @returns {Promise<GeoTIFFReader>}
     * @throws {Error} Not a TIFF, or not readable
     */
    static async open(blob) {
        if (!(await isTiff(blob))) throw new Error('Not a TIFF file');
        const key = ++lastKey;
        return new GeoTIFFReader(blob, key, await request({ op: 'open', key, blob }));
    }

    constructor(blob, key, header) {
        this.blob = blob;
        this._key = key;
        /**
         * The images, full data first: {width, height, tileWidth, tileHeight, tiled, samples, bits[],
         * formats[] (1 unsigned, 2 signed, 3 float), photometric, extra (ExtraSamples, or null),
         * compression, overview, mask}
         */
        this.images = header.images;
        /** The full image's placement: {keys (geo keys), tiepoint, scale, transform} (tags, or null) */
        this.geo = header.geo;
        /** GDAL's no-data value (NaN included), or null */
        this.noData = header.noData;
        /** Per band: {description, unit, scale, offset} (GDAL metadata; '' or null when absent) */
        this.bands = header.bands;
        /** The file's ImageDescription tag ('' when absent) */
        this.description = header.description;
    }

    /**
     * A band's values over a window at a step: its columns x0, x0 + step … and
     * rows y0, y0 + step … (as the file stores them, first row first), no data
     * NaN, its scale and offset applied.
     * @param {number} image - Index in `images`
     * @param {number} band - 0-based
     * @param {number[]} window - [x0, y0, x1, y1) in the image's pixels
     * @param {number} [step=1]
     * @returns {Promise<{values: Float32Array, width: number, height: number}>}
     */
    read(image, band, window, step = 1) {
        const meta = this.bands[band] ?? {};
        return request({
            op: 'read',
            key: this._key,
            blob: this.blob,
            image,
            sample: band,
            window,
            step,
            noData: this.noData,
            scale: meta.scale,
            offset: meta.offset,
        });
    }

    /**
     * A picture's pixels over a window at a step, as RGBA bytes (first row
     * first): its colours, clear where its alpha, no-data value or mask says
     * so; each output pixel the average of a block of step × step pixels, or
     * the block's first pixel.
     * @param {number} image - Index in `images`
     * @param {number[]} window - [x0, y0, x1, y1) in the image's pixels
     * @param {number} [step=1]
     * @param {{mask?: number|null, nearest?: boolean}} [options] - mask: index of the image masking it
     * @returns {Promise<{values: Uint8ClampedArray, width: number, height: number}>}
     */
    picture(image, window, step = 1, { mask = null, nearest = false } = {}) {
        return request({
            op: 'picture',
            key: this._key,
            blob: this.blob,
            image,
            mask,
            window,
            step,
            nearest,
            noData: this.noData,
        });
    }

    /**
     * A picture in another coordinate system redrawn onto a latitude/
     * longitude grid as warp() redraws a band: each node the colour of the
     * block it falls in (clear outside).
     * @param {number} image - Index in `images`
     * @param {number} step
     * @param {{definition: number|string, source: Object, grid: Object}} redraw - As warp()'s
     * @param {{mask?: number|null, nearest?: boolean}} [options] - As picture()'s
     * @returns {Promise<{values: Uint8ClampedArray, width: number, height: number}>} Rows from the north
     */
    warpPicture(image, step, { definition, source, grid }, { mask = null, nearest = false } = {}) {
        return request({
            op: 'warpPicture',
            key: this._key,
            blob: this.blob,
            image,
            mask,
            step,
            nearest,
            noData: this.noData,
            definition,
            source,
            grid,
        });
    }

    /**
     * A band in another coordinate system redrawn onto a latitude/longitude
     * grid: the part of the copy read at the step, each node the value of the
     * cell it falls in (NaN outside).
     * @param {number} image - Index in `images`
     * @param {number} band - 0-based
     * @param {number} step
     * @param {{definition: number|string, source: Object, grid: Object}} redraw - The system
     *   (projections.js), the part's corner, the copy's cells, the part's size and window in it, the nodes'
     *   grid (geotiffImport.js subsetGeotiff)
     * @returns {Promise<{values: Float32Array, width: number, height: number}>} Rows from the north
     */
    warp(image, band, step, { definition, source, grid }) {
        const meta = this.bands[band] ?? {};
        return request({
            op: 'warp',
            key: this._key,
            blob: this.blob,
            image,
            sample: band,
            step,
            noData: this.noData,
            scale: meta.scale,
            offset: meta.offset,
            definition,
            source,
            grid,
        });
    }
}

export default GeoTIFFReader;
