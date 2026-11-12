/**
 * lineTiles.js - Line tiles of the overlay grid (C6 World Tsunami Risk, the
 * flood outlines of tools/tsunami/outlines.mjs). Level z has 2^z x 2^(z-1)
 * tiles from 180°W, 90°N (one at level 0), as the draped tile pyramids
 * (WMSOverlayRenderer). A tile (prism-line-tile/v1, little-endian): Uint32
 * lines, points; Uint8 band per line (padded to 4 bytes); Uint32 end per line
 * (its last point + 1); Uint16 x, y per point, 0..65535 across the tile
 * (west → east, north → south).
 *
 * @license MIT
 */

const Q = 65535;

/** The grid of level z: tiles across, down and their size in degrees. */
export function gridOf(z) {
    const nx = 2 ** z,
        ny = Math.max(1, nx / 2);
    return { nx, ny, dLon: 360 / nx, dLat: 180 / ny };
}

/** @returns {{west: number, north: number, dLon: number, dLat: number}} Tile (z, x, y) in degrees */
export function tileBox(z, x, y) {
    const { dLon, dLat } = gridOf(z);
    return { west: -180 + x * dLon, north: 90 - y * dLat, dLon, dLat };
}

/** @returns {{x: number, y: number}[]} The tiles of level z over a box in degrees */
export function tilesOver(z, west, east, south, north) {
    const { nx, ny, dLon, dLat } = gridOf(z);
    const x0 = Math.max(0, Math.floor((west + 180) / dLon)),
        x1 = Math.min(nx - 1, Math.floor((east + 180 - 1e-9) / dLon));
    const y0 = Math.max(0, Math.floor((90 - north) / dLat)),
        y1 = Math.min(ny - 1, Math.floor((90 - south - 1e-9) / dLat));
    const out = [];
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) out.push({ x, y });
    return out;
}

/** The level a plane showing `lonRange` degrees reads: the draped tiles' (WMSOverlayRenderer._tileZoom), up to maxZoom. */
export function planarLevel(lonRange, maxZoom) {
    if (!(lonRange > 0)) return 0;
    return Math.max(0, Math.min(maxZoom, Math.floor(Math.log2(360 / lonRange) + 3)));
}

/**
 * @param {ArrayBuffer} buffer - A prism-line-tile/v1 tile
 * @param {{west: number, north: number, dLon: number, dLat: number}} box - The tile in degrees
 * @returns {{bands: Uint8Array, ends: Uint32Array, lonLat: Float64Array}} Line i: its band, its points
 *   (ends[i - 1] or 0 up to ends[i] - 1) in [lon, lat, …]
 */
export function decodeLineTile(buffer, box) {
    const dv = new DataView(buffer);
    const nLines = dv.getUint32(0, true),
        nPoints = dv.getUint32(4, true);
    const padded = Math.ceil(nLines / 4) * 4;
    const bands = new Uint8Array(buffer, 8, nLines).slice();
    const ends = new Uint32Array(buffer.slice(8 + padded, 8 + padded + nLines * 4));
    const xy = new Uint16Array(buffer.slice(8 + padded + nLines * 4, 8 + padded + nLines * 4 + nPoints * 4));
    const lonLat = new Float64Array(nPoints * 2);
    for (let i = 0; i < nPoints; i++) {
        lonLat[i * 2] = box.west + (xy[i * 2] / Q) * box.dLon;
        lonLat[i * 2 + 1] = box.north - (xy[i * 2 + 1] / Q) * box.dLat;
    }
    return { bands, ends, lonLat };
}
