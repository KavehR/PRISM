/**
 * The boot loads what its mode lists in data/autoload.json, the Examples
 * menu is data/examples/index.json, and recipe steps find bundled datasets
 * by their bundle key (H03).
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { installBundledIds } from '../helpers/bundled.mjs';

test.setTimeout(180000);

/** Serve a data file edited by `edit` (in the test, from the real one). */
function editJson(page, pattern, edit) {
    return page.route(pattern, async (route) => {
        const json = await (await route.fetch()).json();
        edit(json);
        await route.fulfill({ contentType: 'application/json', body: JSON.stringify(json) });
    });
}

async function boot(page) {
    await installBundledIds(page);
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () => typeof APP !== 'undefined' && APP.datasetEventRouter != null && !document.querySelector('.prism-splash'),
        null,
        { timeout: 120000 }
    );
}

test('a boot mode loads the bundles it lists', async ({ page }) => {
    await editJson(page, '**/data/autoload.json', (manifest) => {
        manifest.modes.minimal = { label: 'Test', bundles: ['coastlines', 'gebco', 'yelkouan'], select: 'gebco' };
    });
    await boot(page);
    const r = await page.evaluate(() => ({
        yelkouan: !!bundledId('yelkouan'),
        vgg: !!bundledId('vgg'),
        gebcoSelected: !!bundledId('gebco') && projectManager.activeDatasetId === bundledId('gebco'),
    }));
    expect(r).toEqual({ yelkouan: true, vgg: false, gebcoSelected: true });
});

test('the Examples menu is the examples index', async ({ page }) => {
    await editJson(page, '**/data/examples/index.json', (index) => {
        index.items.push({ id: 'examples-test', label: 'Test example', file: 'ciesm-hms.prism' });
    });
    await boot(page);
    const items = await page.evaluate(() =>
        APP.menuBar.options.menus.examples.items.map((i) => [i.id, i.file ?? null])
    );
    expect(items[0]).toEqual(['examples-all-datasets', 'data/examples/all-datasets.prism']);
    expect(items[items.length - 1]).toEqual(['examples-test', 'data/examples/ciesm-hms.prism']);
});

test('recipe steps find bundled datasets by bundle key', async ({ page }) => {
    await boot(page);
    const r = await page.evaluate(async () => {
        const { runExample } = await import('./src/ui/examples/RecipeRunner.js');
        await runExample(APP, {
            recipes: [
                { step: 'dataset.setVisibility', bundle: 'coastlines', visible: true },
                { step: 'dataset.setOpacity', bundle: 'gebco', value: 0.3 },
            ],
        });
        const gebco = projectManager.getDataset(bundledId('gebco'));
        const first = {
            coastlines: projectManager.getDataset(bundledId('coastlines')).visualization.visible,
            gebco: gebco.visualization.opacity,
        };
        // The older form of the GEBCO opacity step
        await runExample(APP, { recipes: [{ step: 'gebco.setOpacity', value: 0.6 }] });
        return { ...first, older: gebco.visualization.opacity };
    });
    expect(r).toEqual({ coastlines: true, gebco: 0.3, older: 0.6 });
});
