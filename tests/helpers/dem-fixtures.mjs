/**
 * Tiled DEM test data (Node side), served by a fake host (routeDems): two
 * world pyramids (metadata JSON + raw Float32 .bin tiles), each
 * one constant elevation, a high and b deep, so where both draw a hides b.
 * A DEM covers the world, so a view always holds some of it (`worldwide`).
 */
export const DEM_HOST = 'https://dem.test';

// a, b: whole world; c: ±45° of latitude, like SWOT VGGA (±80°) narrower than the world
const PYRAMIDS = {
    a: { elevation: 2000, latSpan: 180 },
    b: { elevation: -2000, latSpan: 180 },
    c: { elevation: 500, latSpan: 90 },
};
const TILE = 256;

// As wide as the zoom-6 mosaic the test view asks for: below the renderer's
// maxZoom a pyramid is never stretched to fill a larger mosaic. Square pixels.
const metadata = ({ elevation: value, latSpan }) => ({
    minX: -180,
    maxX: 180,
    minY: -latSpan / 2,
    maxY: latSpan / 2,
    resX: 360 / 16384,
    resY: -360 / 16384,
    width: 16384,
    height: (16384 * latSpan) / 360,
    Minimum: value - 1,
    Maximum: value + 1,
    Mean: value,
    StdDev: 1,
    maxZoom: 6,
    normMin: -3000,
    normMax: 3000,
    stopColors: [
        { position: 0, color: '#0000ff' },
        { position: 100, color: '#ff0000' },
    ],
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
        if (!(k in PYRAMIDS)) return route.fulfill({ status: 404, body: '' });
        if (part === 'metadata.json') {
            return route.fulfill({
                body: JSON.stringify(metadata(PYRAMIDS[k])),
                headers: { ...headers, 'Content-Type': 'application/json' },
            });
        }
        if (part === 'tiles' && url.pathname.endsWith('.bin')) {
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

/** A pyramid spanning ±45° of latitude (tests/unit/dem-layer.spec.mjs). */
export const DEM_NARROW = options('c');
