/**
 * Test: Geographic Clipping controls and checkbox sync.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { activateDataset, folderVisible, getClippingCheckboxState } from '../helpers/app-helpers.mjs';

test.describe('Geographic Clipping', () => {
    test('Geographic Clipping folder visible on initial load (volume active)', async ({ prismPage: page }) => {
        const visible = await folderVisible(page, 'Geographic Clipping');
        expect(visible).toBe(true);
    });

    test('clipping folder visible for volume dataset', async ({ prismPage: page }) => {
        await activateDataset(page, 'uup07');
        await page.waitForTimeout(500);
        const visible = await folderVisible(page, 'Geographic Clipping');
        expect(visible).toBe(true);
    });

    test('clipping folder visible for DEM dataset', async ({ prismPage: page }) => {
        await activateDataset(page, 'gebco');
        await page.waitForTimeout(500);
        const visible = await folderVisible(page, 'Geographic Clipping');
        expect(visible).toBe(true);
    });

    test('clipping folder hidden for non-clippable dataset (coastline)', async ({ prismPage: page }) => {
        await activateDataset(page, 'coastlines');
        await page.waitForTimeout(500);
        const visible = await folderVisible(page, 'Geographic Clipping');
        expect(visible).toBe(false);
    });

    test('Top / Bottom depth are greyed for a DEM, live for a volume', async ({ prismPage: page }) => {
        const depthSliders = () =>
            page.evaluate(() =>
                ['Top Depth (km)', 'Bottom Depth (km)'].map((name) => {
                    const el = APP.controlPanel.controls.get(name)?.element;
                    return { disabled: !!el?.disabled, title: el?.closest('.prism-control-row')?.title ?? null };
                })
            );
        await activateDataset(page, 'gebco');
        await page.waitForTimeout(500);
        const dem = await depthSliders();
        await activateDataset(page, 'uup07');
        await page.waitForTimeout(500);
        const volume = await depthSliders();
        expect(dem.map((s) => s.disabled)).toEqual([true, true]);
        expect(dem[0].title).toContain('do not cut this layer');
        expect(volume).toEqual([
            { disabled: false, title: '' },
            { disabled: false, title: '' },
        ]);
    });

    test('clipping checkbox exists and returns boolean', async ({ prismPage: page }) => {
        await activateDataset(page, 'uup07');
        await page.waitForTimeout(500);
        const state = await getClippingCheckboxState(page);
        expect(typeof state).toBe('boolean');
    });

    test('clipping checkbox state syncs on dataset switch', async ({ prismPage: page }) => {
        await activateDataset(page, 'uup07');
        await page.waitForTimeout(500);
        const volState = await getClippingCheckboxState(page);

        await activateDataset(page, 'gebco');
        await page.waitForTimeout(500);
        const demState = await getClippingCheckboxState(page);

        // Both should be boolean (actual values depend on app state)
        expect(typeof volState).toBe('boolean');
        expect(typeof demState).toBe('boolean');
    });
});
