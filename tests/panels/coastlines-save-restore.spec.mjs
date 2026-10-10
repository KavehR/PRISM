/**
 * Coastlines as layers (S4c): the world overview and the HD pyramid are each
 * a dataset whose layer the Outliner removes for good; a project file brings
 * both back by reference with their opacity and eye; after New Project an
 * example's coastlines step brings HD back too.
 */
import fs from 'node:fs';
import { unzipSync } from 'fflate';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { installBundledIds } from '../helpers/bundled.mjs';

test.setTimeout(180000);

test.beforeEach(async ({ page }) => {
    await installBundledIds(page);
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () => typeof APP !== 'undefined' && APP.datasetEventRouter != null && bundledId('coastlinesHD') != null,
        null,
        { timeout: 60000 }
    );
});

/** The coastline datasets as drawn: source, eye, opacity, renderer kind. */
function readCoastlines(page) {
    return page.evaluate(async () => {
        const out = [];
        for (const ds of projectManager.getAllDatasets()) {
            if (ds.dataSpec !== 'coastlines') continue;
            const layer = APP.layers.get(ds.id);
            await layer?.ready;
            out.push({
                name: ds.name,
                path: ds.dataSource.path,
                visible: ds.visualization.visible,
                opacity: ds.visualization.opacity,
                drawn: layer?.renderer?.opacity,
                tiled: layer?.tiled,
            });
        }
        return out.sort((a, b) => a.name.localeCompare(b.name));
    });
}

test('a project file brings both coastline datasets back by reference', async ({ page }) => {
    await page.evaluate(async () => {
        const { createBridgeForDataset } = await import('./src/ui/bridges/ControlBridges.js');
        const coast = projectManager.getDataset(bundledId('coastlines'));
        const hd = projectManager.getDataset(bundledId('coastlinesHD'));
        coast.setVisible(true);
        hd.setVisible(true);
        createBridgeForDataset(APP, coast).applyValue('opacity', 0.5);
        createBridgeForDataset(APP, hd).applyValue('opacity', 0.6);
    });
    const before = await readCoastlines(page);
    expect(before).toEqual([
        {
            name: 'Coastlines',
            path: 'data/coastlines.json',
            visible: true,
            opacity: 0.5,
            drawn: 0.5,
            tiled: false,
        },
        {
            name: 'Coastlines HD',
            path: 'data/CoastlinesHD/tiles',
            visible: true,
            opacity: 0.6,
            drawn: 0.6,
            tiled: true,
        },
    ]);

    const download = page.waitForEvent('download');
    await page.evaluate(() => {
        window.showSaveFilePicker = undefined;
        return projectManager.saveProject('coastlines', { portable: false });
    });
    const file = fs.readFileSync(await (await download).path());
    const manifest = JSON.parse(new TextDecoder().decode(unzipSync(new Uint8Array(file))['manifest.json']));
    expect(manifest.entries.filter((e) => e.type === 'coastlines').map((e) => e.assets)).toEqual([
        undefined,
        undefined,
    ]);
    // GEBCO saves itself too; no bundle step brings coastlines back twice
    expect(manifest.entries.filter((e) => e.type === 'dem').map((e) => e.name)).toEqual(['GEBCO_2024']);
    expect(manifest.recipes.map((s) => s.step)).not.toContain('bundle.gebco');
    expect(manifest.recipes.map((s) => s.step)).not.toContain('bundle.coastlinesGebco');

    await page.evaluate(() => {
        projectManager.newProject();
        projectManager.isDirty = false;
    });
    expect(await readCoastlines(page)).toEqual([]);
    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.press('Control+o');
    await (await chooser).setFiles({ name: 'coastlines.prism', mimeType: 'application/zip', buffer: file });
    await expect.poll(() => readCoastlines(page), { timeout: 60000 }).toEqual(before);
});

test('after New Project, an example brings the HD coastlines back too', async ({ page }) => {
    const r = await page.evaluate(async () => {
        projectManager.newProject();
        projectManager.isDirty = false;
        const layersAfterNew = [...APP.layers.keys()].length;
        await APP.bundles.step('coastlinesGebco');
        return { layersAfterNew };
    });
    expect(r.layersAfterNew).toBe(0);
    expect(await readCoastlines(page)).toEqual([
        { name: 'Coastlines', path: 'data/coastlines.json', visible: true, opacity: 0.8, drawn: 0.8, tiled: false },
        {
            name: 'Coastlines HD',
            path: 'data/CoastlinesHD/tiles',
            visible: false,
            opacity: 0.9,
            drawn: 0.9,
            tiled: true,
        },
    ]);
});

test('removing a coastline dataset frees its layer', async ({ page }) => {
    const r = await page.evaluate(() => {
        const id = bundledId('coastlinesHD');
        const root = APP.layers.get(id).root;
        projectManager.removeDataset(id);
        return { layer: APP.layers.has(id), inScene: !!root.parent };
    });
    expect(r).toEqual({ layer: false, inScene: false });
});
