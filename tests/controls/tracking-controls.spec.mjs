/**
 * Test: Tracking data schema-driven controls.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { activateDataset, getVisibleFolders, getControlLabelsInFolder } from '../helpers/app-helpers.mjs';

test.describe('Tracking Controls', () => {
    test.beforeEach(async ({ prismPage: page }) => {
        await activateDataset(page, 'trackingDatasetId');
        await page.waitForTimeout(800);
    });

    test('Rendering and Timeline folders appear', async ({ prismPage: page }) => {
        const folders = await getVisibleFolders(page);
        expect(folders).toContain('Rendering');
        expect(folders).toContain('Timeline');
    });

    test('Rendering has Render Mode + Opacity', async ({ prismPage: page }) => {
        const ctrls = await getControlLabelsInFolder(page, 'Rendering');
        expect(ctrls).toContain('Render Mode');
        expect(ctrls).toContain('Opacity');
    });

    test('Timeline has time range controls', async ({ prismPage: page }) => {
        const ctrls = await getControlLabelsInFolder(page, 'Timeline');
        expect(ctrls.length).toBeGreaterThan(0);
    });

    test('no DEM or Appearance folders', async ({ prismPage: page }) => {
        const folders = await getVisibleFolders(page);
        expect(folders).not.toContain('DEM Elevation');
        expect(folders).not.toContain('Appearance');
    });
});
