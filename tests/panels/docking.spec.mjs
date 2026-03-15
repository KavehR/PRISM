/**
 * Test: DockManager panel registration and docking behavior.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test.describe('Docking System', () => {
    test('DockManager exists and is initialized', async ({ prismPage: page }) => {
        const exists = await page.evaluate(() => {
            return typeof APP.dockManager !== 'undefined' && APP.dockManager !== null;
        });
        expect(exists).toBe(true);
    });

    test('ControlPanel is registered with DockManager', async ({ prismPage: page }) => {
        const registered = await page.evaluate(() => {
            const dm = APP.dockManager;
            if (!dm || !dm.panels) return false;
            return dm.panels.has(APP.controlPanel?.panelId);
        });
        expect(registered).toBe(true);
    });

    test('OutlinerPanel is registered with DockManager', async ({ prismPage: page }) => {
        const registered = await page.evaluate(() => {
            const dm = APP.dockManager;
            if (!dm || !dm.panels) return false;
            return dm.panels.has(APP.outlinerPanel?.panelId);
        });
        expect(registered).toBe(true);
    });

    test('ERDDAP panel is registered with DockManager', async ({ prismPage: page }) => {
        const registered = await page.evaluate(() => {
            const dm = APP.dockManager;
            if (!dm || !dm.panels) return false;
            return dm.panels.has(APP.erddapPanel?.panelId);
        });
        expect(registered).toBe(true);
    });

    test('ControlPanel is docked right by default', async ({ prismPage: page }) => {
        const edge = await page.evaluate(() => {
            const dm = APP.dockManager;
            if (!dm || !dm.panels) return null;
            const entry = dm.panels.get(APP.controlPanel?.panelId);
            return entry ? entry.edge : null;
        });
        expect(edge).toBe('right');
    });

    test('canvas-container adjusts for docked panels', async ({ prismPage: page }) => {
        const canvasRight = await page.evaluate(() => {
            const cc = document.getElementById('canvas-container');
            return parseInt(cc.style.right) || 0;
        });
        // ControlPanel is docked right, so canvas-container.right should be > 0
        expect(canvasRight).toBeGreaterThan(0);
    });
});
