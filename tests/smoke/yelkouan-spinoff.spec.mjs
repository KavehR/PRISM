/**
 * E4 smoke: the hand-made Yelkouan spin-off (programs/HMS/Yelkouan_Shearwater)
 * boots against the current PRISM modules without errors.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { filterKnownErrors } from '../helpers/known-errors.mjs';

const PAGE_URL = `${APP_BASE}/programs/HMS/Yelkouan_Shearwater/Yelkouan_Tracking.html`;

test('Yelkouan spin-off loads without errors', async ({ page }) => {
    const errors = [];
    const logs = [];
    page.on('console', (msg) => {
        logs.push(msg.text());
        if (msg.type() === 'error') errors.push(msg.text());
    });
    page.on('pageerror', (err) => errors.push(`PAGE: ${err.message}`));

    await page.goto(PAGE_URL);
    await expect
        .poll(() => logs.some((l) => /Yelkouan Tracking app initialized|Initialization failed/.test(l)), {
            timeout: 30000,
        })
        .toBe(true);
    // Let the deferred viewport sync and first tile/track loads settle.
    await page.waitForTimeout(2000);

    const state = await page.evaluate(() => ({
        running: window.APP?.running === true,
        datasets: window.projectManager?.getDatasetCount() ?? 0,
        tracking: !!window.APP?.trackingRenderer,
    }));
    expect(filterKnownErrors(errors)).toEqual([]);
    expect(state).toEqual({ running: true, datasets: 3, tracking: true });
});
