/**
 * Test: Global controls are always present regardless of dataset.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { activateDataset, getVisibleFolders, getControlLabelsInFolder, startupOver } from '../helpers/app-helpers.mjs';

test.describe('Global Controls', () => {
    test('all global folders present on load', async ({ prismPage: page }) => {
        // Lasso Tool shows for a volume: UU-P07 selected once start-up's own selection is made
        await startupOver(page);
        await activateDataset(page, 'uup07');
        const folders = await getVisibleFolders(page);
        for (const f of ['View', 'Projection', 'Geographic Clipping', 'Lasso Tool', 'Data Info']) {
            expect(folders, `folder "${f}" should be visible`).toContain(f);
        }
    });

    test('old hard-coded Volume folder absent, Elevation present', async ({ prismPage: page }) => {
        // The boot's selection comes once it has loaded its list (data/autoload.json)
        test.setTimeout(180000);
        await page.waitForFunction(() => !document.querySelector('.prism-splash'), null, { timeout: 120000 });
        const folders = await getVisibleFolders(page);
        expect(folders).not.toContain('Volume');
        expect(folders).toContain('Elevation');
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

    test('Display folder removed — visibility controlled via Outliner', async ({ prismPage: page }) => {
        const folders = await getVisibleFolders(page);
        expect(folders).not.toContain('Display');
    });
});
