/**
 * The globe's data viewport (src/app/GlobeViewport.js, Kaveh 2026-11-14): its centre turned by the arrows over the
 * poles ("Goes over the top"), its box around it (across 180°, a polar cap past a pole) and the box the plane takes,
 * the held keys a frame at the plane's speeds, the globe's turn and growth under the camera (Kaveh 2026-11-15, "Globe
 * turns, camera stays", "Globe grows, camera stays"; Kaveh 2026-11-16, "like a Front one", "Box stays in front"), the
 * Sun from the centre's sky ("Everything lit follows it"), the hand-over at a projection switch, Go to layer and the
 * saved state ("Save it").
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__globe-viewport-harness.html`;
const IMPORTS = importsFor('../../');

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.goto(HARNESS_URL);
});

// + 0: a rounded −0 reads 0
const round = (v, d = 4) => Math.round(v * 10 ** d) / 10 ** d + 0;

test('it starts north up on 0°E 0°N, the whole globe; a centre set north up, or turned over a pole', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { GlobeViewport } = await import('../../src/app/GlobeViewport.js');
        const g = new GlobeViewport();
        const start = { centre: g.centre(), northUp: g.northUp(), box: g.box(), span: g.span };
        g.setCentre(30, 45);
        const set = { centre: g.centre(), northUp: g.northUp(), vector: g.centreVector().toArray() };
        g.setCentre(30, 45, 180);
        const turned = { centre: g.centre(), northUp: g.northUp(), heading: g.heading() };
        g.setCentre(30, 45, 90);
        const east = g.heading();
        return { start, set, turned, east };
    });
    expect(r.start).toEqual({
        centre: { lon: 0, lat: 0 },
        northUp: true,
        box: { west: -180, east: 180, south: -90, north: 90 },
        span: 360,
    });
    expect(round(r.set.centre.lon)).toBe(30);
    expect(round(r.set.centre.lat)).toBe(45);
    expect(r.set.northUp).toBe(true);
    // lonLatToSphere's frame: 0°E towards +Z, 90°E towards +X, north +Y
    const c = Math.cos(Math.PI / 4);
    expect(r.set.vector.map((v) => round(v))).toEqual([round(c * 0.5), round(c), round(c * Math.cos(Math.PI / 6))]);
    expect(round(r.turned.centre.lon)).toBe(30);
    expect(round(r.turned.centre.lat)).toBe(45);
    expect(r.turned.northUp).toBe(false);
    expect(Math.abs(round(r.turned.heading))).toBe(180);
    expect(round(r.east)).toBe(90);
});

test("the arrows turn the globe as Blender's turntable (Kaveh 2026-11-15, 'Like the mouse', 'Globe turns, camera stays'): sideways about the polar axis, up and down about the centre's east, over a pole, sideways reversed past it; its east stays level", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const { GlobeViewport } = await import('../../src/app/GlobeViewport.js');
        const g = new GlobeViewport();
        const out = {};
        const axisOf = (q) => new THREE.Vector3(q.x, q.y, q.z).normalize().toArray();
        // Up: about its east, the centre towards its up
        const before = g.centreVector();
        const q = g.turn(0, 120);
        out.carried = before.clone().applyQuaternion(q).distanceTo(g.centreVector());
        out.upAxis = axisOf(q);
        out.over = { centre: g.centre(), northUp: g.northUp() };
        // Past the pole: the right arrow about the polar axis the other way (the west), still to the screen's right
        const q2 = g.turn(10, 0);
        out.sideAxis = axisOf(q2);
        out.reversed = { centre: g.centre(), heading: g.heading() };
        g.turn(-10, 0);
        g.turn(0, -120);
        out.back = { centre: g.centre(), northUp: g.northUp() };
        // North up: the right arrow along the parallel, eastward
        g.setCentre(0, 30);
        g.turn(10, 0);
        out.east = g.centre();
        // Any turns, over a pole and back: its east square to the polar axis all along, its up north or south
        g.setCentre(0, 0);
        out.levels = [];
        out.headings = [];
        for (const [dRight, dUp] of [
            [3, 0],
            [0, 3],
            [2, 2],
            [0, 80],
            [5, 0],
            [0, 80],
            [7, -3],
        ]) {
            g.turn(dRight, dUp);
            out.levels.push(new THREE.Vector3(1, 0, 0).applyQuaternion(g.frame).y);
            out.headings.push(Math.abs(g.heading()));
        }
        out.unit = Math.abs(new THREE.Quaternion().copy(g.frame).length() - 1);
        return out;
    });
    expect(r.carried).toBeLessThan(1e-9);
    expect(round(Math.abs(r.upAxis[0]))).toBe(1);
    expect(Math.abs(round(r.over.centre.lon))).toBe(180);
    expect(round(r.over.centre.lat)).toBe(60);
    expect(r.over.northUp).toBe(false);
    expect(round(Math.abs(r.sideAxis[1]))).toBe(1);
    expect(round(r.reversed.centre.lon)).toBe(170);
    expect(round(r.reversed.centre.lat)).toBe(60);
    expect(Math.abs(round(r.reversed.heading))).toBe(180);
    expect(round(r.back.centre.lon)).toBe(0);
    expect(round(r.back.centre.lat)).toBe(0);
    expect(r.back.northUp).toBe(true);
    expect(round(r.east.lon)).toBe(10);
    expect(round(r.east.lat)).toBe(30);
    for (const y of r.levels) expect(Math.abs(y)).toBeLessThan(1e-9);
    for (const h of r.headings) expect([0, 180]).toContain(round(h));
    // Over a pole in the end: north at the bottom
    expect(round(r.headings.at(-1))).toBe(180);
    expect(r.unit).toBeLessThan(1e-9);
});

test('the box: its width, as high at most 180°; across 180° west past east; past a pole a polar cap; the plane takes it shifted to fit', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { GlobeViewport } = await import('../../src/app/GlobeViewport.js');
        const g = new GlobeViewport();
        const at = (lon, lat, span) => {
            g.setCentre(lon, lat);
            g.span = span;
            return { box: g.box(), plane: g.planeBox() };
        };
        return {
            regional: at(20, 40, 30),
            across: at(179, 0, 60),
            acrossWest: at(-175, 0, 20),
            cap: at(0, 80, 40),
            wedge: at(0, 0, 300),
            whole: at(45, 30, 360),
        };
    });
    const boxOf = (b) => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, round(v)]));
    expect(boxOf(r.regional.box)).toEqual({ west: 5, east: 35, south: 25, north: 55 });
    expect(boxOf(r.regional.plane)).toEqual({ west: 5, east: 35, south: 25, north: 55 });
    expect(boxOf(r.across.box)).toEqual({ west: 149, east: -151, south: -30, north: 30 });
    expect(boxOf(r.across.plane)).toEqual({ west: 120, east: 180, south: -30, north: 30 });
    expect(boxOf(r.acrossWest.box)).toEqual({ west: 175, east: -165, south: -10, north: 10 });
    expect(boxOf(r.acrossWest.plane)).toEqual({ west: -180, east: -160, south: -10, north: 10 });
    expect(boxOf(r.cap.box)).toEqual({ west: -180, east: 180, south: 60, north: 90 });
    expect(boxOf(r.wedge.box)).toEqual({ west: -150, east: 150, south: -90, north: 90 });
    expect(r.whole.box).toEqual({ west: -180, east: 180, south: -90, north: 90 });
});

test("held keys move it a frame at the plane's speeds; nothing held, nothing moved; the box told when it changes", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { GlobeViewport, CELL_DEG, MIN_SPAN } = await import('../../src/app/GlobeViewport.js');
        const g = new GlobeViewport();
        const out = { cell: CELL_DEG, min: MIN_SPAN };
        out.none = g.navigate({}, 0.5);
        const right = g.navigate({ ArrowRight: true }, 0.5);
        out.right = { lon: g.centre().lon, turned: !!right.turn, boxChanged: right.boxChanged };
        const zoom = g.navigate({ '+': true }, 0.5);
        out.zoom = { span: g.span, before: zoom.before, after: zoom.after, boxChanged: zoom.boxChanged };
        // − at the whole globe: nothing moves
        g.span = 360;
        out.out = g.navigate({ '-': true }, 0.5);
        // Never narrower than the plane's narrowest view
        g.span = MIN_SPAN;
        out.narrowest = g.navigate({ NumpadAdd: true }, 0.5);
        return out;
    });
    expect(r.none).toBeNull();
    expect(round(r.right.lon, 6)).toBe(round(0.5 * r.cell, 6));
    expect(r.right.turned).toBe(true);
    // The whole globe turned stays the whole globe: the clipping is left alone
    expect(r.right.boxChanged).toBe(false);
    expect(round(r.zoom.span, 6)).toBe(round(360 * 0.97, 6));
    expect(r.zoom).toMatchObject({ before: 360, boxChanged: true });
    expect(r.out).toBeNull();
    expect(r.narrowest).toBeNull();
    expect(round(r.min, 6)).toBe(round(8 * r.cell, 6));
});

test("the globe's turn and growth (W): the whole globe centred on the grid, its centre facing the front (+Z), its north +Y, its east +X; grown k times about the centre, which stays in front; a box under 115° as wide as the plane", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const { GlobeViewport, MIN_SPAN, PLANE_WIDTH } = await import('../../src/app/GlobeViewport.js');
        const { lonLatToSphere } = await import('../../src/utils/CoordinateTransforms.js');
        const g = new GlobeViewport();
        const at = (lon, lat, radius = 1) => new THREE.Vector3(...lonLatToSphere(lon, lat, radius));
        const user = (lon, lat, radius) => at(lon, lat, radius).applyMatrix4(g.matrix()).toArray();
        const out = { plane: PLANE_WIDTH };
        // The whole globe: centred on the grid, the data viewport centre facing the front
        out.whole = {
            k: g.growth(),
            centre: user(0, 0, 1),
            core: new THREE.Vector3().applyMatrix4(g.matrix()).toArray(),
        };
        // A box 20° wide at 30°E 40°N, north up: k = 2 / its width in radians
        g.setCentre(30, 40);
        g.span = 20;
        out.box = {
            k: g.growth(),
            centre: user(30, 40, 1),
            north: user(30, 41, 1),
            east: user(31, 40, 1),
            lifted: user(30, 40, 1.01),
        };
        // Past a pole (heading 180): north towards +Z
        g.setCentre(30, 40, 180);
        out.turned = { centre: user(30, 40, 1), north: user(30, 41, 1) };
        // At the widest box it grows from (2 radians, about 115°) and at the narrowest
        g.span = (2 * 180) / Math.PI;
        out.edge = g.growth();
        g.span = MIN_SPAN;
        out.deepest = { k: g.growth(), width: g.growth() * ((MIN_SPAN * Math.PI) / 180) };
        // The inverse takes the user's frame back
        const m = g.matrix();
        const p = at(-12, 7, 1.003);
        out.back = p.clone().applyMatrix4(m).applyMatrix4(m.clone().invert()).distanceTo(p);
        out.rotation = g.rotation().length();
        return out;
    });
    const r4 = (a) => a.map((x) => round(x));
    expect(r.whole.k).toBe(1);
    expect(r4(r.whole.centre)).toEqual([0, 0, 1]);
    expect(r4(r.whole.core)).toEqual([0, 0, 0]);
    expect(round(r.box.k)).toBe(round(2 / ((20 * Math.PI) / 180)));
    // The centre stays in front, the globe's core k behind it
    expect(r4(r.box.centre)).toEqual([0, 0, 1]);
    // A degree north: towards +Y, k times a degree's arc; a degree east: towards +X
    const deg = (r.box.k * Math.PI) / 180;
    expect(Math.abs(r.box.north[1] - deg)).toBeLessThan(1e-3 * deg);
    expect(Math.abs(r.box.north[0])).toBeLessThan(1e-9);
    expect(r.box.east[0]).toBeGreaterThan(0);
    expect(Math.abs(r.box.east[1])).toBeLessThan(0.01 * deg);
    // Lifted 0.01 above sea level: k × 0.01 towards the front (the layers divide their lifts by k: setGrowth)
    expect(r4(r.box.lifted)).toEqual(r4([0, 0, 1 + 0.01 * r.box.k]));
    expect(r.turned.north[1]).toBeLessThan(0);
    expect(r4(r.turned.centre)).toEqual([0, 0, 1]);
    expect(round(r.edge)).toBe(1);
    // The deepest box (MIN_SPAN) as wide as the plane draws it
    expect(round(r.deepest.width)).toBe(round(r.plane));
    expect(r.deepest.k).toBeGreaterThan(28);
    expect(r.back).toBeLessThan(1e-9);
    expect(round(r.rotation)).toBe(1);
});

test("the Sun: azimuth from the centre's north towards its east, elevation above its horizon; it turns with the centre", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { GlobeViewport } = await import('../../src/app/GlobeViewport.js');
        const g = new GlobeViewport();
        const v = (a, e) => g.sun(a, e).toArray();
        const out = { plane: v(315, 45), east: v(90, 0), zenith: v(0, 90) };
        g.setCentre(90, 0);
        out.north90 = v(0, 0);
        out.zenith90 = v(0, 90);
        g.setCentre(0, 0);
        g.turn(0, 120);
        out.northOver = v(0, 0);
        out.zenithOver = v(0, 90);
        out.centreOver = g.centreVector().toArray();
        return out;
    });
    const r4 = (a) => a.map((x) => round(x));
    const s = Math.SQRT1_2 / 1;
    // As the plane's light (315°, 45°): north-west of the centre, half way up
    expect(r4(r.plane)).toEqual(r4([-0.5, 0.5, s]));
    expect(r4(r.east)).toEqual([1, 0, 0]);
    expect(r4(r.zenith)).toEqual([0, 0, 1]);
    expect(r4(r.north90)).toEqual([0, 1, 0]);
    expect(r4(r.zenith90)).toEqual([1, 0, 0]);
    // Past the pole the centre's sky turned with it: the zenith is the centre, its north onward (the geographic south)
    expect(r4(r.zenithOver)).toEqual(r4(r.centreOver));
    expect(r.northOver[1]).toBeLessThan(0);
});

test("a switch: from the plane's centre and the clipping box's width, unless the plane's view is the one handed over (then its own centre, turn and box); the plane takes it back once moved; saved state back; Go to layer", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { GlobeViewport } = await import('../../src/app/GlobeViewport.js');
        const g = new GlobeViewport();
        const out = {};
        const plane = { lon: 10, lat: 20, span: 40, key: 'a' };
        // The plane's view as its clipping box (39.5° between its cells' centres)
        out.first = g.enter(plane, { west: -9.75, east: 29.75, south: 0.25, north: 39.75 });
        out.fromPlane = { centre: g.centre(), span: g.span, moved: g.moved };
        // A regional view whose clipping box is the whole world: the globe's box is the whole globe (no cut at the
        // first key)
        g.enter({ lon: 15, lat: 38, span: 40, key: 'w' }, { west: -180, east: 180, south: -90, north: 90 });
        out.wholeClip = g.state();
        // Across 180°: its width round the date line
        g.enter({ lon: 180, lat: 0, span: 40, key: 'x' }, { west: 170, east: -170, south: -10, north: 10 });
        out.acrossClip = g.span;
        // Turned on the globe past a pole: moved, the plane takes its box; handed back with the box the plane took
        g.turn(0, 100);
        out.moved = g.moved;
        const handedClip = { west: -170, east: 180, south: 30, north: 90 };
        g.handedBack('b');
        out.afterHandBack = g.moved;
        g.handed('b', handedClip);
        const kept = g.state();
        // The plane untouched since: its own centre and turn, its own box too (and the plane takes it again)
        out.keptBox = g.enter({ lon: 0, lat: 60, span: 360, key: 'b' }, { ...handedClip });
        out.kept = g.state();
        out.keptMoved = g.moved;
        out.expectedKept = kept;
        g.handedBack('b');
        g.handed('b', handedClip);
        // The clipping edited on the plane since: it stays, nothing to take back
        out.editedBox = g.enter({ lon: 0, lat: 60, span: 360, key: 'b' }, { ...handedClip, west: 0 });
        out.editedMoved = g.moved;
        // The plane's view moved: the globe takes its centre and width, north up
        out.newPlane = g.enter({ lon: -40, lat: -10, span: 90, key: 'c' }, null);
        out.newState = g.state();
        // Saved and back: the plane takes it back
        g.setCentre(-100, 70, 180);
        g.span = 25;
        const saved = g.state();
        const h = new GlobeViewport();
        h.setState(saved);
        out.saved = saved;
        out.restored = h.state();
        out.restoredMoved = h.moved;
        h.setState({ lon: 'x' });
        out.ignored = h.state();
        // Go to layer: the centre on the box, the plane's margin, square; moved
        g.handedBack('d');
        g.goTo({ west: -2.15, east: -1.95, south: 48.6, north: 48.75 });
        out.small = g.state();
        out.goToMoved = g.moved;
        g.goTo({ west: 0, east: 40, south: 30, north: 46 });
        out.wide = g.state();
        g.goTo({ west: -180, east: 180, south: -90, north: 90 });
        out.world = g.state();
        h.setState({ lon: 10, lat: 10, span: 30, northUp: false });
        out.legacy = h.heading();
        return out;
    });
    expect(r.first).toBeNull();
    expect(round(r.fromPlane.centre.lon)).toBe(10);
    expect(round(r.fromPlane.centre.lat)).toBe(20);
    expect(round(r.fromPlane.span)).toBe(39.5);
    expect(r.fromPlane.moved).toBe(false);
    expect(r.wholeClip).toEqual({ lon: 15, lat: 38, span: 360, heading: 0 });
    expect(round(r.acrossClip)).toBe(20);
    expect(r.moved).toBe(true);
    expect(r.afterHandBack).toBe(false);
    expect(r.kept).toEqual(r.expectedKept);
    expect(Math.abs(r.kept.heading)).toBe(180);
    expect(r.keptBox).not.toBeNull();
    expect(r.keptMoved).toBe(true);
    expect(r.editedBox).toBeNull();
    expect(r.editedMoved).toBe(false);
    expect(r.newPlane).toBeNull();
    expect(r.newState).toEqual({ lon: -40, lat: -10, span: 90, heading: 0 });
    expect(r.saved).toMatchObject({ lon: -100, lat: 70, span: 25 });
    expect(Math.abs(r.saved.heading)).toBe(180);
    expect(r.restored).toEqual(r.saved);
    expect(r.restoredMoved).toBe(true);
    expect(r.ignored).toEqual(r.saved);
    expect(r.small).toEqual({ lon: -2.05, lat: 48.675, span: 10, heading: 0 });
    expect(r.goToMoved).toBe(true);
    expect(r.wide).toEqual({ lon: 20, lat: 38, span: 60, heading: 0 });
    expect(r.world).toMatchObject({ span: 360, heading: 0 });
    // An older state's northUp: false is north at the bottom
    expect(Math.abs(r.legacy)).toBe(180);
});
