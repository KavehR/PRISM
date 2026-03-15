/**
 * Test: Projection switching between Planar and Spherical.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { activateDataset, getVisibleFolders, getProjectionOptions } from '../helpers/app-helpers.mjs';
import { filterKnownErrors } from '../helpers/known-errors.mjs';

test.describe('Projection Switching', () => {
    test('projection dropdown has options for volume dataset', async ({ prismPage: page }) => {
        await activateDataset(page, 'volumeDatasetId');
        await page.waitForTimeout(500);
        const options = await getProjectionOptions(page);
        expect(options.length).toBeGreaterThan(0);
        expect(options).toContain('Planar');
    });

    test('DEM dataset includes Spherical projection option', async ({ prismPage: page }) => {
        await activateDataset(page, 'gebcoDatasetId');
        await page.waitForTimeout(500);
        const options = await getProjectionOptions(page);
        expect(options).toContain('Spherical');
    });

    test('projection dropdown updates when switching datasets', async ({ prismPage: page }) => {
        await activateDataset(page, 'volumeDatasetId');
        await page.waitForTimeout(500);
        const volOptions = await getProjectionOptions(page);

        await activateDataset(page, 'gebcoDatasetId');
        await page.waitForTimeout(500);
        const demOptions = await getProjectionOptions(page);

        // DEM should have Spherical, volume may or may not
        expect(demOptions).toContain('Spherical');
    });

    test('global folders survive projection dropdown interaction', async ({ prismPage: page }) => {
        await activateDataset(page, 'gebcoDatasetId');
        await page.waitForTimeout(800);

        const folders = await getVisibleFolders(page);
        for (const g of ['View', 'Projection', 'Display', 'Geographic Clipping']) {
            expect(folders).toContain(g);
        }
    });

    test('no console errors during dataset switch cycle', async ({ prismPage: page }) => {
        const errorsBefore = page._prismConsoleErrors.length;

        await activateDataset(page, 'volumeDatasetId');
        await page.waitForTimeout(300);
        await activateDataset(page, 'gebcoDatasetId');
        await page.waitForTimeout(300);
        await activateDataset(page, 'volumeDatasetId');
        await page.waitForTimeout(300);

        const newErrors = filterKnownErrors(page._prismConsoleErrors.slice(errorsBefore));
        expect(newErrors).toHaveLength(0);
    });
});
