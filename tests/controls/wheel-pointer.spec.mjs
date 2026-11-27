/**
 * Test: the wheel by what the pointer is over (Kaveh 2026-11-27: "If the mouse pointer is over the data viewport mesh,
 * the mouse wheel should zoom in or out the loaded data levels until the maximum and only then, start to zoom the mesh
 * itself with the camera. When the mouse pointer is hovering nothing in the scene, then we should only zoom out with
 * the camera away from the center of the data viewport's mesh. This behavior should happen on both planar and
 * spherical projections"; his choices "Towards the pointer", "Camera towards the centre", on the globe "Camera towards
 * the pointer", "Shift + wheel: camera only"). The plane: over the map its data viewport zooms about the place under
 * the pointer (it stays under it), the camera still, the planar clipping following; past its smallest view the camera
 * goes on towards that place, a fifth of the distance a notch, and the wheel out takes it back first, then the view
 * grows; over nothing the camera alone along the line from the data viewport's centre, the view as it is; Shift + wheel
 * the camera alone towards the pointer. The globe: the camera towards the place under the pointer, the globe unturned;
 * over nothing along the line from its data viewport's centre, out no farther than the whole globe.
 */
/* global G */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { startupOver } from '../helpers/app-helpers.mjs';

test.setTimeout(180000);

/** In the page (window.G): frames, the plane's view and start camera, wheel notches at a point, the ground there */
const HELPERS = () => {
    const vm = APP.viewportManager;
    const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
    const canvas = () => APP.renderer.domElement;
    window.G = {
        sleep,
        frames(n = 3) {
            return new Promise((done) => {
                const step = () => (--n <= 0 ? done() : requestAnimationFrame(step));
                requestAnimationFrame(step);
            });
        },
        view(lonMin, lonMax, latMin, latMax) {
            vm.setViewportFromGeo(lonMin, lonMax, latMin, latMax);
            vm.recreateTexture();
        },
        startPose() {
            const c = APP.controls;
            c.target.set(0, 0, 0);
            c.object.position.set(2, 1.5, 2);
            c.object.up.set(0, 1, 0);
            c.object.lookAt(c.target);
            c.syncFromCamera?.();
            c.update();
            APP.syncCamera();
        },
        /** A point of the 3-D view: its share of the canvas's width and height, client pixels */
        at(u, v) {
            const r = canvas().getBoundingClientRect();
            return { x: r.left + r.width * u, y: r.top + r.height * v };
        },
        /** Wheel notches at a point (negative: in), as a mouse sends them */
        wheel(p, notches, shiftKey = false) {
            for (let i = 0; i < Math.abs(notches); i++) {
                canvas().dispatchEvent(
                    new WheelEvent('wheel', {
                        deltaY: Math.sign(notches) * 100,
                        clientX: p.x,
                        clientY: p.y,
                        shiftKey,
                        bubbles: true,
                        cancelable: true,
                    })
                );
            }
        },
        /** The ground under a point: its place and the camera's distance to it (the user's frame) */
        under(p) {
            const g = APP.globeCamera.groundAt(p.x, p.y);
            return g ? { lon: g.lon, lat: g.lat, distance: g.distance } : null;
        },
        camera: () => APP.userCamera.position.toArray(),
        width: () => vm.planeView().width,
        /** Until a camera flight has landed (the orbit given back), at most 15 s */
        async landed() {
            const t = performance.now();
            while (!APP.controls.enabled && performance.now() - t < 15000) await sleep(20);
            await G.frames(3);
        },
    };
};

const apart = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));

test('the plane: over the map the view zooms about the place under the pointer, then the camera goes on and comes back first; over nothing the camera alone from the centre; Shift the camera alone', async ({
    prismPage: page,
}) => {
    // The start-up's own view applied first (Prism.js applyView), never over the test's
    await startupOver(page);
    await page.evaluate(HELPERS);
    const r = await page.evaluate(async () => {
        G.startPose();
        G.view(-10, 30, 20, 50);
        await G.frames(3);
        await G.sleep(1500);
        const p = G.at(0.62, 0.55);
        const out = { width0: G.width(), camera0: G.camera(), under0: G.under(p) };

        // Three notches in over the map: the view narrows about the place under the pointer, the camera still
        G.wheel(p, -3);
        await G.frames(2);
        await G.sleep(500);
        const vm = APP.viewportManager;
        const edges = vm.getViewEdges();
        out.in3 = {
            width: G.width(),
            camera: G.camera(),
            under: G.under(p),
            clipping: [APP.clipping.west, APP.clipping.east, APP.clipping.south, APP.clipping.north],
            edges: [edges.lonMin, edges.lonMax, edges.latMin, edges.latMax],
        };

        // Down to the smallest view; then the camera goes on towards the place, a fifth of its distance a notch
        for (let i = 0; i < 40 && !vm.atZoomMax(); i++) G.wheel(p, -1);
        await G.frames(2);
        await G.sleep(500);
        out.smallest = { width: G.width(), camera: G.camera(), under: G.under(p) };
        G.wheel(p, -3);
        await G.frames(2);
        out.on3 = { width: G.width(), camera: G.camera(), under: G.under(p) };
        // Out: the camera back the way it came first, the view as it is; then the view grows
        G.wheel(p, 3);
        await G.frames(2);
        out.back3 = { width: G.width(), camera: G.camera() };
        G.wheel(p, 2);
        await G.frames(2);
        out.grow2 = { width: G.width(), camera: G.camera() };

        // Over nothing (a corner of the view, past the map): the camera alone along the line from the centre
        const corner = G.at(0.01, 0.02);
        out.nothing = G.under(corner);
        out.fromCentre0 = Math.hypot(...G.camera());
        const widthBefore = G.width();
        G.wheel(corner, 2);
        await G.frames(2);
        out.nothingOut = { width: G.width(), widthBefore, fromCentre: Math.hypot(...G.camera()) };
        G.wheel(corner, -2);
        await G.frames(2);
        out.nothingIn = { fromCentre: Math.hypot(...G.camera()) };

        // Shift: the camera alone towards the pointer, the view as it is
        await G.sleep(500);
        const s0 = { width: G.width(), under: G.under(p) };
        G.wheel(p, -2, true);
        await G.frames(2);
        out.shift = { before: s0, width: G.width(), under: G.under(p) };
        out.errors = window.prismConsole?.lines.filter((l) => l.level === 'error').map((l) => l.text) ?? [];
        return out;
    });
    // Over the map: the view 0.8 as wide a notch, the camera still, the place under the pointer kept (relief and finer
    // tiles move it a hair), the planar clipping on the view
    expect(r.width0).toBe(40);
    expect(r.in3.width).toBeCloseTo(40 * 0.8 ** 3, 6);
    expect(apart(r.in3.camera, r.camera0)).toBeLessThan(1e-12);
    expect(Math.abs(r.in3.under.lon - r.under0.lon)).toBeLessThan(0.01 * r.in3.width);
    expect(Math.abs(r.in3.under.lat - r.under0.lat)).toBeLessThan(0.01 * r.in3.width);
    expect(r.in3.clipping).toEqual(r.in3.edges);
    // The smallest view reached, then the camera on towards the place: 0.8 of its distance a notch
    expect(r.smallest.width).toBe(4);
    expect(r.on3.width).toBe(4);
    expect(r.on3.under.distance / r.smallest.under.distance).toBeCloseTo(0.8 ** 3, 2);
    expect(Math.abs(r.on3.under.lon - r.smallest.under.lon)).toBeLessThan(0.01 * 4);
    // Back the way it came, then the view grows, the camera still
    expect(r.back3.width).toBe(4);
    // (finer tiles coming under the pointer may move the place it heads for a hair)
    expect(apart(r.back3.camera, r.smallest.camera)).toBeLessThan(1e-3 * apart(r.on3.camera, r.smallest.camera));
    expect(r.grow2.width).toBeCloseTo(4 / 0.8 ** 2, 6);
    expect(apart(r.grow2.camera, r.back3.camera)).toBeLessThan(1e-12);
    // Over nothing: no ground there; the camera alone away from the centre and back, the view as it was
    expect(r.nothing).toBeNull();
    expect(r.nothingOut.width).toBe(r.nothingOut.widthBefore);
    expect(r.nothingOut.fromCentre).toBeGreaterThan(r.fromCentre0 * 1.3);
    expect(r.nothingIn.fromCentre).toBeCloseTo(r.fromCentre0, 3);
    // Shift: the view as it was, the camera 0.8 of its distance a notch towards the place
    expect(r.shift.width).toBe(r.shift.before.width);
    expect(r.shift.under.distance / r.shift.before.under.distance).toBeCloseTo(0.64, 2);
    expect(r.errors).toEqual([]);
});

test('the globe: the camera towards the place under the pointer, the globe unturned; over nothing along the line from its centre, out no farther than the whole globe', async ({
    prismPage: page,
}) => {
    await startupOver(page);
    await page.evaluate(HELPERS);
    const r = await page.evaluate(async () => {
        G.view(-180, 180, -90, 90);
        APP.setProjection('spherical', { user: true });
        await G.landed();
        await G.sleep(800);
        const g = APP.viewportManager.globe;
        const p = G.at(0.58, 0.42);
        const out = { under0: G.under(p), centre0: g.centre(), k: APP.globeCamera.growth() };
        G.wheel(p, -4);
        await G.frames(2);
        await G.sleep(500);
        out.in4 = { under: G.under(p), centre: g.centre() };
        // Backed out: no farther than the whole globe
        G.wheel(p, 30);
        await G.frames(2);
        out.farthest = Math.hypot(...G.camera());
        // The Front pose again, then over nothing (a corner past the globe)
        const c = APP.controls;
        c.target.set(0, 0, 0);
        c.object.position.set(0, 0, Math.hypot(2, 1.5, 2) * out.k);
        c.object.up.set(0, 1, 0);
        c.object.lookAt(c.target);
        c.syncFromCamera?.();
        c.update();
        APP.syncCamera();
        await G.frames(2);
        const corner = G.at(0.01, 0.02);
        out.nothing = G.under(corner);
        G.wheel(corner, 5);
        await G.frames(2);
        out.stillFarthest = Math.hypot(...G.camera());
        const toCentre = () => {
            // The data viewport's centre faces the front at (0, 0, 1) on the unit globe (GlobeViewport.matrix)
            const c = G.camera();
            return Math.hypot(c[0], c[1], c[2] - 1);
        };
        out.toCentre0 = toCentre();
        G.wheel(corner, -2);
        await G.frames(2);
        out.toCentre2 = toCentre();
        out.errors = window.prismConsole?.lines.filter((l) => l.level === 'error').map((l) => l.text) ?? [];
        return out;
    });
    // Towards the place: 0.8 of the distance a notch, the place kept under the pointer, the globe unturned
    expect(r.in4.under.distance / r.under0.distance).toBeCloseTo(0.8 ** 4, 2);
    const drift = Math.hypot(r.in4.under.lon - r.under0.lon, r.in4.under.lat - r.under0.lat);
    expect(drift).toBeLessThan(0.5);
    expect(r.in4.centre.lon).toBeCloseTo(r.centre0.lon, 9);
    expect(r.in4.centre.lat).toBeCloseTo(r.centre0.lat, 9);
    // Out no farther than the whole globe (the Front pose's distance, FRONT_DISTANCE)
    expect(r.nothing).toBeNull();
    expect(r.farthest).toBeCloseTo(Math.hypot(2, 1.5, 2) * r.k, 6);
    expect(r.stillFarthest).toBeCloseTo(r.farthest, 9);
    // Over nothing, in: towards the data viewport's centre (on its ground, a hair over the unit globe)
    expect(r.toCentre2 / r.toCentre0).toBeGreaterThan(0.6);
    expect(r.toCentre2 / r.toCentre0).toBeLessThan(0.68);
    expect(r.errors).toEqual([]);
});
