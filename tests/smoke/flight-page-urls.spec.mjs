/**
 * H01: the bathymetric flight page loads its code, fonts and data from this
 * checkout — relative page URLs plus the data root — whatever its path.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

test('flight page loads code and data from this checkout', async ({ page }) => {
    test.setTimeout(120000);
    const errors = [];
    const requests = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('request', (req) => requests.push(req.url()));

    await page.goto(`${APP_BASE}/programs/bathymetric-flight/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window._flightApp?.terrain?.ready === true, null, { timeout: 60000 });

    const root = new URL(`${APP_BASE}/`, page.url()).href;
    const local = requests.filter((u) => u.startsWith(new URL(page.url()).origin));
    for (const rel of [
        'libs/three.js-master/build/three.module.min.js',
        'src/spinoffs/bathymetric-flight/main.js',
        'data/GEBCO_2024_metadata.json',
    ]) {
        expect(local).toContain(root + rel);
    }
    expect(local.filter((u) => !u.startsWith(root))).toEqual([]);
    expect(errors).toEqual([]);
});
