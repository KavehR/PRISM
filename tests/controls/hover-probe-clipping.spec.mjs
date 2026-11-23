/**
 * Hover and the Sting Ray-Probe answer only where something is drawn (Kaveh 2026-11-22, "Fix the hover and probe
 * clipping issue"; his permanent rule: no data where nothing is shown, tooltips included). The Geographic Clipping
 * sliders cut the terrain and the volumes in their shaders; hover and the probe read past them until now. The
 * terrain: its layer's clip box (DemLayer.clipKeeps) on the plane's quadtree, on its one-level window (whose hover
 * read the mesh as 2,048 units wide and named the wrong point away from the middle, and whose probe raycast its
 * tiled mesh without its parts: no answer) and on the globe. The volumes: their shaders' own test (VolumeLayer
 * clipKeeps) in the voxel picker (hover, the orbit's pivot), the probe's samples, and the pinned stings, sampled
 * again when the clipping changes.
 */
/* global bundledId */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { startupOver } from '../helpers/app-helpers.mjs';

test.setTimeout(180000);

const CLIP = { west: 10, east: 30, south: 30, north: 40 };
const WORLD = { west: -180, east: 180, south: -90, north: 90 };

/** In the page: the view 0-40°E 25-45°N from above, the helpers the tests read with */
async function setUp(page) {
    await startupOver(page);
    await page.evaluate(async () => {
        const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
        projectManager.setActiveDataset(bundledId('gebco'));
        const vm = APP.viewportManager;
        vm.setViewportFromGeo(0, 40, 25, 45);
        vm.recreateTexture?.();
        vm.onViewportChanged?.();
        const c = APP.controls;
        c.target.set(0, 0, 0);
        c.object.position.set(0, 2.2, 0.01);
        c.object.up.set(0, 0, -1);
        c.object.lookAt(c.target);
        c.update();
        APP.syncCamera();
        /** The terrain's tiles in (its quadtree's), or a while for its window */
        window.settle = async () => {
            const dem = APP.terrainDem();
            const t = performance.now();
            while (performance.now() - t < 60000) {
                await sleep(200);
                const q = dem._globeQuadtree;
                if (dem._quadtree) {
                    const cv = q.coverage();
                    if (cv.inFlight === 0 && cv.queued === 0 && !q._commitTimer && cv.withData === cv.nodes) break;
                } else if (performance.now() - t > 3000) break;
            }
            await sleep(500);
        };
        /** A point's place on the screen: on the plane at sea level, on the globe on its sphere */
        window.screenOf = (lon, lat) => {
            const D = Math.PI / 180;
            const v = new APP.camera.position.constructor();
            if (APP.currentProjection === 'spherical') {
                const R = APP.terrainDem().sphereMaterial?.uniforms?.sphereRadius?.value ?? 1;
                v.set(
                    R * Math.cos(lat * D) * Math.sin(lon * D),
                    R * Math.sin(lat * D),
                    R * Math.cos(lat * D) * Math.cos(lon * D)
                );
            } else {
                const view = APP.viewportManager.getSubRectDims();
                v.set(
                    ((lon - view.lonMin) / (view.lonMax - view.lonMin) - 0.5) * view.scaleX,
                    0,
                    ((view.latMax - lat) / (view.latMax - view.latMin) - 0.5) * view.scaleZ
                );
            }
            v.project(APP.camera);
            const r = APP.renderer.domElement.getBoundingClientRect();
            return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
        };
        /** The hover's label beside the cursor: its text, null while hidden */
        window.hoverText = () => {
            const el = [...document.body.children].find(
                (e) => e.tagName === 'DIV' && e.style.position === 'fixed' && e.style.zIndex === '10001'
            );
            return el && el.style.display !== 'none' ? el.innerHTML.replace(/<br>/g, ' | ') : null;
        };
        /** The probe's reading of the terrain at a point, null where it answers nothing */
        window.probe = (lon, lat) => {
            const s = window.screenOf(lon, lat);
            const r = APP.renderer.domElement.getBoundingClientRect();
            const P = APP.dataAnalysisPanel;
            P._mouse.x = ((s.x - r.left) / r.width) * 2 - 1;
            P._mouse.y = -((s.y - r.top) / r.height) * 2 + 1;
            return P._sampleDEMAtMouse()?.samples?.[0]?.value ?? null;
        };
        window.setStructure = async (s) => {
            const { setStructure } = await import('./src/layers/DemLayer.js');
            setStructure(APP, s, 'planar');
        };
        await window.settle();
    });
}

/** The hover's label with the mouse on a point (null while hidden), its longitude read from it */
async function hoverAt(page, lon, lat) {
    const s = await page.evaluate(([a, b]) => window.screenOf(a, b), [lon, lat]);
    await page.mouse.move(s.x + 3, s.y + 3);
    await page.mouse.move(s.x, s.y);
    await page.waitForTimeout(300);
    const text = await page.evaluate(() => window.hoverText());
    const m = text?.match(/Lon (-?[\d.]+)/);
    return { text, lon: m ? Number(m[1]) : null };
}

async function setClip(page, box) {
    await page.evaluate((b) => APP.clippingManager.setBox(b), box);
    await page.waitForTimeout(400);
}

test('the plane, its quadtree and its one-level window: hover and the probe answer inside the clipping box only, at the point under the pointer', async ({
    prismPage: page,
}) => {
    await setUp(page);
    for (const structure of ['quadtree', 'patch']) {
        await page.evaluate((s) => window.setStructure(s), structure);
        await page.evaluate(() => window.settle());
        await setClip(page, CLIP);
        // Inside, the middle and off it (15°E: the window's hover named about 18°E there)
        const middle = await hoverAt(page, 20, 35);
        const off = await hoverAt(page, 15, 32);
        expect(middle.text, structure).not.toBeNull();
        expect(Math.abs(off.lon - 15), structure).toBeLessThan(0.1);
        expect(await page.evaluate(() => window.probe(15, 32)), structure).not.toBeNull();
        // Outside the box, inside the view: nothing
        expect((await hoverAt(page, 5, 35)).text, structure).toBeNull();
        expect((await hoverAt(page, 20, 43)).text, structure).toBeNull();
        expect(await page.evaluate(() => window.probe(5, 35)), structure).toBeNull();
        // No clipping: the same point reads
        await setClip(page, WORLD);
        const west = await hoverAt(page, 5, 35);
        expect(Math.abs(west.lon - 5), structure).toBeLessThan(0.1);
        expect(await page.evaluate(() => window.probe(5, 35)), structure).not.toBeNull();
    }
    await page.evaluate(() => window.setStructure('quadtree'));
});

test('the globe: hover and the probe answer inside the clipping box only', async ({ prismPage: page }) => {
    await setUp(page);
    await page.evaluate(() => APP.setProjection('spherical', { user: true }));
    await page.waitForFunction(() => APP.controls.enabled === true, null, { timeout: 15000 });
    await page.evaluate(() => window.settle());
    // The area the switch framed (the plane's view), the globe whole (Kaveh 2026-11-23, "Frame it, globe stays whole")
    const box = await page.evaluate(() => {
        const g = APP.viewportManager.globe;
        const { lon, lat } = g.centre();
        const f = g.framed;
        return {
            west: lon - f.width / 2,
            east: lon + f.width / 2,
            south: lat - f.height / 2,
            north: lat + f.height / 2,
        };
    });
    // A clipping box inside that area: its middle third
    const w = (box.east - box.west) / 6;
    const h = (box.north - box.south) / 6;
    const midLon = (box.west + box.east) / 2;
    const midLat = (box.south + box.north) / 2;
    await setClip(page, { west: midLon - w, east: midLon + w, south: midLat - h, north: midLat + h });
    await page.evaluate(() => window.settle());
    const outLon = midLon - 1.6 * w;
    expect((await hoverAt(page, midLon, midLat)).text).not.toBeNull();
    expect(await page.evaluate(([a, b]) => window.probe(a, b), [midLon, midLat])).not.toBeNull();
    expect((await hoverAt(page, outLon, midLat)).text).toBeNull();
    expect(await page.evaluate(([a, b]) => window.probe(a, b), [outLon, midLat])).toBeNull();
    await setClip(page, WORLD);
    expect((await hoverAt(page, outLon, midLat)).text).not.toBeNull();
});

test('the volumes: the voxel picker, the probe and a pinned sting read what the clipping keeps, on the plane and the globe', async ({
    prismPage: page,
}) => {
    await setUp(page);
    const r = await page.evaluate(
        async ([clip, world]) => {
            const THREE = await import('three');
            const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
            const id = bundledId('uup07');
            const L = APP.layers.get(id);
            const u = L.slot.materialPlanar.uniforms;
            const us = L.slot.materialSpherical.uniforms;
            const kept = [u.rangeMin.value, u.rangeMax.value, us.rangeMin.value, us.rangeMax.value];
            // Every value visible: what is picked depends on the clipping only
            u.rangeMin.value = us.rangeMin.value = 0;
            u.rangeMax.value = us.rangeMax.value = 1;
            const view = APP.viewportManager.getSubRectDims();
            const down = (lon, lat) => {
                const x = ((lon - view.lonMin) / (view.lonMax - view.lonMin) - 0.5) * view.scaleX;
                const z = ((view.latMax - lat) / (view.latMax - view.latMin) - 0.5) * view.scaleZ;
                const rc = new THREE.Raycaster();
                rc.set(new THREE.Vector3(x, 10, z), new THREE.Vector3(0, -1, 0));
                return rc;
            };
            const plane = () => ({
                pick20: !!L.voxelAt(down(20, 35)),
                pick5: !!L.voxelAt(down(5, 35)),
                samples20: L.sampleAt(down(20, 35))?.samples?.length ?? 0,
                samples5: L.sampleAt(down(5, 35))?.samples?.length ?? 0,
            });
            const out = { before: plane() };
            // A sting pinned straight down at 5°E 35°N
            const mesh = L.slot.meshPlanar;
            const side = mesh.material.side;
            mesh.material.side = THREE.DoubleSide;
            const hits = down(5, 35).intersectObject(mesh, false);
            mesh.material.side = side;
            const sting = {
                datasetId: id,
                dataType: 'Volume',
                entry: hits[0].point.clone(),
                exit: hits[hits.length - 1].point.clone(),
                unit: 'K',
                name: 'clip test',
            };
            sting.samples = L.samplesBetween(sting.entry, sting.exit);
            const P = APP.dataAnalysisPanel;
            P._stings.push(sting);
            out.stingBefore = sting.samples.length;
            APP.clippingManager.setBox(clip);
            await sleep(400);
            out.clipped = plane();
            out.stingClipped = sting.samples.length;
            APP.clippingManager.setBox(world);
            await sleep(400);
            out.stingBack = sting.samples.length;
            P._stings.splice(P._stings.indexOf(sting), 1);
            // On the globe: rays at the centre through a longitude and latitude
            APP.setProjection('spherical');
            await sleep(2000);
            const D = Math.PI / 180;
            const toward = (lon, lat) => {
                const dir = new THREE.Vector3(
                    Math.cos(lat * D) * Math.sin(lon * D),
                    Math.sin(lat * D),
                    Math.cos(lat * D) * Math.cos(lon * D)
                );
                const rc = new THREE.Raycaster();
                rc.set(dir.clone().multiplyScalar(5), dir.clone().negate());
                return rc;
            };
            const globe = () => ({
                pick20: !!L.globeVoxelAt(toward(20, 35)),
                pick5: !!L.globeVoxelAt(toward(5, 35)),
                samples20: L.samplesBetween(toward(20, 35).ray.origin, toward(20, 35).ray.origin.clone().negate())
                    .length,
                samples5: L.samplesBetween(toward(5, 35).ray.origin, toward(5, 35).ray.origin.clone().negate()).length,
            });
            out.globeBefore = globe();
            APP.clippingManager.setBox(clip);
            await sleep(400);
            out.globeClipped = globe();
            APP.clippingManager.setBox(world);
            u.rangeMin.value = kept[0];
            u.rangeMax.value = kept[1];
            us.rangeMin.value = kept[2];
            us.rangeMax.value = kept[3];
            return out;
        },
        [CLIP, WORLD]
    );
    // Everything reads before
    expect(r.before).toEqual({
        pick20: true,
        pick5: true,
        samples20: expect.any(Number),
        samples5: expect.any(Number),
    });
    expect(r.before.samples5).toBeGreaterThan(0);
    // Clipped: 20°E as before, 5°E nothing
    expect(r.clipped.pick20).toBe(true);
    expect(r.clipped.pick5).toBe(false);
    expect(r.clipped.samples20).toBe(r.before.samples20);
    expect(r.clipped.samples5).toBe(0);
    // The sting follows the clipping both ways
    expect(r.stingBefore).toBeGreaterThan(0);
    expect(r.stingClipped).toBe(0);
    expect(r.stingBack).toBe(r.stingBefore);
    // The globe: the same
    expect(r.globeBefore).toMatchObject({ pick20: true, pick5: true });
    expect(r.globeBefore.samples5).toBeGreaterThan(0);
    expect(r.globeClipped).toMatchObject({ pick20: true, pick5: false, samples5: 0 });
    expect(r.globeClipped.samples20).toBeGreaterThan(0);
});
