/**
 * demPyramid.js - What a tiled DEM pyramid says of itself: the `pyramid` block
 * of its metadata JSON, with today's values for what it leaves out.
 *
 *   "pyramid": {
 *     "tileFolder": "GEBCO_2024_tile_lz4",       z/x/y tiles, relative to the metadata file
 *     "tileSize": 256,
 *     "zoom": { "min": 0, "start": 3, "max": 9 },
 *     "formats": { "bin": [0, 9], "lz4": [0, 9] }, levels each format exists at
 *     "alignment": { "x": -1, "y": -1 },        source pixels the tiles are shifted by
 *     "wrapLon": true,
 *     "unit": "m",
 *     "noData": "NaN"
 *   }
 *
 * Raw .bin tiles are fetched where they exist (no worker); .lz4 where .bin
 * is absent or fails.
 */

/** What PRISM draws today: global pyramids of 256-pixel tiles, NaN where no data. */
const SUPPORTED = { tileSize: 256, wrapLon: true, noData: 'NaN' };

/** A pyramid that does not list its formats: raw .bin up to zoom 9, .lz4 above and as the fallback. */
export const TODAY_FORMATS = Object.freeze({ bin: [0, 9], lz4: [0, Infinity] });

/** A path beside a file (relative to its folder); absolute paths stay as they are. */
function besideFile(file, path) {
    try {
        return new URL(path, file).href;
    } catch {
        // A file given by its path under the data root: a path beside it
        if (/^([a-z][a-z\d+.-]*:|\/)/i.test(path)) return path;
        return file.slice(0, file.lastIndexOf('/') + 1) + path;
    }
}

/**
 * @param {Object} metadata - The pyramid's metadata JSON
 * @param {string} [metadataUrl] - Where it was read from: a URL, or its path under the data
 *   root (the tile folder is then a path too, for dataUrl)
 * @returns {{tileFolder: string|null, tileSize: number, zoom: {min: number, start: number, max: number},
 *   formats: {bin: number[]|null, lz4: number[]|null}, alignment: {x: number, y: number}|null,
 *   wrapLon: boolean, unit: string|null, noData: string|number, unsupported: string[]}}
 *   tileFolder and alignment are null where it does not say (older entries carry them);
 *   `unsupported`: the declared values PRISM cannot draw yet ("tileSize 512: only 256 is supported yet")
 */
export function demPyramid(metadata, metadataUrl = '') {
    const p = metadata?.pyramid || {};
    const lastLevel = Number.isInteger(metadata?.maxZoom) ? metadata.maxZoom : 9;
    const pyramid = {
        tileFolder: p.tileFolder ? besideFile(metadataUrl, p.tileFolder) : null,
        tileSize: p.tileSize ?? 256,
        zoom: { min: p.zoom?.min ?? 0, start: p.zoom?.start ?? 3, max: p.zoom?.max ?? lastLevel },
        formats: p.formats ? { bin: p.formats.bin ?? null, lz4: p.formats.lz4 ?? null } : { ...TODAY_FORMATS },
        alignment: p.alignment ? { x: p.alignment.x ?? 0, y: p.alignment.y ?? 0 } : null,
        wrapLon: p.wrapLon ?? true,
        unit: p.unit ?? metadata?.units ?? metadata?.band_metadata?.units ?? null,
        noData: p.noData ?? 'NaN',
    };
    pyramid.unsupported = Object.entries(SUPPORTED)
        .filter(([key, value]) => String(pyramid[key]) !== String(value))
        .map(([key, value]) => `${key} ${pyramid[key]}: only ${value} is supported yet`);
    return pyramid;
}

/**
 * @param {{bin: number[]|null, lz4: number[]|null}} formats - demPyramid().formats
 * @param {'bin'|'lz4'} format
 * @param {number} zoom
 * @returns {boolean} Whether the pyramid holds that format at that level
 */
export function hasFormat(formats, format, zoom) {
    const range = formats?.[format];
    return Array.isArray(range) && zoom >= range[0] && zoom <= range[1];
}
