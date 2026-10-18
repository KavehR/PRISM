/**
 * The optional panels and the menu bar (src/app/Panels.js, step 5 piece 5):
 * the app has every optional panel, a spin-off each its manifest does not
 * turn off; a spin-off's menus are the app's as its author left them, never
 * the logo menu or Create > Spin-off, only the items its page can do
 * (separators only between items, empty menus gone), its About item reads
 * "About <title>" (none when its About section is off), and no menu bar
 * when its Menus section is off.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__panels-harness.html`;
const IMPORTS = {
    three: '../../libs/three.js-master/build/three.module.min.js',
    'three/addons/': '../../libs/three.js-master/examples/jsm/',
    fflate: '../../node_modules/fflate/esm/browser.js',
    xlsx: '../../node_modules/xlsx/xlsx.mjs',
};
const ALL = { perfMonitor: true, dataAnalysis: true, legend: true, rawData: true, history: true };

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.goto(HARNESS_URL);
});

test('the app has every optional panel; a spin-off each its manifest does not turn off', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { panelsOf } = await import('../../src/app/Panels.js');
        return {
            app: panelsOf({ spinoff: null }),
            none: panelsOf(undefined),
            spinoff: panelsOf({ spinoff: { panels: { history: false, perfMonitor: false, dataAnalysis: true } } }),
            unsaid: panelsOf({ spinoff: { panels: {} } }),
        };
    });
    expect(r.app).toEqual(ALL);
    expect(r.none).toEqual(ALL);
    expect(r.spinoff).toEqual({ ...ALL, history: false, perfMonitor: false });
    expect(r.unsaid).toEqual(ALL);
});

test("a spin-off's menus: its author's choices, only what its page can do, separators between items", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { spinoffMenus } = await import('../../src/app/Panels.js');
        // What this page can do: two panels, the Outliner, Controls, full screen, About
        const can = (action) =>
            [
                'window:outliner',
                'window:controls',
                'window:legend',
                'window:raw-data',
                'window:fullscreen',
                'about:prism',
                'about:dialog',
            ].includes(action);
        // The author left Visualization Controls out of the Windows menu
        const menus = spinoffMenus({ menus: { windows: { items: { 'window:controls': false } } }, sections: {} }, can);
        const shape = (menu) => menu && menu.items.map((item) => item.action ?? '|');
        return {
            ids: Object.keys(menus),
            gone: Object.entries(menus)
                .filter(([, menu]) => menu === null)
                .map(([id]) => id),
            windows: { label: menus.windows.label, items: shape(menus.windows) },
            about: shape(menus.about),
        };
    });
    expect(r.ids).toEqual(['logo', 'file', 'edit', 'create', 'windows', 'examples', 'about']);
    // The logo menu, the menus the page can do nothing of, Create (Spin-off never), the empty Examples
    expect(r.gone).toEqual(['logo', 'file', 'edit', 'create', 'examples']);
    expect(r.windows).toEqual({
        label: 'Windows',
        items: ['window:outliner', '|', 'window:legend', 'window:raw-data', '|', 'window:fullscreen'],
    });
    expect(r.about).toEqual(['about:dialog']);
});

test('an unticked menu goes, Create > Spin-off never shows, no menu bar without the Menus section', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { spinoffMenus } = await import('../../src/app/Panels.js');
        const can = () => true;
        const menus = spinoffMenus({ menus: { windows: { included: false } }, sections: {} }, can);
        return {
            windows: menus.windows,
            create: menus.create,
            file: menus.file.items.filter((item) => item.action).map((item) => item.action),
            bar: spinoffMenus({ sections: { menus: false } }, can),
        };
    });
    expect(r.windows).toBeNull();
    expect(r.create).toBeNull();
    // Open Recent is disabled: never shown
    expect(r.file).toEqual([
        'file:new',
        'file:open',
        'file:save',
        'file:save-as',
        'file:merge',
        'file:import',
        'file:load-folder',
        'file:remote-data',
        'file:export',
        'file:close',
    ]);
    expect(r.bar).toBeNull();
});

test("a spin-off's About item reads About <title>; none when its About section is off", async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { spinoffMenus } = await import('../../src/app/Panels.js');
        const { DEFAULT_MENUS } = await import('../../src/ui/components/MenuBar.js');
        const can = () => true;
        const aboutItem = (menus) => menus.about.items.filter((i) => i.action === 'about:dialog').map((i) => i.label);
        return {
            titled: aboutItem(spinoffMenus({ sections: {} }, can, 'My page')),
            off: aboutItem(spinoffMenus({ sections: { about: false } }, can, 'My page')),
            // The app's menus keep theirs
            app: DEFAULT_MENUS.about.items.find((i) => i.action === 'about:dialog').label,
        };
    });
    expect(r).toEqual({ titled: ['About My page'], off: [], app: 'About PRISM' });
});

test('a spin-off page offers Windows > Timeline without its page handing it over; Edit stays out (its items are disabled)', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { createPanels } = await import('../../src/app/Panels.js');
        const { completeProfile } = await import('../../src/app/profile.js');
        const { projectManager } = await import('../../src/project/ProjectManager.js');
        const off = { perfMonitor: false, dataAnalysis: false, legend: false, rawData: false, history: false };
        let hidden = 0;
        const app = {
            projectManager,
            profile: completeProfile({}),
            manifest: { spinoff: { panels: off, menus: {}, sections: {}, about: {} } },
            timelinePanel: { visible: true, hide: () => hidden++, show() {} },
        };
        createPanels(app);
        const menus = app.menuBar.options.menus;
        const items = (id) => menus[id]?.items.map((item) => item.action ?? '|') ?? null;
        app.menuBar.element.querySelector('[data-action="window:timeline"]').click();
        return { windows: items('windows'), edit: items('edit'), hidden };
    });
    expect(r.windows).toEqual(['window:outliner', 'window:controls', 'window:timeline', '|', 'window:fullscreen']);
    expect(r.edit).toBeNull();
    // Clicked while shown: hidden
    expect(r.hidden).toBe(1);
});

test('no menu bar when no menu keeps an item', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { spinoffMenus } = await import('../../src/app/Panels.js');
        const shown = (menus) => Object.keys(menus).filter((id) => menus[id]);
        return {
            nothing: spinoffMenus({ sections: {} }, () => false),
            fullScreenOnly: shown(spinoffMenus({ sections: {} }, (action) => action === 'window:fullscreen')),
        };
    });
    expect(r.nothing).toBeNull();
    expect(r.fullScreenOnly).toEqual(['windows']);
});
