/**
 * The windows (DockManager + DockablePanelMixin): where a drag offers a dock,
 * the dashed outline and the exact landing, which window is in front,
 * minimize to a tab, maximize over the 3-D view, what a layout saves, Reset
 * Layout.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { activateDataset, startupOver } from '../helpers/app-helpers.mjs';

/** A window's box on the page */
const box = (page, name) =>
    page.evaluate((n) => {
        const { left, top, width, height } = APP[n].panelElement.getBoundingClientRect();
        return { left, top, width, height };
    }, name);

/** The 3-D view's box */
const view = (page) =>
    page.evaluate(() => {
        const { left, top, width, height } = APP.dockManager.container.getBoundingClientRect();
        return { left, top, width, height };
    });

/** The window's title bar, its middle (whole pixels, as mouse events report them) */
const titlePoint = (page, name) =>
    page.evaluate((n) => {
        const r = APP[n].headerElement.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    }, name);

/** A window dragged by its title bar to (x, y) and dropped; what `during` saw before the drop */
async function drag(page, name, x, y, during) {
    const grab = await titlePoint(page, name);
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 20 });
    const seen = during && (await during());
    await page.mouse.up();
    return { grab, seen };
}

test.describe('Windows', () => {
    test.beforeEach(async ({ prismPage: page }) => {
        // The splash gone: the mouse reaches the windows
        await startupOver(page);
    });

    test('the mouse alone offers a dock: 24 px from a page edge, along a docked window; over one it floats', async ({
        prismPage: page,
    }) => {
        const z = await page.evaluate(() => {
            APP.timelinePanel.hide();
            APP.gradientManager.hide();
            const dm = APP.dockManager;
            const occ = dm._getOccupied();
            const zone = (x, y) => {
                const found = dm.getDockZone(x, y);
                return found && [found.edge, found.behind];
            };
            const x = Math.round((occ.left + innerWidth - occ.right) / 2);
            const y = Math.round(innerHeight / 2);
            return {
                docks: [occ.left > 0, occ.right > 0],
                left: [zone(24, y), zone(25, y)],
                right: [zone(innerWidth - 24, y), zone(innerWidth - 25, y)],
                top: [zone(x, occ.top + 24), zone(x, occ.top + 25)],
                bottom: [zone(x, innerHeight - occ.bottom - 24), zone(x, innerHeight - occ.bottom - 25)],
                besideLeft: [zone(occ.left + 24, y), zone(occ.left + 25, y)],
                besideRight: [zone(innerWidth - occ.right - 24, y), zone(innerWidth - occ.right - 25, y)],
                overDocked: [zone(Math.round(occ.left / 2), y), zone(innerWidth - Math.round(occ.right / 2), y)],
                free: zone(x, y),
            };
        });
        expect(z.docks).toEqual([true, true]);
        expect(z.left).toEqual([['left', true], null]);
        expect(z.right).toEqual([['right', true], null]);
        expect(z.top).toEqual([['top', true], null]);
        expect(z.bottom).toEqual([['bottom', true], null]);
        expect(z.besideLeft).toEqual([['left', false], null]);
        expect(z.besideRight).toEqual([['right', false], null]);
        expect(z.overDocked).toEqual([null, null]);
        expect(z.free).toBeNull();
    });

    test('a floating drop lands on its dashed outline, at its exact size, the title bar under the mouse', async ({
        prismPage: page,
    }) => {
        // Remote Data: 620 px tall on a 720 px screen, moved it stays so
        await page.evaluate(() => APP.remoteDataPanel.show());
        const before = await box(page, 'remoteDataPanel');
        expect(before.height).toBeGreaterThan(720 * 0.4);

        const { grab, seen } = await drag(page, 'remoteDataPanel', 700, 300, () =>
            page.evaluate(() => {
                const dm = APP.dockManager;
                const outline = dm.floatOutline.getBoundingClientRect();
                return {
                    outline: { left: outline.left, top: outline.top, width: outline.width, height: outline.height },
                    shown: dm.floatOutline.style.display,
                    dockTarget: dm.previewOverlay.style.display !== 'none',
                    thumb: APP.remoteDataPanel.panelElement.getBoundingClientRect().height,
                };
            })
        );
        const after = await box(page, 'remoteDataPanel');
        expect(seen.shown).toBe('block');
        expect(seen.dockTarget).toBe(false);
        expect(seen.thumb).toBeLessThan(150);
        expect(after).toEqual(seen.outline);
        expect([after.width, after.height]).toEqual([before.width, before.height]);
        expect(Math.round(after.left + (grab.x - before.left))).toBe(700);
        expect(Math.round(after.top + (grab.y - before.top))).toBe(300);
        expect(
            await page.evaluate(() => {
                const dm = APP.dockManager;
                return [dm.floatOutline.style.display, dm.getDockedEdge(APP.remoteDataPanel)];
            })
        ).toEqual(['none', null]);
    });

    test('a dock zone shows the dock target instead of the outline', async ({ prismPage: page }) => {
        await page.evaluate(() => APP.remoteDataPanel.show());
        const { seen } = await drag(page, 'remoteDataPanel', 10, 300, () =>
            page.evaluate(() => {
                const dm = APP.dockManager;
                return [dm.previewOverlay.style.display, dm.floatOutline.style.display];
            })
        );
        expect(seen).toEqual(['block', 'none']);
        expect(await page.evaluate(() => APP.dockManager.getDockedEdge(APP.remoteDataPanel))).toBe('left');
    });

    test('a window dropped over a docked one floats over it', async ({ prismPage: page }) => {
        await page.evaluate(() => APP.remoteDataPanel.show());
        await drag(page, 'remoteDataPanel', 150, 300);
        const r = await page.evaluate(() => ({
            edge: APP.dockManager.getDockedEdge(APP.remoteDataPanel),
            over: +APP.remoteDataPanel.panelElement.style.zIndex > +APP.outlinerPanel.panelElement.style.zIndex,
        }));
        expect(r).toEqual({ edge: null, over: true });
    });

    test('Esc cancels a drag: a floating window where it was, a docked one back in its dock', async ({
        prismPage: page,
    }) => {
        await page.evaluate(() => APP.remoteDataPanel.show());
        const before = await box(page, 'remoteDataPanel');
        const grab = await titlePoint(page, 'remoteDataPanel');
        await page.mouse.move(grab.x, grab.y);
        await page.mouse.down();
        await page.mouse.move(700, 300, { steps: 10 });
        await page.keyboard.press('Escape');
        await page.mouse.up();
        expect(await box(page, 'remoteDataPanel')).toEqual(before);

        const viewBefore = await view(page);
        const title = await titlePoint(page, 'outlinerPanel');
        await page.mouse.move(title.x, title.y);
        await page.mouse.down();
        await page.mouse.move(700, 300, { steps: 10 });
        await page.keyboard.press('Escape');
        await page.mouse.up();
        expect(await page.evaluate(() => APP.dockManager.getDockedEdge(APP.outlinerPanel))).toBe('left');
        expect(await view(page)).toEqual(viewBefore);
    });

    test('a press brings a window forward and still acts; all stay under the menus', async ({ prismPage: page }) => {
        await page.evaluate(() => {
            APP.remoteDataPanel.show();
            APP.dataImportPanel.show();
        });
        const levels = () =>
            page.evaluate(() => [APP.remoteDataPanel, APP.dataImportPanel].map((p) => +p.panelElement.style.zIndex));
        let [remote, imported] = await levels();
        expect(imported).toBeGreaterThan(remote);

        // A press in the window behind
        const back = await box(page, 'remoteDataPanel');
        await page.mouse.click(back.left + 40, back.top + 200);
        [remote, imported] = await levels();
        expect(remote).toBeGreaterThan(imported);

        // Import Data is now behind, a first press on its close button closes it
        await page.locator('#data-import-panel .dock-close-btn').click();
        expect(await page.evaluate(() => APP.dataImportPanel.visible)).toBe(false);

        const r = await page.evaluate(() => ({
            menu: +getComputedStyle(document.querySelector('.prism-menubar')).zIndex,
            perf: +APP.perfMonitor.panelElement.style.zIndex,
            analysis: +APP.dataAnalysisPanel.panelElement.style.zIndex,
        }));
        expect(r.perf).toBeLessThan(r.menu);
        expect(r.analysis).toBeLessThan(r.menu);
    });

    test('a Windows entry brings an open covered window forward, closes it once in front', async ({
        prismPage: page,
    }) => {
        const state = () =>
            page.evaluate(() => [APP.remoteDataPanel.visible, APP.dockManager.isFront(APP.remoteDataPanel)]);
        await page.evaluate(() => {
            APP.remoteDataPanel.show();
            APP.dataImportPanel.show();
        });
        expect(await state()).toEqual([true, false]);
        await page.evaluate(() => APP.remoteDataPanel.toggle());
        expect(await state()).toEqual([true, true]);
        await page.evaluate(() => APP.remoteDataPanel.toggle());
        expect((await state())[0]).toBe(false);
    });

    test('minimized, a window is a tab and its dock closes up; the tab restores it where it was', async ({
        prismPage: page,
    }) => {
        const before = await view(page);
        expect(before.left).toBeGreaterThan(0);
        await page.locator('#outliner-panel .dock-minimize-btn').click();
        const tab = page.locator('.dock-tab', { hasText: 'Outliner' });
        await expect(tab).toBeVisible();
        expect(await page.evaluate(() => APP.outlinerPanel.panelElement.style.display)).toBe('none');
        expect((await view(page)).left).toBe(0);
        await tab.click();
        await expect(tab).toHaveCount(0);
        expect(await view(page)).toEqual(before);
        expect(await page.evaluate(() => APP.dockManager.getDockedEdge(APP.outlinerPanel))).toBe('left');

        // A floating window, at its place; a Windows entry brings it back too
        await page.evaluate(() => APP.remoteDataPanel.show());
        const place = await box(page, 'remoteDataPanel');
        await page.locator('#erddap-connector-panel .dock-minimize-btn').click();
        await expect(page.locator('.dock-tab', { hasText: 'Remote Data Stream' })).toBeVisible();
        await page.evaluate(() => APP.remoteDataPanel.toggle());
        await expect(page.locator('.dock-tab')).toHaveCount(0);
        expect(await box(page, 'remoteDataPanel')).toEqual(place);
    });

    test('what the selection shows and hides stays minimized through it', async ({ prismPage: page }) => {
        const r = await page.evaluate(() => {
            const dm = APP.dockManager;
            const timeline = APP.timelinePanel;
            timeline.show();
            timeline._dockMixin.toggleMinimize();
            const minimized = dm.hasTab(timeline);
            timeline.hide();
            const hidden = dm.hasTab(timeline);
            timeline.show();
            return { minimized, hidden, shown: dm.hasTab(timeline), display: timeline.panelElement.style.display };
        });
        expect(r).toEqual({ minimized: true, hidden: false, shown: true, display: 'none' });
    });

    test('maximized, a floating window fills exactly the 3-D view; Restore puts it back', async ({
        prismPage: page,
    }) => {
        await page.evaluate(() => APP.dataImportPanel.show());
        const place = await box(page, 'dataImportPanel');
        const button = page.locator('#data-import-panel .dock-maximize-btn');
        await button.click();
        expect(await box(page, 'dataImportPanel')).toEqual(await view(page));
        await expect(button).toHaveAttribute('title', 'Restore');

        // It follows the docks
        await page.evaluate(() => APP.outlinerPanel.hide());
        expect(await box(page, 'dataImportPanel')).toEqual(await view(page));
        await page.evaluate(() => APP.outlinerPanel.show());

        await button.click();
        expect(await box(page, 'dataImportPanel')).toEqual(place);
        await expect(button).toHaveAttribute('title', 'Maximize');

        // Closed maximized, it comes back as its normal self
        await button.click();
        await page.evaluate(() => {
            APP.dataImportPanel.hide();
            APP.dataImportPanel.show();
        });
        expect(await box(page, 'dataImportPanel')).toEqual(place);
    });

    test('a docked window maximizes out of its dock; Restore puts it back in at the same place', async ({
        prismPage: page,
    }) => {
        const before = await view(page);
        await page.locator('#outliner-panel .dock-maximize-btn').click();
        expect(await page.evaluate(() => APP.dockManager.getDockedEdge(APP.outlinerPanel))).toBeNull();
        const filled = await view(page);
        expect(filled.left).toBe(0);
        expect(await box(page, 'outlinerPanel')).toEqual(filled);
        await page.locator('#outliner-panel .dock-maximize-btn').click();
        expect(await page.evaluate(() => APP.dockManager.getDockedEdge(APP.outlinerPanel))).toBe('left');
        expect(await view(page)).toEqual(before);
    });

    test('a double-click on the title bar maximizes; dragging a maximized window restores it under the mouse', async ({
        prismPage: page,
    }) => {
        await page.evaluate(() => APP.remoteDataPanel.show());
        const size = await box(page, 'remoteDataPanel');
        const title = await titlePoint(page, 'remoteDataPanel');
        await page.mouse.dblclick(title.x, title.y);
        expect(await page.evaluate(() => APP.remoteDataPanel._dockMixin.maximized)).toBe(true);

        await drag(page, 'remoteDataPanel', 700, 300);
        const after = await box(page, 'remoteDataPanel');
        expect(await page.evaluate(() => APP.remoteDataPanel._dockMixin.maximized)).toBe(false);
        expect([after.width, after.height]).toEqual([size.width, size.height]);
        expect(after.left).toBeLessThan(700);
        expect(after.left + after.width).toBeGreaterThan(700);
        expect(after.top).toBeLessThan(300);
    });

    test('a layout saves the front order and minimized windows, never a maximized one', async ({ prismPage: page }) => {
        const r = await page.evaluate(() => {
            const dm = APP.dockManager;
            APP.remoteDataPanel.show();
            APP.dataImportPanel.show();
            dm.raise(APP.remoteDataPanel);
            APP.outlinerPanel._dockMixin.toggleMinimize();
            APP.controlPanel._dockMixin.toggleMaximize();
            const state = dm.getLayoutState();
            dm.applyLayoutState(state);
            return {
                outliner: state['outliner-panel'],
                controls: state['control-panel'],
                remoteInFront: state['erddap-connector']?.z > state['data-import-panel']?.z,
                afterLoad: {
                    controlsMaximized: APP.controlPanel._dockMixin.maximized,
                    controlsEdge: dm.getDockedEdge(APP.controlPanel),
                    outlinerMinimized: APP.outlinerPanel._dockMixin.minimized,
                    remoteFront: dm.isFront(APP.remoteDataPanel),
                },
            };
        });
        expect(r.outliner).toEqual({ edge: 'left', order: 0, minimized: true });
        expect(r.controls.edge).toBe('right');
        expect(r.controls.minimized).toBeUndefined();
        expect(r.remoteInFront).toBe(true);
        expect(r.afterLoad).toEqual({
            controlsMaximized: false,
            controlsEdge: 'right',
            outlinerMinimized: true,
            remoteFront: true,
        });
    });

    test('Windows > Reset Layout: the first-launch docks, every other window closed and at its start', async ({
        prismPage: page,
    }) => {
        await page.evaluate(() => APP.dataImportPanel.show());
        const start = await box(page, 'dataImportPanel');
        const r = await page.evaluate(() => {
            const dm = APP.dockManager;
            APP.outlinerPanel.hide();
            dm.undockPanel(APP.controlPanel);
            dm.dockPanel(APP.timelinePanel, 'top');
            dm.dockPanel(APP.dataImportPanel, 'left');
            APP.remoteDataPanel.show();
            APP.remoteDataPanel._dockMixin.toggleMinimize();
            document.querySelector('[data-action="window:reset-layout"]').click();
            return {
                edges: [APP.outlinerPanel, APP.controlPanel, APP.timelinePanel].map((p) => dm.getDockedEdge(p)),
                outlinerOpen: APP.outlinerPanel.visible,
                closed: [APP.dataImportPanel.visible, APP.remoteDataPanel.visible],
                importEdge: dm.getDockedEdge(APP.dataImportPanel),
                tabs: dm.tabBar.children.length,
            };
        });
        expect(r).toEqual({
            edges: ['left', 'right', 'bottom'],
            outlinerOpen: true,
            closed: [false, false],
            importEdge: null,
            tabs: 0,
        });
        await page.evaluate(() => APP.dataImportPanel.show());
        expect(await box(page, 'dataImportPanel')).toEqual(start);
    });

    test('History moves and docks like the other windows', async ({ prismPage: page }) => {
        await page.evaluate(() => APP.historyPanel.show());
        const buttons = page.locator('.history-panel .dock-panel-buttons > *');
        await expect(buttons).toHaveCount(3);
        await drag(page, 'historyPanel', 10, 300);
        expect(await page.evaluate(() => APP.dockManager.getDockedEdge(APP.historyPanel))).toBe('left');
    });

    test('a floating window stays within reach when the browser shrinks', async ({ prismPage: page }) => {
        await page.evaluate(() => APP.remoteDataPanel.show());
        await drag(page, 'remoteDataPanel', 1200, 300);
        await page.setViewportSize({ width: 800, height: 500 });
        await expect.poll(async () => (await box(page, 'remoteDataPanel')).left).toBeLessThanOrEqual(800 - 120);
    });

    test('the gradient editor stays where the user put it when the selection changes', async ({ prismPage: page }) => {
        const edge = () => page.evaluate(() => APP.dockManager.getDockedEdge(APP.gradientManager));
        await activateDataset(page, 'gebco');
        await expect.poll(edge).toBe('bottom');
        await drag(page, 'gradientManager', 640, 300);
        expect(await edge()).toBeNull();
        await activateDataset(page, 'uup07');
        await page.waitForTimeout(300);
        await activateDataset(page, 'gebco');
        await page.waitForTimeout(300);
        expect(await edge()).toBeNull();
    });
});
