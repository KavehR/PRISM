/**
 * Volumes save themselves (K04): a project file keeps the bundled UU-P07
 * world grid by reference and a local import's values, each with its control
 * values and colour ramp; a streamed volume keeps the request that read it —
 * reopening reads it again — and a portable save carries its frames.
 */
import fs from 'node:fs';
import { unzipSync } from 'fflate';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { installBundledIds } from '../helpers/bundled.mjs';

test.setTimeout(240000);

const SERVER = 'http://erddap.test/erddap';
const DAYS = ['2025-01-01', '2025-01-02'];
const DEPTHS = [0, 10, 20];
const LATS = [44, 45, 46]; // stored south first
const LONS = [2, 3, 4, 5];
const RAMP = 'linear-gradient(90deg, rgb(0,255,0) 0%, rgb(255,0,255) 100%)';

/** Frame k: 10 + 4 k + 2 × depth level + lat row + lon column / 4 (degC). */
function griddap(k) {
    const rows = [];
    for (const [z, depth] of DEPTHS.entries())
        for (const [y, lat] of LATS.entries())
            for (const [x, lon] of LONS.entries())
                rows.push([`${DAYS[k]}T00:00:00Z`, depth, lat, lon, 10 + 4 * k + 2 * z + y + x / 4]);
    return { table: { columnNames: ['time', 'depth', 'latitude', 'longitude', 'thetao'], rows } };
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
    await installBundledIds(page);
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof APP !== 'undefined' && APP.datasetEventRouter != null, null, {
        timeout: 60000,
    });
});

async function save(page, portable) {
    const download = page.waitForEvent('download');
    await page.evaluate((portable) => {
        window.showSaveFilePicker = undefined;
        return projectManager.saveProject('volumes', { portable });
    }, portable);
    return fs.readFileSync(await (await download).path());
}

async function reopen(page, buffer) {
    await page.evaluate(async () => {
        projectManager.newProject();
        projectManager.isDirty = false;
        // Griddap responses are cached: reading a volume again must reach the server
        const { erddapResponseCache } = await import('./src/data/cache/ERDDAPResponseCache.js');
        await erddapResponseCache.clear();
    });
    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.press('Control+o');
    await (await chooser).setFiles({ name: 'volumes.prism', mimeType: 'application/zip', buffer });
}

/** The project's volume entries, by name. */
function volumeEntries(buffer) {
    const files = unzipSync(new Uint8Array(buffer));
    const manifest = JSON.parse(new TextDecoder().decode(files['manifest.json']));
    const entries = Object.fromEntries(manifest.entries.filter((e) => e.type === 'volume').map((e) => [e.name, e]));
    return { manifest, entries };
}

/** Each volume as drawn: its source, settings, depth levels, ramp and values. */
function readVolumes(page) {
    return page.evaluate(async () => {
        const out = {};
        for (const ds of projectManager.getAllDatasets()) {
            if (ds.dataSpec !== 'volume') continue;
            const layer = APP.layers.get(ds.id);
            if (!(await layer?.ready)) return null;
            const u = layer.slot.materialPlanar.uniforms;
            out[ds.name] = {
                path: ds.dataSource.path,
                bundled: ds.id === bundledId('uup07'),
                settings: [u.raycastMode.value, u.interpMode.value, +u.rangeMin.value.toFixed(3), u.opacity.value],
                ruler: !!layer._ruler,
                levels: ds.dataMetadata.depthLevels?.length ?? 0,
                ramp: ds.getGradientStopsCss(),
                values: ds._localData ? Array.from(layer.planarTex.image.data) : null,
            };
        }
        return out;
    });
}

test('a project file keeps UU-P07 by reference and an import with its values, with their settings', async ({
    page,
}) => {
    await page.evaluate(async (ramp) => {
        const { Dataset, DataSpec } = await import('./src/project/Dataset.js');
        const { createBridgeForDataset } = await import('./src/ui/bridges/ControlBridges.js');
        await APP.bundles.step('volume');
        const uu = projectManager.getDataset(bundledId('uup07'));
        const imp = new Dataset({
            name: 'Imported volume',
            dataSpec: DataSpec.VOLUMETRIC_3D,
            dataSource: { type: 'file', path: 'imported.bin', format: 'binary' },
            dataMetadata: {
                dimensions: { x: 2, y: 2, z: 2 },
                bounds: { lon: [10, 20], lat: [36, 42], depth: [0, -100000] },
                valueRange: { min: 10, max: 20 },
                unit: 'degC',
            },
            localData: { frames: [{ data: Float32Array.from([0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8]) }] },
        });
        await APP.layers.create(imp).ready;
        projectManager.addDataset(imp);
        const set = (ds, values) => {
            const bridge = createBridgeForDataset(APP, ds);
            for (const [id, v] of Object.entries(values)) bridge.applyValue(id, v);
        };
        set(uu, { render_mode: 'mip', interpolation: 'nearest', threshold_min: 0.2, opacity: 0.5, depth_ruler: true });
        set(imp, { threshold_min: 0.3, opacity: 0.7 });
        // As the gradient editor leaves it
        uu.setGradientStopsCss(ramp);
    }, RAMP);
    await expect
        .poll(async () => (await readVolumes(page))?.['UU-P07 - Mantle Temperature Anomalies']?.ruler, {
            timeout: 60000,
        })
        .toBe(true);
    const before = await readVolumes(page);
    expect(before['Imported volume']).toMatchObject({
        path: 'imported.bin',
        bundled: false,
        settings: [expect.any(Number), expect.any(Number), 0.3, expect.closeTo(0.7, 6)],
        values: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8].map((v) => expect.closeTo(v, 6)),
    });
    expect(before['UU-P07 - Mantle Temperature Anomalies']).toMatchObject({ bundled: true, levels: 29, ramp: RAMP });

    const file = await save(page, false);
    const { manifest, entries } = volumeEntries(file);
    expect(manifest.recipes.map((s) => s.step)).not.toContain('bundle.volume');
    expect(entries['UU-P07 - Mantle Temperature Anomalies'].assets).toBeUndefined();
    expect(Object.keys(entries['Imported volume'].assets).sort()).toEqual(['frame-0.bin', 'frames.json']);

    await reopen(page, file);
    await expect.poll(() => readVolumes(page), { timeout: 120000 }).toEqual(before);
    const r = await page.evaluate(async () => {
        const uuLayer = APP.layers.get(bundledId('uup07'));
        const g = uuLayer.gradientTexture.image.data;
        // The save dialog counts an import's values once
        const { estimateSize } = await import('./src/project/RecipeSerializer.js');
        const { saveEntry } = await import('./src/project/DatasetEntries.js');
        const imp = projectManager.getAllDatasets().find((d) => d.name === 'Imported volume');
        const assets = Object.values(saveEntry(imp).assets).reduce((n, b) => n + b.byteLength, 0);
        const withIt = estimateSize(projectManager, false).bytes;
        projectManager.removeDataset(imp.id);
        return {
            ramp: [Array.from(g.slice(0, 4)), Array.from(g.slice(-4))],
            added: withIt - estimateSize(projectManager, false).bytes,
            expected: 0.6 * (512 + assets),
        };
    });
    expect(r.ramp).toEqual([
        [0, 255, 0, 255],
        [255, 0, 255, 255],
    ]);
    expect(Math.abs(r.added - r.expected)).toBeLessThanOrEqual(1);
});

/** The panel as the cascade leaves it for a 3-D variable over two days; stream it. */
async function streamVolume(page) {
    await page.evaluate(
        async ({ server, days, depths }) => {
            const { ERDDAPAdapter } = await import('./src/data/adapters/ERDDAPAdapter.js');
            const panel = APP.remoteDataPanel;
            panel._adapter = new ERDDAPAdapter();
            panel._selectedServer = server;
            panel._selectedDataset = { id: 'VOL', title: 'Test volume' };
            panel._selectedParameter = { id: 'thetao', longName: 'Temperature', units: 'degC' };
            panel._extents = {
                lat: { min: 44, max: 46 },
                lon: { min: 2, max: 5 },
                depth: { min: 0, max: 20 },
                time: { min: `${days[0]}T00:00:00Z`, max: `${days[1]}T00:00:00Z` },
            };
            panel._extentValues = { lat: { min: 44, max: 46 }, lon: { min: 2, max: 5 }, depth: { min: 0, max: 20 } };
            panel._strides = { lat: 1, lon: 1, depth: 1 };
            panel._canonicalInfo = {
                axes: { lat: { ascending: true }, lon: { ascending: true }, depth: { ascending: true, units: 'm' } },
            };
            panel._validateTimeRangeForStream = () => ({ ok: true });
            panel._resolveActualRange = () => ({ min: 10, max: 22 });
            panel._getDepthCoord = async () => depths;
            panel._resolveTimeFrameList = async () =>
                days.map((d) => ({ iso: `${d}T00:00:00Z`, ms: Date.parse(`${d}T00:00:00Z`) }));
            await panel._streamVolumeDataset();
        },
        { server: SERVER, days: DAYS, depths: DEPTHS }
    );
}

/** The streamed volume as drawn: its frames' values (first, then last). */
function readStream(page) {
    return page.evaluate(async () => {
        const ds = projectManager.getAllDatasets().find((d) => d.name === 'Test volume — Temperature');
        const layer = APP.layers.get(ds?.id);
        if (!(await layer?.ready)) return null;
        layer.setProgress(1);
        const last = Array.from(layer.planarTex.image.data);
        layer.setProgress(0);
        const first = Array.from(layer.planarTex.image.data);
        return {
            frames: layer.frameCount,
            dims: ds.dataMetadata.dimensions,
            levels: ds.dataMetadata.depthLevels,
            first,
            last,
        };
    });
}

test('a saved stream reads its volume again; a portable save carries it', async ({ page }) => {
    await streamVolume(page);
    expect(requests).toBe(2);
    const streamed = await readStream(page);
    expect(streamed).toMatchObject({ frames: 2, dims: { x: 4, y: 3, z: 3 }, levels: DEPTHS });
    // Rows from the north: frame 0 starts at lat 46 (row 2) and lon 2: (12 - 10) / 12, as a texel
    const texel = (t) => 0.001 + 0.999 * t;
    expect(streamed.first[0]).toBeCloseTo(texel(2 / 12), 6);
    expect(streamed.last[0]).toBeCloseTo(texel(6 / 12), 6);

    const light = await save(page, false);
    const stream = volumeEntries(light).entries['Test volume — Temperature'];
    expect(stream.assets).toBeUndefined();
    expect(stream.source.dataSource.request.times).toEqual(DAYS.map((d) => `${d}T00:00:00Z`));
    const before = requests;
    await reopen(page, light);
    await expect.poll(() => readStream(page), { timeout: 60000 }).toEqual(streamed);
    expect(requests).toBe(before + 2);

    const portable = await save(page, true);
    expect(Object.keys(volumeEntries(portable).entries['Test volume — Temperature'].assets).sort()).toEqual([
        'frame-0.bin',
        'frame-1.bin',
        'frames.json',
    ]);
    serverDown = true;
    await reopen(page, portable);
    await expect.poll(() => readStream(page), { timeout: 60000 }).toEqual(streamed);

    // Narrowing its time window in place: a saved project reads only the frames kept
    const times = await page.evaluate((day) => {
        const ds = projectManager.getAllDatasets().find((d) => d.name === 'Test volume — Temperature');
        APP.remoteDataPanel._applySubsetInPlace(ds, { timeRange: { start: day, end: day } });
        return ds.dataSource.request.times;
    }, DAYS[1]);
    expect(times).toEqual([`${DAYS[1]}T00:00:00Z`]);
});
