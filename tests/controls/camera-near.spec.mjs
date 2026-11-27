/**
 * Test: the camera close to the ground (Kaveh 2026-11-26: "adjust progressively the near clipping plane so we always
 * keep the grid visible ... We may rotate the camera beneath the grid, but make sure we are never able to near-clip
 * it"; "when the '+' key zoom level is at max, keep zooming on a linearly interpolated version of the area"). His
 * three choices: the near plane a quarter of the camera's distance to the nearest drawn ground ("Ground distance"),
 * above it or beneath it, both projections; the wheel by a fifth of the distance to the drawn ground ahead, down to
 * 1 m ("By ground distance"); + past the plane's smallest view (4°) moving the camera on to 1 m of the ground in the
 * middle of the screen, − taking it back the way it came before the view grows ("Camera goes on"). On the globe a
 * camera under the unit sphere (a seabed deeper than ~1.5 km at 40× is drawn below it) still has the terrain's
 * quadtree follow it, its finest level under the camera.
 */
/* global G */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test.setTimeout(240000);

/** In the page (window.G): the plane's view, the camera's pose, the terrain's settling, held keys, the near plane */
const HELPERS = () => {
    const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
    const vm = APP.viewportManager;
    window.G = {
        sleep,
        q: () => APP.terrainDem()._globeQuadtree,
        /** `n` frames of the page's loop */
        frames(n = 3) {
            return new Promise((done) => {
                const step = () => (--n <= 0 ? done() : requestAnimationFrame(step));
                requestAnimationFrame(step);
            });
        },
        /** The plane's data viewport over a box, as Go to layer sets it */
        view(lonMin, lonMax, latMin, latMax) {
            vm.setViewportFromGeo(lonMin, lonMax, latMin, latMax);
            vm.recreateTexture?.();
            vm.onViewportChanged?.();
        },
        /** The camera at `position` looking at `target` (the user's frame) */
        pose(position, target, up = [0, 1, 0]) {
            const c = APP.controls;
            c.target.set(...target);
            c.object.position.set(...position);
            c.object.up.set(...up);
            c.object.lookAt(c.target);
            c.syncFromCamera?.();
            c.update();
            APP.syncCamera();
        },
        /** Until the terrain's quadtree has shown every tile it wants */
        async settle(timeout = 90000) {
            const t0 = performance.now();
            while (performance.now() - t0 < timeout) {
                await sleep(300);
                const q = G.q();
                if (!q?._active) continue;
                const c = q.coverage();
                if (c.inFlight === 0 && c.queued === 0 && !q._pagesDirty && !q._commitTimer && c.withData === c.nodes) {
                    if (c.nodes > 0) return true;
                }
            }
            return false;
        },
        /** The near plane read again (the ground round the camera is read when it moves, else every 250 ms) */
        async near() {
            await sleep(350);
            await G.frames(3);
            return { near: APP.userCamera.near, ground: APP.globeCamera.groundNear() };
        },
        /**
         * Wheel notches over the middle of the 3-D view (negative: in), as the mouse sends them, Shift held: the camera
         * alone towards the ground there (Kaveh 2026-11-27: without it the plane's map zooms first)
         */
        wheel(notches) {
            const canvas = APP.renderer.domElement;
            const r = canvas.getBoundingClientRect();
            for (let i = 0; i < Math.abs(notches); i++) {
                canvas.dispatchEvent(
                    new WheelEvent('wheel', {
                        deltaY: Math.sign(notches) * 100,
                        clientX: r.left + r.width / 2,
                        clientY: r.top + r.height / 2,
                        shiftKey: true,
                        bubbles: true,
                        cancelable: true,
                    })
                );
            }
        },
        /** Hold a key until the camera and the view have stood still for ten frames, at most 60 s */
        async hold(key, timeout = 60000) {
            vm.keys[key] = true;
            let last = null;
            let still = 0;
            const t = performance.now();
            while (still < 10 && performance.now() - t < timeout) {
                await G.frames(1);
                const now = [...APP.userCamera.position.toArray(), vm._continuousSizeX].join();
                still = now === last ? still + 1 : 0;
                last = now;
            }
            vm.keys[key] = false;
            await G.frames(3);
        },
        /** One metre of ground in the plane's world units (north–south, the view's scale) */
        metre() {
            const v = vm.getSubRectDims();
            return v.scaleX / v.lonRange / 111320;
        },
    };
};

test.describe('Camera near the ground', () => {
    test.beforeEach(async ({ prismPage: page }) => {
        await page.evaluate(HELPERS);
        await page.waitForFunction(() => !!APP.terrainDem?.()?._tileAtlas, null, { timeout: 60000 });
        // The boot's end (its last step sets the camera's pose): set when every dataset is in
        await page.waitForFunction(() => typeof APP.handleExampleLoad === 'function', null, { timeout: 120000 });
    });

    test.afterEach(async ({ prismPage: page }) => {
        await page.evaluate(() => APP.setProjection('planar'));
    });

    test('on the plane the near plane stays within a quarter of the distance to the nearest drawn ground, over the seabed and beneath it; the wheel closes in by a fifth of the distance to the ground ahead, down to 1 m', async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            // The plane's smallest view (8 cells of 0.5°) over the Ligurian Sea, ~2.5 km deep in its middle
            G.view(7, 11, 41.5, 45.5);
            G.pose([0, 0.02, 0.03], [0, -0.008, 0]);
            const out = { settled: await G.settle() };
            out.over = await G.near();
            // One notch: a fifth of the way to the ground ahead
            const before = APP.globeCamera.groundAhead().distance;
            G.wheel(-1);
            out.notch = APP.globeCamera.groundAhead().distance / before;
            // ~30 m from it, its finest tiles drawn, then to the floor over them
            G.wheel(-25);
            await G.settle();
            G.wheel(-40);
            out.floor = APP.globeCamera.groundAhead().distance / G.metre();
            out.atFloor = await G.near();
            // Beneath the seabed by 200 m (its drawn metres), looking up at it
            const { drawnGround, planeGroundY } = await import('./src/app/CameraGround.js');
            const y = planeGroundY(drawnGround(APP), 0, 0);
            const below = 200 * 40 * (0.5 / 6000000);
            G.pose([0, y - below, 0.0001], [0, y + 0.01, 0]);
            out.beneath = await G.near();
            out.fromBeneath = APP.globeCamera.groundAhead()?.distance / below;
            return out;
        });
        expect(r.settled).toBe(true);
        for (const s of [r.over, r.atFloor, r.beneath]) {
            expect(s.ground).toBeLessThan(Infinity);
            expect(s.near).toBeLessThanOrEqual(s.ground / 4);
            expect(s.near).toBeGreaterThan(s.ground / 1e5);
        }
        expect(r.notch).toBeCloseTo(0.8, 3);
        expect(r.floor).toBeCloseTo(1, 3);
        expect(r.fromBeneath).toBeCloseTo(1, 2);
    });

    test("+ past the plane's smallest view moves the camera on to 1 m of the ground in the middle of the screen; − takes it back the way it came, the orbit's target back, then the view grows", async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const vm = APP.viewportManager;
            G.view(7, 11, 41.5, 45.5);
            G.pose([0, 0.3, 0.4], [0, 0, 0]);
            await G.settle();
            const start = {
                position: APP.userCamera.position.toArray(),
                target: APP.controls.target.toArray(),
                cells: vm.sourceRegion.sizeX,
                max: vm.atZoomMax(),
            };
            await G.hold('+');
            const cam = APP.userCamera;
            const toTarget = APP.controls.target.clone().sub(cam.position);
            const forward = cam.getWorldDirection(toTarget.clone());
            const close = {
                gap: toTarget.length() / G.metre(),
                // The target straight ahead (radians off the view's axis)
                offAxis: forward.angleTo(toTarget),
                cells: vm.sourceRegion.sizeX,
                near: APP.userCamera.near,
                ground: APP.globeCamera.groundNear(),
            };
            await G.hold('-');
            const back = {
                position: APP.userCamera.position.toArray(),
                target: APP.controls.target.toArray(),
                grown: vm._continuousSizeX,
            };
            return { start, close, back };
        });
        expect(r.start.cells).toBe(8);
        expect(r.start.max).toBe(true);
        // On to 1 m of the ground straight ahead, the orbit's target there, the view as it was
        expect(r.close.gap).toBeCloseTo(1, 3);
        expect(r.close.offAxis).toBeLessThan(1e-6);
        expect(r.close.cells).toBe(8);
        expect(r.close.near).toBeLessThanOrEqual(r.close.ground / 4);
        // Back where + took it from, its target back, then the view growing
        r.back.position.forEach((v, i) => expect(v).toBeCloseTo(r.start.position[i], 9));
        expect(r.back.target).toEqual(r.start.target);
        expect(r.back.grown).toBeGreaterThan(8);
    });

    test('on the globe a camera under the unit sphere, 200 m over a seabed ~5 km deep: the terrain still follows it (its finest level under it), the near plane within a quarter of the ground, over it and beneath it', async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const { drawnGround, globeGroundRadius } = await import('./src/app/CameraGround.js');
            APP.setProjection('spherical');
            const g = APP.viewportManager.globe;
            g.setCentre(0, 0);
            g.width = 360;
            g.height = 180;
            APP.clippingManager.setGlobeClippingToViewport(g.box());
            const metre = 1 / 6371000;
            // The Gulf of Guinea under 0°E 0°N (the user's frame is the globe's: its centre on 0°E 0°N, north up)
            const seabed = () => globeGroundRadius(drawnGround(APP), 0, 0);
            G.pose([0, 0, 1.2], [0, 0, 0]);
            await G.settle();
            G.pose([0, 0, seabed() + 20000 * metre], [0, 0, 0]);
            await G.settle();
            G.pose([0, 0, seabed() + 200 * metre], [0, 0, 0]);
            const settled = await G.settle();
            const over = await G.near();
            const out = {
                settled,
                radius: APP.camera.position.length(),
                middle: G.q().stats.middle?.data ?? null,
                over,
                ahead: APP.globeCamera.groundAhead()?.distance / metre,
            };
            // 200 m beneath it, looking up at it
            const r0 = seabed();
            G.pose([0, 0, r0 - 200 * metre], [0, 0, 2]);
            out.beneath = await G.near();
            out.fromBeneath = APP.globeCamera.groundAhead()?.distance / metre;
            return out;
        });
        expect(r.settled).toBe(true);
        expect(r.radius).toBeLessThan(1);
        expect(r.middle).toBe(9);
        expect(r.ahead).toBeCloseTo(200, 0);
        expect(r.fromBeneath).toBeCloseTo(200, 0);
        for (const s of [r.over, r.beneath]) {
            expect(s.ground).toBeLessThan(Infinity);
            expect(s.near).toBeLessThanOrEqual(s.ground / 4);
            expect(s.near).toBeGreaterThan(s.ground / 1e5);
        }
    });
});
