/**
 * A lost WebGL context, restored (Kaveh 2026-11-22, "Fix the four new issues"): the page comes back as it was. Before,
 * the terrain drew flat for good (its tile atlas still named the tiles the GPU had lost) and the Performance Monitor
 * logged a warning every frame (its timer's queries belonged to the lost context). Now both atlases are made again
 * empty (src/rendering/TileAtlas.js, DrapeAtlas.js), the terrain uploads again from its tile cache and fetches what
 * only the GPU held (DEMTileRenderer.gpuRestored, GlobeQuadtree.restored), the drape plans again (DrapeTiles), the
 * Performance Monitor asks for its timer again: the same picture, pixel for pixel, on the plane and on the globe, with
 * NASA's Blue Marble draped.
 */
/* global bundledId */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { installBundledIds } from '../helpers/bundled.mjs';

test.setTimeout(240000);

test.beforeEach(async ({ page }) => {
    await installBundledIds(page);
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () => typeof APP !== 'undefined' && APP.booted === true && !!APP.layers?.get(bundledId('gebco')),
        null,
        { timeout: 120000 }
    );
    await page.evaluate(() => APP.bundles.step('nasaBlueMarble'));
    await page.evaluate(() => {
        const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
        /** The terrain's quadtree and the drape: every tile in, nothing asked, queued or uploading, for a while */
        window.settled = async () => {
            const dem = APP.layers.get(bundledId('gebco')).renderer;
            let calm = 0;
            for (let i = 0; i < 900 && calm < 8; i++) {
                await sleep(100);
                const q = dem._globeQuadtree;
                const cv = q.coverage();
                const terrain =
                    cv.inFlight === 0 &&
                    cv.queued === 0 &&
                    !q._commitTimer &&
                    !q._pagesDirty &&
                    cv.withData === cv.nodes;
                const drape = [...APP.layers.values()].some((layer) => {
                    const d = layer.drapeTiles;
                    const r = layer.renderer;
                    return (
                        r?._tilePending?.size ||
                        r?._fetchQueue?.length ||
                        d?._uploads.length ||
                        d?._queued.size ||
                        d?._uploadTimer ||
                        d?._remapTimer ||
                        d?._commitQueued
                    );
                });
                calm = terrain && cv.nodes > 0 && !drape ? calm + 1 : 0;
            }
            return calm >= 8;
        };
        /** The canvas's pixels right after a render (the same task: the drawing buffer still holds them), kept */
        window.shots = {};
        window.shoot = (name) => {
            APP.renderer.render(APP.scene, APP.camera);
            const gl = APP.renderer.getContext();
            const w = gl.drawingBufferWidth;
            const h = gl.drawingBufferHeight;
            const px = new Uint8Array(w * h * 4);
            gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
            window.shots[name] = { w, h, px };
        };
        /** Two shots: the share of pixels differing by more than 8 in a channel, the largest difference */
        window.differ = (one, two) => {
            const a = window.shots[one];
            const b = window.shots[two];
            if (a.w !== b.w || a.h !== b.h) return { share: 1, most: 255 };
            let changed = 0;
            let most = 0;
            for (let k = 0; k < a.px.length; k += 4) {
                const d = Math.max(
                    Math.abs(a.px[k] - b.px[k]),
                    Math.abs(a.px[k + 1] - b.px[k + 1]),
                    Math.abs(a.px[k + 2] - b.px[k + 2])
                );
                if (d > 8) changed++;
                if (d > most) most = d;
            }
            return { share: changed / (a.px.length / 4), most };
        };
        /** Lose the context, then restore it */
        window.loseAndRestore = async () => {
            const ext = APP.renderer.getContext().getExtension('WEBGL_lose_context');
            ext.loseContext();
            await sleep(500);
            ext.restoreContext();
        };
        /** Both atlases: tiles held and how many times each was made again */
        window.atlases = () => {
            const dem = APP.layers.get(bundledId('gebco')).renderer;
            const drape = [...APP.layers.values()].find((layer) => layer.drapeTiles)?.drapeTiles?.atlas;
            return {
                terrain: { tiles: dem._tileAtlas.size, generation: dem._tileAtlas.generation },
                drape: { tiles: drape?.size ?? 0, generation: drape?.generation ?? null },
                timer: APP.perfMonitor?.gpuTimerSupported ?? null,
            };
        };
    });
});

/** One loss and restore: how the picture after differs from the one before, both atlases, the WebGL warnings */
async function cycle(page) {
    expect(await page.evaluate(() => window.settled())).toBe(true);
    await page.evaluate(() => window.shoot('before'));
    const held = await page.evaluate(() => window.atlases());
    const warnings = [];
    const listen = (message) => {
        const text = message.text();
        if (/WebGL: |GL_INVALID|THREE\.WebGLProgram/.test(text)) warnings.push(text.slice(0, 160));
    };
    page.on('console', listen);
    await page.evaluate(() => window.loseAndRestore());
    expect(await page.evaluate(() => window.settled())).toBe(true);
    // A few frames drawn (the Performance Monitor times each)
    await page.evaluate(() => {
        APP.requestRender(10);
        return new Promise((done) => setTimeout(done, 500));
    });
    await page.evaluate(() => window.shoot('after'));
    const differ = await page.evaluate(() => window.differ('before', 'after'));
    const restored = await page.evaluate(() => window.atlases());
    page.off('console', listen);
    return { differ, held, restored, warnings };
}

test('a lost context restored, on the plane: the same picture, both atlases filled again, no WebGL warning', async ({
    page,
}) => {
    const r = await cycle(page);
    // Something to compare: the terrain and the drape held tiles before
    expect(r.held.terrain.tiles).toBeGreaterThan(0);
    expect(r.held.drape.tiles).toBeGreaterThan(0);
    // Made again once, and holding tiles again
    expect(r.restored.terrain.generation).toBe(r.held.terrain.generation + 1);
    expect(r.restored.drape.generation).toBe(r.held.drape.generation + 1);
    expect(r.restored.terrain.tiles).toBeGreaterThan(0);
    expect(r.restored.drape.tiles).toBeGreaterThan(0);
    // The Performance Monitor's GPU timer as before (when the browser offers one)
    expect(r.restored.timer).toBe(r.held.timer);
    expect(r.warnings).toEqual([]);
    // Pixel for pixel (before the fix: a flat sheet at the gradient's sea-level colour)
    expect(r.differ.share).toBeLessThan(0.001);
});

test('a lost context restored, on the globe: the same picture, both atlases filled again, no WebGL warning', async ({
    page,
}) => {
    await page.evaluate(() => APP.setProjection('spherical'));
    const r = await cycle(page);
    expect(r.held.terrain.tiles).toBeGreaterThan(0);
    expect(r.held.drape.tiles).toBeGreaterThan(0);
    expect(r.restored.terrain.generation).toBe(r.held.terrain.generation + 1);
    expect(r.restored.drape.generation).toBe(r.held.drape.generation + 1);
    expect(r.restored.terrain.tiles).toBeGreaterThan(0);
    expect(r.restored.drape.tiles).toBeGreaterThan(0);
    expect(r.restored.timer).toBe(r.held.timer);
    expect(r.warnings).toEqual([]);
    expect(r.differ.share).toBeLessThan(0.001);
});
