/**
 * A spin-off of coastlines and a DEM gets the new page
 * (src/ui/generators/spinoff.html): made by Create Spin-off from the app's
 * project and served from memory where it is published (never written), it
 * boots its manifest through the shared start-up (src/app/SpinoffPage.js):
 * the datasets and their layers, the selection, its menus, the Outliner, the
 * loading message gone, the status bar's FPS and mode, the pan buttons, no
 * errors.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { filterKnownErrors } from '../helpers/known-errors.mjs';

test.setTimeout(180000);

const PUBLISHED = 'programs/HMS/__thin-coast-dem.html';

test('a coastlines + DEM spin-off: the new page boots its manifest from where it is published', async ({ page }) => {
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () =>
            typeof APP !== 'undefined' &&
            APP.running &&
            !!APP.spinoffPanel &&
            !document.querySelector('.prism-splash') &&
            projectManager.getAllDatasets().length >= 2,
        null,
        { timeout: 120000 }
    );
    const made = await page.evaluate(async (path) => {
        const { SpinoffGenerator, thinPage } = await import('./src/ui/generators/SpinoffGenerator.js');
        const config = APP.spinoffPanel.getSpinoffConfig();
        config.about.title = 'Thin probe';
        config.about.publishPath = path;
        return {
            names: config.datasets
                .filter((d) => d.included)
                .map((d) => d.name)
                .sort(),
            thin: thinPage(config.datasets),
            html: await new SpinoffGenerator().generateThin(APP, config),
        };
    }, PUBLISHED);
    expect(made.thin).toBe(true);

    const errors = [];
    page.on('pageerror', (err) => errors.push(`PAGE: ${err.message}`));
    page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
    });
    await page.route(`${APP_BASE}/${PUBLISHED}`, (route) =>
        route.fulfill({ contentType: 'text/html', body: made.html })
    );
    await page.goto(`${APP_BASE}/${PUBLISHED}`);
    await page.waitForFunction(
        (n) =>
            window.APP?.running &&
            projectManager.getAllDatasets().length === n &&
            !document.getElementById('no-data-message') &&
            document.getElementById('fps-value').textContent !== '--',
        made.names.length,
        { timeout: 120000 }
    );
    const r = await page.evaluate(() => {
        const right = document.querySelector('#nav-overlay button[data-key="ArrowRight"]');
        right.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        const held = APP.viewportManager.keys.ArrowRight;
        right.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
        return {
            names: projectManager
                .getAllDatasets()
                .map((d) => d.name)
                .sort(),
            layers: projectManager.getAllDatasets().every((d) => !!APP.layers.get(d.id)),
            selected: !!projectManager.activeDatasetId,
            title: document.title,
            windows: [...document.querySelectorAll('.prism-menubar [data-menu-id="windows"] [data-action]')].map(
                (el) => el.dataset.action
            ),
            outliner: APP.outlinerPanel.panelElement.style.display !== 'none',
            fps: Number(document.getElementById('fps-value').textContent) >= 0,
            mode: document.getElementById('mode-value').textContent,
            buttons: [held, APP.viewportManager.keys.ArrowRight],
        };
    });
    expect(r.names).toEqual(made.names);
    expect(r.layers).toBe(true);
    expect(r.selected).toBe(true);
    expect(r.title).toBe('Thin probe');
    // What any page does, and the optional panels: no Remote Data, Console or Reset Layout
    expect(r.windows).toEqual([
        'window:outliner',
        'window:controls',
        'window:timeline',
        'window:history',
        'window:performance',
        'window:gradient',
        'window:analysis',
        'window:legend',
        'window:raw-data',
        'window:fullscreen',
    ]);
    expect(r.outliner).toBe(true);
    expect(r.fps).toBe(true);
    expect(r.mode).toBe('Planar');
    expect(r.buttons).toEqual([true, false]);
    expect(filterKnownErrors(errors)).toEqual([]);
});
