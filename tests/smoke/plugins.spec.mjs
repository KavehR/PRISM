/**
 * The install's plugins (data/plugins.json): prism-app imports each one's
 * light entry at start and shows its menu before About, but those it keeps
 * off. The git copy lists MetaCube, on, and Hello world (PRISM's plugin
 * example), off: unticked until a browser ticks it. An empty list loads
 * nothing from plugins/. Logo > Plugin Manager… switches one off or on, and
 * this browser keeps the choice, over the install's.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { startupOver } from '../helpers/app-helpers.mjs';
import { filterKnownErrors } from '../helpers/known-errors.mjs';

async function boot(page, plugins) {
    if (plugins) {
        await page.route('**/data/plugins.json', (route) =>
            route.fulfill({ json: { format: 'prism-plugins/v1', plugins } })
        );
    }
    const errors = [];
    const requested = [];
    page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
    page.on('pageerror', (err) => errors.push(`PAGE: ${err.message}`));
    page.on('request', (r) => {
        const path = new URL(r.url()).pathname;
        if (path.includes('/plugins/')) requested.push(path.split('/plugins/')[1]);
    });
    await page.goto(`${APP_BASE}/prism-app.html`);
    await page.waitForFunction(() => !!window.APP?.menuBar, null, { timeout: 90000 });
    return { errors, requested };
}

/** The menu bar's menus, and a menu's items down a path of flyout labels */
const menusOf = (page) =>
    page.evaluate(() =>
        [...window.APP.menuBar.element.querySelectorAll(':scope > .prism-menu-item')].map((m) => m.dataset.menuId)
    );
const itemsOf = (page, menuId, path) =>
    page.evaluate(
        ({ menuId, path }) => {
            const labels = (el) =>
                [...el.children].map((c) =>
                    c.classList.contains('prism-menu-separator') ? '---' : c.firstChild.textContent
                );
            let level = window.APP.menuBar.element.querySelector(`[data-menu-id="${menuId}"] > .prism-menu-dropdown`);
            for (const label of path) {
                const item = [...level.children].find((c) => c.firstChild?.textContent === label);
                level = item.querySelector(':scope > .prism-menu-submenu');
            }
            return labels(level);
        },
        { menuId, path }
    );

const C4 = 'Marine Microbiology & Biotechnology (C4)';
/** Whether an entry of the Examples menu is greyed */
const greyed = (page, label) =>
    page.evaluate((label) => {
        const items = window.APP.menuBar.element.querySelectorAll(
            '[data-menu-id="examples"] .prism-menu-dropdown-item'
        );
        return [...items].find((c) => c.firstChild?.textContent === label)?.classList.contains('disabled') ?? null;
    }, label);

test('the git copy: MetaCube’s menu before About, its flyouts nested; Hello world, kept off, loads nothing', async ({
    page,
}) => {
    const { errors, requested } = await boot(page);
    expect(await menusOf(page)).toEqual([
        'logo',
        'file',
        'edit',
        'create',
        'windows',
        'examples',
        'tutorials',
        'metacube',
        'about',
    ]);
    expect(await itemsOf(page, 'metacube', [])).toEqual([
        'Project',
        'Create',
        'Examples',
        'Mega-Graph',
        '---',
        'Show MetaCube windows',
    ]);
    expect(await itemsOf(page, 'metacube', ['Project'])).toContain('---');
    expect(await itemsOf(page, 'metacube', ['Examples', 'KEGG Reference Maps'])).toHaveLength(11);
    // Examples > C4 > Metagenomic samples: MetaCube's Examples (Kaveh 2026-12-04, "Pas grave si c'est un doublon"),
    // a click there going to MetaCube's own action with its item
    expect(await itemsOf(page, 'examples', [C4])).toEqual(['Metagenomic samples']);
    expect(await itemsOf(page, 'examples', [C4, 'Metagenomic samples'])).toEqual(
        await itemsOf(page, 'metacube', ['Examples'])
    );
    const asked = await page.evaluate((c4) => {
        const seen = [];
        window.APP.menuActions['mc:example:load'] = (item) => seen.push(item.asset);
        const menu = window.APP.menuBar.element.querySelector('[data-menu-id="examples"] > .prism-menu-dropdown');
        const folder = [...menu.children].find((c) => c.firstChild?.textContent === c4);
        const entry = [...folder.querySelectorAll('.prism-menu-dropdown-item')].find((c) =>
            c.firstChild?.textContent.startsWith('Legionella')
        );
        entry.click();
        return seen;
    }, C4);
    expect(asked).toEqual(['data/legionella_venn.json']);
    // Only MetaCube's light entry loads at start
    expect(requested).toEqual(['metacube/index.js']);
    expect(filterKnownErrors(errors)).toEqual([]);
});

test('logo > Plugin Manager… lists MetaCube: unticked, it stays off after a reload; ticked, it loads again', async ({
    page,
}) => {
    // MetaCube alone listed: its switching, nothing of another plugin in the files asked for
    const { errors, requested } = await boot(page, ['metacube']);
    const openManager = () =>
        page.evaluate(() => document.querySelector('.prism-menu-dropdown-item[data-action="plugin-manager"]').click());
    const row = page.locator('.prism-plugin-row[data-plugin="metacube"]');
    const box = row.locator('input');
    const without = ['logo', 'file', 'edit', 'create', 'windows', 'examples', 'tutorials', 'about'];

    // Unticked (never opened): its menu goes
    await openManager();
    await expect(row).toContainText('MetaCube');
    await box.uncheck();
    await expect(box).toBeEnabled();
    expect(await menusOf(page)).toEqual(without);
    // Examples > C4: its MetaCube entry greyed
    expect(await greyed(page, 'Metagenomic samples')).toBe(true);

    // This browser keeps the choice: after a reload nothing of it loads (the
    // first start-up over first: a reload during it cuts its data loads short)
    await startupOver(page);
    requested.length = 0;
    await page.reload();
    await page.waitForFunction(() => !!window.APP?.menuBar, null, { timeout: 90000 });
    expect(await menusOf(page)).toEqual(without);
    expect(requested).toEqual([]);

    // Ticked: its light entry loads and its menu is back before About
    await openManager();
    await expect(box).not.toBeChecked();
    await box.check();
    await expect(box).toBeEnabled();
    expect(await menusOf(page)).toEqual([
        'logo',
        'file',
        'edit',
        'create',
        'windows',
        'examples',
        'tutorials',
        'metacube',
        'about',
    ]);
    expect(await greyed(page, 'Metagenomic samples')).toBe(false);
    expect(await itemsOf(page, 'examples', [C4, 'Metagenomic samples'])).toEqual(
        await itemsOf(page, 'metacube', ['Examples'])
    );
    expect(requested).toEqual(['metacube/plugin.json', 'metacube/index.js']);
    expect(filterKnownErrors(errors)).toEqual([]);
});

test('Hello world, PRISM’s plugin example: ticked, kept on after a reload; Say hello adds its row once (Outliner, label, Opacity); unticked, the row goes', async ({
    page,
}) => {
    const { errors } = await boot(page);
    await startupOver(page);
    const openManager = () =>
        page.evaluate(() => document.querySelector('.prism-menu-dropdown-item[data-action="plugin-manager"]').click());
    const box = page.locator('.prism-plugin-row[data-plugin="hello-world"] input');
    const sayHello = () =>
        page.evaluate(() => document.querySelector('.prism-menu-dropdown-item[data-action="hello:say"]').click());

    // Kept off by the install: unticked; ticked, its menu comes
    await openManager();
    await expect(box).not.toBeChecked();
    await box.check();
    await expect(box).toBeEnabled();
    expect(await itemsOf(page, 'hello-world', [])).toEqual(['Say hello']);

    // This browser's tick wins over the install's off: on after a reload
    await page.reload();
    await page.waitForFunction(() => !!window.APP?.menuBar, null, { timeout: 90000 });
    await startupOver(page);
    expect(await menusOf(page)).toEqual([
        'logo',
        'file',
        'edit',
        'create',
        'windows',
        'examples',
        'tutorials',
        'metacube',
        'hello-world',
        'about',
    ]);

    // Hello > Say hello, twice: one row, selected, its label over Monaco
    await sayHello();
    await page.waitForFunction(() => window.APP.projectManager.activeDatasetId === 'hello-world');
    await sayHello();
    const r = await page.evaluate(() => ({
        rows: APP.projectManager.getAllDatasets().filter((d) => d.dataSpec === 'hello-world').length,
        outliner: APP.outlinerPanel.fancytree.getNodeByKey('hello-world')?.title,
    }));
    expect(r).toEqual({ rows: 1, outliner: 'Hello world' });
    const label = page.locator('.hello-world-label');
    await expect(label).toHaveText('Hello, world!');
    await expect(label).toBeVisible();

    // Its Opacity slider (Visualization Controls) fades the label
    await page.evaluate(() => {
        const slider = document.querySelector('.prism-panel-dataset-content input[type="range"]');
        slider.value = '0.4';
        slider.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(label).toHaveCSS('opacity', '0.4');

    // Logo > Plugin Manager…: unticked, the row, its label and the Hello menu go
    await openManager();
    await box.uncheck();
    await expect(box).toBeEnabled();
    const gone = await page.evaluate(() => [
        !!APP.projectManager.getDataset('hello-world'),
        !!document.querySelector('.hello-world-label'),
        !!document.querySelector('[data-menu-id="hello-world"]'),
    ]);
    expect(gone).toEqual([false, false, false]);
    expect(filterKnownErrors(errors)).toEqual([]);
});

test('with no plugin listed, no plugin menu and nothing from plugins/', async ({ page }) => {
    const { errors, requested } = await boot(page, []);
    expect(await menusOf(page)).toEqual([
        'logo',
        'file',
        'edit',
        'create',
        'windows',
        'examples',
        'tutorials',
        'about',
    ]);
    expect(requested).toEqual([]);
    expect(filterKnownErrors(errors)).toEqual([]);
});
