/**
 * DEMs save themselves (K04): a project file keeps each DEM by reference to
 * its pyramid, with its look, opacity, eye, ramp and own clipping box, and
 * the shared box in its view; reopened, every DEM comes back once with its
 * own layer, the controls' values and its clipping.
 */
import fs from 'node:fs';
import { unzipSync } from 'fflate';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { installBundledIds } from '../helpers/bundled.mjs';
import { DEM_DATASETS, routeDems } from '../helpers/dem-fixtures.mjs';

test.setTimeout(180000);

const RAMP = [
    { position: 0, color: '#112233' },
    { position: 1, color: '#ddeeff' },
];
// The shared clipping box and GEBCO's own (degrees)
const BOX = { west: -10, east: 30, south: 30, north: 50 };
const GEBCO_BOX = { west: 0, east: 20, south: 35, north: 45 };

/** The DEM datasets as drawn: source, eye, opacity, shading, sampling, ramp, clipping (dataset and layer). */
function readDems(page) {
    return page.evaluate(async () => {
        const out = [];
        for (const ds of projectManager.getAllDatasets()) {
            if (ds.dataSpec !== 'dem') continue;
            const layer = APP.layers.get(ds.id);
            await layer?.ready;
            const r = layer?.renderer;
            out.push({
                name: ds.name,
                metadataPath: ds.dataSource.metadataPath,
                visible: ds.visualization.visible,
                opacity: r?.settings.opacity,
                shading: r?.settings.shadingModel,
                sampling: r?.settings.samplingMode,
                ramp: r?.gradientStops.map((s) => `${s.position}:${s.color}`).join(' '),
                clipping: ds.clipping,
                clip: layer?._clip ?? null,
            });
        }
        return out.sort((a, b) => a.name.localeCompare(b.name));
    });
}

test('a project file brings every DEM back with its look, eye, ramp and clipping', async ({ page }) => {
    await routeDems(page);
    await installBundledIds(page);
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof APP !== 'undefined' && !!APP.terrainDem?.(), null, { timeout: 60000 });

    await page.evaluate(
        async ({ options, ramp, box, gebcoBox }) => {
            const { Dataset } = await import('./src/project/Dataset.js');
            const { createBridgeForDataset } = await import('./src/ui/bridges/ControlBridges.js');
            const gebco = projectManager.getDataset(bundledId('gebco'));
            const bridge = createBridgeForDataset(APP, gebco);
            bridge.applyValue('shading_model', 'phong');
            bridge.applyValue('sampling_mode', '1');
            bridge.applyValue('opacity', 0.55);
            APP.layers.get(gebco.id).gradient.setGradientStops(ramp);

            const other = new Dataset(structuredClone(options));
            APP.layers.create(other);
            projectManager.addDataset(other);
            createBridgeForDataset(APP, other).applyValue('opacity', 0.7);
            other.setVisible(false);

            // The shared clipping box; GEBCO its own
            const cm = APP.clippingManager;
            cm.setBox(box);
            cm.setDatasetSyncEnabled(gebco.id, false);
            Object.assign(gebco.clipping.geo, gebcoBox);
            cm.updateUniforms();
        },
        { options: DEM_DATASETS.dem.b, ramp: RAMP, box: BOX, gebcoBox: GEBCO_BOX }
    );
    const before = await readDems(page);
    expect(before.find((d) => d.name === 'GEBCO_2026')).toMatchObject({
        visible: true,
        opacity: 0.55,
        shading: 2,
        sampling: 1,
        ramp: '0:#112233 1:#ddeeff',
        clipping: { geo: GEBCO_BOX, allSync: false },
        clip: GEBCO_BOX,
    });
    expect(before.find((d) => d.name === 'DEM b').clip).toEqual(BOX);

    const download = page.waitForEvent('download');
    await page.evaluate(() => {
        window.showSaveFilePicker = undefined;
        return projectManager.saveProject('dems', { portable: false });
    });
    const file = fs.readFileSync(await (await download).path());
    const manifest = JSON.parse(new TextDecoder().decode(unzipSync(new Uint8Array(file))['manifest.json']));
    expect(manifest.entries.filter((e) => e.type === 'dem').map((e) => [e.name, e.assets])).toEqual([
        ['GEBCO_2026', undefined],
        ['DEM b', undefined],
    ]);
    expect(manifest.recipes.map((s) => s.step)).not.toContain('bundle.gebco');
    expect(manifest.view.clipping).toEqual(BOX);

    await page.evaluate(() => {
        projectManager.newProject();
        projectManager.isDirty = false;
        // The box must come back from the file
        APP.clippingManager.setBox({ west: -180, east: 180, south: -90, north: 90 });
    });
    expect(await readDems(page)).toEqual([]);
    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.press('Control+o');
    await (await chooser).setFiles({ name: 'dems.prism', mimeType: 'application/zip', buffer: file });
    await expect.poll(() => readDems(page), { timeout: 60000 }).toEqual(before);
    expect(await page.evaluate(() => APP.clippingManager.box())).toEqual(BOX);
    // The bundled GEBCO is known again: a bundle step does not add a second one
    const gebcos = await page.evaluate(() => {
        APP.bundles.step('gebco');
        return projectManager.getAllDatasets().filter((d) => d.name === 'GEBCO_2026').length;
    });
    expect(gebcos).toBe(1);
});
