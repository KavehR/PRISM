/**
 * Test: Rapid dataset switching stability.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { activateDataset, getVisibleFolders } from '../helpers/app-helpers.mjs';
import { filterKnownErrors } from '../helpers/known-errors.mjs';

test.describe('Rapid Switching', () => {
    test('no errors during rapid dataset switching', async ({ prismPage: page }) => {
        const errorsBefore = page._prismConsoleErrors.length;

        const datasets = [
            'volumeDatasetId',
            'gebcoDatasetId',
            'vggDatasetId',
            'coastlineDatasetId',
            'trackingDatasetId',
            'volumeDatasetId',
            'gebcoDatasetId',
            'coastlineDatasetId',
            'trackingDatasetId',
            'vggDatasetId',
        ];

        for (const id of datasets) {
            await activateDataset(page, id);
            await page.waitForTimeout(150);
        }
        await page.waitForTimeout(500);

        const newErrors = filterKnownErrors(page._prismConsoleErrors.slice(errorsBefore));
        expect(newErrors).toHaveLength(0);
    });

    test('global controls intact after rapid switching', async ({ prismPage: page }) => {
        const datasets = [
            'volumeDatasetId',
            'gebcoDatasetId',
            'coastlineDatasetId',
            'trackingDatasetId',
            'vggDatasetId',
        ];
        for (const id of datasets) {
            await activateDataset(page, id);
            await page.waitForTimeout(100);
        }
        await page.waitForTimeout(300);

        const folders = await getVisibleFolders(page);
        for (const g of ['View', 'Projection', 'Geographic Clipping']) {
            expect(folders).toContain(g);
        }
    });

    test('final controls match last dataset', async ({ prismPage: page }) => {
        await activateDataset(page, 'vggDatasetId');
        await page.waitForTimeout(800);
        const folders = await getVisibleFolders(page);
        expect(folders).toContain('DEM Elevation');

        await activateDataset(page, 'volumeDatasetId');
        await page.waitForTimeout(800);
        const folders2 = await getVisibleFolders(page);
        expect(folders2).not.toContain('DEM Elevation');
        expect(folders2).toContain('Rendering');
    });
});
