/**
 * Test: the globe's detail follows the camera's distance (Kaveh 2026-11-18, "Globe Detail by Distance": A, "Visible
 * patch", "Margin around the box"). On the globe the terrain's patch draws only what the camera sees inside the data
 * viewport box, grown by a margin: from the switch's pose the half of the globe facing the camera at level 5, then
 * straight down from 637 km level 7 and from 125 km level 9 (GEBCO's finest), a wider box and a coarser level when
 * the camera backs away; a narrowed data viewport box (an example's area) holds the patch at every distance.
 */
/* global G */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test.setTimeout(240000);

/** In the page (window.G): the terrain, its layer, the camera placed in the globe's frame, a wait for the tiles */
const HELPERS = () => {
    const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
    const DEG = Math.PI / 180;
    window.G = {
        sleep,
        dem: () => APP.terrainDem(),
        layer: () => [...APP.layers.values()].find((l) => l.renderer === APP.terrainDem()),
        /** The globe's data viewport on (lon, lat), width degrees wide, as a file sets it; the clipping follows */
        box(lon, lat, width) {
            const g = APP.viewportManager.globe;
            g.setState({ lon, lat, width, height: width });
            APP.clippingManager.setGlobeClippingToViewport(g.box());
            APP.syncCamera();
        },
        /** The camera `km` above (lon, lat) of the globe, looking straight down at it */
        above(lon, lat, km) {
            const unit = (r) => {
                const v = APP.camera.position.clone();
                v.set(
                    Math.cos(lat * DEG) * Math.sin(lon * DEG),
                    Math.sin(lat * DEG),
                    Math.cos(lat * DEG) * Math.cos(lon * DEG)
                );
                return v.multiplyScalar(r);
            };
            const c = APP.controls;
            const ground = APP.globeCamera.toUser(unit(1));
            const eye = APP.globeCamera.toUser(unit(1 + km / 6371));
            c.target.copy(ground);
            c.object.position.copy(eye);
            c.object.up.set(0, 1, 0);
            c.object.lookAt(ground);
            c.syncFromCamera();
            c.update();
            APP.syncCamera();
        },
        /** Until the patch is drawn where it was last sent and stays so for a second */
        async drawn(timeout = 60000) {
            const t0 = performance.now();
            let last = '';
            let still = 0;
            while (performance.now() - t0 < timeout) {
                await sleep(200);
                const dem = G.dem();
                const delta = dem.getOffsetDelta();
                const key = JSON.stringify([dem._renderedZoom, dem.zoom, dem.planeSize, G.layer()._patchBox]);
                const ready = dem._renderedZoom === dem.zoom && Math.abs(delta.dx) < 1 && Math.abs(delta.dy) < 1;
                still = ready && key === last ? still + 1 : 0;
                last = key;
                if (still >= 5) return true;
            }
            return false;
        },
        /** What is drawn: level, what the camera sees, the patch's box, the data viewport box, their sizes */
        async state() {
            const { lonWidth, holdsBox, cutBox } = await import('./src/app/GlobeVisible.js');
            const drawn = await G.drawn();
            const layer = G.layer();
            const seen = layer._seen;
            const patch = layer._patchBox;
            const data = APP.viewportManager.globe.box();
            // What is seen inside the data viewport box
            const seenInside = seen && cutBox(seen, data);
            return {
                drawn,
                zoom: G.dem()._renderedZoom,
                patchWidth: patch && lonWidth(patch),
                seenWidth: seen && lonWidth(seen),
                holdsSeen: !!(seen && patch && (!seenInside || holdsBox(patch, seenInside))),
                insideData: !!(patch && holdsBox(data, patch)),
                patchView: !!G.dem()._patchView,
            };
        },
    };
};

test.describe('Globe detail by distance', () => {
    test.beforeEach(async ({ prismPage: page }) => {
        await page.evaluate(HELPERS);
        await page.waitForFunction(() => !!APP.terrainDem?.()?._tileAtlas, null, { timeout: 60000 });
        // The boot's end (its last step sets the camera's pose): set when every dataset is in
        await page.waitForFunction(() => typeof APP.handleExampleLoad === 'function', null, { timeout: 120000 });
    });

    test.afterEach(async ({ prismPage: page }) => {
        await page.evaluate(() => APP.setProjection('planar'));
    });

    test('the half facing the camera at level 5, then level 7 from 637 km and level 9 from 125 km straight down; backing away widens it again', async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            APP.setProjection('spherical', { user: true });
            G.box(0, 0, 360);
            const out = { front: await G.state() };
            G.above(10, 46, 637);
            out.at637 = await G.state();
            G.above(10, 46, 125);
            out.at125 = await G.state();
            G.above(10, 46, 3000);
            out.at3000 = await G.state();
            return out;
        });
        // The switch's pose: only the near half of the globe, at Auto's floor
        expect(r.front).toMatchObject({ drawn: true, zoom: 5, holdsSeen: true, insideData: true, patchView: true });
        expect(r.front.patchWidth).toBeLessThan(300);
        // Straight down: the levels of the strategies page, the patch around what is seen with its margin
        expect(r.at637).toMatchObject({ drawn: true, zoom: 7, holdsSeen: true, insideData: true });
        expect(r.at637.patchWidth).toBeLessThan(25);
        expect(r.at125).toMatchObject({ drawn: true, zoom: 9, holdsSeen: true, insideData: true });
        expect(r.at125.patchWidth).toBeLessThan(5);
        // Backing away: what is seen left the patch, a wider one at a coarser level
        expect(r.at3000).toMatchObject({ drawn: true, holdsSeen: true, insideData: true });
        expect(r.at3000.zoom).toBeLessThanOrEqual(6);
        expect(r.at3000.patchWidth).toBeGreaterThan(r.at637.patchWidth);
    });

    test('a narrowed data viewport box (an example’s area) holds the patch at every distance', async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            APP.setProjection('spherical', { user: true });
            // Earthquakes vs UU-P07's 16° over the central Mediterranean
            G.box(14.5, 37.5, 16);
            const out = { far: await G.state() };
            // Close over its south-west corner: part of what is seen lies outside the box
            G.above(7.5, 30.5, 300);
            out.corner = await G.state();
            G.above(14.5, 37.5, 125);
            out.close = await G.state();
            return out;
        });
        expect(r.far).toMatchObject({ drawn: true, insideData: true });
        expect(r.far.patchWidth).toBeLessThanOrEqual(16 + 1e-6);
        expect(r.corner).toMatchObject({ drawn: true, insideData: true, holdsSeen: true });
        expect(r.close).toMatchObject({ drawn: true, zoom: 9, insideData: true, holdsSeen: true });
        expect(r.close.patchWidth).toBeLessThan(5);
    });

    test("the wheel on the globe steps by the camera's height (Kaveh 2026-11-18, 'Step by height'): a fifth of it a notch in, never below 1 km, as much a notch out, the level following; the plane keeps its constant step", async ({
        prismPage: page,
    }) => {
        /** Until the switch's flight to its pose is over (the orbit off while it flies) and the camera stays put */
        const still = () =>
            page.evaluate(async () => {
                let last = '';
                for (let i = 0; i < 100; i++) {
                    await G.sleep(100);
                    const now = APP.userCamera.position.toArray().join();
                    if (now === last && APP.controls.enabled) return;
                    last = now;
                }
            });
        const height = () => page.evaluate(() => (APP.camera.position.length() - 1) * 6371);
        const wheel = async (notches, dy) => {
            for (let i = 0; i < notches; i++) await page.mouse.wheel(0, dy);
            await page.waitForTimeout(200);
        };
        await page.evaluate(() => APP.setProjection('spherical', { user: true }));
        await still();
        const middle = await page.evaluate(() => {
            const c = APP.renderer.domElement.getBoundingClientRect();
            return { x: c.left + c.width / 2, y: c.top + c.height / 2 };
        });
        await page.mouse.move(middle.x, middle.y);
        const r = { start: await height() };
        await wheel(14, -100);
        r.in14 = await height();
        r.level14 = await page.evaluate(async () => (await G.drawn()) && G.dem()._renderedZoom);
        await wheel(60, -100);
        r.floor = await height();
        r.levelFloor = await page.evaluate(async () => (await G.drawn()) && G.dem()._renderedZoom);
        await wheel(10, 100);
        r.out10 = await height();
        await page.evaluate(() => APP.setProjection('planar', { user: true }));
        await still();
        const before = await page.evaluate(() => APP.userCamera.position.toArray());
        await wheel(1, -100);
        const after = await page.evaluate(() => APP.userCamera.position.toArray());
        r.planeStep = Math.hypot(...after.map((v, i) => v - before[i]));

        // 14 notches in keep 0.8^14 of the height
        expect(r.in14 / r.start).toBeCloseTo(0.8 ** 14, 3);
        expect(r.level14).toBeGreaterThan(5);
        // Never below 1 km above sea level, at GEBCO's finest there
        expect(r.floor).toBeCloseTo(1, 3);
        expect(r.levelFloor).toBe(9);
        // 10 notches out from the floor: 1 km / 0.8^10
        expect(r.out10).toBeCloseTo(1 / 0.8 ** 10, 2);
        // The plane: 0.3 a notch, as before
        expect(r.planeStep).toBeCloseTo(0.3, 6);
    });
});
