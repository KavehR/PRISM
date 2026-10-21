/**
 * Integration tests for the Performance Monitor in the Bathymetric Flight spin-off.
 *
 * 3 focused tests: renderer/mode/lifecycle, input isolation, forced-unavailable N/A.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { FLIGHT_TEST_TIMEOUT, clickCanvas } from '../helpers/flight-helpers.mjs';

const FLIGHT_URL = `${APP_BASE}/programs/bathymetric-flight/`;

test.describe.configure({ timeout: FLIGHT_TEST_TIMEOUT });

async function waitForFlight(page, timeout = 45000) {
    try {
        await page.waitForFunction(
            () => window._flightApp?.terrain?.ready === true &&
                  window._flightApp?.terrain?._tilesRendered === true,
            null,
            { timeout }
        );
    } catch {
        const diag = await page.evaluate(() => {
            const app = window._flightApp;
            if (!app) return { stage: 'no-app' };
            return {
                ready: app.terrain?._ready,
                tilesRendered: app.terrain?._tilesRendered,
                hasDem: !!app.terrain?.dem,
            };
        });
        throw new Error(`waitForFlight timeout — state: ${JSON.stringify(diag)}`);
    }
    await page.waitForTimeout(1500);
    await page.evaluate(() => {
        const nav = window._flightApp.nav;
        if (nav.paused) nav.paused = false;
        nav._frozen = false;
    });
}

test.describe('Bathymetric Flight — Performance Monitor', () => {
    test.describe.configure({ mode: 'serial' });

    test('renderer counters, mode cycling, hidden pause, dispose', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        // Show perfMonitor
        await page.click('#perf-toggle');

        // Poll until a full stats refresh completes (fps > 0 means the
        // 100ms update cycle ran, not just a single begin/end frame)
        await expect.poll(() => page.evaluate(
            () => window._flightApp.perfMonitor.fps
        ), { timeout: 5000 }).toBeGreaterThan(0);

        // Verify renderer identity and live counters
        const info = await page.evaluate(() => {
            const pm = window._flightApp.perfMonitor;
            const renderer = window._flightApp.APP.renderer;
            const ri = renderer.info.render;
            return {
                triangles: ri.triangles,
                isVisible: pm.isVisible(),
                modes: pm.modes,
                sameRenderer: pm.threeRenderer === renderer,
                sameGl: pm.gl === renderer.getContext(),
            };
        });
        expect(info.triangles).toBeGreaterThan(0);
        expect(info.isVisible).toBe(true);
        expect(info.sameRenderer).toBe(true);
        expect(info.sameGl).toBe(true);
        expect(info.modes).toContain('potential');

        // Mode cycling: click .prism-perf-mode label (starting 'all' → wraps to 'fps')
        await page.click('.prism-perf-mode');
        const modeAfter = await page.evaluate(
            () => window._flightApp.perfMonitor.options.mode
        );
        expect(modeAfter).toBe('fps');

        // Hide: frameCount must freeze (begin/end skipped when not visible)
        await page.click('#perf-toggle');
        const fcFrozen = await page.evaluate(
            () => window._flightApp.perfMonitor.frameCount
        );
        await page.waitForTimeout(500);
        const fcStill = await page.evaluate(
            () => window._flightApp.perfMonitor.frameCount
        );
        expect(fcStill).toBe(fcFrozen);

        // Dispose: element removed, GL refs nulled
        const cleanup = await page.evaluate(() => {
            const pm = window._flightApp.perfMonitor;
            const hadParent = !!pm.element?.parentNode;
            window._flightApp.dispose();
            return {
                hadParent,
                element: pm.element,
                gl: pm.gl,
                renderer: pm.threeRenderer,
            };
        });
        expect(cleanup.hadParent).toBe(true);
        expect(cleanup.element).toBeNull();
        expect(cleanup.gl).toBeNull();
        expect(cleanup.renderer).toBeNull();
    });

    test('input isolation with held-key release', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        // Click canvas so keyboard events start there (not Canvas.focus())
        await clickCanvas(page);

        // Hold R (zoom out) — nav._zoomInput should become +1. The key waits
        // for the page's busy main thread: with three flight pages at once a
        // frame takes seconds.
        await page.keyboard.down('KeyR');
        await expect.poll(() => page.evaluate(
            () => window._flightApp.nav._zoomInput
        ), { timeout: 15000 }).toBe(1);

        // Show perfMonitor, click its body to steal focus (mousedown → element.focus())
        await page.click('#perf-toggle');
        await page.click('.prism-perf-monitor');

        // Keydown while panel focused must NOT reach DesktopInput (stopPropagation)
        const speedBefore = await page.evaluate(() => window._flightApp.nav.forwardSpeed);
        await page.keyboard.press('KeyW');
        const speedAfter = await page.evaluate(() => window._flightApp.nav.forwardSpeed);
        expect(speedAfter).toBe(speedBefore);

        // Release R — keyup must reach document for held-key cleanup
        // (panel isolates keydown only, not keyup)
        await page.keyboard.up('KeyR');
        await expect.poll(() => page.evaluate(() => ({
            pressed: window._flightApp.input._pressed.has('KeyR'),
            zoom: window._flightApp.nav._zoomInput,
        })), { timeout: 15000 }).toEqual({ pressed: false, zoom: 0 });
    });

    test('forced unavailable GPU timer and heap show N/A values', async ({ page }) => {
        // Neuter GPU timer extension and performance.memory before page loads
        await page.addInitScript(() => {
            // Override memory getter to return undefined (simulate Firefox)
            Object.defineProperty(Performance.prototype, 'memory', {
                get: () => undefined,
                configurable: true,
            });
            // Block both GPU timer query extensions (WebGL2 and WebGL1 variant)
            const _origGetExt = WebGL2RenderingContext.prototype.getExtension;
            WebGL2RenderingContext.prototype.getExtension = function(name) {
                if (name === 'EXT_disjoint_timer_query_webgl2' ||
                    name === 'EXT_disjoint_timer_query') return null;
                return _origGetExt.call(this, name);
            };
        });

        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        // Show and wait for a display update cycle
        await page.click('#perf-toggle');
        const panel = page.locator('.prism-perf-monitor');
        await expect.poll(() => panel.innerHTML(), { timeout: 5000 })
            .toContain('prism-perf-stat');

        // Verify internal flags reflect unavailability
        const flags = await page.evaluate(() => {
            const pm = window._flightApp.perfMonitor;
            return {
                gpuTimerSupported: pm.gpuTimerSupported,
                jsHeapSupported: pm.jsHeapSupported,
            };
        });
        expect(flags.gpuTimerSupported).toBe(false);
        expect(flags.jsHeapSupported).toBe(false);

        // Verify N/A content in panel HTML (not just label presence)
        const html = await panel.innerHTML();
        expect(html).toMatch(/GPU<\/span>\s*<span[^>]*>N\/A<\/span>/);
        expect(html).toMatch(/VRAM<\/span>\s*<span[^>]*>N\/A<\/span>/);
        expect(html).toMatch(/JS Heap<\/span>\s*<span[^>]*>N\/A<\/span>/);
    });
});
