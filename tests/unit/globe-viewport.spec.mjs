/**
 * The globe's data viewport (src/app/GlobeViewport.js, Kaveh 2026-11-14): its centre turned by the arrows over the
 * poles ("Goes over the top"), its box around it, the plane's (Kaveh 2026-11-15, "One data viewport for both": width
 * by height, 2:1 at the world view, the plane's zoom; across 180°, a polar cap past a pole) and the box the plane
 * takes, the held keys a frame at the plane's speeds, the globe's turn and growth under the camera (Kaveh 2026-11-15,
 * "Globe turns, camera stays", "Globe grows, camera stays"; Kaveh 2026-11-16, "like a Front one", "Box stays in
 * front"), the Sun from the centre's sky ("Everything lit follows it"), the hand-over at a projection switch, Go to
 * layer and the saved state ("Save it").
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

test('it starts north up on 0°E 0°N, the whole globe (the world view, 2:1); a centre set north up, or turned over a pole', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { GlobeViewport } = await import('../../src/app/GlobeViewport.js');
        const g = new GlobeViewport();
        const start = { centre: g.centre(), northUp: g.northUp(), box: g.box(), width: g.width, height: g.height };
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
        width: 360,
        height: 180,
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

test("the box: the plane's, width by height; across 180° west past east; past a pole a polar cap; every longitude a band; the plane takes it shifted to fit", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { GlobeViewport } = await import('../../src/app/GlobeViewport.js');
        const g = new GlobeViewport();
        const at = (lon, lat, width, height = Math.min(width, 180)) => {
            g.setCentre(lon, lat);
            g.width = width;
            g.height = height;
            return { box: g.box(), plane: g.planeBox() };
        };
        return {
            regional: at(20, 40, 30),
            wide: at(20, 40, 60, 20),
            across: at(179, 0, 60),
            acrossWest: at(-175, 0, 20),
            cap: at(0, 80, 40),
            lune: at(0, 0, 300),
            band: at(10, 30, 360, 40),
            whole: at(45, 30, 360, 180),
        };
    });
    const boxOf = (b) => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, round(v)]));
    expect(boxOf(r.regional.box)).toEqual({ west: 5, east: 35, south: 25, north: 55 });
    expect(boxOf(r.regional.plane)).toEqual({ west: 5, east: 35, south: 25, north: 55 });
    // Not square: as the plane's view after Go to layer on a wide layer, or a saved view
    expect(boxOf(r.wide.box)).toEqual({ west: -10, east: 50, south: 30, north: 50 });
    expect(boxOf(r.across.box)).toEqual({ west: 149, east: -151, south: -30, north: 30 });
    expect(boxOf(r.across.plane)).toEqual({ west: 120, east: 180, south: -30, north: 30 });
    expect(boxOf(r.acrossWest.box)).toEqual({ west: 175, east: -165, south: -10, north: 10 });
    expect(boxOf(r.acrossWest.plane)).toEqual({ west: -180, east: -160, south: -10, north: 10 });
    expect(boxOf(r.cap.box)).toEqual({ west: -180, east: 180, south: 60, north: 90 });
    // 300° by 180° on the equator: every latitude, 60° of longitude left out behind
    expect(boxOf(r.lune.box)).toEqual({ west: -150, east: 150, south: -90, north: 90 });
    expect(boxOf(r.band.box)).toEqual({ west: -180, east: 180, south: 10, north: 50 });
    expect(r.whole.box).toEqual({ west: -180, east: 180, south: -90, north: 90 });
});

test("held keys move it a frame at the plane's speeds, + and − by the plane's rule (the height follows the width, at most 180°); nothing held, nothing moved; the box told when it changes", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { GlobeViewport, CELL_DEG, MIN_SPAN } = await import('../../src/app/GlobeViewport.js');
        const { ViewportManager, ZOOM_RATE } = await import('../../src/app/ViewportManager.js');
        const { DATA_EXTENTS, WORLD_SIZE } = await import('../../src/utils/CoordinateTransforms.js');
        const g = new GlobeViewport();
        const out = { cell: CELL_DEG, min: MIN_SPAN };
        // + and − are off on the globe (Kaveh 2026-11-18, "just unfold the sphere towards the planar projection's plane
        // shape"): they move nothing; their rule stays tested switched on
        out.offByDefault = g.navigate({ '+': true }, 0.5);
        g.zoomKeys = true;
        out.none = g.navigate({}, 0.5);
        const right = g.navigate({ ArrowRight: true }, 0.5);
        out.right = { lon: g.centre().lon, turned: !!right.turn, boxChanged: right.boxChanged };
        const zoom = g.navigate({ '+': true }, 0.5);
        out.zoom = {
            width: g.width,
            height: g.height,
            before: zoom.before,
            after: zoom.after,
            boxChanged: zoom.boxChanged,
        };
        // The plane's own view, 1 and 40 frames of + from the world view: the same sizes
        const plane = new ViewportManager({ DATA_EXTENTS: { ...DATA_EXTENTS }, WORLD_SIZE: { ...WORLD_SIZE } });
        const deg = (cells) => cells * CELL_DEG;
        const step = ViewportManager.zoomFactor(-1, ZOOM_RATE, 1 / 60);
        plane.zoomViewport(step);
        out.planeOne = [deg(plane._continuousSizeX), deg(plane._continuousSizeY)];
        for (let i = 1; i < 40; i++) {
            plane.zoomViewport(step);
            g.navigate({ '+': true }, 0.5);
        }
        out.forty = { globe: [g.width, g.height], plane: [deg(plane._continuousSizeX), deg(plane._continuousSizeY)] };
        // A box not square (Go to layer on a wide layer, a saved view): + gives it the plane's shape
        g.width = 200;
        g.height = 60;
        g.navigate({ '+': true }, 0.5);
        out.wide = [g.width, g.height];
        g.width = 100;
        g.height = 40;
        g.navigate({ '+': true }, 0.5);
        out.narrowWide = [g.width, g.height];
        // − at the whole globe: nothing moves
        g.width = 360;
        g.height = 180;
        out.out = g.navigate({ '-': true }, 0.5);
        // Every longitude but a band: − gives it every latitude, as the plane
        g.height = 40;
        const band = g.navigate({ '-': true }, 0.5);
        out.band = { height: g.height, boxChanged: band?.boxChanged };
        // Never narrower than the plane's narrowest view
        g.width = MIN_SPAN;
        g.height = MIN_SPAN;
        out.narrowest = g.navigate({ NumpadAdd: true }, 0.5);
        return out;
    });
    expect(r.offByDefault).toBeNull();
    expect(r.none).toBeNull();
    expect(round(r.right.lon, 6)).toBe(round(0.5 * r.cell, 6));
    expect(r.right.turned).toBe(true);
    // The whole globe turned stays the whole globe: the clipping is left alone
    expect(r.right.boxChanged).toBe(false);
    // From the world view: narrower by the plane's step, every latitude still (2:1 until 180° wide)
    expect(round(r.zoom.width, 6)).toBe(round(360 * 0.97, 6));
    expect(r.zoom).toMatchObject({ height: 180, before: 360, boxChanged: true });
    expect(r.planeOne.map((v) => round(v, 6))).toEqual([round(r.zoom.width, 6), 180]);
    expect(r.forty.globe.map((v) => round(v, 6))).toEqual(r.forty.plane.map((v) => round(v, 6)));
    // 40 frames: under 180° wide, square
    expect(r.forty.globe[0]).toBeLessThan(180);
    expect(round(r.forty.globe[1], 6)).toBe(round(r.forty.globe[0], 6));
    expect(r.wide.map((v) => round(v, 6))).toEqual([round(200 * 0.97, 6), 180]);
    expect(r.narrowWide.map((v) => round(v, 6))).toEqual([97, 97]);
    expect(r.out).toBeNull();
    expect(r.band).toEqual({ height: 180, boxChanged: true });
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
        const size = (width, height = width) => {
            g.width = width;
            g.height = height;
        };
        // A box 20° wide at 30°E 40°N, north up: k = 2 / its width in radians
        g.setCentre(30, 40);
        size(20);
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
        size((2 * 180) / Math.PI);
        out.edge = g.growth();
        size(MIN_SPAN);
        out.deepest = { k: g.growth(), width: g.growth() * ((MIN_SPAN * Math.PI) / 180) };
        // Not square: from its longer side, as the plane draws its view's longer side PLANE_WIDTH wide
        size(10, 40);
        out.tall = g.growth();
        size(40, 10);
        out.wide = g.growth();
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
    expect(round(r.tall)).toBe(round(2 / ((40 * Math.PI) / 180)));
    expect(r.wide).toBe(r.tall);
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

test("a switch: what the plane shows (Kaveh 2026-11-16): its centre and its view's width and height as drawn, cut by a narrower clipping box (across 180° too), the clipping then set to the box; its own centre, turn and box while the plane's view is the one handed over and the clipping unchanged; the plane takes it back once moved; saved state back; Go to layer", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { GlobeViewport } = await import('../../src/app/GlobeViewport.js');
        const g = new GlobeViewport();
        const out = {};
        const sizes = () => [g.width, g.height];
        // The plane's view between whole cells (+ held): its edges the clipping box, its sizes as drawn
        const edges = { west: -10, east: 30, south: 0, north: 40 };
        out.first = g.enter({ lon: 10, lat: 20, width: 40.3, height: 40.3, edges, key: 'a' }, { ...edges });
        out.fromPlane = { centre: g.centre(), sizes: sizes(), moved: g.moved };
        // Not square (a saved view, Go to layer on a wide layer): as it is
        g.enter({ lon: 0, lat: 0, width: 300, height: 90, key: 'n' }, null);
        out.notSquare = sizes();
        // A regional view whose clipping box is the whole world (an example's): the view (Kaveh 2026-11-16, "What
        // the plane shows")
        const view = { west: -5, east: 35, south: 18, north: 58 };
        g.enter(
            { lon: 15, lat: 38, width: 40, height: 40, edges: view, key: 'w' },
            { west: -180, east: 180, south: -90, north: 90 }
        );
        out.wholeClip = g.state();
        // A clipping box across 180° over a view up to 180°: the part of the view it keeps (170°E to 180°)
        g.enter(
            {
                lon: 160,
                lat: 0,
                width: 40,
                height: 40,
                edges: { west: 140, east: 180, south: -20, north: 20 },
                key: 'x',
            },
            { west: 170, east: -170, south: -10, north: 10 }
        );
        out.acrossClip = sizes();
        // Turned on the globe past a pole: moved, the plane takes its box; handed back with the box the plane took
        g.turn(0, 100);
        out.moved = g.moved;
        const handedClip = { west: -170, east: 180, south: 30, north: 90 };
        g.handedBack('b');
        out.afterHandBack = g.moved;
        g.handed('b', handedClip);
        const kept = g.state();
        // The plane untouched since: its own centre and turn, its own box too (and the plane takes it again)
        const whole = { lon: 0, lat: 60, width: 360, height: 180, key: 'b' };
        out.keptBox = g.enter(whole, { ...handedClip });
        out.kept = g.state();
        out.keptMoved = g.moved;
        out.expectedKept = kept;
        g.handedBack('b');
        g.handed('b', handedClip);
        // The clipping edited on the plane since: what the plane shows now (the edited box), nothing taken back
        out.editedBox = g.enter(
            { ...whole, edges: { west: -180, east: 180, south: -90, north: 90 } },
            { ...handedClip, west: 0, north: 80 }
        );
        out.editedMoved = g.moved;
        // The plane's view moved: the globe takes its centre and sizes, north up
        out.newPlane = g.enter({ lon: -40, lat: -10, width: 90, height: 90, key: 'c' }, null);
        out.newState = g.state();
        // Saved and back: the plane takes it back
        g.setCentre(-100, 70, 180);
        g.width = 30;
        g.height = 25;
        const saved = g.state();
        const h = new GlobeViewport();
        h.setState(saved);
        out.saved = saved;
        out.restored = h.state();
        out.restoredMoved = h.moved;
        h.setState({ lon: 'x' });
        out.ignored = h.state();
        // Go to layer: the centre on the box, the plane's margin, square; a layer wider than 180° as high as its own
        // margin; moved
        g.handedBack('d');
        g.goTo({ west: -2.15, east: -1.95, south: 48.6, north: 48.75 });
        out.small = g.state();
        out.goToMoved = g.moved;
        g.goTo({ west: 0, east: 40, south: 30, north: 46 });
        out.wide = g.state();
        g.goTo({ west: -100, east: 100, south: 0, north: 40 });
        out.wider = g.state();
        g.goTo({ west: -180, east: 180, south: -90, north: 90 });
        out.world = g.state();
        // An older state (a file saved before 2026-11-17): its square span, northUp: false north at the bottom
        h.setState({ lon: 10, lat: 10, span: 30, northUp: false });
        out.legacy = { heading: h.heading(), sizes: [h.width, h.height] };
        h.setState({ lon: 10, lat: 10, span: 300 });
        out.legacyWide = [h.width, h.height];
        return out;
    });
    // The clipping takes the globe's box (the view as drawn)
    expect(r.first.west).toBeCloseTo(-10.15, 9);
    expect(r.first.east).toBeCloseTo(30.15, 9);
    expect(round(r.fromPlane.centre.lon)).toBe(10);
    expect(round(r.fromPlane.centre.lat)).toBe(20);
    expect(r.fromPlane.sizes).toEqual([40.3, 40.3]);
    expect(r.fromPlane.moved).toBe(false);
    expect(r.notSquare).toEqual([300, 90]);
    expect(r.wholeClip).toEqual({ lon: 15, lat: 38, width: 40, height: 40, heading: 0 });
    expect(r.acrossClip.map((v) => round(v))).toEqual([10, 20]);
    expect(r.moved).toBe(true);
    expect(r.afterHandBack).toBe(false);
    expect(r.kept).toEqual(r.expectedKept);
    expect(Math.abs(r.kept.heading)).toBe(180);
    expect(r.keptBox).not.toBeNull();
    expect(r.keptMoved).toBe(true);
    for (const [side, v] of Object.entries({ west: 0, east: 180, south: 30, north: 80 })) {
        expect(r.editedBox[side]).toBeCloseTo(v, 9);
    }
    expect(r.editedMoved).toBe(false);
    expect(r.newPlane).not.toBeNull();
    expect(r.newState).toEqual({ lon: -40, lat: -10, width: 90, height: 90, heading: 0 });
    expect(r.saved).toMatchObject({ lon: -100, lat: 70, width: 30, height: 25 });
    expect(Math.abs(r.saved.heading)).toBe(180);
    expect(r.restored).toEqual(r.saved);
    expect(r.restoredMoved).toBe(true);
    expect(r.ignored).toEqual(r.saved);
    expect(r.small).toEqual({ lon: -2.05, lat: 48.675, width: 10, height: 10, heading: 0 });
    expect(r.goToMoved).toBe(true);
    expect(r.wide).toEqual({ lon: 20, lat: 38, width: 60, height: 60, heading: 0 });
    expect(r.wider).toEqual({ lon: 0, lat: 20, width: 300, height: 60, heading: 0 });
    expect(r.world).toMatchObject({ width: 360, height: 180, heading: 0 });
    expect(Math.abs(r.legacy.heading)).toBe(180);
    expect(r.legacy.sizes).toEqual([30, 30]);
    expect(r.legacyWide).toEqual([300, 180]);
});
