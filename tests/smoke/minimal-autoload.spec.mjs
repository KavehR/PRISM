/**
 * Smoke test: `?autoload=minimal` mode still surfaces every renderer it
 * boots in the Outliner. Previously GEBCO's Dataset entry was created
 * only inside the `if (AUTOLOAD_MODE === 'full')` branch, so minimal-mode
 * boots rendered the GEBCO tiles but left projectManager.gebcoDatasetId
 * null — the dataset couldn't be selected or toggled via the Outliner.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const MINIMAL_URL = `${APP_BASE}/prism-app.html?autoload=minimal`;

test('minimal mode: GEBCO registered in projectManager + present in Outliner', async ({ page }) => {
    await page.goto(MINIMAL_URL, { waitUntil: 'domcontentloaded' });

    // Wait for the renderer + Dataset registration to complete. Minimal mode
    // only boots volume + coastlines + GEBCO, so we don't wait on tracking
    // or IHO.
    await page.waitForFunction(
        () => typeof APP !== 'undefined' && APP.controlPanel != null && projectManager.gebcoDatasetId != null,
        { timeout: 30000 }
    );
    // Its layer comes once autoload has settled
    await page.waitForFunction(() => !!APP.terrainDem?.(), null, { timeout: 60000 });

    const info = await page.evaluate(() => {
        const ds = projectManager.getDataset(projectManager.gebcoDatasetId);
        return {
            idSet: !!projectManager.gebcoDatasetId,
            name: ds?.name,
            visible: ds?.visualization?.visible,
            rendererExists: !!APP.terrainDem(),
        };
    });
    expect(info.idSet).toBe(true);
    expect(info.name).toBe('GEBCO_2024');
    expect(info.visible).toBe(true);
    expect(info.rendererExists).toBe(true);
});

test('minimal mode: VGG + Yelkouan stay unregistered until Examples → All hydrates them', async ({ page }) => {
    await page.goto(MINIMAL_URL, { waitUntil: 'domcontentloaded' });

    await page.waitForFunction(
        () => typeof APP !== 'undefined' && APP.controlPanel != null && projectManager.gebcoDatasetId != null,
        { timeout: 30000 }
    );

    // Minimal mode should NOT surface datasets whose renderers aren't loaded.
    // Registering them blind would leave the Outliner with entries the eye
    // toggle couldn't act on.
    const info = await page.evaluate(() => ({
        vgg: !!projectManager.vggDatasetId,
        tracking: !!projectManager.trackingDatasetId,
    }));
    expect(info.vgg).toBe(false);
    expect(info.tracking).toBe(false);
});
