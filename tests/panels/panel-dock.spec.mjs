/**
 * The dock layout at start (src/app/PanelDock.js, step 5 piece 3), in the
 * app: prism-app brings back the layout it saved and stores it again as
 * panels move; a spin-off's manifest shows its author's layout and leaves
 * the app's saved layout as it was, a visitor's moves included.
 */
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

test.setTimeout(180000);

const KEY = 'prism-dock-layout';
const IDS = ['control-panel', 'outliner-panel', 'timeline-panel'];

const bundleEntry = (key, name) =>
    JSON.parse(fs.readFileSync(new URL(`../../data/bundles/${key}.json`, import.meta.url))).entries.find(
        (e) => e.name === name
    );

/** A spin-off's boot: the coastline overview as its own entry, its author's layout (the Outliner floating) */
const SPINOFF_BOOT = {
    format: 'prism-boot/v1',
    modes: {
        minimal: {
            label: 'Probe spin-off',
            entries: [{ ...bundleEntry('coastlines', 'Coastlines'), id: 'probe-coast' }],
            select: 'probe-coast',
            spinoff: {
                sections: { globalSettings: true },
                dockLayout: {
                    'control-panel': { edge: 'left', order: 0 },
                    'outliner-panel': { float: { left: 400, top: 120, width: 300, height: 360 } },
                    'timeline-panel': { edge: 'bottom', order: 0 },
                },
            },
        },
    },
};

/** The app's saved layout before the page starts */
const seed = (page, layout) =>
    page.addInitScript(([key, value]) => localStorage.setItem(key, value), [KEY, JSON.stringify(layout)]);

const boot = async (page, selected) => {
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        (id) =>
            typeof APP !== 'undefined' &&
            !!APP.datasetEventRouter &&
            (!id || projectManager.activeDatasetId === id) &&
            !document.querySelector('.prism-splash'),
        selected,
        { timeout: 120000 }
    );
};

/** Each panel's dock edge (null: floating) */
const edges = (page) =>
    page.evaluate(
        (ids) => Object.fromEntries(ids.map((id) => [id, APP.dockManager.panels.get(id)?.edge ?? null])),
        IDS
    );

test('the app brings back the layout it saved, then stores it again as panels move', async ({ page }) => {
    await seed(page, {
        'control-panel': { edge: 'left', order: 0 },
        'outliner-panel': { edge: 'right', order: 0 },
        'timeline-panel': { edge: 'bottom', order: 0 },
    });
    await boot(page, null);
    expect(await edges(page)).toEqual({
        'control-panel': 'left',
        'outliner-panel': 'right',
        'timeline-panel': 'bottom',
    });
    const stored = await page.evaluate((key) => {
        APP.dockManager.dockPanel(APP.controlPanel, 'right');
        return JSON.parse(localStorage.getItem(key))['control-panel'];
    }, KEY);
    expect(stored.edge).toBe('right');
});

test("a spin-off shows its author's layout; the app's saved layout stays as it was", async ({ page }) => {
    // The app's saved layout: Visualization Controls at the bottom
    const appLayout = { 'control-panel': { edge: 'bottom', order: 0 } };
    await seed(page, appLayout);
    await page.route('**/data/autoload.json', (route) => route.fulfill({ json: SPINOFF_BOOT }));
    await boot(page, 'probe-coast');

    expect(await edges(page)).toEqual({ 'control-panel': 'left', 'outliner-panel': null, 'timeline-panel': 'bottom' });
    const box = await page.evaluate(() => {
        const s = APP.outlinerPanel.panelElement.style;
        return [s.left, s.top, s.width, s.height];
    });
    expect(box).toEqual(['400px', '120px', '300px', '360px']);

    // A visitor's move lasts until reload: nothing stored
    const stored = await page.evaluate((key) => {
        APP.dockManager.dockPanel(APP.controlPanel, 'right');
        APP.dockManager.saveLayout();
        return localStorage.getItem(key);
    }, KEY);
    expect(JSON.parse(stored)).toEqual(appLayout);
});
