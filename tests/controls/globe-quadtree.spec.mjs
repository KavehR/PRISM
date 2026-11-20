/**
 * Test: the globe's Quadtree (Kaveh 2026-11-20, "Full quadtree"; design "Globe Quadtree", phase 1 "Draw"). Visualization
 * Controls › Projection › Acceleration Structure, under Projection: Visible Patch (the default until phase 4) or
 * Quadtree, one choice for every DEM, shown on the globe only; under Quadtree Planar Detail and Sphere Detail hide. In
 * his window (2000 × 1031: a 3-D view of 859 rows), the switch's view draws L7 in the middle; his three pictures draw
 * L7, L8 and L9 data in the middle (each node at the level its distance needs, 8 GEBCO samples a pixel); every drawn
 * node has its own tile in the atlas once loaded; no gap between nodes (every pixel whose line of sight reaches the
 * terrain's lowest sphere is terrain); back to the Visible Patch it draws as before; no console errors.
 */
/* global G, bundledId */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test.setTimeout(240000);
// His Chrome window: the 3-D view 859 rows tall (the levels follow the screen's pixels)
test.use({ viewport: { width: 2000, height: 1031 } });

/** In the page (window.G): the terrain, the camera placed in the globe's frame, the quadtree's settling, its gaps */
const HELPERS = () => {
    const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
    const DEG = Math.PI / 180;
    window.G = {
        sleep,
        dem: () => APP.terrainDem(),
        q: () => APP.terrainDem()._globeQuadtree,
        /** The Acceleration Structure as the user picks it */
        pick(value) {
            const select = APP.controlPanel.controls.get('Acceleration Structure').element;
            select.value = value;
            select.dispatchEvent(new Event('change'));
        },
        /** Whether a Visualization Controls row shows */
        shown: (name) =>
            APP.controlPanel.controls.get(name)?.element?.closest('.prism-control-row')?.style.display !== 'none',
        /** The globe's data viewport: every longitude, as the switch from the world's plane sets it */
        world() {
            const g = APP.viewportManager.globe;
            g.setState({ lon: 0, lat: 0, width: 360, height: 360 });
            APP.clippingManager.setGlobeClippingToViewport(g.box());
            APP.syncCamera();
        },
        /** The camera `km` above (lon, lat), looking at (lookLon, lookLat) on the ground, or at the globe's centre */
        pose(lon, lat, km, look = null) {
            const unit = (lo, la, r) =>
                APP.camera.position
                    .clone()
                    .set(
                        Math.cos(la * DEG) * Math.sin(lo * DEG),
                        Math.sin(la * DEG),
                        Math.cos(la * DEG) * Math.cos(lo * DEG)
                    )
                    .multiplyScalar(r);
            const c = APP.controls;
            const target = APP.globeCamera.toUser(look ? unit(look[0], look[1], 1) : unit(0, 0, 0));
            const eye = APP.globeCamera.toUser(unit(lon, lat, 1 + km / 6371));
            c.target.copy(target);
            c.object.position.copy(eye);
            c.object.up.set(0, 1, 0);
            c.object.lookAt(target);
            c.syncFromCamera?.();
            c.update();
            APP.syncCamera();
        },
        /** Until the quadtree has asked for and shown every tile it wants (each drawn node its own tile) */
        async settle(timeout = 90000) {
            const t0 = performance.now();
            let c = null;
            while (performance.now() - t0 < timeout) {
                await sleep(300);
                const q = G.q();
                if (!q) continue;
                c = q.coverage();
                if (c.inFlight === 0 && c.queued === 0 && !q._pagesDirty && !q._commitTimer && c.withData === c.nodes) {
                    return { settled: true, ...c, stats: JSON.parse(JSON.stringify(q.stats)) };
                }
            }
            return { settled: false, ...c, stats: JSON.parse(JSON.stringify(G.q()?.stats ?? {})) };
        },
        /** Pixels where the background shows though the line of sight reaches the terrain's lowest sphere */
        async gaps() {
            const THREE = await import('three');
            const r = APP.renderer;
            const gl = r.getContext();
            const rMin = G.q()._relief().rMin;
            const before = APP.scene.background;
            APP.scene.background = new THREE.Color(1, 0, 1);
            r.render(APP.scene, APP.camera);
            const w = gl.drawingBufferWidth;
            const h = gl.drawingBufferHeight;
            const px = new Uint8Array(w * h * 4);
            gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
            APP.scene.background = before;
            r.render(APP.scene, APP.camera);
            const ray = new THREE.Raycaster();
            const ndc = new THREE.Vector2();
            const hit = new THREE.Vector3();
            const inner = new THREE.Sphere(new THREE.Vector3(), rMin);
            let inside = 0;
            let gaps = 0;
            for (let row = 0; row < h; row += 2) {
                for (let x = 0; x < w; x += 2) {
                    ndc.set(((x + 0.5) / w) * 2 - 1, ((row + 0.5) / h) * 2 - 1);
                    ray.setFromCamera(ndc, APP.camera);
                    if (!ray.ray.intersectSphere(inner, hit)) continue;
                    inside++;
                    const o = (row * w + x) * 4;
                    if (px[o] > 250 && px[o + 1] < 5 && px[o + 2] > 250) gaps++;
                }
            }
            return { inside, gaps };
        },
    };
};

/** No console error the test did not expect (known ones filtered) */
async function expectNoErrors(page) {
    const { filterKnownErrors } = await import('../helpers/known-errors.mjs');
    expect(filterKnownErrors(page._prismConsoleErrors)).toEqual([]);
}

test.describe('Globe Quadtree', () => {
    test.beforeEach(async ({ prismPage: page }) => {
        await page.evaluate(HELPERS);
        await page.waitForFunction(() => !!APP.terrainDem?.()?._tileAtlas, null, { timeout: 60000 });
        // The boot's end (its last step sets the camera's pose): set when every dataset is in
        await page.waitForFunction(() => typeof APP.handleExampleLoad === 'function', null, { timeout: 120000 });
        // GEBCO selected: the Projection folder's DEM rows show for it
        await page.evaluate(async () => {
            projectManager.setActiveDataset(bundledId('gebco'));
            await G.sleep(300);
        });
        // His 3-D view's 859 rows, whatever else the page docks
        const rows = await page.evaluate(() => APP.renderer.domElement.height);
        if (rows !== 859) {
            await page.setViewportSize({ width: 2000, height: 1031 + 859 - rows });
            await page.waitForFunction(() => APP.renderer.domElement.height === 859, null, { timeout: 10000 });
        }
    });

    test('Acceleration Structure: under Projection, Visible Patch by default, on the globe only; Quadtree hides Planar and Sphere Detail', async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const panel = APP.controlPanel;
            const select = panel.controls.get('Acceleration Structure').element;
            const rows = [...select.closest('.prism-control-row').parentElement.children].map(
                (row) => row.querySelector('.prism-control-label, label')?.textContent?.trim() ?? ''
            );
            const out = {
                options: [...select.options].map((o) => [o.value, o.textContent]),
                value: select.value,
                afterProjection: rows.indexOf('Acceleration Structure') === rows.indexOf('Projection') + 1,
                plane: G.shown('Acceleration Structure'),
            };
            APP.setProjection('spherical', { user: true });
            await G.sleep(1500);
            out.globe = {
                row: G.shown('Acceleration Structure'),
                planar: G.shown('Planar Detail'),
                patch: G.dem()._patch,
            };
            G.pick('quadtree');
            await G.sleep(300);
            const dem = G.dem();
            out.quadtree = {
                quadtree: dem._quadtree,
                patch: dem._patch,
                plane: dem.planeMesh.visible,
                sphere: dem.sphereMesh.visible,
                planar: G.shown('Planar Detail'),
                sphereRow: G.shown('Sphere Detail'),
            };
            APP.setProjection('planar', { user: true });
            await G.sleep(1500);
            out.backOnPlane = {
                row: G.shown('Acceleration Structure'),
                quadtree: dem._quadtree,
                plane: dem.planeMesh.visible,
            };
            return out;
        });
        expect(r.options).toEqual([
            ['patch', 'Visible Patch'],
            ['quadtree', 'Quadtree'],
        ]);
        expect(r.value).toBe('patch');
        expect(r.afterProjection).toBe(true);
        expect(r.plane).toBe(false);
        expect(r.globe).toEqual({ row: true, planar: true, patch: true });
        expect(r.quadtree).toEqual({
            quadtree: true,
            patch: false,
            plane: false,
            sphere: false,
            planar: false,
            sphereRow: false,
        });
        expect(r.backOnPlane).toEqual({ row: false, quadtree: false, plane: true });
        await expectNoErrors(page);
    });

    test("the switch's view and his three pictures: L7, L7, L8, L9 data in the middle; every drawn node its own tile; no gap", async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const out = {};
            APP.setProjection('spherical', { user: true });
            await G.sleep(1500);
            // The whole world in the data viewport (the full boot's plane view is narrower): no node left out by the box
            G.world();
            G.pick('quadtree');
            const front = await G.settle();
            out.front = { ...front, ...(await G.gaps()) };
            // (1) 7,700 km over 20°E 30°N, the whole globe in view, the Arctic on screen
            G.pose(20, 30, 7700);
            out.one = { ...(await G.settle()), ...(await G.gaps()) };
            // (2) 4,000 km over 20°E 12°N, tilted to 20°E 36°N, the horizon in view
            G.pose(20, 12, 4000, [20, 36]);
            out.two = { ...(await G.settle()), ...(await G.gaps()) };
            // (3) 1,350 km over 19°E 33°N, straight down
            G.pose(19, 33, 1350, [19, 33]);
            out.three = { ...(await G.settle()), ...(await G.gaps()) };
            return out;
        });
        for (const view of ['front', 'one', 'two', 'three']) {
            const v = r[view];
            // Loaded: every drawn node draws its own tile; the line of sight to the terrain always meets it
            expect(v.settled, view).toBe(true);
            expect(v.withData, view).toBe(v.nodes);
            expect(v.inside, view).toBeGreaterThan(10000);
            expect(v.gaps, view).toBe(0);
        }
        // The switch's view: L7 in the middle (the design's 764 nodes over the sea-level horizon, L6 556, L7 208; the
        // relief's ring past it adds L6 nodes)
        expect(r.front.stats.middle).toEqual({ z: 7, data: 7 });
        expect(Object.keys(r.front.stats.levels).sort()).toEqual(['6', '7']);
        expect(r.front.stats.levels[7]).toBeGreaterThan(150);
        expect(r.front.stats.levels[7]).toBeLessThan(300);
        expect(r.front.nodes).toBeGreaterThan(650);
        expect(r.front.nodes).toBeLessThan(1700);
        expect(r.one.stats.middle).toEqual({ z: 7, data: 7 });
        expect(r.two.stats.middle).toEqual({ z: 8, data: 8 });
        expect(r.three.stats.middle).toEqual({ z: 10, data: 9 });
        expect(Object.keys(r.three.stats.levels).sort()).toEqual(['10', '9']);
        await expectNoErrors(page);
    });

    test('back to the Visible Patch: the patch draws as before, the quadtree hidden, its tiles let go; no console errors', async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            APP.setProjection('spherical', { user: true });
            await G.sleep(1500);
            G.pick('quadtree');
            await G.settle();
            const q = G.q();
            G.pick('patch');
            const dem = G.dem();
            // The patch drawn where it was sent, still for a second
            const t0 = performance.now();
            let still = 0;
            let last = '';
            while (performance.now() - t0 < 60000 && still < 5) {
                await G.sleep(200);
                const delta = dem.getOffsetDelta();
                const key = JSON.stringify([dem._renderedZoom, dem.zoom, dem.planeSize]);
                const ready = dem._renderedZoom === dem.zoom && Math.abs(delta.dx) < 1 && Math.abs(delta.dy) < 1;
                still = ready && key === last ? still + 1 : 0;
                last = key;
            }
            return {
                patch: dem._patch,
                quadtree: dem._quadtree,
                plane: dem.planeMesh.visible,
                group: q.group.visible,
                zoom: dem._renderedZoom,
                quadtreePinned: dem._tileAtlas._pins.has(q),
                row: G.shown('Planar Detail'),
            };
        });
        // The switch's pose at the baseline level 7 (Kaveh 2026-11-19), as before the quadtree
        expect(r).toEqual({
            patch: true,
            quadtree: false,
            plane: true,
            group: false,
            zoom: 7,
            quadtreePinned: false,
            row: true,
        });
        await expectNoErrors(page);
    });
});
