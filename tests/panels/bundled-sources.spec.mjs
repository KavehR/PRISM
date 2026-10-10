/**
 * The app keeps no ids for its bundled data (D2): the boot selection, the
 * bundle steps and Mantle Dynamics find GEBCO, UU-P07 and the Yelkouan
 * tracks by their source — also once a project file has brought them back.
 */
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { installBundledIds } from '../helpers/bundled.mjs';

test.setTimeout(240000);

test.beforeEach(async ({ page }) => {
    await installBundledIds(page);
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    // Boot ends with the splash gone
    await page.waitForFunction(
        () => typeof APP !== 'undefined' && APP.datasetEventRouter != null && !document.querySelector('.prism-splash'),
        null,
        { timeout: 60000 }
    );
});

test('no id slots; the boot selects GEBCO by its file', async ({ page }) => {
    const r = await page.evaluate(() => ({
        slots: ['volumeDatasetId', 'coastlineDatasetId', 'gebcoDatasetId', 'vggDatasetId', 'trackingDatasetId'].filter(
            (k) => k in projectManager
        ),
        appSlots: [
            'coastlineHDDatasetId',
            '_medseaDatasetId',
            '_medseaDailyDatasetId',
            '_medseaDailySalDatasetId',
            '_nasaBlueMarbleDatasetId',
        ].filter((k) => k in APP),
        gebcoSelected: !!bundledId('gebco') && projectManager.activeDatasetId === bundledId('gebco'),
    }));
    expect(r).toEqual({ slots: [], appSlots: [], gebcoSelected: true });
});

test('after a reopen the bundle steps add nothing twice; Mantle Dynamics stays on UU-P07', async ({ page }) => {
    await page.evaluate(async () => {
        await APP.bundles.step('volume');
        await APP.bundles.step('tracking');
    });
    const downloaded = page.waitForEvent('download');
    await page.evaluate(() => {
        window.showSaveFilePicker = undefined;
        return projectManager.saveProject('bundled');
    });
    const buffer = fs.readFileSync(await (await downloaded).path());

    await page.evaluate(() => {
        projectManager.newProject();
        projectManager.isDirty = false;
    });
    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.press('Control+o');
    await (await chooser).setFiles({ name: 'bundled.prism', mimeType: 'application/zip', buffer });
    await expect
        .poll(() => page.evaluate(() => !!bundledId('uup07') && !!bundledId('yelkouan')), { timeout: 120000 })
        .toBe(true);

    const r = await page.evaluate(async () => {
        await APP.bundles.step('volume');
        await APP.bundles.step('tracking');
        const count = (name) => projectManager.getAllDatasets().filter((d) => d.name === name).length;
        const mantle = () => document.getElementById('mantle-dynamics-toggle')?.style.display ?? 'none';
        projectManager.setActiveDataset(bundledId('uup07'));
        const onUu = mantle();
        projectManager.setActiveDataset(bundledId('gebco'));
        return {
            uu: count('UU-P07 - Mantle Temperature Anomalies'),
            yelkouan: count('Yelkouan Tracking'),
            onUu,
            onGebco: mantle(),
        };
    });
    expect(r).toEqual({ uu: 1, yelkouan: 1, onUu: 'flex', onGebco: 'none' });
});
