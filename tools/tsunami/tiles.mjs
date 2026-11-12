/**
 * tiles.mjs — The risk map's tiles (C6 World Tsunami Risk, phase 3): flood
 * depth to colour (Kaveh 2026-11-10: red at 2 m, yellow at 1 m, green at
 * 0.3 m; 2026-11-11, "Outlines over clear bands": three flat bands, no
 * blending between them, shallower water clear), PNG files written with
 * Node's zlib, and the overlay's tile grid (WMSOverlayRenderer: level z has
 * 2^z × 2^(z−1) tiles of 256 px, x from 180°W, y from 90°N).
 *
 * @license MIT
 */
import { Buffer } from 'node:buffer';
import zlib from 'node:zlib';

export const TILE = 256;

/** The depth ramp's marks (m) and colours. */
export const RAMP = Object.freeze([
    { depth: 0.3, rgb: [34, 163, 66] }, // green: starting to be safe (below 0.3 m the risk of death is negligible)
    { depth: 1, rgb: [247, 209, 23] }, // yellow: around 1 m even well-built houses fail
    { depth: 2, rgb: [214, 32, 32] }, // red: above 2 m destruction rises sharply
]);

/**
 * A depth's colour: the band it falls in, flat (green from 0.3 m, yellow from 1 m, red from 2 m); clear below 0.3 m.
 * @returns {[number, number, number, number]} RGBA, 0–255
 */
export function depthColour(d) {
    let band = null;
    for (const mark of RAMP) if (d >= mark.depth) band = mark;
    return band ? [...band.rgb, 255] : [0, 0, 0, 0];
}

/** Depth in metres to a byte (2 cm steps, up to 5.1 m) and back. */
export const DEPTH_STEP = 0.02;
export const depthByte = (d) => (d > 0 ? Math.min(255, Math.max(1, Math.round(d / DEPTH_STEP))) : 0);
export const byteDepth = (b) => b * DEPTH_STEP;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type, data) {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'latin1');
    data.copy(out, 8);
    out.writeUInt32BE(zlib.crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
}

/**
 * An RGBA image as a PNG file (8 bits a channel, the Sub filter on every row).
 * @param {Uint8Array} rgba - w × h × 4
 * @returns {Buffer}
 */
export function encodePNG(rgba, w, h) {
    const stride = w * 4;
    const raw = Buffer.alloc((stride + 1) * h);
    for (let y = 0; y < h; y++) {
        const o = y * (stride + 1),
            s = y * stride;
        raw[o] = 1; // Sub: each byte less the one 4 bytes left
        for (let i = 0; i < stride; i++) raw[o + 1 + i] = (rgba[s + i] - (i >= 4 ? rgba[s + i - 4] : 0)) & 255;
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA
    return Buffer.concat([
        PNG_SIGNATURE,
        chunk('IHDR', ihdr),
        chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}

/**
 * A tile of depth bytes (depthByte) as a PNG of the ramp.
 * @param {Uint8Array} bytes - TILE × TILE
 */
export function depthTilePNG(bytes) {
    const rgba = new Uint8Array(TILE * TILE * 4);
    const lut = Array.from({ length: 256 }, (_, b) => depthColour(byteDepth(b)));
    for (let i = 0; i < bytes.length; i++) rgba.set(lut[bytes[i]], i * 4);
    return encodePNG(rgba, TILE, TILE);
}

/**
 * A parent tile from its four children (null: none), each 2 × 2 block to its deepest
 * (a thin flooded strip stays visible at small scales).
 * @param {(Uint8Array|null)[]} kids - [top-left, top-right, bottom-left, bottom-right]
 * @returns {Uint8Array|null} Null when no child floods
 */
export function parentTile(kids) {
    if (!kids.some(Boolean)) return null;
    const out = new Uint8Array(TILE * TILE);
    const half = TILE / 2;
    kids.forEach((kid, q) => {
        if (!kid) return;
        const ox = (q % 2) * half,
            oy = (q >> 1) * half;
        for (let y = 0; y < half; y++) {
            for (let x = 0; x < half; x++) {
                const a = (2 * y * TILE + 2 * x) | 0;
                out[(oy + y) * TILE + ox + x] = Math.max(kid[a], kid[a + 1], kid[a + TILE], kid[a + TILE + 1]);
            }
        }
    });
    return out;
}

/** The overlay grid at level z: degrees per pixel, and the tile under a point. */
export function pixelDegrees(z) {
    return 360 / (TILE * 2 ** z);
}
export function tileOf(z, lon, lat) {
    const px = pixelDegrees(z);
    return { x: Math.floor((lon + 180) / px / TILE), y: Math.floor((90 - lat) / px / TILE) };
}
