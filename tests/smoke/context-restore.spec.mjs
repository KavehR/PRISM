/**
 * A WebGL context lost and restored during boot (a GPU hiccup): the restore
 * leaves the start to the boot (src/app/SceneFactory.js), so drawing begins
 * once, after the page's panels — no errors, one render loop.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { filterKnownErrors } from '../helpers/known-errors.mjs';

test('a WebGL context lost and restored during boot: one render loop, no errors', async ({ page }) => {
    const errors = [];
    page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
    page.on('pageerror', (err) => errors.push(`PAGE: ${err.message}`));
    await page.addInitScript(() => {
        // The render loop's frames (Prism.js animate), counted
        window.__animateCalls = 0;
        const raf = window.requestAnimationFrame.bind(window);
        const counted = (cb) => (time) => {
            window.__animateCalls++;
            cb(time);
        };
        window.requestAnimationFrame = (cb) => raf(cb.name === 'animate' ? counted(cb) : cb);
        // Once the boot can draw but has not started: lose the map's context,
        // restore it 50 ms later
        const poll = () => {
            const app = window.APP;
            if (!app?.renderer || typeof app.startRenderLoop !== 'function') return void setTimeout(poll, 5);
            const state = (window.__restore = { missed: !!app.running, lost: false, restored: false });
            if (state.missed) return;
            const canvas = app.renderer.domElement;
            canvas.addEventListener('webglcontextlost', () => (state.lost = true));
            canvas.addEventListener('webglcontextrestored', () => (state.restored = true));
            const ext = app.renderer.getContext().getExtension('WEBGL_lose_context');
            ext.loseContext();
            setTimeout(() => ext.restoreContext(), 50);
        };
        poll();
    });
    await page.goto(`${APP_BASE}/prism-app.html`);
    await page.waitForFunction(
        () => !!window.APP?.menuBar && !!window.APP?.controlFactory && window.APP.running && window.__restore?.restored,
        null,
        { timeout: 90000 }
    );

    // Render-loop frames per frame of the page: one loop draws once a frame
    const perFrame = await page.evaluate(async () => {
        const start = window.__animateCalls;
        let frames = 0;
        await new Promise((resolve) => {
            const tick = () => (++frames >= 30 ? resolve() : requestAnimationFrame(tick));
            requestAnimationFrame(tick);
        });
        return (window.__animateCalls - start) / frames;
    });
    expect(await page.evaluate(() => window.__restore)).toEqual({ missed: false, lost: true, restored: true });
    expect(perFrame).toBeGreaterThan(0.5);
    expect(perFrame).toBeLessThan(1.5);
    expect(filterKnownErrors(errors)).toEqual([]);
});
