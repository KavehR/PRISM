/**
 * K04 / F13 for the OGC layers: a saved project brings WMS, WFS, WCS and SOS
 * layers back with the user's control values and visibility (they used to
 * reload as datasets without a layer); files saved before entries existed
 * bring them back too.
 */
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { OGC_DATASETS, routeOgc } from '../helpers/ogc-fixtures.mjs';

test.setTimeout(180000);

test.beforeEach(async ({ page }) => {
    await routeOgc(page);
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    // Boot under a loaded suite can exceed 30 s.
    await page.waitForFunction(() => typeof APP !== 'undefined' && APP.datasetEventRouter != null, null, {
        timeout: 60000,
    });
});

/** Import the four OGC layers, set non-default controls, save; returns the file. */
async function saveProject(page) {
    await page.evaluate(async (all) => {
        const { Dataset } = await import('./src/project/Dataset.js');
        const { eventBus } = await import('./src/utils/EventBus.js');
        const { RemoteDataEvents } = await import('./src/ui/panels/RemoteDataPanel.js');
        const { createBridgeForDataset } = await import('./src/ui/bridges/ControlBridges.js');
        const add = (options) => {
            const dataset = new Dataset(structuredClone(options));
            eventBus.emit(RemoteDataEvents.DATASET_IMPORTED, { dataset, schema: null });
            projectManager.addDataset(dataset);
            return createBridgeForDataset(APP, dataset);
        };
        add(all.wms.b).applyValue('opacity', 0.5);
        const wfs = add(all.wfs.a);
        wfs.applyValue('wfs_color', 0x33cc66);
        wfs.applyValue('wfs_point_size', 12);
        add(all.wcs.a).applyValue('relief', 'depth');
        add(all.sos.b).applyValue('sos_point_size', 20);
        [...projectManager.datasets.values()].find((d) => d.dataSpec === 'sos').setVisible(false);
    }, OGC_DATASETS);
    const download = page.waitForEvent('download');
    await page.evaluate(() => {
        window.showSaveFilePicker = undefined;
        return projectManager.saveProject('k04-ogc');
    });
    return fs.readFileSync(await (await download).path());
}

/** New Project, then File > Open the given bytes. */
async function reopen(page, buffer) {
    await page.evaluate(() => {
        projectManager.newProject();
        projectManager.isDirty = false;
    });
    expect(await page.evaluate(() => APP.layers.size)).toBe(0);
    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.press('Control+o');
    await (await chooser).setFiles({ name: 'k04-ogc.prism', mimeType: 'application/zip', buffer });
    // The four OGC layers (the boot's coastlines and GEBCO come back too)
    const ogcLayers = () =>
        page.evaluate(
            () =>
                [...APP.layers.keys()].filter(
                    (id) => !['coastlines', 'dem'].includes(projectManager.getDataset(id)?.dataSpec)
                ).length
        );
    await expect.poll(ogcLayers, { timeout: 60000 }).toBe(4);
}

/** Restored values, read from the live layers. */
function readBack(page) {
    return page.evaluate(async () => {
        const byType = (t) => [...projectManager.datasets.values()].find((d) => d.dataSpec === t);
        const layer = (t) => APP.layers.get(byType(t).id);
        // WCS coverages are 2-D fields
        const wcs = layer('2d-field');
        // WFS feature types are vector features
        const wfs = layer('vector-features');
        await new Promise((resolve) => {
            const t0 = performance.now();
            const tick = () =>
                (wcs.tiles.length && wfs.style) || performance.now() - t0 > 30000 ? resolve() : setTimeout(tick, 100);
            tick();
        });
        return {
            names: ['wms', 'vector-features', '2d-field', 'sos'].map((t) => byType(t).name),
            wmsOpacity: layer('wms').renderer.planarMaterial.opacity,
            wfs: [wfs.style?.color, wfs.style?.pointSize],
            wcsRelief: [
                byType('2d-field').fieldMetadata.relief,
                wcs.tiles[0]?.surface.planarMaterial.uniforms.valueSign.value,
            ],
            sos: [layer('sos').renderer.pointSize, byType('sos').visualization.visible],
            sosShown: layer('sos').renderer._group.visible,
        };
    });
}

const EXPECTED = {
    names: ['WMS b', 'WFS a', 'WCS a', 'SOS b'],
    wmsOpacity: 0.5,
    wfs: [0x33cc66, 12],
    wcsRelief: ['depth', -1],
    sos: [20, false],
    sosShown: false,
};

test('a saved project brings OGC layers back with their control values', async ({ page }) => {
    const buffer = await saveProject(page);
    await reopen(page, buffer);
    const r = await readBack(page);
    expect(r).toEqual(EXPECTED);
});

test('a project saved before entries existed brings its OGC layers back', async ({ page }) => {
    const saved = await saveProject(page);
    // The same file as an older PRISM wrote it: datasets, no entries.
    const older = await page.evaluate(async (bytes) => {
        const { readZip, createZip } = await import('./src/project/ZipContainer.js');
        const { manifest, assets } = readZip(new Uint8Array(bytes));
        delete manifest.entries;
        return Array.from(createZip(manifest, assets));
    }, Array.from(saved));
    await reopen(page, Buffer.from(older));
    const r = await readBack(page);
    expect(r).toEqual(EXPECTED);
});
