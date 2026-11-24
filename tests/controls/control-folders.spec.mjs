/**
 * The control panel's folders from the manifest (src/app/ControlFolders.js,
 * step 5 piece 2), in the app: a spin-off's manifest keeps the folders its
 * author kept and hides the controls left out of a dataset; a saved view in
 * Spherical opens in Spherical (boot manifest and project file), the
 * Projection dropdown saying so.
 */
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { getControlLabelsInFolder, getVisibleFolders } from '../helpers/app-helpers.mjs';

test.setTimeout(180000);

const bundleEntry = (key, name) =>
    JSON.parse(fs.readFileSync(new URL(`../../data/bundles/${key}.json`, import.meta.url))).entries.find(
        (e) => e.name === name
    );

/** A spin-off's boot: the coastline overview and GEBCO as its own entries, a spherical view without the camera */
const SPINOFF_BOOT = {
    format: 'prism-boot/v1',
    modes: {
        minimal: {
            label: 'Probe spin-off',
            entries: [
                { ...bundleEntry('coastlines', 'Coastlines'), id: 'probe-coast' },
                { ...bundleEntry('gebco', 'GEBCO_2026'), id: 'probe-gebco' },
            ],
            view: { currentProjection: 'spherical' },
            select: 'probe-gebco',
            spinoff: {
                sections: { globalSettings: true },
                exclusions: { 'probe-gebco': { groups: ['Elevation'], controls: ['opacity'], clip: ['top'] } },
            },
        },
    },
};

/** The projection as the app draws it and as the dropdown shows it */
const projection = (page) =>
    page.evaluate(() => ({
        mode: APP.currentProjection,
        dropdown: APP.controlPanel.controls.get('Projection').element.value,
        grid: APP._gridFloor.visible,
    }));

/** The Projection dropdown changed as the user does */
const chooseProjection = (page, label) =>
    page.evaluate((value) => {
        const select = APP.controlPanel.controls.get('Projection').element;
        select.value = value;
        select.dispatchEvent(new Event('change'));
    }, label);

/** Whether each clipping row shows */
const clipRows = (page) =>
    page.evaluate(() =>
        Object.fromEntries(
            ['West (°)', 'Top Depth (km)'].map((label) => [
                label,
                APP.controlPanel.controls.get(label).element.closest('.prism-control-row').style.display !== 'none',
            ])
        )
    );

test("a spin-off manifest: the author's folders, a spherical view, the controls left out hidden", async ({ page }) => {
    await page.route('**/data/autoload.json', (route) => route.fulfill({ json: SPINOFF_BOOT }));
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () =>
            typeof APP !== 'undefined' &&
            !!APP.datasetEventRouter &&
            projectManager.activeDatasetId === 'probe-gebco' &&
            !document.querySelector('.prism-splash'),
        null,
        { timeout: 120000 }
    );

    // No camera kept: no View; no Lasso Tool or Data Info in a spin-off; Elevation left out
    const folders = await getVisibleFolders(page);
    for (const f of ['Projection', 'Geographic Clipping', 'Rendering', 'Appearance']) expect(folders).toContain(f);
    for (const f of ['View', 'Lasso Tool', 'Data Info', 'Elevation']) expect(folders).not.toContain(f);
    const rendering = await getControlLabelsInFolder(page, 'Rendering');
    expect(rendering).toContain('Shading');
    expect(rendering).not.toContain('Opacity');
    expect(await clipRows(page)).toEqual({ 'West (°)': true, 'Top Depth (km)': false });
    expect(await projection(page)).toEqual({ mode: 'spherical', dropdown: 'Spherical', grid: false });

    // A dataset without left-out controls: every row back
    await page.evaluate(() => projectManager.setActiveDataset('probe-coast'));
    expect(await clipRows(page)).toEqual({ 'West (°)': true, 'Top Depth (km)': true });
});

test('a project saved in Spherical opens in Spherical', async ({ page }) => {
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () =>
            typeof APP !== 'undefined' &&
            !!APP.terrainDem?.() &&
            !!APP.datasetEventRouter &&
            !document.querySelector('.prism-splash'),
        null,
        { timeout: 120000 }
    );
    await chooseProjection(page, 'Spherical');
    expect(await projection(page)).toEqual({ mode: 'spherical', dropdown: 'Spherical', grid: false });

    const download = page.waitForEvent('download');
    await page.evaluate(() => {
        window.showSaveFilePicker = undefined;
        return projectManager.saveProject('globe', { portable: false });
    });
    const file = fs.readFileSync(await (await download).path());

    await page.evaluate(() => {
        projectManager.newProject();
        projectManager.isDirty = false;
    });
    await chooseProjection(page, 'Planar');
    expect(await projection(page)).toEqual({ mode: 'planar', dropdown: 'Planar', grid: true });

    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.press('Control+o');
    await (await chooser).setFiles({ name: 'globe.prism', mimeType: 'application/zip', buffer: file });
    // Its datasets back, the projection as saved
    await expect
        .poll(() => page.evaluate(() => projectManager.getAllDatasets().length), { timeout: 60000 })
        .toBeGreaterThan(0);
    await expect
        .poll(() => projection(page), { timeout: 30000 })
        .toEqual({
            mode: 'spherical',
            dropdown: 'Spherical',
            grid: false,
        });
});
