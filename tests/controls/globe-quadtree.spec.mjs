/**
 * Test: the globe's Quadtree (Kaveh 2026-11-20, "Full quadtree"; design "Globe Quadtree", phase 1 "Draw"). Visualization
 * Controls › Projection › Acceleration Structure, under Projection: Quadtree (the default from phase 4, 2026-11-21) or
 * Visible Patch, one choice for every DEM, shown on both projections from phase 5 (each its own: the plane's in
 * tests/controls/plane-quadtree.spec.mjs); under Quadtree Planar Detail and Sphere Detail hide. In
 * his window (2000 × 1031: a 3-D view of 859 rows), the switch's view draws L7 in the middle; his three pictures draw
 * L7, L8 and L9 data in the middle (each node at the level its distance needs, 8 GEBCO samples a pixel); every drawn
 * node has its own tile in the atlas once loaded; no gap between nodes (every pixel whose line of sight reaches the
 * terrain's lowest sphere is terrain); back to the Visible Patch it draws as before; no console errors.
 *
 * Phase 2, "Use": nothing drawn or hovered past the globe's data viewport box, nothing drawn past the clipping box;
 * hover and the probe read the level drawn under the pointer (a mesh point reads the height drawn there); a level
 * picked in Data Resolution is held in the middle of the screen within three quarters of the atlas, no node reading
 * a finer one elsewhere; the status bar shows the levels drawn ("Auto L7 (L6–L7)") and the nodes; under Quadtree the
 * Data Resolution row shows, Planar and Sphere Detail do not.
 *
 * Phase 4, "Speed": while the camera moves its nodes reach the drape at once ('nodes'), the layers placed on the
 * ground hear 'tiles' only once the camera rests (each re-places every point).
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
            G.box(0, 0, 360, 360);
        },
        /** The globe's data viewport on (lon, lat), width by height, as a file sets it; the clipping follows */
        box(lon, lat, width, height = width) {
            const g = APP.viewportManager.globe;
            g.setState({ lon, lat, width, height });
            APP.clippingManager.setGlobeClippingToViewport(g.box());
            APP.syncCamera();
        },
        /** A Data Resolution level picked as the user picks it ('auto' or a level) */
        resolution(value) {
            const select = APP.controlPanel.controls.get('Data Resolution').element;
            select.value = String(value);
            select.dispatchEvent(new Event('change'));
        },
        /** Where a point of the globe's frame (lon, lat, radius) shows in the page, CSS pixels */
        screenOf(lon, lat, r = 1) {
            const p = APP.camera.position
                .clone()
                .set(
                    r * Math.cos(lat * DEG) * Math.sin(lon * DEG),
                    r * Math.sin(lat * DEG),
                    r * Math.cos(lat * DEG) * Math.cos(lon * DEG)
                )
                .project(APP.camera);
            const rect = APP.renderer.domElement.getBoundingClientRect();
            return {
                x: rect.left + ((p.x + 1) / 2) * rect.width,
                y: rect.top + ((1 - p.y) / 2) * rect.height,
                ndc: { x: p.x, y: p.y },
            };
        },
        /** The DEM hover's cursor label: its latitude, longitude and value; null while hidden */
        label() {
            const label = [...document.querySelectorAll('body > div')].find((d) =>
                /^Lat -?[\d.]+°Lon /.test(d.textContent)
            );
            if (!label || label.style.display !== 'block') return null;
            const m = /^Lat (-?[\d.]+)°Lon (-?[\d.]+)°\w+ (-?[\d.]+)/.exec(label.textContent);
            return m ? { lat: +m[1], lon: +m[2], value: +m[3] } : null;
        },
        /**
         * The terrain's pixels whose ground lies outside a box by more than `margin` degrees: the quadtree drawn alone
         * (no other layer), flat at sea level for this draw (each pixel's line of sight then meets the ground drawn
         * there on the sea-level sphere)
         */
        async outside(box, margin = 0.2) {
            const THREE = await import('three');
            const q = G.q();
            const u = q.material.uniforms;
            const relief = [u.globeRescaleSurface.value, u.globeRescaleDepth.value];
            u.globeRescaleSurface.value = 0;
            u.globeRescaleDepth.value = 0;
            for (const mesh of q.meshes) mesh.layers.enable(31);
            const mask = APP.camera.layers.mask;
            APP.camera.layers.set(31);
            const before = APP.scene.background;
            APP.scene.background = new THREE.Color(1, 0, 1);
            const r = APP.renderer;
            const gl = r.getContext();
            r.render(APP.scene, APP.camera);
            const w = gl.drawingBufferWidth;
            const h = gl.drawingBufferHeight;
            const px = new Uint8Array(w * h * 4);
            gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
            APP.camera.layers.mask = mask;
            for (const mesh of q.meshes) mesh.layers.disable(31);
            APP.scene.background = before;
            [u.globeRescaleSurface.value, u.globeRescaleDepth.value] = relief;
            r.render(APP.scene, APP.camera);
            const ray = new THREE.Raycaster();
            const ndc = new THREE.Vector2();
            const hit = new THREE.Vector3();
            const sphere = new THREE.Sphere(new THREE.Vector3(), u.globeRadius.value);
            // Inside the box grown by the margin (west past east across 180°)
            const inBox = (lon, lat) => {
                if (lat < box.south - margin || lat > box.north + margin) return false;
                if (box.west <= -180 && box.east >= 180) return true;
                const width = box.east - box.west + (box.east < box.west ? 360 : 0) + 2 * margin;
                return (((lon - (box.west - margin)) % 360) + 360) % 360 <= width;
            };
            let drawn = 0;
            let outside = 0;
            let sample = null;
            for (let row = 0; row < h; row += 2) {
                for (let x = 0; x < w; x += 2) {
                    const o = (row * w + x) * 4;
                    if (px[o] > 250 && px[o + 1] < 5 && px[o + 2] > 250) continue;
                    ndc.set(((x + 0.5) / w) * 2 - 1, ((row + 0.5) / h) * 2 - 1);
                    ray.setFromCamera(ndc, APP.camera);
                    if (!ray.ray.intersectSphere(sphere, hit)) continue;
                    drawn++;
                    const lon = Math.atan2(hit.x, hit.z) / DEG;
                    const lat = Math.asin(Math.max(-1, Math.min(1, hit.y / hit.length()))) / DEG;
                    if (!inBox(lon, lat)) {
                        outside++;
                        sample ??= { lon: +lon.toFixed(3), lat: +lat.toFixed(3) };
                    }
                }
            }
            return { drawn, outside, sample };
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

    test("Acceleration Structure: under Projection, on both projections each its own (phase 5): Quadtree by default on both (the globe's from phase 4, the plane's from 2026-11-22); Quadtree hides Planar and Sphere Detail, the Visible Patch shows Planar Detail", async ({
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
            // The plane's whole world: the user's switch takes the Front pose (a narrower plane view is framed nearer:
            // Kaveh 2026-11-23, "Frame it, globe stays whole")
            APP.viewportManager.setViewportFromGeo(-180, 180, -90, 90);
            APP.viewportManager.recreateTexture();
            APP.clippingManager.setPlanarClippingToViewport();
            APP.setProjection('spherical', { user: true });
            await G.sleep(1500);
            const dem = G.dem();
            out.globe = {
                row: G.shown('Acceleration Structure'),
                value: select.value,
                quadtree: dem._quadtree,
                patch: dem._patch,
                plane: dem.planeMesh.visible,
                sphere: dem.sphereMesh.visible,
                planar: G.shown('Planar Detail'),
                sphereRow: G.shown('Sphere Detail'),
            };
            G.pick('patch');
            await G.sleep(300);
            out.patch = {
                quadtree: dem._quadtree,
                patch: dem._patch,
                planar: G.shown('Planar Detail'),
            };
            APP.setProjection('planar', { user: true });
            await G.sleep(1500);
            // The plane's own choice shown there (its Quadtree), drawn again
            const t0 = performance.now();
            while (performance.now() - t0 < 20000 && !dem._globeQuadtree.group.visible) await G.sleep(100);
            out.backOnPlane = {
                row: G.shown('Acceleration Structure'),
                value: select.value,
                quadtree: dem._quadtree,
                plane: dem.planeMesh.visible,
            };
            return out;
        });
        expect(r.options).toEqual([
            ['patch', 'Visible Patch'],
            ['quadtree', 'Quadtree'],
        ]);
        // On the plane the plane's own choice: the Quadtree too (Kaveh 2026-11-22)
        expect(r.value).toBe('quadtree');
        expect(r.afterProjection).toBe(true);
        expect(r.plane).toBe(true);
        expect(r.globe).toEqual({
            row: true,
            value: 'quadtree',
            quadtree: true,
            patch: false,
            plane: false,
            sphere: false,
            planar: false,
            sphereRow: false,
        });
        expect(r.patch).toEqual({ quadtree: false, patch: true, planar: true });
        expect(r.backOnPlane).toEqual({ row: true, value: 'quadtree', quadtree: true, plane: false });
        await expectNoErrors(page);
    });

    test("the switch's view and his three pictures: L7, L7, L8, L9 data in the middle; every drawn node its own tile; no gap", async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const out = {};
            // The plane's whole world: the user's switch takes the Front pose (a narrower plane view is framed nearer:
            // Kaveh 2026-11-23, "Frame it, globe stays whole")
            APP.viewportManager.setViewportFromGeo(-180, 180, -90, 90);
            APP.viewportManager.recreateTexture();
            APP.clippingManager.setPlanarClippingToViewport();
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
            // The plane's whole world: the user's switch takes the Front pose (a narrower plane view is framed nearer:
            // Kaveh 2026-11-23, "Frame it, globe stays whole")
            APP.viewportManager.setViewportFromGeo(-180, 180, -90, 90);
            APP.viewportManager.recreateTexture();
            APP.clippingManager.setPlanarClippingToViewport();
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

    test('the data viewport box and the clipping box: nothing drawn past them, nothing hovered past the box', async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            // The plane's whole world: the user's switch takes the Front pose (a narrower plane view is framed nearer:
            // Kaveh 2026-11-23, "Frame it, globe stays whole")
            APP.viewportManager.setViewportFromGeo(-180, 180, -90, 90);
            APP.viewportManager.recreateTexture();
            APP.clippingManager.setPlanarClippingToViewport();
            APP.setProjection('spherical', { user: true });
            await G.sleep(1500);
            G.pick('quadtree');
            // A 40° × 30° data viewport round 20°E 30°N (0°E to 40°E, 15°N to 45°N), seen from 7,700 km
            G.box(20, 30, 40, 30);
            G.pose(20, 30, 7700);
            const out = { settle: await G.settle() };
            const box = APP.viewportManager.globe.box();
            out.box = { box, ...(await G.outside(box)) };
            // The clipping sliders narrower: 10°E to 25°E, 25°N to 35°N
            const clip = { west: 10, east: 25, south: 25, north: 35 };
            APP.clippingManager.setBox(clip);
            await G.sleep(200);
            out.clip = await G.outside(clip);
            APP.clippingManager.setGlobeClippingToViewport(box);
            await G.sleep(200);
            // Where the pointer goes: inside the box, and outside it on the globe
            const r = G.q().material.uniforms.globeRadius.value;
            out.inside = G.screenOf(20, 30, r);
            out.past = G.screenOf(55, 30, r);
            return out;
        });
        expect(r.settle.settled).toBe(true);
        // The box's ground is drawn, none of it past the box (before: a node across its edge drew whole)
        expect(r.box.drawn).toBeGreaterThan(10000);
        expect(r.box.outside, JSON.stringify(r.box.sample)).toBe(0);
        expect(r.clip.drawn).toBeGreaterThan(1000);
        expect(r.clip.drawn).toBeLessThan(r.box.drawn);
        expect(r.clip.outside, JSON.stringify(r.clip.sample)).toBe(0);
        // Hovered inside the box: read; past it: nothing
        const hover = async (at) => {
            await page.mouse.move(at.x + 1, at.y);
            await page.mouse.move(at.x, at.y);
            await page.waitForTimeout(150);
            return page.evaluate(() => G.label());
        };
        await expect.poll(async () => !!(await hover(r.inside)), { timeout: 30000 }).toBe(true);
        expect(await hover(r.past)).toBeNull();
        await expectNoErrors(page);
    });

    test('hover and the probe read the level drawn under the pointer: a mesh point reads the height drawn there', async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const THREE = await import('three');
            const m = await import('./src/rendering/renderers/GlobeQuadtree.js');
            // The plane's whole world: the user's switch takes the Front pose (a narrower plane view is framed nearer:
            // Kaveh 2026-11-23, "Frame it, globe stays whole")
            APP.viewportManager.setViewportFromGeo(-180, 180, -90, 90);
            APP.viewportManager.recreateTexture();
            APP.clippingManager.setPlanarClippingToViewport();
            APP.setProjection('spherical', { user: true });
            await G.sleep(1500);
            G.world();
            G.pick('quadtree');
            // (3): 1,350 km over 19°E 33°N, straight down: the mesh at L10 in the middle, reading L9
            G.pose(19, 33, 1350, [19, 33]);
            const out = { settle: await G.settle() };
            const q = G.q();
            const dem = G.dem();
            const layer = APP.layers.get(bundledId('gebco'));
            // An inner point of the middle's node (its 17th row and column), where the shader places it
            const leaf = m.leafAt(q.grid, q.leaves, 19, 33);
            const drawn = dem.levelAt(19, 33);
            const D = drawn.data;
            const s = leaf.z - D;
            const qx = (leaf.x * 256 + 128) >> s;
            const qy = (leaf.y * 256 + 128) >> s;
            const a = q.grid.levels[D].affine;
            const lon = a[0] + (qx + 0.5) * a[1];
            const lat = a[2] + (qy + 0.5) * a[3];
            const tile = dem.tileCache.peek(`${q.grid.folder}/${D}/${qx >> 8}/${qy >> 8}`);
            const height = tile.floatData[(qy & 255) * 256 + (qx & 255)];
            const read = {};
            const value = layer.elevationAt(lon, lat, read);
            // The reader before: the plane's zoom, its own pixels' place
            dem.levelAt = () => null;
            const before = {};
            const was = layer.elevationAt(lon, lat, before);
            delete dem.levelAt;
            out.point = {
                leaf: leaf.z,
                D,
                height,
                value,
                level: read.level,
                was,
                wasLevel: before.level,
                zoom: dem.zoom,
            };
            // That point's place on the screen, raised as drawn
            const u = q.material.uniforms;
            const minZ = u.normMin.value;
            const maxZ = u.normMax.value;
            const e = Math.max(minZ, Math.min(maxZ, height));
            const radius = u.globeRadius.value + e * (e >= 0 ? u.globeRescaleSurface.value : u.globeRescaleDepth.value);
            const at = G.screenOf(lon, lat, radius);
            out.at = at;
            // The probe through that point exactly
            const panel = APP.dataAnalysisPanel;
            panel._mouse = new THREE.Vector2(at.ndc.x, at.ndc.y);
            const probe = panel._sampleGlobeDEM(dem);
            const sample = probe?.samples[0];
            out.probe = sample && {
                lon: sample.u * 360 - 180,
                lat: sample.v * 180 - 90,
                value: sample.value,
            };
            out.point.lon = lon;
            out.point.lat = lat;
            return out;
        });
        expect(r.settle.settled).toBe(true);
        // The middle's node is L10 reading L9: a mesh point reads the height the shader draws there, at L9
        expect(r.point.leaf).toBe(10);
        expect(r.point.D).toBe(9);
        expect(r.point.level).toBe(9);
        expect(Math.abs(r.point.value - r.point.height)).toBeLessThan(1e-3);
        // Before, at the plane's zoom (the patch's L7 at the switch's view), not the level drawn
        expect(r.point.zoom).toBeLessThan(9);
        expect(r.point.wasLevel).toBeLessThan(9);
        // The probe through it: that point, that height
        expect(Math.abs(r.probe.lon - r.point.lon)).toBeLessThan(0.01);
        expect(Math.abs(r.probe.lat - r.point.lat)).toBeLessThan(0.01);
        expect(Math.abs(r.probe.value - r.point.height)).toBeLessThan(2);
        // Hovered there: the cursor label reads what the terrain reads at its point, at the level drawn
        await expect
            .poll(
                async () => {
                    await page.mouse.move(r.at.x + 1, r.at.y);
                    await page.mouse.move(r.at.x, r.at.y);
                    return page.evaluate(() => G.label());
                },
                { timeout: 30000 }
            )
            .not.toBeNull();
        const shown = await page.evaluate(() => {
            const label = G.label();
            const read = {};
            const value = APP.layers.get(bundledId('gebco')).elevationAt(label.lon, label.lat, read);
            return { label, value, level: read.level };
        });
        expect(shown.level).toBe(9);
        expect(Math.abs(shown.label.value - shown.value)).toBeLessThan(5);
        await expectNoErrors(page);
    });

    test('a picked Data Resolution level: held in the middle within three quarters of the atlas, never finer elsewhere; the status bar; the rows', async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const statusBar = async () => {
                await G.sleep(300);
                return {
                    res: document.getElementById('datares-value').textContent,
                    tess: document.getElementById('tess-value').textContent,
                    zoom: document.getElementById('zoom-value').textContent,
                };
            };
            // The plane's whole world: the user's switch takes the Front pose (a narrower plane view is framed nearer:
            // Kaveh 2026-11-23, "Frame it, globe stays whole")
            APP.viewportManager.setViewportFromGeo(-180, 180, -90, 90);
            APP.viewportManager.recreateTexture();
            APP.clippingManager.setPlanarClippingToViewport();
            APP.setProjection('spherical', { user: true });
            await G.sleep(1500);
            G.world();
            G.pick('quadtree');
            const out = { auto: await G.settle() };
            out.autoBar = await statusBar();
            out.rows = {
                resolution: G.shown('Data Resolution'),
                planar: G.shown('Planar Detail'),
                sphere: G.shown('Sphere Detail'),
            };
            // Level 9 picked: the middle reads it as soon as its tiles are in, the limb its own level
            G.resolution(9);
            const q = G.q();
            const dem = G.dem();
            const t0 = performance.now();
            while (performance.now() - t0 < 60000 && dem.levelAt(0, 0)?.level !== 9) await G.sleep(200);
            out.picked = {
                stats: JSON.parse(JSON.stringify(q.stats)),
                middle: dem.levelAt(0, 0)?.level,
                limb: dem.levelAt(60, 0)?.level,
                wanted: q._wanted.length,
                limit: 0.75 * dem._tileAtlas.capacity,
                coarse: q.leaves.filter((l) => l.z < 9).length,
            };
            out.pickedBar = await statusBar();
            // Level 4: no node reads a finer one, the mesh three past it at most
            G.resolution(4);
            await G.sleep(300);
            out.four = {
                stats: JSON.parse(JSON.stringify(q.stats)),
                finest: Math.max(...q.leaves.map((l) => l.z)),
                tiles: Math.max(...q._wanted.map((t) => t.z)),
            };
            G.resolution('auto');
            out.back = await G.settle();
            out.backBar = await statusBar();
            return out;
        });
        expect(r.auto.settled).toBe(true);
        expect(r.auto.stats.held).toBeNull();
        // "Auto L7 (L6–L7)", its nodes in Tess, the middle's level in Zoom
        expect(r.autoBar.res).toBe('Auto L7 (L6–L7)');
        expect(r.autoBar.tess).toBe(`${r.auto.nodes} nodes`);
        expect(r.autoBar.zoom).toContain('(DEM z7)');
        expect(r.rows).toEqual({ resolution: true, planar: false, sphere: false });
        // Held in the middle: its box of L9 tiles, within three quarters of the atlas, read by the coarser nodes there
        expect(r.picked.stats.pick).toBe(9);
        expect(r.picked.stats.held.level).toBe(9);
        expect(r.picked.stats.middle).toEqual({ z: 7, data: 9 });
        expect(r.picked.stats.data).toEqual({ min: 6, max: 9 });
        expect(r.picked.middle).toBe(9);
        expect(r.picked.limb).toBe(6);
        expect(r.picked.wanted).toBeLessThanOrEqual(r.picked.limit);
        expect(r.picked.coarse).toBe(r.picked.stats.nodes);
        expect(r.pickedBar.res).toBe('L9 (L6–L9)');
        // Level 4: the last level drawn
        expect(r.four.stats.data.max).toBe(4);
        expect(r.four.stats.held).toBeNull();
        expect(r.four.finest).toBeLessThanOrEqual(7);
        expect(r.four.tiles).toBeLessThanOrEqual(4);
        // Auto again: as before the pick
        expect(r.back.settled).toBe(true);
        expect(r.back.stats.held).toBeNull();
        expect(r.backBar.res).toBe('Auto L7 (L6–L7)');
        await expectNoErrors(page);
    });

    test("moving: its nodes reach the drape at once ('nodes'), the layers placed on the ground only once the camera rests ('tiles')", async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            // The plane's whole world: the user's switch takes the Front pose (a narrower plane view is framed nearer:
            // Kaveh 2026-11-23, "Frame it, globe stays whole")
            APP.viewportManager.setViewportFromGeo(-180, 180, -90, 90);
            APP.viewportManager.recreateTexture();
            APP.clippingManager.setPlanarClippingToViewport();
            APP.setProjection('spherical', { user: true });
            await G.sleep(1500);
            G.world();
            G.pick('quadtree');
            await G.settle();
            const heard = [];
            const t0 = performance.now();
            const off = APP.layers.terrain.onChange((what) => heard.push({ what, at: performance.now() - t0 }));
            const q = G.q();
            let changed = 0;
            // Turning and closing in, a pose every 40 ms for about a second: the nodes change at every one
            for (let i = 1; i <= 25; i++) {
                const before = q.leaves;
                G.pose(i * 1.5, 0, 14026 - i * 150);
                if (q.leaves !== before) changed++;
                await G.sleep(40);
            }
            const stopped = performance.now() - t0;
            await G.sleep(1500);
            off();
            return { heard, changed, stopped };
        });
        const moving = r.heard.filter((h) => h.at < r.stopped);
        const rested = r.heard.filter((h) => h.at >= r.stopped && h.what === 'tiles');
        expect(r.changed).toBeGreaterThan(10);
        expect(moving.some((h) => h.what === 'nodes')).toBe(true);
        expect(moving.filter((h) => h.what === 'tiles')).toEqual([]);
        // Once the camera rests, after its commits rest (300 ms)
        expect(rested.length).toBeGreaterThanOrEqual(1);
        expect(rested[0].at - r.stopped).toBeGreaterThan(200);
        await expectNoErrors(page);
    });
});
