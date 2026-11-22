/**
 * The terrain's start at the world view (Kaveh 2026-11-13: "start with level 3, to render level 3 as a "welcoming"
 * quick event, and continue to stream to level 5, displaying progressively level 4 and eventually level 5"):
 * GEBCO's level 3 is asked for first and shown whole, at once, then level 4's tiles over it, then level 5's, shown
 * as they arrive (not all at the end), from the view's centre out. The test holds each level's tiles back to see
 * each step.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { installBundledIds } from '../helpers/bundled.mjs';
import { usePlaneWindow } from '../helpers/app-helpers.mjs';

test.setTimeout(180000);

const POLL = { timeout: 60000 };

test('the world view shows level 3, then level 4, then level 5 as its tiles arrive, the centre first', async ({
    page,
}) => {
    // GEBCO's tile requests in order, [level, column, row]; tiles let through per level
    const asked = [];
    const open = { 3: 10, 4: 0, 5: 0 };
    const served = { 3: 0, 4: 0, 5: 0 };
    const waiting = [];
    const letThrough = (z, n) => {
        open[z] = n;
        for (const resume of waiting.splice(0)) resume();
    };
    await page.route(/GEBCO_2024_tile_lz4\/\d+\/\d+\/\d+\.bin$/, async (route) => {
        const [z, x, y] = route
            .request()
            .url()
            .match(/(\d+)\/(\d+)\/(\d+)\.bin$/)
            .slice(1)
            .map(Number);
        asked.push([z, x, y]);
        while (z in open && served[z] >= open[z]) await new Promise((resume) => waiting.push(resume));
        if (z in open) served[z]++;
        await route.continue();
    });
    await installBundledIds(page);
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    // The plane's one-level window under test from its first render, before GEBCO's layer is made (the plane's default is the Quadtree from 2026-11-22)
    await usePlaneWindow(page);
    await page.waitForFunction(() => typeof APP !== 'undefined' && !!APP.layers?.get(bundledId('gebco')), null, POLL);

    // What the terrain shows: slots drawn from their own level-5 tile, from level 4 (one up), from level 3 (two up)
    const shown = () =>
        page.evaluate(() => {
            const dem = APP.layers.get(bundledId('gebco')).renderer;
            const u = dem._atlasMaterial?.uniforms;
            if (!dem._atlasLayerMap || !u) return null;
            const n = u.visibleTileCount.value.x * u.visibleTileCount.value.y;
            const s = { zoom: dem._renderedZoom, own: 0, up1: 0, up2: 0 };
            for (let k = 0; k < n; k++) {
                if (dem._atlasLayerMap[k] >= 0) s.own++;
                else if (dem._atlasParentZDiff[k] === 1) s.up1++;
                else if (dem._atlasParentZDiff[k] === 2) s.up2++;
            }
            return s;
        });
    const where = (s) => (s ? { zoom: s.zoom, own: s.own > 0, up1: s.up1 > 0, up2: s.up2 > 0 } : null);

    // Level 3 whole, at once: with 10 of its 32 tiles in, nothing shows yet (no gaps flat at the mean)
    await expect.poll(() => served[3], POLL).toBe(10);
    await page.waitForTimeout(1000);
    expect(await shown()).toBeNull();
    letThrough(3, Infinity);
    let first = null;
    await expect
        .poll(async () => {
            first = await shown();
            return where(first);
        }, POLL)
        .toEqual({ zoom: 5, own: false, up1: false, up2: true });
    // Level 4 over it
    letThrough(4, Infinity);
    await expect.poll(async () => where(await shown()), POLL).toEqual({ zoom: 5, own: false, up1: true, up2: false });
    // 60 of level 5's tiles: shown while the rest are still held back
    letThrough(5, 60);
    await expect.poll(() => served[5], POLL).toBe(60);
    await expect.poll(async () => where(await shown()), POLL).toEqual({ zoom: 5, own: true, up1: true, up2: false });
    // All of them
    letThrough(5, Infinity);
    await expect.poll(async () => where(await shown()), POLL).toEqual({ zoom: 5, own: true, up1: false, up2: false });
    // Level 3 covered every slot level 5 now fills
    expect(first.up2).toBe((await shown()).own);

    // Asked for a level at a time, level 3's 32 tiles, level 4's 128, then level 5's 512
    const levels = asked.map(([z]) => z);
    const count = (z) => new Set(asked.filter(([v]) => v === z).map(String)).size;
    expect([count(3), count(4), count(5)]).toEqual([32, 128, 512]);
    expect(levels.lastIndexOf(3)).toBeLessThan(levels.indexOf(4));
    expect(levels.lastIndexOf(4)).toBeLessThan(levels.indexOf(5));
    // Level 5 from the view's centre out
    const centre = await page.evaluate(() => {
        const dem = APP.layers.get(bundledId('gebco')).renderer;
        return [(dem.planeSize / 2 - dem.offset.x) / dem.tileSize, (dem.planeSize / 2 - dem.offset.y) / dem.tileSize];
    });
    const away = ([, x, y]) => {
        let dx = (x + 0.5 - centre[0]) % 32;
        if (dx > 16) dx -= 32;
        else if (dx < -16) dx += 32;
        return Math.hypot(dx, y + 0.5 - centre[1]);
    };
    const level5 = asked.filter(([z]) => z === 5).map(away);
    for (const d of level5.slice(0, 4)) expect(d).toBeLessThan(1.5);
    const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
    expect(mean(level5.slice(0, 50))).toBeLessThan(mean(level5.slice(-50)));
});
