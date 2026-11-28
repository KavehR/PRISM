/**
 * Test: the globe's data viewport in the app (Kaveh 2026-11-14, his third globe inconsistency). On the globe the
 * arrows turn the globe under the camera as Blender's turntable (Kaveh 2026-11-15, "Like the mouse", "Globe turns,
 * camera stays"), over a pole ("Goes over the top"), the whole globe centred on the grid, the data viewport's centre
 * facing the front (Kaveh 2026-11-16, "like a Front one"); its label, the status bar and the Sun follow ("Everything lit
 * follows it"); + and − move the camera as the wheel does, towards the ground in the middle of the screen (Kaveh
 * 2026-11-23, "Zoom like the wheel"), never the box; the user's switch frames the plane's view (the Front pose for the
 * world) and goes back to its plane pose, Go to layer frames the layer, the globe whole ("Frame it, globe stays
 * whole"); the Lighting Mode (Kaveh 2026-11-16): From Camera by default, the Sun on choice; the grid stays where it
 * was; back on the plane the view takes what the globe shows in the middle of the screen (a box a saved state
 * narrowed: that box, shifted to fit across 180°), and an untouched return to the globe brings its centre back; a
 * project file keeps it ("Save it"); Reset Clipping on the globe gives back the whole globe; mouse drags there are the
 * Orbit Mode's, in Auto-Center about the vertical through the centre (Data Centre's own: data-centre.spec.mjs).
 */
/* global G, bundledId */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

/** In the page (window.G): hold the arrows for `turns` turns of the centre (`speed` cells of the plane's grid a
 * frame), + or − until the camera stops; a camera flight landed; the camera the user moves; the centre in the user's
 * frame; the box, its sliders, the globe's clip; the terrain globe's sea level and relief */
const HELPERS = () => {
    const vm = APP.viewportManager;
    const g = vm.globe;
    const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
    /**
     * Hold `keys` for `frames` frames that move the data viewport: released inside the frame of the last move (the
     * app's frame loop calls the globe's navigate), so a busy machine cannot add one
     */
    async function hold(keys, frames, stop = () => false) {
        if (stop()) return;
        let left = frames;
        g.navigate = (...args) => {
            const move = Object.getPrototypeOf(g).navigate.apply(g, args);
            if (move && (--left <= 0 || stop())) for (const k of keys) vm.keys[k] = false;
            return move;
        };
        for (const k of keys) vm.keys[k] = true;
        const t = performance.now();
        while (keys.some((k) => vm.keys[k]) && performance.now() - t < 20000) await sleep(5);
        for (const k of keys) vm.keys[k] = false;
        delete g.navigate;
        await sleep(100);
    }
    window.G = {
        g,
        vm,
        sleep,
        /**
         * `n` frames of the page's loop (one each animation frame): what a frame applies (the scene light, the camera
         * drawn with) read after them, however far apart a busy machine draws them (a fixed 300 ms saw none once;
         * Kaveh 2026-11-22, "Fix the four new issues")
         */
        frames(n = 3) {
            return new Promise((done) => {
                const step = () => (--n <= 0 ? done() : requestAnimationFrame(step));
                requestAnimationFrame(step);
            });
        },
        async turn(keys, turns, speed) {
            // A fixed pace (cells a frame) while held; the zoom's own after (Kaveh 2026-11-27)
            const pace = vm.moveSpeed;
            vm.moveSpeed = speed;
            await hold(keys, turns);
            vm.moveSpeed = pace;
        },
        /**
         * Hold + or − until the camera stops (Kaveh 2026-11-23, "Zoom like the wheel": it closes in on the ground in
         * the middle of the screen, or backs off, to its stop): ten frames of the page's loop without a move, at most
         * 40 s
         */
        async zoom(key) {
            vm.keys[key] = true;
            let last = null;
            let still = 0;
            const t = performance.now();
            while (still < 10 && performance.now() - t < 40000) {
                await window.G.frames(1);
                const p = APP.userCamera.position.toArray().join();
                still = p === last ? still + 1 : 0;
                last = p;
            }
            vm.keys[key] = false;
            await window.G.frames(3);
        },
        /** Until a camera flight has landed (the orbit given back), at most 15 s */
        async landed() {
            const t = performance.now();
            while (!APP.controls.enabled && performance.now() - t < 15000) await sleep(20);
            await window.G.frames(3);
        },
        /** The camera the user moves: its position, orbit target and up */
        pose() {
            return {
                position: APP.userCamera.position.toArray(),
                target: APP.controls.target.toArray(),
                up: APP.userCamera.up.toArray(),
            };
        },
        /** The data viewport centre at sea level, in the user's frame */
        centre: () => g.centreVector().applyMatrix4(g.matrix()).toArray(),
        box: () => ['west', 'east', 'south', 'north'].map((k) => APP.clipping[k]),
        sliders: () =>
            ['West (°)', 'East (°)', 'South (°)', 'North (°)'].map((k) => Number(APP.controlPanel.values[k])),
        globeClip: () => [...APP.terrainDem().sphereMaterial.uniforms.clippingValues.value],
        relief() {
            const u = APP.terrainDem().sphereMaterial.uniforms;
            return { radius: u.sphereRadius.value, up: u.rescaleYSurface.value, down: u.rescaleYDepth.value };
        },
    };
};

// + 0: a rounded −0 reads 0
const close = (a, b, digits = 3) =>
    expect(a.map((v) => +v.toFixed(digits) + 0)).toEqual(b.map((v) => +v.toFixed(digits) + 0));

test.describe('Globe data viewport', () => {
    // On the globe, its data viewport north up on 0°E 0°N, the whole globe centred on the grid; the camera above and
    // in front of it, looking at its centre
    test.beforeEach(async ({ prismPage: page }) => {
        await page.evaluate(HELPERS);
        await page.evaluate(async () => {
            APP.setProjection('spherical');
            G.g.setCentre(0, 0);
            G.g.width = 360;
            G.g.height = 180;
            APP.clippingManager.setGlobeClippingToViewport(G.g.box());
            APP.userCamera.position.set(0, 2, 3);
            APP.userCamera.up.set(0, 1, 0);
            APP.controls.target.set(0, 0, 0);
            APP.userCamera.lookAt(0, 0, 0);
            APP.controls.update();
            APP.controls.syncFromCamera?.();
            APP.syncCamera();
            await G.sleep(300);
        });
    });

    test.afterEach(async ({ prismPage: page }) => {
        await page.evaluate(() => APP.setProjection('planar'));
    });

    test('the arrows turn the globe under the camera, over a pole, its centre on the grid; the label, the status bar and the Sun follow', async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const { CELL_DEG } = await import('./src/app/GlobeViewport.js');
            const dem = APP.terrainDem();
            // The Sun's light (Lighting Mode "Sun"; From Camera, the default, has its own test)
            dem.setLightingMode('sun');
            const before = G.pose();
            // 4 frames of 30° up: past the north pole
            await G.turn(['ArrowUp'], 4, 30 / CELL_DEG);
            const az = dem.settings.lightAzimuth;
            const el = dem.settings.lightElevation;
            const sun = G.g.sun(az, el);
            const label = document.querySelector('.center-label');
            const out = {
                before,
                after: G.pose(),
                state: G.g.state(),
                centre: G.centre(),
                // Drawn with the user's camera carried into the globe's frame
                twin: APP.camera !== APP.userCamera,
                label: label.textContent,
                // The status bar's Position: its longitude and latitude fields
                status: [...document.querySelectorAll('#status-position .position-input')]
                    .map((input) => input.value)
                    .join(', '),
                demSun: dem.sphereMaterial.uniforms.uSunDirection.value.toArray(),
                light: APP.sunLight.position.toArray(),
                sun: sun.toArray(),
                // The Sun in the user's frame: from the front centre's horizon (azimuth from its north, +Y, towards
                // its east, +X; elevation towards the front, +Z)
                sunUser: sun.clone().applyQuaternion(G.g.rotation()).toArray(),
                planeLight: [
                    Math.sin((az * Math.PI) / 180) * Math.cos((el * Math.PI) / 180),
                    Math.cos((az * Math.PI) / 180) * Math.cos((el * Math.PI) / 180),
                    Math.sin((el * Math.PI) / 180),
                ],
            };
            // The right arrow past the pole (Kaveh 2026-11-15, "Like the mouse"): about the polar axis the other way,
            // the centre west, towards the screen's right as the globe now lies
            await G.turn(['ArrowRight'], 1, 10 / CELL_DEG);
            out.right = { state: G.g.state(), pose: G.pose(), centre: G.centre(), label: label.textContent };
            // The terrain's Light Azimuth turns its Sun about the centre's zenith
            dem.setLightAzimuth(45);
            out.demSun45 = dem.sphereMaterial.uniforms.uSunDirection.value.toArray();
            out.sun45 = G.g.sun(45, dem.settings.lightElevation).toArray();
            dem.setLightAzimuth(315);
            dem.setLightingMode('camera');
            return out;
        });
        // No key moves the camera
        expect(r.after).toEqual(r.before);
        expect(r.twin).toBe(true);
        // The whole globe: centred on the grid, the data viewport centre facing the front
        close(r.centre, [0, 0, 1]);
        // Over the top: longitude + 180° (180°E is 180°W), north at the bottom
        expect(Math.abs(r.state.lon)).toBe(180);
        expect(r.state).toMatchObject({ lat: 60 });
        expect(Math.abs(r.state.heading)).toBe(180);
        expect(r.label).toMatch(/^60\.00°N, 180\.00°[EW]$/);
        expect(r.status).toMatch(/^180\.00°[EW], 60\.00°N$/);
        close(r.demSun, r.sun, 5);
        close(r.light, r.sun, 5);
        close(r.sunUser, r.planeLight, 5);
        close([r.right.state.lon, r.right.state.lat], [170, 60]);
        expect(Math.abs(r.right.state.heading)).toBe(180);
        expect(r.right.pose).toEqual(r.before);
        close(r.right.centre, [0, 0, 1]);
        expect(r.right.label).toBe('60.00°N, 170.00°E');
        close(r.demSun45, r.sun45, 5);
    });

    test("+ and − move the camera as the wheel does (Kaveh 2026-11-23, 'Zoom like the wheel'; 2026-11-26, 'Camera goes on'): towards the drawn ground in the middle of the screen, the orbit's target there, 1 m from it at the nearest, the near plane nearer still; − back to the whole globe as the Projection switch shows it; the box, the clipping and the globe's size untouched; the arrows slower close to the ground", async ({
        prismPage: page,
    }) => {
        // ~550 frames each way (1 m from ~16,000 km at 3% a frame)
        test.setTimeout(120000);
        const r = await page.evaluate(async () => {
            const { groundAtMiddle } = await import('./src/app/GlobeVisible.js');
            const { FRONT_DISTANCE } = await import('./src/app/GlobeCamera.js');
            const state = () => ({
                middle: groundAtMiddle(APP.camera),
                clip: G.box(),
                globe: G.globeClip(),
                size: [G.g.width, G.g.height],
                k: G.g.growth(),
                scale: APP.globeCamera.turnScale(),
                moved: G.g.moved,
            });
            const start = state();
            await G.zoom('+');
            const near = {
                ...state(),
                gap: APP.userCamera.position.distanceTo(APP.controls.target),
                target: APP.controls.target.clone().normalize().toArray(),
                camera: APP.userCamera.position.clone().normalize().toArray(),
                nearPlane: APP.camera.near,
            };
            await G.zoom('-');
            const far = { ...state(), distance: APP.userCamera.position.length() };
            return { start, near, far, front: FRONT_DISTANCE };
        });
        // The ground in the middle of the screen stays there all the way in
        close([r.near.middle.lon, r.near.middle.lat], [r.start.middle.lon, r.start.middle.lat], 3);
        // 1 m from it at the nearest, the orbit's target on it straight ahead, the near plane nearer still
        expect(Math.abs(r.near.gap * 6371000 - 1)).toBeLessThan(1e-6);
        close(r.near.camera, r.near.target, 4);
        expect(r.near.nearPlane).toBeLessThan(r.near.gap / 10);
        // The arrows' pace: at most the Front pose's, under a millionth of it 1 m up
        expect(r.start.scale).toBeLessThanOrEqual(1);
        expect(r.near.scale).toBeLessThan(1e-6 * 1.001);
        // Back out: the whole globe as the Projection switch shows it
        expect(Math.abs(r.far.distance - r.front)).toBeLessThan(1e-6);
        // Never the box, the clipping or the globe's size
        for (const s of [r.near, r.far]) {
            expect(s.size).toEqual([360, 180]);
            expect(s.k).toBe(1);
            expect(s.clip).toEqual([-180, 180, -90, 90]);
            expect(s.globe).toEqual([0, 0, 0, 1, 1, 1]);
        }
        // Moved: back on the plane its view takes what the globe shows
        expect(r.start.moved).toBe(false);
        expect(r.near.moved).toBe(true);
    });

    test("one data viewport for both (Kaveh 2026-11-15; 2026-11-23, 'Frame it, globe stays whole'): the user's switch turns the whole globe to face the plane's view and frames it (the Front pose for the world, nearer for a narrower view, the Front pose for one reaching past the horizon); back on the plane after a move the view is what the globe shows in the middle of the screen; an untouched return keeps the plane's view", async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const vm = APP.viewportManager;
            const cm = APP.clippingManager;
            const pick = async (mode) => {
                APP.setProjection(mode, { user: true });
                await G.landed();
            };
            /** On the plane: a view, the clipping its edges (as the keys leave it), then the user's switch to the globe */
            const handOver = async (setView) => {
                await pick('planar');
                setView();
                vm.recreateTexture();
                cm.setPlanarClippingToViewport();
                const p = vm.planeView();
                await pick('spherical');
                return {
                    plane: { lon: p.lon, lat: p.lat, width: p.width, height: p.height },
                    centre: G.g.centre(),
                    size: [G.g.width, G.g.height],
                    framed: { ...G.g.framed },
                    k: G.g.growth(),
                    clip: G.box(),
                    pose: G.pose(),
                };
            };
            const out = {};
            out.world = await handOver(() => vm.setViewportFromGeo(-180, 180, -90, 90));
            // + held on the plane: between whole cells, about 92° wide
            out.zoomed = await handOver(() => {
                for (let i = 0; i < 45; i++) vm.zoomViewport(0.97);
            });
            // A saved view's own shape, 180° by 90° on the equator: reaching past the horizon from any nearer pose,
            // whatever the 3-D view's shape
            out.saved = await handOver(() => vm.setViewportToRange(-89.75, 89.75, -44.75, 44.75));
            // A narrow view, then + on the globe: back on the plane, the globe's middle
            out.narrow = await handOver(() => vm.setViewportFromGeo(10, 30, 35, 50));
            G.vm.keys['+'] = true;
            await G.frames(20);
            G.vm.keys['+'] = false;
            await G.frames(3);
            out.middle = APP.globeCamera.middleArea();
            await pick('planar');
            out.back = vm.getViewEdges();
            // An untouched round trip: the plane's view kept
            const key = vm.planeView().key;
            await pick('spherical');
            await pick('planar');
            out.untouched = vm.planeView().key === key;
            return out;
        });
        const FRONT = Math.hypot(2, 1.5, 2);
        // The world view: the whole globe, the Front pose
        expect(r.world.size).toEqual([360, 180]);
        expect(r.world.k).toBe(1);
        expect(r.world.framed).toEqual({ width: 360, height: 180 });
        close(r.world.pose.position, [0, 0, FRONT]);
        close(r.world.pose.target, [0, 0, 0]);
        // A narrower view: the globe whole, facing its centre, the camera nearer and straight above that centre
        close([r.zoomed.centre.lon, r.zoomed.centre.lat], [r.zoomed.plane.lon, r.zoomed.plane.lat], 6);
        expect(r.zoomed.size).toEqual([360, 180]);
        expect(r.zoomed.k).toBe(1);
        close([r.zoomed.framed.width, r.zoomed.framed.height], [r.zoomed.plane.width, r.zoomed.plane.height], 9);
        close(r.zoomed.pose.position.slice(0, 2), [0, 0]);
        expect(r.zoomed.pose.position[2]).toBeLessThan(FRONT - 0.5);
        close(r.zoomed.pose.target, [0, 0, 1]);
        expect(r.zoomed.clip).toEqual([-180, 180, -90, 90]);
        // 180° wide: the Front pose
        close(r.saved.pose.position, [0, 0, FRONT]);
        expect(r.saved.size).toEqual([360, 180]);
        // The narrow view framed nearer still
        expect(r.narrow.pose.position[2]).toBeLessThan(r.zoomed.pose.position[2]);
        // Back on the plane after +: centred on what the globe showed in the middle, as wide (to a cell each side)
        const m = r.middle;
        const e = r.back;
        expect(Math.abs((e.lonMin + e.lonMax) / 2 - (m.west + m.east) / 2)).toBeLessThanOrEqual(0.5);
        expect(Math.abs((e.latMin + e.latMax) / 2 - (m.south + m.north) / 2)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(e.lonMax - e.lonMin - (m.east - m.west))).toBeLessThanOrEqual(1);
        expect(m.east - m.west).toBeLessThan(20);
        expect(r.untouched).toBe(true);
    });

    test("the Lighting Mode (Kaveh 2026-11-16): From Camera by default on both projections, the scene light turning with the camera; Sun from the data viewport centre's sky", async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const THREE = await import('three');
            const { towardsLight } = await import('./src/app/App.js');
            const dem = APP.terrainDem();
            const az = dem.settings.lightAzimuth;
            const el = dem.settings.lightElevation;
            const shaders = () =>
                [dem.planeMaterial, dem._atlasMaterial, dem.sphereMaterial]
                    .filter(Boolean)
                    .map((m) => m.uniforms.uLightFromCamera.value);
            /** The scene's light against the camera's own (the camera drawn with: its frame is the scene's) */
            const offCamera = () => {
                const expected = towardsLight(az, el, new THREE.Vector3()).applyQuaternion(APP.camera.quaternion);
                return APP.sunLight.position.distanceTo(expected);
            };
            const out = { mode: dem.settings.lightingMode, shaders: shaders() };
            await G.frames();
            out.globe = offCamera();
            // The camera turned (the mouse's job): the light with it
            APP.userCamera.position.set(3, 1, 0);
            APP.userCamera.lookAt(0, 0, 0);
            APP.controls.update();
            await G.frames();
            out.turned = offCamera();
            out.turnedLight = APP.sunLight.position.toArray();
            // Sun: the data viewport centre's sky (the globe's Sun), the shaders on their own frame
            dem.setLightingMode('sun');
            await G.frames();
            out.sun = {
                shaders: shaders(),
                off: APP.sunLight.position.distanceTo(G.g.sun(az, el)),
            };
            dem.setLightingMode('camera');
            // On the plane From Camera too
            APP.setProjection('planar');
            await G.frames();
            out.plane = { same: APP.camera === APP.userCamera, off: offCamera(), shaders: shaders() };
            return out;
        });
        expect(r.mode).toBe('camera');
        expect(r.shaders.every((v) => v === 1)).toBe(true);
        expect(r.globe).toBeLessThan(1e-6);
        expect(r.turned).toBeLessThan(1e-6);
        expect(r.sun.shaders.every((v) => v === 0)).toBe(true);
        expect(r.sun.off).toBeLessThan(1e-6);
        expect(r.plane.same).toBe(true);
        expect(r.plane.off).toBeLessThan(1e-6);
        expect(r.plane.shaders.every((v) => v === 1)).toBe(true);
    });

    test("the user's switch (Projection dropdown, Kaveh 2026-11-16, 'like a Front one'): from the plane's whole world the camera goes to the Front pose facing the data viewport centre, back to Planar to its plane pose; a view switched by code keeps its camera", async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const THREE = await import('three');
            const pick = async (label) => {
                const select = APP.controlPanel.controls.get('Projection').element;
                select.value = label;
                select.dispatchEvent(new Event('change', { bubbles: true }));
                // Its camera flight (400 ms) ends when the orbit is given back: waited for, not a fixed time (a busy
                // machine drew no frame for 1.2 s once, the 900 ms wait read the camera on its way; Kaveh 2026-11-22,
                // "Fix the four new issues")
                const start = performance.now();
                while (!APP.controls.enabled && performance.now() - start < 15000) await G.sleep(20);
                await G.sleep(200);
            };
            APP.setProjection('planar');
            // The plane's whole world: the user's switch takes the Front pose (a narrower plane view is framed nearer:
            // Kaveh 2026-11-23, "Frame it, globe stays whole")
            APP.viewportManager.setViewportFromGeo(-180, 180, -90, 90);
            APP.viewportManager.recreateTexture();
            APP.clippingManager.setPlanarClippingToViewport();
            // A pose on the plane
            const cam = APP.userCamera;
            cam.position.set(1.2, 1.4, 2.1);
            cam.up.set(0, 1, 0);
            APP.controls.target.set(0.1, 0, -0.2);
            cam.lookAt(APP.controls.target);
            APP.controls.update();
            APP.syncCamera();
            const plane = G.pose();
            await pick('Spherical');
            const centre = new THREE.Vector3(...G.centre()).project(cam);
            const front = { pose: G.pose(), centre: [centre.x, centre.y] };
            await pick('Planar');
            const back = G.pose();
            // Switched by code (a file, a recipe, a test): the camera stays
            APP.setProjection('spherical');
            await G.sleep(500);
            return { plane, front, back, coded: G.pose() };
        });
        close(r.front.pose.position, [0, 0, Math.hypot(2, 1.5, 2)]);
        close(r.front.pose.target, [0, 0, 0]);
        close(r.front.pose.up, [0, 1, 0]);
        // The data viewport centre in the middle of the screen
        close(r.front.centre, [0, 0], 3);
        close(r.back.position, r.plane.position);
        close(r.back.target, r.plane.target);
        close(r.back.up, r.plane.up);
        expect(r.coded).toEqual(r.back);
    });

    test('the grid stays where the user put it: the arrows turn the globe under it, + and − move the camera, never the grid', async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const THREE = await import('three');
            // A corner of the grid: where the scene draws it (in the user's frame, under the globe's turn undone, seen
            // by the camera drawn with) and where the user's camera sees the grid's own corner
            const off = () => {
                APP.scene.updateMatrixWorld();
                const drawn = new THREE.Vector3(1, 0, 1).applyMatrix4(APP.userRoot.matrixWorld).project(APP.camera);
                const own = new THREE.Vector3(1, 0, 1).project(APP.userCamera);
                return Math.hypot(drawn.x - own.x, drawn.y - own.y);
            };
            const out = { start: off() };
            const distance = APP.userCamera.position.length();
            await G.turn(['ArrowLeft', 'ArrowUp'], 5, 4);
            G.vm.keys['+'] = true;
            await G.frames(20);
            G.vm.keys['+'] = false;
            await G.frames(3);
            out.moved = { off: off(), closer: APP.userCamera.position.length() < distance - 0.1, turned: G.g.state() };
            APP.setProjection('planar');
            out.plane = {
                same: APP.camera === APP.userCamera,
                identity: APP.userRoot.matrix.equals(new THREE.Matrix4()),
                off: off(),
            };
            return out;
        });
        expect(r.start).toBeLessThan(1e-9);
        expect(r.moved.closer).toBe(true);
        expect(r.moved.off).toBeLessThan(1e-9);
        expect(r.plane).toEqual({ same: true, identity: true, off: 0 });
    });

    test('a box across 180° (a state saved before 2026-11-23) clips the terrain and the volumes on the globe; back on the plane the view takes it, shifted to fit; an untouched return brings its centre back, the globe whole ("Frame it, globe stays whole")', async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const vm = APP.viewportManager;
            // As a file saved on the globe brings it back (moved there: the plane takes it)
            G.g.setState({ lon: 179, lat: 0, width: 60, height: 60 });
            APP.clippingManager.setGlobeClippingToViewport(G.g.box());
            await G.sleep(100);
            const volume = APP.volumeRenderer._datasetSlots.get(bundledId('uup07'));
            const globe = { clip: G.box(), dem: G.globeClip(), volume: [...volume.clipValues] };
            APP.setProjection('planar');
            await G.sleep(300);
            const plane = { edges: vm.getViewEdges(), clip: G.box() };
            APP.setProjection('spherical');
            await G.sleep(300);
            const back = { state: G.g.state(), clip: G.box() };
            return { globe, plane, back };
        });
        close(r.globe.clip, [149, -151, -30, 30]);
        // West past east: the shaders keep what lies outside [east, west]
        close(r.globe.dem, [149 / 360 + 0.5, 1 / 3, 0, -151 / 360 + 0.5, 2 / 3, 1]);
        expect(r.globe.volume[0]).toBeGreaterThan(r.globe.volume[3]);
        // The plane's view cannot cross 180°: 120°E to 180°, the clipping its edges
        const e = r.plane.edges;
        close([e.lonMin, e.lonMax, e.latMin, e.latMax], [120, 180, -30, 30]);
        close(r.plane.clip, [e.lonMin, e.lonMax, e.latMin, e.latMax]);
        expect(r.back.state).toEqual({ lon: 179, lat: 0, width: 360, height: 180, heading: 0 });
        expect(r.back.clip).toEqual([-180, 180, -90, 90]);
    });

    test("Go to layer on the globe (Kaveh 2026-11-23, 'Frame it, globe stays whole'): the globe turns to face the layer, whole, and the camera flies in to frame it; nothing cut; a project file keeps its centre; Reset Clipping gives back the whole globe", async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const { NavigationHelpers } = await import('./src/app/NavigationHelpers.js');
            const { applyView } = await import('./src/app/Prism.js');
            new NavigationHelpers(APP).navigateToGeoBounds(0, 40, 30, 46);
            await G.landed();
            const went = { state: G.g.state(), framed: { ...G.g.framed }, clip: G.box(), pose: G.pose() };
            const view = APP.projectManager._onSerializeView();
            // Moved away, then the file's view back
            await G.turn(['ArrowLeft'], 2, 40);
            applyView(APP, view);
            await G.sleep(200);
            const restored = { state: G.g.state(), clip: G.box() };
            // Slider edits, then Reset Clipping: the data viewport's box, the whole globe
            APP.clippingManager.setBox({ west: 5, east: 10, south: 35, north: 40 });
            const reset = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Reset Clipping');
            reset.click();
            await G.sleep(100);
            return { went, saved: view.globe, restored, reset: G.box() };
        });
        expect(r.went.state).toEqual({ lon: 20, lat: 38, width: 360, height: 180, heading: 0 });
        // The layer with the plane's margin: half again each way
        expect(r.went.framed).toEqual({ width: 60, height: 24 });
        expect(r.went.clip).toEqual([-180, 180, -90, 90]);
        // Straight above its centre, nearer than the Front pose
        close(r.went.pose.position.slice(0, 2), [0, 0]);
        expect(r.went.pose.position[2]).toBeGreaterThan(1);
        expect(r.went.pose.position[2]).toBeLessThan(Math.hypot(2, 1.5, 2) - 0.5);
        close(r.went.pose.target, [0, 0, 1]);
        expect(r.saved).toEqual(r.went.state);
        expect(r.restored.state).toEqual(r.went.state);
        expect(r.restored.clip).toEqual([-180, 180, -90, 90]);
        expect(r.reset).toEqual([-180, 180, -90, 90]);
    });

    test("a regional plane view under a whole-world clipping box (an example's): the globe faces that view, whole, nothing cut (Kaveh 2026-11-23, 'Frame it, globe stays whole'); turned, still nothing cut; an untouched return leaves the plane's view, its clipping its edges", async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const vm = APP.viewportManager;
            const regional = async () => {
                APP.setProjection('planar');
                await G.sleep(200);
                vm.setViewportFromGeo(0, 40, 28, 48);
                vm.recreateTexture();
                APP.clippingManager.setBox({ west: -180, east: 180, south: -90, north: 90 });
                return vm.getEffectiveLatLonRange();
            };
            const range = await regional();
            APP.setProjection('spherical');
            await G.sleep(200);
            const entered = { state: G.g.state(), framed: { ...G.g.framed }, clip: G.box() };
            await G.turn(['ArrowRight'], 3, 0.5);
            const turned = G.box();
            // Untouched this time: back on the plane, its own view
            const range2 = await regional();
            APP.setProjection('spherical');
            await G.sleep(200);
            APP.setProjection('planar');
            await G.sleep(200);
            const edges = vm.getViewEdges();
            return { range, entered, turned, range2, back: vm.getEffectiveLatLonRange(), clip: G.box(), edges };
        });
        // Facing the view's centre, the globe whole, the view framed, nothing cut
        const s = r.entered.state;
        expect(s.heading).toBe(0);
        expect([s.width, s.height]).toEqual([360, 180]);
        expect(Math.abs(s.lon - (r.range.lonMin + r.range.lonMax) / 2)).toBeLessThan(0.5);
        expect(r.entered.framed.width).toBeLessThan(60);
        expect(r.entered.clip).toEqual([-180, 180, -90, 90]);
        expect(r.turned).toEqual([-180, 180, -90, 90]);
        // Untouched: the plane's own view, the clipping its edges
        expect(r.back).toEqual(r.range2);
        const e = r.edges;
        close(r.clip, [e.lonMin, e.lonMax, e.latMin, e.latMax]);
    });

    test("mouse drags on the globe: the Orbit Mode's, in Auto-Center (Kaveh 2026-11-15): sideways about the vertical through the orbit's target ('Globe turns, camera stays'), the camera's right level, reversed upside down as Blender; its pivot in the volume under the pointer, in the user's frame; back on the plane north up", async ({
        prismPage: page,
    }) => {
        // The splash gone, a point of the 3-D view no panel covers
        await page.waitForFunction(() => !document.querySelector('.prism-splash'), null, { timeout: 120000 });
        // Auto-Center picked in View > Orbit Mode (Data Centre from the start since 2026-11-28)
        await page.evaluate(() => {
            const select = APP.controlPanel.controls.get('Orbit Mode').element;
            select.value = 'Auto-Center';
            select.dispatchEvent(new Event('change'));
        });
        const spot = await page.evaluate(() => {
            const canvas = APP.renderer.domElement;
            const rect = canvas.getBoundingClientRect();
            let x = rect.left + rect.width / 2;
            let y = rect.top + rect.height / 2;
            for (const [fx, fy] of [
                [0.5, 0.5],
                [0.5, 0.35],
                [0.45, 0.3],
                [0.55, 0.4],
                [0.5, 0.25],
            ]) {
                const px = rect.left + rect.width * fx;
                const py = rect.top + rect.height * fy;
                if (document.elementFromPoint(px, py) === canvas) {
                    x = px;
                    y = py;
                    break;
                }
            }
            return {
                mode: APP.controlPanel.controls.get('Orbit Mode').element.value,
                focus: APP.controls.focusMode,
                onCanvas: document.elementFromPoint(x, y) === canvas,
                x,
                y,
            };
        });
        /** A drag to the right: the camera's turn about the vertical (radians), its height's change, its right's tilt */
        const drag = async () => {
            const before = await page.evaluate(() => APP.userCamera.position.toArray());
            await page.mouse.move(spot.x, spot.y);
            await page.mouse.down();
            for (let i = 1; i <= 10; i++) await page.mouse.move(spot.x + i * 12, spot.y);
            await page.mouse.up();
            await page.waitForTimeout(300);
            return page.evaluate(async (b) => {
                const THREE = await import('three');
                const cam = APP.userCamera;
                const p = cam.position;
                const turned = Math.atan2(p.x, p.z) - Math.atan2(b[0], b[2]);
                return {
                    turned: Math.atan2(Math.sin(turned), Math.cos(turned)),
                    height: p.y - b[1],
                    level: new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion).y,
                    upY: new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion).y,
                };
            }, before);
        };
        /** The camera at `position` looking at the grid's centre (the whole globe's), its up `up` */
        const place = (position, up) =>
            page.evaluate(
                ({ position, up }) => {
                    const cam = APP.userCamera;
                    cam.position.set(...position);
                    cam.up.set(...up);
                    APP.controls.target.set(0, 0, 0);
                    cam.lookAt(0, 0, 0);
                    APP.controls.update();
                    APP.controls.syncFromCamera();
                    APP.syncCamera();
                },
                { position, up }
            );
        // The turn alone: no pivot for the drags (the pivot is read below)
        await page.evaluate(() => {
            const orbit = APP.controls;
            G.findPivot = orbit.findPivot;
            orbit.findPivot = () => {
                orbit._convActive = false;
                return null;
            };
        });
        // High over the centre, 60° up, upright
        await place([0, 3 * Math.sin(Math.PI / 3), 3 * Math.cos(Math.PI / 3)], [0, 1, 0]);
        const upright = await drag();
        // The same place upside down (as after a drag over the top)
        await place([0, 3 * Math.sin(Math.PI / 3), 3 * Math.cos(Math.PI / 3)], [0, -1, 0]);
        const upsideDown = await drag();
        const r = await page.evaluate(async () => {
            const THREE = await import('three');
            const orbit = APP.controls;
            orbit.findPivot = G.findPivot;
            // The pivot: the first volume voxel under the pointer, on the globe as on the plane, looking at the globe
            // centred on the grid
            const cam = APP.userCamera;
            cam.position.set(0, 2, 3);
            cam.up.set(0, 1, 0);
            orbit.target.set(0, 0, 0);
            cam.lookAt(0, 0, 0);
            orbit.update();
            orbit.syncFromCamera();
            APP.syncCamera();
            const uniforms = APP.layers.get(bundledId('uup07')).slot.materialSpherical.uniforms;
            const shell = [uniforms.innerRadius.value, uniforms.outerRadius.value];
            let pivot = null;
            for (const [x, y] of [
                [0, 0],
                [0.1, 0.1],
                [-0.1, 0.1],
                [0.1, -0.1],
                [-0.1, -0.1],
                [0.2, 0],
                [-0.2, 0],
                [0, 0.2],
                [0, -0.2],
            ]) {
                orbit.findPivot(cam, new THREE.Vector2(x, y));
                if (!orbit._convActive) continue;
                // In the user's frame: seen by the user's camera under the pointer, inside the shell once back in the
                // globe's frame
                const point = orbit._convEnd.clone();
                const seen = point.clone().project(cam);
                pivot = {
                    radius: APP.globeCamera.toGlobe(point.clone()).length(),
                    off: Math.hypot(seen.x - x, seen.y - y),
                    distance: Math.abs(orbit._convCamVoxelDist - cam.position.distanceTo(point)),
                };
                break;
            }
            orbit._convActive = false;
            APP.setProjection('planar');
            await new Promise((done) => setTimeout(done, 200));
            const plane = {
                focus: APP.controls.focusMode,
                up: APP.userCamera.up.toArray(),
                level: new THREE.Vector3(1, 0, 0).applyQuaternion(APP.userCamera.quaternion).y,
            };
            return { shell, pivot, plane };
        });
        expect(spot).toMatchObject({ mode: 'Auto-Center', focus: 'auto-center', onCanvas: true });
        // Round the vertical through the centre, its height kept, its right level
        expect(Math.abs(upright.turned)).toBeGreaterThan(0.1);
        expect(Math.abs(upright.height)).toBeLessThan(1e-6);
        expect(Math.abs(upright.level)).toBeLessThan(1e-6);
        // Upside down the same drag turns it the other way: the globe still follows the mouse
        expect(upsideDown.upY).toBeLessThan(0);
        expect(Math.sign(upsideDown.turned)).toBe(-Math.sign(upright.turned));
        expect(Math.abs(upsideDown.turned)).toBeGreaterThan(0.1);
        expect(Math.abs(upsideDown.height)).toBeLessThan(1e-6);
        expect(Math.abs(upsideDown.level)).toBeLessThan(1e-6);
        // A voxel of the shell, under the pointer
        expect(r.pivot).not.toBeNull();
        expect(r.pivot.radius).toBeGreaterThanOrEqual(r.shell[0] - 1e-6);
        expect(r.pivot.radius).toBeLessThanOrEqual(r.shell[1] + 1e-6);
        expect(r.pivot.off).toBeLessThan(0.05);
        expect(r.pivot.distance).toBeLessThan(1e-9);
        // Back on the plane: the same orbit, north up, level
        expect(r.plane.focus).toBe('auto-center');
        expect(r.plane.up).toEqual([0, 1, 0]);
        expect(Math.abs(r.plane.level)).toBeLessThan(1e-6);
    });
});
