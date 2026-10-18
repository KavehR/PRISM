/**
 * The Outliner and the dock (src/app/PanelDock.js, step 5 piece 3):
 * Visualization Controls dock right, the Outliner left and shown, the other
 * panels float and later ones join; the app's saved layout comes back and is
 * stored again from then on; a spin-off shows its manifest's layout and
 * never reads or writes the saved one (the app's, one for the whole site).
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__panel-dock-harness.html`;
const IMPORTS = {
    three: '../../libs/three.js-master/build/three.module.min.js',
    'three/addons/': '../../libs/three.js-master/examples/jsm/',
    fflate: '../../node_modules/fflate/esm/browser.js',
    xlsx: '../../node_modules/xlsx/xlsx.mjs',
};
const KEY = 'prism-dock-layout';

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script><div id="canvas-container"></div>`,
        })
    );
    await page.goto(HARNESS_URL);
    // The probe's helpers: a dockable panel, the dock made for a manifest, edges and float boxes
    await page.evaluate(() => {
        window.probe = {
            panel(id) {
                const el = document.createElement('div');
                const header = document.createElement('div');
                el.appendChild(header);
                document.body.appendChild(el);
                return { panelId: id, panelElement: el, headerElement: header, dockWidth: 300, dockHeight: 200 };
            },
            async dock(manifest, extra = {}) {
                const { createPanelDock } = await import('../../src/app/PanelDock.js');
                const { projectManager } = await import('../../src/project/ProjectManager.js');
                const app = {
                    projectManager,
                    layers: { terrain: { probe: true } },
                    manifest,
                    controlPanel: this.panel('control-panel'),
                    ...extra,
                };
                let resized = 0;
                const dock = createPanelDock(app, { resize: () => resized++ });
                return { app, dock, resized: () => resized };
            },
            edges: (dm) => Object.fromEntries([...dm.panels].map(([id, e]) => [id, e.edge])),
            stored: (key) => localStorage.getItem(key),
        };
    });
});

test('Visualization Controls dock right, the Outliner left and shown, the other panels float; later ones join', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { probe } = window;
        const { projectManager } = await import('../../src/project/ProjectManager.js');
        const { app, dock, resized } = await probe.dock(
            { spinoff: null },
            {
                gradientManager: probe.panel('gradient-editor'),
                perfMonitor: probe.panel('perf-monitor'),
                dataAnalysisPanel: probe.panel('data-analysis'),
                legendPanel: probe.panel('legend'),
            }
        );
        const dm = app.dockManager;
        const made = {
            edges: probe.edges(dm),
            outlinerShown: app.outlinerPanel.visible,
            terrain: app.outlinerPanel.terrain === app.layers.terrain,
            // These two leave the dock when hidden
            leaveWhenHidden: [app.perfMonitor._dockManager === dm, app.dataAnalysisPanel._dockManager === dm],
            resized: resized() > 0,
            // Nothing stored while the panels come in
            stored: probe.stored('prism-dock-layout'),
        };
        dock.add(probe.panel('remote'));
        dock.add(probe.panel('timeline'), 'bottom');
        return {
            ...made,
            later: probe.edges(dm),
            // Project files carry the layout
            project: projectManager.serialize().extensions?.dockLayout,
            layout: dm.getLayoutState(),
        };
    });
    expect(r.edges).toEqual({
        'control-panel': 'right',
        'outliner-panel': 'left',
        'gradient-editor': null,
        'perf-monitor': null,
        'data-analysis': null,
        legend: null,
    });
    expect(r.outlinerShown).toBe(true);
    expect(r.terrain).toBe(true);
    expect(r.leaveWhenHidden).toEqual([true, true]);
    expect(r.resized).toBe(true);
    expect(r.stored).toBeNull();
    expect(r.later).toEqual({ ...r.edges, remote: null, timeline: 'bottom' });
    expect(r.project).toEqual(r.layout);
});

test('the app: its saved layout comes back, then stored again as panels move', async ({ page }) => {
    const saved = { 'control-panel': { edge: 'left', order: 0 }, 'outliner-panel': { edge: 'right', order: 0 } };
    await page.evaluate(([key, layout]) => localStorage.setItem(key, JSON.stringify(layout)), [KEY, saved]);
    const r = await page.evaluate(async () => {
        const { probe } = window;
        const { app, dock } = await probe.dock({ bundles: [], spinoff: null });
        const dm = app.dockManager;
        const before = probe.edges(dm);
        dock.restore();
        const restored = probe.edges(dm);
        const storedAtRestore = JSON.parse(probe.stored('prism-dock-layout'))['control-panel'];
        dm.dockPanel(app.controlPanel, 'top');
        return {
            before,
            restored,
            storedAtRestore,
            storedAfterMove: JSON.parse(probe.stored('prism-dock-layout'))['control-panel'],
        };
    });
    expect(r.before).toEqual({ 'control-panel': 'right', 'outliner-panel': 'left' });
    expect(r.restored).toEqual({ 'control-panel': 'left', 'outliner-panel': 'right' });
    expect(r.storedAtRestore).toEqual({ edge: 'left', order: 0 });
    expect(r.storedAfterMove).toEqual({ edge: 'top', order: 0 });
});

test("a spin-off: its manifest's layout, the saved one never read or written", async ({ page }) => {
    // The app's saved layout: Visualization Controls at the bottom
    const appLayout = JSON.stringify({ 'control-panel': { edge: 'bottom', order: 0 } });
    await page.evaluate(([key, layout]) => localStorage.setItem(key, layout), [KEY, appLayout]);
    const r = await page.evaluate(async () => {
        const { probe } = window;
        const float = { left: 400, top: 120, width: 300, height: 360 };
        const { app, dock } = await probe.dock({
            spinoff: {
                dockLayout: { 'control-panel': { edge: 'left', order: 0 }, 'outliner-panel': { float } },
            },
        });
        const dm = app.dockManager;
        dock.restore();
        const el = app.outlinerPanel.panelElement;
        const shown = {
            edges: probe.edges(dm),
            outlinerBox: [el.style.left, el.style.top, el.style.width, el.style.height],
            storedAtRestore: probe.stored('prism-dock-layout'),
        };
        // The visitor moves a panel: kept until reload only
        dm.dockPanel(app.controlPanel, 'right');
        dm.saveLayout();
        return { ...shown, storedAfterMove: probe.stored('prism-dock-layout') };
    });
    expect(r.edges).toEqual({ 'control-panel': 'left', 'outliner-panel': null });
    expect(r.outlinerBox).toEqual(['400px', '120px', '300px', '360px']);
    expect(r.storedAtRestore).toBe(appLayout);
    expect(r.storedAfterMove).toBe(appLayout);
});

test('a spin-off without a layout keeps the defaults, the saved one untouched', async ({ page }) => {
    const appLayout = JSON.stringify({ 'control-panel': { edge: 'bottom', order: 0 } });
    await page.evaluate(([key, layout]) => localStorage.setItem(key, layout), [KEY, appLayout]);
    const r = await page.evaluate(async () => {
        const { probe } = window;
        const { app, dock } = await probe.dock({ spinoff: { sections: {} } });
        dock.restore();
        return { edges: probe.edges(app.dockManager), stored: probe.stored('prism-dock-layout') };
    });
    expect(r.edges).toEqual({ 'control-panel': 'right', 'outliner-panel': 'left' });
    expect(r.stored).toBe(appLayout);
});

test('with the menu bar the dock starts below it; without it (a spin-off with Menus off) at the top edge', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { probe } = window;
        const tops = async (extra) => {
            const { app } = await probe.dock({ spinoff: null }, extra);
            return {
                view: document.getElementById('canvas-container').style.top,
                controls: app.controlPanel.panelElement.style.top,
            };
        };
        return { bar: await tops({ menuBar: {} }), none: await tops({}) };
    });
    expect(r).toEqual({ bar: { view: '28px', controls: '28px' }, none: { view: '0px', controls: '0px' } });
});
