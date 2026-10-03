/**
 * Potential FPS estimate tests for the Bathymetric Flight spin-off.
 *
 * Controlled tests use an isolated PerformanceMonitor with a tiny GL
 * stub — no dependency on real GPU timer extension, query pool, or RAF
 * cadence.  Each scenario runs in a single synchronous page.evaluate.
 * Live flight lifecycle test pauses APP.running to avoid RAF races.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { FLIGHT_TEST_TIMEOUT } from '../helpers/flight-helpers.mjs';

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

/** GL stub factory — returns { gl, ext } with controllable query results. */
function glStubSource() {
    return `function createGLStub() {
        const EXT = { GPU_DISJOINT_EXT: 0x8FBB, TIME_ELAPSED_EXT: 0x88BF };
        let disjoint = false;
        const results = new Map();
        let qid = 0;
        const gl = {
            QUERY_RESULT_AVAILABLE: 0x8867,
            QUERY_RESULT: 0x8866,
            canvas: document.createElement('canvas'),
            VENDOR: 0x1F00, RENDERER: 0x1F01,
            getExtension(n) {
                if (n === 'EXT_disjoint_timer_query_webgl2') return EXT;
                return null;
            },
            getParameter(p) {
                if (p === EXT.GPU_DISJOINT_EXT) return disjoint;
                return 'stub';
            },
            createQuery() { return { _id: ++qid }; },
            beginQuery(t, q) { results.delete(q); }, endQuery() {}, deleteQuery() {},
            getQueryParameter(q, p) {
                const r = results.get(q);
                if (!r) return p === 0x8867 ? false : 0;
                return p === 0x8867 ? r.avail : r.ns;
            },
            _setDisjoint(v) { disjoint = v; },
            _setResult(q, avail, ns) { results.set(q, { avail, ns }); },
        };
        return { gl, EXT };
    }`;
}

test.describe('Potential FPS Estimate — Controlled', () => {
    test.describe.configure({ mode: 'serial' });

    test('CPU/GPU-dominant pairs and >120 reachable', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const r = await page.evaluate(new Function(`
            ${glStubSource()}
            const { gl, EXT } = createGLStub();
            const PM = window._flightApp.perfMonitor.constructor;
            const pm = new PM({ potentialMode: 'estimate' });
            pm.mount(document.createElement('div'));
            pm.setWebGLContext(gl);

            function inject(gpuNs, cpuMs) {
                const q = pm.gpuQueryPool.pop();
                gl._setResult(q, true, gpuNs);
                pm.pendingQueries.push({
                    query: q,
                    timestamp: performance.now() - 10,
                    cpuWork: cpuMs,
                    epoch: pm._epoch,
                });
                pm._processGpuQueries();
                return { fps: pm.potentialFps, valid: pm._potentialValid };
            }

            // GPU-dominant: 5ms GPU > 3ms CPU → 1000/5 = 200
            const gpuDom = inject(5e6, 3);
            // CPU-dominant: 4ms GPU < 8ms CPU → 1000/8 = 125
            const cpuDom = inject(4e6, 8);
            // No cap: 2ms each → 1000/2 = 500
            const noCap = inject(2e6, 2);

            pm.dispose();
            return { gpuDom, cpuDom, noCap };
        `));

        expect(r.gpuDom).toEqual({ fps: 200, valid: true });
        expect(r.cpuDom).toEqual({ fps: 125, valid: true });
        expect(r.noCap).toEqual({ fps: 500, valid: true });
    });

    test('valid→invalid: zero, NaN, Infinity, unsupported, expired sample', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const r = await page.evaluate(new Function(`
            ${glStubSource()}
            const { gl, EXT } = createGLStub();
            const PM = window._flightApp.perfMonitor.constructor;
            const pm = new PM({ potentialMode: 'estimate' });
            pm.mount(document.createElement('div'));
            pm.setWebGLContext(gl);

            function inject(gpuNs, cpuMs, extra) {
                const q = pm.gpuQueryPool.pop();
                gl._setResult(q, true, gpuNs);
                pm.pendingQueries.push({
                    query: q,
                    timestamp: performance.now() - (extra?.age ?? 10),
                    cpuWork: cpuMs,
                    epoch: extra?.epoch ?? pm._epoch,
                });
                pm._processGpuQueries();
                return {
                    fps: pm.potentialFps,
                    valid: pm._potentialValid,
                    gpuTime: pm.gpuTime,
                };
            }

            function establish() { return inject(5e6, 4); }

            const results = {};

            // Establish valid baseline (200 FPS)
            results.baseline = establish();

            // Zero GPU → invalidate
            results.zeroGpu = inject(0, 4);

            // Re-establish, then NaN CPU → invalidate
            establish();
            results.nanCpu = inject(5e6, NaN);

            // Re-establish, then Infinity GPU → invalidate
            establish();
            results.infGpu = inject(Infinity, 4);

            // Re-establish, then test unsupported timer
            establish();
            pm.gpuTimerSupported = false;
            pm._processGpuQueries();
            results.unsupported = {
                valid: pm._potentialValid,
                fps: pm.potentialFps,
                gpuTime: pm.gpuTime,
            };
            pm.gpuTimerSupported = true;

            // Re-establish, then expire displayed sample
            establish();
            pm._lastValidTime = performance.now() - 600;
            pm._processGpuQueries();
            results.expired = {
                valid: pm._potentialValid,
                fps: pm.potentialFps,
                gpuTime: pm.gpuTime,
            };

            // Re-establish, then disjoint → invalidate
            establish();
            gl._setDisjoint(true);
            // Push a valid-looking query that disjoint should discard
            const qd = pm.gpuQueryPool.pop();
            gl._setResult(qd, true, 5e6);
            pm.pendingQueries.push({
                query: qd, timestamp: performance.now() - 10,
                cpuWork: 4, epoch: pm._epoch,
            });
            pm._processGpuQueries();
            results.disjoint = {
                valid: pm._potentialValid,
                fps: pm.potentialFps,
                gpuTime: pm.gpuTime,
                pending: pm.pendingQueries.length,
            };
            gl._setDisjoint(false);

            // Re-establish, then stale already-available query → rejected,
            // original timestamp retained (not overwritten by retrieval)
            establish();
            const staleTs = performance.now() - 600;
            const qs = pm.gpuQueryPool.pop();
            gl._setResult(qs, true, 5e6);
            pm.pendingQueries.push({
                query: qs, timestamp: staleTs,
                cpuWork: 4, epoch: pm._epoch,
            });
            const beforeStale = pm._lastValidTime;
            pm._lastValidTime = performance.now() - 600;
            pm._processGpuQueries();
            results.staleAvailable = {
                valid: pm._potentialValid,
                fps: pm.potentialFps,
                // _lastValidTime must not have been updated by the stale query
                timestampPreserved: pm._lastValidTime <= beforeStale,
            };

            pm.dispose();
            return results;
        `));

        expect(r.baseline).toMatchObject({ fps: 200, valid: true });
        // Each invalid transition clears estimate AND gpu values
        expect(r.zeroGpu).toMatchObject({ valid: false, fps: 0, gpuTime: 0 });
        expect(r.nanCpu).toMatchObject({ valid: false, fps: 0 });
        expect(r.infGpu).toMatchObject({ valid: false, fps: 0, gpuTime: 0 });
        expect(r.unsupported).toMatchObject({ valid: false, fps: 0, gpuTime: 0 });
        expect(r.expired).toMatchObject({ valid: false, fps: 0, gpuTime: 0 });
        expect(r.disjoint).toMatchObject({ valid: false, fps: 0, gpuTime: 0, pending: 0 });
        expect(r.staleAvailable).toMatchObject({ valid: false, fps: 0, timestampPreserved: true });
    });

    test('epoch rejection, active-query reset, delayed own-frame pairing', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const r = await page.evaluate(new Function(`
            ${glStubSource()}
            const { gl, EXT } = createGLStub();
            const PM = window._flightApp.perfMonitor.constructor;
            const pm = new PM({ potentialMode: 'estimate' });
            pm.mount(document.createElement('div'));
            pm.setWebGLContext(gl);

            const results = {};

            // ── Epoch rejection ──
            // Establish valid at epoch N
            const q1 = pm.gpuQueryPool.pop();
            gl._setResult(q1, true, 5e6);
            pm.pendingQueries.push({
                query: q1, timestamp: performance.now() - 10,
                cpuWork: 4, epoch: pm._epoch,
            });
            pm._processGpuQueries();
            results.preReset = { valid: pm._potentialValid, epoch: pm._epoch };

            // Reset bumps epoch
            pm.resetSampling();
            const newEpoch = pm._epoch;

            // Old-epoch query rejected, estimate stays invalid
            const q2 = pm.gpuQueryPool.pop();
            gl._setResult(q2, true, 5e6);
            pm.pendingQueries.push({
                query: q2, timestamp: performance.now() - 10,
                cpuWork: 4, epoch: newEpoch - 1,
            });
            // Backdate so expiry fires too
            pm._lastValidTime = performance.now() - 600;
            pm._processGpuQueries();
            results.oldEpoch = { valid: pm._potentialValid, fps: pm.potentialFps };

            // ── Active-query reset ──
            // Simulate an active query in progress
            const q3 = pm.gpuQueryPool.pop();
            pm.currentGpuQuery = q3;
            pm.resetSampling();
            results.activeReset = {
                currentQuery: pm.currentGpuQuery,
                poolHasQ3: pm.gpuQueryPool.includes(q3),
            };

            // ── Delayed own-frame CPU pairing ──
            // Use controlled clock to get deterministic frameTime
            const _now = performance.now;
            let clock = _now.call(performance);

            // begin() clears _currentFramePQ and sets frameStart
            performance.now = () => clock;
            pm.begin();
            const frameStart = clock;

            // endGpuTimer stamps _currentFramePQ reference
            clock += 1; // +1ms for beginRender
            pm.beginRender();
            pm.beginGpuTimer();
            clock += 4; // +4ms for render
            pm.endGpuTimer();
            pm.endRender();

            const pqRef = pm._currentFramePQ;
            results.pqRefExists = pqRef !== null;
            results.pqCpuBefore = pqRef?.cpuWork; // 0 (not yet stamped)

            // end() stamps actual frameTime (clock - frameStart = 5ms)
            pm.end();
            const savedCpuWork = pqRef?.cpuWork;
            results.pqCpuAfter = savedCpuWork; // should equal frameTime = 5
            results.frameTimeMatch = savedCpuWork === pm.frameTime;

            // Process once while query is NOT yet available — must stay pending
            pm._processGpuQueries();
            results.stillPending = pm.pendingQueries.includes(pqRef);

            // Advance clock so current frameTime differs from saved cpuWork
            // to prove the result pairs with the ORIGINAL frame, not current
            clock += 50;
            pm.begin(); // new frame, frameTime will differ
            clock += 12;
            pm.end();
            results.currentFrameTime = pm.frameTime; // ~12ms, not 5ms

            // Now mark the delayed query available and process
            if (pqRef) {
                gl._setResult(pqRef.query, true, 3e6); // 3ms GPU
                pm._processGpuQueries();
            }
            // CPU 5ms > GPU 3ms → 1000/5 = 200 (not 1000/12)
            results.delayedPair = {
                valid: pm._potentialValid,
                fps: pm.potentialFps,
                usedOriginalCpu: pm.potentialFps === 200,
            };

            performance.now = _now;
            pm.dispose();
            return results;
        `));

        expect(r.preReset.valid).toBe(true);
        expect(r.oldEpoch).toEqual({ valid: false, fps: 0 });
        expect(r.activeReset.currentQuery).toBeNull();
        expect(r.activeReset.poolHasQ3).toBe(true);
        expect(r.pqRefExists).toBe(true);
        expect(r.pqCpuBefore).toBe(0);
        expect(r.pqCpuAfter).toBe(5);
        expect(r.frameTimeMatch).toBe(true);
        expect(r.stillPending).toBe(true);
        expect(r.currentFrameTime).toBe(12);
        expect(r.delayedPair.valid).toBe(true);
        expect(r.delayedPair.fps).toBe(200);
        expect(r.delayedPair.usedOriginalCpu).toBe(true);
    });

    test('legacy mode: potentialFps = 1000 / renderTime', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const r = await page.evaluate(() => {
            const PM = window._flightApp.perfMonitor.constructor;
            const pm = new PM({ mode: 'potential' }); // default legacy
            pm.mount(document.createElement('div'));

            // Set controlled timing — no busy-wait
            const _now = performance.now;
            const base = _now.call(performance);
            performance.now = () => base + 5; // 5ms after renderStart
            pm.renderStart = base;
            pm.endRender();
            performance.now = _now;

            const result = {
                potentialMode: pm.options.potentialMode,
                renderTime: pm.renderTime,
                potentialFps: pm.potentialFps,
                ratio: pm.potentialFps / (1000 / pm.renderTime),
            };
            pm.dispose();
            return result;
        });

        expect(r.potentialMode).toBe('legacy');
        expect(r.renderTime).toBeCloseTo(5.0, 1);
        expect(r.potentialFps).toBeCloseTo(200, 0);
        expect(r.ratio).toBeCloseTo(1.0, 5);
    });

    test('live flight: show/hide reset, surface switch reset, dispose', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const r = await page.evaluate(() => {
            const app = window._flightApp;
            const pm = app.perfMonitor;
            const wasRunning = app.APP.running;
            app.APP.running = false; // pause RAF to prevent races

            const results = {};

            // Show panel — triggers resetSampling
            pm.show();
            const epochAfterShow = pm._epoch;
            results.showReset = {
                valid: pm._potentialValid,
                fps: pm.potentialFps,
                gpuTime: pm.gpuTime,
                visible: pm.isVisible(),
            };

            // Manually set valid state to test hide reset
            pm._potentialValid = true;
            pm.potentialFps = 999;
            pm.gpuTime = 5;
            const epochBeforeHide = pm._epoch;

            // Hide — triggers resetSampling
            pm.hide();
            results.hideReset = {
                valid: pm._potentialValid,
                fps: pm.potentialFps,
                gpuTime: pm.gpuTime,
                epochBumped: pm._epoch > epochBeforeHide,
            };

            // Show again for surface switch test
            pm.show();
            pm._potentialValid = true;
            pm.potentialFps = 888;
            const epochBeforeSwitch = pm._epoch;

            // Surface switch fires onSurfaceModeChange → resetSampling
            app.terrain.setSurfaceMode('wireframe');
            results.surfaceReset = {
                valid: pm._potentialValid,
                fps: pm.potentialFps,
                epochBumped: pm._epoch > epochBeforeSwitch,
            };
            app.terrain.setSurfaceMode('gebco');

            // Dispose
            pm.show(); // ensure visible for dispose coverage
            app.dispose();
            results.disposed = {
                gl: pm.gl,
                renderer: pm.threeRenderer,
                element: pm.element,
            };

            return results;
        });

        expect(r.showReset).toMatchObject({ valid: false, fps: 0, gpuTime: 0, visible: true });
        expect(r.hideReset).toMatchObject({ valid: false, fps: 0, gpuTime: 0, epochBumped: true });
        expect(r.surfaceReset).toMatchObject({ valid: false, fps: 0, epochBumped: true });
        expect(r.disposed).toEqual({ gl: null, renderer: null, element: null });
    });
});
