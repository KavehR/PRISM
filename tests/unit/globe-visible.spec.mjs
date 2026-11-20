/**
 * What the camera sees of the globe (src/app/GlobeVisible.js; Kaveh 2026-11-18, "Globe Detail by Distance": A,
 * "Visible patch"): the box helpers the terrain's patch is chosen with (width, span, cut, grow, hold; across 180°
 * and every longitude), and visibleBox from real cameras: the whole near cap from far, a smaller box the closer it
 * looks down (matching a dense raycast of the screen), a pole on screen (every longitude), a box across 180°, an
 * orthographic camera's half globe, nothing from under sea level or looking away.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__globe-visible-harness.html`;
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

test('box helpers: width, span, cut, grow and hold, across 180° and for every longitude', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { lonWidth, boxSpan, cutBox, growBox, holdsBox, sameBox, boxAround, boxMiddle } =
            await import('../../src/app/GlobeVisible.js');
        const B = (west, east, south, north) => ({ west, east, south, north });
        const round = (b) => b && Object.fromEntries(Object.entries(b).map(([k, v]) => [k, +v.toFixed(6)]));
        return {
            widths: [lonWidth(B(-10, 20, 0, 1)), lonWidth(B(170, -170, 0, 1)), lonWidth(B(-180, 180, -90, 90))],
            span: [boxSpan(B(0, 10, 0, 30)), boxSpan(B(170, -170, 0, 5))],
            cut: round(cutBox(B(0, 40, -10, 10), B(30, 60, 0, 20))),
            cutAcross: round(cutBox(B(170, -170, -5, 5), B(-175, -160, -10, 10))),
            cutWorld: round(cutBox(B(-180, 180, -90, 90), B(170, -170, 0, 5))),
            cutNone: cutBox(B(0, 10, 0, 10), B(20, 30, 0, 10)),
            // Two long boxes meeting twice round the back: the span holding both parts, inside the first
            cutTwice: round(cutBox(B(-150, 150, 0, 10), B(120, -120, 0, 10))),
            grow: round(growBox(B(0, 10, 40, 44), 0.2)),
            growPad: round(growBox(B(0, 0.1, 0, 0.1), 0.2, 0.05)),
            growPole: round(growBox(B(-10, 10, 70, 88), 0.2)),
            growAcross: round(growBox(B(175, -175, 0, 10), 0.2)),
            growAll: round(growBox(B(-170, 170, 0, 10), 0.2)),
            // Never past a window: 100° grown at most to 110° wide (the 20 % a side cut), 10° high grown as usual
            growCapped: round(growBox(B(-50, 50, 0, 10), 0.2, 0, 110)),
            // A box past it already: not grown that way
            growPast: round(growBox(B(-80, 80, 0, 10), 0.2, 0, 110)),
            around: [round(boxAround(10, 20, 30)), round(boxAround(175, 0, 20)), round(boxAround(0, 85, 20))],
            middles: [boxMiddle(B(0, 10, 0, 20)), boxMiddle(B(170, -170, -10, 10))],
            holds: [
                holdsBox(B(0, 10, 0, 10), B(2, 8, 2, 8)),
                holdsBox(B(0, 10, 0, 10), B(-1, 8, 2, 8)),
                holdsBox(B(170, -170, 0, 10), B(175, -175, 2, 8)),
                holdsBox(B(170, -170, 0, 10), B(-178, -165, 2, 8)),
                holdsBox(B(-180, 180, -90, 90), B(170, -170, 0, 10)),
                holdsBox(B(0, 10, 0, 10), B(0, 10, 0, 10)),
                holdsBox(B(0, 10, 0, 10), B(2, 8, -1, 8)),
            ],
            same: [sameBox(B(1, 2, 3, 4), B(1, 2, 3, 4)), sameBox(B(1, 2, 3, 4), B(1, 2, 3, 5)), sameBox(null, null)],
        };
    });
    expect(r.widths).toEqual([30, 20, 360]);
    expect(r.span).toEqual([30, 20]);
    expect(r.cut).toEqual({ west: 30, east: 40, south: 0, north: 10 });
    expect(r.cutAcross).toEqual({ west: -175, east: -170, south: -5, north: 5 });
    expect(r.cutWorld).toEqual({ west: 170, east: -170, south: 0, north: 5 });
    expect(r.cutNone).toBeNull();
    expect(r.cutTwice).toEqual({ west: -150, east: 150, south: 0, north: 10 });
    expect(r.grow).toEqual({ west: -2, east: 12, south: 39.2, north: 44.8 });
    expect(r.growPad).toEqual({ west: -0.05, east: 0.15, south: -0.05, north: 0.15 });
    expect(r.growPole).toEqual({ west: -14, east: 14, south: 66.4, north: 90 });
    expect(r.growAcross).toEqual({ west: 173, east: -173, south: -2, north: 12 });
    expect(r.growAll).toEqual({ west: -180, east: 180, south: -2, north: 12 });
    expect(r.growCapped).toEqual({ west: -55, east: 55, south: -2, north: 12 });
    expect(r.growPast).toEqual({ west: -80, east: 80, south: -2, north: 12 });
    expect(r.around).toEqual([
        { west: -5, east: 25, south: 5, north: 35 },
        { west: 165, east: -175, south: -10, north: 10 },
        { west: -10, east: 10, south: 75, north: 90 },
    ]);
    expect(r.middles).toEqual([
        { lon: 5, lat: 10 },
        { lon: -180, lat: 0 },
    ]);
    expect(r.holds).toEqual([true, false, true, false, true, true, false]);
    expect(r.same).toEqual([true, false, true]);
});

test('visibleBox: the near cap from far, a smaller box looking down the closer it is (as a dense raycast finds), a pole on screen, across 180°, orthographic, nothing from under sea level or looking away', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const { visibleBox } = await import('../../src/app/GlobeVisible.js');
        const DEG = 180 / Math.PI;
        const dir = (lon, lat) =>
            new THREE.Vector3(
                Math.cos(lat / DEG) * Math.sin(lon / DEG),
                Math.sin(lat / DEG),
                Math.cos(lat / DEG) * Math.cos(lon / DEG)
            );
        /** A 60° camera, 2:1 (or `aspect`), `distance` from the centre above (lon, lat), looking at `look` (default:
         *  the centre) */
        const camera = (lon, lat, distance, look = null, aspect = 2) => {
            const c = new THREE.PerspectiveCamera(60, aspect, 1e-4, 100);
            const above = dir(lon, lat);
            c.position.copy(above).multiplyScalar(distance);
            c.up.set(0, 1, 0);
            if (Math.abs(above.y) > 0.99) c.up.set(0, 0, -1);
            c.lookAt(look ?? new THREE.Vector3());
            c.updateMatrixWorld(true);
            c.updateProjectionMatrix();
            return c;
        };
        const round = (b) => b && Object.fromEntries(Object.entries(b).map(([k, v]) => [k, +v.toFixed(3)]));
        /** The bounds of what a 201 × 201 raycast of the screen hits (longitudes from the box's own middle) */
        const dense = (c, middle) => {
            const ray = new THREE.Raycaster();
            const sphere = new THREE.Sphere(new THREE.Vector3(), 1);
            const p = new THREE.Vector3();
            let [w, e, s, n] = [Infinity, -Infinity, Infinity, -Infinity];
            for (let i = 0; i <= 200; i++) {
                for (let j = 0; j <= 200; j++) {
                    ray.setFromCamera(new THREE.Vector2(-1 + i / 100, -1 + j / 100), c);
                    if (!ray.ray.intersectSphere(sphere, p)) continue;
                    const lon = ((((Math.atan2(p.x, p.z) * DEG - middle + 180) % 360) + 360) % 360) - 180 + middle;
                    const lat = Math.asin(p.y) * DEG;
                    [w, e, s, n] = [Math.min(w, lon), Math.max(e, lon), Math.min(s, lat), Math.max(n, lat)];
                }
            }
            return { west: w, east: e, south: s, north: n };
        };
        const far = visibleBox(camera(0, 0, 3.2));
        const down = [3000, 637, 125].map((km) => {
            const c = camera(10, 46, 1 + km / 6371, dir(10, 46));
            const box = visibleBox(c);
            return { km, box: round(box), dense: round(dense(c, 10)) };
        });
        // Orthographic, its frustum half a radius high: the poles off screen
        const ortho = new THREE.OrthographicCamera(-2, 2, 0.5, -0.5, 0.1, 100);
        ortho.position.set(0, 0, 5);
        ortho.lookAt(0, 0, 0);
        ortho.updateMatrixWorld(true);
        ortho.updateProjectionMatrix();
        const away = camera(0, 0, 3);
        away.lookAt(0, 0, 10);
        away.updateMatrixWorld(true);
        // Straight down on the equator from 637 km, 16:9
        const equator = visibleBox(camera(0, 0, 1 + 637 / 6371, dir(0, 0), 16 / 9));
        return {
            far: round(far),
            cap: Math.acos(1 / 3.2) * DEG,
            down,
            equator: round(equator),
            pole: round(visibleBox(camera(0, 60, 2.5))),
            across: round(visibleBox(camera(179, 0, 1.1, dir(179, 0)))),
            ortho: round(visibleBox(ortho)),
            under: visibleBox(camera(0, 0, 0.99, dir(0, 1))),
            away: visibleBox(away),
        };
    });
    // From far the whole near cap: ±acos(1 / d) both ways
    for (const side of ['east', 'north']) expect(r.far[side]).toBeCloseTo(r.cap, 2);
    for (const side of ['west', 'south']) expect(r.far[side]).toBeCloseTo(-r.cap, 2);
    // Looking down: everything the dense raycast hits inside the box; where the globe fills the screen (637 and
    // 125 km) no wider than it; smaller the closer
    for (const { km, box, dense } of r.down) {
        expect(box.west).toBeLessThanOrEqual(dense.west + 0.02);
        expect(box.east).toBeGreaterThanOrEqual(dense.east - 0.02);
        expect(box.south).toBeLessThanOrEqual(dense.south + 0.02);
        expect(box.north).toBeGreaterThanOrEqual(dense.north - 0.02);
        if (km < 1000) {
            expect(box.east - box.west).toBeLessThan((dense.east - dense.west) * 1.01 + 0.02);
            expect(box.north - box.south).toBeLessThan((dense.north - dense.south) * 1.01 + 0.02);
        }
    }
    const widths = r.down.map(({ box }) => box.east - box.west);
    expect(widths[0]).toBeGreaterThan(widths[1]);
    expect(widths[1]).toBeGreaterThan(widths[2]);
    // Straight down on the equator from 637 km, 60° 16:9: about 12.5° wide (the strategies page's L7 row, read on the
    // screen's middle row; its corners reach a little farther), about 7° high
    expect(r.equator.east - r.equator.west).toBeGreaterThan(12);
    expect(r.equator.east - r.equator.west).toBeLessThan(13.5);
    expect(r.equator.north - r.equator.south).toBeGreaterThan(6.5);
    expect(r.equator.north - r.equator.south).toBeLessThan(7.5);
    // The north pole on screen: every longitude, to the pole
    expect(r.pole).toMatchObject({ west: -180, east: 180, north: 90 });
    expect(r.pole.south).toBeLessThan(40);
    // Across 180°: its west past its east, the middle at 179°E
    expect(r.across.west).toBeGreaterThan(r.across.east);
    expect(r.across.west).toBeGreaterThan(170);
    expect(r.across.east).toBeLessThan(-170);
    // Orthographic: the half facing it, cut by its frustum's height (±0.5 of the unit globe: ±30° of latitude)
    expect(r.ortho).toMatchObject({ west: -90, east: 90, south: -30, north: 30 });
    // Under sea level, looking away: nothing
    expect(r.under).toBeNull();
    expect(r.away).toBeNull();
});
