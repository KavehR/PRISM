/**
 * E3: the flight flies any tiled DEM its page's manifest names, reading the
 * DEM's own pyramid description (tile folder, zoom range, formats,
 * alignment) as the app's DEM layer does. The VGG page here is the real
 * flight page with another manifest, served from memory at a URL in the
 * flight's folder (nothing written to the repo): SWOT VGGA, no imagery
 * drape, no name files.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { FLIGHT_TEST_TIMEOUT } from '../helpers/flight-helpers.mjs';
import { filterKnownErrors } from '../helpers/known-errors.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FLIGHT_URL = `${APP_BASE}/programs/bathymetric-flight/`;
const VGG_PAGE = `${FLIGHT_URL}__vgg-flight.html`;
const HOME = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/home.json'), 'utf-8'));

test.describe.configure({ timeout: FLIGHT_TEST_TIMEOUT, mode: 'serial' });

const VGG_MANIFEST = {
    format: 'prism-manifest/v1',
    entries: [
        {
            type: 'dem',
            name: 'SWOT - VGGA 2025',
            source: {
                dataSource: { type: 'tiled', metadataPath: 'data/vgg_smooth_Oct16_metadata.json' },
                dataMetadata: { description: 'SWOT vertical gravity gradient anomaly 2025' },
            },
        },
    ],
    view: {
        flight: { lat: 35, lon: 25, heading: 90, scale: 20 },
        elevationExaggerationSurface: 100,
        elevationExaggerationDepth: 100,
    },
    spinoff: { app: 'flight', about: { credits: 'Data: SWOT VGGA 2025 (CNES / NASA).' }, labels: [] },
};

/** The flight page holding another manifest. */
function pageWith(manifest) {
    const html = fs.readFileSync(path.join(ROOT, 'programs/bathymetric-flight/index.html'), 'utf-8');
    const element = /<script type="application\/json" id="manifest">[\s\S]*?<\/script>/;
    expect(html).toMatch(element);
    return html.replace(element, `<script type="application/json" id="manifest">${JSON.stringify(manifest)}</script>`);
}

async function waitForTiles(page) {
    await page.waitForFunction(
        () => window._flightApp?.terrain?.ready === true && window._flightApp.terrain._tilesRendered === true,
        null,
        { timeout: 90000 }
    );
}

test('flies VGG from its manifest: its own tiles, levels and ramp, no drape, no names', async ({ page }) => {
    const errors = [];
    const tiles = []; // [url, status]
    const requests = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(e.message));
    // The start check (data/home.json): one HEAD request, not a tile load
    const isCheck = (r) => r.method() === 'HEAD' && r.url().endsWith(`/${HOME.check}`);
    page.on('request', (r) => !isCheck(r) && requests.push(r.url()));
    page.on(
        'response',
        (r) => !isCheck(r.request()) && /_tile_lz4\//.test(r.url()) && tiles.push([r.url(), r.status()])
    );
    // Matched by path: the page is opened with a query
    await page.route(
        (url) => url.pathname === VGG_PAGE,
        (route) => route.fulfill({ status: 200, contentType: 'text/html', body: pageWith(VGG_MANIFEST) })
    );

    // 2048 mosaic: the value check below reads CPU tile copies (as bathymetric-flight.spec)
    await page.goto(`${VGG_PAGE}?mosaic=2048`, { waitUntil: 'domcontentloaded' });
    await waitForTiles(page);

    const state = await page.evaluate(() => {
        const { terrain: t, nav } = window._flightApp;
        const sel = document.getElementById('surface-select');
        const refused = (t.setSurfaceMode('imagery'), t.surfaceMode);
        return {
            pyramid: { zoom: t.pyramid.zoom, alignment: t.pyramid.alignment, unit: t.pyramid.unit },
            levels: [t.dem.minZoom, t.dem.maxZoom],
            alignment: t.dem.alignmentOffset,
            modes: t.surfaceModes,
            refused,
            options: [...sel.options].map((o) => [o.value, o.textContent.trim()]),
            exag: t.getExaggeration(),
            inputs: ['topo-exag-number', 'bathy-exag-number'].map((id) => document.getElementById(id).value),
            start: { lat: nav.geoLat, lon: nav.geoLon, heading: nav.heading, scale: nav.viewScale },
            hidden: [...document.querySelectorAll('[data-labels]')].map((el) => el.hidden),
            credits: document.getElementById('help-credits').textContent,
            names: [window._flightApp.featureLabels.count ?? 0, window._flightApp.placeLabels.count ?? 0],
        };
    });
    expect(state.pyramid).toEqual({ zoom: { min: 0, start: 3, max: 7 }, alignment: { x: -1, y: -1 }, unit: 'E' });
    expect(state.levels).toEqual([0, 7]);
    expect(state.alignment).toEqual({ x: -1, y: -1 });
    expect(state.modes).toEqual(['ramp', 'wireframe']);
    expect(state.refused).toBe('ramp');
    expect(state.options).toEqual([
        ['ramp', 'SWOT - VGGA 2025'],
        ['wireframe', 'Wireframe (Debug)'],
    ]);
    expect(state.exag).toEqual({ surface: 100, depth: 100 });
    expect(state.inputs).toEqual(['100', '100']);
    expect(state.start).toEqual({ lat: 35, lon: 25, heading: Math.PI / 2, scale: 20 });
    expect(state.hidden.every(Boolean), 'name rows hidden').toBe(true);
    expect(state.credits).toBe('Data: SWOT VGGA 2025 (CNES / NASA).');
    expect(state.names).toEqual([0, 0]);

    // Its values, at the start point (Eötvös, finite over the Aegean)
    await expect
        .poll(
            () =>
                page.evaluate(() => {
                    const dem = window._flightApp.terrain.dem;
                    const md = dem.metadata;
                    const mW = dem.tileSize * 2 ** dem.zoom;
                    const sc = mW / md.width;
                    const oY = (mW - md.height * sc) / 2;
                    const col = (25 - md.minX) / md.resX;
                    const row = (35 - md.maxY) / md.resY;
                    return Number.isFinite(dem.sampleAtMosaic(col * sc, row * sc + oY));
                }),
            { timeout: 60000, message: 'VGG start tile not cached in time' }
        )
        .toBe(true);

    // Descend far below its last level: the levels stop at 7, no request above it.
    // Zoom 7 commits at once on its parents' tiles; its own answer later under load.
    await page.evaluate(() => {
        window._flightApp.nav.viewScale = 0.5;
    });
    await expect
        .poll(() => page.evaluate(() => window._flightApp.terrain.dem._renderedZoom), { timeout: 60000 })
        .toBe(7);
    const deepest = () => Math.max(...tiles.map(([u]) => Number(u.split('/').at(-3))));
    await expect.poll(deepest, { timeout: 90000, message: 'no tile of its last level answered' }).toBe(7);
    await page.waitForTimeout(2000);

    expect(deepest()).toBe(7);
    const failed = tiles.filter(([, s]) => s !== 200);
    expect(failed, 'every tile request answered').toEqual([]);
    expect(tiles.every(([u]) => u.includes('/data/vgg_smooth_Oct16_tile_lz4/'))).toBe(true);
    expect(requests.filter((u) => /GEBCO|gibs\.earthdata|UnderseaFeatures|PlaceLabels/.test(u))).toEqual([]);
    expect(filterKnownErrors(errors)).toEqual([]);
});

test("the page's own manifest: GEBCO from its pyramid, the NASA drape, both name files, the credits", async ({
    page,
}) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded' });
    await waitForTiles(page);
    const state = await page.evaluate(() => {
        const { terrain: t, nav } = window._flightApp;
        return {
            folder: t.dem.options.folder.replace(/^.*\/data\//, 'data/'),
            levels: [t.dem.minZoom, t.dem.maxZoom],
            alignment: t.dem.alignmentOffset,
            modes: t.surfaceModes,
            drape: t.imagerySource?.layerName,
            start: { lat: nav.geoLat, lon: nav.geoLon, heading: nav.heading, scale: nav.viewScale },
            hidden: [...document.querySelectorAll('[data-labels]')].map((el) => el.hidden),
            credits: [...document.getElementById('help-credits').childNodes]
                .filter((n) => n.nodeType === Node.TEXT_NODE)
                .map((n) => n.textContent.split(':')[0]),
        };
    });
    expect(state).toEqual({
        folder: 'data/GEBCO_2024_tile_lz4',
        levels: [0, 9],
        alignment: { x: -1, y: -1 },
        modes: ['ramp', 'imagery', 'wireframe'],
        drape: 'BlueMarble_ShadedRelief_Bathymetry',
        start: { lat: 42.9, lon: 5.9, heading: (3 * Math.PI) / 4, scale: 30 },
        hidden: [false, false, false, false, false],
        credits: ['Data', 'Imagery', 'Feature names', 'Countries & cities'],
    });
    expect(errors).toEqual([]);
});
