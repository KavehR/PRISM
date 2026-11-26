/**
 * The drawn ground round the camera (src/app/CameraGround.js, Kaveh 2026-11-26, the camera round): the nearest ground
 * to a point above it or beneath it (the near plane's "Ground distance"), where a ray first meets it from either side
 * (the wheel's "By ground distance", + past its max: "Camera goes on"), nothing outside the box or where the clipping
 * cuts; on the plane and on the globe, a seabed below the unit sphere too.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__camera-ground-harness.html`;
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

test('on the plane: the nearest ground above it and beneath it, a wall beside it; a ray meets it from either side, never outside its box or where the clipping cuts', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const g = await import('../../src/app/CameraGround.js');
        // A seabed 100 m deep, a plateau 400 m high east of 0.2°; a metre 1e-3 units up and down, a degree a unit
        const layer = {
            elevationAt: (lon) => (lon >= 0.2 ? 400 : -100),
            clipKeeps: (lon, lat) => !(lon < -5 && lat > 5),
        };
        const ground = {
            plane: true,
            layer,
            relief: { y0: 0, minZ: -1000, maxZ: 1000, up: 1e-3, down: 1e-3 },
            place: { lon: 0, lat: 0, s: 1 },
            box: { west: -10, east: 10, south: -10, north: 10 },
        };
        const down = { x: 0, y: -1, z: 0 };
        const up = { x: 0, y: 1, z: 0 };
        const east = { x: 1, y: 0, z: 0 };
        // Down and east at 45°
        const slant = { x: Math.SQRT1_2, y: -Math.SQRT1_2, z: 0 };
        return {
            above: g.nearestGround(ground, { x: -1, y: 0.5, z: 0 }),
            beneath: g.nearestGround(ground, { x: -1, y: -0.5, z: 0 }),
            byEdge: g.nearestGround(ground, { x: 0.1, y: 0.5, z: 0 }),
            offBox: g.nearestGround(ground, { x: 30, y: 0.5, z: 0 }),
            under: g.planeGroundY(ground, -1, 0),
            downHit: g.groundAlong(ground, { x: -1, y: 0.5, z: 0 }, down, 1e-6, 10),
            upHit: g.groundAlong(ground, { x: -1, y: -0.5, z: 0 }, up, 1e-6, 10),
            skyHit: g.groundAlong(ground, { x: -1, y: 0.5, z: 0 }, up, 1e-6, 10),
            wallHit: g.groundAlong(ground, { x: 0, y: 0.2, z: 0 }, east, 1e-6, 10),
            fromOutside: g.groundAlong(ground, { x: -12, y: 2.1, z: 0 }, slant, 1e-6, 20),
            // Above where the clipping cuts (west of 5°W, north of 5°N: z below −5): no ground there
            cut: g.nearestGround(ground, { x: -7, y: 0.5, z: -7 }),
            cutHit: g.groundAlong(ground, { x: -7, y: 0.5, z: -7 }, down, 1e-6, 10),
            place: g.placeOf(ground, 2, 0, -3),
        };
    });
    // Straight over or under a flat seabed: its height there
    expect(r.under).toBeCloseTo(-0.1, 12);
    expect(r.above).toBeCloseTo(0.6, 9);
    expect(r.beneath).toBeCloseTo(0.4, 9);
    // The plateau's edge (0.2, 0.4) 0.14 away beside it: found by its rings, much nearer than the seabed 0.6 under it
    expect(r.byEdge).toBeLessThan(0.2);
    expect(r.byEdge).toBeGreaterThan(0.14);
    expect(r.offBox).toBe(Infinity);
    expect(r.downHit).toBeCloseTo(0.6, 7);
    expect(r.upHit).toBeCloseTo(0.4, 7);
    expect(r.skyHit).toBe(null);
    expect(r.wallHit).toBeCloseTo(0.2, 7);
    // Into the box from outside it (west of 10°W), above the seabed: met at y −0.1, 2.2 down a 45° ray
    expect(r.fromOutside).toBeCloseTo(2.2 * Math.SQRT2, 6);
    expect(r.cut).toBe(Infinity);
    expect(r.cutHit).toBe(null);
    expect(r.place).toEqual({ lon: 2, lat: 3 });
});

test('on the globe: a seabed 3 km deep drawn below the unit sphere, met from above and from beneath; its lowest ground; the box', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const g = await import('../../src/app/CameraGround.js');
        const metre = 1 / 6371000;
        // 40×: 40 × 8.33e-8 globe radii a metre; the terrain's sea level 1.005
        const relief = { radius: 1.005, minZ: -6000, maxZ: 6000, up: 40 * 8.333e-8, down: 40 * 8.333e-8 };
        const ground = {
            plane: false,
            layer: { elevationAt: () => -3000, clipKeeps: () => true },
            relief,
            box: { west: -180, east: 180, south: -90, north: 90 },
        };
        const seabed = 1.005 - 3000 * relief.down;
        const narrow = { ...ground, box: { west: 10, east: 20, south: -5, north: 5 } };
        return {
            seabed,
            lowest: g.lowestRadius(ground),
            far: g.nearestGround(ground, { x: 0, y: 0, z: 1.2 }),
            close: g.nearestGround(ground, { x: 0, y: 0, z: seabed + 100 * metre }) / metre,
            beneath: g.nearestGround(ground, { x: 0, y: 0, z: seabed - 50 * metre }) / metre,
            downHit: g.groundAlong(ground, { x: 0, y: 0, z: 1.2 }, { x: 0, y: 0, z: -1 }, 1e-9, 5),
            upHit:
                g.groundAlong(ground, { x: 0, y: 0, z: seabed - 50 * metre }, { x: 0, y: 0, z: 1 }, metre / 8, 5) /
                metre,
            // 0°E is outside a box 10°E to 20°E: nothing under the camera, nothing met straight down
            outside: g.nearestGround(narrow, { x: 0, y: 0, z: 1.001 }),
            outsideHit: g.groundAlong(narrow, { x: 0, y: 0, z: 1.2 }, { x: 0, y: 0, z: -1 }, 1e-9, 0.25),
            place: g.placeOf(ground, Math.SQRT1_2, 0, Math.SQRT1_2),
        };
    });
    expect(r.seabed).toBeLessThan(1);
    expect(r.lowest).toBeCloseTo(1.005 - 6000 * 40 * 8.333e-8, 12);
    expect(r.far).toBeCloseTo(1.2 - r.seabed, 9);
    expect(r.close).toBeCloseTo(100, 4);
    expect(r.beneath).toBeCloseTo(50, 4);
    expect(r.downHit).toBeCloseTo(1.2 - r.seabed, 9);
    expect(r.upHit).toBeCloseTo(50, 4);
    expect(r.outside).toBe(Infinity);
    expect(r.outsideHit).toBe(null);
    expect(r.place.lon).toBeCloseTo(45, 9);
    expect(r.place.lat).toBeCloseTo(0, 9);
});
