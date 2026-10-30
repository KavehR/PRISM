/**
 * Test: DockManager panel registration and docking behavior.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { startupOver } from '../helpers/app-helpers.mjs';

/** A window's header dragged to (x, y) and dropped there; what `during` saw just before the drop */
async function drag(page, id, x, y, during) {
    const header = await page.locator(`#${id} > div`).first().boundingBox();
    await page.mouse.move(header.x + header.width / 2, header.y + header.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 20 });
    const seen = during && (await during());
    await page.mouse.up();
    return seen;
}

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

    test('a window dragged out of a bottom dock floats with its own height limits, no dock target on the way', async ({
        prismPage: page,
    }) => {
        // The splash gone: the mouse reaches the windows
        await startupOver(page);
        // Import Data (its own cap: 70% of the screen height) dropped on the bottom edge: docked there, its dock height (400 px) its minimum
        const own = await page.evaluate(() => {
            APP.dataImportPanel.show();
            const { minHeight, maxHeight } = APP.dataImportPanel.panelElement.style;
            return [minHeight, maxHeight];
        });
        expect(own).toEqual(['', '70vh']);
        await drag(page, 'data-import-panel', 640, 712);
        expect(await page.evaluate(() => APP.dockManager.getDockedEdge(APP.dataImportPanel))).toBe('bottom');

        // Dragged to the middle: the small thumbnail, no target shown; dropped, it floats at its own height
        const during = await drag(page, 'data-import-panel', 640, 250, () =>
            page.evaluate(() => ({
                height: document.getElementById('data-import-panel').getBoundingClientRect().height,
                target: APP.dockManager.previewOverlay.style.display !== 'none',
            }))
        );
        expect(during.height).toBeLessThan(150);
        expect(during.target).toBe(false);
        const after = await page.evaluate(() => {
            const el = APP.dataImportPanel.panelElement;
            return {
                edge: APP.dockManager.getDockedEdge(APP.dataImportPanel),
                limits: [el.style.minHeight, el.style.maxHeight],
                height: el.getBoundingClientRect().height,
            };
        });
        expect(after.edge).toBeNull();
        expect(after.limits).toEqual(own);
        expect(after.height).toBeLessThan(400);
    });
});
