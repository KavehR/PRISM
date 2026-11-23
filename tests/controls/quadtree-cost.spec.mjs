/**
 * The terrain Quadtree's cost for each visitor (Kaveh 2026-11-23, "how much the Quadtree may fetch and draw for online
 * visitors ?"; measured: on a screen of twice the density it asked 1.5-4x the tiles, its heaviest frames 6.6-9.4 ms on
 * his RTX 5080 where the old structures took under 1.2, the switch's flight asked 459 tiles its rest dropped).
 * "Count page pixels": its samples a pixel count the page's pixels, so a screen of twice the density draws what a
 * normal one does (the boot's world, the switch's view). "Adapt to the GPU": slow frames take its detail a step down at
 * a time (its samples a pixel and its nodes with them), quick ones back up (src/app/TerrainDetail.js). "No tiles while
 * flying": a camera flight asks for no tile until it lands; the view it lands on then asks for all of its own.
 */
/* global G */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test.setTimeout(240000);

/** In the page (window.G): the terrain's quadtree, its settling, the views, the GEBCO tiles asked for */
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
        /** The globe's data viewport: every longitude, as the switch from the world's plane sets it */
        world() {
            const g = APP.viewportManager.globe;
            g.setState({ lon: 0, lat: 0, width: 360, height: 360 });
            APP.clippingManager.setGlobeClippingToViewport(g.box());
            APP.syncCamera();
        },
        /** Until the quadtree has asked for and shown every tile it wants (each drawn node its own tile) */
        async settle(timeout = 120000) {
            const t0 = performance.now();
            let c = null;
            while (performance.now() - t0 < timeout) {
                await sleep(300);
                const q = G.q();
                if (!q?._active) continue;
                c = q.coverage();
                if (c.inFlight === 0 && c.queued === 0 && !q._pagesDirty && !q._commitTimer && c.withData === c.nodes) {
                    if (c.nodes > 0) return { settled: true, ...c, stats: JSON.parse(JSON.stringify(q.stats)) };
                }
            }
            return { settled: false, ...c, stats: JSON.parse(JSON.stringify(G.q()?.stats ?? {})) };
        },
        /** The GEBCO height tiles asked for since the timings were cleared (resource timings) */
        tiles: () =>
            performance
                .getEntriesByType('resource')
                .filter((e) => /GEBCO_2024_tile_lz4\/\d+\/\d+\/\d+\.bin/.test(e.name)),
        /** Frames asked for while `ok()` is false, at most `ms` */
        async until(ok, ms) {
            const t0 = performance.now();
            while (performance.now() - t0 < ms) {
                APP.requestRender(30);
                if (ok()) return true;
                await sleep(100);
            }
            return ok();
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

test.describe('a screen of twice the density', () => {
    test.use({ viewport: { width: 2000, height: 1031 }, deviceScaleFactor: 2 });

    test("counts the page's pixels: the boot's world 512 L5 nodes, the switch's view as on a normal screen", async ({
        prismPage: page,
    }) => {
        // His 3-D view's 859 rows (page pixels), whatever else the page docks
        const pageRows = () => APP.renderer.domElement.height / APP.renderer.getPixelRatio();
        const rows = await page.evaluate(pageRows);
        if (rows !== 859) {
            await page.setViewportSize({ width: 2000, height: 1031 + 859 - rows });
            await page.waitForFunction(
                () => APP.renderer.domElement.height / APP.renderer.getPixelRatio() === 859,
                null,
                { timeout: 10000 }
            );
        }
        const r = await page.evaluate(async () => {
            const out = { ratio: APP.renderer.getPixelRatio(), dots: APP.renderer.domElement.height };
            // The plane's world from the start camera, as tests/controls/plane-quadtree.spec.mjs draws it
            G.view(-180, 180, -90, 90);
            G.pose([2, 1.5, 2], [0, 0, 0]);
            out.plane = await G.settle();
            out.planeRows = G.q()._rows;
            APP.setProjection('spherical', { user: true });
            await G.sleep(1500);
            G.world();
            out.front = await G.settle();
            out.globeRows = G.q()._rows;
            return out;
        });
        expect(r.ratio).toBe(2);
        expect(r.dots).toBe(1718);
        // Its rows in page pixels on both projections
        expect(r.planeRows).toBe(859);
        expect(r.globeRows).toBe(859);
        // The plane's world at its Auto floor, as on a normal screen
        expect(r.plane.settled).toBe(true);
        expect(r.plane.stats.levels).toEqual({ 5: 512 });
        // The switch's view as tests/controls/globe-quadtree.spec.mjs finds it on a normal screen (on the screen's
        // dots it drew 4,050 nodes, all L7: measured 2026-11-23 at 1600 × 1000)
        expect(r.front.settled).toBe(true);
        expect(r.front.stats.middle).toEqual({ z: 7, data: 7 });
        expect(Object.keys(r.front.stats.levels).sort()).toEqual(['6', '7']);
        expect(r.front.stats.levels[7]).toBeGreaterThan(150);
        expect(r.front.stats.levels[7]).toBeLessThan(300);
        await expectNoErrors(page);
    });
});

test('slow frames take the detail a step down at a time (its samples a pixel and its nodes with them), quick ones back up', async ({
    prismPage: page,
}) => {
    const r = await page.evaluate(async () => {
        // The Mediterranean tilted: low over its south, looking north across it
        G.view(0, 40, 25, 45);
        await G.sleep(500);
        G.pose([0, 0.35, 1.2], [0, 0, -0.3]);
        const full = await G.settle();
        const q = G.q();
        const detail = APP.terrainDetail;
        const out = {
            adaptDefault: detail.adapt,
            full: { settled: full.settled, spp: q.stats.spp, nodes: q.leaves.length },
        };
        // Under automation it adapts only when asked; the frames' GPU time as a slow card's (a monitor standing in
        // for the Performance Monitor: its timer query read as the render loop reads it)
        detail.adapt = true;
        const monitor = APP.perfMonitor;
        const slowCard = { gpuTimerSupported: true, gpuTime: 40 };
        for (const name of ['begin', 'beginRender', 'beginGpuTimer', 'endGpuTimer', 'endRender', 'end']) {
            slowCard[name] = () => {};
        }
        APP.perfMonitor = slowCard;
        try {
            out.down = await G.until(() => detail.step >= 2, 10000);
            out.slow = { step: detail.step, spp: q.stats.spp, nodes: q.leaves.length };
            slowCard.gpuTime = 5;
            out.up = await G.until(() => detail.step === 0, 20000);
            out.quick = { spp: q.stats.spp, nodes: q.leaves.length };
        } finally {
            APP.perfMonitor = monitor;
            detail.adapt = false;
        }
        return out;
    });
    expect(r.adaptDefault).toBe(false);
    expect(r.full.settled).toBe(true);
    expect(r.full.spp).toBe(8);
    // Two steps down: half the samples a pixel at most, about a quarter of the nodes
    expect(r.down).toBe(true);
    expect(r.slow.spp).toBeLessThanOrEqual(4 + 1e-9);
    expect(r.slow.nodes).toBeLessThan(r.full.nodes * 0.4);
    // Back up: all of them
    expect(r.up).toBe(true);
    expect(r.quick.spp).toBeGreaterThan(7);
    expect(r.quick.nodes).toBeGreaterThan(r.full.nodes * 0.8);
    await expectNoErrors(page);
});

test('a camera flight asks for no tile until it lands; the view it lands on then asks for all of its own', async ({
    prismPage: page,
}) => {
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        G.view(0, 40, 25, 45);
        await G.sleep(500);
        const before = await G.settle();
        performance.setResourceTimingBufferSize(100000);
        performance.clearResourceTimings();
        // Low over the view's south, looking north across it, flown as Go to layer flies
        const start = performance.now();
        let landed = null;
        APP.animateCameraTo({
            position: new THREE.Vector3(0, 0.35, 1.2),
            target: new THREE.Vector3(0, 0, -0.3),
            duration: 1500,
            onComplete: () => (landed = performance.now()),
        });
        let flying = false;
        while (landed === null && performance.now() - start < 10000) {
            flying ||= APP.demEngine.flying;
            await G.sleep(50);
        }
        const after = await G.settle();
        const tiles = G.tiles();
        return {
            before: before.settled,
            flying,
            landedFlying: APP.demEngine.flying,
            during: tiles.filter((e) => e.startTime >= start && e.startTime < landed).length,
            afterLanding: tiles.filter((e) => e.startTime >= landed).length,
            after,
        };
    });
    expect(r.before).toBe(true);
    expect(r.flying).toBe(true);
    expect(r.landedFlying).toBe(false);
    expect(r.during).toBe(0);
    expect(r.afterLanding).toBeGreaterThan(100);
    expect(r.after.settled).toBe(true);
    expect(r.after.withData).toBe(r.after.nodes);
    await expectNoErrors(page);
});
