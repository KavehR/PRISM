/**
 * Unit tests for FlightNavigation and DesktopInput (streaming flight).
 *
 * Uses tests/unit/harness.html with an injected import map so that
 * FlightNavigation's bare `import * as THREE from 'three'` resolves
 * against the real Three.js module.  No GEBCO tiles or flight page
 * are loaded — pure logic and DOM-input tests only.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const HARNESS_URL      = `${APP_BASE}/tests/unit/harness.html`;
const MODULE_URL       = `${APP_BASE}/src/spinoffs/bathymetric-flight/FlightNavigation.js`;
const INPUT_MODULE_URL = `${APP_BASE}/src/spinoffs/bathymetric-flight/DesktopInput.js`;

const IMPORT_MAP = JSON.stringify({
    imports: {
        'three':         `${APP_BASE}/libs/three.js-master/build/three.module.min.js`,
        'three/addons/': `${APP_BASE}/libs/three.js-master/examples/jsm/`,
    },
});

async function gotoHarness(page) {
    await page.route('**/tests/unit/harness.html', async route => {
        const response = await route.fetch();
        const body = await response.text();
        const injected = body.replace('</head>',
            `<script type="importmap">${IMPORT_MAP}</script>\n</head>`);
        await route.fulfill({ body: injected, headers: response.headers() });
    });
    await page.goto(HARNESS_URL, { waitUntil: 'domcontentloaded', timeout: 15000 });
}

async function setupNav(page, opts = {}) {
    await page.evaluate(async ({ moduleUrl, opts }) => {
        const THREE = await import('three');
        const { FlightNavigation } = await import(moduleUrl);
        const cam = new THREE.PerspectiveCamera(70, 1, 0.01, 100);
        cam.quaternion.identity();
        // Constructor sets camera position to (0, cameraY, 0)
        window._t = {
            nav: new FlightNavigation(cam, opts),
            cam,
            THREE,
        };
    }, { moduleUrl: MODULE_URL, opts });
}

async function setupNavWithInput(page, opts = {}) {
    await page.evaluate(async ({ moduleUrl, inputUrl, opts }) => {
        const THREE = await import('three');
        const { FlightNavigation } = await import(moduleUrl);
        const { DesktopInput } = await import(inputUrl);
        const cam = new THREE.PerspectiveCamera(70, 1, 0.01, 100);
        cam.quaternion.identity();
        const canvas = document.createElement('canvas');
        canvas.width = 800;
        canvas.height = 600;
        document.body.appendChild(canvas);
        const nav = new FlightNavigation(cam, opts);
        const input = new DesktopInput(canvas, nav, {});
        window._t = { nav, cam, THREE, input, canvas, DesktopInput };
    }, { moduleUrl: MODULE_URL, inputUrl: INPUT_MODULE_URL, opts });
}

async function readState(page) {
    return page.evaluate(() => {
        const { nav, cam } = window._t;
        return {
            pos: { x: cam.position.x, y: cam.position.y, z: cam.position.z },
            quat: { x: cam.quaternion.x, y: cam.quaternion.y,
                     z: cam.quaternion.z, w: cam.quaternion.w },
            speed: nav.forwardSpeed,
            paused: nav.paused,
            frozen: nav._frozen,
            geoLat: nav.geoLat,
            geoLon: nav.geoLon,
            heading: nav.heading,
            viewScale: nav.viewScale,
            latLimit: nav.latLimit,
            yawInput: nav._yawInput,
        };
    });
}

test.describe('FlightNavigation', () => {
    test.describe.configure({ mode: 'serial' });

    test.beforeEach(async ({ page }) => {
        await gotoHarness(page);
    });

    test('forward speed is maintained and moves geographic center', async ({ page }) => {
        // Default heading=0 (north): forward increases latitude
        await setupNav(page, { startLat: 0, startLon: 0, startHeading: 0 });
        let s = await readState(page);
        expect(s.speed).toBe(0);
        const startLat = s.geoLat;

        await page.evaluate(() => {
            const { nav } = window._t;
            nav.increaseSpeed();
            nav.increaseSpeed(); // 1.0 km/s
        });
        s = await readState(page);
        expect(s.speed).toBe(1.0);

        // 10 steps of 0.1s = 1s at 1 km/s = 1 km north
        await page.evaluate(() => {
            const { nav } = window._t;
            for (let i = 0; i < 10; i++) nav.update(0.1);
        });
        s = await readState(page);
        // 1 km / 111.32 km/deg ≈ 0.00898 degrees
        expect(s.geoLat - startLat).toBeCloseTo(0.00898, 4);
        expect(s.speed).toBe(1.0); // maintained
        // Camera stays fixed
        expect(s.pos.x).toBe(0);
        expect(s.pos.y).toBe(2);
        expect(s.pos.z).toBe(0);
    });

    test('space stops all motion and freezes input', async ({ page }) => {
        await setupNav(page);

        await page.evaluate(() => {
            const { nav } = window._t;
            nav.increaseSpeed();
            nav.increaseSpeed();
            nav.increaseSpeed();
        });
        let s = await readState(page);
        expect(s.speed).toBe(1.5);

        await page.evaluate(() => window._t.nav.stop());
        s = await readState(page);
        expect(s.speed).toBe(0);
        expect(s.frozen).toBe(true);

        await page.evaluate(() => window._t.nav.increaseSpeed());
        s = await readState(page);
        expect(s.speed).toBe(0);

        await page.evaluate(() => {
            window._t.nav.unfreeze();
            window._t.nav.increaseSpeed();
        });
        s = await readState(page);
        expect(s.speed).toBe(0.5);
    });

    test('pause halts geographic movement', async ({ page }) => {
        await setupNav(page, { startLat: 10, startLon: 20, startHeading: 0 });

        await page.evaluate(() => {
            const { nav } = window._t;
            nav.increaseSpeed();
            nav.increaseSpeed();
        });
        let s = await readState(page);
        expect(s.speed).toBe(1.0);

        await page.evaluate(() => window._t.nav.togglePause());
        s = await readState(page);
        expect(s.paused).toBe(true);

        const latBefore = s.geoLat;
        await page.evaluate(() => {
            for (let i = 0; i < 60; i++) window._t.nav.update(1 / 60);
        });
        s = await readState(page);
        expect(s.geoLat).toBe(latBefore);

        await page.evaluate(() => window._t.nav.togglePause());
        s = await readState(page);
        expect(s.paused).toBe(false);
    });

    test('free orientation: pitch does not level', async ({ page }) => {
        await setupNav(page);

        await page.evaluate(() => {
            const { nav } = window._t;
            const pitchRad = Math.PI / 4;
            nav.applyMouseDelta(0, pitchRad / nav.mouseSensitivity);
        });
        let s = await readState(page);
        expect(Math.abs(s.quat.x)).toBeGreaterThan(0.3);

        await page.evaluate(() => {
            for (let i = 0; i < 60; i++) window._t.nav.update(1 / 60);
        });
        s = await readState(page);
        expect(Math.abs(s.quat.x)).toBeGreaterThan(0.3);
    });

    test('free roll survives multiple updates', async ({ page }) => {
        await setupNav(page);

        await page.evaluate(() => {
            const { nav } = window._t;
            nav.setRoll(1);
            for (let i = 0; i < 10; i++) nav.update(0.1);
            nav.setRoll(0);
        });
        let s = await readState(page);
        const rollZ = s.quat.z;
        expect(Math.abs(rollZ)).toBeGreaterThan(0.3);

        await page.evaluate(() => {
            for (let i = 0; i < 60; i++) window._t.nav.update(1 / 60);
        });
        s = await readState(page);
        expect(Math.abs(s.quat.z)).toBeCloseTo(Math.abs(rollZ), 2);
    });

    test('no drift: zero speed means no geographic movement', async ({ page }) => {
        await setupNav(page, { startLat: 30, startLon: 50 });
        const initial = await readState(page);

        await page.evaluate(() => {
            for (let i = 0; i < 120; i++) window._t.nav.update(1 / 60);
        });
        const s = await readState(page);
        expect(s.geoLat).toBe(initial.geoLat);
        expect(s.geoLon).toBe(initial.geoLon);
    });

    test('long frame is capped', async ({ page }) => {
        // heading=0 (north), speed=0.5 km/s, maxDt=0.1
        await setupNav(page, { maxDt: 0.1, startLat: 0, startLon: 0, startHeading: 0 });

        await page.evaluate(() => {
            const { nav } = window._t;
            nav.increaseSpeed(); // 0.5 km/s
            nav.update(5.0);     // capped to 0.1s
        });
        const s = await readState(page);
        // 0.5 km/s * 0.1s = 0.05 km = 0.05/111.32 ≈ 0.000449 degrees
        expect(s.geoLat).toBeCloseTo(0.000449, 5);
    });

    test('goHome restores initial geographic state', async ({ page }) => {
        await setupNav(page, { startLat: 42.9, startLon: 5.9, startHeading: 1.0, startViewScale: 30 });
        const home = await readState(page);

        await page.evaluate(() => {
            const { nav } = window._t;
            nav.increaseSpeed();
            nav.increaseSpeed();
            for (let i = 0; i < 20; i++) nav.update(0.05);
            nav.applyMouseDelta(100, 50);
            nav.setZoom(-1);
            for (let i = 0; i < 10; i++) nav.update(0.1);
        });

        await page.evaluate(() => window._t.nav.goHome());
        const s = await readState(page);
        expect(s.geoLat).toBeCloseTo(home.geoLat, 6);
        expect(s.geoLon).toBeCloseTo(home.geoLon, 6);
        expect(s.heading).toBeCloseTo(home.heading, 6);
        expect(s.viewScale).toBeCloseTo(home.viewScale, 6);
        expect(s.speed).toBe(0);
    });

    test('getState returns current geographic state', async ({ page }) => {
        await setupNav(page, { startLat: 42.45, startLon: 6.35, startHeading: 1.5, startViewScale: 20 });

        const state = await page.evaluate(() => window._t.nav.getState());
        expect(state.lat).toBeCloseTo(42.45, 4);
        expect(state.lon).toBeCloseTo(6.35, 4);
        expect(state.heading).toBeCloseTo(1.5, 4);
        expect(state.viewScale).toBeCloseTo(20, 4);
        expect(state.speed).toBe(0);
    });

    test('zoom changes view scale', async ({ page }) => {
        await setupNav(page, { startViewScale: 30, zoomRate: 2.0, minViewScale: 1, maxViewScale: 100 });

        await page.evaluate(() => {
            const { nav } = window._t;
            nav.setZoom(-1); // zoom in
            for (let i = 0; i < 30; i++) nav.update(1 / 60); // 0.5s
            nav.setZoom(0);
        });
        let s = await readState(page);
        expect(s.viewScale).toBeLessThan(30);
        expect(s.viewScale).toBeGreaterThan(1);

        const narrowScale = s.viewScale;
        await page.evaluate(() => {
            const { nav } = window._t;
            nav.setZoom(+1); // zoom out
            for (let i = 0; i < 60; i++) nav.update(1 / 60); // 1s
            nav.setZoom(0);
        });
        s = await readState(page);
        expect(s.viewScale).toBeGreaterThan(narrowScale);
    });

    test('wheel adjusts speed through zero into negative', async ({ page }) => {
        await setupNav(page);

        await page.evaluate(() => window._t.nav.adjustSpeedWheel(-100));
        let s = await readState(page);
        expect(s.speed).toBe(0.25);

        await page.evaluate(() => window._t.nav.adjustSpeedWheel(100));
        s = await readState(page);
        expect(s.speed).toBe(0);

        await page.evaluate(() => window._t.nav.adjustSpeedWheel(100));
        s = await readState(page);
        expect(s.speed).toBe(-0.25);

        await page.evaluate(() => window._t.nav.adjustSpeedWheel(-100));
        s = await readState(page);
        expect(s.speed).toBe(0);
    });

    test('speed clamped to [-maxSpeed, maxSpeed]', async ({ page }) => {
        await setupNav(page, { maxSpeed: 2, speedStep: 1 });

        await page.evaluate(() => {
            const { nav } = window._t;
            nav.increaseSpeed();
            nav.increaseSpeed();
            nav.increaseSpeed();
        });
        let s = await readState(page);
        expect(s.speed).toBe(2);

        await page.evaluate(() => {
            const { nav } = window._t;
            nav.decreaseSpeed();
            nav.decreaseSpeed();
            nav.decreaseSpeed();
        });
        s = await readState(page);
        expect(s.speed).toBe(-1);

        await page.evaluate(() => {
            const { nav } = window._t;
            nav.decreaseSpeed();
            nav.decreaseSpeed();
        });
        s = await readState(page);
        expect(s.speed).toBe(-2);
    });

    test('keyboard yaw rotates geographic heading only, not camera quaternion', async ({ page }) => {
        await setupNav(page, { startHeading: 0, yawSpeed: 2.0 });
        let s = await readState(page);
        const startHeading = s.heading;
        const quatBefore = { ...s.quat };

        await page.evaluate(() => {
            const { nav } = window._t;
            nav.setYaw(+1); // yaw right
            for (let i = 0; i < 10; i++) nav.update(0.1); // 1s at yawSpeed 2.0
            nav.setYaw(0);
        });
        s = await readState(page);
        // 1s * 2.0 rad/s = 2.0 radians clockwise
        expect(s.heading - startHeading).toBeCloseTo(2.0, 1);
        // Rigid parent yaw: camera quaternion must NOT contain world-Y rotation
        expect(s.quat.x).toBeCloseTo(quatBefore.x, 6);
        expect(s.quat.y).toBeCloseTo(quatBefore.y, 6);
        expect(s.quat.z).toBeCloseTo(quatBefore.z, 6);
        expect(s.quat.w).toBeCloseTo(quatBefore.w, 6);
    });

    test('latitude travel near poles: canonical stays in [-90, 90]', async ({ page }) => {
        await setupNav(page, { startLat: 80, startLon: 0, startHeading: 0 });

        await page.evaluate(() => {
            const { nav } = window._t;
            nav.increaseSpeed();
            nav.increaseSpeed();
            nav.increaseSpeed();
            nav.increaseSpeed(); // 2 km/s north
            for (let i = 0; i < 100; i++) nav.update(0.1); // 10s = 20km
        });
        let s = await readState(page);
        // Raw lat is continuous; canonical wraps into [-90, 90]
        expect(s.geoLat).toBeGreaterThan(80);
        const r1 = await page.evaluate(() => window._t.nav.canonLat);
        expect(r1).toBeGreaterThanOrEqual(-90);
        expect(r1).toBeLessThanOrEqual(90);

        // Head south from near south pole
        await page.evaluate(() => {
            const { nav } = window._t;
            nav.geoLat = -89;
            nav.heading = Math.PI; // heading south
            for (let i = 0; i < 100; i++) nav.update(0.1);
        });
        s = await readState(page);
        const r2 = await page.evaluate(() => window._t.nav.canonLat);
        expect(r2).toBeGreaterThanOrEqual(-90);
        expect(r2).toBeLessThanOrEqual(90);
    });

    test('zoom uses shared ViewportManager.zoomFactor', async ({ page }) => {
        await setupNav(page, { startViewScale: 30, zoomRate: 2.0, maxDt: 1.0 });

        const result = await page.evaluate(async ({ vmUrl }) => {
            const { ViewportManager } = await import(vmUrl);
            const { nav } = window._t;

            // Verify the static method produces the correct exponential factor
            const dt = 0.5;
            const staticFactor = ViewportManager.zoomFactor(-1, 2.0, dt);
            const expected = Math.exp(-1 * 2.0 * dt);

            // Apply zoom via nav (uses ViewportManager.zoomFactor internally)
            nav.setZoom(-1);
            nav.update(dt);
            nav.setZoom(0);

            const scaleAfterIn = nav.viewScale;

            // Round-trip: zoom out by same amount
            nav.setZoom(+1);
            nav.update(dt);
            nav.setZoom(0);

            return {
                staticFactor,
                expectedFactor: expected,
                match: Math.abs(staticFactor - expected) < 1e-10,
                viewScaleAfterIn: scaleAfterIn,
                viewScaleExpectedIn: 30 * expected,
                viewScaleAfterOut: nav.viewScale,
                viewScaleExpectedOut: 30,
            };
        }, { vmUrl: `${APP_BASE}/src/app/ViewportManager.js` });

        // Static method matches the expected exponential formula
        expect(result.match).toBe(true);
        // Flight navigation uses ViewportManager.zoomFactor internally
        expect(result.viewScaleAfterIn).toBeCloseTo(result.viewScaleExpectedIn, 4);
        // Round-trip restores original
        expect(result.viewScaleAfterOut).toBeCloseTo(result.viewScaleExpectedOut, 4);
    });

    test('heading-based movement: east heading moves longitude', async ({ page }) => {
        await setupNav(page, { startLat: 0, startLon: 0, startHeading: Math.PI / 2 });

        await page.evaluate(() => {
            const { nav } = window._t;
            nav.increaseSpeed();
            nav.increaseSpeed(); // 1.0 km/s
            for (let i = 0; i < 10; i++) nav.update(0.1); // 1s, 1km east
        });
        const s = await readState(page);
        expect(s.geoLon).toBeGreaterThan(0.008);
        expect(Math.abs(s.geoLat)).toBeLessThan(0.0001); // no north/south drift
    });

    test('explicit pitch/roll: Rx(pitch)*Rz(roll) with no world-Y component', async ({ page }) => {
        await setupNav(page, { startHeading: 1.5 });

        const result = await page.evaluate(() => {
            const { nav, cam } = window._t;
            nav.pitch = -0.4;
            nav.roll = 0.6;
            nav._updateCameraQuaternion();

            const q = cam.quaternion;
            // M[0][2] = 2*(qx*qz + qw*qy) is zero for Rx*Rz (no heading)
            const m02 = 2 * (q.x * q.z + q.w * q.y);
            const cp = Math.cos(-0.4 / 2), sp = Math.sin(-0.4 / 2);
            const cr = Math.cos(0.6 / 2), sr = Math.sin(0.6 / 2);
            return {
                m02,
                qx: q.x, qy: q.y, qz: q.z, qw: q.w,
                expectedW: cp * cr, expectedX: sp * cr,
                expectedY: -sp * sr, expectedZ: cp * sr,
            };
        });

        expect(result.m02).toBeCloseTo(0, 10);
        expect(result.qw).toBeCloseTo(result.expectedW, 8);
        expect(result.qx).toBeCloseTo(result.expectedX, 8);
        expect(result.qy).toBeCloseTo(result.expectedY, 8);
        expect(result.qz).toBeCloseTo(result.expectedZ, 8);
    });

    test('pitch after banking: no world-Y heading in camera', async ({ page }) => {
        await setupNav(page);

        const result = await page.evaluate(() => {
            const { nav, cam } = window._t;
            // Bank right (roll)
            nav.setRoll(1);
            for (let i = 0; i < 10; i++) nav.update(0.1);
            nav.setRoll(0);
            // Then pitch down
            nav.applyMouseDelta(0, 100);

            const q = cam.quaternion;
            const m02 = 2 * (q.x * q.z + q.w * q.y);
            const p = nav.pitch, r = nav.roll;
            const cp = Math.cos(p / 2), sp = Math.sin(p / 2);
            const cr = Math.cos(r / 2), sr = Math.sin(r / 2);
            return {
                m02, heading: nav.heading, pitch: p, roll: r,
                qx: q.x, qy: q.y, qz: q.z, qw: q.w,
                expectedW: cp * cr, expectedX: sp * cr,
                expectedY: -sp * sr, expectedZ: cp * sr,
            };
        });

        expect(result.m02).toBeCloseTo(0, 10);
        expect(result.heading).toBe(0);
        expect(result.pitch).not.toBe(0);
        expect(result.roll).not.toBe(0);
        expect(result.qw).toBeCloseTo(result.expectedW, 8);
        expect(result.qx).toBeCloseTo(result.expectedX, 8);
        expect(result.qy).toBeCloseTo(result.expectedY, 8);
        expect(result.qz).toBeCloseTo(result.expectedZ, 8);
    });

    test('heading change does not affect camera quaternion', async ({ page }) => {
        await setupNav(page, { startHeading: 0 });

        const result = await page.evaluate(() => {
            const { nav, cam } = window._t;
            nav.pitch = -0.3;
            nav.roll = 0.4;
            nav._updateCameraQuaternion();
            const q1 = { x: cam.quaternion.x, y: cam.quaternion.y,
                         z: cam.quaternion.z, w: cam.quaternion.w };
            nav.applyMouseDelta(200, 0);
            const q2 = { x: cam.quaternion.x, y: cam.quaternion.y,
                         z: cam.quaternion.z, w: cam.quaternion.w };
            return { q1, q2, headingChange: nav.heading };
        });

        expect(result.headingChange).toBeCloseTo(0.4, 4);
        expect(result.q2.x).toBeCloseTo(result.q1.x, 8);
        expect(result.q2.y).toBeCloseTo(result.q1.y, 8);
        expect(result.q2.z).toBeCloseTo(result.q1.z, 8);
        expect(result.q2.w).toBeCloseTo(result.q1.w, 8);
    });

    test('goHome restores explicit pitch and roll', async ({ page }) => {
        await setupNav(page, { startLat: 42.9, startLon: 5.9, startHeading: 1.0 });

        const result = await page.evaluate(() => {
            const { nav, cam } = window._t;
            nav.pitch = -0.3;
            nav.roll = 0.2;
            nav._updateCameraQuaternion();
            nav.setHome();
            const homeQ = { x: cam.quaternion.x, y: cam.quaternion.y,
                           z: cam.quaternion.z, w: cam.quaternion.w };

            nav.increaseSpeed();
            for (let i = 0; i < 20; i++) nav.update(0.05);
            nav.applyMouseDelta(100, -50);
            nav.setRoll(1);
            for (let i = 0; i < 10; i++) nav.update(0.1);
            nav.setRoll(0);

            nav.goHome();
            const restoreQ = { x: cam.quaternion.x, y: cam.quaternion.y,
                              z: cam.quaternion.z, w: cam.quaternion.w };
            return {
                restoredPitch: nav.pitch, restoredRoll: nav.roll,
                homeQ, restoreQ,
            };
        });

        expect(result.restoredPitch).toBeCloseTo(-0.3, 8);
        expect(result.restoredRoll).toBeCloseTo(0.2, 8);
        expect(result.restoreQ.x).toBeCloseTo(result.homeQ.x, 8);
        expect(result.restoreQ.y).toBeCloseTo(result.homeQ.y, 8);
        expect(result.restoreQ.z).toBeCloseTo(result.homeQ.z, 8);
        expect(result.restoreQ.w).toBeCloseTo(result.homeQ.w, 8);
    });

    test('default maxSpeed is 1000', async ({ page }) => {
        await setupNav(page);
        const maxSpeed = await page.evaluate(() => window._t.nav.maxSpeed);
        expect(maxSpeed).toBe(1000);
    });

    test('speed clamps at ±1000 via keyboard and wheel', async ({ page }) => {
        await setupNav(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            // Positive ceiling
            nav.forwardSpeed = 999.5;
            nav.increaseSpeed(); // +0.5 → 1000
            const atCeiling = nav.forwardSpeed;
            nav.increaseSpeed(); // clamped
            const pastCeiling = nav.forwardSpeed;
            nav.forwardSpeed = 999.9;
            nav.adjustSpeedWheel(-100); // +0.25 → clamped at 1000
            const wheelCeiling = nav.forwardSpeed;
            nav.adjustSpeedWheel(-100);
            const wheelPast = nav.forwardSpeed;
            nav.decreaseSpeed(); // 1000 - 0.5 = 999.5
            const decreased = nav.forwardSpeed;
            // Negative floor
            nav.forwardSpeed = -999.5;
            nav.decreaseSpeed(); // -0.5 → -1000
            const atFloor = nav.forwardSpeed;
            nav.decreaseSpeed(); // clamped
            const pastFloor = nav.forwardSpeed;
            nav.forwardSpeed = -999.9;
            nav.adjustSpeedWheel(100); // -0.25 → clamped at -1000
            const wheelFloor = nav.forwardSpeed;
            nav.adjustSpeedWheel(100);
            const wheelPastFloor = nav.forwardSpeed;
            nav.increaseSpeed(); // -1000 + 0.5 = -999.5
            const increased = nav.forwardSpeed;
            return {
                atCeiling, pastCeiling, wheelCeiling, wheelPast, decreased,
                atFloor, pastFloor, wheelFloor, wheelPastFloor, increased,
            };
        });
        expect(r.atCeiling).toBe(1000);
        expect(r.pastCeiling).toBe(1000);
        expect(r.wheelCeiling).toBe(1000);
        expect(r.wheelPast).toBe(1000);
        expect(r.decreased).toBe(999.5);
        expect(r.atFloor).toBe(-1000);
        expect(r.pastFloor).toBe(-1000);
        expect(r.wheelFloor).toBe(-1000);
        expect(r.wheelPastFloor).toBe(-1000);
        expect(r.increased).toBe(-999.5);
    });

    test('geographic displacement at 1000 km/s with maxDt cap', async ({ page }) => {
        await setupNav(page, { startLat: 0, startLon: 0, startHeading: 0, maxDt: 0.1 });
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            nav.forwardSpeed = 1000;
            // raw dt=5.0 capped to 0.1 → 100 km north
            nav.update(5.0);
            const lat1 = nav.geoLat;
            for (let i = 0; i < 10; i++) nav.update(0.1);
            return {
                lat1, latFinal: nav.geoLat, lon: nav.geoLon,
                latFinite: isFinite(nav.geoLat),
                lonFinite: isFinite(nav.geoLon),
            };
        });
        // 100 km / 111.32 km/deg ≈ 0.8983°
        expect(r.lat1).toBeCloseTo(0.8983, 3);
        expect(r.lon).toBe(0);
        // 11 frames × 0.8983° ≈ 9.881°
        expect(r.latFinal).toBeCloseTo(9.881, 1);
        expect(r.latFinite).toBe(true);
        expect(r.lonFinite).toBe(true);
    });

    test('high speed near pole: latitude floor prevents Infinity', async ({ page }) => {
        // cos(89.5°) ≈ 0.00873 < 0.01 → floored to 0.01
        await setupNav(page, { startLat: 89.5, startLon: 100, startHeading: Math.PI / 2 });
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            nav.forwardSpeed = 1000;
            for (let i = 0; i < 3; i++) nav.update(0.1);
            return {
                lat: nav.geoLat, lon: nav.geoLon,
                canonLat: nav.canonLat, canonLon: nav.canonLon,
                latFinite: isFinite(nav.geoLat),
                lonFinite: isFinite(nav.geoLon),
                canonLatInRange: nav.canonLat >= -90 && nav.canonLat <= 90,
                canonLonInRange: nav.canonLon >= -180 && nav.canonLon < 180,
            };
        });
        expect(r.latFinite).toBe(true);
        expect(r.lonFinite).toBe(true);
        // Raw coords are continuous (may exceed ±90/±180); canonical wraps
        expect(r.canonLatInRange).toBe(true);
        expect(r.canonLonInRange).toBe(true);
        // Heading east at 1000 km/s from lon 100: raw lon must increase
        expect(r.lon).toBeGreaterThan(100);
    });

    test('dateline wrap at high speed', async ({ page }) => {
        await setupNav(page, { startLat: 0, startLon: 179.5, startHeading: Math.PI / 2 });
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            nav.forwardSpeed = 1000;
            nav.update(0.1); // 100 km east → dLon ≈ 0.898°, 179.5+0.898 > 180
            return { lon: nav.geoLon, canonLon: nav.canonLon };
        });
        // Raw longitude is continuous: 179.5 + 0.898 > 180
        expect(r.lon).toBeGreaterThan(180);
        // Canonical longitude wraps into [-180, 180)
        expect(r.canonLon).toBeCloseTo(-179.602, 2);
    });

    test('stop and goHome reset from high speed', async ({ page }) => {
        await setupNav(page, { startLat: 42.9, startLon: 5.9 });
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            nav.forwardSpeed = 1000;
            nav.stop();
            const afterStop = nav.forwardSpeed;
            nav.unfreeze();
            nav.forwardSpeed = 1000;
            for (let i = 0; i < 5; i++) nav.update(0.1);
            nav.goHome();
            return {
                afterStop, afterHome: nav.forwardSpeed,
                lat: nav.geoLat, lon: nav.geoLon,
            };
        });
        expect(r.afterStop).toBe(0);
        expect(r.afterHome).toBe(0);
        expect(r.lat).toBeCloseTo(42.9, 4);
        expect(r.lon).toBeCloseTo(5.9, 4);
    });

    // ── Signed speed domain [-1000, +1000] ──────────────────────────

    test('single S from zero: speed -0.5; S taps cross zero from positive', async ({ page }) => {
        await setupNav(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            // Single S from zero
            nav.decreaseSpeed();
            const fromZero = nav.forwardSpeed;
            // Reset to +1.0
            nav.forwardSpeed = 1.0;
            nav.decreaseSpeed(); // +0.5
            const step1 = nav.forwardSpeed;
            nav.decreaseSpeed(); // 0
            const step2 = nav.forwardSpeed;
            nav.decreaseSpeed(); // -0.5
            const step3 = nav.forwardSpeed;
            return { fromZero, step1, step2, step3 };
        });
        expect(r.fromZero).toBe(-0.5);
        expect(r.step1).toBe(0.5);
        expect(r.step2).toBe(0);
        expect(r.step3).toBe(-0.5);
    });

    test('W from negative increases toward positive', async ({ page }) => {
        await setupNav(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            nav.forwardSpeed = -3;
            nav.increaseSpeed(); // -2.5
            const after1 = nav.forwardSpeed;
            for (let i = 0; i < 6; i++) nav.increaseSpeed(); // +0.5
            const after7 = nav.forwardSpeed;
            return { after1, after7 };
        });
        expect(r.after1).toBe(-2.5);
        expect(r.after7).toBe(0.5);
    });

    test('signed displacement: ±speed at same state, heading 0 and oblique', async ({ page }) => {
        await setupNav(page, { startLat: 10, startLon: 20, startHeading: 0, maxDt: 0.1 });
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            const S = { lat: nav.geoLat, lon: nav.geoLon, h: nav.heading };
            // +1000 for one capped frame, heading north
            nav.forwardSpeed = 1000;
            nav.update(5.0);
            const posN = { lat: nav.geoLat, lon: nav.geoLon };
            // Reset exact same state, -1000
            nav.geoLat = S.lat; nav.geoLon = S.lon;
            nav.forwardSpeed = -1000;
            nav.update(5.0);
            const negN = { lat: nav.geoLat, lon: nav.geoLon };
            // Oblique heading (PI/4 = NE): exercises longitude
            nav.heading = Math.PI / 4;
            nav.geoLat = S.lat; nav.geoLon = S.lon;
            nav.forwardSpeed = 1000;
            nav.update(5.0);
            const posNE = { lat: nav.geoLat, lon: nav.geoLon };
            nav.geoLat = S.lat; nav.geoLon = S.lon;
            nav.forwardSpeed = -1000;
            nav.update(5.0);
            const negNE = { lat: nav.geoLat, lon: nav.geoLon };
            return { S, posN, negN, posNE, negNE };
        });
        // Heading north: lat changes, lon unchanged
        const dLatPos = r.posN.lat - r.S.lat;
        const dLatNeg = r.negN.lat - r.S.lat;
        expect(dLatPos).toBeGreaterThan(0);
        expect(dLatNeg).toBeCloseTo(-dLatPos, 6);
        expect(r.posN.lon).toBeCloseTo(r.S.lon, 8);
        expect(r.negN.lon).toBeCloseTo(r.S.lon, 8);
        // Oblique NE: both lat and lon change with opposite sign
        expect(r.posNE.lat - r.S.lat).toBeGreaterThan(0);
        expect(r.negNE.lat - r.S.lat).toBeCloseTo(-(r.posNE.lat - r.S.lat), 6);
        expect(r.posNE.lon - r.S.lon).toBeGreaterThan(0);
        expect(r.negNE.lon - r.S.lon).toBeCloseTo(-(r.posNE.lon - r.S.lon), 6);
    });

    test('held S ramp crosses zero: frame-rate independent at 30/60/120 Hz', async ({ page }) => {
        // maxSpeed=1000 (default), start at +5. S held for 2.3s (0.3 delay + 2s active).
        // At 2s active the ramp integral ≈ 33.5, well below maxSpeed=1000 saturation.
        await setupNav(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            const results = {};
            for (const hz of [30, 60, 120]) {
                nav.forwardSpeed = 5;
                nav.startSpeedHold(-1);
                const steps = Math.round(2.3 * hz);
                const dt = 1 / hz;
                for (let i = 0; i < steps; i++) nav.update(dt);
                results[`s${hz}`] = nav.forwardSpeed;
                nav.stopSpeedHold();
            }
            return results;
        });
        // All three must have crossed zero
        expect(r.s30).toBeLessThan(0);
        expect(r.s60).toBeLessThan(0);
        expect(r.s120).toBeLessThan(0);
        // Frame-rate independence: analytic integral → mathematically identical below saturation
        expect(r.s30).toBeCloseTo(r.s60, 8);
        expect(r.s60).toBeCloseTo(r.s120, 8);
        // Not saturated at -1000
        expect(r.s30).toBeGreaterThan(-100);
    });

    test('negative speed maintained across update frames', async ({ page }) => {
        await setupNav(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            nav.forwardSpeed = -5;
            for (let i = 0; i < 60; i++) nav.update(1 / 60);
            return { speed: nav.forwardSpeed };
        });
        expect(r.speed).toBe(-5);
    });

    test('held W ramp crosses zero from negative: frame-rate independent', async ({ page }) => {
        await setupNav(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            const results = {};
            for (const hz of [30, 60, 120]) {
                nav.forwardSpeed = -5;
                nav.startSpeedHold(+1); // W held
                const steps = Math.round(2.3 * hz);
                const dt = 1 / hz;
                for (let i = 0; i < steps; i++) nav.update(dt);
                results[`s${hz}`] = nav.forwardSpeed;
                nav.stopSpeedHold();
            }
            return results;
        });
        expect(r.s30).toBeGreaterThan(0);
        expect(r.s60).toBeGreaterThan(0);
        expect(r.s120).toBeGreaterThan(0);
        expect(r.s30).toBeCloseTo(r.s60, 8);
        expect(r.s60).toBeCloseTo(r.s120, 8);
        expect(r.s30).toBeLessThan(100);
    });

    test('negative speed: stop resets to 0, goHome restores, pause preserves', async ({ page }) => {
        await setupNav(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            // stop from negative
            nav.forwardSpeed = -50;
            nav.stop();
            const afterStop = nav.forwardSpeed;
            // goHome from negative
            nav.unfreeze();
            nav.forwardSpeed = -50;
            for (let i = 0; i < 5; i++) nav.update(0.1);
            const latMoved = nav.geoLat;
            nav.goHome();
            const afterHome = nav.forwardSpeed;
            const latHome = nav.geoLat;
            // pause preserves negative
            nav.forwardSpeed = -20;
            nav.togglePause();
            const afterPause = nav.forwardSpeed;
            nav.togglePause(); // resume
            const afterResume = nav.forwardSpeed;
            return { afterStop, afterHome, latMoved, latHome, afterPause, afterResume };
        });
        expect(r.afterStop).toBe(0);
        expect(r.afterHome).toBe(0);
        expect(r.latMoved).toBeLessThan(r.latHome);
        expect(r.afterPause).toBe(-20);
        expect(r.afterResume).toBe(-20);
    });
});

test.describe('DesktopInput', () => {
    test.describe.configure({ mode: 'serial' });

    test.beforeEach(async ({ page }) => {
        await gotoHarness(page);
    });

    // Pause is the P key only: focus / visibility loss must neither pause
    // nor stop the flight — they only drop held keys.
    test('blur keeps flight running and does not pause', async ({ page }) => {
        await setupNavWithInput(page);

        await page.evaluate(() => {
            const { nav } = window._t;
            nav.increaseSpeed();
            nav.increaseSpeed();
        });
        expect(await page.evaluate(() => window._t.nav.forwardSpeed)).toBe(1.0);

        await page.evaluate(() => window.dispatchEvent(new Event('blur')));

        const after = await page.evaluate(() => ({
            speed: window._t.nav.forwardSpeed,
            paused: window._t.nav.paused,
        }));
        expect(after.speed).toBe(1.0);
        expect(after.paused).toBe(false);
    });

    test('visibility hidden keeps flight running and does not pause', async ({ page }) => {
        await setupNavWithInput(page);

        await page.evaluate(() => window._t.nav.increaseSpeed());

        await page.evaluate(() => {
            Object.defineProperty(document, 'hidden', { value: true, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
        });

        const after = await page.evaluate(() => ({
            speed: window._t.nav.forwardSpeed,
            paused: window._t.nav.paused,
        }));
        expect(after.speed).toBe(0.5);
        expect(after.paused).toBe(false);
    });

    test('blur releases held axis keys', async ({ page }) => {
        await setupNavWithInput(page);

        const result = await page.evaluate(() => {
            const { nav } = window._t;
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyA', bubbles: true }));
            const lateralHeld = nav._lateralInput;
            window.dispatchEvent(new Event('blur'));
            return { lateralHeld, lateralAfterBlur: nav._lateralInput };
        });

        expect(result.lateralHeld).toBe(-1);
        expect(result.lateralAfterBlur).toBe(0);
    });

    test('Escape does not pause', async ({ page }) => {
        await setupNavWithInput(page);

        const paused = await page.evaluate(() => {
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
            return window._t.nav.paused;
        });

        expect(paused).toBe(false);
    });

    test('stop ends active mouse drag', async ({ page }) => {
        await setupNavWithInput(page);

        const result = await page.evaluate(() => {
            const { input, canvas, nav } = window._t;
            canvas.dispatchEvent(new MouseEvent('mousedown', {
                button: 0, clientX: 100, clientY: 100, bubbles: true,
            }));
            const draggingBefore = input._dragging;
            nav.unfreeze();
            nav.increaseSpeed();
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true }));
            return {
                draggingBefore,
                draggingAfter: input._dragging,
                speed: nav.forwardSpeed,
                frozen: nav._frozen,
            };
        });

        expect(result.draggingBefore).toBe(true);
        expect(result.draggingAfter).toBe(false);
        expect(result.speed).toBe(0);
    });

    test('held P repeat after blur stays paused', async ({ page }) => {
        await setupNavWithInput(page);

        const result = await page.evaluate(() => {
            const { nav } = window._t;
            nav.increaseSpeed();
            nav.increaseSpeed();

            // Pause
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', repeat: false, bubbles: true }));
            const pausedAfterP = nav.paused;

            // Blur while P held — drops held keys, pause unchanged
            window.dispatchEvent(new Event('blur'));
            const pausedAfterBlur = nav.paused;

            // Auto-repeat from held P (repeat=true): must stay paused
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', repeat: true, bubbles: true }));
            const pausedAfterHeldRepeat = nav.paused;

            // Fresh P press (repeat=false): resumes
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', repeat: false, bubbles: true }));
            const pausedAfterFreshPress = nav.paused;

            return { pausedAfterP, pausedAfterBlur, pausedAfterHeldRepeat, pausedAfterFreshPress };
        });

        expect(result.pausedAfterP).toBe(true);
        expect(result.pausedAfterBlur).toBe(true);
        // Held repeat does NOT resume
        expect(result.pausedAfterHeldRepeat).toBe(true);
        // Fresh press resumes
        expect(result.pausedAfterFreshPress).toBe(false);
    });

    test('P released outside window then fresh press resumes', async ({ page }) => {
        await setupNavWithInput(page);

        const result = await page.evaluate(() => {
            const { nav } = window._t;
            nav.increaseSpeed();

            // Hold P → pause
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', repeat: false, bubbles: true }));
            const paused1 = nav.paused;

            // Blur while P held → pause unchanged
            window.dispatchEvent(new Event('blur'));
            const paused2 = nav.paused;

            // P released outside window: no keyup delivered.
            // User presses P again (genuinely new press):
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', repeat: false, bubbles: true }));
            const paused3 = nav.paused;

            // Release P
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyP', bubbles: true }));

            // Press P again → should toggle back to paused
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', repeat: false, bubbles: true }));
            const paused4 = nav.paused;

            return { paused1, paused2, paused3, paused4 };
        });

        expect(result.paused1).toBe(true);
        expect(result.paused2).toBe(true);
        // Fresh press after external release resumes
        expect(result.paused3).toBe(false);
        // Next press pauses again
        expect(result.paused4).toBe(true);
    });

    test('blur while paused keeps speed and pause', async ({ page }) => {
        await setupNavWithInput(page);

        const result = await page.evaluate(() => {
            const { nav } = window._t;
            nav.increaseSpeed();
            nav.increaseSpeed();
            const speedBefore = nav.forwardSpeed;

            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', bubbles: true }));
            const pausedAfterPause = nav.paused;

            window.dispatchEvent(new Event('blur'));

            return {
                speedBefore,
                pausedAfterPause,
                speedAfterBlur: nav.forwardSpeed,
                pausedAfterBlur: nav.paused,
            };
        });

        expect(result.speedBefore).toBe(1.0);
        expect(result.pausedAfterPause).toBe(true);
        expect(result.speedAfterBlur).toBe(1.0);
        expect(result.pausedAfterBlur).toBe(true);
    });

    test('keyboard roll via Q/E drives nav axis', async ({ page }) => {
        await setupNavWithInput(page);

        const result = await page.evaluate(() => {
            const { nav } = window._t;
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyQ', bubbles: true }));
            const rollAfterQ = nav._rollInput;
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyQ', bubbles: true }));
            const rollAfterRelease = nav._rollInput;
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE', bubbles: true }));
            const rollAfterE = nav._rollInput;
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyE', bubbles: true }));
            return { rollAfterQ, rollAfterRelease, rollAfterE };
        });

        expect(result.rollAfterQ).toBe(-1);
        expect(result.rollAfterRelease).toBe(0);
        expect(result.rollAfterE).toBe(1);
    });

    test('opposite key release restores remaining key via _liveAxis', async ({ page }) => {
        await setupNavWithInput(page);

        const result = await page.evaluate(() => {
            const { nav } = window._t;
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyA', bubbles: true }));
            const step1 = nav._lateralInput;
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyD', bubbles: true }));
            const step2 = nav._lateralInput;
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyD', bubbles: true }));
            const step3 = nav._lateralInput;
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyA', bubbles: true }));
            const step4 = nav._lateralInput;
            return { step1, step2, step3, step4 };
        });

        expect(result.step1).toBe(-1);
        expect(result.step2).toBe(+1);
        expect(result.step3).toBe(-1);
        expect(result.step4).toBe(0);
    });

    test('F/R keys control zoom axis', async ({ page }) => {
        await setupNavWithInput(page);

        const result = await page.evaluate(() => {
            const { nav } = window._t;
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyF', bubbles: true }));
            const zoomAfterF = nav._zoomInput;
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyF', bubbles: true }));
            const zoomAfterRelease = nav._zoomInput;
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyR', bubbles: true }));
            const zoomAfterR = nav._zoomInput;
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyR', bubbles: true }));
            return { zoomAfterF, zoomAfterRelease, zoomAfterR };
        });

        expect(result.zoomAfterF).toBe(-1);  // zoom in
        expect(result.zoomAfterRelease).toBe(0);
        expect(result.zoomAfterR).toBe(+1);  // zoom out
    });

    test('ArrowLeft/ArrowRight keys control yaw axis', async ({ page }) => {
        await setupNavWithInput(page);

        const result = await page.evaluate(() => {
            const { nav } = window._t;
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowLeft', bubbles: true }));
            const yawAfterLeft = nav._yawInput;
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'ArrowLeft', bubbles: true }));
            const yawAfterRelease = nav._yawInput;
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowRight', bubbles: true }));
            const yawAfterRight = nav._yawInput;
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'ArrowRight', bubbles: true }));
            return { yawAfterLeft, yawAfterRelease, yawAfterRight };
        });

        expect(result.yawAfterLeft).toBe(-1);
        expect(result.yawAfterRelease).toBe(0);
        expect(result.yawAfterRight).toBe(+1);
    });

    test('dispose is idempotent and removes listeners', async ({ page }) => {
        await setupNavWithInput(page);

        const result = await page.evaluate(() => {
            const { input, nav } = window._t;
            nav.increaseSpeed();
            nav.increaseSpeed();

            input.dispose();
            const speedAfterDispose = nav.forwardSpeed;

            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', bubbles: true }));
            const speedAfterKey = nav.forwardSpeed;

            let doubleDisposeOk = false;
            try { input.dispose(); doubleDisposeOk = true; } catch { /* */ }

            return { speedAfterDispose, speedAfterKey, doubleDisposeOk };
        });

        expect(result.speedAfterDispose).toBe(1.0);
        expect(result.speedAfterKey).toBe(1.0);
        expect(result.doubleDisposeOk).toBe(true);
    });

    test('F held during pause does not zoom on resume', async ({ page }) => {
        await setupNavWithInput(page);

        const result = await page.evaluate(() => {
            const { nav } = window._t;
            const scaleBefore = nav.viewScale;

            // Pause
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', bubbles: true }));
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyP', bubbles: true }));
            const pausedAfterEsc = nav.paused;

            // Press F while paused
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyF', bubbles: true }));
            const zoomDuringPause = nav._zoomInput;

            // Resume with P while F still held
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', bubbles: true }));
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyP', bubbles: true }));
            const pausedAfterResume = nav.paused;
            const zoomAfterResume = nav._zoomInput;
            const frozenAfterResume = nav._frozen;

            // Run several frames — scale must not change
            for (let i = 0; i < 60; i++) nav.update(1 / 60);
            const scaleAfterFrames = nav.viewScale;

            return {
                scaleBefore, pausedAfterEsc,
                zoomDuringPause, pausedAfterResume,
                zoomAfterResume, frozenAfterResume,
                scaleAfterFrames,
            };
        });

        expect(result.pausedAfterEsc).toBe(true);
        expect(result.pausedAfterResume).toBe(false);
        // Zoom input must be zero after resume (F held during pause is cleared)
        expect(result.zoomAfterResume).toBe(0);
        // Frozen until a genuinely new key press
        expect(result.frozenAfterResume).toBe(true);
        // Scale unchanged
        expect(result.scaleAfterFrames).toBe(result.scaleBefore);
    });

    test('bare R zooms out and is preventDefault; Ctrl-only and Shift-only R still handled', async ({ page }) => {
        await setupNavWithInput(page);

        const result = await page.evaluate(() => {
            const { nav } = window._t;

            // Bare R
            const rDown = new KeyboardEvent('keydown', { code: 'KeyR', bubbles: true, cancelable: true });
            document.dispatchEvent(rDown);
            const zoomAfterR = nav._zoomInput;
            const preventedR = rDown.defaultPrevented;
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyR', bubbles: true }));
            const zoomAfterRelease = nav._zoomInput;

            // Bare R again — must still work
            const rDown2 = new KeyboardEvent('keydown', { code: 'KeyR', bubbles: true, cancelable: true });
            document.dispatchEvent(rDown2);
            const zoomAfterR2 = nav._zoomInput;
            const preventedR2 = rDown2.defaultPrevented;
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyR', bubbles: true }));

            // Ctrl-only R
            const ctrlR = new KeyboardEvent('keydown', { code: 'KeyR', ctrlKey: true, bubbles: true, cancelable: true });
            document.dispatchEvent(ctrlR);
            const zoomCtrlR = nav._zoomInput;
            const preventedCtrlR = ctrlR.defaultPrevented;
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyR', bubbles: true }));

            // Shift-only R
            const shiftR = new KeyboardEvent('keydown', { code: 'KeyR', shiftKey: true, bubbles: true, cancelable: true });
            document.dispatchEvent(shiftR);
            const zoomShiftR = nav._zoomInput;
            const preventedShiftR = shiftR.defaultPrevented;
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyR', bubbles: true }));

            return {
                zoomAfterR, preventedR, zoomAfterRelease,
                zoomAfterR2, preventedR2,
                zoomCtrlR, preventedCtrlR,
                zoomShiftR, preventedShiftR,
            };
        });

        expect(result.zoomAfterR).toBe(+1);
        expect(result.preventedR).toBe(true);
        expect(result.zoomAfterRelease).toBe(0);
        expect(result.zoomAfterR2).toBe(+1);
        expect(result.preventedR2).toBe(true);
        expect(result.zoomCtrlR).toBe(+1);
        expect(result.preventedCtrlR).toBe(true);
        expect(result.zoomShiftR).toBe(+1);
        expect(result.preventedShiftR).toBe(true);
    });

    test('Ctrl+Shift+R chord ignored; no state mutation; bare R works after', async ({ page }) => {
        await setupNavWithInput(page);

        const result = await page.evaluate(() => {
            const { nav, input } = window._t;
            nav.stop(); // frozen=true so no-unfreeze is meaningful
            let pauseCalls = 0, speedCalls = 0, homeCalls = 0;
            input.cb.onPauseChange = () => pauseCalls++;
            input.cb.onSpeedChange = () => speedCalls++;
            input.cb.onHome = () => homeCalls++;

            const snap = () => ({
                pressedR: input._pressed.has('KeyR'),
                consumedR: input._consumed.has('KeyR'),
                zoom: nav._zoomInput, lateral: nav._lateralInput,
                roll: nav._rollInput, yaw: nav._yawInput,
                speed: nav.forwardSpeed, paused: nav.paused,
                frozen: nav._frozen,
                pauseCalls, speedCalls, homeCalls,
            });

            const before = snap();

            // Chord 1: Ctrl down, Shift down, then R
            document.dispatchEvent(new KeyboardEvent('keydown', {
                code: 'ControlLeft', ctrlKey: true, bubbles: true,
            }));
            document.dispatchEvent(new KeyboardEvent('keydown', {
                code: 'ShiftLeft', ctrlKey: true, shiftKey: true, bubbles: true,
            }));
            const csrDown = new KeyboardEvent('keydown', {
                code: 'KeyR', ctrlKey: true, shiftKey: true,
                bubbles: true, cancelable: true,
            });
            document.dispatchEvent(csrDown);
            const csrPrevented = csrDown.defaultPrevented;
            const afterCsr = snap();

            // Release: R, Shift, Ctrl
            document.dispatchEvent(new KeyboardEvent('keyup', {
                code: 'KeyR', ctrlKey: true, shiftKey: true, bubbles: true,
            }));
            document.dispatchEvent(new KeyboardEvent('keyup', {
                code: 'ShiftLeft', ctrlKey: true, bubbles: true,
            }));
            document.dispatchEvent(new KeyboardEvent('keyup', {
                code: 'ControlLeft', bubbles: true,
            }));

            // Chord 2: Shift down, Ctrl down, then R
            document.dispatchEvent(new KeyboardEvent('keydown', {
                code: 'ShiftLeft', shiftKey: true, bubbles: true,
            }));
            document.dispatchEvent(new KeyboardEvent('keydown', {
                code: 'ControlLeft', ctrlKey: true, shiftKey: true, bubbles: true,
            }));
            const scrDown = new KeyboardEvent('keydown', {
                code: 'KeyR', ctrlKey: true, shiftKey: true,
                bubbles: true, cancelable: true,
            });
            document.dispatchEvent(scrDown);
            const scrPrevented = scrDown.defaultPrevented;
            const afterScr = snap();

            // Release: modifiers first, then R
            document.dispatchEvent(new KeyboardEvent('keyup', {
                code: 'ControlLeft', shiftKey: true, bubbles: true,
            }));
            document.dispatchEvent(new KeyboardEvent('keyup', {
                code: 'ShiftLeft', bubbles: true,
            }));
            document.dispatchEvent(new KeyboardEvent('keyup', {
                code: 'KeyR', bubbles: true,
            }));

            // Bare R must still work and unfreeze
            const bareR = new KeyboardEvent('keydown', {
                code: 'KeyR', bubbles: true, cancelable: true,
            });
            document.dispatchEvent(bareR);
            const bareRZoom = nav._zoomInput;
            const bareRPrevented = bareR.defaultPrevented;
            const bareRFrozen = nav._frozen;
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyR', bubbles: true }));
            const bareRReleaseZoom = nav._zoomInput;

            return {
                before, csrPrevented, afterCsr, scrPrevented, afterScr,
                bareRZoom, bareRPrevented, bareRFrozen, bareRReleaseZoom,
            };
        });

        // Chord 1: no state change
        expect(result.csrPrevented).toBe(false);
        expect(result.afterCsr.pressedR).toBe(false);
        expect(result.afterCsr.consumedR).toBe(false);
        expect(result.afterCsr.zoom).toBe(result.before.zoom);
        expect(result.afterCsr.frozen).toBe(true);
        expect(result.afterCsr.speed).toBe(result.before.speed);
        expect(result.afterCsr.paused).toBe(result.before.paused);
        expect(result.afterCsr.pauseCalls).toBe(0);
        expect(result.afterCsr.speedCalls).toBe(0);
        expect(result.afterCsr.homeCalls).toBe(0);

        // Chord 2: same
        expect(result.scrPrevented).toBe(false);
        expect(result.afterScr.pressedR).toBe(false);
        expect(result.afterScr.consumedR).toBe(false);
        expect(result.afterScr.zoom).toBe(result.before.zoom);
        expect(result.afterScr.frozen).toBe(true);
        expect(result.afterScr.pauseCalls).toBe(0);
        expect(result.afterScr.speedCalls).toBe(0);
        expect(result.afterScr.homeCalls).toBe(0);

        // Bare R works, unfreezes
        expect(result.bareRZoom).toBe(+1);
        expect(result.bareRPrevented).toBe(true);
        expect(result.bareRFrozen).toBe(false);
        expect(result.bareRReleaseZoom).toBe(0);
    });

    test('ignored KeyR release preserves other held zoom; held R survives modified repeat', async ({ page }) => {
        await setupNavWithInput(page);

        const result = await page.evaluate(() => {
            const { nav, input } = window._t;

            // Part 1: F and Minus held, ignored Ctrl+Shift+R keydown then release
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyF', bubbles: true }));
            const afterF = nav._zoomInput;
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Minus', bubbles: true }));
            const afterMinus = nav._zoomInput;

            // Ignored Ctrl+Shift+R keydown
            document.dispatchEvent(new KeyboardEvent('keydown', {
                code: 'KeyR', ctrlKey: true, shiftKey: true,
                bubbles: true, cancelable: true,
            }));
            const afterIgnoredDown = nav._zoomInput;

            // Ignored release — must not recompute zoom axis
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyR', bubbles: true }));
            const afterIgnoredRelease = nav._zoomInput;

            // Clean up F/Minus
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'Minus', bubbles: true }));
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyF', bubbles: true }));

            // Part 2: held bare R + Ctrl+Shift repeat, release with modifiers held
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyR', bubbles: true }));
            const heldR = nav._zoomInput;
            const heldRPressed = input._pressed.has('KeyR');

            // Ctrl+Shift repeat while R held — ignored, no state change
            document.dispatchEvent(new KeyboardEvent('keydown', {
                code: 'KeyR', ctrlKey: true, shiftKey: true,
                repeat: true, bubbles: true, cancelable: true,
            }));
            const afterModRepeat = nav._zoomInput;
            const afterModRepeatPressed = input._pressed.has('KeyR');

            // Release with modifiers still held — must still clear owned R
            document.dispatchEvent(new KeyboardEvent('keyup', {
                code: 'KeyR', ctrlKey: true, shiftKey: true, bubbles: true,
            }));
            const afterRelease = nav._zoomInput;
            const afterReleasePressed = input._pressed.has('KeyR');

            // Part 3: R held through blur — keyup must clear consumed entry
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyR', bubbles: true }));
            window.dispatchEvent(new Event('blur'));
            const consumedAfterBlur = input._consumed.has('KeyR');
            const pressedAfterBlur = input._pressed.has('KeyR');

            // Ignored modified repeat after blur
            document.dispatchEvent(new KeyboardEvent('keydown', {
                code: 'KeyR', ctrlKey: true, shiftKey: true,
                repeat: true, bubbles: true,
            }));

            // Genuine keyup clears stale consumed entry
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyR', bubbles: true }));
            const consumedAfterKeyup = input._consumed.has('KeyR');

            return {
                afterF, afterMinus, afterIgnoredDown, afterIgnoredRelease,
                heldR, heldRPressed,
                afterModRepeat, afterModRepeatPressed,
                afterRelease, afterReleasePressed,
                consumedAfterBlur, pressedAfterBlur, consumedAfterKeyup,
            };
        });

        // Part 1: F/Minus zoom undisturbed by ignored Ctrl+Shift+R
        expect(result.afterF).toBe(-1);
        expect(result.afterMinus).toBe(+1);
        expect(result.afterIgnoredDown).toBe(+1);
        expect(result.afterIgnoredRelease).toBe(+1);

        // Part 2: held R survives modified repeat, clears on release with modifiers
        expect(result.heldR).toBe(+1);
        expect(result.heldRPressed).toBe(true);
        expect(result.afterModRepeat).toBe(+1);
        expect(result.afterModRepeatPressed).toBe(true);
        expect(result.afterRelease).toBe(0);
        expect(result.afterReleasePressed).toBe(false);

        // Part 3: blur consumed entry cleared by unowned keyup
        expect(result.consumedAfterBlur).toBe(true);
        expect(result.pressedAfterBlur).toBe(false);
        expect(result.consumedAfterKeyup).toBe(false);
    });

    test('blur clears pressed state so fresh press works after refocus', async ({ page }) => {
        await setupNavWithInput(page);

        const result = await page.evaluate(() => {
            const { nav, input } = window._t;

            // Hold A (strafe left)
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyA', bubbles: true }));
            const lateralBefore = nav._lateralInput;

            // Blur — simulates focus loss; A released outside window (no keyup)
            window.dispatchEvent(new Event('blur'));
            const lateralAfterBlur = nav._lateralInput;
            const pausedAfterBlur = nav.paused;
            const pressedAfterBlur = input._pressed.size;

            // Fresh A keydown (genuinely new — not a stale repeat)
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyA', bubbles: true }));
            const lateralAfterFreshA = nav._lateralInput;

            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyA', bubbles: true }));

            return {
                lateralBefore, lateralAfterBlur, pausedAfterBlur,
                pressedAfterBlur, lateralAfterFreshA,
            };
        });

        expect(result.lateralBefore).toBe(-1);
        expect(result.lateralAfterBlur).toBe(0);
        // Blur never pauses (P key only)
        expect(result.pausedAfterBlur).toBe(false);
        // _pressed must be empty after blur (stale state cleared)
        expect(result.pressedAfterBlur).toBe(0);
        // Fresh A press must work (not blocked by stale _pressed)
        expect(result.lateralAfterFreshA).toBe(-1);
    });

    test('keyboard W and wheel reach 1000 ceiling and clamp', async ({ page }) => {
        await setupNavWithInput(page);
        const r = await page.evaluate(() => {
            const { nav, input } = window._t;
            nav.forwardSpeed = 999.5;
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', bubbles: true }));
            const afterW = nav.forwardSpeed;
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', bubbles: true }));
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', bubbles: true }));
            const afterW2 = nav.forwardSpeed;
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', bubbles: true }));
            input.canvas.dispatchEvent(new WheelEvent('wheel', {
                deltaY: -100, bubbles: true, cancelable: true,
            }));
            const afterWheel = nav.forwardSpeed;
            return { afterW, afterW2, afterWheel };
        });
        expect(r.afterW).toBe(1000);
        expect(r.afterW2).toBe(1000);
        expect(r.afterWheel).toBe(1000);
    });

    // ── Signed speed via keyboard ───────────────────────────────────

    test('S key from zero enters negative; release maintains cruise', async ({ page }) => {
        await setupNavWithInput(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            // S from zero
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyS', bubbles: true }));
            const afterS = nav.forwardSpeed;
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyS', bubbles: true }));
            const afterRelease = nav.forwardSpeed;
            // Cruise maintained across frames
            for (let i = 0; i < 30; i++) nav.update(1 / 60);
            const afterFrames = nav.forwardSpeed;
            return { afterS, afterRelease, afterFrames };
        });
        expect(r.afterS).toBe(-0.5);
        expect(r.afterRelease).toBe(-0.5);
        expect(r.afterFrames).toBe(-0.5);
    });

    test('keyboard S and wheel reach -1000 floor and clamp', async ({ page }) => {
        await setupNavWithInput(page);
        const r = await page.evaluate(() => {
            const { nav, input } = window._t;
            nav.forwardSpeed = -999.5;
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyS', bubbles: true }));
            const afterS = nav.forwardSpeed;
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyS', bubbles: true }));
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyS', bubbles: true }));
            const afterS2 = nav.forwardSpeed;
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyS', bubbles: true }));
            input.canvas.dispatchEvent(new WheelEvent('wheel', {
                deltaY: 100, bubbles: true, cancelable: true,
            }));
            const afterWheel = nav.forwardSpeed;
            return { afterS, afterS2, afterWheel };
        });
        expect(r.afterS).toBe(-1000);
        expect(r.afterS2).toBe(-1000);
        expect(r.afterWheel).toBe(-1000);
    });

    // P is the only pause trigger: focus / visibility loss keep the signed speed.
    test('blur keeps negative speed and does not pause', async ({ page }) => {
        await setupNavWithInput(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            nav.forwardSpeed = -25;
            window.dispatchEvent(new Event('blur'));
            return { speed: nav.forwardSpeed, paused: nav.paused };
        });
        expect(r.speed).toBe(-25);
        expect(r.paused).toBe(false);
    });

    test('visibilitychange hidden keeps negative speed and does not pause', async ({ page }) => {
        await setupNavWithInput(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            nav.forwardSpeed = -10;
            // Simulate hidden (dispatches visibilitychange with document.hidden)
            Object.defineProperty(document, 'hidden', { value: true, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
            Object.defineProperty(document, 'hidden', { value: false, configurable: true });
            return { speed: nav.forwardSpeed, paused: nav.paused };
        });
        expect(r.speed).toBe(-10);
        expect(r.paused).toBe(false);
    });

    test('W+S simultaneous cancels ramp at negative speed', async ({ page }) => {
        await setupNavWithInput(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            nav.forwardSpeed = -5;
            // Hold S (starts ramp dir=-1)
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyS', bubbles: true }));
            const holdS = nav._speedHold?.dir;
            // Add W (both held → ramp cancelled)
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', bubbles: true }));
            const holdBoth = nav._speedHold;
            // Release W → S remains, ramp resumes dir=-1
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', bubbles: true }));
            const holdAfter = nav._speedHold?.dir;
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyS', bubbles: true }));
            return { holdS, holdBoth, holdAfter, speed: nav.forwardSpeed };
        });
        expect(r.holdS).toBe(-1);
        expect(r.holdBoth).toBeNull();
        expect(r.holdAfter).toBe(-1);
    });
});
