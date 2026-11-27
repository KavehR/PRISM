/**
 * prism-app on the shared app links (src/app/App.js, step 5 piece 8): a held
 * arrow key pans the data viewport frame by frame; the status bar's centre
 * and every layer follow, the DEMs render at once when the key is released
 * and the coastline tiles around the view load once panning has paused.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

test.setTimeout(120000);

test('a held arrow key pans the viewport; the status centre and the layers follow, DEMs settle, coastline tiles prefetch', async ({
    page,
}) => {
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () =>
            typeof APP !== 'undefined' &&
            APP.running &&
            !!APP.datasetEventRouter &&
            !document.querySelector('.prism-splash') &&
            [...(APP.layers?.values() ?? [])].some((l) => typeof l.settle === 'function'),
        null,
        { timeout: 90000 }
    );
    const before = await page.evaluate(() => {
        // A regional view, as a saved view gives (the whole world leaves no room to pan)
        APP.viewportManager.setViewportToRange(0, 40, 20, 50);
        APP.viewportManager.recreateTexture();
        // Count what the viewport's hooks ask of the layers
        window.__asked = { settle: 0, prefetch: 0 };
        for (const layer of APP.layers.values()) {
            for (const name of ['settle', 'prefetch']) {
                if (typeof layer[name] !== 'function') continue;
                const own = layer[name].bind(layer);
                layer[name] = (...args) => {
                    window.__asked[name]++;
                    return own(...args);
                };
            }
        }
        return {
            lonMin: APP.viewportManager.getSubRectDims().lonMin,
            status: [...document.querySelectorAll('#status-position .position-input')]
                .map((input) => input.value)
                .join(),
        };
    });

    await page.evaluate(() => (APP.viewportManager.keys.ArrowRight = true));
    await page.waitForFunction((lon) => APP.viewportManager.getSubRectDims().lonMin > lon + 1, before.lonMin, {
        timeout: 20000,
    });
    await page.evaluate(() => (APP.viewportManager.keys.ArrowRight = false));
    await page.waitForFunction(() => window.__asked.settle > 0 && window.__asked.prefetch > 0, null, {
        timeout: 20000,
    });

    const after = await page.evaluate(() => {
        const coast = [...APP.layers.values()].find((l) => typeof l.prefetch === 'function' && l._view);
        return {
            lonMin: APP.viewportManager.getSubRectDims().lonMin,
            status: [...document.querySelectorAll('#status-position .position-input')]
                .map((input) => input.value)
                .join(),
            coastLonMin: coast._view.lonMin,
        };
    });
    expect(after.lonMin).toBeGreaterThan(before.lonMin);
    expect(after.status).not.toBe(before.status);
    // The coastlines were handed the view as it ended
    expect(after.coastLonMin).toBe(after.lonMin);
});
