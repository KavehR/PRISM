/**
 * Test: the Quadtree laid flat on the plane (Kaveh 2026-11-20, "Quadtree on the plane too"; design "Globe Quadtree"
 * phase 5). Visualization Controls › Projection › Acceleration Structure shows on both projections, each its own choice:
 * the plane's default the Quadtree too (Kaveh 2026-11-22), its one-level window (Visible Patch) by the row. Under it the
 * plane's mesh and Planar Detail hide, its nodes draw the data viewport at the level each node's distance needs (8
 * GEBCO samples a pixel, never coarser than the plane's Auto floor L5): the boot's world at L5 as before, a tilted view
 * fine near and coarse far; every drawn node its own tile, no gap; heights on the shared vertical rule (the Depth-Glue
 * invariant: the plane mesh's metres × WORLD_Y_PER_METER × exaggeration, its sea level) and laid where the plane's
 * window lays the same heights; nothing drawn outside the data viewport or past the clipping sliders, nothing hovered
 * past the data viewport; hover and the probe read the height drawn under the pointer; GPU Atlas off gives the plane
 * its own engine back; the plane's and the globe's quadtrees each start afresh on a switch; no console errors.
 */
/* global G, bundledId */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test.setTimeout(240000);
// His Chrome window: the 3-D view 859 rows tall (the levels follow the screen's pixels)
test.use({ viewport: { width: 2000, height: 1031 } });

/** In the page (window.G): the terrain, the plane's view and camera, the quadtree's settling, its images */
const HELPERS = () => {
    const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
    window.G = {
        sleep,
        dem: () => APP.terrainDem(),
        q: () => APP.terrainDem()._globeQuadtree,
        layer: () => APP.layers.get(bundledId('gebco')),
        /** A Visualization Controls dropdown as the user picks it */
        choose(name, value) {
            const select = APP.controlPanel.controls.get(name).element;
            select.value = String(value);
            select.dispatchEvent(new Event('change'));
        },
        /** The Acceleration Structure as the user picks it (the projection shown's) */
        pick(value) {
            G.choose('Acceleration Structure', value);
        },
        /** Whether a Visualization Controls row shows */
        shown: (name) =>
            APP.controlPanel.controls.get(name)?.element?.closest('.prism-control-row')?.style.display !== 'none',
        /** The plane's data viewport over a box, as a recipe or Go to layer sets it */
        view(lonMin, lonMax, latMin, latMax) {
            const vm = APP.viewportManager;
            vm.setViewportFromGeo(lonMin, lonMax, latMin, latMax);
            vm.recreateTexture?.();
            vm.onViewportChanged?.();
        },
        /** The camera at `position` looking at `target` (world units), `up` its up */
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
        /** Until the quadtree has asked for and shown every tile it wants (each drawn node its own tile) */
        async settle(timeout = 90000) {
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
        /** Until the plane's window shows its tiles where it was sent, still for a second */
        async settleWindow(timeout = 60000) {
            const dem = G.dem();
            const t0 = performance.now();
            let still = 0;
            let last = '';
            while (performance.now() - t0 < timeout && still < 5) {
                await sleep(200);
                const d = dem.getOffsetDelta();
                const key = JSON.stringify([dem._renderedZoom, dem.zoom, dem.planeSize]);
                const ready =
                    dem.planeMesh.visible && dem._renderedZoom === dem.zoom && Math.abs(d.dx) < 1 && Math.abs(d.dy) < 1;
                still = ready && key === last ? still + 1 : 0;
                last = key;
            }
            return still >= 5;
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
        /** Where a point of the plane (lon, lat at world Y y) shows in the page, CSS pixels, and in NDC */
        async screenOf(lon, lat, y = null) {
            const THREE = await import('three');
            const place = G.q().place;
            const p = new THREE.Vector3((lon - place.lon) * place.s, y ?? place.y0, -(lat - place.lat) * place.s);
            p.project(APP.camera);
            const rect = APP.renderer.domElement.getBoundingClientRect();
            return {
                x: rect.left + ((p.x + 1) / 2) * rect.width,
                y: rect.top + ((1 - p.y) / 2) * rect.height,
                ndc: { x: p.x, y: p.y },
            };
        },
        /** Only these objects drawn (their meshes on layer 31), then the scene as it was */
        only(objects, draw) {
            const all = [];
            for (const o of objects) o.traverse((c) => all.push(c));
            for (const c of all) c.layers.enable(31);
            const mask = APP.camera.layers.mask;
            APP.camera.layers.set(31);
            try {
                return draw();
            } finally {
                APP.camera.layers.mask = mask;
                for (const c of all) c.layers.disable(31);
            }
        },
        /** The drawing buffer's pixels (RGBA, rows from the bottom) */
        read() {
            const r = APP.renderer;
            const gl = r.getContext();
            const w = gl.drawingBufferWidth;
            const h = gl.drawingBufferHeight;
            const px = new Uint8Array(w * h * 4);
            gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
            return { w, h, px };
        },
        /**
         * The terrain alone (the plane's window or the quadtree), flat at sea level for this draw: each pixel's line of
         * sight meets the ground drawn there at sea level. Its pixels drawn, those whose ground lies outside a box by
         * more than `margin` degrees, and the gaps (pixels deep inside the box whose ground is not drawn)
         */
        async flat(box, margin = 0.05) {
            const THREE = await import('three');
            const dem = G.dem();
            const q = G.q();
            const mats = [dem._atlasMaterial, dem._cpuMaterial, q?.material].filter(Boolean);
            const keep = mats.map((m) => [m.uniforms.rescaleYSurface.value, m.uniforms.rescaleYDepth.value]);
            for (const m of mats) m.uniforms.rescaleYSurface.value = m.uniforms.rescaleYDepth.value = 0;
            const before = APP.scene.background;
            APP.scene.background = new THREE.Color(1, 0, 1);
            const img = G.only([dem._quadtree ? q.group : dem.planeMesh], () => {
                APP.renderer.render(APP.scene, APP.camera);
                return G.read();
            });
            APP.scene.background = before;
            mats.forEach((m, i) => ([m.uniforms.rescaleYSurface.value, m.uniforms.rescaleYDepth.value] = keep[i]));
            APP.renderer.render(APP.scene, APP.camera);
            const place = q.place;
            const ray = new THREE.Raycaster();
            const ndc = new THREE.Vector2();
            let drawn = 0;
            let outside = 0;
            let gaps = 0;
            let deep = 0;
            let sample = null;
            for (let row = 0; row < img.h; row += 2) {
                for (let x = 0; x < img.w; x += 2) {
                    const o = (row * img.w + x) * 4;
                    const magenta = img.px[o] > 250 && img.px[o + 1] < 5 && img.px[o + 2] > 250;
                    ndc.set(((x + 0.5) / img.w) * 2 - 1, ((row + 0.5) / img.h) * 2 - 1);
                    ray.setFromCamera(ndc, APP.camera);
                    const { origin, direction } = ray.ray;
                    const t = (place.y0 - origin.y) / direction.y;
                    const hits = t > 0;
                    const lon = place.lon + (origin.x + t * direction.x) / place.s;
                    const lat = place.lat - (origin.z + t * direction.z) / place.s;
                    const inside =
                        hits &&
                        lon >= box.west - margin &&
                        lon <= box.east + margin &&
                        lat >= box.south - margin &&
                        lat <= box.north + margin;
                    const inner =
                        hits &&
                        lon >= box.west + margin &&
                        lon <= box.east - margin &&
                        lat >= box.south + margin &&
                        lat <= box.north - margin;
                    if (!magenta) {
                        drawn++;
                        if (!inside) {
                            outside++;
                            sample ??= { lon: +lon.toFixed(3), lat: +lat.toFixed(3) };
                        }
                    } else if (inner) {
                        gaps++;
                    }
                    if (inner) deep++;
                }
            }
            return { drawn, outside, gaps, deep, sample };
        },
        /** The mean colour difference of two images over their middle at shifts up to 3 pixels, best first */
        shifts(a, b) {
            const out = [];
            const x0 = Math.round(a.w * 0.3);
            const x1 = Math.round(a.w * 0.7);
            const y0 = Math.round(a.h * 0.3);
            const y1 = Math.round(a.h * 0.7);
            for (let dy = -3; dy <= 3; dy++) {
                for (let dx = -3; dx <= 3; dx++) {
                    let sum = 0;
                    let n = 0;
                    for (let y = y0; y < y1; y += 2) {
                        for (let x = x0; x < x1; x += 2) {
                            const i = (y * a.w + x) * 4;
                            const j = ((y + dy) * a.w + x + dx) * 4;
                            sum +=
                                Math.abs(a.px[i] - b.px[j]) +
                                Math.abs(a.px[i + 1] - b.px[j + 1]) +
                                Math.abs(a.px[i + 2] - b.px[j + 2]);
                            n++;
                        }
                    }
                    out.push({ dx, dy, mean: sum / n / 3 });
                }
            }
            return out.sort((p, q) => p.mean - q.mean);
        },
        /** The terrain alone as drawn now (the plane's window or the quadtree) */
        terrainImage() {
            const dem = G.dem();
            return G.only([dem._quadtree ? G.q().group : dem.planeMesh], () => {
                APP.renderer.render(APP.scene, APP.camera);
                return G.read();
            });
        },
    };
};

/** No console error the test did not expect (known ones filtered) */
async function expectNoErrors(page) {
    const { filterKnownErrors } = await import('../helpers/known-errors.mjs');
    expect(filterKnownErrors(page._prismConsoleErrors)).toEqual([]);
}

test.describe('Plane Quadtree', () => {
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

    test("the row on the plane: the plane's own choice, Quadtree by default (Kaveh 2026-11-22): no plane mesh nor Planar Detail, the world at L5 (512 nodes) as before; GPU Atlas off gives the plane its engine back; the Visible Patch its window", async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const dem = G.dem();
            const select = APP.controlPanel.controls.get('Acceleration Structure').element;
            const state = () => ({
                quadtree: dem._quadtree,
                plane: dem.planeMesh.visible,
                nodes: !!G.q()?.group.visible,
                planar: G.shown('Planar Detail'),
            });
            const out = { row: G.shown('Acceleration Structure'), value: select.value };
            // Made at the start, before any commit of the plane's window: the values' normalisation its renderer's
            // (GEBCO's own range), not the atlas material's defaults (heights clamped to mean ± 3σ of 0 and 1)
            const qu = G.q().material.uniforms;
            const st = dem.settings;
            out.norm = {
                quadtree: [qu.mean.value, qu.stdDev.value, qu.normMin.value, qu.normMax.value],
                settings: [st.mean, st.stdDev, st.normMin, st.normMax],
            };
            // The boot's world from the start camera, drawn by the plane's default
            G.view(-180, 180, -90, 90);
            G.pose([2, 1.5, 2], [0, 0, 0]);
            const settle = await G.settle();
            out.quadtree = { ...state(), settle };
            await G.sleep(400);
            out.bar = {
                res: document.getElementById('datares-value').textContent,
                tess: document.getElementById('tess-value').textContent,
                zoom: document.getElementById('zoom-value').textContent,
            };
            // GPU Atlas off (its row, as a click): the plane's own engine (the CPU's), its mesh and Planar Detail back;
            // on again: the quadtree
            const atlas = APP.controlPanel.controls.get('GPU Atlas').element;
            atlas.click();
            const t0 = performance.now();
            while (performance.now() - t0 < 30000 && !dem.planeMesh.visible) await G.sleep(200);
            out.noAtlas = state();
            atlas.click();
            const again = await G.settle();
            out.atlasAgain = { ...state(), settle: again.nodes };
            // The plane's window by the row: its mesh shown once its tiles land; the Quadtree again
            G.pick('patch');
            const shown = await G.settleWindow();
            out.window = { ...state(), shown, value: select.value };
            G.pick('quadtree');
            const back = await G.settle();
            out.back = { ...state(), settle: back.nodes };
            return out;
        });
        expect(r.row).toBe(true);
        // The plane's default (Kaveh 2026-11-22): the Quadtree
        expect(r.value).toBe('quadtree');
        expect(r.norm.quadtree).toEqual(r.norm.settings);
        expect(r.norm.quadtree.slice(2)).toEqual([-10984, 8849]);
        // The Quadtree draws the plane: its world at the Auto floor (L5) whole, as the plane's window drew it
        expect(r.quadtree.settle.settled).toBe(true);
        expect(r.quadtree.settle.stats.levels).toEqual({ 5: 512 });
        expect(r.quadtree.settle.withData).toBe(512);
        const { settle, ...drawn } = r.quadtree;
        expect(settle.nodes).toBe(512);
        expect(drawn).toEqual({ quadtree: true, plane: false, nodes: true, planar: false });
        expect(r.bar.res).toBe('Auto L5');
        expect(r.bar.tess).toBe('512 nodes');
        expect(r.bar.zoom).toContain('(DEM z5)');
        expect(r.noAtlas).toEqual({ quadtree: false, plane: true, nodes: false, planar: true });
        expect(r.atlasAgain).toEqual({ quadtree: true, plane: false, nodes: true, planar: false, settle: 512 });
        expect(r.window).toEqual({
            quadtree: false,
            plane: true,
            nodes: false,
            planar: true,
            shown: true,
            value: 'patch',
        });
        expect(r.back).toEqual({ quadtree: true, plane: false, nodes: true, planar: false, settle: 512 });
        await expectNoErrors(page);
    });

    test('a tilted view: fine near, coarse far (L10 under the camera, L9 in the middle, L8 to the far edge); every drawn node its own tile; no gap; nothing outside the data viewport or past the clipping sliders', async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const THREE = await import('three');
            // 0–40°E, 15–55°N (the view keeps its aspect: Mediterranean, Black Sea, Alps)
            G.view(0, 40, 25, 45);
            await G.sleep(500);
            // Low over its south, looking north across it
            G.pose([0, 0.35, 1.2], [0, 0, -0.3]);
            G.pick('quadtree');
            const out = { settle: await G.settle() };
            const q = G.q();
            const dem = G.dem();
            const place = q.place;
            out.box = q.box;
            // The level drawn along the middle column: near (bottom) to far (top), where the line of sight meets sea level
            const ray = new THREE.Raycaster();
            out.column = [];
            for (const y of [-0.9, -0.3, 0.05]) {
                ray.setFromCamera(new THREE.Vector2(0, y), APP.camera);
                const { origin, direction } = ray.ray;
                const t = (place.y0 - origin.y) / direction.y;
                const lon = place.lon + (origin.x + t * direction.x) / place.s;
                const lat = place.lat - (origin.z + t * direction.z) / place.s;
                const at = dem.levelAt(lon, lat);
                out.column.push({ z: at?.z ?? null, data: at?.data ?? null });
            }
            out.bar = document.getElementById('datares-value').textContent;
            // From high above, past every edge of the data viewport: nothing outside it, no gap inside it
            G.pose([0.3, 3.2, 1.0], [0, 0, 0]);
            out.high = await G.settle();
            out.flat = await G.flat(q.box);
            // The clipping sliders narrower: 10°E to 25°E, 30°N to 40°N
            const clip = { west: 10, east: 25, south: 30, north: 40 };
            APP.clippingManager.setBox(clip);
            await G.sleep(300);
            out.clip = await G.flat(clip);
            APP.clippingManager.setBox({ west: -180, east: 180, south: -90, north: 90 });
            return out;
        });
        expect(r.settle.settled).toBe(true);
        expect(r.settle.withData).toBe(r.settle.nodes);
        expect(Object.keys(r.settle.stats.levels).sort()).toEqual(['10', '8', '9']);
        expect(r.settle.stats.middle).toEqual({ z: 9, data: 9 });
        expect(r.column.map((c) => c.z)).toEqual([10, 9, 8]);
        expect(r.bar).toBe('Auto L9 (L8–L9)');
        // Nothing outside the data viewport; its ground drawn whole
        expect(r.high.settled).toBe(true);
        expect(r.flat.drawn).toBeGreaterThan(20000);
        expect(r.flat.outside, JSON.stringify(r.flat.sample)).toBe(0);
        expect(r.flat.deep).toBeGreaterThan(20000);
        expect(r.flat.gaps).toBe(0);
        // Nothing past the clipping sliders, less drawn
        expect(r.clip.drawn).toBeGreaterThan(1000);
        expect(r.clip.drawn).toBeLessThan(r.flat.drawn);
        expect(r.clip.outside, JSON.stringify(r.clip.sample)).toBe(0);
        await expectNoErrors(page);
    });

    test("the Depth-Glue invariant: the quadtree's heights on the plane mesh's vertical rule and sea level at every exaggeration, laid where the plane's window lays them (flat and with relief)", async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const { WORLD_Y_PER_METER, STACK_OFFSET_M, metersToWorldY } =
                await import('./src/utils/CoordinateTransforms.js');
            const dem = G.dem();
            G.view(0, 40, 25, 45);
            await G.sleep(500);
            // Both at data level 6 (a Data Resolution pick): the same heights, from straight above
            G.choose('Data Resolution', 6);
            const out = { rules: [] };
            G.pick('quadtree');
            await G.settle();
            const q = G.q();
            for (const exag of [40, 103, 7]) {
                APP.setElevationExaggeration(exag);
                await G.sleep(100);
                const u = q.material.uniforms;
                out.rules.push({
                    exag,
                    surface: u.rescaleYSurface.value / (WORLD_Y_PER_METER * exag),
                    depth: u.rescaleYDepth.value / (WORLD_Y_PER_METER * exag),
                    plane: dem._atlasMaterial.uniforms.rescaleYSurface.value / (WORLD_Y_PER_METER * exag),
                });
            }
            APP.setElevationExaggeration(40);
            out.sea = { quadtree: q.group.position.y, want: metersToWorldY(STACK_OFFSET_M.dem) };
            out.place = { ...q.place };
            out.view = (({ lonMin, lonMax, latMin, latMax, scaleX }) => ({ lonMin, lonMax, latMin, latMax, scaleX }))(
                G.layer()._view
            );
            // Flat, straight down: the same colours at the same pixels
            APP.setElevationExaggeration(0);
            G.pose([0, 1.75, 0], [0, 0, 0], [0, 0, -1]);
            G.pick('patch');
            await G.settleWindow();
            await G.sleep(300);
            // The plane's mesh placed by its window: its sea level
            out.sea.plane = dem.planeMesh.position.y;
            const flatWindow = G.terrainImage();
            G.pick('quadtree');
            await G.settle();
            await G.sleep(300);
            const flatQuadtree = G.terrainImage();
            out.flat = G.shifts(flatWindow, flatQuadtree).slice(0, 2);
            // With relief, tilted
            APP.setElevationExaggeration(40);
            G.pose([0, 0.6, 1.2], [0, 0, 0]);
            G.pick('patch');
            await G.settleWindow();
            await G.sleep(300);
            const tiltedWindow = G.terrainImage();
            G.pick('quadtree');
            await G.settle();
            await G.sleep(300);
            const tiltedQuadtree = G.terrainImage();
            out.tilted = G.shifts(tiltedWindow, tiltedQuadtree).slice(0, 2);
            G.choose('Data Resolution', 'auto');
            return out;
        });
        // metres × WORLD_Y_PER_METER × exaggeration, above and below sea level, as the plane's mesh
        for (const rule of r.rules) {
            expect(rule.surface, `×${rule.exag}`).toBeCloseTo(1, 9);
            expect(rule.depth, `×${rule.exag}`).toBeCloseTo(1, 9);
            expect(rule.plane, `×${rule.exag}`).toBeCloseTo(1, 9);
        }
        expect(r.sea.quadtree).toBe(r.sea.want);
        expect(r.sea.plane).toBe(r.sea.want);
        // Laid from the data viewport: its centre, its scale (world units per degree)
        expect(r.place.lon).toBeCloseTo((r.view.lonMin + r.view.lonMax) / 2, 9);
        expect(r.place.lat).toBeCloseTo((r.view.latMin + r.view.latMax) / 2, 9);
        expect(r.place.s).toBeCloseTo(r.view.scaleX / (r.view.lonMax - r.view.lonMin), 9);
        // Where the plane's window lays the same heights: no shift fits better than none
        expect(r.flat[0]).toMatchObject({ dx: 0, dy: 0 });
        expect(r.flat[0].mean).toBeLessThan(r.flat[1].mean * 0.8);
        expect(r.tilted[0]).toMatchObject({ dx: 0, dy: 0 });
        expect(r.tilted[0].mean).toBeLessThan(r.tilted[1].mean * 0.9);
        await expectNoErrors(page);
    });

    test('hover and the probe read the height drawn under the pointer (a mesh point, at the level drawn); nothing hovered past the data viewport', async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const THREE = await import('three');
            const m = await import('./src/rendering/renderers/GlobeQuadtree.js');
            G.view(0, 40, 25, 45);
            await G.sleep(500);
            // Straight down over 20°E 35°N, close: the mesh past the data's last level in the middle
            G.pose([0, 0.9, 0], [0, 0, 0], [0, 0, -1]);
            G.pick('quadtree');
            const out = { settle: await G.settle() };
            const q = G.q();
            const dem = G.dem();
            const place = q.place;
            // An inner point of the middle's node (its 17th row and column), where the shader places it
            const leaf = m.leafAt(q.grid, q.leaves, place.lon, place.lat);
            const D = dem.levelAt(place.lon, place.lat).data;
            const s = leaf.z - D;
            const qx = (leaf.x * 256 + 128) >> s;
            const qy = (leaf.y * 256 + 128) >> s;
            const a = q.grid.levels[D].affine;
            const lon = a[0] + (qx + 0.5) * a[1];
            const lat = a[2] + (qy + 0.5) * a[3];
            const tile = dem.tileCache.peek(`${q.grid.folder}/${D}/${qx >> 8}/${qy >> 8}`);
            const height = tile.floatData[(qy & 255) * 256 + (qx & 255)];
            const read = {};
            const value = G.layer().elevationAt(lon, lat, read);
            // Its place: the shader's twin, and the data viewport's mapping
            const local = m.planePixel(q.grid, place, m.planeOrigins(q.grid, place), D, qx, qy);
            const u = q.material.uniforms;
            const e = Math.max(u.normMin.value, Math.min(u.normMax.value, height));
            const y = place.y0 + e * (e >= 0 ? u.rescaleYSurface.value : u.rescaleYDepth.value);
            out.point = {
                leaf: leaf.z,
                D,
                height,
                value,
                level: read.level,
                twin: [local.x, -local.y],
                mapped: [(lon - place.lon) * place.s, -(lat - place.lat) * place.s],
                lon,
                lat,
            };
            out.at = await G.screenOf(lon, lat, y);
            // The probe through that point exactly
            const panel = APP.dataAnalysisPanel;
            panel._mouse = new THREE.Vector2(out.at.ndc.x, out.at.ndc.y);
            const probe = panel._sampleDEMAtMouse()?.samples?.[0];
            out.probe = probe && { lon: probe.lon, lat: probe.lat, value: probe.value };
            // The data viewport's east edge on screen: 3° inside it and 3° past it
            G.pose([1.0, 0.9, 0], [1.0, 0, 0], [0, 0, -1]);
            await G.settle();
            const box = q.box;
            out.inside = await G.screenOf(box.east - 3, place.lat);
            out.past = await G.screenOf(box.east + 3, place.lat);
            return out;
        });
        expect(r.settle.settled).toBe(true);
        // A mesh point reads the height the shader draws there, at the level drawn (L9 in the middle)
        expect(r.point.D).toBe(9);
        expect(r.point.leaf).toBeGreaterThanOrEqual(9);
        expect(r.point.level).toBe(9);
        expect(Math.abs(r.point.value - r.point.height)).toBeLessThan(1e-3);
        // Where the data viewport's mapping puts it
        expect(Math.abs(r.point.twin[0] - r.point.mapped[0])).toBeLessThan(1e-9);
        expect(Math.abs(r.point.twin[1] - r.point.mapped[1])).toBeLessThan(1e-9);
        // The probe through it: that point, that height
        expect(Math.abs(r.probe.lon - r.point.lon)).toBeLessThan(0.01);
        expect(Math.abs(r.probe.lat - r.point.lat)).toBeLessThan(0.01);
        expect(Math.abs(r.probe.value - r.point.height)).toBeLessThan(2);
        // Hovered inside the data viewport: the cursor label reads what the terrain reads there, at the level drawn;
        // past it: nothing
        const hover = async (at) => {
            await page.mouse.move(at.x + 1, at.y);
            await page.mouse.move(at.x, at.y);
            await page.waitForTimeout(150);
            return page.evaluate(() => G.label());
        };
        await expect.poll(async () => !!(await hover(r.inside)), { timeout: 30000 }).toBe(true);
        const shown = await page.evaluate(() => {
            const label = G.label();
            const read = {};
            const value = G.layer().elevationAt(label.lon, label.lat, read);
            return { label, value, level: read.level };
        });
        expect(shown.level).toBe(9);
        expect(Math.abs(shown.label.value - shown.value)).toBeLessThan(5);
        expect(await hover(r.past)).toBeNull();
        await expectNoErrors(page);
    });

    test("back and forth: the plane's quadtree and the globe's each start afresh in their own frame, the row showing each projection's choice", async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const select = APP.controlPanel.controls.get('Acceleration Structure').element;
            const dem = G.dem();
            const state = () => ({
                value: select.value,
                quadtree: dem._quadtree,
                frame: G.q()?.frame ?? null,
                plane: dem.planeMesh.visible,
            });
            G.view(-180, 180, -90, 90);
            G.pose([2, 1.5, 2], [0, 0, 0]);
            G.pick('quadtree');
            const first = await G.settle();
            const out = { plane: { ...state(), nodes: first.nodes } };
            APP.setProjection('spherical', { user: true });
            await G.sleep(1500);
            const globe = await G.settle();
            out.globe = { ...state(), place: G.q().place, settled: globe.settled };
            APP.setProjection('planar', { user: true });
            await G.sleep(1500);
            const back = await G.settle();
            out.planeAgain = { ...state(), nodes: back.nodes, levels: back.stats.levels };
            return out;
        });
        expect(r.plane).toEqual({ value: 'quadtree', quadtree: true, frame: 'plane', plane: false, nodes: 512 });
        // The globe's own choice (Quadtree by default), in the globe's frame
        expect(r.globe).toEqual({
            value: 'quadtree',
            quadtree: true,
            frame: 'globe',
            plane: false,
            place: null,
            settled: true,
        });
        expect(r.planeAgain).toEqual({
            value: 'quadtree',
            quadtree: true,
            frame: 'plane',
            plane: false,
            nodes: 512,
            levels: { 5: 512 },
        });
        await expectNoErrors(page);
    });
});
