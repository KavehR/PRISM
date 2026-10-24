/**
 * PictureSource.js - A picture held in memory (a GeoTIFF picture's RGBA
 * pixels, rows from the north, over a latitude/longitude box) answering a
 * WMS overlay in place of a server (WMSOverlayRenderer's `picture` option):
 * itself as a texture, and its part over a box drawn where a box's image goes.
 *
 * @license MIT
 */

/** Pixels a side of a texture at most (one every WebGL GPU takes) */
const MAX_SIDE = 4096;

export class PictureSource {
    /**
     * @param {{width: number, height: number, pixels: Uint8ClampedArray,
     *   bounds: {west: number, east: number, south: number, north: number}}} picture
     */
    constructor({ width, height, pixels, bounds }) {
        this.width = width;
        this.height = height;
        this.bounds = { ...bounds };
        this.canvas = document.createElement('canvas');
        this.canvas.width = width;
        this.canvas.height = height;
        this.canvas.getContext('2d').putImageData(new ImageData(pixels, width, height), 0, 0);
    }

    /** @returns {HTMLCanvasElement} The picture as a texture takes it: itself, or scaled to MAX_SIDE a side */
    texture() {
        const fit = MAX_SIDE / Math.max(this.width, this.height);
        if (fit >= 1) return this.canvas;
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(this.width * fit));
        canvas.height = Math.max(1, Math.round(this.height * fit));
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(this.canvas, 0, 0, canvas.width, canvas.height);
        return canvas;
    }

    /**
     * Draw the picture's part over a box where the box's image goes: into
     * [0, width] × [0, height] of a context, north at 0; nothing outside it.
     * @param {CanvasRenderingContext2D} ctx
     * @param {{west, east, south, north}} box - Degrees
     * @param {number} width
     * @param {number} height
     * @returns {boolean} Whether any of the picture lies in the box
     */
    draw(ctx, box, width, height) {
        const { west, east, south, north } = this.bounds;
        const w = Math.max(box.west, west);
        const e = Math.min(box.east, east);
        const s = Math.max(box.south, south);
        const n = Math.min(box.north, north);
        if (!(e > w && n > s)) return false;
        // Picture pixels and image pixels per degree
        const px = this.width / (east - west);
        const py = this.height / (north - south);
        const ix = width / (box.east - box.west);
        const iy = height / (box.north - box.south);
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(
            this.canvas,
            (w - west) * px,
            (north - n) * py,
            (e - w) * px,
            (n - s) * py,
            (w - box.west) * ix,
            (box.north - n) * iy,
            (e - w) * ix,
            (n - s) * iy
        );
        return true;
    }
}

export default PictureSource;
