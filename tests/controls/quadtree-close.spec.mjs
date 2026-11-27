/**
 * Test: the terrain's quadtree close up over a fine survey (Kaveh 2026-11-27, "make the E2 and E3 changes permanent";
 * the R&D on La Baule's 1 m LiDAR, https://claude.ai/artifact/3fZdyZSXLum6vZbTkseN7H). Its nodes' relief comes from
 * their own data tiles once held: a camera 420 m over La Baule's seafront draws the ground it sees, not every node
 * within kilometres (from a level-7 ancestor's relief, reaching -2,375 m into the Bay of Biscay, 322 of 346 nodes were
 * off screen); and the mesh reaches level 20 there, a vertex a data pixel of the survey's level 17. On the plane and on
 * the globe (its relief at true scale: at 40x a 20 m building rises past a 420 m camera).
 */
/* global Q */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { startupOver } from '../helpers/app-helpers.mjs';

test.setTimeout(240000);

/** La Baule's seafront strip (its 1 m survey's trees and buildings) */
const SEAFRONT = { lon: -2.3839, lat: 47.280697 };

/** In the page: C1 opened, its pictures and lines hidden; until the quadtree holds every tile it wants */
const HELPERS = () => {
    const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
    window.Q = {
        sleep,
        async openMosaic() {
            await APP.loadExample('bathymetry-mosaic');
            const t = performance.now();
            while (
                performance.now() - t < 90000 &&
                !projectManager.getAllDatasets().some((d) => /La Baule bay 1 m/.test(d.name))
            ) {
                await sleep(500);
            }
            for (const d of projectManager.getAllDatasets()) {
                if (/BlueMarble|Coastlines/.test(d.name)) APP.layers.setVisible(d.id, false);
            }
        },
        pose(target, position, up) {
            const c = APP.controls;
            c.target.set(...target);
            c.object.position.set(...position);
            c.object.up.set(...up);
            c.object.lookAt(c.target);
            c.object.updateMatrixWorld(true);
            c.syncFromCamera?.();
            c.update();
            APP.syncCamera();
        },
        async settle(timeout = 90000) {
            const t0 = performance.now();
            while (performance.now() - t0 < timeout) {
                await sleep(400);
                const q = APP.terrainDem()._globeQuadtree;
                if (!q?._active) continue;
                const cv = q.coverage();
                if (
                    cv.inFlight === 0 &&
                    cv.queued === 0 &&
                    !q._pagesDirty &&
                    !q._commitTimer &&
                    cv.withData === cv.nodes
                ) {
                    if (cv.nodes > 0) return true;
                }
            }
            return false;
        },
        /**
         * The drawn nodes against the ground a camera looking straight down from `height` metres sees round a place:
         * how many meet it, the level in the middle of the screen
         */
        inView(centre, height) {
            const q = APP.terrainDem()._globeQuadtree;
            const cam = APP.userCamera;
            const half = height * Math.tan(((cam.fov / 2) * Math.PI) / 180);
            const halfLat = half / 110950;
            const halfLon = (half * cam.aspect) / (111320 * Math.cos((centre.lat * Math.PI) / 180));
            const plane = APP.currentProjection !== 'spherical';
            // The plane draws a degree of longitude as wide as one of latitude: its footprint in longitude is wider
            const lonSpan = plane ? halfLat * cam.aspect : halfLon;
            const fp = {
                west: centre.lon - lonSpan,
                east: centre.lon + lonSpan,
                south: centre.lat - halfLat,
                north: centre.lat + halfLat,
            };
            let meet = 0;
            for (const l of q.leaves) {
                const n = 2 ** l.z;
                const deg = 360 / n;
                const west = -180 + l.x * deg;
                const north = 90 - (l.y - n / 4) * deg;
                if (west + deg > fp.west && west < fp.east && north > fp.south && north - deg < fp.north) meet++;
            }
            return { leaves: q.leaves.length, meet, middle: q.stats.middle };
        },
    };
};

test('the plane: 420 m over La Baule the nodes drawn are the ground in view, its mesh a vertex a data pixel (level 20)', async ({
    prismPage: page,
}) => {
    await startupOver(page);
    await page.evaluate(HELPERS);
    const r = await page.evaluate(async (place) => {
        await Q.openMosaic();
        if (APP.currentProjection !== 'planar') APP.setProjection('planar', { user: true });
        const vm = APP.viewportManager;
        vm.setViewportFromGeo(-4.4, -0.4, 45.3, 49.3);
        vm.recreateTexture();
        vm.setCentre(place.lon, place.lat);
        // A metre of latitude in the plane's units at its 4.5° view
        const perM = APP.viewportManager.getSubRectDims().scaleX / vm.planeView().width / 110950;
        Q.pose([0, 0, 0], [0, 420 * perM, 1e-9], [0, 0, -1]);
        await Q.sleep(1500);
        const settled = await Q.settle();
        await Q.sleep(1000);
        return { settled, ...Q.inView(place, 420) };
    }, SEAFRONT);
    expect(r.settled).toBe(true);
    expect(r.middle).toEqual({ z: 20, data: 17 });
    // The nodes are the ground in view (the frustum culls the rest by their own relief)
    expect(r.meet / r.leaves).toBeGreaterThan(0.85);
});

test('the globe: 420 m over La Baule (true-scale relief) the nodes drawn are the ground in view, its mesh at level 20', async ({
    prismPage: page,
}) => {
    await startupOver(page);
    await page.evaluate(HELPERS);
    const r = await page.evaluate(async (place) => {
        await Q.openMosaic();
        APP.viewportManager.setViewportFromGeo(-180, 180, -90, 90);
        APP.viewportManager.recreateTexture();
        APP.setProjection('spherical', { user: true });
        const t = performance.now();
        while (!APP.controls.enabled && performance.now() - t < 15000) await Q.sleep(20);
        APP.setElevationExaggeration(1);
        APP.viewportManager.globe.moveTo(place.lon, place.lat);
        APP.syncCamera();
        // The centre faces +Z, the terrain's sea level at 1.005 (GLOBE_R.dem), a radius the Earth's
        const R = 6371000;
        Q.pose([0, 0, 1.005], [0, 1e-9, 1.005 + 420 / R], [0, 1, 0]);
        await Q.sleep(1500);
        const settled = await Q.settle();
        await Q.sleep(1000);
        return { settled, k: APP.globeCamera.growth(), ...Q.inView(place, 420) };
    }, SEAFRONT);
    expect(r.settled).toBe(true);
    expect(r.k).toBe(1);
    expect(r.middle).toEqual({ z: 20, data: 17 });
    expect(r.meet / r.leaves).toBeGreaterThan(0.85);
});
