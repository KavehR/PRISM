/**
 * Tropical Signals stations are layers (D2): every shown station plays the
 * timeline's shown date — the period holding it (else the last one started,
 * else the first), its frame for the date; a selected station sets the
 * timeline to all its periods, a group to the span of its stations; columns
 * stand at the shared depth exaggeration (K07), their footprint one size on
 * screen for every station (Size on screen); the probe reads a station's
 * column before the volume around it; a project file brings stations back
 * by reference with their eye and control values (K04).
 */
import fs from 'node:fs';
import { unzipSync } from 'fflate';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { TS_HOST, periodValues, routeStations, stationFile } from '../helpers/ts-fixtures.mjs';

test.setTimeout(180000);

const DAY = 86400000;
const START = (k, i) => stationFile(k).periods[i].firstEpoch * 1000;

/** Frame f of period p of station k, as its column texture holds it. */
const frame = (k, p, f) => Array.from(periodValues(k, p).slice(f * 4, f * 4 + 4));

test.beforeEach(async ({ page }) => {
    await routeStations(page);
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof APP !== 'undefined' && APP.datasetEventRouter != null, null, {
        timeout: 60000,
    });
});

/** Stations a and c from the fake host, shown; their dataset ids. */
function addStations(page) {
    return page.evaluate(async (host) => {
        const { loadStation } = await import('./src/modules/tropical-signals/stations.js');
        const ids = {};
        for (const k of ['a', 'c']) {
            ids[k] = await loadStation(APP, `${k}_wc.json`, 'Testland', host);
            projectManager.getDataset(ids[k]).setVisible(true);
        }
        return ids;
    }, TS_HOST);
}

/** In the page: move the slider to each date; both columns' values there. */
function playAt(page, ids, dates) {
    return page.evaluate(
        ({ ids, dates }) => {
            const range = { ...APP.timelinePanel.timeRange };
            const values = (id) => Array.from(APP.layers.get(id).texture.image.data);
            const at = {};
            for (const [name, t] of Object.entries(dates)) {
                APP.timelineAnimator.setProgress((t - range.min) / (range.max - range.min));
                at[name] = { a: values(ids.a), c: values(ids.c) };
            }
            return { range, at };
        },
        { ids, dates }
    );
}

test('a selected station sets the timeline to its periods; every shown station plays that date', async ({ page }) => {
    const ids = await addStations(page);
    await page.evaluate((id) => projectManager.setActiveDataset(id), ids.c);
    const r = await playAt(page, ids, {
        janEnd: START('c', 0) + DAY,
        march: Date.UTC(2024, 2, 1),
        junEnd: START('c', 1) + DAY,
    });
    expect(r.range).toEqual({ min: START('c', 0), max: START('c', 1) + DAY });
    // Station a (July) has not started: its first frame; c in its winter period
    expect(r.at.janEnd).toEqual({ a: frame('a', 0, 0), c: frame('c', 0, 1) });
    // Between c's periods: the winter period's last frame
    expect(r.at.march).toEqual({ a: frame('a', 0, 0), c: frame('c', 0, 1) });
    expect(r.at.junEnd).toEqual({ a: frame('a', 0, 0), c: frame('c', 1, 1) });
});

test('a station whose file lists its periods out of order spans them all, listed by date', async ({ page }) => {
    const r = await page.evaluate(async (host) => {
        const { loadStation } = await import('./src/modules/tropical-signals/stations.js');
        const id = await loadStation(APP, 'd_wc.json', 'Testland', host);
        projectManager.setActiveDataset(id);
        const hierarchy = projectManager.getDataset(id).tsMetadata.hierarchy;
        return {
            range: { ...APP.timelinePanel.timeRange },
            periods: Object.values(hierarchy).map((p) => [p.label, p.layerIndex]),
        };
    }, TS_HOST);
    // Jan 2024 to the end of Jul 2024 (listed second, not last)
    expect(r.range).toEqual({ min: START('d', 0), max: START('d', 1) + DAY });
    // In date order, each with its place in the file
    expect(r.periods).toEqual([
        ['Jan 2024', 0],
        ['Jun 2024', 2],
        ['Jul 2024', 1],
    ]);
});

test('a station saved with its span cut at its last-listed period gets its whole span back', async ({ page }) => {
    const r = await page.evaluate(
        async ({ host, file }) => {
            const { Dataset } = await import('./src/project/Dataset.js');
            const { stationDataset } = await import('./src/modules/tropical-signals/stations.js');
            const options = stationDataset(file, 'd_wc.json', { basePath: host });
            // As a project saved before kept it: up to the last-listed period's end
            options.tsMetadata.timeRange = {
                min: file.periods[0].firstEpoch * 1000,
                max: file.periods[2].lastEpoch * 1000,
            };
            const ds = new Dataset(options);
            await APP.layers.create(ds).ready;
            const range = { ...ds.tsMetadata.timeRange };
            APP.layers.remove(ds.id);
            return range;
        },
        { host: TS_HOST, file: stationFile('d') }
    );
    expect(r).toEqual({ min: START('d', 0), max: START('d', 1) + DAY });
});

test('a group of stations sets the timeline to their span', async ({ page }) => {
    const ids = await addStations(page);
    await page.evaluate((ids) => projectManager.setActiveGroup('Testland', [ids.a, ids.c]), ids);
    const r = await playAt(page, ids, { julEnd: START('a', 0) + DAY });
    expect(r.range).toEqual({ min: START('c', 0), max: START('a', 0) + DAY });
    // After c's last period ends: its last frame
    expect(r.at.julEnd).toEqual({ a: frame('a', 0, 1), c: frame('c', 1, 1) });
});

test('columns stand at the shared depth exaggeration (K07)', async ({ page }) => {
    const ids = await addStations(page);
    const r = await page.evaluate(async (id) => {
        const { WORLD_Y_PER_METER } = await import('./src/utils/CoordinateTransforms.js');
        const mesh = APP.layers.get(id).mesh;
        const read = () => ({ height: mesh.scale.z / WORLD_Y_PER_METER, centre: mesh.position.y / WORLD_Y_PER_METER });
        const before = { exag: APP.elevationExaggerationDepth, ...read() };
        APP.setDepthExaggeration(500);
        return { before, after: read() };
    }, ids.c);
    // 20 m of water, sea level down, × the depth exaggeration (the page's default, 40)
    expect(r.before.exag).toBe(40);
    expect(r.before.height).toBeCloseTo(20 * 40, 3);
    expect(r.before.centre).toBeCloseTo(-10 * 40, 3);
    expect(r.after.height).toBeCloseTo(20 * 500, 3);
    expect(r.after.centre).toBeCloseTo(-10 * 500, 3);
});

test('columns keep their size on screen, one size for every station', async ({ page }) => {
    const ids = await addStations(page);
    const r = await page.evaluate(
        async ({ ids, host }) => {
            const THREE = await import('three');
            const { createBridgeForDataset, createMergedBridge } = await import('./src/ui/bridges/ControlBridges.js');
            const { loadStation } = await import('./src/modules/tropical-signals/stations.js');
            const cam = APP.camera;
            const canvas = APP.renderer.domElement;
            // Pixels across a station's footprint, seen from straight above at height h
            const across = (id, h) => {
                const mesh = APP.layers.get(id).mesh;
                const p = mesh.getWorldPosition(new THREE.Vector3());
                cam.up.set(0, 0, -1);
                cam.position.set(p.x, p.y + h, p.z);
                cam.lookAt(p);
                cam.updateMatrixWorld();
                APP.layers.tick();
                const w = mesh.scale.x;
                const a = p
                    .clone()
                    .setX(p.x - w / 2)
                    .project(cam);
                const b = p
                    .clone()
                    .setX(p.x + w / 2)
                    .project(cam);
                return ((b.x - a.x) / 2) * canvas.clientWidth;
            };
            const sizes = () =>
                projectManager
                    .getAllDatasets()
                    .filter((d) => d.dataSpec === 'ts-water-column')
                    .map((d) => [d.visualization.screenSize ?? 'default', APP.layers.get(d.id)._sizePx]);
            const start = { far: across(ids.c, 1), near: across(ids.c, 0.25), sizes: sizes() };
            createBridgeForDataset(APP, projectManager.getDataset(ids.a)).applyValue('ts_screen_size', 25);
            const set = { c: across(ids.c, 1), sizes: sizes() };
            // A station added later takes their size
            const b = await loadStation(APP, 'b_wc.json', 'Testland', host);
            const added = sizes();
            const group = [ids.a, ids.c, b].map((id) => projectManager.getDataset(id));
            createMergedBridge(APP, group).applyValue('ts_screen_size', 40);
            return { start, set, added, grouped: sizes() };
        },
        { ids, host: TS_HOST }
    );
    // 10 px across, near or far
    expect(r.start.far).toBeCloseTo(10, 3);
    expect(r.start.near).toBeCloseTo(10, 3);
    expect(r.start.sizes).toEqual([
        ['default', 10],
        ['default', 10],
    ]);
    // One station's slider sets every station
    expect(r.set.c).toBeCloseTo(25, 3);
    expect(r.set.sizes).toEqual([
        [25, 25],
        [25, 25],
    ]);
    expect(r.added).toEqual([
        [25, 25],
        [25, 25],
        [25, 25],
    ]);
    expect(r.grouped).toEqual([
        [40, 40],
        [40, 40],
        [40, 40],
    ]);
});

test('the probe reads a station column before the volume around it', async ({ page }) => {
    const ids = await addStations(page);
    const r = await page.evaluate(async (id) => {
        const THREE = await import('three');
        const { Dataset, DataSpec } = await import('./src/project/Dataset.js');
        // A volume holding station c's column (11°E 44°N), 100 m above sea level down to 1 km
        const volume = new Dataset({
            name: 'volume around the station',
            dataSpec: DataSpec.VOLUMETRIC_3D,
            dataMetadata: {
                dimensions: { x: 2, y: 2, z: 2 },
                bounds: { lon: [10.5, 11.5], lat: [43.5, 44.5], depth: [100, -1000] },
                valueRange: { min: 0, max: 1 },
                unit: 'x',
            },
            visualization: { thresholdMin: 0, thresholdMax: 1 },
            localData: { frames: [{ data: new Float32Array(8).fill(0.5) }] },
        });
        await APP.layers.create(volume).ready;
        projectManager.addDataset(volume);
        APP.viewportManager.setViewportFromGeo(9, 13, 42, 46);
        // The layers take the view now (stations a and c apart: their columns are 10 px wide)
        APP.viewportManager.onViewportChanged?.();
        // Straight down the column's axis, from above the volume
        const { top } = APP.layers.get(id).columnEnds();
        const panel = APP.dataAnalysisPanel;
        panel._raycaster.set(top.clone().add(new THREE.Vector3(0, 1, 0)), new THREE.Vector3(0, -1, 0));
        const volumeHit = !!APP.layers.get(volume.id).sampleAt(panel._raycaster);
        const hit = panel._raycastProbeLayers(APP);
        return {
            volumeHit,
            dataset: hit?.datasetId,
            type: hit?.dataType,
            norms: [...new Set(hit?.samples.map((s) => s.norm))],
        };
    }, ids.c);
    expect(r.volumeHit).toBe(true);
    expect(r.dataset).toBe(ids.c);
    expect(r.type).toBe('TS Water Column');
    // Its four depths, top down, at the shown frame
    expect(r.norms).toEqual(frame('c', 0, 0));
});

async function save(page) {
    const download = page.waitForEvent('download');
    await page.evaluate(() => {
        window.showSaveFilePicker = undefined;
        return projectManager.saveProject('stations', { portable: false });
    });
    return fs.readFileSync(await (await download).path());
}

async function reopen(page, buffer) {
    await page.evaluate(() => {
        projectManager.newProject();
        projectManager.isDirty = false;
    });
    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.press('Control+o');
    await (await chooser).setFiles({ name: 'stations.prism', mimeType: 'application/zip', buffer });
}

/** Each station as drawn: its file, eye, opacity, depth blending and periods. */
function readStations(page) {
    return page.evaluate(async () => {
        const THREE = await import('three');
        const out = {};
        for (const ds of projectManager.getAllDatasets()) {
            if (ds.dataSpec !== 'ts-water-column') continue;
            const layer = APP.layers.get(ds.id);
            if (!(await layer?.ready)) return null;
            out[ds.name] = {
                file: ds.dataSource.jsonFile,
                visible: ds.visualization.visible,
                shown: layer.mesh.visible,
                opacity: layer.mesh.material.uniforms.opacity.value,
                blend: layer.texture.minFilter === THREE.LinearFilter ? 'linear' : 'nearest',
                size: layer._sizePx,
                periods: Object.keys(ds.tsMetadata.hierarchy),
            };
        }
        return out;
    });
}

test('a project file brings the stations back by reference, with their eye and settings', async ({ page }) => {
    const ids = await addStations(page);
    await page.evaluate(async (ids) => {
        const { createBridgeForDataset } = await import('./src/ui/bridges/ControlBridges.js');
        const bridge = createBridgeForDataset(APP, projectManager.getDataset(ids.a));
        bridge.applyValue('ts_opacity', 0.6);
        bridge.applyValue('ts_render_mode', 'linear');
        bridge.applyValue('ts_screen_size', 40);
        projectManager.getDataset(ids.c).setVisible(false);
    }, ids);
    const before = await readStations(page);
    expect(before['Station a']).toMatchObject({ visible: true, opacity: 0.6, blend: 'linear', size: 40 });
    expect(before['Station c']).toMatchObject({ visible: false, shown: false, size: 40, periods: ['P1', 'P2'] });

    const file = await save(page);
    const manifest = JSON.parse(new TextDecoder().decode(unzipSync(new Uint8Array(file))['manifest.json']));
    const entries = manifest.entries.filter((e) => e.type === 'ts-water-column');
    expect(entries.map((e) => [e.name, e.assets])).toEqual([
        ['Station a', undefined],
        ['Station c', undefined],
    ]);
    expect(manifest.recipes.map((step) => step.step)).not.toContain('bundle.tropicalSignals');

    await reopen(page, file);
    await expect.poll(() => readStations(page), { timeout: 60000 }).toEqual(before);
});
