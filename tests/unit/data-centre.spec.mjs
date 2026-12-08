/**
 * View > Orbit Mode "Data Centre" (Kaveh 2026-11-27; src/app/DataCentre.js, PrismOrbitControls' pivot and head turn):
 * the orbit turns camera and gaze together about the pivot, which keeps its place on screen ("Pivot locked, gaze
 * free"); a pan drag pressed over nothing turns the camera's head where it stands, the scene following the mouse, the
 * gaze never past straight up ("Turn the head", "Scene follows mouse"); the pivot stands on the vertical through the
 * study position at the barycenter of the box around the shown volumes and grids, as it is (the plane's (0, y, 0), the
 * globe's planet centre for whole layers); an Outliner eye click glides it over 2 s with the camera carried ("Glides
 * over 2 s"), anything else re-places it at once ("Re-placed quietly"); leaving an Outliner row keeps its view, coming
 * back flies there over 2 s, a first visit moves nothing ("Its whole view", "The view stays"); the flight only while
 * the Outliner's "On select go to" is ticked (unticked by default: the views still kept, the camera stays).
 */
/* global t, d */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__data-centre-harness.html`;
const IMPORTS = importsFor('../../');

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body:
                `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>` +
                '<style>body{margin:0}canvas{position:fixed;left:0;top:0;width:400px;height:300px}</style>',
        })
    );
    await page.goto(HARNESS_URL);
});

/** In the page: an orbit on a 400 × 300 canvas at the page's corner, the camera at (1.4, 0.4, 2) looking at a gaze */
async function orbit(page) {
    await page.evaluate(async () => {
        const THREE = await import('three');
        const { PrismOrbitControls } = await import('../../src/app/PrismOrbitControls.js');
        const canvas = document.createElement('canvas');
        document.body.appendChild(canvas);
        const camera = new THREE.PerspectiveCamera(50, 4 / 3, 0.01, 100);
        camera.position.set(1.4, 0.4, 2);
        const c = new PrismOrbitControls(camera, canvas);
        c.target.set(0.3, -0.2, 0.4);
        camera.lookAt(c.target);
        c.syncFromCamera();
        const V = THREE.Vector3;
        const read = () => {
            camera.updateMatrixWorld();
            const gaze = new V(0, 0, -1).applyQuaternion(camera.quaternion);
            return {
                camera: camera.position.toArray(),
                target: c.target.toArray(),
                gaze: gaze.toArray(),
                elevation: (Math.asin(gaze.y) * 180) / Math.PI,
                right: new V(1, 0, 0).applyQuaternion(camera.quaternion).toArray(),
                rightY: new V(1, 0, 0).applyQuaternion(camera.quaternion).y,
                pivotScreen: c.pivot ? c.pivot.clone().project(camera).toArray().slice(0, 2) : null,
                pivotDistance: c.pivot ? camera.position.distanceTo(c.pivot) : null,
            };
        };
        window.t = { THREE, c, camera, canvas, read };
    });
}

/** A drag with a button, in steps, as a mouse makes it */
async function drag(page, button, a, b, steps = 10) {
    await page.mouse.move(a.x, a.y);
    await page.mouse.down({ button });
    for (let i = 1; i <= steps; i++) {
        await page.mouse.move(a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps);
    }
    await page.mouse.up({ button });
}

const apart = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));

test('Data Centre: a left drag turns camera and gaze about the pivot, which keeps its place on screen, its distance and the horizon kept; the other modes turn about the target', async ({
    page,
}) => {
    await orbit(page);
    const before = await page.evaluate(() => {
        t.c.focusMode = 'data-centre';
        t.c.pivot = new t.THREE.Vector3(0, -0.8, 0);
        return t.read();
    });
    await drag(page, 'left', { x: 200, y: 150 }, { x: 290, y: 110 });
    const after = await page.evaluate(() => t.read());
    // Another mode: the target stays, the pivot plays no part
    const other = await page.evaluate(() => {
        t.c.focusMode = 'free';
        const target = t.c.target.toArray();
        t.c._rotateLeft(0.3);
        t.c.update();
        return { before: target, after: t.c.target.toArray() };
    });
    expect(apart(after.camera, before.camera)).toBeGreaterThan(0.2);
    expect(apart(after.pivotScreen, before.pivotScreen)).toBeLessThan(1e-9);
    expect(after.pivotDistance).toBeCloseTo(before.pivotDistance, 10);
    // The gaze turned with the camera: the target as far from the camera as before
    expect(apart(after.camera, after.target)).toBeCloseTo(apart(before.camera, before.target), 10);
    expect(Math.abs(after.rightY)).toBeLessThan(1e-12);
    expect(other.after).toEqual(other.before);
});

test('Data Centre: a right drag pressed over nothing turns the head where the camera stands, the scene following the mouse, never past straight up; over the data the host drags the data; the other modes pan the camera', async ({
    page,
}) => {
    await orbit(page);
    await page.evaluate(() => {
        t.c.focusMode = 'data-centre';
        t.c.pivot = new t.THREE.Vector3(0, -0.8, 0);
        // The host's pan: the canvas's left half is over the data
        window.dataMoves = 0;
        t.c.panAt = (e) => (e.clientX < 200 ? { move: () => window.dataMoves++, end: () => {} } : null);
    });
    const start = await page.evaluate(() => t.read());
    // Right, over nothing: the gaze turns left (the scene slides right), the camera where it was
    await drag(page, 'right', { x: 260, y: 150 }, { x: 320, y: 150 });
    const turned = await page.evaluate(() => t.read());
    // Down, far (some 190°): the gaze tips up, stopping short of straight up
    for (let i = 0; i < 4; i++) await drag(page, 'right', { x: 300, y: 10 }, { x: 300, y: 290 }, 30);
    const up = await page.evaluate(() => t.read());
    // Over the data: the host's drag, camera and gaze still
    await drag(page, 'right', { x: 100, y: 150 }, { x: 140, y: 170 });
    const pannedData = await page.evaluate(() => ({ ...t.read(), moves: window.dataMoves }));
    // Ctrl + left drag is the same pan: over nothing, the head turns
    await page.keyboard.down('Control');
    await drag(page, 'left', { x: 300, y: 150 }, { x: 330, y: 150 });
    await page.keyboard.up('Control');
    const ctrlLeft = await page.evaluate(() => t.read());
    // Another mode: over nothing the camera pans
    await page.evaluate(() => {
        t.c.focusMode = 'free';
    });
    await drag(page, 'right', { x: 300, y: 150 }, { x: 340, y: 160 });
    const freePan = await page.evaluate(() => t.read());

    expect(apart(turned.camera, start.camera)).toBeLessThan(1e-12);
    // The camera looked along −z: a turn to its left lowers the gaze's x
    expect(turned.gaze[0]).toBeLessThan(start.gaze[0] - 0.05);
    expect(turned.elevation).toBeCloseTo(start.elevation, 9);
    expect(Math.abs(turned.rightY)).toBeLessThan(1e-12);
    expect(apart(up.camera, start.camera)).toBeLessThan(1e-12);
    expect(up.elevation).toBeGreaterThan(89.9);
    expect(up.elevation).toBeLessThan(90);
    expect(Math.abs(up.rightY)).toBeLessThan(1e-12);
    expect(pannedData.moves).toBeGreaterThan(0);
    expect(pannedData.camera).toEqual(up.camera);
    expect(pannedData.target).toEqual(up.target);
    expect(apart(ctrlLeft.camera, start.camera)).toBeLessThan(1e-12);
    // The gaze nearly straight up: a turn about the vertical spins the view (its right), the point looked at barely
    // moves; 30 px at the lens's pace is some 5°
    expect(apart(ctrlLeft.right, pannedData.right)).toBeGreaterThan(0.05);
    expect(Math.abs(ctrlLeft.rightY)).toBeLessThan(1e-12);
    expect(apart(freePan.camera, ctrlLeft.camera)).toBeGreaterThan(1e-3);
});

test('setPose: the camera at a pose, looking at its target, its horizon level on the side asked', async ({ page }) => {
    await orbit(page);
    const r = await page.evaluate(() => {
        const V = t.THREE.Vector3;
        t.c.setPose(new V(1, 2, 3), new V(0, 0, 0), new V(-1, 0, 0));
        const flipped = t.read();
        t.c.setPose(new V(1, 2, 3), new V(0, 0, 0), new V(1, 0.3, 0));
        const kept = t.read();
        const toTarget = new V(0, 0, 0)
            .sub(new V(1, 2, 3))
            .normalize()
            .toArray();
        return { flipped, kept, toTarget };
    });
    expect(r.kept.camera).toEqual([1, 2, 3]);
    expect(apart(r.kept.gaze, r.toTarget)).toBeLessThan(1e-12);
    expect(Math.abs(r.kept.rightY)).toBeLessThan(1e-12);
    // The right asked for on the other side: upside down, still level
    expect(apart(r.flipped.gaze, r.toTarget)).toBeLessThan(1e-12);
    expect(Math.abs(r.flipped.rightY)).toBeLessThan(1e-12);
});

/** In the page: a Data Centre over test layers (types registered for the test), its app and its datasets */
async function dataCentre(page) {
    await page.evaluate(async () => {
        const THREE = await import('three');
        const { createDataCentre } = await import('../../src/app/DataCentre.js');
        const { typeRegistry } = await import('../../src/types/TypeRegistry.js');
        const { GlobeViewport } = await import('../../src/app/GlobeViewport.js');
        const { WORLD_Y_PER_METER } = await import('../../src/utils/CoordinateTransforms.js');
        const { eventBus } = await import('../../src/utils/EventBus.js');
        const { ProjectEvents } = await import('../../src/project/ProjectManager.js');
        const { PrismOrbitControls } = await import('../../src/app/PrismOrbitControls.js');
        const both = [
            { value: 'planar', label: 'Planar' },
            { value: 'spherical', label: 'Spherical' },
        ];
        typeRegistry.register({
            id: 'dc-volume',
            projections: both,
            dataCentre: true,
            supportsClipping: true,
            clipsDepth: true,
        });
        typeRegistry.register({ id: 'dc-grid', projections: both, dataCentre: true, globeBox: true });
        typeRegistry.register({ id: 'dc-points', projections: both });
        const datasets = new Map();
        const layers = new Map();
        const add = (id, type, bounds, visible = true) => {
            datasets.set(id, { id, dataSpec: type, visualization: { visible } });
            layers.set(id, { getBounds: () => ({ ...bounds }) });
        };
        const WORLD = { west: -180, east: 180, south: -90, north: 90 };
        add('uu', 'dc-volume', {
            west: -179.75,
            east: 179.75,
            south: -89.75,
            north: 89.75,
            topM: -5000,
            bottomM: -2815000,
        });
        add('dem', 'dc-grid', { ...WORLD, topM: 8627, bottomM: -10931 });
        // Not counted: points, a volume outside the view, a grid hidden
        add('quakes', 'dc-points', { ...WORLD, topM: 0, bottomM: -700000 });
        add('far', 'dc-volume', { west: 100, east: 120, south: -10, north: 10, topM: 0, bottomM: -9e6 });
        add('off', 'dc-grid', { ...WORLD, topM: 9e6, bottomM: 0 }, false);
        const own = { uu: { surface: 103, depth: 7 } };
        const depths = { uu: { topDepth: 5, bottomDepth: 2815 } };
        const place = { lon: 10, lat: 40, width: 20 };
        const camera = new THREE.PerspectiveCamera(50, 4 / 3, 0.01, 100);
        const canvas = document.createElement('canvas');
        document.body.appendChild(canvas);
        const app = {
            layers,
            userCamera: camera,
            currentProjection: 'planar',
            exaggerationOf: (id) => own[id] ?? { surface: 40, depth: 40 },
            projectManager: { getDataset: (id) => datasets.get(id), activeDatasetId: null, activeGroupId: null },
            viewportManager: {
                globe: new GlobeViewport(),
                getSubRectDims: () => ({ lonMin: -10, lonMax: 30, latMin: 20, latMax: 50 }),
                planeView: () => ({ ...place }),
                setView: (lon, lat, width) => Object.assign(place, { lon, lat, width }),
            },
            clippingManager: { boxOf: (ds) => ({ ...WORLD, ...(depths[ds.id] ?? {}) }) },
            // The Outliner's "On select go to", unticked as the page starts
            outlinerPanel: { goToOnSelect: false },
        };
        app.controls = new PrismOrbitControls(camera, canvas);
        const motion = { moving: false };
        const dc = createDataCentre(app, { motion });
        const pose = (p, g) => {
            camera.position.set(...p);
            app.controls.target.set(...g);
            camera.lookAt(app.controls.target);
            app.controls.syncFromCamera();
        };
        const select = (id) => {
            const previousDatasetId = app.projectManager.activeDatasetId;
            app.projectManager.activeDatasetId = id;
            eventBus.emit(ProjectEvents.ACTIVE_DATASET_CHANGED, { datasetId: id, previousDatasetId });
        };
        window.d = {
            THREE,
            app,
            dc,
            datasets,
            layers,
            depths,
            place,
            camera,
            motion,
            pose,
            select,
            eventBus,
            W: WORLD_Y_PER_METER,
        };
    });
}

test('the pivot: the barycenter of the box around the shown volumes and grids, on the vertical through the study position, as it is', async ({
    page,
}) => {
    await dataCentre(page);
    const r = await page.evaluate(() => {
        const { app, dc, datasets, depths, W } = d;
        const plane = dc.barycentre().toArray();
        const expected = (8627 * W * 40 + -2815000 * W * 7) / 2;
        // UU-P07's Top / Bottom clipping: its shown part alone
        depths.uu = { topDepth: 100, bottomDepth: 500 };
        const clipped = dc.barycentre().toArray();
        const expectedClipped = (8627 * W * 40 + -500000 * W * 7) / 2;
        depths.uu = { topDepth: 5, bottomDepth: 2815 };
        // None shown: the plane's centre at sea level
        datasets.get('uu').visualization.visible = false;
        datasets.get('dem').visualization.visible = false;
        const none = dc.barycentre().toArray();
        // The globe: whole layers, the planet's centre, however the globe turns (the volume far from the plane's view
        // shown there too: inside the whole layers' box)
        app.currentProjection = 'spherical';
        datasets.get('uu').visualization.visible = true;
        datasets.get('dem').visualization.visible = true;
        d.layers.set('far', {
            getBounds: () => ({ west: 100, east: 120, south: -10, north: 10, topM: 0, bottomM: -9e5 }),
        });
        app.viewportManager.globe.setCentre(12, 41, 20);
        const globe = dc.barycentre().toArray();
        // A patch at the front alone: its middle, under the front point
        datasets.get('uu').visualization.visible = false;
        datasets.get('dem').visualization.visible = false;
        datasets.get('far').visualization.visible = false;
        datasets.set('patch', { id: 'patch', dataSpec: 'dc-grid', visualization: { visible: true } });
        d.layers.set('patch', {
            getBounds: () => ({ west: 11, east: 13, south: 40, north: 42, topM: 0, bottomM: -4000 }),
        });
        const patch = dc.barycentre().toArray();
        datasets.get('patch').visualization.visible = false;
        const globeNone = dc.barycentre().toArray();
        app.currentProjection = 'planar';
        datasets.get('uu').visualization.visible = true;
        datasets.get('dem').visualization.visible = true;
        return { plane, expected, clipped, expectedClipped, none, globe, patch, globeNone };
    });
    expect(r.plane[0]).toBe(0);
    expect(r.plane[2]).toBe(0);
    expect(r.plane[1]).toBeCloseTo(r.expected, 12);
    expect(r.clipped[1]).toBeCloseTo(r.expectedClipped, 12);
    expect(r.none).toEqual([0, 0, 0]);
    for (const v of r.globe) expect(Math.abs(v)).toBeLessThan(1e-9);
    expect(r.patch[0]).toBe(0);
    expect(r.patch[1]).toBe(0);
    expect(r.patch[2]).toBeGreaterThan(0.999);
    expect(r.patch[2]).toBeLessThan(1);
    expect(r.globeNone).toEqual([0, 0, 0]);
});

test('an Outliner eye click glides the pivot 2 s, camera and gaze carried; a camera move of the page ends it; anything else re-places it at once', async ({
    page,
}) => {
    await dataCentre(page);
    const r = await page.evaluate(() => {
        const { app, dc, datasets, motion, pose, eventBus, camera } = d;
        app.controls.focusMode = 'data-centre';
        dc.setActive(true);
        pose([1, 0.5, 2], [0, -0.2, 0]);
        const before = {
            pivot: dc.pivot.y,
            offset: camera.position.y - dc.pivot.y,
            gaze: app.controls.target.y - dc.pivot.y,
        };
        // UU-P07's eye off (the Outliner's click): the pivot glides up to GEBCO's middle
        datasets.get('uu').visualization.visible = false;
        eventBus.emit('dataset:outliner-eye', { datasetIds: ['uu'], visible: false });
        const goal = dc.barycentre().y;
        const at = [];
        for (const ms of [0, 500, 1000, 1500, 2000]) {
            dc.tick(10000 + ms);
            app.controls.update();
            at.push({
                pivot: dc.pivot.y,
                offset: camera.position.y - dc.pivot.y,
                gaze: app.controls.target.y - dc.pivot.y,
            });
        }
        const gliding = dc.gliding;
        // Back on, then a page's camera move: the glide ends at its goal, the camera left to the move
        datasets.get('uu').visualization.visible = true;
        eventBus.emit('dataset:outliner-eye', { datasetIds: ['uu'], visible: true });
        dc.tick(20000);
        dc.tick(20500);
        const camY = camera.position.y;
        motion.moving = true;
        dc.tick(20600);
        const ended = { gliding: dc.gliding, pivot: dc.pivot.y, camMoved: camera.position.y !== camY };
        // Both shown: the barycenter the glide was heading for
        const full = dc.barycentre().y;
        motion.moving = false;
        // Hidden by code (no click): re-placed at once, the camera untouched
        datasets.get('uu').visualization.visible = false;
        const camBefore = camera.position.toArray();
        dc.tick(21000);
        const quiet = { pivot: dc.pivot.y, camera: camera.position.toArray(), camBefore, gliding: dc.gliding };
        return { before, goal, at, gliding, ended, full, quiet };
    });
    // UU-P07 at its own 7× depth off: the pivot rises some 0.8 units, to GEBCO's middle
    expect(r.goal).toBeGreaterThan(r.before.pivot + 0.5);
    // Eased over 2 s: a quarter's way at 0.5 s is 1/8 (ease in), half at 1 s, all at 2 s
    const way = (p) => (p - r.before.pivot) / (r.goal - r.before.pivot);
    expect(way(r.at[0].pivot)).toBeCloseTo(0, 9);
    expect(way(r.at[1].pivot)).toBeCloseTo(0.125, 9);
    expect(way(r.at[2].pivot)).toBeCloseTo(0.5, 9);
    expect(way(r.at[4].pivot)).toBeCloseTo(1, 9);
    for (const a of r.at) {
        expect(a.offset).toBeCloseTo(r.before.offset, 9);
        expect(a.gaze).toBeCloseTo(r.before.gaze, 9);
    }
    expect(r.gliding).toBe(false);
    expect(r.ended.gliding).toBe(false);
    expect(r.ended.pivot).toBeCloseTo(r.full, 12);
    expect(r.ended.camMoved).toBe(false);
    expect(r.quiet.pivot).toBeCloseTo(r.goal, 12);
    expect(r.quiet.camera).toEqual(r.quiet.camBefore);
    expect(r.quiet.gliding).toBe(false);
});

test('a row left keeps its view, coming back flies there over 2 s while "On select go to" is ticked (camera from the pivot, its place), unticked the camera stays; a first visit moves nothing; a press stops a flight; nothing in the other modes', async ({
    page,
}) => {
    await dataCentre(page);
    const r = await page.evaluate(() => {
        const { app, dc, place, pose, select, camera } = d;
        app.controls.focusMode = 'data-centre';
        dc.setActive(true);
        // The Outliner's "On select go to" ticked
        app.outlinerPanel.goToOnSelect = true;
        dc.tick(0);
        select('uu');
        // A's view
        pose([0.9, 0.3, 1.6], [0.1, -0.5, 0.2]);
        Object.assign(place, { lon: 14.5, lat: 37.5, width: 16 });
        const viewA = { camera: camera.position.toArray(), target: app.controls.target.toArray(), place: { ...place } };
        // B, never left: nothing moves
        select('dem');
        const atB = { camera: camera.position.toArray(), place: { ...place }, flying: dc.flying };
        pose([-1.2, 1, 1.4], [0, -0.2, 0]);
        Object.assign(place, { lon: 5, lat: 43, width: 30 });
        const viewB = { camera: camera.position.toArray(), place: { ...place } };
        // Back to A: a flight from its first frame over 2 s
        select('uu');
        const flying = dc.flying;
        dc.tick(1000);
        app.controls.update();
        dc.tick(2000);
        app.controls.update();
        const mid = { lon: place.lon, width: place.width, camera: camera.position.toArray() };
        dc.tick(3000);
        app.controls.update();
        const backA = {
            camera: camera.position.toArray(),
            target: app.controls.target.toArray(),
            place: { ...place },
            flying: dc.flying,
        };
        // To B, then a press: the flight stops where it stands
        select('dem');
        dc.tick(5000);
        dc.tick(5500);
        app.controls.dispatchEvent({ type: 'start' });
        const stopped = { lon: place.lon, flying: dc.flying };
        dc.tick(7600);
        const after = { lon: place.lon };
        // Unticked: back to A the camera stays, B's view (where the flight stopped) kept all the same
        app.outlinerPanel.goToOnSelect = false;
        const leftB = camera.position.toArray();
        select('uu');
        dc.tick(8000);
        app.controls.update();
        const unticked = { camera: camera.position.toArray(), lon: place.lon, flying: dc.flying };
        // Elsewhere on A, ticked again: back to B flies to the view it was left with, unticked
        pose([0.2, 0.9, 1.9], [0, -0.3, 0]);
        Object.assign(place, { lon: 20, lat: 35, width: 12 });
        app.outlinerPanel.goToOnSelect = true;
        select('dem');
        const reticked = dc.flying;
        dc.tick(9000);
        dc.tick(11000);
        app.controls.update();
        const backLeft = { camera: camera.position.toArray(), lon: place.lon, flying: dc.flying };
        // Another mode: rows move nothing
        app.controls.focusMode = 'free';
        dc.setActive(false);
        const cam = camera.position.toArray();
        select('uu');
        dc.tick(13000);
        const other = { camera: camera.position.toArray(), cam, flying: dc.flying, pivot: app.controls.pivot };
        return { viewA, atB, viewB, flying, mid, backA, stopped, after, leftB, unticked, reticked, backLeft, other };
    });
    expect(r.atB.camera).toEqual(r.viewA.camera);
    expect(r.atB.place).toEqual(r.viewA.place);
    expect(r.atB.flying).toBe(false);
    expect(r.flying).toBe(true);
    // Half way at 1 s: the centre half across, the width by the square root of the factor
    expect(r.mid.lon).toBeCloseTo((5 + 14.5) / 2, 9);
    expect(r.mid.width).toBeCloseTo(30 * Math.sqrt(16 / 30), 9);
    for (let i = 0; i < 3; i++) {
        expect(r.backA.camera[i]).toBeCloseTo(r.viewA.camera[i], 9);
        expect(r.backA.target[i]).toBeCloseTo(r.viewA.target[i], 9);
    }
    for (const key of ['lon', 'lat', 'width']) expect(r.backA.place[key]).toBeCloseTo(r.viewA.place[key], 9);
    expect(r.backA.flying).toBe(false);
    expect(r.stopped.flying).toBe(false);
    expect(r.stopped.lon).toBeGreaterThan(5);
    expect(r.stopped.lon).toBeLessThan(14.5);
    expect(r.after.lon).toBe(r.stopped.lon);
    expect(r.unticked.flying).toBe(false);
    expect(r.unticked.camera).toEqual(r.leftB);
    expect(r.unticked.lon).toBe(r.after.lon);
    expect(r.reticked).toBe(true);
    expect(r.backLeft.flying).toBe(false);
    for (let i = 0; i < 3; i++) expect(r.backLeft.camera[i]).toBeCloseTo(r.leftB[i], 9);
    expect(r.backLeft.lon).toBeCloseTo(r.after.lon, 9);
    expect(r.other.camera).toEqual(r.other.cam);
    expect(r.other.flying).toBe(false);
    expect(r.other.pivot).toBeNull();
});
