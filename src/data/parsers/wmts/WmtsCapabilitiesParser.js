/**
 * WmtsCapabilitiesParser.js — OGC WMTS 1.0 GetCapabilities XML, read for an
 * overlay of one variable:
 *
 *   { endpoint, layer, title, format, matrixSet, matrices, bbox, styles, dimensions }
 *
 *   endpoint  — where GetTile goes: its KVP address, not the capabilities'
 *   layer     — the layer named the variable or ending in '/<variable>'
 *               (Copernicus Marine: PRODUCT/DATASET/VARIABLE)
 *   matrixSet — its tile set on the WMS overlay's own grid: EPSG:4326, matrix
 *               n of 2^(n+1) × 2^n tiles of 256 px from 90° N, 180° W
 *   matrices  — that set's matrix identifiers, coarsest first: overlay tile
 *               zoom z is matrix z − 1
 *   bbox      — its WGS84 box { west, south, east, north }, or null
 *   styles    — [{ name, title, legendUrl? }], its default first (legendUrl: its
 *               LegendURL, when it has one)
 *   dimensions — { time?, elevation?, …: { name, units, default, raw, values } }
 *               as WMS layers have them (the Rendering menus): a time range
 *               listed by its newest steps, the default as listed; elevations
 *               in metres from the surface down
 *
 * An answer that is no capabilities, names no such layer, has no KVP GetTile
 * or no tile set on that grid comes back null.
 *
 * @license MIT
 */

import { listedTime, timeValues } from '../wms/WmsCapabilitiesParser.js';

/** The elements named `name` right under `el`, whatever their namespace */
const kids = (el, name) => [...(el?.children || [])].filter((c) => c.localName === name);
const text = (el, name) => kids(el, name)[0]?.textContent.trim() ?? '';
const numbers = (s) => s.split(/\s+/).filter(Boolean).map(Number);

/** Matrix n is 2^(n+1) × 2^n tiles of 256 px from 90° N, 180° W (either axis order) */
function onOverlayGrid(set) {
    if (!set || !/4326|CRS84/i.test(text(set, 'SupportedCRS'))) return false;
    const matrices = kids(set, 'TileMatrix');
    return (
        matrices.length > 0 &&
        matrices.every((m, n) => {
            const corner = numbers(text(m, 'TopLeftCorner')).join(' ');
            return (
                (corner === '90 -180' || corner === '-180 90') &&
                Number(text(m, 'TileWidth')) === 256 &&
                Number(text(m, 'TileHeight')) === 256 &&
                Number(text(m, 'MatrixWidth')) === 2 ** (n + 1) &&
                Number(text(m, 'MatrixHeight')) === 2 ** n
            );
        })
    );
}

/** A WMTS style's legend image (LegendURL's xlink:href), or null */
function legendOf(style) {
    const legend = kids(style, 'LegendURL')[0];
    return (
        legend?.getAttributeNS?.('http://www.w3.org/1999/xlink', 'href') ||
        legend?.getAttribute('xlink:href') ||
        legend?.getAttribute('href') ||
        null
    );
}

/** A layer's styles, its default first, each with its legend (its colour bar: the Gradient Editor's Server Bitmap) */
function layerStyles(layer) {
    const isDefault = (s) => s.getAttribute('isDefault') === 'true';
    return kids(layer, 'Style')
        .filter((s) => text(s, 'Identifier'))
        .sort((a, b) => isDefault(b) - isDefault(a))
        .map((s) => {
            const legendUrl = legendOf(s);
            return {
                name: text(s, 'Identifier'),
                title: text(s, 'Title') || text(s, 'Identifier'),
                ...(legendUrl && { legendUrl }),
            };
        });
}

/** A layer's dimensions, by lower-case name */
function layerDimensions(layer) {
    const dims = {};
    for (const d of kids(layer, 'Dimension')) {
        const name = text(d, 'Identifier').toLowerCase();
        if (!name) continue;
        const listed = kids(d, 'Value')
            .map((v) => v.textContent.trim())
            .filter(Boolean);
        const units = text(d, 'UnitSymbol') || text(d, 'UOM');
        const raw = listed.join(',');
        let values = name === 'time' ? timeValues(raw) : listed;
        if (units === 'm' && values.every((v) => Number.isFinite(Number(v)))) {
            values = values.sort((a, b) => Math.abs(Number(a)) - Math.abs(Number(b)));
        }
        const def = text(d, 'Default');
        dims[name] = { name, units, default: name === 'time' ? listedTime(def, values) : def, raw, values };
    }
    return dims;
}

/**
 * @param {string} xmlText
 * @param {string} variable
 * @returns {{endpoint: string, layer: string, title: string, format: string, matrixSet: string, matrices: string[], bbox: {west: number, south: number, east: number, north: number}|null, styles: {name: string, title: string, legendUrl?: string}[], dimensions: Object}|null}
 */
export function parseWmtsLayer(xmlText, variable) {
    if (typeof xmlText !== 'string' || !xmlText.trim() || !variable) return null;
    const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
    const root = doc.documentElement;
    if (doc.getElementsByTagName('parsererror').length || root?.localName !== 'Capabilities') return null;

    const contents = kids(root, 'Contents')[0];
    const layer = kids(contents, 'Layer').find((l) => {
        const id = text(l, 'Identifier');
        return id === variable || id.endsWith(`/${variable}`);
    });
    if (!layer) return null;

    const sets = kids(contents, 'TileMatrixSet');
    const set = kids(layer, 'TileMatrixSetLink')
        .map((link) => sets.find((s) => text(s, 'Identifier') === text(link, 'TileMatrixSet')))
        .find(onOverlayGrid);
    if (!set) return null;

    // GetTile's address: the Get that allows KVP, or names no encoding
    const getTile = kids(kids(root, 'OperationsMetadata')[0], 'Operation').find(
        (o) => o.getAttribute('name') === 'GetTile'
    );
    const kvp = [...(getTile?.getElementsByTagNameNS('*', 'Get') || [])].find((get) => {
        const allowed = [...get.getElementsByTagNameNS('*', 'Value')].map((v) => v.textContent.trim());
        return !allowed.length || allowed.includes('KVP');
    });
    const endpoint = kvp?.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
    if (!endpoint) return null;

    const formats = kids(layer, 'Format').map((f) => f.textContent.trim());
    const box = kids(layer, 'WGS84BoundingBox')[0];
    const [west, south] = numbers(text(box, 'LowerCorner'));
    const [east, north] = numbers(text(box, 'UpperCorner'));
    return {
        endpoint,
        layer: text(layer, 'Identifier'),
        title: text(layer, 'Title') || text(layer, 'Identifier'),
        format: formats.find((f) => f === 'image/png') || formats.find((f) => f.startsWith('image/')) || 'image/png',
        matrixSet: text(set, 'Identifier'),
        matrices: kids(set, 'TileMatrix').map((m) => text(m, 'Identifier')),
        bbox: [west, south, east, north].every(Number.isFinite) ? { west, south, east, north } : null,
        styles: layerStyles(layer),
        dimensions: layerDimensions(layer),
    };
}
