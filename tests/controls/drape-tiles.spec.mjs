/**
 * The per-tile drape in the app (Kaveh 2026-11-14, "per-tile drape"): NASA's Blue Marble draped on GEBCO is read
 * tile by tile in the terrain's shader, no picture made. At the whole-world view it is level 5 (GEBCO's level
 * plus one, 2048 tiles, would not fit: "Mipmaps, world at level 5"); on a narrow view one level finer than GEBCO,
 * lying exactly where its single picture lay (the best shift between the two images is none); with C6's Depth
 * colours, three layers read together, bottom to top; Blue Marble hidden, the Depth colours keep GEBCO's colours
 * under their clear pixels.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { installBundledIds } from '../helpers/bundled.mjs';

test.setTimeout(240000);

const POLL = { timeout: 90000 };

test.beforeEach(async ({ page }) => {
    await installBundledIds(page);
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof APP !== 'undefined' && !!APP.layers?.get(bundledId('gebco')), null, POLL);
    await page.evaluate(() => {
        /** The draped layers, bottom to top as made */
        window.draped = () => [...APP.layers.values()].filter((layer) => layer.draped);
        /** What the terrain's plane reads: its draped tiles' layers and levels, its shader's state */
        window.drapeState = () => {
            const dem = APP.layers.get(bundledId('gebco')).renderer;
            const u = dem._atlasMaterial.uniforms;
            const layers = window.draped().filter((layer) => layer.shown);
            const tiles = layers[0]?.drapeTiles;
            return {
                zoom: dem._renderedZoom,
                perTile: layers.map((layer) => layer.renderer.perTile),
                levels: tiles?.levels ?? [],
                count: u.drapeCount.value,
                keepsGround: u.drapeKeepsGround.value,
                held: tiles?.atlas?.size ?? 0,
                // No picture on the plane: no canvas made, the single overlay off
                pictures: layers.filter((layer) => layer.renderer._tileCanvas).length,
                overlay: u.overlayOpacity.value,
            };
        };
        /** Every asked tile in and uploaded: nothing pending, queued or waiting to upload, for a while */
        window.drapeSettled = async () => {
            let calm = 0;
            for (let i = 0; i < 600 && calm < 6; i++) {
                await new Promise((done) => setTimeout(done, 100));
                const busy = window.draped().some((layer) => {
                    const r = layer.renderer;
                    return r._tilePending.size || r._fetchQueue.length || layer.drapeTiles?._uploads.length;
                });
                calm = busy ? 0 : calm + 1;
            }
            return calm >= 6;
        };
    });
});

test('Blue Marble at the world view: read tile by tile at level 5, no picture; a narrow view one level finer than GEBCO', async ({
    page,
}) => {
    await page.evaluate(() => APP.bundles.step('nasaBlueMarble'));
    expect(await page.evaluate(() => window.drapeSettled())).toBe(true);
    const world = await page.evaluate(() => window.drapeState());
    expect(world).toMatchObject({ zoom: 5, perTile: [true], levels: [5], count: 1, pictures: 0, overlay: 0 });
    // Level 5's 512 tiles (and the coarse level 3's 32 first)
    expect(world.held).toBeGreaterThanOrEqual(512);

    await page.evaluate(() => {
        APP.viewportManager.setViewportFromGeo(0, 40, 28, 48);
        APP.viewportManager.recreateTexture?.();
    });
    await expect.poll(() => page.evaluate(() => window.drapeState().zoom), POLL).toBe(6);
    expect(await page.evaluate(() => window.drapeSettled())).toBe(true);
    expect(await page.evaluate(() => window.drapeState())).toMatchObject({
        zoom: 6,
        levels: [7],
        count: 1,
        pictures: 0,
    });
});

test('on a narrow view the tiles lie where the single picture lay: the best shift between the two images is none', async ({
    page,
}) => {
    await page.evaluate(() => APP.bundles.step('nasaBlueMarble'));
    await page.evaluate(() => {
        APP.viewportManager.setViewportFromGeo(0, 40, 28, 48);
        APP.viewportManager.recreateTexture?.();
    });
    await expect.poll(() => page.evaluate(() => window.drapeState().zoom), POLL).toBe(6);
    expect(await page.evaluate(() => window.drapeSettled())).toBe(true);
    const r = await page.evaluate(async () => {
        const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
        const dem = APP.layers.get(bundledId('gebco')).renderer;
        const [layer] = window.draped();
        // The camera close over the plane's middle: about a texel a pixel, where both draw their finest pixels
        // (farther, the tiles' mipmaps smooth what the picture's single level does not)
        const target = APP.controls.target;
        APP.camera.position.lerp(target, 0.85);
        APP.camera.updateMatrixWorld();
        APP.controls.update();
        /** The 3-D view drawn now, read back at once: its grey levels */
        const grey = () => {
            const R = APP.renderer;
            R.render(APP.scene, APP.camera);
            const gl = R.getContext();
            const w = gl.drawingBufferWidth;
            const h = gl.drawingBufferHeight;
            const px = new Uint8Array(w * h * 4);
            gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
            const g = new Float32Array(w * h);
            for (let i = 0; i < w * h; i++) g[i] = 0.299 * px[4 * i] + 0.587 * px[4 * i + 1] + 0.114 * px[4 * i + 2];
            return { w, h, g };
        };
        const tiles = grey();
        // The same view from its single picture (the path before the per-tile drape), the same tiles cached
        layer.renderer.perTile = false;
        dem.setDrapeTiles(null);
        layer._composited = false;
        layer._firstComposite();
        await sleep(1500);
        const pictureLevel = layer.renderer._lastCompositedZoom;
        const picture = grey();
        // Back to the tiles
        layer.setVisible(true);
        // The plane's middle, where it covers the view: mean grey difference at shifts of up to 2 pixels
        const { w, h } = tiles;
        const x0 = Math.round(w * 0.4);
        const x1 = Math.round(w * 0.6);
        const y0 = Math.round(h * 0.4);
        const y1 = Math.round(h * 0.6);
        const diffs = [];
        for (let dy = -2; dy <= 2; dy++) {
            for (let dx = -2; dx <= 2; dx++) {
                let sum = 0;
                let n = 0;
                for (let y = y0; y < y1; y++) {
                    for (let x = x0; x < x1; x++) {
                        sum += Math.abs(tiles.g[y * w + x] - picture.g[(y + dy) * w + x + dx]);
                        n++;
                    }
                }
                diffs.push({ dx, dy, mean: sum / n });
            }
        }
        diffs.sort((a, b) => a.mean - b.mean);
        const lit = tiles.g.slice(y0 * w, y1 * w).filter((v) => v > 10).length / ((y1 - y0) * w);
        return { pictureLevel, best: diffs[0], next: diffs[1], lit };
    });
    // The picture at the same level as the tiles (GEBCO's 6 + 1)
    expect(r.pictureLevel).toBe(7);
    // The view's middle shows the drape (not the black around the plane)
    expect(r.lit).toBeGreaterThan(0.5);
    // No shift: the same place; the next best (a pixel off) clearly worse
    expect({ dx: r.best.dx, dy: r.best.dy }).toEqual({ dx: 0, dy: 0 });
    expect(r.next.mean).toBeGreaterThan(r.best.mean * 1.5);
});

test("C6's Depth colours over Blue Marble: three layers read together at the world view; Blue Marble hidden, GEBCO's colours under the Depth colours", async ({
    page,
}) => {
    await page.evaluate(async () => {
        await APP.bundles.step('nasaBlueMarble');
        await APP.bundles.step('tsunami');
        APP.viewportManager.setViewportFromGeo(-180, 180, -90, 90);
        APP.viewportManager.recreateTexture?.();
    });
    await expect.poll(() => page.evaluate(() => window.drapeState().count), POLL).toBe(3);
    expect(await page.evaluate(() => window.drapeSettled())).toBe(true);
    const stack = await page.evaluate(() => window.drapeState());
    // All three at level 5 (at level 6 they would be 2880 tiles); Blue Marble, opaque, at the bottom: black under it
    expect(stack).toMatchObject({
        zoom: 5,
        perTile: [true, true, true],
        levels: [5, 5, 5],
        count: 3,
        keepsGround: 0,
        pictures: 0,
        overlay: 0,
    });
    const names = await page.evaluate(() => window.draped().map((layer) => layer.dataset.name));
    expect(names[0]).toContain('BlueMarble');

    const hidden = await page.evaluate(async () => {
        window.draped()[0].setVisible(false);
        await new Promise((done) => setTimeout(done, 300));
        return window.drapeState();
    });
    expect(hidden).toMatchObject({ perTile: [true, true], count: 2, keepsGround: 1, pictures: 0 });
});
