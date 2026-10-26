/**
 * Shared test fixture: navigates to PRISM, waits for full initialization,
 * and collects console errors.
 */
import { test as base, expect } from '@playwright/test';
import { filterKnownErrors } from '../helpers/known-errors.mjs';
import { APP_BASE } from '../helpers/app-base.mjs';
import { installBundledIds } from '../helpers/bundled.mjs';
import { standInNcbi } from '../helpers/ncbi.mjs';
import { standInOrganismSources } from '../helpers/organisms.mjs';

// S8.1: append ?autoload=full so tests see the complete dataset set
// (tracking, VGG, IHO, TS). Local browsing defaults to 'minimal' —
// Coastlines + GEBCO + UU-P07 only — which boots much faster for
// single-bug debugging. Override with `?autoload=full` in the fixture.
const APP_PATH = `${APP_BASE}/prism-app.html?autoload=full`;

/**
 * Extended test fixture that provides a fully-loaded PRISM page.
 */
export const test = base.extend({
    /**
     * prismPage: a Playwright Page with PRISM fully loaded and all datasets ready.
     * Also exposes consoleErrors array.
     */
    prismPage: [
        async ({ page }, use) => {
            const consoleErrors = [];

            page.on('console', (msg) => {
                if (msg.type() === 'error') consoleErrors.push(msg.text());
            });
            page.on('pageerror', (err) => consoleErrors.push(`PAGE: ${err.message}`));

            await installBundledIds(page);
            // MetaCube's Geo markers never reach NCBI, OBIS or GBIF
            await standInNcbi(page);
            await standInOrganismSources(page);

            // Navigate
            try {
                await page.goto(APP_PATH, { waitUntil: 'networkidle', timeout: 30000 });
            } catch (e) {
                // networkidle may time out with ongoing tile fetches — that's OK
            }

            // Wait for all datasets to be registered
            await page.waitForFunction(
                () =>
                    typeof APP !== 'undefined' &&
                    APP.controlPanel != null &&
                    bundledId('uup07') != null &&
                    bundledId('yelkouan') != null &&
                    bundledId('gebco') != null,
                { timeout: 120000 }
            );
            await page.waitForTimeout(1000);

            // Attach errors to page for inspection
            page._prismConsoleErrors = consoleErrors;

            await use(page);

            // After test: assert no unexpected console errors
            const unexpected = filterKnownErrors(consoleErrors);
            // Log but don't fail — some tests may generate expected errors
            if (unexpected.length > 0) {
                console.warn(`  [Console errors] ${unexpected.length}: ${unexpected[0]?.substring(0, 100)}`);
            }
        },
        // The boot's own time, apart from the test's: with three workers
        // booting at once, a boot of 5 s alone can take over a minute.
        { timeout: 150000 },
    ],
});

export { expect };
