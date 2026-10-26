/**
 * The install's plugins (data/plugins.json): prism-app imports each one's
 * light entry at start and shows its menu before About. The git copy lists
 * MetaCube; an empty list loads nothing from plugins/. Logo > Plugin
 * Manager… switches one off or on, and this browser keeps the choice.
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

test('MetaCube, listed by the git copy, shows its menu before About, its flyouts nested', async ({ page }) => {
    const { errors, requested } = await boot(page);
    expect(await menusOf(page)).toEqual(['logo', 'file', 'edit', 'create', 'windows', 'examples', 'metacube', 'about']);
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
    // Only its light entry loads at start
    expect(requested).toEqual(['metacube/index.js']);
    expect(filterKnownErrors(errors)).toEqual([]);
});

test('logo > Plugin Manager… lists MetaCube: unticked, it stays off after a reload; ticked, it loads again', async ({
    page,
}) => {
    const { errors, requested } = await boot(page);
    const openManager = () =>
        page.evaluate(() => document.querySelector('.prism-menu-dropdown-item[data-action="plugin-manager"]').click());
    const row = page.locator('.prism-plugin-row[data-plugin="metacube"]');
    const box = row.locator('input');
    const without = ['logo', 'file', 'edit', 'create', 'windows', 'examples', 'about'];

    // Unticked (never opened): its menu goes
    await openManager();
    await expect(row).toContainText('MetaCube');
    await box.uncheck();
    await expect(box).toBeEnabled();
    expect(await menusOf(page)).toEqual(without);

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
    expect(await menusOf(page)).toEqual(['logo', 'file', 'edit', 'create', 'windows', 'examples', 'metacube', 'about']);
    expect(requested).toEqual(['metacube/plugin.json', 'metacube/index.js']);
    expect(filterKnownErrors(errors)).toEqual([]);
});

test('with no plugin listed, no plugin menu and nothing from plugins/', async ({ page }) => {
    const { errors, requested } = await boot(page, []);
    expect(await menusOf(page)).toEqual(['logo', 'file', 'edit', 'create', 'windows', 'examples', 'about']);
    expect(requested).toEqual([]);
    expect(filterKnownErrors(errors)).toEqual([]);
});
