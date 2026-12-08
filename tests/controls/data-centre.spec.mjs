/**
 * Test: View > Orbit Mode "Data Centre" in the app (Kaveh 2026-11-27; src/app/DataCentre.js). Chosen, the orbit turns
 * camera and gaze about the pivot on the vertical through the data viewport's centre, at the barycenter of the shown
 * volumes and grids (the start's GEBCO and UU-P07: their heights through their exaggeration; on the globe, both whole:
 * the planet's centre), a left drag keeping it in its place on screen; a right drag over nothing turns the camera's
 * head where it stands, over the map it drags the data; the Outliner's eye glides the pivot 2 s, the camera carried;
 * leaving a row keeps its view and coming back flies there (the plane's centre and width, the globe's turn) while the
 * Outliner's "On select go to" is ticked (unticked at the start and in every new project: the camera stays), a first
 * visit moves nothing; in Auto-Center a row moves nothing ("the Outliner never moves the camera").
 */
/* global bundledId */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { startupOver } from '../helpers/app-helpers.mjs';

test.setTimeout(180000);

/** The canvas's box (client pixels) */
const canvasBox = (page) =>
    page.evaluate(() => {
        const r = APP.renderer.domElement.getBoundingClientRect();
        return { left: r.left, top: r.top, width: r.width, height: r.height };
    });

/** The camera, its gaze, the pivot and where it shows on screen, the data viewport's centre */
const read = (page) =>
    page.evaluate(() => {
        const rect = APP.renderer.domElement.getBoundingClientRect();
        const pivot = APP.dataCentre.pivot;
        // The scene is drawn with the camera of the globe's frame on the globe (GlobeCamera.js)
        const p = APP.globeCamera.toGlobe(pivot.clone()).project(APP.camera);
        const globe = APP.currentProjection === 'spherical';
        const vm = APP.viewportManager;
        return {
            camera: APP.userCamera.position.toArray(),
            target: APP.controls.target.toArray(),
            pivot: pivot.toArray(),
            pivotScreen: [((p.x + 1) / 2) * rect.width, ((1 - p.y) / 2) * rect.height],
            rightY: new APP.userCamera.position.constructor(1, 0, 0).applyQuaternion(APP.userCamera.quaternion).y,
            centre: globe ? vm.globe.centre() : vm.getStableGeoCenter(),
            heading: globe ? vm.globe.heading() : 0,
            width: globe ? null : vm.planeView().width,
        };
    });

/** A drag with a button from a to b, in steps, as a mouse makes it */
async function drag(page, button, a, b, steps = 12) {
    await page.mouse.move(a.x, a.y);
    await page.mouse.down({ button });
    for (let i = 1; i <= steps; i++) {
        await page.mouse.move(a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps);
    }
    await page.mouse.up({ button });
    await page.waitForTimeout(300);
}

/** The Orbit Mode dropdown set as the user sets it */
const orbitMode = (page, mode) =>
    page.evaluate((m) => {
        const select = APP.controlPanel.controls.get('Orbit Mode').element;
        select.value = m;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        return { focus: APP.controls.focusMode, active: APP.dataCentre.active };
    }, mode);

/** The Outliner's "On select go to" box */
const goToBox = (page) => page.locator('#outliner-panel .outliner-go-to input');

/** The camera at a pose (the user's frame) */
const pose = (page, position, target) =>
    page.evaluate(
        ({ p, t }) => {
            const c = APP.controls;
            c.object.position.set(...p);
            c.target.set(...t);
            c.object.up.set(0, 1, 0);
            c.object.lookAt(c.target);
            c.syncFromCamera?.();
            c.update();
            APP.syncCamera();
        },
        { p: position, t: target }
    );

const apart = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));

test('the plane: the pivot at the shown volumes and grids barycenter on the centre vertical, a left drag keeps it on screen; a right drag over nothing turns the head, over the map moves the data', async ({
    prismPage: page,
}) => {
    await startupOver(page);
    await page.evaluate(async () => {
        APP.viewportManager.setViewportFromGeo(-10, 30, 20, 50);
        APP.viewportManager.recreateTexture();
    });
    await pose(page, [2, 1.5, 2], [0, 0, 0]);
    expect(await orbitMode(page, 'Data Centre')).toEqual({ focus: 'data-centre', active: true });
    await page.waitForTimeout(1500);
    const expected = await page.evaluate(() => {
        // The start's volumes and grids: GEBCO and UU-P07, their heights through their own exaggeration
        const W = APP.WORLD_Y_PER_METER;
        const ids = [bundledId('gebco'), bundledId('uup07')];
        const ys = ids.flatMap((id) => {
            const b = APP.layers.get(id).getBounds();
            const e = APP.exaggerationOf(id);
            return [b.topM, b.bottomM].map((m) => m * W * (m >= 0 ? e.surface : e.depth));
        });
        return {
            y: (Math.max(...ys) + Math.min(...ys)) / 2,
            shown: ids.map((id) => APP.projectManager.getDataset(id).visualization.visible),
            same: APP.controls.pivot === APP.dataCentre.pivot,
        };
    });
    expect(expected.shown).toEqual([true, true]);
    expect(expected.same).toBe(true);
    const start = await read(page);
    expect(start.pivot[0]).toBe(0);
    expect(start.pivot[2]).toBe(0);
    expect(start.pivot[1]).toBeCloseTo(expected.y, 9);

    // A left drag: the camera turns about the pivot, which stays where it shows
    const box = await canvasBox(page);
    const at = (u, v) => ({ x: box.left + box.width * u, y: box.top + box.height * v });
    await drag(page, 'left', at(0.5, 0.5), at(0.6, 0.45));
    const turned = await read(page);
    expect(apart(turned.camera, start.camera)).toBeGreaterThan(0.1);
    expect(apart(turned.pivotScreen, start.pivotScreen)).toBeLessThan(0.01);
    expect(apart(turned.camera, turned.pivot)).toBeCloseTo(apart(start.camera, start.pivot), 9);
    expect(Math.abs(turned.rightY)).toBeLessThan(1e-9);

    // A right drag over nothing (a corner past the map): the head turns, the camera and the data stay
    await pose(page, [2, 1.5, 2], [0, 0, 0]);
    const n0 = at(0.03, 0.05);
    const nothing = await page.evaluate(({ x, y }) => APP.globeCamera.groundAt(x, y), n0);
    expect(nothing).toBeNull();
    const still = await read(page);
    await drag(page, 'right', n0, at(0.1, 0.1));
    const looked = await read(page);
    expect(apart(looked.camera, still.camera)).toBeLessThan(1e-12);
    expect(apart(looked.target, still.target)).toBeGreaterThan(0.05);
    expect(looked.centre).toEqual(still.centre);
    expect(looked.pivot).toEqual(still.pivot);
    expect(Math.abs(looked.rightY)).toBeLessThan(1e-9);

    // A right drag over the map: the data moves, the camera stays (as in the other modes)
    await pose(page, [2, 1.5, 2], [0, 0, 0]);
    const before = await read(page);
    await drag(page, 'right', at(0.55, 0.5), at(0.45, 0.58));
    const panned = await read(page);
    expect(Math.hypot(panned.centre.lon - before.centre.lon, panned.centre.lat - before.centre.lat)).toBeGreaterThan(1);
    expect(apart(panned.camera, before.camera)).toBeLessThan(1e-12);
    const errors = await page.evaluate(() => window.prismConsole?.lines.filter((l) => l.level === 'error') ?? []);
    expect(errors).toEqual([]);
});

test('the Outliner: its eye glides the pivot 2 s, the camera carried; leaving a row keeps its view, coming back flies there over 2 s while "On select go to" is ticked, unticked (the start, a new project) the camera stays; a first visit moves nothing; Auto-Center\'s rows move nothing', async ({
    prismPage: page,
}) => {
    await startupOver(page);
    const select = (key) => page.evaluate((k) => APP.projectManager.setActiveDataset(bundledId(k)), key);
    await page.evaluate(() => {
        APP.viewportManager.setViewportFromGeo(-10, 30, 20, 50);
        APP.viewportManager.recreateTexture();
    });
    // UU-P07's row selected in another mode (Data Centre from the start since 2026-11-28: Auto-Center picked first),
    // then the mode: no row left in it yet
    await orbitMode(page, 'Auto-Center');
    await select('uup07');
    await pose(page, [2, 1.5, 2], [0, 0, 0]);
    await orbitMode(page, 'Data Centre');
    await page.waitForTimeout(500);

    // UU-P07's eye off (the Outliner's own click): the pivot rises to GEBCO's middle in 2 s, the camera carried
    const glide = await page.evaluate(async () => {
        const uu = bundledId('uup07');
        const dc = APP.dataCentre;
        const offset = () => APP.userCamera.position.y - dc.pivot.y;
        const from = { pivot: dc.pivot.y, offset: offset() };
        APP.outlinerPanel._toggleDatasetVisibility(uu);
        const goal = dc.barycentre().y;
        const t0 = performance.now();
        const samples = [];
        while (performance.now() - t0 < 2600) {
            await new Promise((done) => requestAnimationFrame(done));
            samples.push({ ms: performance.now() - t0, pivot: dc.pivot.y, offset: offset(), gliding: dc.gliding });
        }
        APP.outlinerPanel._toggleDatasetVisibility(uu);
        await new Promise((done) => setTimeout(done, 2600));
        return { from, goal, samples, back: dc.pivot.y };
    });
    const mid = glide.samples.find((s) => s.ms > 900);
    const last = glide.samples[glide.samples.length - 1];
    expect(glide.goal).toBeGreaterThan(glide.from.pivot + 0.5);
    expect(mid.gliding).toBe(true);
    expect(mid.pivot).toBeGreaterThan(glide.from.pivot + 0.1 * (glide.goal - glide.from.pivot));
    expect(mid.pivot).toBeLessThan(glide.goal - 0.1 * (glide.goal - glide.from.pivot));
    expect(last.gliding).toBe(false);
    expect(last.pivot).toBeCloseTo(glide.goal, 9);
    for (const s of glide.samples) expect(s.offset).toBeCloseTo(glide.from.offset, 9);
    expect(glide.back).toBeCloseTo(glide.from.pivot, 9);

    // Rows: UU-P07 left with view A, GEBCO a first visit (nothing moves)
    await pose(page, [0.9, 0.3, 1.6], [0.1, -0.5, 0.2]);
    await page.evaluate(() => APP.viewportManager.setView(14.5, 37.5, 16));
    await page.waitForTimeout(300);
    const viewA = await read(page);
    await select('gebco');
    await page.waitForTimeout(500);
    const firstVisit = await read(page);
    expect(firstVisit.camera).toEqual(viewA.camera);
    expect(firstVisit.centre).toEqual(viewA.centre);
    await pose(page, [-1.2, 1, 1.4], [0, -0.2, 0]);
    await page.evaluate(() => APP.viewportManager.setView(5, 43, 30));
    await page.waitForTimeout(300);
    const viewB = await read(page);

    // "On select go to" unticked, as every page starts: back to UU-P07 the camera stays (GEBCO's view B kept all the
    // same)
    await expect(goToBox(page)).not.toBeChecked();
    await select('uup07');
    await page.waitForTimeout(1000);
    const unticked = { ...(await read(page)), flying: await page.evaluate(() => APP.dataCentre.flying) };
    expect(unticked.flying).toBe(false);
    expect(unticked.camera).toEqual(viewB.camera);
    expect(unticked.centre).toEqual(viewB.centre);

    // Ticked (the user's click), UU-P07 at A again: back to GEBCO flies to B, back to UU-P07 to A
    await goToBox(page).check();
    await pose(page, [0.9, 0.3, 1.6], [0.1, -0.5, 0.2]);
    await page.evaluate(() => APP.viewportManager.setView(14.5, 37.5, 16));
    await page.waitForTimeout(300);
    await select('gebco');
    await page.waitForTimeout(1000);
    const flying = await page.evaluate(() => APP.dataCentre.flying);
    await page.waitForTimeout(1800);
    const backB = await read(page);
    expect(flying).toBe(true);
    expect(apart(backB.camera, viewB.camera)).toBeLessThan(1e-9);
    expect(apart(backB.target, viewB.target)).toBeLessThan(1e-9);
    expect(backB.centre.lon).toBeCloseTo(viewB.centre.lon, 6);
    expect(backB.centre.lat).toBeCloseTo(viewB.centre.lat, 6);
    expect(backB.width).toBeCloseTo(viewB.width, 6);
    await select('uup07');
    await page.waitForTimeout(2800);
    const backA = await read(page);
    expect(apart(backA.camera, viewA.camera)).toBeLessThan(1e-9);
    expect(apart(backA.target, viewA.target)).toBeLessThan(1e-9);
    expect(backA.centre.lon).toBeCloseTo(viewA.centre.lon, 6);
    expect(backA.centre.lat).toBeCloseTo(viewA.centre.lat, 6);
    expect(backA.width).toBeCloseTo(viewA.width, 6);

    // Auto-Center: a row selected moves nothing, the box ticked or not (the rule outside Data Centre)
    expect(await orbitMode(page, 'Auto-Center')).toEqual({ focus: 'auto-center', active: false });
    await select('gebco');
    await page.waitForTimeout(2800);
    const still = await read(page);
    expect(still.camera).toEqual(backA.camera);
    expect(still.centre).toEqual(backA.centre);
    const errors = await page.evaluate(() => window.prismConsole?.lines.filter((l) => l.level === 'error') ?? []);
    expect(errors).toEqual([]);

    // A new project (File > New, an example or a project opened) unticks it again
    await expect(goToBox(page)).toBeChecked();
    await page.evaluate(() => APP.projectManager.newProject());
    await expect(goToBox(page)).not.toBeChecked();
});

test("the globe: the pivot at the planet's centre (GEBCO and UU-P07 whole), a left drag keeps it on screen; a row's view comes back with the globe's turn", async ({
    prismPage: page,
}) => {
    await startupOver(page);
    const select = (key) => page.evaluate((kk) => APP.projectManager.setActiveDataset(bundledId(kk)), key);
    await page.evaluate(async () => {
        APP.viewportManager.setViewportFromGeo(-180, 180, -90, 90);
        APP.viewportManager.recreateTexture();
        APP.setProjection('spherical', { user: true });
        const t = performance.now();
        while (!APP.controls.enabled && performance.now() - t < 15000) await new Promise((d) => setTimeout(d, 20));
    });
    // UU-P07's row selected before the mode: no row left in it yet
    await select('uup07');
    await orbitMode(page, 'Data Centre');
    await page.waitForTimeout(800);
    const start = await read(page);
    const k = await page.evaluate(() => APP.globeCamera.growth());
    expect(start.pivot[0]).toBe(0);
    expect(start.pivot[1]).toBe(0);
    expect(start.pivot[2]).toBeCloseTo(1 - k, 9);

    const box = await canvasBox(page);
    const at = (u, v) => ({ x: box.left + box.width * u, y: box.top + box.height * v });
    await drag(page, 'left', at(0.5, 0.5), at(0.62, 0.42));
    const turned = await read(page);
    expect(apart(turned.camera, start.camera)).toBeGreaterThan(0.1);
    expect(apart(turned.pivotScreen, start.pivotScreen)).toBeLessThan(0.01);
    expect(apart(turned.camera, turned.pivot)).toBeCloseTo(apart(start.camera, start.pivot), 9);

    // Rows, the Outliner's "On select go to" ticked: UU-P07 left facing (12°E, 41°N) heading 20, GEBCO elsewhere (a
    // first visit), then back: the globe turns back
    await goToBox(page).check();
    await page.evaluate(() => {
        APP.viewportManager.globe.setCentre(12, 41, 20);
        APP.syncCamera();
    });
    await pose(page, [0.2, 0.4, 1.8], [0, 0.1, 1]);
    const viewA = await read(page);
    await select('gebco');
    await page.waitForTimeout(300);
    await page.evaluate(() => {
        APP.viewportManager.globe.setCentre(-70, -20, 0);
        APP.syncCamera();
    });
    await pose(page, [-0.5, -0.3, 2.2], [0, 0, 0.5]);
    await select('uup07');
    await page.waitForTimeout(2800);
    const backA = await read(page);
    expect(apart(backA.camera, viewA.camera)).toBeLessThan(1e-9);
    expect(backA.centre.lon).toBeCloseTo(12, 6);
    expect(backA.centre.lat).toBeCloseTo(41, 6);
    expect(backA.heading).toBeCloseTo(20, 4);
    const errors = await page.evaluate(() => window.prismConsole?.lines.filter((l) => l.level === 'error') ?? []);
    expect(errors).toEqual([]);
});
