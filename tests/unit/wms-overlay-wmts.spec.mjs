/**
 * WMSOverlayRenderer with a WMTS layer (Copernicus Marine): an image of the
 * box is drawn from GetTile tiles of the overlay's own grid (tile zoom z =
 * matrix z − 1), each in its place; a tile that fails stays blank, none
 * drawn is an error. Tiles are stubbed; the WMTS host is never reached.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const IMPORT_MAP = JSON.stringify({ imports: { three: `${APP_BASE}/libs/three.js-master/build/three.module.min.js` } });

test.beforeEach(async ({ page }) => {
    await page.route('**/wmts.example.test/**', (route) => route.abort());
    await page.route('**/tests/unit/harness.html', async (route) => {
        const response = await route.fetch();
        const body = (await response.text()).replace(
            '</head>',
            `<script type="importmap">${IMPORT_MAP}</script>\n</head>`
        );
        await route.fulfill({ body, headers: response.headers() });
    });
    await page.goto(`${APP_BASE}/tests/unit/harness.html`);
});

test('a WMTS image of the box is its GetTile tiles of the grid, each in its place', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { WMSOverlayRenderer } = await import('../../src/rendering/renderers/WMSOverlayRenderer.js');
        const med = { west: -17.29, east: 36.29, south: 30.19, north: 45.98 };
        const wms = new WMSOverlayRenderer(
            { add() {}, remove() {} },
            {
                serverUrl: 'https://wmts.example.test/teroWmts',
                layerName: 'PRODUCT/DATASET/thetao',
                bbox: med,
                formats: ['image/png'],
                tileMode: true,
                wmts: { matrixSet: 'EPSG:4326', matrices: Array.from({ length: 11 }, (_, i) => String(i)) },
            }
        );
        // Each tile one colour from its column and row; column 9 of row 1 fails
        const asked = [];
        wms._loadImage = async (url) => {
            const q = new URL(url).searchParams;
            asked.push(Object.fromEntries(q));
            const [col, row] = [Number(q.get('TILECOL')), Number(q.get('TILEROW'))];
            if (col === 9 && row === 1) throw new Error('down');
            const tile = document.createElement('canvas');
            tile.width = tile.height = 256;
            const ctx = tile.getContext('2d');
            ctx.fillStyle = `rgb(${col * 20}, ${row * 50}, 200)`;
            ctx.fillRect(0, 0, 256, 256);
            return tile;
        };
        const image = await wms._loadWmtsImage(med, 512, 256, new AbortController().signal);
        const at = (lon, lat) => {
            const x = Math.floor(((lon - med.west) / (med.east - med.west)) * 512);
            const y = Math.floor(((med.north - lat) / (med.north - med.south)) * 256);
            return [...image.getContext('2d').getImageData(x, y, 1, 1).data];
        };
        const colours = { lon1lat40: at(1, 40), lon30lat35: at(30, 35), lon30lat45: at(30, 45.5) };
        wms.activeTime = '2026-10-01T00:00:00Z';
        const timed = new URL(wms._buildGetTileUrl({ z: 4, x: 8, y: 2 })).searchParams.get('TIME');
        wms._loadImage = async () => {
            throw new Error('down');
        };
        return {
            tileMode: wms.tileMode,
            size: [image.width, image.height],
            tiles: asked.map((q) => `${q.TILEMATRIX}/${q.TILEROW}/${q.TILECOL}`).sort(),
            first: asked[0],
            colours,
            timed,
            none: await wms._loadWmtsImage(med, 512, 256).then(
                () => 'drawn',
                (err) => err.message
            ),
        };
    });
    expect(r.tileMode).toBe(false);
    expect(r.size).toEqual([512, 256]);
    // 512 px over 53.6° of longitude: 22.5° tiles (matrix 3), columns 7–9, rows 1–2
    expect(r.tiles).toEqual(['3/1/7', '3/1/8', '3/1/9', '3/2/7', '3/2/8', '3/2/9']);
    expect(r.first).toMatchObject({
        SERVICE: 'WMTS',
        VERSION: '1.0.0',
        REQUEST: 'GetTile',
        LAYER: 'PRODUCT/DATASET/thetao',
        STYLE: '',
        TILEMATRIXSET: 'EPSG:4326',
        FORMAT: 'image/png',
    });
    expect(r.first.TIME).toBeUndefined();
    expect(r.colours).toEqual({
        lon1lat40: [160, 100, 200, 255], // column 8, row 2
        lon30lat35: [180, 100, 200, 255], // column 9, row 2
        lon30lat45: [0, 0, 0, 0], // column 9, row 1: failed, blank
    });
    expect(r.timed).toBe('2026-10-01T00:00:00Z');
    expect(r.none).toBe('WMTS: no tile of PRODUCT/DATASET/thetao loaded');
});
