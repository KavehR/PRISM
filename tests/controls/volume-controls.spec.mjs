/**
 * Test: Volume dataset schema-driven controls.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { activateDataset, getVisibleFolders, getControlLabelsInFolder } from '../helpers/app-helpers.mjs';

test.describe('Volume Controls', () => {
    test.beforeEach(async ({ prismPage: page }) => {
        await activateDataset(page, 'volumeDatasetId');
        await page.waitForTimeout(800);
    });

    test('Rendering and Appearance folders appear', async ({ prismPage: page }) => {
        const folders = await getVisibleFolders(page);
        expect(folders).toContain('Rendering');
        expect(folders).toContain('Appearance');
    });

    test('all 9 volume rendering controls present', async ({ prismPage: page }) => {
        const ctrls = await getControlLabelsInFolder(page, 'Rendering');
        const expected = [
            'Render Mode',
            'Interpolation',
            'Threshold Min',
            'Threshold Max',
            'Threshold to Material',
            'Opacity',
            'Ray Steps',
            'Lighting',
            'Trilinear Filtering',
        ];
        for (const e of expected) {
            expect(ctrls, `missing control: ${e}`).toContain(e);
        }
    });

    test('no old hard-coded folders', async ({ prismPage: page }) => {
        const folders = await getVisibleFolders(page);
        expect(folders).not.toContain('Volume');
        expect(folders).not.toContain('DEM Elevation');
    });

    test('global folders remain intact', async ({ prismPage: page }) => {
        const folders = await getVisibleFolders(page);
        for (const g of ['View', 'Projection', 'Geographic Clipping']) {
            expect(folders).toContain(g);
        }
    });
});
