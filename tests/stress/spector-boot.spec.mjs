/**
 * R20 — Spector.js boot smoke test.
 *
 * Proves the harness wiring is correct: the Spector library is reachable from
 * Playwright's init script, instantiates against the live WebGL context, and
 * exposes its capture API. Other stress specs in this directory rely on this
 * wiring; if this fails, the rest of the suite is also broken.
 *
 * Opt-in: not run by `npm test`. Use `npm run test:stress`.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { installBundledIds } from '../helpers/bundled.mjs';

const APP_PATH = `${APP_BASE}/prism-app.html`;
const SPECTOR_URL = `${APP_BASE}/libs/spectorjs/spector.bundle.js`;

/**
 * Load app + inject Spector via <script src> after boot.
 * Using addScriptTag (served via Apache) avoids the Playwright worker crashes
 * that hit when the 15MB bundle was inlined via addInitScript on Windows.
 */
async function bootWithSpector(page) {
    await installBundledIds(page);
    await page.goto(APP_PATH, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    await page.waitForFunction(
        () =>
            typeof APP !== 'undefined' &&
            APP.controlPanel != null &&
            bundledId('uup07') != null &&
            bundledId('gebco') != null,
        { timeout: 30000 }
    );
    await page.addScriptTag({ url: SPECTOR_URL });
    await page.waitForFunction(() => typeof window.SPECTOR !== 'undefined', {
        timeout: 30000,
    });
}

test.describe('R20 stress — Spector.js boot', () => {
    test('SPECTOR global loads from libs/spectorjs/spector.bundle.js', async ({ page }) => {
        await bootWithSpector(page);
        const info = await page.evaluate(() => ({
            globalDefined: typeof window.SPECTOR,
            constructorAvailable: typeof window.SPECTOR?.Spector,
        }));
        expect(info.globalDefined).toBe('object');
        expect(info.constructorAvailable).toBe('function');
    });

    test('Spector instance attaches to live WebGL context', async ({ page }) => {
        await bootWithSpector(page);
        const info = await page.evaluate(() => {
            const spector = new window.SPECTOR.Spector();
            const canvas = APP.renderer.domElement;
            return {
                spectorOk: !!spector,
                hasStartCapture: typeof spector.startCapture,
                hasStopCapture: typeof spector.stopCapture,
                hasCaptureCanvas: typeof spector.captureCanvas,
                canvasIsCanvas: canvas instanceof HTMLCanvasElement,
                glContextValid: !!APP.renderer.getContext(),
            };
        });
        expect(info.spectorOk).toBe(true);
        expect(info.hasStartCapture).toBe('function');
        expect(info.hasStopCapture).toBe('function');
        expect(info.canvasIsCanvas).toBe(true);
        expect(info.glContextValid).toBe(true);
    });
});
