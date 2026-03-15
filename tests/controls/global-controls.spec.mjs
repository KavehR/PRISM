/**
 * Test: Global controls are always present regardless of dataset.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { getVisibleFolders, getControlLabelsInFolder } from '../helpers/app-helpers.mjs';

test.describe('Global Controls', () => {
    test('all global folders present on load', async ({ prismPage: page }) => {
        const folders = await getVisibleFolders(page);
        for (const f of ['View', 'Projection', 'Display', 'Geographic Clipping', 'Lasso Tool', 'Data Info']) {
            expect(folders, `folder "${f}" should be visible`).toContain(f);
        }
    });

    test('old hard-coded Volume and DEM Elevation folders absent', async ({ prismPage: page }) => {
        const folders = await getVisibleFolders(page);
        expect(folders).not.toContain('Volume');
        expect(folders).not.toContain('DEM Elevation');
    });

    test('View folder has Camera and Orthographic', async ({ prismPage: page }) => {
        const ctrls = await getControlLabelsInFolder(page, 'View');
        expect(ctrls).toContain('Camera');
        expect(ctrls).toContain('Orthographic');
    });

    test('Projection folder has 3 controls', async ({ prismPage: page }) => {
        const ctrls = await getControlLabelsInFolder(page, 'Projection');
        expect(ctrls).toContain('Projection');
        expect(ctrls).toContain('Data Resolution');
        expect(ctrls).toContain('Sphere Detail');
    });

    test('Display folder has Show Volume and Show Coastlines', async ({ prismPage: page }) => {
        const ctrls = await getControlLabelsInFolder(page, 'Display');
        expect(ctrls).toContain('Show Volume');
        expect(ctrls).toContain('Show Coastlines');
    });
});
