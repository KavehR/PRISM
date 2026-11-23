/**
 * The drape on the globe's Quadtree in the app (Kaveh 2026-11-21, "Globe Quadtree" phase 3: "Drawn level − 2", "Through
 * the level drawn"). C6's three draped layers (NASA's Blue Marble, the recorded and potential tsunamis' Depth colours)
 * are read at each point two levels coarser than the level it is drawn at: at the switch's view L4 toward the limb and
 * L5 in the middle, every tile wanted uploaded, no picture made; a level 9 held in Data Resolution drapes L7 inside its
 * box; back to the Visible Patch the patch reads them. Placed where the Visible Patch places them and where the globe's
 * picture lies (the best shift between the images is none, the relief flattened so both draw the same sphere); along
 * 180° no column differs from the patch's (no seam). On the plane's Quadtree (phase 5) the same per point, placed where
 * the plane's window places them.
 */
/* global Q, bundledId */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { installBundledIds } from '../helpers/bundled.mjs';

test.setTimeout(300000);
// His Chrome window: the 3-D view 859 rows tall (the levels follow the screen's pixels)
test.use({ viewport: { width: 2000, height: 1031 } });

const POLL = { timeout: 120000 };

/** In the page (window.Q): the terrain, the draped layers, the camera, the settling, the images */
const HELPERS = () => {
    const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
    const DEG = Math.PI / 180;
    window.Q = {
        sleep,
        dem: () => APP.layers.get(bundledId('gebco')).renderer,
        draped: () => [...APP.layers.values()].filter((layer) => layer.draped),
        blueMarble: () => Q.draped().find((layer) => /BlueMarble/.test(layer.dataset.name)),
        /** A Visualization Controls dropdown as the user picks it */
        choose(name, value) {
            const select = APP.controlPanel.controls.get(name).element;
            select.value = String(value);
            select.dispatchEvent(new Event('change'));
        },
        /** The globe's data viewport: every longitude */
        world() {
            const g = APP.viewportManager.globe;
            g.setState({ lon: 0, lat: 0, width: 360, height: 360 });
            APP.clippingManager.setGlobeClippingToViewport(g.box());
            APP.syncCamera();
        },
        /** The camera d globe radii from the centre, over (lon, lat), facing the centre, north up */
        async face(lon, lat, d) {
            const THREE = await import('three');
            const cam = APP.userCamera;
            const p = new THREE.Vector3(
                d * Math.cos(lat * DEG) * Math.sin(lon * DEG),
                d * Math.sin(lat * DEG),
                d * Math.cos(lat * DEG) * Math.cos(lon * DEG)
            );
            cam.position.copy(APP.globeCamera.toUser(p));
            APP.controls.target.copy(APP.globeCamera.toUser(new THREE.Vector3()));
            cam.up.set(0, 1, 0).applyQuaternion(APP.viewportManager.globe.rotation());
            cam.lookAt(APP.controls.target);
            APP.controls.update();
            APP.controls.syncFromCamera?.();
            APP.syncCamera();
        },
        /** The tiles the quadtree's drape plans that its atlas does not hold yet */
        missing() {
            const tiles = Q.draped().find((layer) => layer.drapeTiles)?.drapeTiles;
            const plan = tiles?._plan;
            if (plan?.mode !== 'quadtree') return 0;
            let n = 0;
            for (const p of plan.layers) {
                for (const [level, keys] of p.tiles) {
                    const k = 2 ** level;
                    for (const key of keys) {
                        if (!tiles.atlas.has(tiles._key(p.layer, level, key % k, Math.floor(key / k)))) n++;
                    }
                }
            }
            return n;
        },
        /** Until the terrain and the drape are still: nothing asked, queued or uploading, for about a second */
        async settle(timeout = 120000) {
            const t0 = performance.now();
            let calm = 0;
            while (performance.now() - t0 < timeout && calm < 6) {
                await sleep(150);
                const dem = Q.dem();
                let busy = Q.draped().some((layer) => {
                    const r = layer.renderer;
                    const t = layer.drapeTiles;
                    return r._tilePending.size || r._fetchQueue.length || t?._uploads.length || t?._commitQueued;
                });
                const q = dem._globeQuadtree;
                if (dem._quadtree && q) {
                    const c = q.coverage();
                    busy ||= c.inFlight > 0 || c.queued > 0 || q._pagesDirty || !!q._commitTimer || Q.missing() > 0;
                } else if (dem._patch || dem.projection === 'planar') {
                    // The globe's patch, or the plane's window (phase 5's plane tests): its tiles shown where it was sent
                    const delta = dem.getOffsetDelta();
                    busy ||=
                        dem._renderedZoom !== dem.zoom ||
                        Math.abs(delta.dx) >= 1 ||
                        Math.abs(delta.dy) >= 1 ||
                        !dem.planeMesh.visible;
                }
                calm = busy ? 0 : calm + 1;
            }
            return calm >= 6;
        },
        /** What the quadtree's drape reads: per layer its tiles by level, the shift, the uniforms, pictures */
        state() {
            const dem = Q.dem();
            const layers = Q.draped().filter((layer) => layer.shown);
            const plan = layers[0]?.drapeTiles?._plan;
            const u = dem._globeQuadtree?.material?.uniforms;
            return {
                mode: plan?.mode,
                shift: plan?.shift,
                levels: plan?.layers?.map((p) => Object.keys(Object.fromEntries(p.tiles))),
                count: u?.drapeCount.value,
                plane: dem._atlasMaterial.uniforms.drapeCount.value,
                sphere: dem.sphereMaterial?.uniforms?.drapeCount?.value ?? 0,
                overlay: u?.overlayOpacity.value,
                pictures: layers.filter((layer) => layer.renderer._globeTexture).length,
                perTile: layers.map((layer) => layer.renderer.perTile),
            };
        },
        /** The 3-D view drawn now with the relief flattened (patch and quadtree draw the same sphere): grey levels */
        grey() {
            const dem = Q.dem();
            const mats = [dem._atlasMaterial, dem._globeQuadtree?.material].filter(Boolean);
            const keep = mats.map((m) => [m.uniforms.globeRescaleSurface.value, m.uniforms.globeRescaleDepth.value]);
            for (const m of mats) {
                m.uniforms.globeRescaleSurface.value = 0;
                m.uniforms.globeRescaleDepth.value = 0;
            }
            const R = APP.renderer;
            R.render(APP.scene, APP.camera);
            const gl = R.getContext();
            const w = gl.drawingBufferWidth;
            const h = gl.drawingBufferHeight;
            const px = new Uint8Array(w * h * 4);
            gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
            mats.forEach((m, i) => {
                [m.uniforms.globeRescaleSurface.value, m.uniforms.globeRescaleDepth.value] = keep[i];
            });
            R.render(APP.scene, APP.camera);
            const g = new Float32Array(w * h);
            for (let i = 0; i < w * h; i++) g[i] = 0.299 * px[4 * i] + 0.587 * px[4 * i + 1] + 0.114 * px[4 * i + 2];
            return { w, h, g };
        },
        /** The mean grey difference of two images round (cx, cy) at shifts up to 2 pixels, best first */
        shifts(a, b, cx, cy, half = 120) {
            const { w } = a;
            const diffs = [];
            for (let dy = -2; dy <= 2; dy++) {
                for (let dx = -2; dx <= 2; dx++) {
                    let sum = 0;
                    let n = 0;
                    for (let y = cy - half; y < cy + half; y++) {
                        for (let x = cx - half; x < cx + half; x++) {
                            sum += Math.abs(a.g[y * w + x] - b.g[(y + dy) * w + x + dx]);
                            n++;
                        }
                    }
                    diffs.push({ dx, dy, mean: sum / n });
                }
            }
            return diffs.sort((p, q) => p.mean - q.mean);
        },
        /** Where a point of the globe's frame (lon, lat, radius 1) shows in the drawing buffer, rows from the bottom */
        async pixelOf(lon, lat, w, h) {
            const { lonLatToSphere } = await import('./src/utils/CoordinateTransforms.js');
            const THREE = await import('three');
            const c = new THREE.Vector3(...lonLatToSphere(lon, lat, 1)).project(APP.camera);
            return [Math.round(((c.x + 1) / 2) * w), Math.round(((c.y + 1) / 2) * h)];
        },
    };
};

test.beforeEach(async ({ page }) => {
    await installBundledIds(page);
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof APP !== 'undefined' && !!APP.layers?.get(bundledId('gebco')), null, POLL);
    await page.waitForFunction(() => !!APP.layers.get(bundledId('gebco')).renderer._tileAtlas, null, POLL);
    await page.evaluate(HELPERS);
    // His 3-D view's 859 rows, whatever else the page docks
    const rows = await page.evaluate(() => APP.renderer.domElement.height);
    if (rows !== 859) {
        await page.setViewportSize({ width: 2000, height: 1031 + 859 - rows });
        await page.waitForFunction(() => APP.renderer.domElement.height === 859, null, { timeout: 10000 });
    }
});

test("C6 on the globe's Quadtree: three layers read per point (L4 toward the limb, L5 in the middle), every tile in, no picture; level 9 held drapes L7 in its box; back to the Visible Patch", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        await APP.bundles.step('nasaBlueMarble');
        await APP.bundles.step('tsunami');
        projectManager.setActiveDataset(bundledId('gebco'));
        await Q.sleep(300);
        // The plane's whole world: the user's switch takes the Front pose (a narrower plane view is framed nearer:
        // Kaveh 2026-11-23, "Frame it, globe stays whole")
        APP.viewportManager.setViewportFromGeo(-180, 180, -90, 90);
        APP.viewportManager.recreateTexture();
        APP.clippingManager.setPlanarClippingToViewport();
        APP.setProjection('spherical', { user: true });
        await Q.sleep(1500);
        Q.world();
        Q.choose('Acceleration Structure', 'quadtree');
        const out = { settled: await Q.settle(), front: Q.state(), missing: Q.missing() };
        // Level 9 picked: held round the middle, the drape at L7 there
        Q.choose('Data Resolution', 9);
        const dem = Q.dem();
        const t0 = performance.now();
        while (performance.now() - t0 < 90000 && dem.levelAt(0, 0)?.level !== 9) await Q.sleep(200);
        out.heldSettled = await Q.settle();
        out.held = Q.state();
        out.heldBox = dem._globeQuadtree.stats.held;
        Q.choose('Data Resolution', 'auto');
        Q.choose('Acceleration Structure', 'patch');
        out.patchSettled = await Q.settle();
        const tiles = Q.blueMarble().drapeTiles;
        out.patch = {
            mode: tiles?._plan?.mode,
            plane: dem._atlasMaterial.uniforms.drapeCount.value,
            quadtree: dem._globeQuadtree.material.uniforms.drapeCount.value,
        };
        return out;
    });
    expect(r.settled).toBe(true);
    expect(r.missing).toBe(0);
    expect(r.front).toMatchObject({
        mode: 'quadtree',
        shift: 0,
        levels: [
            ['4', '5'],
            ['4', '5'],
            ['4', '5'],
        ],
        count: 3,
        plane: 0,
        sphere: 0,
        overlay: 0,
        pictures: 0,
        perTile: [true, true, true],
    });
    expect(r.heldSettled).toBe(true);
    expect(r.heldBox.level).toBe(9);
    // Blue Marble at L7 in the held box, as drawn elsewhere (its copy of the pick not read: no shift)
    expect(r.held.shift).toBe(0);
    expect(r.held.levels[0]).toEqual(['4', '5', '7']);
    expect(r.patchSettled).toBe(true);
    expect(r.patch).toEqual({ mode: 'plane', plane: 3, quadtree: 0 });
});

test("placed on the Quadtree where the Visible Patch places it and where the globe's picture lies (best shift none); along 180° no seam", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        await APP.bundles.step('nasaBlueMarble');
        projectManager.setActiveDataset(bundledId('gebco'));
        await Q.sleep(300);
        // One level everywhere for the three images: Blue Marble's finest set to 4 (the patch's GEBCO + 1, the
        // quadtree's drawn level − 2 and the globe's picture at GEBCO's whole-globe level 4 all capped there)
        const layer = Q.blueMarble();
        layer.renderer.maxZoom = 4;
        layer.renderer.onTilesWanted?.();
        // The plane's whole world: the user's switch takes the Front pose (a narrower plane view is framed nearer:
        // Kaveh 2026-11-23, "Frame it, globe stays whole")
        APP.viewportManager.setViewportFromGeo(-180, 180, -90, 90);
        APP.viewportManager.recreateTexture();
        APP.clippingManager.setPlanarClippingToViewport();
        APP.setProjection('spherical', { user: true });
        await Q.sleep(1500);
        Q.world();
        const out = {};
        // Facing 20°E 30°N (the Sahara, the Mediterranean) from 2.6 radii
        await Q.face(20, 30, 2.6);
        out.patchSettled = await Q.settle();
        const patch = Q.grey();
        Q.choose('Acceleration Structure', 'quadtree');
        out.quadtreeSettled = await Q.settle();
        out.levels = Q.state().levels;
        const quadtree = Q.grey();
        const { w, h } = quadtree;
        const [cx, cy] = await Q.pixelOf(20, 30, w, h);
        const vsPatch = Q.shifts(quadtree, patch, cx, cy);
        out.vsPatch = { best: vsPatch[0], next: vsPatch[1] };
        // The globe's picture: a terrain that reads no tiles (as before the per-tile drape)
        const dem = Q.dem();
        dem.setDrapeTiles(null);
        dem.setDrapeTiles = undefined;
        layer.setProjection('spherical');
        for (let i = 0; i < 100 && !layer.renderer._globeTexture; i++) await Q.sleep(100);
        await Q.settle();
        await Q.sleep(500);
        out.picture = {
            level: layer.renderer._globeLevel,
            overlay: dem._globeQuadtree.material.uniforms.overlayOpacity.value,
            count: dem._globeQuadtree.material.uniforms.drapeCount.value,
        };
        const picture = Q.grey();
        delete dem.setDrapeTiles;
        layer.setProjection('spherical');
        const vsPicture = Q.shifts(quadtree, picture, cx, cy);
        out.vsPicture = { best: vsPicture[0], next: vsPicture[1] };
        // Facing just west of 180° on the equator: the quadtree's columns round the meridian against the patch's
        await Q.face(179.5, 0, 2.6);
        await Q.settle();
        out.back = Q.state().count;
        const qt180 = Q.grey();
        Q.choose('Acceleration Structure', 'patch');
        await Q.settle();
        const patch180 = Q.grey();
        const [mx, my] = await Q.pixelOf(180, 0, w, h);
        out.columns = [];
        for (let dx = -6; dx <= 6; dx++) {
            let s = 0;
            for (let y = my - 150; y < my + 150; y++)
                s += Math.abs(qt180.g[y * w + mx + dx] - patch180.g[y * w + mx + dx]);
            out.columns.push(s / 300);
        }
        return out;
    });
    expect(r.patchSettled).toBe(true);
    expect(r.quadtreeSettled).toBe(true);
    // L4 where the view's middle is (none finer: Blue Marble's finest set to 4)
    expect(r.levels[0]).toContain('4');
    expect(Math.max(...r.levels[0].map(Number))).toBe(4);
    // The same place as the patch's tiles; the next best (a pixel off) clearly worse
    expect({ dx: r.vsPatch.best.dx, dy: r.vsPatch.best.dy }).toEqual({ dx: 0, dy: 0 });
    expect(r.vsPatch.next.mean).toBeGreaterThan(r.vsPatch.best.mean * 1.5);
    // The picture on the quadtree at the same level, where its tiles lie
    expect(r.picture).toEqual({ level: 4, overlay: 1, count: 0 });
    expect({ dx: r.vsPicture.best.dx, dy: r.vsPicture.best.dy }).toEqual({ dx: 0, dy: 0 });
    expect(r.vsPicture.next.mean).toBeGreaterThan(r.vsPicture.best.mean * 1.5);
    expect(r.back).toBe(1);
    // No column along 180° differs from the patch's (a seam would: a line of the tile's coarsest copy)
    for (const c of r.columns) expect(c).toBeLessThan(3);
});

/** The plane's data viewport over a box and the camera at `position` looking at `target`, `up` its up */
async function planeView(page, box, position, target, up) {
    await page.evaluate(
        async ({ box, position, target, up }) => {
            const vm = APP.viewportManager;
            vm.setViewportFromGeo(...box);
            vm.recreateTexture?.();
            vm.onViewportChanged?.();
            await Q.sleep(500);
            const c = APP.controls;
            c.target.set(...target);
            c.object.position.set(...position);
            c.object.up.set(...up);
            c.object.lookAt(c.target);
            c.syncFromCamera?.();
            c.update();
            APP.syncCamera();
        },
        { box, position, target, up }
    );
}

test("on the plane's Quadtree (Kaveh 2026-11-20, phase 5): C6's three layers read per point, two levels under the level drawn, every tile in, no picture; back to the plane's window it reads them", async ({
    page,
}) => {
    await page.evaluate(async () => {
        await APP.bundles.step('nasaBlueMarble');
        await APP.bundles.step('tsunami');
        projectManager.setActiveDataset(bundledId('gebco'));
        await Q.sleep(300);
    });
    // Japan's Pacific coast (the tsunami Depth colours there), from straight above
    await planeView(page, [130, 150, 30, 45], [0, 1.6, 0], [0, 0, 0], [0, 0, -1]);
    const r = await page.evaluate(async () => {
        Q.choose('Acceleration Structure', 'quadtree');
        const out = { settled: await Q.settle(), quadtree: Q.state(), missing: Q.missing() };
        const dem = Q.dem();
        const q = dem._globeQuadtree;
        out.frame = q.frame;
        out.meshLevels = Object.keys(q.stats.levels).map(Number);
        out.pictures = Q.draped().filter((layer) => layer.renderer._compositeTexture).length;
        out.maxZoom = Q.draped().map((layer) => layer.renderer.maxZoom);
        Q.choose('Acceleration Structure', 'patch');
        out.windowSettled = await Q.settle();
        const tiles = Q.blueMarble().drapeTiles;
        out.window = {
            mode: tiles?._plan?.mode,
            plane: dem._atlasMaterial.uniforms.drapeCount.value,
            quadtree: q.material.uniforms.drapeCount.value,
        };
        return out;
    });
    expect(r.settled).toBe(true);
    expect(r.missing).toBe(0);
    expect(r.frame).toBe('plane');
    expect(r.quadtree).toMatchObject({ mode: 'quadtree', shift: 0, count: 3, plane: 0, sphere: 0, overlay: 0 });
    expect(r.quadtree.perTile).toEqual([true, true, true]);
    expect(r.pictures).toBe(0);
    // Each layer two levels under the mesh levels drawn (within its own: Blue Marble at most 8)
    const want = (max) => [...new Set(r.meshLevels.map((z) => String(Math.min(z - 2, max))))].sort();
    r.quadtree.levels.forEach((levels, i) => expect(levels.sort(), `layer ${i}`).toEqual(want(r.maxZoom[i])));
    expect(r.windowSettled).toBe(true);
    expect(r.window).toEqual({ mode: 'plane', plane: 3, quadtree: 0 });
});

test("placed on the plane's Quadtree where the plane's window places it (best shift none)", async ({ page }) => {
    await page.evaluate(async () => {
        await APP.bundles.step('nasaBlueMarble');
        projectManager.setActiveDataset(bundledId('gebco'));
        await Q.sleep(300);
        // One level everywhere for both images: Blue Marble's finest set to 4
        const layer = Q.blueMarble();
        layer.renderer.maxZoom = 4;
        layer.renderer.onTilesWanted?.();
        // The relief flat: both draw the same ground at sea level
        APP.setElevationExaggeration(0);
    });
    // The Mediterranean from straight above
    await planeView(page, [0, 40, 25, 45], [0, 1.75, 0], [0, 0, 0], [0, 0, -1]);
    const r = await page.evaluate(async () => {
        // The plane's window first (the plane's default is the Quadtree from 2026-11-22)
        Q.choose('Acceleration Structure', 'patch');
        const out = { windowSettled: await Q.settle() };
        const window = Q.grey();
        Q.choose('Acceleration Structure', 'quadtree');
        out.quadtreeSettled = await Q.settle();
        out.levels = Q.state().levels;
        const quadtree = Q.grey();
        const shifts = Q.shifts(quadtree, window, quadtree.w >> 1, quadtree.h >> 1);
        out.best = shifts[0];
        out.next = shifts[1];
        APP.setElevationExaggeration(40);
        return out;
    });
    expect(r.windowSettled).toBe(true);
    expect(r.quadtreeSettled).toBe(true);
    expect(r.levels).toEqual([['4']]);
    expect({ dx: r.best.dx, dy: r.best.dy }).toEqual({ dx: 0, dy: 0 });
    expect(r.next.mean).toBeGreaterThan(r.best.mean * 1.5);
});
