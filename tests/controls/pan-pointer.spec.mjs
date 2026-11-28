/**
 * Test: the pan drag by what the pointer is over (Kaveh 2026-11-27: "when panning with right mouse button hovering
 * something, we should have the same behavior than for the mouse wheel ! In such case, you pan the data of the hovered
 * data viewport. If right-click is pressed while hovering nothing, then the simple camera pan occur, but the data stays
 * at the same position on the grid"). A right drag pressed over the data moves its data viewport, the place grabbed
 * staying under the pointer, the camera still (the plane: its view's centre, the planar clipping following; the globe:
 * turned, its heading kept, north at the bottom too); pressed over nothing, the camera pans and the data stays (in
 * Auto-Center; Data Centre, the start mode since 2026-11-28, turns the head there: data-centre.spec.mjs).
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { startupOver } from '../helpers/app-helpers.mjs';

test.setTimeout(180000);

/** The canvas's box (client pixels) */
const canvasBox = (page) =>
    page.evaluate(() => {
        const r = APP.renderer.domElement.getBoundingClientRect();
        return { left: r.left, top: r.top, width: r.width, height: r.height };
    });

/** What a point shows: the place under it, the data viewport's centre, the camera and its target */
const read = (page, p) =>
    page.evaluate(({ x, y }) => {
        const g = APP.globeCamera.groundAt(x, y);
        const globe = APP.currentProjection === 'spherical';
        const vm = APP.viewportManager;
        return {
            under: g ? { lon: g.lon, lat: g.lat } : null,
            centre: globe ? vm.globe.centre() : vm.getStableGeoCenter(),
            heading: globe ? vm.globe.heading() : 0,
            camera: APP.userCamera.position.toArray(),
            target: APP.controls.target.toArray(),
            clipping: [APP.clipping.west, APP.clipping.east, APP.clipping.south, APP.clipping.north],
            edges: globe ? null : Object.values(vm.getViewEdges()),
        };
    }, p);

/** A right-button drag from a to b, in steps, as a mouse makes it */
async function rightDrag(page, a, b, steps = 12) {
    await page.mouse.move(a.x, a.y);
    await page.mouse.down({ button: 'right' });
    for (let i = 1; i <= steps; i++) {
        await page.mouse.move(a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps);
    }
    await page.mouse.up({ button: 'right' });
    await page.waitForTimeout(300);
}

const apart = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));

/** View > Orbit Mode set to Auto-Center, as the user sets it */
const autoCenter = (page) =>
    page.evaluate(() => {
        const select = APP.controlPanel.controls.get('Orbit Mode').element;
        select.value = 'Auto-Center';
        select.dispatchEvent(new Event('change', { bubbles: true }));
    });

test('the plane: a right drag over the map moves the data, the place grabbed under the pointer, the camera still; over nothing the camera pans, the data stays', async ({
    prismPage: page,
}) => {
    // The start-up's own view applied first (Prism.js applyView), never over the test's
    await startupOver(page);
    await autoCenter(page);
    await page.evaluate(async () => {
        const vm = APP.viewportManager;
        vm.setViewportFromGeo(-10, 30, 20, 50);
        vm.recreateTexture();
        const c = APP.controls;
        c.target.set(0, 0, 0);
        c.object.position.set(2, 1.5, 2);
        c.object.up.set(0, 1, 0);
        c.object.lookAt(c.target);
        c.syncFromCamera?.();
        c.update();
        APP.syncCamera();
        await new Promise((done) => setTimeout(done, 1500));
    });
    const box = await canvasBox(page);
    const at = (u, v) => ({ x: box.left + box.width * u, y: box.top + box.height * v });
    const a = at(0.55, 0.5);
    const b = at(0.45, 0.58);
    const before = await read(page, a);
    await rightDrag(page, a, b);
    const after = await read(page, b);
    // The place grabbed under the pointer where it was let go (finer tiles may move the ground a hair)
    expect(Math.abs(after.under.lon - before.under.lon)).toBeLessThan(0.01);
    expect(Math.abs(after.under.lat - before.under.lat)).toBeLessThan(0.01);
    // The data moved, the camera and its target did not; the planar clipping on the view
    expect(Math.hypot(after.centre.lon - before.centre.lon, after.centre.lat - before.centre.lat)).toBeGreaterThan(1);
    expect(apart(after.camera, before.camera)).toBeLessThan(1e-12);
    expect(apart(after.target, before.target)).toBeLessThan(1e-12);
    expect(after.clipping).toEqual(after.edges);

    // Over nothing (a corner past the map): the camera pans, the data stays
    const n0 = at(0.03, 0.05);
    const n1 = at(0.12, 0.11);
    const still = await read(page, n0);
    await rightDrag(page, n0, n1);
    const panned = await read(page, n1);
    expect(still.under).toBeNull();
    expect(panned.centre).toEqual(still.centre);
    expect(apart(panned.camera, still.camera)).toBeGreaterThan(0.05);
    expect(apart(panned.target, still.target)).toBeGreaterThan(0.05);
    const errors = await page.evaluate(() => window.prismConsole?.lines.filter((l) => l.level === 'error') ?? []);
    expect(errors).toEqual([]);
});

test('the globe: a right drag over the globe turns it, the place grabbed under the pointer, its heading kept (north at the bottom too); over nothing the camera pans', async ({
    prismPage: page,
}) => {
    await startupOver(page);
    await autoCenter(page);
    await page.evaluate(async () => {
        APP.viewportManager.setViewportFromGeo(-180, 180, -90, 90);
        APP.viewportManager.recreateTexture();
        APP.setProjection('spherical', { user: true });
        const t = performance.now();
        while (!APP.controls.enabled && performance.now() - t < 15000) await new Promise((d) => setTimeout(d, 20));
        await new Promise((done) => setTimeout(done, 800));
    });
    const box = await canvasBox(page);
    const at = (u, v) => ({ x: box.left + box.width * u, y: box.top + box.height * v });
    const a = at(0.52, 0.45);
    const b = at(0.43, 0.55);
    const results = [];
    for (const heading of [0, 180]) {
        await page.evaluate((h) => {
            APP.viewportManager.globe.setCentre(20, 30, h);
            APP.syncCamera();
        }, heading);
        await page.waitForTimeout(300);
        const before = await read(page, a);
        await rightDrag(page, a, b);
        results.push({ heading, before, after: await read(page, b) });
    }
    for (const { heading, before, after } of results) {
        expect(Math.abs(after.under.lon - before.under.lon)).toBeLessThan(0.01);
        expect(Math.abs(after.under.lat - before.under.lat)).toBeLessThan(0.01);
        expect(Math.abs(after.heading)).toBeCloseTo(heading, 6);
        expect(Math.hypot(after.centre.lon - before.centre.lon, after.centre.lat - before.centre.lat)).toBeGreaterThan(
            1
        );
        expect(apart(after.camera, before.camera)).toBeLessThan(1e-12);
    }

    // Over nothing (a corner past the globe): the camera pans, the globe as it was
    const n0 = at(0.03, 0.05);
    const n1 = at(0.1, 0.1);
    const still = await read(page, n0);
    await rightDrag(page, n0, n1);
    const panned = await read(page, n1);
    expect(still.under).toBeNull();
    expect(panned.centre.lon).toBeCloseTo(still.centre.lon, 9);
    expect(panned.centre.lat).toBeCloseTo(still.centre.lat, 9);
    expect(apart(panned.camera, still.camera)).toBeGreaterThan(0.05);
    const errors = await page.evaluate(() => window.prismConsole?.lines.filter((l) => l.level === 'error') ?? []);
    expect(errors).toEqual([]);
});

test('the HD coastlines stay on their places all through a right drag of the data (Kaveh 2026-11-27: "the coastline is drifting a bit, before eventually joining the expected position")', async ({
    prismPage: page,
}) => {
    await startupOver(page);
    const box = await page.evaluate(async () => {
        const ds = projectManager.getAllDatasets().find((d) => /Coastlines HD/.test(d.name));
        APP.layers.setVisible(ds.id, true);
        const vm = APP.viewportManager;
        vm.setViewportFromGeo(-5, 15, 36, 48);
        vm.recreateTexture();
        const t = performance.now();
        while (!APP.layers.get(ds.id)?.renderer?.groupPlanar?.children.length && performance.now() - t < 30000) {
            await new Promise((done) => setTimeout(done, 200));
        }
        const r = APP.renderer.domElement.getBoundingClientRect();
        return { left: r.left, top: r.top, width: r.width, height: r.height };
    });
    // A line's point: where it is drawn now against where the view draws its place (degrees); whether its lines were
    // made for an earlier view (the group carrying them)
    const probe = () =>
        page.evaluate(() => {
            const ds = projectManager.getAllDatasets().find((d) => /Coastlines HD/.test(d.name));
            const r = APP.layers.get(ds.id).renderer;
            const mesh = r.groupPlanar.children[0];
            if (!mesh || !r._built) return null;
            const a = mesh.geometry.attributes.position;
            const i = Math.floor(a.count / 2);
            const lon = r._built.lon + a.getX(i) / r._built.k;
            const lat = r._built.lat - a.getZ(i) / r._built.k;
            r.groupPlanar.updateMatrixWorld(true);
            const p = mesh.localToWorld(new r.groupPlanar.position.constructor(a.getX(i), 0, a.getZ(i)));
            const v = APP.viewportManager.getSubRectDims();
            const s = v.scaleX / v.lonRange;
            return {
                off: Math.hypot((v.lonMin + v.lonMax) / 2 + p.x / s - lon, (v.latMin + v.latMax) / 2 - p.z / s - lat),
                carried: r.groupPlanar.position.x !== 0 || r.groupPlanar.position.z !== 0,
            };
        });
    const a = { x: box.left + box.width * 0.5, y: box.top + box.height * 0.55 };
    await page.mouse.move(a.x, a.y);
    await page.mouse.down({ button: 'right' });
    const seen = [];
    for (let i = 1; i <= 12; i++) {
        await page.mouse.move(a.x - 18 * i, a.y - 6 * i);
        seen.push(await probe());
    }
    await page.mouse.up({ button: 'right' });
    const got = seen.filter(Boolean);
    expect(got.length).toBe(12);
    // Its lines carried while their rebuild waits, every point on its place
    expect(got.some((p) => p.carried)).toBe(true);
    for (const p of got) expect(p.off).toBeLessThan(1e-6);
});
