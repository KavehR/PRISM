/**
 * The optional panels and the menu bar in the app (src/app/Panels.js, step
 * 5 piece 5): prism-app has every panel, hidden, the Performance Monitor
 * reading the GPU, and its menus as before; a click runs the module's action
 * (Windows > Legend) or the page's (Windows > Remote Data Stream). A
 * spin-off's manifest turns a panel off and keeps its author's menus, with
 * only the items its page can do; its tab, About item and About box (step 5
 * piece 7) show its title and credits.
 */
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { aboutSplash } from '../helpers/app-helpers.mjs';

test.setTimeout(180000);

const bundleEntry = (key, name) =>
    JSON.parse(fs.readFileSync(new URL(`../../data/bundles/${key}.json`, import.meta.url))).entries.find(
        (e) => e.name === name
    );

/** A spin-off's boot: the coastline overview as its own entry; no History, no File menu, no About box item */
const SPINOFF_BOOT = {
    format: 'prism-boot/v1',
    modes: {
        minimal: {
            label: 'Probe spin-off',
            entries: [{ ...bundleEntry('coastlines', 'Coastlines'), id: 'probe-coast' }],
            select: 'probe-coast',
            spinoff: {
                panels: { history: false },
                menus: { file: { included: false }, about: { items: { 'about:dialog': false } } },
            },
        },
    },
};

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

/** Each menu shown, by id: its items' actions, '|' for a separator */
const menus = (page) =>
    page.evaluate(() =>
        Object.fromEntries(
            [...document.querySelectorAll('.prism-menubar > .prism-menu-item')].map((menu) => [
                menu.dataset.menuId,
                [...menu.querySelectorAll(':scope > .prism-menu-dropdown > *')].map((el) =>
                    el.classList.contains('prism-menu-separator') ? '|' : el.dataset.action
                ),
            ])
        )
    );

test("prism-app: every panel, hidden; its menus as before; a click runs the module's action or the page's", async ({
    page,
}) => {
    // PRISM's own menus: the install's plugins add theirs (plugins.spec)
    await page.route('**/data/plugins.json', (route) =>
        route.fulfill({ json: { format: 'prism-plugins/v1', plugins: [] } })
    );
    await boot(page, null);
    const made = await page.evaluate(() => ({
        panels: ['perfMonitor', 'dataAnalysisPanel', 'legendPanel', 'rawDataPanel', 'historyPanel'].map(
            (k) => !!APP[k]
        ),
        hidden: [!APP.perfMonitor.isVisible(), !APP.dataAnalysisPanel.isVisible(), !APP.legendPanel.visible],
        // The Performance Monitor reads the GPU and the video memory the layers hold
        gpu: !!APP.perfMonitor.gl && typeof APP.perfMonitor._vramCallback === 'function',
    }));
    expect(made).toEqual({ panels: [true, true, true, true, true], hidden: [true, true, true], gpu: true });
    const shown = await menus(page);
    expect(Object.keys(shown)).toEqual(['logo', 'file', 'edit', 'create', 'windows', 'examples', 'tutorials', 'about']);
    expect(shown.file).toContain('file:convert-tutorial');
    expect(shown.windows).toContain('window:history');
    expect(shown.windows).toContain('window:console');

    const clicked = await page.evaluate(() => {
        const click = (action) => document.querySelector(`.prism-menubar [data-action="${action}"]`).click();
        click('window:legend');
        click('window:remote-data');
        return { legend: APP.legendPanel.visible, remoteData: APP.remoteDataPanel.visible };
    });
    expect(clicked).toEqual({ legend: true, remoteData: true });
});

test("a spin-off: the panels its manifest keeps, its author's menus with only what its page can do", async ({
    page,
}) => {
    await page.route('**/data/autoload.json', (route) => route.fulfill({ json: SPINOFF_BOOT }));
    await boot(page, 'probe-coast');
    const made = await page.evaluate(() =>
        ['perfMonitor', 'dataAnalysisPanel', 'legendPanel', 'rawDataPanel', 'historyPanel'].map((k) => !!APP[k])
    );
    expect(made).toEqual([true, true, true, true, false]);
    const shown = await menus(page);
    // No logo menu, File unticked, Create (Spin-off never) and Edit (nothing enabled) gone, Examples empty
    expect(Object.keys(shown)).toEqual(['windows', 'about']);
    // No History (off) or Reset Layout (the app's own); the Console: this page has one (prism-app, not SpinoffPage.js)
    expect(shown.windows).toEqual([
        'window:outliner',
        'window:controls',
        'window:timeline',
        'window:console',
        '|',
        'window:performance',
        'window:remote-data',
        'window:gradient',
        'window:analysis',
        'window:legend',
        'window:raw-data',
        '|',
        'window:fullscreen',
    ]);
    // The About box item unticked by its author
    expect(shown.about).toEqual(['about:shortcuts']);
});

/** A spin-off's boot with its About title and credits (no profile of its own: the app's signs it) */
const TITLED_BOOT = {
    format: 'prism-boot/v1',
    modes: {
        minimal: {
            label: 'Probe page',
            entries: [{ ...bundleEntry('coastlines', 'Coastlines'), id: 'probe-coast' }],
            select: 'probe-coast',
            spinoff: { about: { title: 'Probe page', credits: 'By the probe' } },
        },
    },
};

test("a spin-off's tab shows its title; its About item and box its title and credits", async ({ page }) => {
    const profile = JSON.parse(fs.readFileSync(new URL('../../data/profile.json', import.meta.url)));
    const alerts = [];
    page.on('dialog', (dialog) => {
        alerts.push(dialog.message());
        dialog.dismiss();
    });
    await page.route('**/data/autoload.json', (route) => route.fulfill({ json: TITLED_BOOT }));
    await boot(page, 'probe-coast');
    const r = await page.evaluate(() => {
        const item = document.querySelector('.prism-menubar [data-action="about:dialog"]');
        const label = item.textContent.trim();
        item.click();
        return { title: document.title, label };
    });
    // In the start's splash with the animated logo, no alert
    const about = await aboutSplash(page);
    expect(alerts).toEqual([]);
    expect(r).toEqual({ title: 'Probe page', label: 'About Probe page' });
    expect(about.text).toBe(
        [
            'Probe page',
            'By the probe',
            profile.signing.join('\n'),
            profile.copyright.join('\n'),
            `Powered by ${profile.poweredBy.label}`,
        ].join('\n\n')
    );
});

/** A spin-off's boot without its Menus section */
const NO_MENUS_BOOT = {
    format: 'prism-boot/v1',
    modes: {
        minimal: {
            label: 'Probe page',
            entries: [{ ...bundleEntry('coastlines', 'Coastlines'), id: 'probe-coast' }],
            select: 'probe-coast',
            spinoff: { sections: { menus: false } },
        },
    },
};

test('a spin-off without its Menus section: no menu bar, the view and the docked panels from the top edge', async ({
    page,
}) => {
    await page.route('**/data/autoload.json', (route) => route.fulfill({ json: NO_MENUS_BOOT }));
    await boot(page, 'probe-coast');
    const r = await page.evaluate(() => {
        const view = document.getElementById('canvas-container');
        return {
            bar: !!document.querySelector('.prism-menubar'),
            viewTop: view.getBoundingClientRect().top,
            outlinerTop: APP.outlinerPanel.panelElement.getBoundingClientRect().top,
            // The 3-D view's canvas fills it
            canvas: APP.renderer.domElement.clientHeight === view.clientHeight,
        };
    });
    expect(r).toEqual({ bar: false, viewTop: 0, outlinerTop: 0, canvas: true });
});
