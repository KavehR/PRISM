/**
 * Remote Data Stream — 2-D grids (lat × lon, frames over time) stream into a
 * 2-D field: "Stream Surface" used to build an empty dataset (2-D overlay,
 * or tracks when the grid had a time axis). The field holds its frames and
 * the request that read them: a saved project reads the grid again (a
 * portable one carries it).
 */
import fs from 'node:fs';
import { unzipSync } from 'fflate';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

test.setTimeout(180000);

const SERVER = 'http://erddap.test/erddap';
const LATS = [46, 45, 44]; // stored north first
const LONS = [2, 3, 4, 5];
const DAYS = ['2025-01-01', '2025-01-02'];

/** Frame k at (lat row r from the south, lon column c): 100 k + 10 r + c; one missing cell. */
function griddap(k) {
    const rows = [];
    for (const lat of LATS) {
        for (const [c, lon] of LONS.entries()) {
            const r = LATS.length - 1 - LATS.indexOf(lat);
            const missing = k === 0 && lat === 45 && lon === 3;
            rows.push([`${DAYS[k]}T00:00:00Z`, lat, lon, missing ? null : 100 * k + 10 * r + c]);
        }
    }
    return { table: { columnNames: ['time', 'latitude', 'longitude', 'sla'], rows } };
}

let requests = 0;
let serverDown = false;

test.beforeEach(async ({ page }) => {
    requests = 0;
    serverDown = false;
    await page.route(`${SERVER}/griddap/**`, (route) => {
        requests++;
        if (serverDown) return route.fulfill({ status: 503, body: '' });
        const k = decodeURIComponent(route.request().url()).includes(DAYS[1]) ? 1 : 0;
        return route.fulfill({
            body: JSON.stringify(griddap(k)),
            headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
        });
    });
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof APP !== 'undefined' && APP.datasetEventRouter != null, null, {
        timeout: 60000,
    });
});

/** The panel as the cascade leaves it for a 2-D grid with a time axis; stream it. */
async function streamSurface(page) {
    await page.evaluate(
        async ({ server, days }) => {
            const { ERDDAPAdapter } = await import('./src/data/adapters/ERDDAPAdapter.js');
            const panel = APP.remoteDataPanel;
            panel._adapter = new ERDDAPAdapter();
            panel._selectedServer = server;
            panel._selectedDataset = { id: 'SLA', title: 'Sea level anomaly' };
            panel._selectedParameter = { id: 'sla', name: 'sla', units: 'm' };
            panel._extents = {
                lat: { min: 44, max: 46 },
                lon: { min: 2, max: 5 },
                time: { min: `${days[0]}T00:00:00Z`, max: `${days[1]}T00:00:00Z` },
            };
            panel._extentValues = { lat: { min: 44, max: 46 }, lon: { min: 2, max: 5 } };
            panel._strides = { lat: 1, lon: 1, depth: 1 };
            panel._canonicalInfo = { axes: { lat: { ascending: false }, lon: { ascending: true } } };
            panel._validateTimeRangeForStream = () => ({ ok: true });
            panel._resolveTimeFrameList = async () =>
                days.map((d) => ({ iso: `${d}T00:00:00Z`, ms: Date.parse(`${d}T00:00:00Z`) }));
            await panel._streamSurfaceDataset();
        },
        { server: SERVER, days: DAYS }
    );
}

/** The streamed field as drawn: its grid, frames and settings. */
function readField(page) {
    return page.evaluate(async () => {
        const ds = [...projectManager.datasets.values()].find((d) => d.name === 'Sea level anomaly');
        const layer = APP.layers.get(ds?.id);
        if (!(await layer?.ready)) return null;
        const tile = layer.tiles[0];
        layer.setProgress(0);
        const first = Array.from(tile.surface.frame.slice(0, 8));
        layer.setProgress(1);
        const last = tile.surface.frame[0];
        return {
            type: ds.dataSpec,
            source: ds.dataSource.type,
            relief: ds.fieldMetadata.relief,
            timeRange: ds.fieldMetadata.timeRange,
            grid: [tile.nLon, tile.nLat, tile.steps],
            bounds: tile.bounds,
            range: ds.fieldMetadata.valueRange,
            first,
            last,
        };
    });
}

const T0 = Date.parse('2025-01-01T00:00:00Z');
const T1 = Date.parse('2025-01-02T00:00:00Z');
const NO_DATA = -3.4e38;
const EXPECTED = {
    type: '2d-field',
    source: 'remote',
    relief: 'height', // metres
    timeRange: { min: T0, max: T1 },
    grid: [4, 3, 2],
    bounds: { west: 1.5, east: 5.5, south: 43.5, north: 46.5 },
    range: { min: 0, max: 123 },
    // Southern row first (lat 44), then lat 45 with its missing cell
    first: [0, 1, 2, 3, 10, expect.closeTo(NO_DATA, -32), 12, 13],
    last: 100,
};

async function save(page, portable) {
    const download = page.waitForEvent('download');
    await page.evaluate((portable) => {
        window.showSaveFilePicker = undefined;
        return projectManager.saveProject('rds-surface', { portable });
    }, portable);
    return fs.readFileSync(await (await download).path());
}

async function reopen(page, buffer) {
    const saved = await page.evaluate(async () => {
        const count = projectManager.getAllDatasets().length;
        projectManager.newProject();
        projectManager.isDirty = false;
        // Griddap responses are cached: reading the grid again must reach the server
        const { erddapResponseCache } = await import('./src/data/cache/ERDDAPResponseCache.js');
        await erddapResponseCache.clear();
        return count;
    });
    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.press('Control+o');
    await (await chooser).setFiles({ name: 'rds-surface.prism', mimeType: 'application/zip', buffer });
    // Each restored dataset joins the project once its layer has read its data: all of them back
    await expect
        .poll(() => page.evaluate(() => projectManager.getAllDatasets().length), { timeout: 60000 })
        .toBe(saved);
}

test('Stream Surface makes a 2-D field holding its frames', async ({ page }) => {
    await streamSurface(page);
    expect(requests).toBe(2);
    expect(await readField(page)).toEqual(EXPECTED);
    const timeline = await page.evaluate(() => {
        const ds = [...projectManager.datasets.values()].find((d) => d.name === 'Sea level anomaly');
        return ds.getVisualizationAptitudes().supportsTimeline;
    });
    expect(timeline).toBe(true);
});

test('a saved project reads the grid again; a portable one carries it', async ({ page }) => {
    await streamSurface(page);
    const light = await save(page, false);
    expect(Object.keys(unzipSync(new Uint8Array(light))).some((p) => p.endsWith('.bin'))).toBe(false);
    const before = requests;
    await reopen(page, light);
    expect(await readField(page)).toEqual(EXPECTED);
    expect(requests).toBe(before + 2);

    const portable = await save(page, true);
    serverDown = true;
    await reopen(page, portable);
    expect(await readField(page)).toEqual(EXPECTED);
});

test('applying a narrower query refetches the grid into the same dataset', async ({ page }) => {
    await streamSurface(page);
    const r = await page.evaluate(async () => {
        const panel = APP.remoteDataPanel;
        const ds = [...projectManager.datasets.values()].find((d) => d.name === 'Sea level anomaly');
        const id = ds.id;
        panel._extentValues = { lat: { min: 45, max: 46 }, lon: { min: 2, max: 5 } };
        const ok = await panel._applyFieldSubsetInPlace(ds, panel._buildRemoteQuery());
        const layer = APP.layers.get(id);
        await layer.ready;
        return {
            ok,
            sameDataset: projectManager.getDataset(id) === ds,
            request: ds.dataSource.request.lat,
            grid: [layer.tiles[0].nLon, layer.tiles[0].nLat],
        };
    });
    // The fake server answers the whole grid; the request is the narrower one
    expect(r).toMatchObject({ ok: true, sameDataset: true, request: { min: 45, max: 46 }, grid: [4, 3] });
});
