/**
 * Browser smoke test for signed speed domain [-1000, +1000].
 *
 * Verifies in a live flight page with real keyboard input and RAF rendering:
 *   - W tap → +0.5 km/s forward cruise
 *   - Space → stop (0 km/s, frozen)
 *   - S tap from stopped → -0.5 km/s reverse (input auto-unfreezes)
 *   - Reverse displacement opposes forward at startup heading 135° (SE)
 *   - HUD displays negative speed with sign
 *   - Wireframe companion: object identity, edge version, no element-buffer reallocations
 *   - NASA fallback with aborted imagery: reverse movement under deterministic black
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { FLIGHT_TEST_TIMEOUT, clickCanvas } from '../helpers/flight-helpers.mjs';

const FLIGHT_URL = `${APP_BASE}/programs/bathymetric-flight/`;

test.describe.configure({ timeout: FLIGHT_TEST_TIMEOUT });

async function waitForFlight(page, timeout = 45000) {
    try {
        await page.waitForFunction(
            () => window._flightApp?.terrain?.ready === true &&
                  window._flightApp?.terrain?._tilesRendered === true,
            null,
            { timeout }
        );
    } catch {
        const diag = await page.evaluate(() => {
            const app = window._flightApp;
            if (!app) return { stage: 'no-app' };
            return {
                ready: app.terrain?._ready,
                tilesRendered: app.terrain?._tilesRendered,
                hasDem: !!app.terrain?.dem,
            };
        });
        throw new Error(`waitForFlight timeout — state: ${JSON.stringify(diag)}`);
    }
    await page.waitForTimeout(1500);
    await page.evaluate(() => {
        const nav = window._flightApp.nav;
        if (nav.paused) nav.paused = false;
        nav._frozen = false;
    });
}

// Minimal GL instrumentation — ELEMENT_ARRAY_BUFFER upload counter.
const GL_SCRIPT = `
(function() {
    const _gs = { elemBufferDataCount: 0 };
    window.__glStats = _gs;

    const origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type, attrs) {
        const gl = origGetContext.call(this, type, attrs);
        if (!gl || _gs._patched) return gl;
        if (type !== 'webgl2' && type !== 'webgl') return gl;
        _gs._patched = true;

        const origBD = gl.bufferData.bind(gl);
        gl.bufferData = function(target, ...args) {
            if (target === gl.ELEMENT_ARRAY_BUFFER) _gs.elemBufferDataCount++;
            return Reflect.apply(origBD, gl, [target, ...args]);
        };
        return gl;
    };
})();
`;

// ── Tests ────────────────────────────────────────────────────────────

test.describe('Bathymetric Flight — Signed Speed Domain', () => {
    test.describe.configure({ mode: 'serial' });

    test('forward/stop/reverse/stop: displacement, HUD, and invariants', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        // Initial snapshot — heading ~2.356 rad (135° SE), speed 0
        const initial = await page.evaluate(() => {
            const { nav, terrain } = window._flightApp;
            return {
                lat: nav.geoLat, lon: nav.geoLon,
                heading: nav.heading, viewScale: nav.viewScale,
                speed: nav.forwardSpeed, cameraY: nav.cameraY,
                pitch: nav.pitch, roll: nav.roll,
                quaternion: nav.camera.quaternion.toArray(),
                resolution: terrain.resolution,
                exaggeration: terrain.getExaggeration(),
            };
        });
        expect(initial.heading).toBeCloseTo((3 * Math.PI) / 4, 2);
        expect(initial.speed).toBe(0);

        // W tap → +0.5 km/s forward
        await page.keyboard.press('KeyW');
        await page.waitForTimeout(200);
        expect(await page.evaluate(() => window._flightApp.nav.forwardSpeed)).toBe(0.5);

        // Forward for ~1.5s at heading 135° (SE): lat decreases, lon increases
        await page.waitForTimeout(1500);
        const fwd = await page.evaluate(() => {
            const n = window._flightApp.nav;
            return { lat: n.geoLat, lon: n.geoLon };
        });
        expect(fwd.lat).toBeLessThan(initial.lat);
        expect(fwd.lon).toBeGreaterThan(initial.lon);

        // Space → stop (speed 0, frozen)
        await page.keyboard.press('Space');
        await page.waitForTimeout(200);
        const stop1 = await page.evaluate(() => {
            const n = window._flightApp.nav;
            return { speed: n.forwardSpeed, frozen: n._frozen, lat: n.geoLat, lon: n.geoLon };
        });
        expect(stop1.speed).toBe(0);
        expect(stop1.frozen).toBe(true);

        // S tap → -0.5 km/s reverse (DesktopInput auto-unfreezes)
        await page.keyboard.press('KeyS');
        await page.waitForTimeout(200);
        const sState = await page.evaluate(() => {
            const n = window._flightApp.nav;
            return { speed: n.forwardSpeed, frozen: n._frozen };
        });
        expect(sState.speed).toBe(-0.5);
        expect(sState.frozen).toBe(false);

        // Reverse for ~1.5s at heading 135°: lat increases, lon decreases
        await page.waitForTimeout(1500);
        const rev = await page.evaluate(() => {
            const { nav, terrain } = window._flightApp;
            return {
                lat: nav.geoLat, lon: nav.geoLon,
                heading: nav.heading, viewScale: nav.viewScale,
                cameraY: nav.cameraY, pitch: nav.pitch, roll: nav.roll,
                quaternion: nav.camera.quaternion.toArray(),
                resolution: terrain.resolution,
                exaggeration: terrain.getExaggeration(),
            };
        });
        expect(rev.lat).toBeGreaterThan(stop1.lat);
        expect(rev.lon).toBeLessThan(stop1.lon);

        // HUD negative sign
        expect(await page.$eval('#speed-value', el => el.textContent)).toBe('-0.5');

        // Invariants: heading, viewScale, cameraY, pitch, roll, quaternion,
        // resolution, exaggeration must NOT change through the cycle
        expect(rev.heading).toBeCloseTo(initial.heading, 5);
        expect(rev.viewScale).toBeCloseTo(initial.viewScale, 5);
        expect(rev.cameraY).toBe(initial.cameraY);
        expect(rev.pitch).toBeCloseTo(initial.pitch, 10);
        expect(rev.roll).toBeCloseTo(initial.roll, 10);
        expect(rev.quaternion).toEqual(initial.quaternion);
        expect(rev.resolution).toBe(initial.resolution);
        expect(rev.exaggeration).toEqual(initial.exaggeration);

        // Space → stop, W → +0.5 recovery
        await page.keyboard.press('Space');
        await page.waitForTimeout(200);
        await page.keyboard.press('KeyW');
        await page.waitForTimeout(200);
        expect(await page.evaluate(() => window._flightApp.nav.forwardSpeed)).toBe(0.5);

        await test.info().attach('signed-speed-state.json', {
            body: JSON.stringify({
                initial: { lat: initial.lat, lon: initial.lon, heading: initial.heading },
                forward: { lat: fwd.lat, lon: fwd.lon },
                stop1: { lat: stop1.lat, lon: stop1.lon },
                reverse: { lat: rev.lat, lon: rev.lon },
                resolution: initial.resolution,
                exaggeration: initial.exaggeration,
            }, null, 2),
            contentType: 'application/json',
        });
    });

    test('wireframe companion identity and edge version during held reverse', async ({ page }) => {
        await page.addInitScript(GL_SCRIPT);
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        // Switch to wireframe, then move focus off SELECT to canvas
        await page.selectOption('#surface-select', 'wireframe');
        await clickCanvas(page);
        await page.waitForTimeout(1000);

        // GL baseline after wireframe activation
        const baselineElem = await page.evaluate(() => window.__glStats.elemBufferDataCount);

        // Save object references + edge version before reverse
        const before = await page.evaluate(() => {
            const t = window._flightApp.terrain;
            window.__preEdgeAttr = t._wireEdgeAttr;
            window.__preEdgeArray = t._wireEdgeArray;
            window.__preCompanion = t._wireCompanion;
            return {
                edgeAttrCount: t._wireEdgeAttr?.count ?? null,
                edgeVersion: t._wireEdgeAttr?.version ?? null,
                edgeArrayLength: t._wireEdgeArray?.length ?? null,
                lat: window._flightApp.nav.geoLat,
            };
        });
        expect(before.edgeAttrCount).toBeGreaterThan(0);

        // Hold S ~2s for ramp (speed goes significantly negative), release
        await page.keyboard.down('KeyS');
        await page.waitForTimeout(2000);
        await page.keyboard.up('KeyS');

        // Cruise at maintained negative speed ~3s — fixed circle, no latitude-dependent topology
        await page.waitForTimeout(3000);

        const after = await page.evaluate(() => {
            const t = window._flightApp.terrain;
            return {
                sameAttr: t._wireEdgeAttr === window.__preEdgeAttr,
                sameArray: t._wireEdgeArray === window.__preEdgeArray,
                sameCompanion: t._wireCompanion === window.__preCompanion,
                edgeAttrCount: t._wireEdgeAttr?.count ?? null,
                edgeVersion: t._wireEdgeAttr?.version ?? null,
                edgeArrayLength: t._wireEdgeArray?.length ?? null,
                companionVisible: t._wireCompanion?.visible ?? null,
                speed: window._flightApp.nav.forwardSpeed,
                lat: window._flightApp.nav.geoLat,
            };
        });

        // Reverse movement confirmed
        expect(after.speed).toBeLessThan(0);
        expect(after.lat).toBeGreaterThan(before.lat);   // heading 135° SE → reverse increases lat

        // Object identity preserved (same attribute, array, companion references)
        expect(after.sameAttr).toBe(true);
        expect(after.sameArray).toBe(true);
        expect(after.sameCompanion).toBe(true);

        // Edge version stable (fixed circle — no per-latitude disk rebuild)
        expect(after.edgeVersion).toBe(before.edgeVersion);

        // Companion valid throughout
        expect(after.companionVisible).toBe(true);
        expect(after.edgeAttrCount).toBeGreaterThan(0);

        // Zero new ELEMENT_ARRAY_BUFFER bufferData calls during reverse cruise
        const afterElem = await page.evaluate(() => window.__glStats.elemBufferDataCount);
        expect(afterElem).toBe(baselineElem);

        await test.info().attach('wireframe-reverse-state.json', {
            body: JSON.stringify({
                before: { edgeAttrCount: before.edgeAttrCount, edgeVersion: before.edgeVersion, lat: before.lat },
                after: { edgeAttrCount: after.edgeAttrCount, edgeVersion: after.edgeVersion, lat: after.lat, speed: after.speed },
                identity: { sameAttr: after.sameAttr, sameArray: after.sameArray, sameCompanion: after.sameCompanion },
                elemBufferUploads: afterElem - baselineElem,
            }, null, 2),
            contentType: 'application/json',
        });
    });

    test('NASA fallback: reverse movement with aborted imagery', async ({ page }) => {
        // Abort all non-localhost requests (NASA WMS tiles) for deterministic fallback
        await page.route('**/*', async (route, request) => {
            const url = new URL(request.url());
            if (url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
                await route.abort();
            } else {
                await route.continue();
            }
        });

        await page.goto(`${FLIGHT_URL}?imagery=nasa`, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        // Verify NASA mode active (imagery unavailable — black fallback)
        const modeState = await page.evaluate(() => {
            const { terrain, nav } = window._flightApp;
            return {
                surfaceMode: terrain.surfaceMode,
                ready: terrain.ready,
                lat: nav.geoLat,
                lon: nav.geoLon,
            };
        });
        expect(modeState.surfaceMode).toBe('imagery');
        expect(modeState.ready).toBe(true);

        // S tap → reverse, brief movement ~1s
        await page.keyboard.press('KeyS');
        await page.waitForTimeout(1000);

        const afterReverse = await page.evaluate(() => {
            const { nav, APP } = window._flightApp;
            const gl = APP.renderer.getContext();
            return {
                speed: nav.forwardSpeed,
                lat: nav.geoLat,
                lon: nav.geoLon,
                glError: gl.getError(),   // 0 = NO_ERROR
            };
        });

        expect(afterReverse.speed).toBe(-0.5);
        // Heading 135° SE → reverse increases lat, decreases lon
        expect(afterReverse.lat).toBeGreaterThan(modeState.lat);
        expect(afterReverse.lon).toBeLessThan(modeState.lon);

        await test.info().attach('nasa-fallback-state.json', {
            body: JSON.stringify({
                surfaceMode: modeState.surfaceMode,
                before: { lat: modeState.lat, lon: modeState.lon },
                after: { lat: afterReverse.lat, lon: afterReverse.lon, speed: afterReverse.speed },
                glError: afterReverse.glError,
                imageryNote: 'NASA WMS requests aborted — deterministic black fallback',
            }, null, 2),
            contentType: 'application/json',
        });
    });
});
