/**
 * Browser integration tests for NASA imagery overlay on the bathymetric
 * flight spinoff.  Loads the actual entry at ?imagery=nasa with real
 * GEBCO tiles and intercepted / live tiles of PRISM's own copy of NASA's
 * Blue Marble (data/BlueMarble, cut into the overlay grid in the page;
 * Kaveh 2026-11-12, "Our own copy": NASA's map server no longer asked).
 *
 * Tests verify WMS scheduling, cache and compositor behaviour through
 * the real flight entry point.  Each test clearly labels whether it uses
 * simulated (intercepted) or live network responses.
 *
 * FlightNavigation API: forwardSpeed is a direct property, not a method.
 * waitForFunction timeout is passed as the second argument object.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { FLIGHT_TEST_TIMEOUT } from '../helpers/flight-helpers.mjs';

const FLIGHT_URL = `${APP_BASE}/programs/bathymetric-flight/`;

test.describe.configure({ timeout: FLIGHT_TEST_TIMEOUT });
const NASA_URL = `${FLIGHT_URL}?imagery=nasa`;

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
            const t = app.terrain;
            return {
                ready: t?._ready, tilesRendered: t?._tilesRendered,
                disposed: t?._disposed, hasWms: !!t?.wms,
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

// ── NASA mode initialisation ──────────────────────────────────────

test('NASA mode: WMS created with continuousTravel opt-in', async ({ page }) => {
    await page.goto(NASA_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await waitForFlight(page);

    const result = await page.evaluate(() => {
        const t = window._flightApp.terrain;
        const wms = t?.wms;
        return {
            hasWms: !!wms,
            isDrapeMode: wms?.isDrapeMode,
            continuousTravel: wms?.continuousTravel,
            tileMode: wms?.tileMode,
            hasCompositeCallback: typeof wms?.onTileComposite === 'function',
            hasLiveGetter: typeof wms?._getDrapeGeoBounds === 'function',
        };
    });

    expect(result.hasWms).toBe(true);
    expect(result.isDrapeMode).toBe(true);
    expect(result.continuousTravel).toBe(true);
    expect(result.tileMode).toBe(true);
    expect(result.hasCompositeCallback).toBe(true);
    expect(result.hasLiveGetter).toBe(true);
});

// ── Default local mode unchanged ──────────────────────────────────

test('default local mode: no WMS, zero NASA requests', async ({ page }) => {
    const nasaRequests = [];
    page.on('request', req => {
        try {
            if (new URL(req.url()).hostname === 'gibs.earthdata.nasa.gov' || req.url().includes('/data/BlueMarble/')) {
                nasaRequests.push(req.url());
            }
        } catch { /* ignore non-URL requests */ }
    });

    await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await waitForFlight(page);

    const result = await page.evaluate(() => {
        const t = window._flightApp.terrain;
        return { hasWms: !!t?.wms };
    });

    expect(result.hasWms).toBe(false);
    expect(nasaRequests.length).toBe(0);
});

// ── Disposal safety ───────────────────────────────────────────────

test('NASA mode disposal: no errors after terrain dispose', async ({ page }) => {
    await page.goto(NASA_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await waitForFlight(page);

    const result = await page.evaluate(async () => {
        const t = window._flightApp.terrain;
        const hadWms = !!t.wms;

        t.dispose();

        // Wait to ensure no deferred callbacks resurrect resources
        await new Promise(r => setTimeout(r, 500));

        return {
            hadWms,
            disposed: t._disposed,
            wmsNull: t.wms === null,
            demNull: t.dem === null,
        };
    });

    expect(result.hadWms).toBe(true);
    expect(result.disposed).toBe(true);
    expect(result.wmsNull).toBe(true);
    expect(result.demNull).toBe(true);
});

// ── Consolidated intercepted flight scenario ─────────────────────
// Simulated networking with varied delays, motion+zoom, held/reversed
// arrivals, stop settle, registration check.  ~15s bounded.

test('[simulated] flight scenario: motion decode, zoom, held arrivals, stop settle, registration', async ({ page }) => {
    // CORS-valid 1x1 PNG with varied response delays to reorder completion
    const pngBytes = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        'base64'
    );
    const corsHeaders = {
        'content-type': 'image/png',
        'access-control-allow-origin': '*',
    };
    const delays = [30, 80, 10, 50, 20, 60, 5, 45, 70, 15, 55, 35];
    let requestCount = 0;
    const urlAttempts = new Map();   // URL → attempt count
    const activeUrls = new Set();    // currently in-flight URLs
    let concurrentDuplicateUrl = null;
    let failedCount = 0;             // unexpected non-abort load failures
    let cancelledCount = 0;          // AbortError cancellations (zoom changes)
    const heldRoutes = [];
    let holdMode = false;

    // Track request failures/cancellations via page events
    page.on('requestfailed', req => {
        try {
            if (!req.url().includes('/data/BlueMarble/500m/')) return;
            const url = req.url();
            activeUrls.delete(url);
            if (req.failure()?.errorText?.includes('aborted') ||
                req.failure()?.errorText?.includes('net::ERR_ABORTED')) {
                cancelledCount++;
            } else {
                failedCount++;
            }
        } catch { /* ignore non-URL */ }
    });

    await page.route('**/data/BlueMarble/500m/**', async route => {
        requestCount++;
        const url = route.request().url();
        urlAttempts.set(url, (urlAttempts.get(url) || 0) + 1);
        if (activeUrls.has(url)) concurrentDuplicateUrl = url;
        activeUrls.add(url);

        if (holdMode && heldRoutes.length < 4) {
            heldRoutes.push(route);
            return;
        }
        const delay = delays[requestCount % delays.length];
        await new Promise(r => setTimeout(r, delay));
        await route.fulfill({ body: pngBytes, headers: corsHeaders });
        // Mark URL completed AFTER fulfilment
        activeUrls.delete(url);
    });

    await page.goto(NASA_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await waitForFlight(page);

    // ── Phase 1: WMS/DEM readiness at scale 6, instrument render ──
    const setup = await page.evaluate(() => {
        const terrain = window._flightApp.terrain;
        const wms = terrain?.wms;
        const dem = terrain?.dem;
        const nav = window._flightApp.nav;
        if (!wms || !dem) return { hasWms: false };

        // Set viewScale=6 for closer starting zoom
        nav.viewScale = 6;
        terrain.update(nav.geoLat, nav.geoLon, nav.viewScale, nav.heading);

        const u = dem.planeMaterial?.uniforms;
        const hasOverlayUniforms = !!(u?.overlayPanOffset && u?.overlayBounds && u?.meshGeoBounds);

        // Snapshot initial decoded cache keys and demanded keys
        window._initialCacheKeys = new Set(wms._tileCache.keys());
        window._initialDemandKeys = wms._lastDemandKeys
            ? new Set(wms._lastDemandKeys) : new Set();

        // Render + registration instrumentation
        window._renderLog = {
            phase: 'setup',
            motionCheckedFrames: 0,
            stopCheckedFrames: 0,
            maxMappingError: 0,
            motionPubs: 0,
            stopPubs: 0,
            changedSizePubs: 0,
            coherenceCheckedPubs: 0,
            maxCanvasCoherenceError: 0,
            initialZoom: dem._renderedZoom,
            zoomChanged: false,
            demCommits: 0,
            lastCommitZoom: dem._renderedZoom,
        };

        // Instrument _compositeTiles to record actual canvas geography
        // (square extent centred at requested latitude).
        const origCompositeTiles = wms._compositeTiles.bind(wms);
        wms._compositeTiles = function(tiles, vpBounds) {
            const lr = vpBounds.east - vpBounds.west;
            const lc = (vpBounds.north + vpBounds.south) / 2;
            // Independently compute texel-aligned canvas geography
            // matching production _compositeTiles alignment logic
            const texelDeg = lr / 2048;
            const w = wms.continuousTravel
                ? Math.round(vpBounds.west / texelDeg) * texelDeg
                : vpBounds.west;
            const rawS = lc - lr / 2;
            const s = wms.continuousTravel
                ? Math.round(rawS / texelDeg) * texelDeg : rawS;
            window._lastCanvasGeo = {
                west: w, east: w + lr, south: s, north: s + lr,
            };
            return origCompositeTiles(tiles, vpBounds);
        };

        // Instrument renderer.render (single callback, no second loop)
        const renderer = window._flightApp.APP.renderer;
        const origRender = renderer.render.bind(renderer);
        renderer.render = (scene, camera) => {
            const log = window._renderLog;
            if (log.phase === 'setup') { origRender(scene, camera); return; }

            // Track DEM zoom/commit changes
            const curZoom = dem._renderedZoom;
            if (curZoom !== log.initialZoom) log.zoomChanged = true;
            if (curZoom !== log.lastCommitZoom) {
                log.demCommits++;
                log.lastCommitZoom = curZoom;
            }

            // Registration check: ONLY equal-size shader fast path.
            // Changed-size coherence is validated in onTileComposite below.
            const u2 = dem.planeMaterial?.uniforms;
            if (u2?.overlayPanOffset && u2?.overlayBounds && u2?.meshGeoBounds) {
                const op = u2.overlayPanOffset.value;
                const ob = u2.overlayBounds.value;  // vec4(west, south, east, north)
                const mb = u2.meshGeoBounds.value;
                const meshW = mb.z - mb.x;
                const meshH = mb.w - mb.y;
                const olW = ob.z - ob.x;
                const olH = ob.w - ob.y;

                if (olW > 0 && olH > 0 && meshW > 0 && meshH > 0 &&
                    Math.abs(meshW - olW) < 0.01 && Math.abs(meshH - olH) < 0.01) {
                    // Equal-size: overlayPanOffset must match normalised
                    // geographic centre difference — strict 1e-6 tolerance.
                    const meshCLon = (mb.x + mb.z) / 2;
                    const meshCLat = (mb.y + mb.w) / 2;
                    const olCLon = (ob.x + ob.z) / 2;
                    const olCLat = (ob.y + ob.w) / 2;
                    let dLon = meshCLon - olCLon;
                    if (dLon > 180) dLon -= 360;
                    if (dLon < -180) dLon += 360;
                    const expectedX = dLon / olW;
                    const expectedY = (meshCLat - olCLat) / olH;
                    const err = Math.abs(op.x - expectedX)
                              + Math.abs(op.y - expectedY);
                    log.maxMappingError = Math.max(log.maxMappingError, err);
                    if (log.phase === 'motion') log.motionCheckedFrames++;
                    else if (log.phase === 'stop') log.stopCheckedFrames++;
                }
            }
            origRender(scene, camera);
        };

        // Publication tracking.  Every publication must find the mesh box
        // uniform already describing the mosaic it drapes: the renderer sets
        // it at each commit (commitMeshGeo, Kaveh 2026-11-13: the drape on
        // the committed ground, never a stale box), zoom transitions too.
        // Each publication's bounds must match the actual _compositeTiles
        // canvas geography (texture/bounds coherence).
        const origComposite = wms.onTileComposite;
        wms.onTileComposite = (tex, bounds) => {
            const log = window._renderLog;
            if (log.phase === 'motion') log.motionPubs++;
            else if (log.phase === 'stop') log.stopPubs++;

            // A stale mesh box: callback bounds of another size than the
            // mesh-box uniform at publication time
            const u2 = dem.planeMaterial?.uniforms;
            if (u2?.meshGeoBounds) {
                const mb = u2.meshGeoBounds.value;
                const meshW = mb.z - mb.x;
                const meshH = mb.w - mb.y;
                const olW = bounds.east - bounds.west;
                const olH = bounds.north - bounds.south;
                if (Math.abs(meshW - olW) >= 0.01 || Math.abs(meshH - olH) >= 0.01) {
                    log.changedSizePubs++;
                }
            }
            const cg = window._lastCanvasGeo;
            if (cg) {
                log.coherenceCheckedPubs++;
                const coherenceErr = Math.abs(bounds.west - cg.west)
                    + Math.abs(bounds.east - cg.east)
                    + Math.abs(bounds.south - cg.south)
                    + Math.abs(bounds.north - cg.north);
                log.maxCanvasCoherenceError = Math.max(
                    log.maxCanvasCoherenceError, coherenceErr);
            }

            if (origComposite) origComposite(tex, bounds);
        };

        return {
            hasWms: true,
            hasOverlayUniforms,
            viewScale: nav.viewScale,
            initialZoom: dem._renderedZoom,
        };
    });

    expect(setup.hasWms).toBe(true);
    expect(setup.hasOverlayUniforms).toBe(true);
    expect(setup.viewScale).toBe(6);

    // ── Phase 2: forward motion 20km/s + turn + zoom-in ──
    await page.evaluate(() => {
        window._renderLog.phase = 'motion';
        const nav = window._flightApp.nav;
        nav.forwardSpeed = 20;
        nav._yawInput = 0.5;
    });
    // 2s forward+turn, then zoom-in for ~1s, then 1s more
    await page.waitForTimeout(2000);
    await page.evaluate(() => { window._flightApp.nav._zoomInput = -1; });
    await page.waitForTimeout(1000);
    await page.evaluate(() => { window._flightApp.nav._zoomInput = 0; });
    await page.waitForTimeout(1000);

    // Observe new decoded cache entries DURING motion (forwardSpeed>0)
    const duringMotion = await page.evaluate(() => {
        const wms = window._flightApp.terrain?.wms;
        const initialKeys = window._initialCacheKeys;
        const initialDemand = window._initialDemandKeys;
        let motionNewDecoded = 0;
        for (const key of wms._tileCache.keys()) {
            if (!initialKeys.has(key) && !initialDemand.has(key)) {
                motionNewDecoded++;
            }
        }
        const log = window._renderLog;
        return {
            motionNewDecoded,
            motionPubs: log.motionPubs,
            motionCheckedFrames: log.motionCheckedFrames,
            maxMappingError: log.maxMappingError,
            forwardSpeed: window._flightApp.nav.forwardSpeed,
            currentViewScale: window._flightApp.nav.viewScale,
        };
    });

    // Positive decode and publications WHILE forwardSpeed > 0
    expect(duringMotion.forwardSpeed).toBe(20);
    expect(duringMotion.motionNewDecoded).toBeGreaterThan(0);
    expect(duringMotion.motionPubs).toBeGreaterThan(0);
    // ViewScale must have changed from the zoom input
    expect(duringMotion.currentViewScale).not.toBe(6);

    // ── Phase 3: hold responses, navigate to uncached region, stop ──
    holdMode = true;

    // Shift 90° east to force tile demand for uncached tiles.
    // The route handler holds new requests; _tilePending grows.
    await page.evaluate(() => {
        const nav = window._flightApp.nav;
        const terrain = window._flightApp.terrain;
        nav.geoLon += 90;
        terrain.update(nav.geoLat, nav.geoLon, nav.viewScale, nav.heading);
    });

    // Wait bounded for held pending work to accumulate
    await page.waitForFunction(
        () => (window._flightApp.terrain?.wms?._tilePending.size || 0) > 0,
        null,
        { timeout: 5000 }
    );

    // Stop navigation
    await page.evaluate(() => {
        const nav = window._flightApp.nav;
        nav.forwardSpeed = 0;
        nav._yawInput = 0;
        window._renderLog.phase = 'stop';
    });

    // Assert pending > 0 at the stop (held responses for uncached region)
    const pendingAtStop = await page.evaluate(() => {
        return window._flightApp.terrain?.wms?._tilePending.size || 0;
    });

    const cacheBeforeRelease = await page.evaluate(() => {
        return window._flightApp.terrain?.wms?._tileCache.size || 0;
    });
    const pubsBeforeRelease = await page.evaluate(() => {
        return window._renderLog.stopPubs;
    });

    // Release held responses in REVERSE order
    for (let i = heldRoutes.length - 1; i >= 0; i--) {
        await heldRoutes[i].fulfill({ body: pngBytes, headers: corsHeaders });
        // Mark completed AFTER fulfilment
        const url = heldRoutes[i].request().url();
        activeUrls.delete(url);
        await new Promise(r => setTimeout(r, 30));
    }
    holdMode = false;

    // Wait for late completions and render frames after stop
    await page.waitForTimeout(2000);

    // ── Final measurements ──
    const final = await page.evaluate(() => {
        const terrain = window._flightApp.terrain;
        const wms = terrain?.wms;
        const dem = terrain?.dem;
        const nav = window._flightApp.nav;
        const log = window._renderLog;

        return {
            motionNewDecoded: (() => {
                let c = 0;
                for (const key of wms._tileCache.keys()) {
                    if (!window._initialCacheKeys.has(key) &&
                        !window._initialDemandKeys.has(key)) c++;
                }
                return c;
            })(),
            motionPubs: log.motionPubs,
            stopPubs: log.stopPubs,
            changedSizePubs: log.changedSizePubs,
            coherenceCheckedPubs: log.coherenceCheckedPubs,
            maxCanvasCoherenceError: log.maxCanvasCoherenceError,
            motionCheckedFrames: log.motionCheckedFrames,
            stopCheckedFrames: log.stopCheckedFrames,
            maxMappingError: log.maxMappingError,
            zoomChanged: log.zoomChanged,
            initialZoom: log.initialZoom,
            finalZoom: dem?._renderedZoom,
            demCommits: log.demCommits,
            finalViewScale: nav.viewScale,
            pendingFinal: wms?._tilePending.size || 0,
            cacheFinal: wms?._tileCache.size || 0,
        };
    });

    // Motion decode: new source keys decoded during motion
    expect(final.motionNewDecoded).toBeGreaterThan(0);
    // Positive publications during motion
    expect(final.motionPubs).toBeGreaterThan(0);
    // Pending > 0 at the stop (held responses)
    expect(pendingAtStop).toBeGreaterThan(0);
    // Held routes were actually used (reversed arrivals occurred)
    expect(heldRoutes.length).toBeGreaterThan(0);
    // Late publication activity AFTER stop from released held responses
    expect(final.stopPubs).toBeGreaterThan(pubsBeforeRelease);
    // Cache grew after releasing held responses
    expect(final.cacheFinal).toBeGreaterThan(cacheBeforeRelease);
    // Registration: equal-size checked render frames in BOTH phases
    expect(final.motionCheckedFrames).toBeGreaterThan(0);
    expect(final.stopCheckedFrames).toBeGreaterThan(0);
    // Strict equal-size shader alignment below 1e-6
    expect(final.maxMappingError).toBeLessThan(1e-6);
    // No publication against a stale mesh box, zoom transitions included
    // (the zoom change itself: zoomChanged below)
    expect(final.changedSizePubs).toBe(0);
    // Canvas coherence on every publication: callback bounds match the
    // compositor's canvas geography
    expect(final.coherenceCheckedPubs).toBeGreaterThanOrEqual(final.motionPubs + final.stopPubs);
    expect(final.maxCanvasCoherenceError).toBe(0);
    // Actual scale/zoom change occurred
    expect(final.zoomChanged).toBe(true);
    expect(final.finalViewScale).not.toBe(6);
    // Positive DEM commits
    expect(final.demCommits).toBeGreaterThan(0);
    // Request integrity: per-URL attempt tracking
    // No concurrent duplicate URL (same URL in-flight twice simultaneously)
    expect(concurrentDuplicateUrl).toBeNull();
    // Every URL requested at most once — no retry/repeat in this fixture
    // (all intercepted responses succeed; cancellations tracked separately)
    const maxAttempts = Math.max(...urlAttempts.values());
    expect(maxAttempts).toBe(1);
    // Total requests == unique URLs (no duplicates)
    expect(requestCount).toBe(urlAttempts.size);
    // Zero unexpected non-abort failures (all routes fulfilled with 200)
    expect(failedCount).toBe(0);
    // Conservative finite guard: 4s motion across multiple zoom levels
    // (scale 6→~2, z5-z8) legitimately demands hundreds of unique tiles.
    // 330 unique URLs observed in Astra trace; cap at 600 for variance.
    expect(requestCount).toBeGreaterThan(0);
    expect(requestCount).toBeLessThan(600);
    // Pending slots bounded by TILE_CONCURRENCY
    expect(final.pendingFinal).toBeLessThanOrEqual(4);
});

// ── Uniform geographic alignment at fixed zoom ───────────────────
// Fixed scale 6, genuine warm cache, two speeds (1 and 20 km/s).
// Validates single compositor width, uniform lon+lat shader
// registration across speed 1 / speed 20 / stop phases.

test('[simulated] stable compositor: uniform geographic alignment, single width at fixed zoom', async ({ page }) => {
    const pngBytes = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        'base64'
    );
    const corsHeaders = {
        'content-type': 'image/png',
        'access-control-allow-origin': '*',
    };
    await page.route('**/data/BlueMarble/500m/**', async route => {
        await route.fulfill({ body: pngBytes, headers: corsHeaders });
    });

    await page.goto(NASA_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await waitForFlight(page);

    // Fixed scale 6, instrument publication and renderer
    await page.evaluate(() => {
        const terrain = window._flightApp.terrain;
        const wms = terrain.wms;
        const dem = terrain.dem;
        const nav = window._flightApp.nav;

        nav.viewScale = 6;
        terrain.update(nav.geoLat, nav.geoLon, nav.viewScale, nav.heading);

        // Fixed geographic landmark near initial camera position
        window._lmLon = nav.geoLon;
        window._lmLat = nav.geoLat;

        window._stabLog = {
            phase: 'warmup',
            motionPubs: 0,
            stopPubs: 0,
            widths: [],
            speed1Frames: 0,
            speed20Frames: 0,
            stopFrames: 0,
            maxErrLon: 0,
            maxErrLat: 0,
        };

        // Instrument onTileComposite: track widths and tag phases
        const origComposite = wms.onTileComposite;
        wms.onTileComposite = (tex, bounds) => {
            const log = window._stabLog;
            if (log.phase !== 'warmup') {
                log.widths.push(bounds.east - bounds.west);
                if (log.phase === 'speed1' || log.phase === 'speed20')
                    log.motionPubs++;
                else if (log.phase === 'stop') log.stopPubs++;
            }
            if (origComposite) origComposite(tex, bounds);
        };

        // Instrument renderer.render: uniform lon+lat registration check.
        // Equal-size shader path: reconstruct landmark geo from overlay
        // UV + panOffset and compare to known position in both axes.
        const renderer = window._flightApp.APP.renderer;
        const origRender = renderer.render.bind(renderer);
        renderer.render = (scene, camera) => {
            const log = window._stabLog;
            if (log.phase !== 'warmup') {
                const u = dem.planeMaterial?.uniforms;
                if (u?.overlayPanOffset && u?.overlayBounds && u?.meshGeoBounds) {
                    const op = u.overlayPanOffset.value;
                    const ob = u.overlayBounds.value;
                    const mb = u.meshGeoBounds.value;
                    const meshW = mb.z - mb.x;
                    const meshH = mb.w - mb.y;
                    const olW = ob.z - ob.x;
                    const olH = ob.w - ob.y;
                    if (olW > 0 && meshW > 0 &&
                        Math.abs(meshW - olW) < 0.01 &&
                        Math.abs(meshH - olH) < 0.01) {
                        // Longitude registration
                        const lm = window._lmLon;
                        const vUvX = (lm - mb.x) / meshW;
                        if (vUvX >= 0 && vUvX <= 1) {
                            const reconLon = ob.x + (vUvX + op.x) * olW;
                            log.maxErrLon = Math.max(log.maxErrLon,
                                Math.abs(reconLon - lm));
                        }
                        // Latitude registration
                        const ll = window._lmLat;
                        const vUvY = (ll - mb.y) / meshH;
                        if (vUvY >= 0 && vUvY <= 1) {
                            const reconLat = ob.y + (vUvY + op.y) * olH;
                            log.maxErrLat = Math.max(log.maxErrLat,
                                Math.abs(reconLat - ll));
                        }
                        if (log.phase === 'speed1') log.speed1Frames++;
                        else if (log.phase === 'speed20') log.speed20Frames++;
                        else if (log.phase === 'stop') log.stopFrames++;
                    }
                }
            }
            origRender(scene, camera);
        };
    });

    // Genuine warm cache: every demand key cached, zero pending, zero queue
    await page.waitForFunction(() => {
        const wms = window._flightApp.terrain?.wms;
        if (!wms) return false;
        if ((wms._tilePending?.size || 0) > 0) return false;
        if ((wms._fetchQueue?.length || 0) > 0) return false;
        const demand = wms._lastDemandKeys;
        if (!demand || demand.size === 0) return false;
        for (const k of demand) {
            if (!wms._tileCache.has(k)) return false;
        }
        return true;
    }, null, { timeout: 15000 });

    // ── Motion at 1 km/s ──
    await page.evaluate(() => {
        window._stabLog.phase = 'speed1';
        window._flightApp.nav.forwardSpeed = 1;
    });
    await page.waitForTimeout(2000);

    // ── Motion at 20 km/s ──
    await page.evaluate(() => {
        window._stabLog.phase = 'speed20';
        window._flightApp.nav.forwardSpeed = 20;
    });
    await page.waitForTimeout(2000);

    // ── Stop ──
    await page.evaluate(() => {
        window._flightApp.nav.forwardSpeed = 0;
        window._stabLog.phase = 'stop';
    });
    await page.waitForTimeout(1500);

    const result = await page.evaluate(() => {
        const log = window._stabLog;
        const uniqueWidths = [...new Set(
            log.widths.map(w => +w.toFixed(9))
        )];
        return {
            motionPubs: log.motionPubs,
            stopPubs: log.stopPubs,
            speed1Frames: log.speed1Frames,
            speed20Frames: log.speed20Frames,
            stopFrames: log.stopFrames,
            uniqueWidthCount: uniqueWidths.length,
            maxErrLon: log.maxErrLon,
            maxErrLat: log.maxErrLat,
        };
    });

    // Positive publications in motion and stop phases
    expect(result.motionPubs).toBeGreaterThan(0);
    expect(result.stopPubs).toBeGreaterThan(0);
    // Positive checked frames at each speed and stop
    expect(result.speed1Frames).toBeGreaterThan(0);
    expect(result.speed20Frames).toBeGreaterThan(0);
    expect(result.stopFrames).toBeGreaterThan(0);
    // Exactly ONE width at fixed zoom
    expect(result.uniqueWidthCount).toBe(1);
    // Uniform geographic registration in both axes < 1e-6
    expect(result.maxErrLon).toBeLessThan(1e-6);
    expect(result.maxErrLat).toBeLessThan(1e-6);
});
