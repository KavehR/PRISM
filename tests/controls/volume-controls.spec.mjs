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

    test('Rendering folder excludes Threshold trio (relocated to Data Analysis per R5)', async ({
        prismPage: page,
    }) => {
        const ctrls = await getControlLabelsInFolder(page, 'Rendering');
        const expectedPresent = ['Render Mode', 'Interpolation', 'Opacity', 'Ray Steps', 'Lighting'];
        for (const e of expectedPresent) {
            expect(ctrls, `missing control: ${e}`).toContain(e);
        }
        const expectedAbsent = ['Threshold Min', 'Threshold Max', 'Threshold to Material'];
        for (const e of expectedAbsent) {
            expect(ctrls, `Threshold control should have moved out of Rendering: ${e}`).not.toContain(e);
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
