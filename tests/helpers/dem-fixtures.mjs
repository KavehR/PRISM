/**
 * Tiled DEM test data (Node side), served by a fake host (routeDems): world
 * pyramids (metadata JSON + raw Float32 .bin tiles up to their last level),
 * each one constant elevation; a high and b deep, so where both draw a hides
 * b. A DEM covers the world, so a view always holds some of it (`worldwide`).
 */
export const DEM_HOST = 'https://dem.test';

// a, b: whole world; c: ±45° of latitude, like SWOT VGGA (±80°) narrower than
// the world; d: only 4 levels, like VGGA's 7 (GEBCO has 9); g: values that
// are not metres (no unit), like VGGA's gravity gradient; p: ±45°, describing
// itself in a `pyramid` block (tile folder beside its metadata, levels 1-5,
// alignment, unit E), like GEBCO's and VGGA's; u: a tile size PRISM does not draw
const PYRAMIDS = {
    a: { elevation: 2000, latSpan: 180, maxZoom: 6 },
    b: { elevation: -2000, latSpan: 180, maxZoom: 6 },
    c: { elevation: 500, latSpan: 90, maxZoom: 6 },
    d: { elevation: 800, latSpan: 180, maxZoom: 4 },
    g: { elevation: 30, latSpan: 180, maxZoom: 6, units: null },
    p: {
        elevation: 40,
        latSpan: 90,
        maxZoom: 5,
        units: null,
        pyramid: {
            tileFolder: 'tiles',
            tileSize: 256,
            zoom: { min: 1, start: 2, max: 5 },
            formats: { bin: [0, 5], lz4: [0, 5] },
            alignment: { x: -1, y: -1 },
            wrapLon: true,
            unit: 'E',
            noData: 'NaN',
        },
    },
    u: { elevation: 40, latSpan: 180, maxZoom: 5, pyramid: { tileFolder: 'tiles', tileSize: 512 } },
};
const TILE = 256;

// Sources of a terrain's mosaic (types/mosaic-source.js, tools/dem_tiles.py --source): where each has data, its
// metadata's `pyramid` block (levels 2-3) and its tiles' index (prism-tile-index/v1: level 2's tile 6, level 3's 28)
const SOURCES = {
    s: { west: 0, east: 10, south: 40, north: 45 },
    t: { west: 20, east: 30, south: 30, north: 35 },
};
const sourceMetadata = (bounds) => ({
    bounds,
    Minimum: -100,
    Maximum: -1,
    pyramid: {
        tileFolder: 'tiles',
        tileSize: 256,
        zoom: { min: 2, start: 2, max: 3 },
        formats: { bin: [2, 3] },
        alignment: { x: 0, y: 0 },
        wrapLon: true,
        unit: 'm',
        noData: 'NaN',
    },
});
const SOURCE_INDEX = { format: 'prism-tile-index/v1', zooms: { 2: [6], 3: [28] } };

// The last level's mosaic is the pyramid's width (square pixels).
const metadata = ({ elevation: value, latSpan, maxZoom, units = 'm', pyramid }) => ({
    minX: -180,
    maxX: 180,
    minY: -latSpan / 2,
    maxY: latSpan / 2,
    resX: 360 / (TILE << maxZoom),
    resY: -360 / (TILE << maxZoom),
    width: TILE << maxZoom,
    height: ((TILE << maxZoom) * latSpan) / 360,
    Minimum: value - 1,
    Maximum: value + 1,
    Mean: value,
    StdDev: 1,
    maxZoom,
    normMin: -3000,
    normMax: 3000,
    stopColors: [
        { position: 0, color: '#0000ff' },
        { position: 100, color: '#ff0000' },
    ],
    band_metadata: units ? { units } : { long_name: 'z' },
    ...(pyramid && { pyramid }),
});

function tile(value) {
    const data = new Float32Array(TILE * TILE).fill(value);
    return Buffer.from(data.buffer);
}

/** Serve the pyramids: <host>/<k>/metadata.json and <host>/<k>/tiles/z/x/y.bin. */
export async function routeDems(page) {
    await page.route(`${DEM_HOST}/**`, (route) => {
        const url = new URL(route.request().url());
        const [k, part] = url.pathname.split('/').slice(1, 3);
        const headers = { 'Access-Control-Allow-Origin': '*' };
        if (k in SOURCES) {
            const json = (body) =>
                route.fulfill({
                    body: JSON.stringify(body),
                    headers: { ...headers, 'Content-Type': 'application/json' },
                });
            if (part === 'metadata.json') return json(sourceMetadata(SOURCES[k]));
            if (part === 'tiles' && url.pathname.endsWith('/index.json')) return json(SOURCE_INDEX);
            return route.fulfill({ status: 404, body: '' });
        }
        if (!(k in PYRAMIDS)) return route.fulfill({ status: 404, body: '' });
        if (part === 'metadata.json') {
            return route.fulfill({
                body: JSON.stringify(metadata(PYRAMIDS[k])),
                headers: { ...headers, 'Content-Type': 'application/json' },
            });
        }
        const z = Number(url.pathname.split('/')[3]);
        if (part === 'tiles' && url.pathname.endsWith('.bin') && z <= PYRAMIDS[k].maxZoom) {
            return route.fulfill({
                body: tile(PYRAMIDS[k].elevation),
                headers: { ...headers, 'Content-Type': 'application/octet-stream' },
            });
        }
        return route.fulfill({ status: 404, body: '' });
    });
}

const options = (k) => ({
    name: `DEM ${k}`,
    dataSpec: 'dem',
    dataSource: { type: 'tiled', metadataPath: `${DEM_HOST}/${k}/metadata.json`, tileFolder: `${DEM_HOST}/${k}/tiles` },
    visualization: { visible: true, projection: 'planar', opacity: 1 },
});

/** Dataset options a (high) and b (deep); a world raster always has data in view. */
export const DEM_DATASETS = {
    dem: {
        a: options('a'),
        b: options('b'),
        worldwide: true,
        // ±2000 m at 1× is closer than the depth buffer resolves
        exaggeration: { surface: 1000, depth: 1000 },
        // Two 2048² planes take seconds per frame in software WebGL
        settleMs: 30000,
    },
};

/**
 * Two sources of a terrain's mosaic: no surface of their own (their terrain draws them; none in the conformance
 * harness), so the checks of a drawn layer do not apply (`ownSurface`)
 */
const source = (k) => ({
    name: `Source ${k}`,
    dataSpec: 'mosaic-source',
    dataSource: { type: 'tiled', metadataPath: `${DEM_HOST}/${k}/metadata.json` },
    visualization: { visible: true, projection: 'planar', opacity: 1 },
});
export const MOSAIC_SOURCES = {
    'mosaic-source': { a: source('s'), b: source('t'), ownSurface: false },
};

/** A pyramid spanning ±45° of latitude (tests/unit/dem-layer.spec.mjs). */
export const DEM_NARROW = options('c');

/** A pyramid whose last level is zoom 4 (tests/unit/dem-layer.spec.mjs). */
export const DEM_SHALLOW = options('d');

/** A pyramid of values that are not metres (tests/unit/terrain.spec.mjs). */
export const DEM_GRAVITY = options('g');

/** Pyramids opened by their metadata file alone (tests/unit/dem-pyramid.spec.mjs). */
const byMetadata = (k) => {
    const o = options(k);
    o.dataSource = { type: 'tiled', metadataPath: `${DEM_HOST}/${k}/metadata.json` };
    return o;
};
export const DEM_SELF_DESCRIBED = byMetadata('p');
export const DEM_UNSUPPORTED = byMetadata('u');
