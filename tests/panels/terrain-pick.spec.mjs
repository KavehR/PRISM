/**
 * Picking the reference terrain (H06): the Outliner offers "Use as reference
 * terrain" on elevation DEMs only (not on SWOT VGGA, a gravity gradient); the
 * pick moves the role, and a project file brings it back.
 */
import fs from 'node:fs';
import { unzipSync } from 'fflate';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { installBundledIds } from '../helpers/bundled.mjs';
import { DEM_DATASETS, routeDems } from '../helpers/dem-fixtures.mjs';

// 2.4 min alone; past 3 min with three heavy tests at once.
test.setTimeout(420000);

const POLL = { timeout: 60000 };

/** Right-click a dataset's Outliner node; the menu's rows {label, enabled}. */
async function menuOf(page, datasetId) {
    const title = await page.evaluate(async (id) => {
        const node = APP.outlinerPanel.fancytree.getNodeByKey(id);
        await node.makeVisible();
        return node.title;
    }, datasetId);
    await page.locator('#outliner-tree').getByText(title, { exact: true }).click({ button: 'right' });
    const rows = page.locator('.prism-context-menu .prism-ctx-item');
    return rows.evaluateAll((els) =>
        els.map((el) => ({
            label: el.querySelector('.prism-ctx-label').textContent,
            enabled: !el.classList.contains('disabled'),
        }))
    );
}

const terrainRow = (rows) => rows.find((r) => /reference terrain/i.test(r.label)) ?? null;

test('the Outliner picks the reference terrain; a project file keeps it', async ({ page }) => {
    await routeDems(page);
    await installBundledIds(page);
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof APP !== 'undefined' && !!APP.bundles && !!APP.terrainDem?.(), null, {
        timeout: 60000,
    });
    const ids = await page.evaluate(async (options) => {
        await APP.bundles.step('vggDem');
        const { Dataset } = await import('./src/project/Dataset.js');
        const high = new Dataset(structuredClone(options));
        APP.layers.create(high);
        projectManager.addDataset(high);
        return { gebco: bundledId('gebco'), vgg: bundledId('vgg'), high: high.id };
    }, DEM_DATASETS.dem.a);
    const read = (id) => page.evaluate((id) => APP.layers.get(id)?.isElevation ?? null, id);
    await expect.poll(() => read(ids.high), POLL).toBe(true);
    await expect.poll(() => read(ids.vgg), POLL).toBe(false);
    expect(await page.evaluate(() => APP.layers.terrain.datasetId)).toBe(ids.gebco);

    // VGGA: no terrain row; the other elevation DEM: one, and it moves the role
    expect(terrainRow(await menuOf(page, ids.vgg))).toBeNull();
    await page.keyboard.press('Escape');
    expect(terrainRow(await menuOf(page, ids.high))).toEqual({ label: 'Use as reference terrain', enabled: true });
    await page.locator('.prism-context-menu .prism-ctx-item', { hasText: 'Use as reference terrain' }).click();
    expect(await page.evaluate(() => APP.layers.terrain.datasetId)).toBe(ids.high);
    expect(terrainRow(await menuOf(page, ids.high))).toEqual({ label: 'Reference terrain', enabled: false });
    await page.keyboard.press('Escape');

    // Saved with the project, back on reopening (else GEBCO, the first DEM, would hold it)
    const download = page.waitForEvent('download');
    await page.evaluate(() => {
        window.showSaveFilePicker = undefined;
        return projectManager.saveProject('terrain', { portable: false });
    });
    const file = fs.readFileSync(await (await download).path());
    const manifest = JSON.parse(new TextDecoder().decode(unzipSync(new Uint8Array(file))['manifest.json']));
    expect(manifest.extensions.terrain).toBe(ids.high);

    await page.evaluate(() => {
        projectManager.newProject();
        projectManager.isDirty = false;
    });
    expect(await page.evaluate(() => APP.layers.terrain.datasetId)).toBeNull();
    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.press('Control+o');
    await (await chooser).setFiles({ name: 'terrain.prism', mimeType: 'application/zip', buffer: file });
    await expect.poll(() => page.evaluate(() => APP.layers.terrain.datasetId), POLL).toBe(ids.high);
});
