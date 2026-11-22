/**
 * The terrain's plane keeps its drawn size until its new tiles land (Kaveh 2026-11-14: "we quickly see a reduced
 * data viewport for 1 or 2 frames, in which showing a much more zoomed out data", zooming between 368 × 360 and
 * 357 × 358, or 183 × 183 and 172 × 172, DEM z5). At Auto level 5 a view wider than 90° or 180° grows GEBCO's
 * plane (2048, 4096, 8192 px); the mesh was sized from the new plane at once while the shader drew the old one
 * until its next commit, its world half-size (zooming in) or doubled (out). Sized from the plane as drawn, the
 * content keeps its scale through every step, while the new plane's tiles are on their way too.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { installBundledIds } from '../helpers/bundled.mjs';
import { usePlaneWindow } from '../helpers/app-helpers.mjs';

test.setTimeout(180000);

const POLL = { timeout: 90000 };

test("zooming across the plane's sizes: the terrain drawn at the view's scale at every step, between commits too", async ({
    page,
}) => {
    await installBundledIds(page);
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    // The plane's one-level window under test (the plane's default is the Quadtree from 2026-11-22)
    await usePlaneWindow(page);
    await page.waitForFunction(() => APP.layers?.get(bundledId('gebco'))?.renderer?._renderedZoom != null, null, POLL);
    const r = await page.evaluate(async () => {
        const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
        const layer = APP.layers.get(bundledId('gebco'));
        const dem = layer.renderer;
        const vm = APP.viewportManager;
        const u = dem._atlasMaterial.uniforms;
        // What the terrain shows against the view: its mesh's width over the degrees its shader draws on it,
        // as a share of the view's world units per degree (1: drawn at the view's scale)
        const scale = () => {
            const view = layer._view;
            const meshWidth = dem.planeMesh.scale.x * (dem._geoPhysSize ?? dem.planeSize);
            const shownDeg = (u.planeSize.value * 360) / (dem.tileSize * 2 ** dem._renderedZoom);
            return meshWidth / shownDeg / (view.scaleX / (view.lonMax - view.lonMin));
        };
        // A step of the + and − keys (ViewportManager's own per-frame zoom)
        const step = (factor) => {
            vm.zoomViewport(factor);
            vm.recreateTexture();
            vm.onViewportChanged?.();
        };
        for (let i = 0; i < 40; i++) step(1.0309);
        await sleep(4000);
        const sizes = new Set([dem.planeSize]);
        let changes = 0;
        let worst = 1;
        for (const factor of [0.97, 1.0309]) {
            for (let s = 0; s < 90; s++) {
                step(factor);
                sizes.add(dem.planeSize);
                // The new plane on its way: every millisecond until it is drawn
                let waited = 0;
                if (dem.planeSize !== u.planeSize.value) changes++;
                do {
                    const c = scale();
                    if (Math.abs(c - 1) > Math.abs(worst - 1)) worst = c;
                    if (dem.planeSize === u.planeSize.value) break;
                    await sleep(1);
                } while (++waited < 2000);
                await sleep(120);
            }
        }
        return { sizes: [...sizes].sort((a, b) => a - b), changes, worst };
    });
    // In through 180° and 90° and out again: the plane changed size four times
    expect(r.sizes).toEqual([2048, 4096, 8192]);
    expect(r.changes).toBe(4);
    // At the view's scale throughout (was 0.5 zooming in, 2 out, until the commit)
    expect(Math.abs(r.worst - 1)).toBeLessThan(0.01);
});
