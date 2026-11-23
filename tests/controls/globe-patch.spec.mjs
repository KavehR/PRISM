/**
 * Test: the terrain's patch on the globe (Kaveh 2026-11-15, "A: patch over the box"). On the globe the terrain is
 * drawn by the plane's engine over the globe's data viewport box (its level, tiles, atlas and height bake), each
 * point of its mesh placed on the sphere by its atlas shader: the half of the world facing the camera at the
 * baseline level 7 (Kaveh 2026-11-19), a narrow box two levels finer than the plane's rule, a box across 180° and a
 * polar cap; its box's tiles alone, its windows as large as the atlas holds; the clipping box cuts it in the window
 * it was drawn in; Data Resolution as on the plane; draped tiles read as on the plane; the probe reads the surface
 * under the pointer; the whole sphere comes back without the GPU atlas; back on the plane the plane as before.
 */
/* global G, bundledId */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { useGlobeStructure, usePlaneStructure } from '../helpers/app-helpers.mjs';

test.setTimeout(240000);

/** In the page (window.G): the terrain's renderer, its patch's state, the globe's box set by code, a wait */
const HELPERS = () => {
    const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
    window.G = {
        sleep,
        dem: () => APP.terrainDem(),
        /** The globe's data viewport on (lon, lat), width by height, as a file sets it; the clipping follows */
        box(lon, lat, width, height = width) {
            const g = APP.viewportManager.globe;
            g.setState({ lon, lat, width, height });
            APP.clippingManager.setGlobeClippingToViewport(g.box());
            APP.syncCamera();
        },
        /**
         * Until the patch is drawn for the box its layer chose (what the camera sees of the globe's box: Kaveh
         * 2026-11-18, "Globe Detail by Distance"): committed, settled, at the level its view asks
         */
        async drawn(timeout = 60000) {
            const t0 = performance.now();
            for (;;) {
                const dem = G.dem();
                const view = dem._patchView;
                const layer = [...APP.layers.values()].find((l) => l.renderer === dem);
                const box = layer?._patchBox ?? APP.viewportManager.globe.box();
                const east = box.east > box.west ? box.east : box.east + 360;
                // Committed where asked: its level, its plane, its window (no offset left to draw)
                const delta = dem.getOffsetDelta();
                const ready =
                    dem._patch &&
                    view &&
                    Math.abs(view.lonMin - box.west) < 1e-9 &&
                    Math.abs(view.lonMax - east) < 1e-9 &&
                    dem._renderedZoom === dem.zoom &&
                    dem._renderedPlaneSize === dem.planeSize &&
                    Math.abs(delta.dx) < 1 &&
                    Math.abs(delta.dy) < 1;
                if (ready) return true;
                if (performance.now() - t0 > timeout) return false;
                await sleep(100);
            }
        },
        /** The patch's state: shown, its shader's, its window's level and plane, its clip */
        state() {
            const dem = G.dem();
            const u = dem._atlasMaterial.uniforms;
            return {
                patch: dem._patch,
                plane: dem.planeMesh.visible,
                sphere: dem.sphereMesh.visible,
                globe: u.uGlobe.value,
                zoom: dem._renderedZoom,
                size: dem.planeSize,
                clip: [...u.clippingValues.value].map((v) => +v.toFixed(4)),
                viewportClip: u.viewportClipEnabled.value,
            };
        },
        /** A mosaic pixel's longitude and latitude as the patch's shader places it (geoAffine) */
        placed(mx, my) {
            const a = G.dem()._atlasMaterial.uniforms.geoAffine.value;
            return { lon: a.x + mx * a.y, lat: a.z + my * a.w };
        },
    };
};

test.describe('Globe terrain patch', () => {
    test.beforeEach(async ({ prismPage: page }) => {
        await page.evaluate(HELPERS);
        await page.waitForFunction(() => !!APP.terrainDem?.()?._tileAtlas, null, { timeout: 60000 });
        // The boot's end (its last step sets the camera's pose, which the patch now follows: Kaveh 2026-11-18)
        await page.waitForFunction(() => typeof APP.handleExampleLoad === 'function', null, { timeout: 120000 });
        // The Visible Patch's own tests: the Quadtree is the globe's default from its phase 4 (Kaveh 2026-11-21), and the
        // plane's from 2026-11-22 (back on the plane, the plane's window as before)
        await useGlobeStructure(page, 'patch');
        await usePlaneStructure(page, 'patch');
    });

    test.afterEach(async ({ prismPage: page }) => {
        await page.evaluate(() => APP.setProjection('planar'));
    });

    test("the whole world from the switch's pose at the globe's baseline level 7 (Kaveh 2026-11-19), the plane's mesh on the sphere, the sphere mesh hidden and left light; a narrow box two levels finer than the plane's rule, its window's middle placed at the box's middle", async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            // The switch's pose (Front): what the camera sees of the world is the half facing it, 143° across
            // The plane's whole world: the user's switch takes the Front pose (a narrower plane view is framed nearer:
            // Kaveh 2026-11-23, "Frame it, globe stays whole")
            APP.viewportManager.setViewportFromGeo(-180, 180, -90, 90);
            APP.viewportManager.recreateTexture();
            APP.clippingManager.setPlanarClippingToViewport();
            APP.setProjection('spherical', { user: true });
            for (let i = 0; i < 50 && !APP.controls.enabled; i++) await G.sleep(100);
            G.box(0, 0, 360, 180);
            const out = { world: { drawn: await G.drawn(), ...G.state() } };
            out.sphereSegments = G.dem().sphereGeometry.parameters.widthSegments;
            // 10° on Kilimanjaro: the plane's level for a 10° view, 8, + 2 (GEBCO's finest, 9)
            G.box(37.35, -3.07, 10);
            out.narrow = { drawn: await G.drawn(), ...G.state() };
            const dem = G.dem();
            const mo = dem._atlasMaterial.uniforms.mosaicOrigin.value;
            out.middle = G.placed(mo.x + dem.planeSize / 2, mo.y + dem.planeSize / 2);
            // The box the patch drew: what the camera sees of the data viewport box (Kaveh 2026-11-18, "Globe Detail
            // by Distance"); the whole box when it sees all of it
            const v = dem._patchView;
            out.view = { lon: (v.lonMin + v.lonMax) / 2, lat: (v.latMin + v.latMax) / 2 };
            out.pixel = 360 / (dem.tileSize * 2 ** dem._renderedZoom);
            return out;
        });
        expect(r.world).toMatchObject({
            drawn: true,
            patch: true,
            plane: true,
            sphere: false,
            globe: 1,
            zoom: 7,
            size: 16384,
            viewportClip: 0,
        });
        // Level 7's window (16,384 px: 180° a side) on the half facing the camera, centred on 0°E 0°N: every longitude
        // it spans and every latitude, the world's rows filling it
        expect([r.world.clip[0], r.world.clip[3]]).toEqual([0, 1]);
        expect(r.world.clip[1]).toBeCloseTo(0, 2);
        expect(r.world.clip[4]).toBeCloseTo(1, 2);
        // No 2048-segment sphere made for a globe the patch draws (Sphere Detail's first-time level 6)
        expect(r.sphereSegments).toBeLessThan(2048);
        expect(r.narrow).toMatchObject({ drawn: true, patch: true, zoom: 9, size: 4096 });
        // The box inside its window, cut on both sides
        expect(r.narrow.clip[0]).toBeGreaterThan(0);
        expect(r.narrow.clip[3]).toBeLessThan(1);
        expect(r.narrow.clip[0]).toBeLessThan(r.narrow.clip[3]);
        // The window centred on the box it drew (a mosaic pixel or two at most), its middle in the 10° box
        expect(Math.abs(r.middle.lon - r.view.lon)).toBeLessThan(2 * r.pixel);
        expect(Math.abs(r.middle.lat - r.view.lat)).toBeLessThan(2 * r.pixel);
        expect(Math.abs(r.view.lon - 37.35)).toBeLessThan(5);
        expect(Math.abs(r.view.lat + 3.07)).toBeLessThan(5);
    });

    test('a box across 180° drawn whole: its window past 180°, its clip on the copy nearest it; a polar cap from the whole width', async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            APP.setProjection('spherical');
            G.box(179, -17.5, 12);
            const view = () =>
                Object.fromEntries(Object.entries(G.dem()._patchView).map(([k, v]) => [k, +v.toFixed(6)]));
            const out = { across: { drawn: await G.drawn(), ...G.state(), view: view() } };
            const dem = G.dem();
            const mo = dem._atlasMaterial.uniforms.mosaicOrigin.value;
            out.west = G.placed(mo.x, mo.y).lon;
            out.east = G.placed(mo.x + dem.planeSize, mo.y).lon;
            G.box(0, 80, 30);
            out.cap = { drawn: await G.drawn(), ...G.state(), box: APP.viewportManager.globe.box() };
            return out;
        });
        // The globe's Auto two levels finer than the plane's rule (Kaveh 2026-11-19): 9 for a 12° box
        expect(r.across).toMatchObject({ drawn: true, patch: true, zoom: 9 });
        expect(r.across.view).toEqual({ lonMin: 173, lonMax: 185, latMin: -23.5, latMax: -11.5 });
        // Its window spans 180°: the west edge east of 160°E, the east one past 180°
        expect(r.west).toBeLessThan(180);
        expect(r.east).toBeGreaterThan(180);
        // The box's 12° in the middle of its window, not cut away (west past east)
        const [u0, , , u1] = r.across.clip;
        expect(u0).toBeGreaterThan(0.1);
        expect(u1).toBeLessThan(0.9);
        expect(u1 - u0).toBeGreaterThan(0.4);
        // A polar cap: every longitude from 65°N, the whole world's window at its level (16,384 px: level 6)
        expect(r.cap.box).toMatchObject({ west: -180, east: 180, north: 90 });
        expect(r.cap).toMatchObject({ drawn: true, patch: true, zoom: 6 });
        expect(r.cap.clip[0]).toBe(0);
        expect(r.cap.clip[3]).toBe(1);
    });

    test('a window of every longitude closes on itself at 180° (Kaveh 2026-11-18, the seam): its east edge and the pixel past it read the tiles its west edge starts with', async ({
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
            // The whole world's data viewport (the page may start on a narrower view)
            G.box(0, 0, 360, 180);
            // Over the North Pacific, the north pole on screen: what is seen spans every longitude
            const D = Math.PI / 180;
            const at = (lon, lat, r) =>
                APP.camera.position
                    .clone()
                    .set(
                        Math.cos(lat * D) * Math.sin(lon * D),
                        Math.sin(lat * D),
                        Math.cos(lat * D) * Math.cos(lon * D)
                    )
                    .multiplyScalar(r);
            const c = APP.controls;
            const centre = APP.globeCamera.toUser(at(0, 0, 0));
            c.target.copy(centre);
            c.object.position.copy(APP.globeCamera.toUser(at(175, 40, 2.6)));
            c.object.up.set(0, 1, 0);
            c.object.lookAt(centre);
            c.syncFromCamera();
            c.update();
            APP.syncCamera();
            // Drawn where the layer sent it: settled at its level and window
            const layer = [...APP.layers.values()].find((l) => l.renderer === G.dem());
            let last = '';
            for (let still = 0, i = 0; still < 5 && i < 300; i++) {
                await G.sleep(200);
                const dem = G.dem();
                const key = JSON.stringify([dem._renderedZoom, dem.zoom, layer._patchBox]);
                still = dem._renderedZoom === dem.zoom && key === last ? still + 1 : 0;
                last = key;
            }
            const dem = G.dem();
            const u = dem._atlasMaterial.uniforms;
            const ts = dem.tileSize;
            const ps = dem.planeSize;
            const mo = u.mosaicOrigin.value;
            const cols = u.visibleTileCount.value.x;
            const sX = u.tileOrigin.value.x;
            const row = Math.floor(u.visibleTileCount.value.y / 2);
            // A map entry: its tile's atlas layer, else its parent's and how many levels up (tiles still arriving)
            const layerAt = (x) => {
                const o = (row * cols + Math.floor(x / ts) - sX) * 4;
                return [...dem._tileMapData.slice(o, o + 3)];
            };
            return {
                box: layer._patchBox,
                world: ps === ts * 2 ** dem._renderedZoom,
                inMap: Math.floor((mo.x + ps + 1) / ts) - sX < cols && Math.floor((mo.x - 1) / ts) - sX >= 0,
                // The 180° meridian from both sides: the east edge and the pixel past it, the west edge and the pixel before it
                east: [layerAt(mo.x + ps), layerAt(mo.x + ps + 1)],
                west: [layerAt(mo.x), layerAt(mo.x + 1)],
                eastBefore: layerAt(mo.x + ps - 1),
                westBefore: layerAt(mo.x - 1),
            };
        });
        expect(r.box).toMatchObject({ west: -180, east: 180 });
        expect(r.world).toBe(true);
        expect(r.inMap).toBe(true);
        // The tiles at 180° from the east edge are those of the west edge (wrapped), each in the atlas or its parent
        expect(r.east).toEqual(r.west);
        expect(r.westBefore).toEqual(r.eastBefore);
        for (const [layer, parent] of [...r.east, r.westBefore])
            expect(Math.max(layer, parent)).toBeGreaterThanOrEqual(0);
    });

    test("Data Resolution on the globe's patch as on the plane: a level picked, Auto, one past what the box allows", async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const pick = (value) => {
                const select = APP.controlPanel.controls.get('Data Resolution').element;
                select.value = value;
                select.dispatchEvent(new Event('change'));
            };
            APP.projectManager.setActiveDataset(bundledId('gebco'));
            APP.setProjection('spherical');
            G.box(10, 46, 20);
            await G.drawn();
            const out = { auto: G.state().zoom };
            pick('6');
            await G.drawn();
            out.picked = G.state().zoom;
            // The whole world cannot be drawn at level 9 (one window holds 45°): the pick held over the window it
            // fills in the middle of the screen, the coarse globe around it (Kaveh 2026-11-18, "Hold it in the centre")
            G.box(0, 0, 360, 180);
            pick('9');
            await G.drawn();
            const layer = [...APP.layers.values()].find((l) => l.renderer === G.dem());
            for (let i = 0; i < 100 && !(G.dem()._underlayTexture && G.dem().sphereMesh.visible); i++)
                await G.sleep(100);
            out.past = {
                zoom: G.state().zoom,
                user: G.dem()._userZoom,
                held: layer._patchHeld,
                around: G.state().sphere,
                hole: G.dem().sphereMaterial.uniforms.holeOn.value,
            };
            pick('auto');
            await G.drawn();
            for (let i = 0; i < 50 && G.dem().sphereMesh.visible; i++) await G.sleep(100);
            out.back = { zoom: G.state().zoom, held: layer._patchHeld, around: G.state().sphere };
            // The Projection folder shows the patch's mesh detail, not the whole sphere's
            const row = (name) =>
                APP.controlPanel.controls.get(name)?.element?.closest('.prism-control-row')?.style.display;
            out.rows = { planar: row('Planar Detail'), sphere: row('Sphere Detail') };
            return out;
        });
        // Auto over a 20° box: the +2 rule's level 9 (8 when it sees the box wider)
        expect(r.auto).toBeGreaterThanOrEqual(8);
        expect(r.picked).toBe(6);
        expect(r.past).toEqual({ zoom: 9, user: 9, held: true, around: true, hole: 1 });
        // Auto again from the plane's camera pose, the north pole on screen: every longitude, level 6 at most (the
        // whole world's 16,384-px window), nothing held, no coarse globe
        expect(r.back).toEqual({ zoom: 6, held: false, around: false });
        expect(r.rows).toEqual({ planar: '', sphere: 'none' });
    });

    test('the probe reads the surface under the pointer; without the GPU atlas the whole sphere draws the globe, with it the patch again; back on the plane the plane as before', async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const THREE = await import('three');
            // The plane's whole world: the user's switch takes the Front pose (a narrower plane view is framed nearer:
            // Kaveh 2026-11-23, "Frame it, globe stays whole")
            APP.viewportManager.setViewportFromGeo(-180, 180, -90, 90);
            APP.viewportManager.recreateTexture();
            APP.clippingManager.setPlanarClippingToViewport();
            APP.setProjection('spherical', { user: true });
            G.box(10, 46, 20);
            await G.drawn();
            await G.sleep(500);
            // The pointer on the screen's middle: the box's middle faces the Front camera
            const panel = APP.dataAnalysisPanel;
            panel._mouse = new THREE.Vector2(0, 0);
            const probe = panel._sampleGlobeDEM(G.dem());
            const layer = APP.layers.get(bundledId('gebco'));
            const out = {
                probe: probe && {
                    lon: probe.samples[0].u * 360 - 180,
                    lat: probe.samples[0].v * 180 - 90,
                    value: probe.samples[0].value,
                },
                expected: layer.elevationAt(10, 46),
            };
            // Without the atlas: the whole sphere
            G.dem().setUseAtlas(false);
            await G.sleep(300);
            out.sphere = G.state();
            G.dem().setUseAtlas(true);
            await G.drawn();
            out.patchAgain = G.state();
            // Back on the plane: the plane's own placement, viewport clip
            APP.setProjection('planar', { user: true });
            const t0 = performance.now();
            while (performance.now() - t0 < 30000 && !G.dem()._isSettled) await G.sleep(100);
            out.plane = G.state();
            return out;
        });
        expect(r.probe).not.toBeNull();
        expect(Math.abs(r.probe.lon - 10)).toBeLessThan(0.2);
        expect(Math.abs(r.probe.lat - 46)).toBeLessThan(0.2);
        expect(Number.isFinite(r.probe.value)).toBe(true);
        expect(r.sphere).toMatchObject({ patch: false, plane: false, sphere: true, globe: 0 });
        expect(r.patchAgain).toMatchObject({ patch: true, plane: true, sphere: false, globe: 1 });
        expect(r.plane).toMatchObject({ patch: false, plane: true, sphere: false, globe: 0, viewportClip: 1 });
    });

    test("NASA's Blue Marble on the patch: read tile by tile in its atlas shader, one level finer than the terrain's, at most its finest (8); none in the sphere's", async ({
        prismPage: page,
    }) => {
        // Its tiles not reached: the drape asks for them, the level is under test
        await page.route('**/data/BlueMarble/500m/**', (route) => route.abort());
        const r = await page.evaluate(async () => {
            await APP.bundles.step('nasaBlueMarble');
            APP.setProjection('spherical');
            G.box(10, 46, 20);
            await G.drawn();
            const layer = [...APP.layers.values()].find((l) => l.draped);
            const t0 = performance.now();
            while (performance.now() - t0 < 30000 && !(G.dem()._atlasMaterial.uniforms.drapeCount.value > 0)) {
                await G.sleep(100);
            }
            const dem = G.dem();
            return {
                zoom: dem._renderedZoom,
                perTile: layer.renderer.perTile,
                levels: layer.drapeTiles?.levels,
                patch: dem._atlasMaterial.uniforms.drapeCount.value,
                sphere: dem.sphereMaterial.uniforms.drapeCount.value,
                pictures: !!layer.renderer._globeTexture,
            };
        });
        // The terrain at 8 or 9 over the 20° box (the +2 rule): Blue Marble's finest, 8
        expect(r).toMatchObject({ perTile: true, levels: [8], patch: 1, sphere: 0, pictures: false });
        expect(r.zoom).toBeGreaterThanOrEqual(8);
    });

    test("the patch's tiles: its box's and one around, on its window's copy, never folded at 180° or the south pole; its windows as large as the atlas holds with room for the levels under them, whatever the CPU tile cache (Kaveh 2026-11-19, 'Cut the cost now')", async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(() => {
            const dem = G.dem();
            const was = dem._patchView;
            const tiles = (view, zoom, sX, eX, sY, eY) => {
                dem._patchView = view;
                return dem._patchTileBox(zoom, sX, eX, sY, eY);
            };
            const out = {
                // 12° across 180° at level 9 (columns of 360° / 512), in a window past the last column (511), then
                // in one on the copy a period west
                across: tiles({ lonMin: 173, lonMax: 185, latMin: -23.5, latMax: -11.5 }, 9, 490, 530, 250, 310),
                west: tiles({ lonMin: 173, lonMax: 185, latMin: -23.5, latMax: -11.5 }, 9, -22, 18, 250, 310),
                // Down to the south pole at level 6: its rows past the data's last (47), not folded to the top
                south: tiles({ lonMin: -30, lonMax: 30, latMin: -90, latMax: -60 }, 6, 0, 63, 0, 63),
                // Cut by the window
                cut: tiles({ lonMin: -30, lonMax: 30, latMin: -90, latMax: -60 }, 6, 30, 63, 45, 63),
            };
            dem._patchView = was;
            // The largest window by the atlas's slots: (2 × plane / 256 + 3)² tiles and a third more under them
            const atlas = dem._tileAtlas;
            const slots = atlas.capacity;
            const cache = dem.tileCache.maxSize;
            const plane = (capacity, cacheSize) => {
                atlas.capacity = capacity;
                dem.tileCache.maxSize = cacheSize;
                return dem.getMaxPlaneSize();
            };
            out.planes = [
                plane(6656, 6500),
                plane(6656, 1000),
                plane(5120, 6500),
                plane(2048, 6500),
                plane(1000, 6500),
            ];
            atlas.capacity = slots;
            dem.tileCache.maxSize = cache;
            return out;
        });
        expect(r.across).toEqual({ startX: 501, endX: 520, startY: 271, endY: 290 });
        expect(r.west).toEqual({ startX: -11, endX: 8, startY: 271, endY: 290 });
        expect(r.south).toEqual({ startX: 25, endX: 38, startY: 41, endY: 49 });
        expect(r.cut).toEqual({ startX: 30, endX: 38, startY: 45, endY: 49 });
        // 16,384 px from 4,992 slots of room (4,489 tiles), whatever the cache; 8,192 below that; 4,096 past 750
        expect(r.planes).toEqual([16384, 16384, 8192, 8192, 4096]);
    });
});
