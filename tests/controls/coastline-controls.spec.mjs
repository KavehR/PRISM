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

    test('Coastlines HD opacity slider drives the tile renderer only', async ({ prismPage: page }) => {
        const r = await page.evaluate(async () => {
            const hd = APP.layers.get(APP.coastlineHDDatasetId).renderer;
            const base = APP.layers.get(projectManager.coastlineDatasetId).renderer;
            projectManager.setActiveDataset(APP.coastlineHDDatasetId);
            await new Promise((res) => setTimeout(res, 300));
            const rows = APP.controlPanel.datasetContentElement.querySelectorAll('.prism-control-row');
            const row = [...rows].find(
                (el) => el.querySelector('.prism-control-label')?.textContent.trim() === 'Opacity'
            );
            const slider = row.querySelector('input.prism-slider');
            const baseBefore = base.opacity;
            slider.value = '0.3';
            slider.dispatchEvent(new Event('input', { bubbles: true }));
            return { hd: hd.opacity, base: base.opacity, baseBefore };
        });
        expect(r.hd).toBeCloseTo(0.3, 5);
        expect(r.base).toBe(r.baseBefore);
    });
});
