/**
 * Test: DEM dataset (GEBCO/VGG) schema-driven controls.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { activateDataset, getVisibleFolders, getControlLabelsInFolder } from '../helpers/app-helpers.mjs';

test.describe('DEM Controls', () => {
    test('GEBCO shows Rendering, DEM Elevation, Appearance', async ({ prismPage: page }) => {
        await activateDataset(page, 'gebcoDatasetId');
        await page.waitForTimeout(800);

        const folders = await getVisibleFolders(page);
        expect(folders).toContain('Rendering');
        expect(folders).toContain('DEM Elevation');
        expect(folders).toContain('Appearance');
    });

    test('GEBCO Rendering has shading, material and light controls', async ({ prismPage: page }) => {
        await activateDataset(page, 'gebcoDatasetId');
        await page.waitForTimeout(800);

        const ctrls = await getControlLabelsInFolder(page, 'Rendering');
        expect(ctrls).toContain('Render Mode');
        expect(ctrls).toContain('Shading');
        expect(ctrls).toContain('Opacity');
        expect(ctrls).toContain('Ambient');
        expect(ctrls).toContain('Diffuse');
        expect(ctrls).toContain('Ambient Occlusion');
        expect(ctrls).toContain('Light Azimuth');
        expect(ctrls).toContain('Light Elevation');
        // Should NOT have volume controls
        expect(ctrls).not.toContain('Threshold Min');
        expect(ctrls).not.toContain('Ray Steps');
    });

    test('DEM Elevation has Exaggeration slider', async ({ prismPage: page }) => {
        await activateDataset(page, 'gebcoDatasetId');
        await page.waitForTimeout(800);

        const ctrls = await getControlLabelsInFolder(page, 'DEM Elevation');
        expect(ctrls).toContain('Exaggeration');
    });

    test('VGG switch rebuilds same DEM controls', async ({ prismPage: page }) => {
        await activateDataset(page, 'vggDatasetId');
        await page.waitForTimeout(800);

        const folders = await getVisibleFolders(page);
        expect(folders).toContain('Rendering');
        expect(folders).toContain('DEM Elevation');
        expect(folders).toContain('Appearance');
    });
});
