/**
 * Held-speed ramp tests for the Bathymetric Flight spin-off.
 *
 * Uses the same lightweight harness as bathymetric-flight-navigation.spec.mjs
 * — imports real FlightNavigation and DesktopInput, no terrain or tiles.
 *
 * Verifies:
 *   - Fresh W/S taps produce exactly +/-0.5 km/s
 *   - Held W ramps speed via analytic integral in nav.update(dt)
 *   - 30/60/120 Hz frame rates produce equivalent totals
 *   - Both W+S held cancels ramp without stopping flight
 *   - Release stops ramp, maintained flight speed stays
 *   - Direction change restarts gentle ramp
 *   - Stop/Home/Pause/Blur/Visibility/Dispose clear hold
 *   - Both keys held before pause, release one post-resume: other stays consumed
 *   - Both keys pressed during pause, resume, release one: other stays consumed
 *   - Stale native repeats blocked after blur and pause/resume
 *   - HUD input focus blocks flight keys; release cleanup runs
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
        window._t = { nav: new FlightNavigation(cam, opts), cam, THREE };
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
        canvas.width = 800; canvas.height = 600;
        document.body.appendChild(canvas);
        const nav = new FlightNavigation(cam, opts);
        const input = new DesktopInput(canvas, nav, {});
        window._t = { nav, cam, THREE, input, canvas, DesktopInput };
    }, { moduleUrl: MODULE_URL, inputUrl: INPUT_MODULE_URL, opts });
}

// ── FlightNavigation held-speed ramp ─────────────────────────────────

test.describe('Held-Speed Ramp — FlightNavigation', () => {
    test.describe.configure({ mode: 'serial' });
    test.beforeEach(async ({ page }) => { await gotoHarness(page); });

    test('tap: increaseSpeed +0.5, decreaseSpeed -0.5, crosses zero into negative', async ({ page }) => {
        await setupNav(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            nav.increaseSpeed();
            const after1 = nav.forwardSpeed;
            nav.decreaseSpeed();
            const after2 = nav.forwardSpeed;
            nav.decreaseSpeed();
            const after3 = nav.forwardSpeed;
            return { after1, after2, after3 };
        });
        expect(r.after1).toBe(0.5);
        expect(r.after2).toBe(0);
        expect(r.after3).toBe(-0.5);
    });

    test('hold up 2s at 60 Hz: speed ramps after delay', async ({ page }) => {
        await setupNav(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            nav.startSpeedHold(+1);
            const snapshots = [];
            for (let i = 0; i < 120; i++) {
                nav.update(1 / 60);
                if (i === 17 || i === 59 || i === 119)
                    snapshots.push(nav.forwardSpeed);
            }
            nav.stopSpeedHold();
            nav.update(1 / 60);
            return { snapshots, afterStop: nav.forwardSpeed };
        });
        // ~0.3s (frame 17): still in delay
        expect(r.snapshots[0]).toBeLessThan(0.5);
        // ~1s: ramp started, gentle
        expect(r.snapshots[1]).toBeGreaterThan(0.5);
        expect(r.snapshots[1]).toBeLessThan(5);
        // ~2s: more speed
        expect(r.snapshots[2]).toBeGreaterThan(r.snapshots[1]);
        // After stop: maintained, no further change
        expect(r.afterStop).toBe(r.snapshots[2]);
    });

    test('30/60/120 Hz equivalence at 1s, 3s, 6s', async ({ page }) => {
        await setupNav(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            function holdFor(seconds, fps) {
                nav.forwardSpeed = 0;
                nav.paused = false;
                nav._frozen = false;
                nav._speedHold = { dir: +1, elapsed: 0 };
                const frames = Math.round(seconds * fps);
                for (let i = 0; i < frames; i++) nav.update(1 / fps);
                const speed = nav.forwardSpeed;
                nav._speedHold = null;
                return speed;
            }
            return {
                s1_30: holdFor(1, 30), s1_60: holdFor(1, 60), s1_120: holdFor(1, 120),
                s3_30: holdFor(3, 30), s3_60: holdFor(3, 60), s3_120: holdFor(3, 120),
                s6_30: holdFor(6, 30), s6_60: holdFor(6, 60), s6_120: holdFor(6, 120),
            };
        });
        // 1s
        expect(Math.abs(r.s1_30 - r.s1_60)).toBeLessThan(1e-10);
        expect(Math.abs(r.s1_60 - r.s1_120)).toBeLessThan(1e-10);
        // 3s
        expect(Math.abs(r.s3_30 - r.s3_60)).toBeLessThan(1e-10);
        expect(Math.abs(r.s3_60 - r.s3_120)).toBeLessThan(1e-10);
        // 6s
        expect(Math.abs(r.s6_30 - r.s6_60)).toBeLessThan(1e-10);
        expect(Math.abs(r.s6_60 - r.s6_120)).toBeLessThan(1e-10);
        // Sanity: values increase with time
        expect(r.s3_60).toBeGreaterThan(r.s1_60);
        expect(r.s6_60).toBeGreaterThan(r.s3_60);
    });

    test('hold clamps at -1000 and +1000', async ({ page }) => {
        await setupNav(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            // Hold up until ceiling
            nav._speedHold = { dir: +1, elapsed: 0 };
            for (let i = 0; i < 900; i++) nav.update(1 / 60);
            const atCeiling = nav.forwardSpeed;
            nav._speedHold = null;
            // Hold down from 500 until floor
            nav.forwardSpeed = 500;
            nav._speedHold = { dir: -1, elapsed: 0 };
            for (let i = 0; i < 900; i++) nav.update(1 / 60);
            const atFloor = nav.forwardSpeed;
            nav._speedHold = null;
            return { atCeiling, atFloor };
        });
        expect(r.atCeiling).toBe(1000);
        expect(r.atFloor).toBe(-1000);
    });

    test('no speed change during delay period', async ({ page }) => {
        await setupNav(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            nav._speedHold = { dir: +1, elapsed: 0 };
            // 34 frames at 120 Hz = 0.2833s < 0.3s delay
            for (let i = 0; i < 34; i++) nav.update(1 / 120);
            const duringDelay = nav.forwardSpeed;
            // 3 more frames → 37 total = 0.3083s, clearly past delay
            for (let i = 0; i < 3; i++) nav.update(1 / 120);
            const afterDelay = nav.forwardSpeed;
            nav._speedHold = null;
            return { duringDelay, afterDelay };
        });
        expect(r.duringDelay).toBe(0);
        expect(r.afterDelay).toBeGreaterThan(0);
    });

    test('direction change restarts ramp from delay', async ({ page }) => {
        await setupNav(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            // Hold up for 2s
            nav.startSpeedHold(+1);
            for (let i = 0; i < 120; i++) nav.update(1 / 60);
            const speedAt2s = nav.forwardSpeed;
            // Switch to down — restarts elapsed
            nav.startSpeedHold(-1);
            // 18 frames ≈ 0.3s (within delay)
            for (let i = 0; i < 18; i++) nav.update(1 / 60);
            const duringNewDelay = nav.forwardSpeed;
            // 60 more frames (1s past delay switch)
            for (let i = 0; i < 60; i++) nav.update(1 / 60);
            const afterRampDown = nav.forwardSpeed;
            nav.stopSpeedHold();
            return { speedAt2s, duringNewDelay, afterRampDown };
        });
        expect(r.speedAt2s).toBeGreaterThan(1);
        // During new delay: speed unchanged from 2s value
        expect(r.duringNewDelay).toBe(r.speedAt2s);
        // After ramp down: decreased
        expect(r.afterRampDown).toBeLessThan(r.speedAt2s);
    });

    test('stop/goHome/togglePause all clear _speedHold', async ({ page }) => {
        await setupNav(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            nav.startSpeedHold(+1);
            nav.stop();
            const afterStop = nav._speedHold;

            nav.unfreeze();
            nav.startSpeedHold(+1);
            nav.goHome();
            const afterHome = nav._speedHold;

            nav.startSpeedHold(+1);
            nav.togglePause();
            const afterPause = nav._speedHold;

            return { afterStop, afterHome, afterPause };
        });
        expect(r.afterStop).toBeNull();
        expect(r.afterHome).toBeNull();
        expect(r.afterPause).toBeNull();
    });

    test('startSpeedHold refused while frozen or paused', async ({ page }) => {
        await setupNav(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            nav._frozen = true;
            nav.startSpeedHold(+1);
            const frozenHold = nav._speedHold;

            nav._frozen = false;
            nav.paused = true;
            nav.startSpeedHold(+1);
            const pausedHold = nav._speedHold;

            nav.paused = false;
            nav.startSpeedHold(+1);
            const normalHold = nav._speedHold?.dir;
            nav.stopSpeedHold();
            return { frozenHold, pausedHold, normalHold };
        });
        expect(r.frozenHold).toBeNull();
        expect(r.pausedHold).toBeNull();
        expect(r.normalHold).toBe(1);
    });

    test('update returns true only when hold changes speed', async ({ page }) => {
        await setupNav(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            const noHold = nav.update(1 / 60);
            nav.startSpeedHold(+1);
            // First frames in delay — speed unchanged
            const duringDelay = nav.update(1 / 60);
            // Advance past delay
            nav._speedHold.elapsed = 0.5;
            const pastDelay = nav.update(1 / 60);
            nav.stopSpeedHold();
            return { noHold, duringDelay, pastDelay };
        });
        expect(r.noHold).toBe(false);
        expect(r.duringDelay).toBe(false);
        expect(r.pastDelay).toBe(true);
    });
});

// ── DesktopInput held-speed lifecycle ─────────────────────────────────

test.describe('Held-Speed Ramp — DesktopInput', () => {
    test.describe.configure({ mode: 'serial' });
    test.beforeEach(async ({ page }) => { await gotoHarness(page); });

    test('W tap + release: +0.5, hold started then stopped', async ({ page }) => {
        await setupNavWithInput(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', repeat: false, bubbles: true }));
            const speed = nav.forwardSpeed;
            const hold = nav._speedHold?.dir;
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', bubbles: true }));
            return { speed, hold, holdAfter: nav._speedHold, speedAfter: nav.forwardSpeed };
        });
        expect(r.speed).toBe(0.5);
        expect(r.hold).toBe(1);
        expect(r.holdAfter).toBeNull();
        expect(r.speedAfter).toBe(0.5);
    });

    test('W repeat blocked after first press', async ({ page }) => {
        await setupNavWithInput(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', repeat: false, bubbles: true }));
            const s1 = nav.forwardSpeed;
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', repeat: true, bubbles: true }));
            const s2 = nav.forwardSpeed;
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', bubbles: true }));
            return { s1, s2 };
        });
        expect(r.s1).toBe(0.5);
        expect(r.s2).toBe(0.5);  // repeat did not add another tap
    });

    test('both W+S: taps fire, hold cancelled; release one resumes', async ({ page }) => {
        await setupNavWithInput(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            nav.forwardSpeed = 5;
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', repeat: false, bubbles: true }));
            const sW = nav.forwardSpeed;
            const hW = nav._speedHold?.dir;
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyS', repeat: false, bubbles: true }));
            const sBoth = nav.forwardSpeed;
            const hBoth = nav._speedHold;
            // Release S → W resumes
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyS', bubbles: true }));
            const hAfterS = nav._speedHold?.dir;
            // Release W → hold stops
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', bubbles: true }));
            return { sW, hW, sBoth, hBoth, hAfterS, hFinal: nav._speedHold, finalSpeed: nav.forwardSpeed };
        });
        expect(r.sW).toBe(5.5);
        expect(r.hW).toBe(1);
        expect(r.sBoth).toBe(5.0);
        expect(r.hBoth).toBeNull();
        expect(r.hAfterS).toBe(1);
        expect(r.hFinal).toBeNull();
        expect(r.finalSpeed).toBe(5.0);
    });

    test('stop: clears hold, consumed W repeat blocked, fresh press works', async ({ page }) => {
        await setupNavWithInput(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', repeat: false, bubbles: true }));
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', repeat: false, bubbles: true }));
            const hStop = nav._speedHold;
            const sStop = nav.forwardSpeed;
            // W repeat — blocked
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', repeat: true, bubbles: true }));
            const sRepeat = nav.forwardSpeed;
            // Release + fresh press
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', bubbles: true }));
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', bubbles: true }));
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', repeat: false, bubbles: true }));
            const sFresh = nav.forwardSpeed;
            const hFresh = nav._speedHold?.dir;
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', bubbles: true }));
            return { hStop, sStop, sRepeat, sFresh, hFresh };
        });
        expect(r.hStop).toBeNull();
        expect(r.sStop).toBe(0);
        expect(r.sRepeat).toBe(0);
        expect(r.sFresh).toBe(0.5);
        expect(r.hFresh).toBe(1);
    });

    test('both W+S held before pause; resume then release one: other stays consumed', async ({ page }) => {
        await setupNavWithInput(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            nav.forwardSpeed = 10;
            // Both held
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', repeat: false, bubbles: true }));
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyS', repeat: false, bubbles: true }));
            const hBoth = nav._speedHold;
            // Pause
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', repeat: false, bubbles: true }));
            const paused = nav.paused;
            // Resume
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyP', bubbles: true }));
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', repeat: false, bubbles: true }));
            const hResume = nav._speedHold;
            // Release S — W should stay consumed, no hold
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyS', bubbles: true }));
            const hAfterS = nav._speedHold;
            // Release W
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', bubbles: true }));
            // Fresh W
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', repeat: false, bubbles: true }));
            const hFresh = nav._speedHold?.dir;
            const sFresh = nav.forwardSpeed;
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', bubbles: true }));
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyP', bubbles: true }));
            return { hBoth, paused, hResume, hAfterS, hFresh, sFresh };
        });
        expect(r.hBoth).toBeNull();       // both cancel
        expect(r.paused).toBe(true);
        expect(r.hResume).toBeNull();
        expect(r.hAfterS).toBeNull();      // W consumed, not re-armed
        expect(r.hFresh).toBe(1);           // genuine repress works
        expect(r.sFresh).toBe(10.5);
    });

    test('both W+S pressed DURING pause; resume, release one: other stays consumed', async ({ page }) => {
        await setupNavWithInput(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            nav.forwardSpeed = 5;
            // Pause first
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', repeat: false, bubbles: true }));
            // W and S pressed during pause
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', repeat: false, bubbles: true }));
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyS', repeat: false, bubbles: true }));
            const hDuring = nav._speedHold;  // refused while paused
            // Resume — all pressed keys consumed
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyP', bubbles: true }));
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', repeat: false, bubbles: true }));
            // Release S — W still consumed
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyS', bubbles: true }));
            const hAfterS = nav._speedHold;
            // W repeat (stale) — blocked
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', repeat: true, bubbles: true }));
            const hRepeat = nav._speedHold;
            // Release W, genuine repress
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', bubbles: true }));
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', repeat: false, bubbles: true }));
            const hFresh = nav._speedHold?.dir;
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', bubbles: true }));
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyP', bubbles: true }));
            return { hDuring, hAfterS, hRepeat, hFresh };
        });
        expect(r.hDuring).toBeNull();
        expect(r.hAfterS).toBeNull();
        expect(r.hRepeat).toBeNull();
        expect(r.hFresh).toBe(1);
    });

    test('blur clears hold; stale repeat after refocus blocked', async ({ page }) => {
        await setupNavWithInput(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', repeat: false, bubbles: true }));
            const hBefore = nav._speedHold?.dir;
            window.dispatchEvent(new Event('blur'));
            const hBlur = nav._speedHold;
            // Stale repeat (key still physically held)
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', repeat: true, bubbles: true }));
            const hRepeat = nav._speedHold;
            const sRepeat = nav.forwardSpeed;
            return { hBefore, hBlur, hRepeat, sRepeat };
        });
        expect(r.hBefore).toBe(1);
        expect(r.hBlur).toBeNull();
        expect(r.hRepeat).toBeNull();
        expect(r.sRepeat).toBe(0.5);  // blur keeps the tap's speed; repeat adds nothing
    });

    test('visibility hidden clears hold', async ({ page }) => {
        await setupNavWithInput(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', repeat: false, bubbles: true }));
            const hBefore = nav._speedHold?.dir;
            Object.defineProperty(document, 'hidden', { value: true, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
            return { hBefore, hAfter: nav._speedHold };
        });
        expect(r.hBefore).toBe(1);
        expect(r.hAfter).toBeNull();
    });

    test('Home clears hold', async ({ page }) => {
        await setupNavWithInput(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            nav.forwardSpeed = 50;
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', repeat: false, bubbles: true }));
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Home', repeat: false, bubbles: true }));
            const h = nav._speedHold;
            const s = nav.forwardSpeed;
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', bubbles: true }));
            document.dispatchEvent(new KeyboardEvent('keyup', { code: 'Home', bubbles: true }));
            return { h, s };
        });
        expect(r.h).toBeNull();
        expect(r.s).toBe(0);
    });

    test('dispose clears hold', async ({ page }) => {
        await setupNavWithInput(page);
        const r = await page.evaluate(() => {
            const { nav, input } = window._t;
            nav.startSpeedHold(+1);
            const hBefore = nav._speedHold?.dir;
            input.dispose();
            return { hBefore, hAfter: nav._speedHold };
        });
        expect(r.hBefore).toBe(1);
        expect(r.hAfter).toBeNull();
    });

    test('HUD input focus blocks flight key; release cleanup runs after focus move', async ({ page }) => {
        await setupNavWithInput(page);
        const r = await page.evaluate(() => {
            const { nav } = window._t;
            // W on document
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', repeat: false, bubbles: true }));
            const sDown = nav.forwardSpeed;
            const hDown = nav._speedHold?.dir;
            // Simulate repeat from HUD select (target is SELECT)
            const sel = document.createElement('select');
            document.body.appendChild(sel);
            sel.dispatchEvent(new KeyboardEvent('keydown', {
                code: 'KeyW', repeat: true, bubbles: true,
            }));
            const sFocus = nav.forwardSpeed;
            // keyup from the SELECT itself (release after focus moved to control)
            sel.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', bubbles: true }));
            return { sDown, hDown, sFocus, hRelease: nav._speedHold, sRelease: nav.forwardSpeed };
        });
        expect(r.sDown).toBe(0.5);
        expect(r.hDown).toBe(1);
        expect(r.sFocus).toBe(0.5);       // HUD repeat didn't change speed
        expect(r.hRelease).toBeNull();     // release cleanup ran
        expect(r.sRelease).toBe(0.5);     // flight speed maintained
    });
});
