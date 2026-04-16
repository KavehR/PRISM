/**
 * Smoke test: app loads without import errors, key state exists.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { filterKnownErrors } from '../helpers/known-errors.mjs';

test.describe('App Loads', () => {
    test('no import or module errors', async ({ prismPage: page }) => {
        const importErrors = filterKnownErrors(page._prismConsoleErrors).filter((e) =>
            /import|module|SyntaxError|Unexpected/.test(e)
        );
        expect(importErrors).toHaveLength(0);
    });

    test('APP.controlFactory exists', async ({ prismPage: page }) => {
        const exists = await page.evaluate(() => APP.controlFactory != null);
        expect(exists).toBe(true);
    });

    test('APP.erddapPanel exists', async ({ prismPage: page }) => {
        const exists = await page.evaluate(() => APP.erddapPanel != null);
        expect(exists).toBe(true);
    });

    test('all 6 datasets registered', async ({ prismPage: page }) => {
        const info = await page.evaluate(() => ({
            volume: !!projectManager.volumeDatasetId,
            tracking: !!projectManager.trackingDatasetId,
            gebco: !!projectManager.gebcoDatasetId,
            vgg: !!projectManager.vggDatasetId,
            coast: !!projectManager.coastlineDatasetId,
            coastHD: !!APP.coastlineHDDatasetId,
        }));
        expect(info.volume).toBe(true);
        expect(info.tracking).toBe(true);
        expect(info.gebco).toBe(true);
        expect(info.vgg).toBe(true);
        expect(info.coast).toBe(true);
        expect(info.coastHD).toBe(true);
    });

    test('projectManager accessible via window', async ({ prismPage: page }) => {
        // Wait for ALL TS stations to finish loading (not just the first one)
        await page.waitForFunction(() => APP._tsLoadComplete === true, {
            timeout: 60000,
        });
        const count = await page.evaluate(() => projectManager.getAllDatasets().length);
        expect(count).toBeGreaterThanOrEqual(11); // 6 base + S-111 + S-102 + S-104 + up to 10 TS stations (network-dependent)
    });
});
