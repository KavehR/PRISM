/**
 * Test: the other globe layers on the grown globe (Digging the Globe, phase 4). Dug in with +, the globe grows k
 * times under the camera: each layer keeps the plane's scale, its lift above sea level and its relief over k (Kaveh
 * 2026-11-15, "Like the plane"), volumes and earthquakes at true Earth depths until the plane's depth scale is the
 * shallower, the earthquakes where the volume shows their depth (Kaveh 2026-11-16, "Like the plane"); and each is
 * drawn, hovered and labelled only inside the globe's data viewport box (Kaveh 2026-11-16, "Inside the box only").
 * Back on the plane nothing is cut.
 */
/* global G */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { GLOBE_R } from '../../src/utils/CoordinateTransforms.js';

test.setTimeout(240000);

const HELPERS = () => {
    const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
    window.G = {
        sleep,
        /** The globe's data viewport on (lon, lat), width by height, as a file sets it; the clipping follows */
        box(lon, lat, width, height = width) {
            const g = APP.viewportManager.globe;
            g.setState({ lon, lat, width, height });
            APP.clippingManager.setGlobeClippingToViewport(g.box());
            APP.syncCamera();
        },
        k: () => APP.viewportManager.globe.growth(),
        /** A layer by its dataset's name */
        named(name) {
            for (const [id, layer] of APP.layers.entries()) {
                const ds = APP.projectManager.getDataset(id);
                if (ds?.name === name) return { id, layer, ds };
            }
            return null;
        },
        /** The first layer of a type */
        ofType(spec) {
            for (const [id, layer] of APP.layers.entries()) {
                const ds = APP.projectManager.getDataset(id);
                if (ds?.dataSpec === spec) return { id, layer, ds };
            }
            return null;
        },
        show(entry) {
            entry.ds.visualization = { ...(entry.ds.visualization || {}), visible: true };
            APP.layers.setVisible(entry.id, true);
        },
        /** An example opened as the Examples menu does (a project file or a ZIP), once its layers stop coming */
        async example(key) {
            // Set at the end of the boot (after the fixture's wait)
            await G.until(() => typeof APP.handleExampleLoad === 'function', 120000);
            await APP.handleExampleLoad(`data/examples/${key}.prism`);
            let n = -1;
            for (let stable = 0; stable < 6; ) {
                await sleep(500);
                const m = APP.layers.size;
                stable = m === n ? stable + 1 : 0;
                n = m;
            }
        },
        async until(fn, timeout = 30000) {
            const t0 = performance.now();
            while (!fn()) {
                if (performance.now() - t0 > timeout) return false;
                await sleep(100);
            }
            return true;
        },
        inBox(box, lon, lat) {
            if (lat < box.south || lat > box.north) return false;
            const l = ((((lon + 180) % 360) + 360) % 360) - 180;
            return box.west <= box.east ? l >= box.west && l <= box.east : l >= box.west || l <= box.east;
        },
        lonLat(x, y, z) {
            const r = Math.hypot(x, y, z);
            return [(Math.atan2(x, z) * 180) / Math.PI, (Math.asin(y / r) * 180) / Math.PI];
        },
    };
};

test.describe('Globe layers on the grown globe', () => {
    test.beforeEach(async ({ prismPage: page }) => {
        await page.evaluate(HELPERS);
    });

    test.afterEach(async ({ prismPage: page }) => {
        await page.evaluate(() => APP.setProjection('planar'));
    });

    test("tracks, coastlines and the volume: lifts over k, the HD coastlines' tiles two levels under the terrain's (none inside another), head markers only inside it, the volume's shell at the plane's depth when dug; nothing cut back on the plane", async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const tracks = G.named('Yelkouan Tracking');
            const coast = G.named('Coastlines HD');
            const volume = G.named('UU-P07 - Mantle Temperature Anomalies');
            await G.until(() => !!tracks.layer.renderer?.dataLoaded);
            G.show(coast);
            APP.setProjection('spherical');
            G.box(24, 37, 8);
            const k = G.k();
            const box = APP.viewportManager.globe.box();
            const t = tracks.layer.renderer;
            t.skipSmoothing = true;
            tracks.layer.setProgress(0.7);
            t.skipSmoothing = false;
            await G.until(() => t.root.scale.x < 1);
            let shown = 0;
            let outside = 0;
            for (const key in t.markers) {
                const m = t.markers[key].marker;
                if (!m.visible) continue;
                shown++;
                if (!G.inBox(box, ...G.lonLat(m.position.x, m.position.y, m.position.z))) outside++;
            }
            const cr = coast.layer.renderer;
            // Each area's tiles two levels under the terrain's there (Kaveh 2026-11-26, coastline detail by distance):
            // the finest drawn the terrain's finest less two, between z3 and z9
            const { drawnParts } = await import('./src/rendering/renderers/GlobeQuadtree.js');
            const coastFinest = () => {
                const nodes = APP.terrainDem()._globeQuadtree?.drapeNodes?.();
                if (!nodes) return -1;
                const top = Math.max(...drawnParts(nodes.grid, nodes.leaves, nodes.plan).map((p) => p.level));
                return Math.min(9, Math.max(3, top - 2));
            };
            await G.until(() => cr._sphereMeshes.size > 0 && cr._currentZoom === coastFinest());
            await G.until(() => !!cr.groupSpherical.children[0]?.geometry?.attributes?.position);
            const drawn = [...cr._sphereMeshes.keys()];
            const drawnSet = new Set(drawn);
            let nested = 0;
            for (const key of drawn) {
                let [z, x, y] = key.split('/').map(Number);
                while (z > 3) {
                    z -= 1;
                    x >>= 1;
                    y >>= 1;
                    if (drawnSet.has(`${z}/${x}/${y}`)) nested++;
                }
            }
            const u = volume.layer.slot.materialSpherical.uniforms;
            const { topM, bottomM } = volume.layer.alt;
            const exag = volume.layer._exag;
            const out = {
                k,
                tracks: {
                    scale: t.root.scale.x,
                    cut: tracks.layer._clip.uniforms.globeBoxOn.value,
                    shown,
                    outside,
                },
                coast: {
                    zoom: cr._currentZoom,
                    finest: coastFinest(),
                    coarsest: Math.min(...drawn.map((k) => Number(k.split('/')[0]))),
                    nested,
                    scale: cr.groupSpherical.scale.x,
                    cut: coast.layer._clip.uniforms.globeBoxOn.value,
                    // Where its line is drawn and where the terrain draws its sea level, the globe grown
                    radius: (() => {
                        const p = cr.groupSpherical.children[0].geometry.attributes.position.array;
                        return Math.hypot(p[0], p[1], p[2]) * cr.groupSpherical.scale.x;
                    })(),
                    seaLevel: (() => {
                        const dem = APP.terrainDem();
                        return (dem._globeQuadtree?.material ?? dem._atlasMaterial).uniforms.globeRadius.value;
                    })(),
                },
                shell: { outer: u.outerRadius.value, inner: u.innerRadius.value, topM, bottomM, exag },
            };
            // The deepest zoom (4°): the shell as deep as the plane draws it
            G.box(24, 37, 4);
            out.deepest = { k: G.k(), outer: u.outerRadius.value, inner: u.innerRadius.value };
            out.planeDepth = Math.abs(bottomM - topM) * APP.WORLD_Y_PER_METER * exag.depth;
            // The world view: true Earth proportions
            G.box(0, 0, 360, 180);
            out.world = { k: G.k(), outer: u.outerRadius.value, inner: u.innerRadius.value };
            APP.setProjection('planar');
            out.plane = {
                tracks: t.root.scale.x,
                tracksCut: tracks.layer._clip.uniforms.globeBoxOn.value,
                coastCut: coast.layer._clip.uniforms.globeBoxOn.value,
            };
            return out;
        });
        const k = r.k;
        expect(k).toBeCloseTo(2 / ((8 * Math.PI) / 180), 6);
        // On the terrain's sea level + the plane's 3 m, over k (Kaveh 2026-11-26, "Floating layers first")
        expect(r.tracks.scale).toBeCloseTo((1 + (GLOBE_R.tracking - 1) / k) / GLOBE_R.tracking, 9);
        expect(r.tracks.cut).toBe(1);
        expect(r.tracks.shown).toBeGreaterThan(0);
        expect(r.tracks.outside).toBe(0);
        expect(r.coast).toEqual({
            zoom: expect.any(Number),
            finest: expect.any(Number),
            coarsest: expect.any(Number),
            nested: 0,
            scale: expect.any(Number),
            cut: 1,
            radius: expect.any(Number),
            seaLevel: expect.any(Number),
        });
        expect(r.coast.zoom).toBe(r.coast.finest);
        expect(r.coast.zoom).toBeGreaterThan(r.coast.coarsest);
        expect(r.coast.scale).toBeCloseTo((1 + (GLOBE_R.coast - 1) / k) / GLOBE_R.coast, 9);
        // On the terrain's sea level as the globe grows, its coast (2 m over k above it): no shift when tilted
        // (Kaveh 2026-11-26, "Coastlines only"; the shell at 1.01 sat ~40 px off at 360 km)
        expect(r.coast.seaLevel).toBeCloseTo(1 + 0.005 / k, 9);
        expect(Math.abs(r.coast.radius - r.coast.seaLevel)).toBeLessThan(1e-6);
        // The plane's depth in the user's frame (× k) once it is the shallower
        const depthOf = (s, kk) => (s.outer - s.inner) * kk;
        expect(depthOf(r.deepest, r.deepest.k)).toBeCloseTo(r.planeDepth, 6);
        // The world view: true proportions (2815 km of 6371 km)
        expect(r.world.k).toBe(1);
        expect(r.world.outer).toBeCloseTo(1 + r.shell.topM / 6371000, 9);
        expect(r.world.inner).toBeCloseTo(1 + r.shell.bottomM / 6371000, 9);
        expect(r.plane).toEqual({ tracks: 1, tracksCut: 0, coastCut: 0 });
    });

    test("earthquakes where the volume shows their depth, at the world view and dug in, drawn there at once (each frame on the GPU, Kaveh 2026-11-16: no lag behind the volume while + is held); picked only inside the box; the example's area faced on the switch, the globe whole ('Frame it, globe stays whole')", async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const { depthToTexFrac } = await import('./src/utils/depthMapping.js');
            await G.example('earthquakes-uup07');
            const volume = G.named('UU-P07 - Mantle Temperature Anomalies');
            const quakes = G.ofType('vector-features');
            await G.until(() => quakes.layer.renderer?.layers?.size > 0);
            // The example shows a 16° area on the plane (its clipping box the whole world): the globe faces it, whole
            APP.setProjection('spherical');
            const opened = {
                k: G.k(),
                box: APP.viewportManager.globe.box(),
                framed: { ...APP.viewportManager.globe.framed },
                centre: APP.viewportManager.globe.centre(),
                clip: ['west', 'east', 'south', 'north'].map((s) => APP.clipping[s]),
            };
            const fr = quakes.layer.renderer;
            const u = volume.layer.slot.materialSpherical.uniforms;
            const mesh = [...fr.layers.values()][0].spherePoints;
            const depths = mesh.userData.depthKm;
            const levels = fr.depthReference().levelsKm;
            const want = (i) =>
                u.outerRadius.value + (u.innerRadius.value - u.outerRadius.value) * depthToTexFrac(depths[i], levels);
            const check = async (lon, lat, width, height = width) => {
                G.box(lon, lat, width, height);
                // Drawn at once: each dot from its own metres and the per-metre uniform, as the shader places it
                const metres = mesh.geometry.attributes.aDepthM.array;
                const mu = mesh.material.uniforms;
                let drawn = 0;
                for (let i = 0; i < depths.length; i += 53) {
                    drawn = Math.max(drawn, Math.abs(1 + metres[i] * mu.uPerMetre.value - want(i)));
                }
                await G.sleep(400); // the CPU's positions (picks): throttled
                const pos = mesh.geometry.attributes.position.array;
                let worst = 0;
                for (let i = 0; i < depths.length; i += 53) {
                    const radius = Math.hypot(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
                    worst = Math.max(worst, Math.abs(radius - want(i)));
                }
                // The pick's test: a point outside the box is not in view
                const box = APP.viewportManager.globe.box();
                let inside = 0;
                let outsideAccepted = 0;
                const v = { x: 0, y: 0, z: 0 };
                for (let i = 0; i < depths.length; i += 53) {
                    [v.x, v.y, v.z] = [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
                    const isIn = G.inBox(box, ...G.lonLat(v.x, v.y, v.z));
                    if (isIn) inside++;
                    else if (fr.isPointInViewport(v)) outsideAccepted++;
                }
                return { k: G.k(), drawn, worst, inside, outsideAccepted };
            };
            return { opened, world: await check(0, 0, 360, 180), dug: await check(142, 38, 6) };
        });
        // The example's 16° area (6.5°E to 22.5°E, 29.5°N to 45.5°N) faced and framed, the globe whole, nothing cut
        // (Kaveh 2026-11-23, "Frame it, globe stays whole")
        expect(r.opened.k).toBe(1);
        expect(r.opened.box).toEqual({ west: -180, east: 180, south: -90, north: 90 });
        expect(r.opened.framed.width).toBeCloseTo(16, 6);
        expect(r.opened.framed.height).toBeCloseTo(16, 6);
        expect(r.opened.centre.lon).toBeCloseTo(14.5, 6);
        expect(r.opened.centre.lat).toBeCloseTo(37.5, 6);
        expect(r.opened.clip).toEqual([-180, 180, -90, 90]);
        expect(r.world.k).toBe(1);
        expect(r.world.drawn).toBeLessThan(1e-6);
        expect(r.world.worst).toBeLessThan(1e-6);
        expect(r.dug.k).toBeGreaterThan(19);
        expect(r.dug.drawn).toBeLessThan(1e-6);
        expect(r.dug.worst).toBeLessThan(1e-6);
        expect(r.dug.inside).toBeGreaterThan(0);
        expect(r.dug.outsideAccepted).toBe(0);
    });

    test("C6 on the grown globe: names only inside the box, faults and waves over k, the flood outlines' tiles at the plane's level for the box; a wave hovered outside the box answers nothing", async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            await G.example('tsunami-world');
            const names = G.ofType('names');
            const faults = G.named('Faults (thrust)');
            const waves = G.ofType('wave-fans');
            const outlines = G.ofType('flood-outlines');
            await G.until(() => !!faults.layer.renderer?.layers?.size && !!waves.layer.fans && !!outlines.layer.meta);
            // The Front pose (the Projection dropdown's switch): the box faces the camera
            // The plane's whole world: the user's switch takes the Front pose (a narrower plane view is framed nearer:
            // Kaveh 2026-11-23, "Frame it, globe stays whole")
            APP.viewportManager.setViewportFromGeo(-180, 180, -90, 90);
            APP.viewportManager.recreateTexture();
            APP.clippingManager.setPlanarClippingToViewport();
            APP.setProjection('spherical', { user: true });
            await G.sleep(1000);
            G.box(141.5, 38.3, 8);
            const k = G.k();
            const box = APP.viewportManager.globe.box();
            await G.sleep(400);
            // The names' stage places them before each render
            await G.until(() => {
                APP.requestRender?.(2);
                return [...names.layer._stage.boards.values()].some((b) => b._placedN > 0);
            });
            let placed = 0;
            let outside = 0;
            for (const board of names.layer._stage.boards.values()) {
                for (let p = 0; p < board._placedN; p++) {
                    const i = board._placed[p];
                    placed++;
                    if (!G.inBox(box, board.lon[i], board.lat[i])) outside++;
                }
            }
            const mesh = [...faults.layer.renderer.layers.values()][0].sphereLines;
            const pos = mesh.geometry.attributes.position.array;
            let lowest = Infinity;
            for (let i = 0; i < pos.length; i += 3)
                lowest = Math.min(lowest, Math.hypot(pos[i], pos[i + 1], pos[i + 2]));
            await G.until(() => outlines.layer._want?.keys?.length > 0);
            const level = Number(outlines.layer._want.keys[0].split('/')[0]);
            // A wave east of the box: it answers when nothing is cut, not once the box cuts it
            const THREE = await import('three');
            const { lonLatToSphere } = await import('./src/utils/CoordinateTransforms.js');
            const hit = (lon, lat) => ({ point: new THREE.Vector3(...lonLatToSphere(lon, lat, 1.0003)), object: null });
            const clip = waves.layer._globeClip;
            let found = null;
            clip.set(box, false);
            for (let lon = 146; lon <= 152 && !found; lon += 0.5) {
                for (let lat = 34; lat <= 42 && !found; lat += 0.5)
                    if (waves.layer.hoverInfo(hit(lon, lat))) found = [lon, lat];
            }
            clip.set(box, true);
            const hover = found ? waves.layer.hoverInfo(hit(...found)) : 'no wave found east of the box';
            return {
                found,
                k,
                placed,
                outside,
                lowest,
                faultsCut: faults.layer._clip.uniforms.globeBoxOn.value,
                waveScale: waves.layer.sphere.scale.x,
                level,
                hover,
            };
        });
        expect(r.placed).toBeGreaterThan(0);
        expect(r.outside).toBe(0);
        // Sea level and the features' lift (the plane's 0.0001), over k
        expect(r.lowest).toBeCloseTo(1 + (0.005 + 0.0001) / r.k, 6);
        expect(r.faultsCut).toBe(1);
        expect(r.waveScale).toBeLessThan(1 + 0.006 / r.k);
        expect(r.waveScale).toBeGreaterThan(1);
        // The plane's level for an 8° view: log2(360 / 8) + 3, floored
        expect(r.level).toBe(Math.floor(Math.log2(360 / 8) + 3));
        expect(r.found).not.toBeNull();
        expect(r.hover).toBeNull();
    });

    test('particles and their currents: inside the box only, at sea level over k', async ({ prismPage: page }) => {
        const r = await page.evaluate(async () => {
            await G.example('jellywatch-simulation');
            const p = G.ofType('particles');
            await G.until(() => !!p.layer.renderer?.run);
            APP.setProjection('spherical');
            G.box(5, 40, 10);
            await G.sleep(400); // the throttled placement
            const r = p.layer.renderer;
            const box = APP.viewportManager.globe.box();
            const pg = r.points.geometry.attributes;
            let shown = 0;
            let outside = 0;
            let lowest = Infinity;
            for (let i = 0; i < r.run.count; i++) {
                if (!(pg.aAlpha.array[i] > 0)) continue;
                shown++;
                const [x, y, z] = [
                    pg.position.array[i * 3],
                    pg.position.array[i * 3 + 1],
                    pg.position.array[i * 3 + 2],
                ];
                lowest = Math.min(lowest, Math.hypot(x, y, z));
                if (!G.inBox(box, ...G.lonLat(x, y, z))) outside++;
            }
            const arrows = p.layer._arrows;
            return {
                k: G.k(),
                shown,
                outside,
                lowest,
                currentsR: arrows?.globeDepthR(0) ?? null,
                currentsInFrame: arrows ? [arrows.inFrame(5, 40), arrows.inFrame(20, 40)] : null,
            };
        });
        expect(r.shown).toBeGreaterThan(0);
        expect(r.outside).toBe(0);
        expect(r.lowest).toBeGreaterThan(1);
        expect(r.lowest).toBeLessThan(1 + 0.01 / r.k);
        expect(r.currentsR).toBeCloseTo(1 + (GLOBE_R.s111 - 1) / r.k, 9);
        expect(r.currentsInFrame).toEqual([true, false]);
    });

    test("IHO surfaces and S-111 currents: the surfaces' lift and relief over k, cut at the box, their probe only inside it; the arrows' radius over k", async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            await G.example('all-datasets');
            const s102 = G.named('S-102 Bathymetry');
            const s111 = G.named('S-111 Surface Currents');
            await G.until(() => s102.layer.tiles?.length > 0 && s111.layer.renderer.layers.length > 0);
            G.show(s102);
            G.show(s111);
            APP.setProjection('spherical');
            G.box(-2.3, 49.3, 4);
            const k = G.k();
            const surface = s102.layer.tiles[0].surface;
            const exag = s102.layer._exag;
            const u = surface.sphereMaterial.uniforms;
            const out = {
                k,
                scale: surface.sphere.scale.x,
                down: u.rescaleDown.value,
                exag,
                // The layer's cut (its materials take its uniforms when compiled)
                cut: s102.layer._clip.uniforms.globeBoxOn.value,
                arrowsR: s111.layer.renderer.globeDepthR(0),
            };
            // The probe: a ray onto the surface inside the box, then the box moved away from it
            const THREE = await import('three');
            const { lonLatToSphere } = await import('./src/utils/CoordinateTransforms.js');
            const target = new THREE.Vector3(...lonLatToSphere(-2.05, 48.67, 1));
            const ray = new THREE.Raycaster(target.clone().multiplyScalar(1.5), target.clone().negate().normalize());
            surface.sphere.updateMatrixWorld(true);
            out.pickInside = !!s102.layer.pick(ray);
            G.box(10, 49.3, 4);
            out.pickOutside = s102.layer.pick(ray);
            return out;
        });
        const k = r.k;
        expect(r.scale).toBeCloseTo((1 + 0.005 / k) / 1.005, 9);
        expect(r.down).toBeCloseTo((APP_WORLD_Y_PER_METER * r.exag.depth) / (k * r.scale), 15);
        expect(r.cut).toBe(1);
        // The surface arrows on the terrain's sea level + the plane's 2 m, over k
        expect(r.arrowsR).toBeCloseTo(1 + (GLOBE_R.s111 - 1) / k, 9);
        expect(r.pickInside).toBe(true);
        expect(r.pickOutside).toBeNull();
    });
});

/** WORLD_Y_PER_METER (src/utils/CoordinateTransforms.js): 0.5 / 6,000,000 */
const APP_WORLD_Y_PER_METER = 0.5 / 6_000_000;
