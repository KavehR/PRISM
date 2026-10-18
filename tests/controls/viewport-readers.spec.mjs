/**
 * F02 regression: layers and panels read the viewport from
 * APP.viewportManager (APP.sourceRegion has not existed in prism-app since
 * the ViewportManager extraction).
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test.describe('Viewport readers (F02)', () => {
    test('TS station follows the viewport on pan', async ({ prismPage: page }) => {
        test.setTimeout(120000);
        await page.waitForFunction(() => APP._tsLoadComplete === true, null, { timeout: 90000 });
        // The first station (La Spezia)'s column
        const stationX = () =>
            page.evaluate(() => {
                const ds = projectManager.getAllDatasets().find((d) => d.dataSpec === 'ts-water-column');
                return APP.layers.get(ds.id).mesh.position.x;
            });
        const before = await page.evaluate(() => {
            document.activeElement?.blur();
            APP.viewportManager.setViewportFromGeo(0, 40, 25, 50);
            const ds = projectManager.getAllDatasets().find((d) => d.dataSpec === 'ts-water-column');
            ds.setVisible(true);
            return { x: APP.layers.get(ds.id).mesh.position.x, offsetX: APP.viewportManager.sourceRegion.offsetX };
        });

        // Pan east with the keyboard, as a user would.
        await page.keyboard.down('ArrowRight');
        await expect
            .poll(() => page.evaluate(() => APP.viewportManager.sourceRegion.offsetX), { timeout: 15000 })
            .toBeGreaterThan(before.offsetX + 1);
        await page.keyboard.up('ArrowRight');

        await expect.poll(async () => Math.abs((await stationX()) - before.x), { timeout: 5000 }).toBeGreaterThan(1e-3);
    });

    test('a spin-off keeps the current view', async ({ prismPage: page }) => {
        const r = await page.evaluate(async () => {
            const { spinoffManifest } = await import('./src/app/Manifest.js');
            const vm = APP.viewportManager;
            vm.setViewportFromGeo(0, 40, 25, 50);
            const { manifest } = spinoffManifest(APP, APP.spinoffPanel.getSpinoffConfig());
            return { viewport: manifest.view.viewport, range: vm.getEffectiveLatLonRange() };
        });
        expect(r.viewport).toEqual(r.range);
        // The regional view, not the world
        expect(r.viewport.lonMax - r.viewport.lonMin).toBeLessThan(90);
    });
});
