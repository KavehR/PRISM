/**
 * PRISM's API example page, programs/hello-world/: it boots its manifest
 * (GEBCO, the HD coastlines shown, a dataset of its own type) and writes
 * "Hello, world!" over CIESM in Monaco, hidden while its layer's view leaves
 * Monaco. A failure here: the example to bring up to date with the API. (The
 * plugin example: plugins.spec.mjs.)
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { filterKnownErrors } from '../helpers/known-errors.mjs';

/** The page's console errors, from now on */
function errorsOf(page) {
    const errors = [];
    page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
    page.on('pageerror', (err) => errors.push(`PAGE: ${err.message}`));
    return errors;
}

test('programs/hello-world/: its manifest booted, "Hello, world!" over Monaco, hidden while its view leaves Monaco', async ({
    page,
}) => {
    const errors = errorsOf(page);
    await page.goto(`${APP_BASE}/programs/hello-world/`);
    await page.waitForFunction(() => window.APP?.booted === true, null, { timeout: 90000 });
    const r = await page.evaluate(() => ({
        datasets: Object.fromEntries(
            APP.projectManager.getAllDatasets().map((d) => [d.name, [d.dataSpec, d.visualization.visible]])
        ),
        view: Object.values(APP.viewportManager.getEffectiveLatLonRange()).map(Math.round),
    }));
    expect(r.datasets).toEqual({
        Coastlines: ['coastlines', false],
        'Coastlines HD': ['coastlines', true],
        GEBCO_2024: ['dem', true],
        'Hello world': ['hello', true],
    });
    // The manifest's view: the Mediterranean (lonMin, lonMax, latMin, latMax)
    expect(r.view).toEqual([-6, 37, 30, 46]);
    const label = page.locator('.hello-label');
    await expect(label).toHaveText('Hello, world!');
    await expect(label).toBeVisible();

    // Its layer given a view east of Monaco (as the arrow keys would): hidden; the page's view again: shown
    await page.evaluate(() => {
        APP.layers
            .get('hello-world')
            .setViewport({ lonMin: 10, lonMax: 37, latMin: 30, latMax: 46, scaleX: 2, scaleZ: 1.2 });
        APP.requestRender(3);
    });
    await expect(label).toBeHidden();
    await page.evaluate(() => {
        APP.layers.get('hello-world').setViewport(APP.viewportManager.getSubRectDims());
        APP.requestRender(3);
    });
    await expect(label).toBeVisible();
    expect(filterKnownErrors(errors)).toEqual([]);
});
