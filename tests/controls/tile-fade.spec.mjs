/**
 * Test: tiles eased in as they arrive, in the app (Kaveh 2026-11-23, "a cheap fade in the function that map the tiles
 * when they arrive ... A 0.5 to 1 sec ease fade"; "Relief and drape colours"; src/rendering/tileFade.js). After a jump
 * the Quadtree's new tiles and split nodes fade from the tile drawn there before (none from nothing once it has drawn),
 * the render loop asked for frames as long as they run (app.requestRender(frames, ms)); NASA's Blue Marble draped on
 * the globe's Quadtree the same. No console error.
 */
/* global G */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test.setTimeout(180000);

/** In the page (window.G): the quadtree, the views, its page table's and a drape map's fading entries */
const HELPERS = () => {
    const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
    window.G = {
        sleep,
        q: () => APP.terrainDem()._globeQuadtree,
        /** The plane's data viewport over a box, as a recipe or Go to layer sets it */
        view(lonMin, lonMax, latMin, latMax) {
            const vm = APP.viewportManager;
            vm.setViewportFromGeo(lonMin, lonMax, latMin, latMax);
            vm.recreateTexture?.();
            vm.onViewportChanged?.();
        },
        /** The plane's camera at `position` looking at `target` (world units) */
        pose(position, target) {
            const c = APP.controls;
            c.target.set(...target);
            c.object.position.set(...position);
            c.object.up.set(0, 1, 0);
            c.object.lookAt(c.target);
            c.syncFromCamera?.();
            c.update();
            APP.syncCamera();
        },
        /**
         * A table's entries fading now (texels r, g, b, a: tileFade.js): from a tile (an own read's g, a borrowed
         * read's packed r) or from nothing; `from`: the first texel past the map's heads
         */
        fading(data, from = 0) {
            const now = performance.now() / 1000;
            const out = { entries: 0, fading: 0, fromTile: 0, fromNothing: 0 };
            for (let i = from * 4; i < data.length; i += 4) {
                const [r, g, , a] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
                if ((r < 0 && g < 0) || (r === 0 && g === 0 && a === 0)) continue;
                out.entries++;
                if (!(now - a < 0.6)) continue;
                out.fading++;
                if (r <= -2 || (r >= 0 && g >= 0)) out.fromTile++;
                else out.fromNothing++;
            }
            return out;
        },
        /**
         * Sampled every animation frame for `ms`: the most entries seen fading at once, and any seen from nothing
         * @param {() => Float32Array|null} data
         */
        async watch(data, ms, from = 0) {
            const t0 = performance.now();
            let most = { fading: 0 };
            let fromNothing = 0;
            while (performance.now() - t0 < ms) {
                await new Promise((done) => requestAnimationFrame(done));
                const d = data();
                if (!d) continue;
                const s = G.fading(d, from);
                if (s.fading > most.fading) most = s;
                fromNothing = Math.max(fromNothing, s.fromNothing);
            }
            return { most, fromNothing };
        },
    };
};

/** No console error the test did not expect (known ones filtered) */
async function expectNoErrors(page) {
    const { filterKnownErrors } = await import('../helpers/known-errors.mjs');
    expect(filterKnownErrors(page._prismConsoleErrors)).toEqual([]);
}

test.beforeEach(async ({ prismPage: page }) => {
    await page.evaluate(HELPERS);
    await page.waitForFunction(() => !!APP.terrainDem?.()?._tileAtlas, null, { timeout: 60000 });
    // The boot's end (its last step sets the camera's pose): set when every dataset is in
    await page.waitForFunction(() => typeof APP.handleExampleLoad === 'function', null, { timeout: 120000 });
});

test("after a jump the Quadtree's tiles ease in from the tile drawn there before, never from nothing; frames asked for as long as they run", async ({
    prismPage: page,
}) => {
    const r = await page.evaluate(async () => {
        const { TILE_FADE_S } = await import('./src/rendering/tileFade.js');
        // The frames the page is asked for, with a duration (the fades')
        const asked = [];
        const request = APP.requestRender;
        APP.requestRender = (frames, ms) => {
            if (ms > 0) asked.push(ms);
            return request(frames, ms);
        };
        try {
            // The plane's world from the start camera, its tiles in
            G.view(-180, 180, -90, 90);
            G.pose([2, 1.5, 2], [0, 0, 0]);
            await G.watch(() => G.q()?._drawn?.table?.data ?? null, 4000);
            asked.length = 0;
            // Close over the Alps: new tiles come, nodes split
            G.view(5, 15, 42, 50);
            G.pose([0, 0.6, 0.8], [0, 0, 0]);
            const seen = await G.watch(() => G.q()?._drawn?.table?.data ?? null, 12000);
            return { seconds: TILE_FADE_S, seen, asked: [...asked] };
        } finally {
            APP.requestRender = request;
        }
    });
    // Entries eased in, each from the tile drawn there before
    expect(r.seen.most.fading).toBeGreaterThan(20);
    expect(r.seen.most.fromTile).toBe(r.seen.most.fading);
    expect(r.seen.fromNothing).toBe(0);
    // Frames asked for while they ran, never longer than a fade
    expect(r.asked.length).toBeGreaterThan(0);
    expect(Math.max(...r.asked)).toBeLessThanOrEqual(r.seconds * 1000 + 1);
    await expectNoErrors(page);
});

test("NASA's Blue Marble draped on the globe's Quadtree: its cells ease in from the tile drawn there before as the camera closes in", async ({
    prismPage: page,
}) => {
    const r = await page.evaluate(async () => {
        APP.setProjection('spherical', { user: true });
        await G.sleep(1500);
        await APP.bundles.step('blueMarble');
        let tiles = null;
        for (let i = 0; i < 150 && !tiles; i++) {
            await G.sleep(200);
            for (const [id, layer] of APP.layers.entries()) {
                const name = APP.projectManager.getDataset(id)?.name ?? '';
                if (layer.drapeTiles && /BlueMarble/i.test(name)) tiles = layer.drapeTiles;
            }
        }
        if (!tiles) return { error: 'no Blue Marble layer' };
        const { DRAPE_LEVELS } = await import('./src/rendering/renderers/GlobeQuadtree.js');
        // The map's cells past its heads (four layers' levels)
        const heads = 4 * DRAPE_LEVELS;
        // Its first map in, then the camera closer over the Mediterranean (finer cells come)
        await G.watch(() => tiles._qtData, 5000, heads);
        APP.navigationHelpers.navigateToGeoBounds(5, 25, 34, 44);
        const seen = await G.watch(() => tiles._qtData, 12000, heads);
        return { seen };
    });
    expect(r.error).toBeUndefined();
    expect(r.seen.most.fading).toBeGreaterThan(10);
    expect(r.seen.most.fromTile).toBe(r.seen.most.fading);
    expect(r.seen.fromNothing).toBe(0);
    await expectNoErrors(page);
});
