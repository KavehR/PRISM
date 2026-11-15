/**
 * Test: the globe's data viewport in the app (Kaveh 2026-11-14, his third globe inconsistency). On the globe the
 * arrows turn the data viewport's centre and the camera with it as Blender's turntable (Kaveh 2026-11-15, "Like the
 * mouse"), over a pole ("Goes over the top"); its label, the status bar and the Sun follow ("Everything lit follows
 * it"); + and − narrow and widen its box, the clipping, and the camera closes in ("Camera closes in too"); back on
 * the plane the view takes its box, shifted to fit across 180°, and an untouched return to the globe brings its
 * centre and box back; Go to layer moves it ("Moves the viewport"); a project file keeps it ("Save it"); Reset
 * Clipping on the globe gives back its box; mouse drags there are the Orbit Mode's, Auto-Center from the start.
 */
/* global G, bundledId */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

/** In the page (window.G): hold the arrows for `turns` turns of the centre (`speed` cells of the plane's grid a
 * frame), + or − for `steps` frames; the camera's pose in the centre's frame; the box, its sliders, the globe's clip */
const HELPERS = () => {
    const vm = APP.viewportManager;
    const g = vm.globe;
    const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
    /**
     * Hold `keys` for `frames` frames that move the data viewport: released inside the frame of the last move (the
     * app's frame loop calls the globe's navigate, with the camera's screen axes), so a busy machine cannot add one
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
        async turn(keys, turns, speed) {
            vm.moveSpeed = speed;
            await hold(keys, turns);
            vm.moveSpeed = 0.5;
        },
        /** Hold + or − for `steps` frames that change the box, or until the whole globe */
        async zoom(key, steps) {
            await hold([key], steps, () => key === '-' && g.span >= 360);
        },
        /** The camera's position, target and up in the centre's frame */
        pose() {
            const inv = g.frame.clone().invert();
            const local = (v) => v.clone().applyQuaternion(inv).toArray();
            return {
                position: local(APP.camera.position),
                target: local(APP.controls.target),
                up: local(APP.camera.up),
            };
        },
        box: () => ['west', 'east', 'south', 'north'].map((k) => APP.clipping[k]),
        sliders: () =>
            ['West (°)', 'East (°)', 'South (°)', 'North (°)'].map((k) => Number(APP.controlPanel.values[k])),
        globeClip: () => [...APP.terrainDem().sphereMaterial.uniforms.clippingValues.value],
        height: () => APP.camera.position.length() - 1.005,
    };
};

// + 0: a rounded −0 reads 0
const close = (a, b, digits = 3) =>
    expect(a.map((v) => +v.toFixed(digits) + 0)).toEqual(b.map((v) => +v.toFixed(digits) + 0));

test.describe('Globe data viewport', () => {
    // On the globe, its data viewport north up on 0°E 0°N, the whole globe, the camera straight in front of it
    test.beforeEach(async ({ prismPage: page }) => {
        await page.evaluate(HELPERS);
        await page.evaluate(async () => {
            APP.setProjection('spherical');
            G.g.setCentre(0, 0);
            G.g.span = 360;
            APP.clippingManager.setGlobeClippingToViewport(G.g.box());
            APP.camera.position.set(0, 0, 3);
            APP.camera.up.set(0, 1, 0);
            APP.controls.target.set(0, 0, 0);
            APP.camera.lookAt(0, 0, 0);
            APP.controls.update();
            APP.controls.syncFromCamera?.();
            await G.sleep(300);
        });
    });

    test.afterEach(async ({ prismPage: page }) => {
        await page.evaluate(() => APP.setProjection('planar'));
    });

    test('the arrows turn the centre and the camera with it, over a pole; the label, the status bar and the Sun follow', async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const THREE = await import('three');
            const { CELL_DEG } = await import('./src/app/GlobeViewport.js');
            const before = G.pose();
            // 4 frames of 30° up: past the north pole
            await G.turn(['ArrowUp'], 4, 30 / CELL_DEG);
            const after = G.pose();
            const state = G.g.state();
            const dem = APP.terrainDem();
            const sun = G.g.sun(dem.settings.lightAzimuth, dem.settings.lightElevation).toArray();
            const label = document.querySelector('.center-label');
            const out = {
                before,
                after,
                state,
                worldUpY: APP.camera.up.y,
                label: label.textContent,
                status: document.getElementById('status-position').textContent,
                demSun: dem.sphereMaterial.uniforms.uSunDirection.value.toArray(),
                light: APP.sunLight.position.toArray(),
                sun,
            };
            // The right arrow upside down (Kaveh 2026-11-15, "Like the mouse"): about the polar axis the other way,
            // towards the screen's right (the west); the camera's pose in the centre's frame kept, its right level
            await G.turn(['ArrowRight'], 1, 10 / CELL_DEG);
            out.right = {
                state: G.g.state(),
                pose: G.pose(),
                level: new THREE.Vector3(1, 0, 0).applyQuaternion(APP.camera.quaternion).y,
                label: label.textContent,
            };
            // The terrain's Light Azimuth turns its Sun about the centre's zenith
            dem.setLightAzimuth(45);
            out.demSun45 = dem.sphereMaterial.uniforms.uSunDirection.value.toArray();
            out.sun45 = G.g.sun(45, dem.settings.lightElevation).toArray();
            dem.setLightAzimuth(315);
            return out;
        });
        close(r.after.position, r.before.position);
        close(r.after.target, r.before.target);
        close(r.after.up, r.before.up);
        // Over the top: longitude + 180° (180°E is 180°W), north at the bottom of the screen
        expect(Math.abs(r.state.lon)).toBe(180);
        expect(r.state).toMatchObject({ lat: 60 });
        expect(Math.abs(r.state.heading)).toBe(180);
        expect(r.worldUpY).toBeLessThan(0);
        expect(r.label).toMatch(/^60\.00°N, 180\.00°[EW]$/);
        expect(r.status).toMatch(/^180\.00°[EW], 60\.00°N$/);
        close(r.demSun, r.sun, 5);
        close(r.light, r.sun, 5);
        close([r.right.state.lon, r.right.state.lat], [170, 60]);
        expect(Math.abs(r.right.state.heading)).toBe(180);
        close(r.right.pose.position, r.before.position);
        close(r.right.pose.target, r.before.target);
        close(r.right.pose.up, r.before.up);
        expect(Math.abs(r.right.level)).toBeLessThan(1e-6);
        expect(r.right.label).toBe('60.00°N, 170.00°E');
        close(r.demSun45, r.sun45, 5);
    });

    test('+ and − narrow and widen the box around the centre: the clipping follows, the camera closes in; − back to the whole globe', async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const h0 = G.height();
            await G.zoom('+', 70);
            const narrow = {
                span: G.g.span,
                box: G.g.box(),
                clip: G.box(),
                sliders: G.sliders(),
                globe: G.globeClip(),
                h: G.height(),
                corners: [...document.querySelectorAll('.corner-label')].map((e) => e.textContent),
            };
            await G.zoom('-', 200);
            return { h0, narrow, span: G.g.span, clip: G.box(), globe: G.globeClip(), h: G.height() };
        });
        const b = r.narrow.box;
        const half = r.narrow.span / 2;
        close([b.west, b.east, b.south, b.north], [-half, half, -half, half]);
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
        expect(r.narrow.h).toBeLessThan(r.h0 * 0.8);
        expect(r.narrow.corners[0]).toBe(`${b.north.toFixed(2)}°N, ${Math.abs(b.west).toFixed(2)}°W`);
        expect(r.span).toBe(360);
        expect(r.clip).toEqual([-180, 180, -90, 90]);
        expect(r.globe).toEqual([0, 0, 0, 1, 1, 1]);
        expect(Math.abs(r.h - r.h0)).toBeLessThan(1e-6);
    });

    test('a box across 180° clips the terrain and the volumes on the globe; back on the plane the view takes it, shifted to fit; an untouched return brings it back', async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const vm = APP.viewportManager;
            // As a file saved on the globe brings it back (moved there: the plane takes it)
            G.g.setState({ lon: 179, lat: 0, span: 60 });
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
        expect(r.back.state).toEqual({ lon: 179, lat: 0, span: 60, heading: 0 });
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
        expect(r.went.state).toEqual({ lon: 20, lat: 38, span: 60, heading: 0 });
        close(r.went.clip, [-10, 50, 8, 68]);
        expect(r.saved).toEqual(r.went.state);
        expect(r.restored.state).toEqual(r.went.state);
        close(r.restored.clip, [-10, 50, 8, 68]);
        close(r.reset, [-10, 50, 8, 68]);
    });

    test("a regional plane view under a whole-world clipping box (an example's): the globe keeps the whole globe, its first keys cut nothing; an untouched return leaves the plane's view", async ({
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
        // Centred on the view, the whole globe as the clipping box
        expect(r.entered.state).toMatchObject({ span: 360, heading: 0 });
        expect(Math.abs(r.entered.state.lon - (r.range.lonMin + r.range.lonMax) / 2)).toBeLessThan(0.5);
        expect(r.entered.clip).toEqual([-180, 180, -90, 90]);
        expect(r.turned).toEqual([-180, 180, -90, 90]);
        expect(r.back).toEqual(r.range2);
        expect(r.clip).toEqual([-180, 180, -90, 90]);
    });

    test("mouse drags on the globe: the Orbit Mode's, Auto-Center from the start (Kaveh 2026-11-15): sideways about the polar axis, the camera's right level, reversed upside down as Blender; its pivot in the volume under the pointer; back on the plane north up", async ({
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
        /** A drag to the right: the camera's turn about the polar axis (radians), its height's change, its right's tilt */
        const drag = async () => {
            const before = await page.evaluate(() => APP.camera.position.toArray());
            await page.mouse.move(spot.x, spot.y);
            await page.mouse.down();
            for (let i = 1; i <= 10; i++) await page.mouse.move(spot.x + i * 12, spot.y);
            await page.mouse.up();
            await page.waitForTimeout(300);
            return page.evaluate(async (b) => {
                const THREE = await import('three');
                const p = APP.camera.position;
                const turned = Math.atan2(p.x, p.z) - Math.atan2(b[0], b[2]);
                return {
                    turned: Math.atan2(Math.sin(turned), Math.cos(turned)),
                    height: p.y - b[1],
                    level: new THREE.Vector3(1, 0, 0).applyQuaternion(APP.camera.quaternion).y,
                    upY: new THREE.Vector3(0, 1, 0).applyQuaternion(APP.camera.quaternion).y,
                };
            }, before);
        };
        // The turn alone: no pivot for the drags (the pivot is read below)
        await page.evaluate(() => {
            const orbit = APP.controls;
            G.findPivot = orbit.findPivot;
            orbit.findPivot = () => {
                orbit._convActive = false;
                return null;
            };
            // High over 60°N, looking at the globe's centre
            APP.camera.position.set(0, 3 * Math.sin(Math.PI / 3), 3 * Math.cos(Math.PI / 3));
            APP.camera.lookAt(0, 0, 0);
            orbit.update();
            orbit.syncFromCamera();
        });
        const upright = await drag();
        // Up the screen past the north pole: the camera upside down
        await page.evaluate(async () => {
            const { CELL_DEG } = await import('./src/app/GlobeViewport.js');
            await G.turn(['ArrowUp'], 2, 45 / CELL_DEG);
        });
        const upsideDown = await drag();
        const r = await page.evaluate(async () => {
            const THREE = await import('three');
            const orbit = APP.controls;
            orbit.findPivot = G.findPivot;
            // The pivot: the first volume voxel under the pointer, on the globe as on the plane
            APP.camera.position.set(0, 0, 3);
            APP.camera.up.set(0, 1, 0);
            orbit.target.set(0, 0, 0);
            APP.camera.lookAt(0, 0, 0);
            orbit.update();
            orbit.syncFromCamera();
            APP.camera.updateMatrixWorld();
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
                orbit.findPivot(APP.camera, new THREE.Vector2(x, y));
                if (!orbit._convActive) continue;
                const point = orbit._convEnd.clone();
                const seen = point.clone().project(APP.camera);
                pivot = { radius: point.length(), off: Math.hypot(seen.x - x, seen.y - y) };
                break;
            }
            orbit._convActive = false;
            APP.setProjection('planar');
            await new Promise((done) => setTimeout(done, 200));
            const plane = {
                focus: APP.controls.focusMode,
                up: APP.camera.up.toArray(),
                level: new THREE.Vector3(1, 0, 0).applyQuaternion(APP.camera.quaternion).y,
            };
            return { shell, pivot, plane };
        });
        expect(spot).toMatchObject({ mode: 'Auto-Center', focus: 'auto-center', onCanvas: true });
        // Round the polar axis, its height kept, its right level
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
        // Back on the plane: the same orbit, north up, level
        expect(r.plane.focus).toBe('auto-center');
        expect(r.plane.up).toEqual([0, 1, 0]);
        expect(Math.abs(r.plane.level)).toBeLessThan(1e-6);
    });
});
