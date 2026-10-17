/**
 * K04 for vector fields (F13): a project file brings each vector field back
 * through its type — an import's grids embedded with its eyes, display and
 * opacity; a stream read again from its service (a portable file carries
 * it); bundled grid files kept as a reference to the files.
 */
import fs from 'node:fs';
import { unzipSync } from 'fflate';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

test.setTimeout(180000);

const SERVER = 'http://erddap.test/erddap';
const LATS = [36, 35, 34]; // stored north first
const LONS = [32, 34, 36];
const HOURS = ['2025-02-01T00:00:00Z', '2025-02-01T01:00:00Z'];

/** Hour k: an eastward current of (k + 1) / 10 m/s everywhere. */
function griddap(k) {
    const rows = [];
    for (const lat of LATS) {
        for (const lon of LONS) rows.push([HOURS[k], lat, lon, (k + 1) / 10, 0]);
    }
    return { table: { columnNames: ['time', 'latitude', 'longitude', 'water_u', 'water_v'], rows } };
}

/** A bundled grid file pair (3 × 2 cells, 2 steps), served beside the app. */
const BUNDLE_JSON = {
    grid: { nLon: 3, nLat: 2 },
    time: { steps: 2, first: '20250601T000000Z', last: '20250601T010000Z', intervalSeconds: 3600 },
    bounds: { west: 10, east: 12, south: 40, north: 41 },
    speed: { max: 1 },
    noDataValue: -9999,
};
const BUNDLE_BIN = Buffer.from(new Float32Array([...Array(12).fill(0.4), ...Array(12).fill(45)]).buffer);

let requests = 0;
let serverDown = false;

test.beforeEach(async ({ page }) => {
    requests = 0;
    serverDown = false;
    await page.route(`${SERVER}/griddap/**`, (route) => {
        requests++;
        if (serverDown) return route.fulfill({ status: 503, body: '' });
        const k = decodeURIComponent(route.request().url()).includes(HOURS[1]) ? 1 : 0;
        return route.fulfill({
            body: JSON.stringify(griddap(k)),
            headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
        });
    });
    await page.route('**/__currents-bundle__.json', (route) => route.fulfill({ json: BUNDLE_JSON }));
    await page.route('**/__currents-bundle__.bin', (route) =>
        route.fulfill({ body: BUNDLE_BIN, contentType: 'application/octet-stream' })
    );
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof APP !== 'undefined' && APP.datasetEventRouter != null, null, {
        timeout: 60000,
    });
});

async function save(page, portable) {
    const download = page.waitForEvent('download');
    await page.evaluate((portable) => {
        window.showSaveFilePicker = undefined;
        return projectManager.saveProject('currents', { portable });
    }, portable);
    return fs.readFileSync(await (await download).path());
}

async function reopen(page, buffer) {
    const saved = await page.evaluate(async () => {
        const count = projectManager.getAllDatasets().length;
        projectManager.newProject();
        projectManager.isDirty = false;
        // Griddap responses are cached: reading the currents again must reach the server
        const { erddapResponseCache } = await import('./src/data/cache/ERDDAPResponseCache.js');
        await erddapResponseCache.clear();
        return count;
    });
    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.press('Control+o');
    await (await chooser).setFiles({ name: 'currents.prism', mimeType: 'application/zip', buffer });
    // Each restored dataset joins the project once its layer has read its data: all of them back
    await expect
        .poll(() => page.evaluate(() => projectManager.getAllDatasets().length), { timeout: 60000 })
        .toBe(saved);
}

/** The vector field named `name` as drawn: grids, values, eyes, display, opacity. */
function readField(page, name) {
    return page.evaluate(async (name) => {
        const ds = [...projectManager.datasets.values()].find((d) => d.name.startsWith(name));
        const layer = APP.layers.get(ds?.id);
        if (!(await layer?.ready)) return null;
        const grids = layer.renderer.layers;
        return {
            type: ds.dataSpec,
            grids: grids.map((g) => [g.steps, Array.from(g._speedArray).map((v) => +v.toFixed(3))]),
            shown: grids.map((g) => g._userVisible),
            eyes: Object.values(ds.s111Metadata.hierarchy)
                .flatMap((t) => Object.values(t.periods))
                .flatMap((p) => p.layers.map((l) => l.visible !== false)),
            display: { flow: layer.display.flow, arrows: layer.display.arrows },
            opacity: grids[0].mesh.material.uniforms.uOpacity.value,
            timeRange: ds.s111Metadata.timeRange,
        };
    }, name);
}

test('an imported vector field travels in the project file with its eyes, display and opacity', async ({ page }) => {
    await page.evaluate(async () => {
        const { Dataset } = await import('./src/project/Dataset.js');
        const { s111Dataset } = await import('./src/modules/iho/s111.js');
        const { createBridgeForDataset } = await import('./src/ui/bridges/ControlBridges.js');
        const { typeRegistry } = await import('./src/types/TypeRegistry.js');
        const names = ['s111_111FR00_20250601_20250604_A1_dcf2', 's111_111FR00_20250605_20250608_A2_dcf2'];
        const grid = (name, west, speed, day) => ({
            name,
            meta: {
                grid: { nLon: 2, nLat: 2 },
                time: { steps: 2, first: `202506${day}T000000Z`, last: `202506${day}T010000Z`, intervalSeconds: 3600 },
                bounds: { west, east: west + 1, south: 48, north: 49 },
                speed: { max: 1 },
                noDataValue: -9999,
            },
            speed: Float32Array.from([speed, speed, speed, speed, 0.9, 0.9, 0.9, 0.9]),
            direction: new Float32Array(8).fill(90),
        });
        const grids = [grid(names[0], -4, 0.2, '01'), grid(names[1], -2, 0.3, '05')];
        const ds = new Dataset(
            s111Dataset(grids, {
                name: 'Imported currents',
                dataSource: { type: 'file', format: 's111', files: names },
                localData: { grids },
                visible: true,
            })
        );
        const layer = APP.layers.create(ds);
        await layer.ready;
        projectManager.addDataset(ds);
        layer.setDisplay({ flow: 'smoke', arrows: false });
        typeRegistry.get('vector-field').outliner.toggle({ datasetId: ds.id, gridIndex: 1 });
        createBridgeForDataset(APP, ds).applyValue('opacity', 0.6);
    });
    const before = await readField(page, 'Imported currents');
    expect(before).toMatchObject({ shown: [true, false], eyes: [true, false], opacity: 0.6 });

    const file = await save(page, false);
    const paths = Object.keys(unzipSync(new Uint8Array(file)));
    expect(paths.filter((p) => p.endsWith('.bin')).length).toBe(2);
    await reopen(page, file);
    expect(await readField(page, 'Imported currents')).toEqual(before);
});

test('a streamed vector field is read again from its service; a portable file carries it', async ({ page }) => {
    await page.evaluate(
        async ({ server, hours }) => {
            const { ERDDAPAdapter } = await import('./src/data/adapters/ERDDAPAdapter.js');
            const panel = APP.remoteDataPanel;
            panel._adapter = new ERDDAPAdapter();
            panel._selectedServer = server;
            panel._selectedDataset = { id: 'NCOM', title: 'Ocean currents' };
            panel._currentsPair = {
                u: { id: 'water_u', name: 'water_u', units: 'm/s' },
                v: { id: 'water_v', name: 'water_v', units: 'm/s' },
            };
            panel._selectedParameter = panel._buildCurrentsPseudoParam();
            panel._extents = { lat: { min: 34, max: 36 }, lon: { min: 32, max: 36 }, time: {} };
            panel._extentValues = { lat: { min: 34, max: 36 }, lon: { min: 32, max: 36 } };
            panel._strides = { lat: 1, lon: 1, depth: 1 };
            panel._canonicalInfo = { axes: { lat: { ascending: false }, lon: { ascending: true } } };
            panel._validateTimeRangeForStream = () => ({ ok: true });
            panel._resolveTimeFrameList = async () => hours.map((iso) => ({ iso, ms: Date.parse(iso) }));
            await panel._streamCurrentsDataset();
        },
        { server: SERVER, hours: HOURS }
    );
    expect(requests).toBe(2);
    const streamed = await readField(page, 'Ocean currents');
    expect(streamed).toMatchObject({
        type: 'vector-field',
        grids: [[2, [...Array(9).fill(0.1), ...Array(9).fill(0.2)]]],
        timeRange: { min: Date.parse(HOURS[0]), max: Date.parse(HOURS[1]) },
    });

    const light = await save(page, false);
    expect(Object.keys(unzipSync(new Uint8Array(light))).some((p) => p.endsWith('.bin'))).toBe(false);
    const before = requests;
    await reopen(page, light);
    expect(await readField(page, 'Ocean currents')).toEqual(streamed);
    expect(requests).toBe(before + 2);

    const portable = await save(page, true);
    serverDown = true;
    await reopen(page, portable);
    expect(await readField(page, 'Ocean currents')).toEqual(streamed);
});

test('bundled grid files are saved as a reference to the files', async ({ page }) => {
    await page.evaluate(async () => {
        const { Dataset } = await import('./src/project/Dataset.js');
        const ds = new Dataset({
            name: 'Bundled currents',
            dataSpec: 'vector-field',
            dataSource: { type: 'grid-files', format: 'currents', files: ['__currents-bundle__.json'] },
            visualization: { visible: true, opacity: 1 },
            s111Metadata: { speedScale: 0.5, display: { trail: 3 } },
        });
        await APP.layers.create(ds).ready;
        projectManager.addDataset(ds);
    });
    const before = await readField(page, 'Bundled currents');
    expect(before.grids).toEqual([[2, Array(12).fill(0.4)]]);

    const file = await save(page, false);
    const zip = unzipSync(new Uint8Array(file));
    const manifest = JSON.parse(new TextDecoder().decode(zip['manifest.json']));
    const entry = manifest.entries.find((e) => e.name === 'Bundled currents');
    expect(entry.assets).toBeUndefined();
    expect(Object.keys(zip).some((p) => p.startsWith(`assets/entries/${entry.id}/`))).toBe(false);
    expect(entry.source.dataSource.files).toEqual(['__currents-bundle__.json']);
    expect(entry.source.s111Metadata).toMatchObject({ speedScale: 0.5, display: { trail: 3 } });

    await reopen(page, file);
    expect(await readField(page, 'Bundled currents')).toEqual(before);
});
