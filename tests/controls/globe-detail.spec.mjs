/**
 * Test: the globe's detail follows the camera's distance (Kaveh 2026-11-18, "Globe Detail by Distance": A, "Visible
 * patch", "Margin around the box"). On the globe the terrain's patch draws only what the camera sees inside the data
 * viewport box, grown by a margin: from the switch's pose the half of the globe facing the camera at the baseline
 * level 7 (Kaveh 2026-11-19), closer in two levels finer than the plane's rule or crisp (two GEBCO samples a screen
 * pixel), level 9 (GEBCO's finest) straight down from 637 km; a wider box and a coarser level when the camera backs
 * away, level 6 once the globe fills half the view's height or less, a level less each time it halves, never below 3;
 * a narrowed data viewport box (an example's area) holds the patch at every distance; the patch fetches its box's
 * tiles alone ("Cut the cost now").
 */
/* global G */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { useGlobeStructure } from '../helpers/app-helpers.mjs';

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
        // The Visible Patch's levels by distance: the Quadtree is the globe's default from its phase 4 (Kaveh 2026-11-21)
        await useGlobeStructure(page, 'patch');
    });

    test.afterEach(async ({ prismPage: page }) => {
        await page.evaluate(() => APP.setProjection('planar'));
    });

    test("the half facing the camera at the baseline level 7 (Kaveh 2026-11-19), level 9 from 637 km and 125 km straight down (two levels finer than the plane's rule, or crisp: two GEBCO samples a screen pixel under the camera); backing away widens it again", async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            // The plane's whole world: the user's switch takes the Front pose (a narrower plane view is framed nearer:
            // Kaveh 2026-11-23, "Frame it, globe stays whole")
            APP.viewportManager.setViewportFromGeo(-180, 180, -90, 90);
            APP.viewportManager.recreateTexture();
            APP.clippingManager.setPlanarClippingToViewport();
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
        // The switch's pose: only the near half of the globe, at the globe's baseline, its 16,384-px window
        expect(r.front).toMatchObject({ drawn: true, zoom: 7, holdsSeen: true, insideData: true, patchView: true });
        expect(r.front.patchWidth).toBeLessThan(300);
        // Straight down from 637 km: the +2 rule (what is seen, 11°–22° across: the plane's 7, + 2) or the crisp
        // level, at most 9; the patch around what is seen with its margin
        expect(r.at637).toMatchObject({ drawn: true, zoom: 9, holdsSeen: true, insideData: true });
        expect(r.at637.patchWidth).toBeLessThan(25);
        expect(r.at125).toMatchObject({ drawn: true, zoom: 9, holdsSeen: true, insideData: true });
        expect(r.at125.patchWidth).toBeLessThan(5);
        // Backing away: what is seen left the patch, a wider one at a coarser level
        expect(r.at3000).toMatchObject({ drawn: true, holdsSeen: true, insideData: true });
        expect(r.at3000.zoom).toBeLessThanOrEqual(7);
        expect(r.at3000.patchWidth).toBeGreaterThan(r.at637.patchWidth);
    });

    test('a narrowed data viewport box (an example’s area) holds the patch at every distance', async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            // The plane's whole world: the user's switch takes the Front pose (a narrower plane view is framed nearer:
            // Kaveh 2026-11-23, "Frame it, globe stays whole")
            APP.viewportManager.setViewportFromGeo(-180, 180, -90, 90);
            APP.viewportManager.recreateTexture();
            APP.clippingManager.setPlanarClippingToViewport();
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

    test('backing away, level 6 once the whole globe fills half the view\'s height or less (Kaveh 2026-11-19), a level less each time its size on screen halves, never below 3 (Kaveh 2026-11-18, "5, 4 and 3")', async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            // The plane's whole world: the user's switch takes the Front pose (a narrower plane view is framed nearer:
            // Kaveh 2026-11-23, "Frame it, globe stays whole")
            APP.viewportManager.setViewportFromGeo(-180, 180, -90, 90);
            APP.viewportManager.recreateTexture();
            APP.clippingManager.setPlanarClippingToViewport();
            APP.setProjection('spherical', { user: true });
            // The switch's flight over (it moves the camera until then)
            for (let i = 0; i < 50 && !APP.controls.enabled; i++) await G.sleep(100);
            G.box(0, 0, 360);
            const out = {};
            // The globe's diameter on screen over the view's height: 0.43, 0.20, 0.10, 0.05, 0.03 (well inside each band)
            for (const km of [20000, 50000, 100000, 200000, 400000]) {
                G.above(0, 0, km);
                out[km] = { ...(await G.state()), size: G.layer()._seenSize };
            }
            // Its silhouette through the lens: tan(asin(1 / d)) / tan(fov / 2), d in globe radii
            const d = 1 + 50000 / 6371;
            out.size50000 =
                (Math.tan(Math.asin(1 / d)) * APP.userCamera.zoom) /
                Math.tan(((APP.userCamera.fov / 2) * Math.PI) / 180);
            return out;
        });
        expect(r[20000]).toMatchObject({ drawn: true, zoom: 6 });
        expect(r[50000]).toMatchObject({ drawn: true, zoom: 5 });
        expect(r[100000]).toMatchObject({ drawn: true, zoom: 4 });
        expect(r[200000]).toMatchObject({ drawn: true, zoom: 3 });
        expect(r[400000]).toMatchObject({ drawn: true, zoom: 3 });
        expect(r[20000].size).toBeGreaterThan(0.25);
        expect(r[20000].size).toBeLessThanOrEqual(0.5);
        expect(r[50000].size).toBeCloseTo(r.size50000, 6);
    });

    test("a picked Data Resolution level is used as it is, whatever the camera's distance (Kaveh 2026-11-18): past what one window holds it is held over the window it fills in the middle of the screen, the coarse globe around it ('Hold it in the centre'); within it, the patch as usual", async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const layer = G.layer();
            const dem = G.dem();
            /** As the Data Resolution row does: the level kept, the patch chosen again */
            const pick = (level) => {
                dem._userZoom = level;
                layer.resync();
            };
            const around = async (shown) => {
                for (let i = 0; i < 100 && dem.sphereMesh.visible !== shown; i++) await G.sleep(100);
                return dem.sphereMesh.visible;
            };
            const hole = () =>
                dem.sphereMaterial.uniforms.holeOn.value
                    ? dem.sphereMaterial.uniforms.holeBox.value.toArray().map((v) => +v.toFixed(3))
                    : null;
            // The plane's whole world: the user's switch takes the Front pose (a narrower plane view is framed nearer:
            // Kaveh 2026-11-23, "Frame it, globe stays whole")
            APP.viewportManager.setViewportFromGeo(-180, 180, -90, 90);
            APP.viewportManager.recreateTexture();
            APP.clippingManager.setPlanarClippingToViewport();
            APP.setProjection('spherical', { user: true });
            for (let i = 0; i < 50 && !APP.controls.enabled; i++) await G.sleep(100);
            G.box(0, 0, 360);
            await G.state();
            pick(8);
            const out = { front: { ...(await G.state()), held: layer._patchHeld, around: await around(true) } };
            out.front.hole = hole();
            // Backed away: still level 8, held
            G.above(0, 0, 40000);
            out.far = { ...(await G.state()), held: layer._patchHeld, around: await around(true) };
            // Close over the Alps: level 8 holds what is seen, no coarse globe
            G.above(10, 46, 1000);
            out.fits = { ...(await G.state()), held: layer._patchHeld, around: await around(false) };
            // A coarser pick close in: kept, not raised by the distance
            pick(5);
            G.above(10, 46, 125);
            out.coarse = { ...(await G.state()), held: layer._patchHeld };
            pick(null);
            out.auto = { ...(await G.state()), held: layer._patchHeld, around: await around(false) };
            return out;
        });
        // Level 8 over a window of 88° (its 16,384 px, 90°, a hair inside), centred on the middle of the screen (0°E
        // 0°N), the coarse globe around it with its hole there ((lon + 180) / 360, (lat + 90) / 180)
        expect(r.front).toMatchObject({ drawn: true, zoom: 8, held: true, around: true });
        expect(r.front.patchWidth).toBeCloseTo(90 * 0.98, 1);
        expect(r.front.hole[0]).toBeCloseTo(0.5 - 44.1 / 360, 2);
        expect(r.front.hole[2]).toBeCloseTo(0.5 + 44.1 / 360, 2);
        expect(r.far).toMatchObject({ drawn: true, zoom: 8, held: true, around: true });
        expect(r.fits).toMatchObject({ drawn: true, zoom: 8, held: false, around: false });
        expect(r.coarse).toMatchObject({ drawn: true, zoom: 5, held: false });
        expect(r.auto).toMatchObject({ drawn: true, zoom: 9, held: false, around: false });
    });

    test("a finer level fetches the tiles of the patch's box alone, a tile around it, not its window's square; no levels between, no prefetch (Kaveh 2026-11-19, 'Cut the cost now')", async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            // The plane's whole world: the user's switch takes the Front pose (a narrower plane view is framed nearer:
            // Kaveh 2026-11-23, "Frame it, globe stays whole")
            APP.viewportManager.setViewportFromGeo(-180, 180, -90, 90);
            APP.viewportManager.recreateTexture();
            APP.clippingManager.setPlanarClippingToViewport();
            APP.setProjection('spherical', { user: true });
            for (let i = 0; i < 50 && !APP.controls.enabled; i++) await G.sleep(100);
            G.box(0, 0, 360);
            // Level 7 over the Alps first, its render over (the patch has shown a level)
            G.above(10, 46, 3000);
            const before = await G.state();
            const dem = G.dem();
            for (let i = 0; i < 300 && !(dem._patchShown && dem._inFlightFetches.size === 0); i++) await G.sleep(100);
            // What the terrain asks for from here: its fetches, its idle prefetches
            const fetched = [];
            const prefetched = [];
            const fetchInto = dem._fetchIntoCache;
            const schedule = dem._schedulePrefetch;
            dem._fetchIntoCache = function (list, ...rest) {
                fetched.push(...list.map((t) => t.key));
                return fetchInto.call(this, list, ...rest);
            };
            dem._schedulePrefetch = function (list) {
                prefetched.push(...list.map((t) => t.key));
                return schedule.call(this, list);
            };
            // Closer: a finer level (8 or 9 by the view's shape), a box wide and short in its square window
            G.above(10, 46, 1000);
            const after = await G.state();
            await G.sleep(1500);
            dem._fetchIntoCache = fetchInto;
            dem._schedulePrefetch = schedule;
            const u = dem._atlasMaterial.uniforms;
            const win = dem._patchTileRange(u.mosaicOrigin.value.x, u.mosaicOrigin.value.y);
            const box = dem._patchTileBox(dem.zoom, win.sX, win.eX, win.sY, win.eY);
            const n = 2 ** dem.zoom;
            const tiles = [...new Set(fetched)].map((key) => key.split('/').slice(-3).map(Number));
            const own = tiles.filter(([z]) => z === dem.zoom);
            const inBox = ([, x, y]) =>
                y >= box.startY && y <= box.endY && [x, x - n, x + n].some((ux) => ux >= box.startX && ux <= box.endX);
            return {
                before: before.zoom,
                after: after.zoom,
                own: own.length,
                outside: own.filter((t) => !inBox(t)).length,
                coarser: tiles.length - own.length,
                prefetched: prefetched.length,
                boxTiles: (box.endX - box.startX + 1) * (box.endY - box.startY + 1),
                windowTiles: (win.eX - win.sX + 1) * (win.eY - win.sY + 1),
            };
        });
        expect(r.before).toBe(7);
        expect(r.after).toBeGreaterThan(r.before);
        // Its own level: inside the box (and its tile around) only, the box under its window's square
        expect(r.own).toBeGreaterThan(0);
        expect(r.outside).toBe(0);
        expect(r.own).toBeLessThanOrEqual(r.boxTiles);
        expect(r.boxTiles).toBeLessThan(r.windowTiles);
        // Coarser levels: the ladder's coarsest step at most (64 tiles), no level between; nothing prefetched
        expect(r.coarser).toBeLessThanOrEqual(64);
        expect(r.prefetched).toBe(0);
    });

    test("the wheel steps by the distance to the drawn ground ahead (Kaveh 2026-11-26, 'By ground distance'; by the camera's height on the globe before, 2026-11-18): a fifth of it a notch in, down to the seabed, never nearer than 1 m, as much a notch out, the level following; the plane the same", async ({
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
        // The drawn ground ahead, metres (the user's frame: the globe's radius the Earth's)
        const ahead = () => page.evaluate(() => APP.globeCamera.groundAhead()?.distance * 6371000);
        const wheel = async (notches, dy) => {
            for (let i = 0; i < notches; i++) await page.mouse.wheel(0, dy);
            await page.waitForTimeout(200);
        };
        await page.evaluate(() => {
            // The plane's whole world: the user's switch takes the Front pose (a narrower plane view is framed nearer:
            // Kaveh 2026-11-23, "Frame it, globe stays whole")
            APP.viewportManager.setViewportFromGeo(-180, 180, -90, 90);
            APP.viewportManager.recreateTexture();
            APP.clippingManager.setPlanarClippingToViewport();
            APP.setProjection('spherical', { user: true });
        });
        await still();
        const middle = await page.evaluate(() => {
            const c = APP.renderer.domElement.getBoundingClientRect();
            return { x: c.left + c.width / 2, y: c.top + c.height / 2 };
        });
        await page.mouse.move(middle.x, middle.y);
        const r = { start: await ahead() };
        await wheel(14, -100);
        r.in14 = await ahead();
        r.level14 = await page.evaluate(async () => (await G.drawn()) && G.dem()._renderedZoom);
        // ~85 m over the seabed, its finest tiles drawn there, then down to the floor over them
        await wheel(40, -100);
        r.levelFloor = await page.evaluate(async () => (await G.drawn()) && G.dem()._renderedZoom);
        await wheel(30, -100);
        r.floor = await ahead();
        // The seabed in the middle of the Front pose (the Gulf of Guinea, ~5 km deep) is drawn below the unit sphere
        r.radius = await page.evaluate(() => APP.camera.position.length());
        await wheel(10, 100);
        r.out10 = await ahead();
        await page.evaluate(() => APP.setProjection('planar', { user: true }));
        await still();
        // The plane's terrain placed again under the camera
        await page.waitForFunction(() => !!APP.globeCamera.groundAhead(), null, { timeout: 30000 });
        const before = await page.evaluate(() => ({
            position: APP.userCamera.position.toArray(),
            ahead: APP.globeCamera.groundAhead()?.distance,
        }));
        // Shift + wheel: the camera alone (Kaveh 2026-11-27: without it the plane's map zooms first)
        await page.keyboard.down('Shift');
        await wheel(1, -100);
        await page.keyboard.up('Shift');
        const after = await page.evaluate(() => APP.userCamera.position.toArray());
        r.planeStep = Math.hypot(...after.map((v, i) => v - before.position[i])) / before.ahead;

        // 14 notches in keep 0.8^14 of the distance
        expect(r.in14 / r.start).toBeCloseTo(0.8 ** 14, 3);
        expect(r.level14).toBeGreaterThan(5);
        // Never nearer than 1 m, under the unit sphere, at GEBCO's finest there
        expect(r.floor).toBeCloseTo(1, 3);
        expect(r.radius).toBeLessThan(1);
        expect(r.levelFloor).toBe(9);
        // 10 notches out from the floor: 1 m / 0.8^10
        expect(r.out10).toBeCloseTo(1 / 0.8 ** 10, 2);
        // The plane: a fifth of its distance to the ground ahead a notch
        expect(r.planeStep).toBeCloseTo(0.2, 4);
    });
});
