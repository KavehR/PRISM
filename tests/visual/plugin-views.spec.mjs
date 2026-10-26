/**
 * How the plugin views look, against the reference images beside this file
 * (page elements only, the 3-D views left out): the MetaCube menu,
 * Visualization Controls' folders for a metagenome, the Outliner's Metacube
 * group, logo > Plugin Manager… and its Unload confirm. An intended look
 * change renews them in the same commit (npx playwright test tests/visual
 * --update-snapshots). Tracked data only, off the network.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { filterKnownErrors } from '../helpers/known-errors.mjs';
import { standInNcbi } from '../helpers/ncbi.mjs';
import { standInOrganismSources } from '../helpers/organisms.mjs';

// Up to 0.1% of an image's pixels may differ (edge smoothing): a dialog
// title's colour change is caught. Headless WebGL draws on the CPU: with
// MetaCube's windows drawing every frame, two steady frames take longer than
// expect's default 5 s.
const LOOK = { maxDiffPixelRatio: 0.001, timeout: 30000 };

// Tall enough for the panels' content to show whole
test.use({ viewport: { width: 1280, height: 1600 } });

test('the plugin views look as their references', async ({ page }) => {
    test.setTimeout(120000);
    // The mega-graph's KEGG categories go through the CORS proxy
    await page.route('**/api/cors-proxy.php/**', (route) => route.fulfill({ contentType: 'text/plain', body: '' }));
    // Legionella's species without sampling sites or records: no row of them in the shots
    await standInNcbi(page);
    await standInOrganismSources(page);
    const errors = [];
    page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
    page.on('pageerror', (err) => errors.push(`PAGE: ${err.message}`));
    await page.goto(`${APP_BASE}/prism-app.html`);
    await page.waitForFunction(
        () =>
            !!window.APP?.menuBar &&
            !!window.APP?.controlFactory &&
            !!document.querySelector('#outliner-panel .fancytree-title'),
        null,
        { timeout: 90000 }
    );
    await page.evaluate(() => document.fonts.ready);
    // The pointer off what is shot (hover looks), on the menu bar's empty part
    const away = () => page.mouse.move(700, 5);

    // The MetaCube menu, open
    await page.locator('[data-menu-id="metacube"] > .prism-menu-trigger').click();
    await away();
    await expect
        .soft(page.locator('[data-menu-id="metacube"] > .prism-menu-dropdown'))
        .toHaveScreenshot('metacube-menu.png', LOOK);
    await page.keyboard.press('Escape');

    // MetaCube > Examples > Legionella, until its dataset is selected
    await page.evaluate(() => {
        const item = [...document.querySelectorAll('[data-menu-id="metacube"] .prism-menu-dropdown-item')].find(
            (el) => el.firstChild?.textContent === 'Legionella — 5-Strain Venn Analysis'
        );
        item.click();
    });
    await page.waitForFunction(
        () => window.APP.projectManager.getActiveDataset()?.dataSpec === 'metagenome' && !!window.APP.metadagPanel,
        null,
        { timeout: 60000 }
    );
    await away();

    // Visualization Controls: the metagenome's folders, then MetaCube's operations
    await expect.soft(page.locator('.prism-panel-dataset-content')).toHaveScreenshot('metagenome-controls.png', LOOK);

    // The Outliner's Metacube group rows
    await page.evaluate(() =>
        window.APP.outlinerPanel.fancytree.getNodeByKey('_group_Metacube').li.setAttribute('data-shot', 'metacube')
    );
    await expect.soft(page.locator('[data-shot="metacube"]')).toHaveScreenshot('outliner-metacube-group.png', LOOK);

    // Logo > Plugin Manager…
    await page.evaluate(() =>
        document.querySelector('.prism-menu-dropdown-item[data-action="plugin-manager"]').click()
    );
    const manager = page.locator('.prism-dialog-content', { hasText: 'Plugin Manager' });
    await expect(manager).toBeVisible();
    await away();
    await expect.soft(manager).toHaveScreenshot('plugin-manager.png', LOOK);

    // Its Unload confirm; MetaCube kept
    await page.locator('.prism-plugin-row[data-plugin="metacube"] input').uncheck();
    const ask = page.locator('.prism-dialog-content', { hasText: 'Unload MetaCube' });
    await expect(ask).toBeVisible();
    await away();
    await expect.soft(ask).toHaveScreenshot('unload-confirm.png', LOOK);
    await ask.locator('.prism-dialog-btn', { hasText: 'Keep MetaCube' }).click();
    expect(filterKnownErrors(errors)).toEqual([]);
});
