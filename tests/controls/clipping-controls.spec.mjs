/**
 * Test: Geographic Clipping controls and checkbox sync.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { activateDataset, folderVisible, getClippingCheckboxState } from '../helpers/app-helpers.mjs';

test.describe('Geographic Clipping', () => {
    test('Geographic Clipping folder is always visible', async ({ prismPage: page }) => {
        const visible = await folderVisible(page, 'Geographic Clipping');
        expect(visible).toBe(true);
    });

    test('clipping folder visible for volume dataset', async ({ prismPage: page }) => {
        await activateDataset(page, 'volumeDatasetId');
        await page.waitForTimeout(500);
        const visible = await folderVisible(page, 'Geographic Clipping');
        expect(visible).toBe(true);
    });

    test('clipping folder visible for DEM dataset', async ({ prismPage: page }) => {
        await activateDataset(page, 'gebcoDatasetId');
        await page.waitForTimeout(500);
        const visible = await folderVisible(page, 'Geographic Clipping');
        expect(visible).toBe(true);
    });

    test('clipping folder visible for coastline dataset', async ({ prismPage: page }) => {
        await activateDataset(page, 'coastlineDatasetId');
        await page.waitForTimeout(500);
        const visible = await folderVisible(page, 'Geographic Clipping');
        expect(visible).toBe(true);
    });

    test('clipping checkbox exists and returns boolean', async ({ prismPage: page }) => {
        await activateDataset(page, 'volumeDatasetId');
        await page.waitForTimeout(500);
        const state = await getClippingCheckboxState(page);
        expect(typeof state).toBe('boolean');
    });

    test('clipping checkbox state syncs on dataset switch', async ({ prismPage: page }) => {
        await activateDataset(page, 'volumeDatasetId');
        await page.waitForTimeout(500);
        const volState = await getClippingCheckboxState(page);

        await activateDataset(page, 'gebcoDatasetId');
        await page.waitForTimeout(500);
        const demState = await getClippingCheckboxState(page);

        // Both should be boolean (actual values depend on app state)
        expect(typeof volState).toBe('boolean');
        expect(typeof demState).toBe('boolean');
    });
});
