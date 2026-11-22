/**
 * Test: the globe's data viewport in the app (Kaveh 2026-11-14, his third globe inconsistency). On the globe the
 * arrows turn the globe under the camera as Blender's turntable (Kaveh 2026-11-15, "Like the mouse", "Globe turns,
 * camera stays"), over a pole ("Goes over the top"), the whole globe centred on the grid, the data viewport's centre
 * facing the front (Kaveh 2026-11-16, "like a Front one"); its label, the status bar and the Sun follow ("Everything lit
 * follows it"); + and − narrow and widen its box, the clipping, and the globe grows behind its centre under the camera
 * ("Box stays in front"), its relief kept at the plane's scale ("Globe grows, camera stays", "Like the plane"); the
 * user's switch takes the camera to the Front pose and back to its plane pose; the Lighting Mode
 * (Kaveh 2026-11-16): From Camera by default, the Sun on choice; the grid stays where it was; back on the plane the
 * view takes its box, shifted to fit across 180°, and an untouched return to the globe brings its centre and box back;
 * Go to layer moves it ("Moves the viewport"); a project file keeps it ("Save it"); Reset Clipping on the globe gives
 * back its box; mouse drags there are the Orbit Mode's, Auto-Center from the start, about the vertical through the
 * centre.
 */
/* global G, bundledId */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

/** In the page (window.G): hold the arrows for `turns` turns of the centre (`speed` cells of the plane's grid a
 * frame), + or − for `steps` frames; the camera the user moves; the centre in the user's frame; the box, its sliders,
 * the globe's clip; the terrain globe's sea level and relief */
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
            vm.moveSpeed = speed;
            await hold(keys, turns);
            vm.moveSpeed = 0.5;
        },
        /**
         * Hold + or − for `steps` frames that change the box, or until the whole globe: switched on for it (off on the
         * globe since Kaveh 2026-11-18, "just unfold the sphere towards the planar projection's plane shape"; their
         * rule stays tested)
         */
        async zoom(key, steps) {
            g.zoomKeys = true;
            await hold([key], steps, () => key === '-' && g.width >= 360 && g.height >= 180);
            g.zoomKeys = false;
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
                status: document.getElementById('status-position').textContent,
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

    test('+ and − narrow and widen the box around the centre: the clipping follows, the globe grows under the camera, its relief and sea level divided by the growth; − back to the whole globe', async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const pose = G.pose();
            const relief = G.relief();
            await G.zoom('+', 70);
            const narrow = {
                size: [G.g.width, G.g.height],
                box: G.g.box(),
                clip: G.box(),
                sliders: G.sliders(),
                globe: G.globeClip(),
                k: G.g.growth(),
                relief: G.relief(),
                pose: G.pose(),
                centre: G.centre(),
                near: [APP.camera.near, APP.userCamera.near],
                corners: [...document.querySelectorAll('.corner-label')].map((e) => e.textContent),
            };
            await G.zoom('-', 200);
            return {
                pose,
                relief,
                narrow,
                size: [G.g.width, G.g.height],
                clip: G.box(),
                globe: G.globeClip(),
                k: G.g.growth(),
                back: G.relief(),
                after: G.pose(),
            };
        });
        const b = r.narrow.box;
        // Square under 180° wide, as the plane's view
        const [width, height] = r.narrow.size;
        expect(height).toBe(width);
        close([b.west, b.east, b.south, b.north], [-width / 2, width / 2, -height / 2, height / 2]);
        close(r.narrow.clip, [b.west, b.east, b.south, b.north]);
        close(r.narrow.sliders, [b.west, b.east, b.south, b.north], 2);
        close(r.narrow.globe, [
            (b.west + 180) / 360,
            (b.south + 90) / 180,
            0,
            (b.east + 180) / 360,
            (b.north + 90) / 180,
            1,
        ]);
        // Grown k times, k = 2 / the box's width in radians: the camera where it was, its twin's near plane / k
        const k = r.narrow.k;
        expect(Math.abs(k - 2 / ((width * Math.PI) / 180))).toBeLessThan(1e-9);
        expect(k).toBeGreaterThan(2);
        expect(r.narrow.pose).toEqual(r.pose);
        expect(Math.abs(r.narrow.near[0] - r.narrow.near[1] / k)).toBeLessThan(1e-12);
        // The centre stays in front (Kaveh 2026-11-16, "Box stays in front")
        close(r.narrow.centre, [0, 0, 1]);
        // The relief and the sea level's lift at the plane's scale (Kaveh 2026-11-15, "Like the plane")
        expect(Math.abs(r.narrow.relief.up - r.relief.up / k)).toBeLessThan(1e-15);
        expect(Math.abs(r.narrow.relief.down - r.relief.down / k)).toBeLessThan(1e-15);
        expect(Math.abs(r.narrow.relief.radius - (1 + (r.relief.radius - 1) / k))).toBeLessThan(1e-12);
        // The south-west corner, facing the camera (the north ones lie past the grown globe's horizon from here)
        expect(r.narrow.corners[2]).toBe(`${Math.abs(b.south).toFixed(2)}°S, ${Math.abs(b.west).toFixed(2)}°W`);
        expect(r.size).toEqual([360, 180]);
        expect(r.k).toBe(1);
        expect(r.clip).toEqual([-180, 180, -90, 90]);
        expect(r.globe).toEqual([0, 0, 0, 1, 1, 1]);
        expect(r.back).toEqual(r.relief);
        expect(r.after).toEqual(r.pose);
    });

    test("one data viewport for both (Kaveh 2026-11-15): the globe takes the plane's view as drawn, width by height (2:1 at the world view, a saved view's own shape); its + is the plane's; back on the plane the view is the globe's box", async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const vm = APP.viewportManager;
            const cm = APP.clippingManager;
            const cell = (APP.DATA_EXTENTS.lonMax - APP.DATA_EXTENTS.lonMin) / APP.WORLD_SIZE.x;
            /** On the plane: a view, the clipping its edges (as the keys leave it), then on the globe */
            const handOver = async (setView) => {
                APP.setProjection('planar');
                setView();
                vm.recreateTexture();
                cm.setPlanarClippingToViewport();
                const plane = [vm._continuousSizeX * cell, vm._continuousSizeY * cell];
                APP.setProjection('spherical');
                await G.sleep(100);
                return { plane, globe: [G.g.width, G.g.height], box: G.g.box(), k: G.g.growth() };
            };
            const out = {};
            out.world = await handOver(() => vm.setViewportFromGeo(-180, 180, -90, 90));
            // + held on the plane: between whole cells
            out.zoomed = await handOver(() => {
                for (let i = 0; i < 45; i++) vm.zoomViewport(0.97);
            });
            // A saved view's own shape: 120° by 30°
            out.saved = await handOver(() => vm.setViewportToRange(-59.75, 59.75, 0.25, 29.75));
            // + on the globe, 10 frames: the plane's step, square at once (the plane's rule)
            const before = G.g.width;
            await G.zoom('+', 10);
            out.plus = { ratio: G.g.width / before, size: [G.g.width, G.g.height], box: G.g.box() };
            // Back on the plane: its view the globe's box, to the cell
            APP.setProjection('planar');
            await G.sleep(100);
            out.back = vm.getViewEdges();
            return out;
        });
        // The world view: the whole globe, 2:1, not grown
        expect(r.world.globe).toEqual([360, 180]);
        expect(r.world.box).toEqual({ west: -180, east: 180, south: -90, north: 90 });
        expect(r.world.k).toBe(1);
        // As the plane draws it, not its whole cells: grown from that width
        close(r.zoomed.globe, r.zoomed.plane, 9);
        expect(r.zoomed.globe[0] % 0.5).not.toBe(0);
        expect(Math.abs(r.zoomed.k - 2 / ((r.zoomed.plane[0] * Math.PI) / 180))).toBeLessThan(1e-9);
        // Its own shape
        close(r.saved.globe, [120, 30], 9);
        close(Object.values(r.saved.box), [-60, 60, 0, 30], 6);
        // Wider than 2 radians (about 115°): not grown
        expect(r.saved.k).toBe(1);
        // 10 frames of the plane's 0.97; its height the width
        expect(Math.abs(r.plus.ratio - 0.97 ** 10)).toBeLessThan(1e-9);
        expect(r.plus.size[1]).toBe(r.plus.size[0]);
        const b = r.plus.box;
        const e = r.back;
        for (const [plane, globe] of [
            [e.lonMin, b.west],
            [e.lonMax, b.east],
            [e.latMin, b.south],
            [e.latMax, b.north],
        ])
            expect(Math.abs(plane - globe)).toBeLessThanOrEqual(0.5);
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

    test("the user's switch (Projection dropdown, Kaveh 2026-11-16, 'like a Front one'): to the globe the camera goes to the Front pose facing the data viewport centre, back to Planar to its plane pose; a view switched by code keeps its camera", async ({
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

    test('the grid stays where the user put it: the keys turn and grow the globe under it, never it', async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const THREE = await import('three');
            // A corner of the grid: where the scene draws it (in the user's frame, under the globe's turn and growth
            // undone, seen by the camera drawn with) and where the user's camera sees the grid's own corner
            const off = () => {
                APP.scene.updateMatrixWorld();
                const drawn = new THREE.Vector3(1, 0, 1).applyMatrix4(APP.userRoot.matrixWorld).project(APP.camera);
                const own = new THREE.Vector3(1, 0, 1).project(APP.userCamera);
                return Math.hypot(drawn.x - own.x, drawn.y - own.y);
            };
            const out = { start: off() };
            await G.turn(['ArrowLeft', 'ArrowUp'], 5, 4);
            await G.zoom('+', 40);
            out.moved = { off: off(), k: G.g.growth(), turned: G.g.state() };
            APP.setProjection('planar');
            out.plane = {
                same: APP.camera === APP.userCamera,
                identity: APP.userRoot.matrix.equals(new THREE.Matrix4()),
                off: off(),
            };
            return out;
        });
        expect(r.start).toBeLessThan(1e-9);
        expect(r.moved.k).toBeGreaterThan(1);
        expect(r.moved.off).toBeLessThan(1e-9);
        expect(r.plane).toEqual({ same: true, identity: true, off: 0 });
    });

    test('a box across 180° clips the terrain and the volumes on the globe; back on the plane the view takes it, shifted to fit; an untouched return brings it back', async ({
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
        expect(r.back.state).toEqual({ lon: 179, lat: 0, width: 60, height: 60, heading: 0 });
        close(r.back.clip, [149, -151, -30, 30]);
    });

    test('Go to layer on the globe moves the data viewport; a project file keeps it; Reset Clipping gives back its box', async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const { NavigationHelpers } = await import('./src/app/NavigationHelpers.js');
            const { applyView } = await import('./src/app/Prism.js');
            new NavigationHelpers(APP).navigateToGeoBounds(0, 40, 30, 46);
            await G.sleep(100);
            const went = { state: G.g.state(), clip: G.box() };
            const view = APP.projectManager._onSerializeView();
            // Moved away, then the file's view back
            await G.turn(['ArrowLeft'], 2, 40);
            applyView(APP, view);
            await G.sleep(200);
            const restored = { state: G.g.state(), clip: G.box() };
            // Slider edits, then Reset Clipping: the data viewport's box
            APP.clippingManager.setBox({ west: 5, east: 10, south: 35, north: 40 });
            const reset = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Reset Clipping');
            reset.click();
            await G.sleep(100);
            return { went, saved: view.globe, restored, reset: G.box() };
        });
        expect(r.went.state).toEqual({ lon: 20, lat: 38, width: 60, height: 60, heading: 0 });
        close(r.went.clip, [-10, 50, 8, 68]);
        expect(r.saved).toEqual(r.went.state);
        expect(r.restored.state).toEqual(r.went.state);
        close(r.restored.clip, [-10, 50, 8, 68]);
        close(r.reset, [-10, 50, 8, 68]);
    });

    test("a regional plane view under a whole-world clipping box (an example's): the globe opens on that view, the clipping set to it (Kaveh 2026-11-16, 'What the plane shows'); turned, the clipping follows; an untouched return leaves the plane's view", async ({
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
            const entered = { state: G.g.state(), clip: G.box() };
            await G.turn(['ArrowRight'], 3, 0.5);
            const turned = G.box();
            // Untouched this time: back on the plane, its own view and clipping
            const range2 = await regional();
            APP.setProjection('spherical');
            await G.sleep(200);
            APP.setProjection('planar');
            await G.sleep(200);
            return { range, entered, turned, range2, back: vm.getEffectiveLatLonRange(), clip: G.box() };
        });
        // Centred on the view, its size, the clipping its box (cut from the start)
        const s = r.entered.state;
        expect(s.heading).toBe(0);
        expect(s.width).toBeLessThan(60);
        expect(Math.abs(s.lon - (r.range.lonMin + r.range.lonMax) / 2)).toBeLessThan(0.5);
        const box = [s.lon - s.width / 2, s.lon + s.width / 2, s.lat - s.height / 2, s.lat + s.height / 2];
        r.entered.clip.forEach((v, i) => expect(Math.abs(v - box[i])).toBeLessThan(1e-3));
        // Turned east: the clipping follows the box
        expect(r.turned[0]).toBeGreaterThan(r.entered.clip[0]);
        expect(r.turned[1] - r.turned[0]).toBeCloseTo(r.entered.clip[1] - r.entered.clip[0], 6);
        // Untouched: the plane's own view; the clipping the box it showed
        expect(r.back).toEqual(r.range2);
        r.clip.forEach((v, i) => expect(Math.abs(v - box[i])).toBeLessThan(1e-3));
    });

    test("mouse drags on the globe: the Orbit Mode's, Auto-Center from the start (Kaveh 2026-11-15): sideways about the vertical through the orbit's target ('Globe turns, camera stays'), the camera's right level, reversed upside down as Blender; its pivot in the volume under the pointer, in the user's frame; back on the plane north up", async ({
        prismPage: page,
    }) => {
        // The splash gone, a point of the 3-D view no panel covers
        await page.waitForFunction(() => !document.querySelector('.prism-splash'), null, { timeout: 120000 });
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
