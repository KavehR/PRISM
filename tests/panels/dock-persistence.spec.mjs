/**
 * Test: Dock layout persistence (R10/R13/R11).
 *
 * Covers:
 *   - localStorage-backed round-trip (happy path)
 *   - Storage fallback cascade (localStorage blocked → sessionStorage → in-memory)
 *   - ProjectManager extension serialization (dockLayout embedded in .prism files)
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test.describe('Dock Layout Persistence', () => {
    test('getLayoutState captures docked + floating panels', async ({ prismPage: page }) => {
        const state = await page.evaluate(() => APP.dockManager.getLayoutState());
        // Control panel should be docked right by default
        expect(state['control-panel']?.edge).toBe('right');
        // State should include entries for the registered panels
        expect(Object.keys(state).length).toBeGreaterThan(2);
    });

    test('saveLayout writes the current state through prismStorage', async ({ prismPage: page }) => {
        const result = await page.evaluate(() => {
            APP.dockManager.saveLayout();
            const raw = localStorage.getItem('prism-dock-layout');
            return { raw: !!raw, parsed: raw ? JSON.parse(raw) : null };
        });
        expect(result.raw).toBe(true);
        expect(result.parsed['control-panel']?.edge).toBe('right');
    });

    test('applyLayoutState restores docked state', async ({ prismPage: page }) => {
        const restored = await page.evaluate(() => {
            const ok = APP.dockManager.applyLayoutState({
                'control-panel': { edge: 'right', order: 0 },
                'outliner-panel': { edge: 'left', order: 0 },
            });
            return {
                ok,
                outliner: APP.dockManager.panels.get('outliner-panel')?.edge,
                control: APP.dockManager.panels.get('control-panel')?.edge,
            };
        });
        expect(restored.ok).toBe(true);
        expect(restored.outliner).toBe('left');
        expect(restored.control).toBe('right');
    });

    test('a panel its CSS centres: its position not saved; a saved one restored where its box was', async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(() => {
            const dm = APP.dockManager;
            // The Import Data panel, never moved: left 50%, shifted back half its width
            const saved = dm.getLayoutState()['data-import-panel'];
            dm.applyLayoutState({ 'data-import-panel': { float: { left: 120, top: 90 } } });
            APP.dataImportPanel.show();
            const box = APP.dataImportPanel.panel.getBoundingClientRect();
            APP.dataImportPanel.hide();
            return { savedLeft: saved?.float?.left, left: box.left, top: box.top };
        });
        expect(r).toEqual({ savedLeft: undefined, left: 120, top: 90 });
    });

    test('PrismStorage cascade falls through to sessionStorage when localStorage throws', async ({
        prismPage: page,
    }) => {
        const result = await page.evaluate(async () => {
            const origSet = Storage.prototype.setItem;
            const origGet = Storage.prototype.getItem;
            Storage.prototype.setItem = function () {
                if (this === localStorage) throw new DOMException('blocked', 'SecurityError');
                return origSet.apply(this, arguments);
            };
            Storage.prototype.getItem = function () {
                if (this === localStorage) throw new DOMException('blocked', 'SecurityError');
                return origGet.apply(this, arguments);
            };
            const { prismStorage } = await import('./src/utils/PrismStorage.js');
            const tier = prismStorage.setItem('cascade-probe', 'v1');
            const got = prismStorage.getItem('cascade-probe');
            Storage.prototype.setItem = origSet;
            Storage.prototype.getItem = origGet;
            sessionStorage.removeItem('cascade-probe');
            return { tier, got };
        });
        expect(result.tier).toBe('sessionStorage');
        expect(result.got).toBe('v1');
    });

    test('PrismStorage cascade falls through to memory when both web stores throw', async ({ prismPage: page }) => {
        const result = await page.evaluate(async () => {
            const origSet = Storage.prototype.setItem;
            const origGet = Storage.prototype.getItem;
            Storage.prototype.setItem = function () {
                throw new DOMException('blocked', 'SecurityError');
            };
            Storage.prototype.getItem = function () {
                throw new DOMException('blocked', 'SecurityError');
            };
            const { prismStorage } = await import('./src/utils/PrismStorage.js');
            const tier = prismStorage.setItem('mem-probe', 'v2');
            const got = prismStorage.getItem('mem-probe');
            Storage.prototype.setItem = origSet;
            Storage.prototype.getItem = origGet;
            return { tier, got };
        });
        expect(result.tier).toBe('memory');
        expect(result.got).toBe('v2');
    });

    test('DockManager.saveLayout never throws even when all storage is blocked', async ({ prismPage: page }) => {
        const err = await page.evaluate(() => {
            const origSet = Storage.prototype.setItem;
            Storage.prototype.setItem = function () {
                throw new DOMException('blocked', 'SecurityError');
            };
            let msg = null;
            try {
                APP.dockManager.saveLayout();
            } catch (e) {
                msg = e.message;
            }
            Storage.prototype.setItem = origSet;
            return msg;
        });
        expect(err).toBeNull();
    });

    test('ProjectManager.serialize embeds dockLayout extension (R11)', async ({ prismPage: page }) => {
        const data = await page.evaluate(() => projectManager.serialize());
        expect(data.extensions).toBeDefined();
        expect(data.extensions.dockLayout).toBeDefined();
        expect(data.extensions.dockLayout['control-panel']?.edge).toBe('right');
    });

    test('ProjectManager.deserialize restores dockLayout from extension block', async ({ prismPage: page }) => {
        const result = await page.evaluate(async () => {
            // Save current state so we can restore after
            const original = APP.dockManager.getLayoutState();

            // Undock outliner if it's docked, then craft a fake project and deserialize
            APP.dockManager.applyLayoutState({});
            const fakeProject = {
                version: '1.0.0',
                prismVersion: '1.0.0',
                metadata: {},
                datasets: [],
                view: {},
                activeDatasetId: null,
                extensions: {
                    dockLayout: {
                        'control-panel': { edge: 'left', order: 0 },
                        'outliner-panel': { edge: 'right', order: 0 },
                    },
                },
            };
            await projectManager.deserialize(fakeProject);
            const result = {
                control: APP.dockManager.panels.get('control-panel')?.edge,
                outliner: APP.dockManager.panels.get('outliner-panel')?.edge,
            };
            // Revert
            APP.dockManager.applyLayoutState(original);
            return result;
        });
        expect(result.control).toBe('left');
        expect(result.outliner).toBe('right');
    });
});
