/**
 * F05 regression: a saved DEM opacity is replayed into the DEM renderer
 * when the project is reopened (.prism hydration rule: UI and renderers
 * must match the saved state).
 */
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { installBundledIds } from '../helpers/bundled.mjs';

test('DEM opacity survives save and reopen', async ({ page }) => {
    test.setTimeout(120000);
    await installBundledIds(page);
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () => typeof APP !== 'undefined' && APP.controlPanel != null && !!APP.terrainDem?.(),
        null,
        { timeout: 30000 }
    );

    // Save with opacity 0.4 (anchor-download path, no native picker).
    const downloaded = page.waitForEvent('download');
    await page.evaluate(() => {
        projectManager.getDataset(bundledId('gebco')).updateVisualization({ opacity: 0.4 });
        APP.terrainDem().setOpacity(0.4);
        window.showSaveFilePicker = undefined;
        return projectManager.saveProject('f05-dem-opacity');
    });
    const buffer = fs.readFileSync(await (await downloaded).path());

    // Back to the default so only the reopen can bring 0.4 back.
    await page.evaluate(() => {
        projectManager.getDataset(bundledId('gebco')).visualization.opacity = 1;
        APP.terrainDem().setOpacity(1);
        projectManager.isDirty = false;
    });

    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.press('Control+o');
    await (await chooser).setFiles({ name: 'f05-dem-opacity.prism', mimeType: 'application/zip', buffer });

    await expect.poll(() => page.evaluate(() => APP.terrainDem()?.settings.opacity), { timeout: 60000 }).toBe(0.4);
});
