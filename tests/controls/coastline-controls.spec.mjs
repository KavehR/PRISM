/**
 * Test: Coastline dataset schema-driven controls.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import {
    activateDataset,
    getVisibleFolders,
    getControlLabelsInFolder,
    folderVisible,
} from '../helpers/app-helpers.mjs';

test.describe('Coastline Controls', () => {
    test.beforeEach(async ({ prismPage: page }) => {
        await activateDataset(page, 'coastlineDatasetId');
        await page.waitForTimeout(800);
    });

    test('Rendering folder with only Opacity', async ({ prismPage: page }) => {
        const ctrls = await getControlLabelsInFolder(page, 'Rendering');
        expect(ctrls).toHaveLength(1);
        expect(ctrls[0]).toBe('Opacity');
    });

    test('no DEM or Appearance folders', async ({ prismPage: page }) => {
        const folders = await getVisibleFolders(page);
        expect(folders).toContain('Elevation');
        expect(folders).not.toContain('Appearance');
    });

    test('Lasso Tool hidden for coastlines', async ({ prismPage: page }) => {
        const visible = await folderVisible(page, 'Lasso Tool');
        expect(visible).toBe(false);
    });
});
