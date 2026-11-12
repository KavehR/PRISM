/**
 * Browser integration tests for the Bathymetric Free Flight spin-off.
 *
 * Loads the actual entry at /prism/programs/bathymetric-flight/ with real
 * GEBCO tiles. Verifies terrain loads with finite elevation data, camera
 * moves, controls respond, and takes screenshots as evidence.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { FLIGHT_TEST_TIMEOUT, freeCanvasPoint } from '../helpers/flight-helpers.mjs';

const FLIGHT_URL = `${APP_BASE}/programs/bathymetric-flight/`;

test.describe.configure({ timeout: FLIGHT_TEST_TIMEOUT });

// Minimum number of GEBCO tiles that must be requested for a valid render
const MIN_TILE_REQUESTS = 4;

/** Wait for terrain ready (tiles actually rendered, not just metadata loaded) */
async function waitForFlight(page, timeout = 45000) {
    try {
        await page.waitForFunction(
            () => window._flightApp?.terrain?.ready === true &&
                  window._flightApp?.terrain?._tilesRendered === true,
            { timeout }
        );
    } catch {
        // Capture diagnostic state on timeout so failure messages explain where init stalled
        const diag = await page.evaluate(() => {
            const app = window._flightApp;
            if (!app) return { stage: 'no-app' };
            const t = app.terrain;
            const dem = t?.dem;
            return {
                ready: t?._ready, tilesRendered: t?._tilesRendered,
                disposed: t?._disposed, hasDem: !!dem,
                hasMetadata: !!dem?.metadata, useAtlas: dem?.useAtlas,
                hasTileAtlas: !!dem?._tileAtlas, zoom: dem?.zoom,
                renderVersion: dem?._renderVersion,
                hasWorkerPool: !!dem?.workerPool,
                projection: dem?.projection,
                tileCache: dem?.tileCache?.cache?.size ?? 0,
                atlasDiag: typeof window._atlasDiag !== 'undefined' ? window._atlasDiag : null,
                appRunning: app.APP?.running,
                consoleErrors: window.__flightErrors ?? [],
            };
        });
        throw new Error(`waitForFlight timeout — state: ${JSON.stringify(diag)}`);
    }
    // Let a few rendered frames settle
    await page.waitForTimeout(1500);
    // Ensure navigation is not paused — parallel Playwright workers may
    // cause blur events that trigger _interruptFlight (pauses + freezes nav).
    await page.evaluate(() => {
        const nav = window._flightApp.nav;
        if (nav.paused) nav.paused = false;
        nav._frozen = false;
    });
}

/** Get geographic position from nav (camera is fixed at origin; terrain streams) */
async function getGeoPos(page) {
    return page.evaluate(() => {
        const nav = window._flightApp.nav;
        return { lat: nav.geoLat, lon: nav.geoLon };
    });
}

/** Get speed from nav */
async function getSpeed(page) {
    return page.evaluate(() => window._flightApp.nav.forwardSpeed);
}

test.describe('Bathymetric Flight', () => {
    // Serial: flight pages compete for network bandwidth on the same tile server.
    // Parallel workers cause blur events that pause navigation.
    test.describe.configure({ mode: 'serial' });

    test('loads terrain with real finite elevation data for route tiles', async ({ page }, testInfo) => {
        const pageErrors = [];
        const tileRequests = new Map(); // url → status

        page.on('pageerror', err => pageErrors.push(err.message));

        // Track tile network requests
        page.on('response', resp => {
            const url = resp.url();
            if (url.includes('GEBCO_2024_tile_lz4')) {
                tileRequests.set(url, resp.status());
            }
        });

        // 2048 mosaic: the elevation checks below read CPU tile copies, and the
        // atlas path keeps only ~200 of them (_enforceTileBudget).  The 8192
        // default views ~1089 tiles, so the route tiles' copies get freed.
        await page.goto(`${FLIGHT_URL}?mosaic=2048`, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        // Verify GEBCO tiles were requested and loaded at the streaming zoom level
        const successTiles = [...tileRequests.entries()].filter(([, s]) => s === 200);
        expect(successTiles.length, `At least ${MIN_TILE_REQUESTS} tiles must load (got ${successTiles.length})`).toBeGreaterThanOrEqual(MIN_TILE_REQUESTS);

        // Wait for route tiles to be cached — _tilesRendered fires after
        // the first atlas commit (partial), so tiles at the camera center
        // may still be in flight.  Poll until the first route point has
        // a finite sample (tile cache populated by _fetchTilesRaw).  Tiles
        // stream column by column, so under SwiftShader the centre tile can
        // land ~13 s after boot.
        await expect.poll(() => page.evaluate(() => {
            const dem = window._flightApp?.terrain?.dem;
            if (!dem?.metadata) return false;
            const md = dem.metadata;
            const ts = dem.tileSize;
            const z = dem.zoom;
            const mW = ts * Math.pow(2, z);
            const sc = mW / md.width;
            const sH = md.height * sc;
            const oY = (mW - sH) / 2;
            const col = ((5.9 - md.minX) / md.resX % md.width + md.width) % md.width;
            const row = ((42.9 - md.maxY) / md.resY % md.height + md.height) % md.height;
            return Number.isFinite(dem.sampleAtMosaic(col * sc, row * sc + oY));
        }), { timeout: 30000, message: 'route tile not cached in time' }).toBe(true);

        // Verify DEM has real finite elevation data via sampleAtMosaic at route points
        // (atlas renderer does not populate currentAssembledData; use tileCache samples)
        const tileDataCheck = await page.evaluate(() => {
            const dem = window._flightApp.terrain.dem;
            if (!dem || !dem.metadata) return { ok: false, reason: 'no dem or metadata' };

            const md = dem.metadata;
            const ts = dem.tileSize;
            const z = dem.zoom;
            const mosaicW = ts * Math.pow(2, z);
            const scale = mosaicW / md.width;
            const scaledH = md.height * scale;
            const offsetY = (mosaicW - scaledH) / 2;

            function geoToMosaic(lat, lon) {
                let col = (lon - md.minX) / md.resX;
                let row = (lat - md.maxY) / md.resY;
                col = ((col % md.width) + md.width) % md.width;
                row = ((row % md.height) + md.height) % md.height;
                return { x: col * scale, y: row * scale + offsetY };
            }

            // Sample route points from Toulon to Mediterranean basin
            const points = [
                { lat: 42.9, lon: 5.9 },
                { lat: 42.45, lon: 6.35 },
                { lat: 42.0, lon: 6.8 },
            ];

            let finite = 0, negative = 0;
            const results = [];
            for (const p of points) {
                const m = geoToMosaic(p.lat, p.lon);
                const v = dem.sampleAtMosaic(m.x, m.y);
                if (Number.isFinite(v)) { finite++; if (v < 0) negative++; }
                results.push({ lat: p.lat, lon: p.lon, value: v });
            }

            return {
                ok: finite === points.length && negative === points.length,
                finite, negative, total: points.length, results,
            };
        });
        expect(tileDataCheck.ok, `Route points must have finite bathymetric samples (got ${tileDataCheck.finite} finite, ${tileDataCheck.negative} negative)`).toBe(true);

        // Take screenshot
        const shot = await page.screenshot();
        await testInfo.attach('initial-terrain', { body: shot, contentType: 'image/png' });

        // Verify canvas has rendered terrain pixels distinct from the background (0x060612)
        const pixelCheck = await page.evaluate(() => {
            const canvas = document.querySelector('#canvas-container canvas');
            if (!canvas) return { ok: false, reason: 'no canvas' };
            const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true })
                    || canvas.getContext('webgl', { preserveDrawingBuffer: true });
            if (!gl) return { ok: false, reason: 'no gl context' };
            // Render one more frame to ensure buffer is current
            window._flightApp.APP.renderer.render(
                window._flightApp.APP.scene,
                window._flightApp.APP.camera
            );
            const w = canvas.width, h = canvas.height;
            const pixels = new Uint8Array(w * h * 4);
            gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
            // Background is 0x060612 → R=6, G=6, B=18 (after sRGB encoding ≈ R≤10,G≤10,B≤25)
            // Count pixels that are clearly not the background
            let terrainPixels = 0;
            for (let i = 0; i < pixels.length; i += 4) {
                const r = pixels[i], g = pixels[i+1], b = pixels[i+2];
                // Terrain colours from GEBCO gradient are distinctly different from bg
                if (r > 25 || g > 25 || b > 40) terrainPixels++;
            }
            return { ok: terrainPixels > 500, terrainPixels, totalPixels: w * h };
        });
        expect(pixelCheck.ok, `Canvas must show terrain (got ${pixelCheck.terrainPixels} terrain pixels)`).toBe(true);

        // Uncaught page errors (TypeError, ReferenceError, etc.) are real failures
        expect(pageErrors, `Uncaught page errors: ${pageErrors.join('; ')}`).toHaveLength(0);
    });

    test('W key increases speed and geographic position moves forward', async ({ page }, testInfo) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const posBefore = await getGeoPos(page);
        expect(await getSpeed(page)).toBe(0);

        await page.keyboard.press('KeyW');
        await page.keyboard.press('KeyW');
        await page.waitForTimeout(50);
        expect(await getSpeed(page)).toBe(1.0);

        await page.waitForTimeout(2000);

        const posAfter = await getGeoPos(page);
        const dist = Math.sqrt(
            (posAfter.lat - posBefore.lat) ** 2 +
            (posAfter.lon - posBefore.lon) ** 2
        );
        expect(dist).toBeGreaterThan(0.001);

        const shot = await page.screenshot();
        await testInfo.attach('after-forward', { body: shot, contentType: 'image/png' });
    });

    test('Space stops all motion', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        await page.keyboard.press('KeyW');
        await page.keyboard.press('KeyW');
        await page.waitForTimeout(50);
        expect(await getSpeed(page)).toBe(1.0);

        await page.keyboard.press('Space');
        await page.waitForTimeout(50);
        expect(await getSpeed(page)).toBe(0);

        const pos1 = await getGeoPos(page);
        await page.waitForTimeout(500);
        const pos2 = await getGeoPos(page);
        expect(pos2.lat).toBeCloseTo(pos1.lat, 6);
        expect(pos2.lon).toBeCloseTo(pos1.lon, 6);
    });

    test('mouse drag changes camera orientation', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const quatBefore = await page.evaluate(() => {
            const q = window._flightApp.APP.camera.quaternion;
            return { x: q.x, y: q.y, z: q.z, w: q.w };
        });

        // Start the drag where no feature label takes the mousedown
        const canvas = page.locator('#canvas-container canvas');
        const box = await canvas.boundingBox();
        const start = await freeCanvasPoint(page);
        const cx = box.x + start.x;
        const cy = box.y + start.y;

        await page.mouse.move(cx, cy);
        await page.mouse.down();
        await page.mouse.move(cx + 100, cy + 50, { steps: 5 });
        await page.mouse.up();

        const quatAfter = await page.evaluate(() => {
            const q = window._flightApp.APP.camera.quaternion;
            return { x: q.x, y: q.y, z: q.z, w: q.w };
        });

        const dq = Math.abs(quatAfter.x - quatBefore.x) +
                   Math.abs(quatAfter.y - quatBefore.y) +
                   Math.abs(quatAfter.z - quatBefore.z);
        expect(dq).toBeGreaterThan(0.01);
    });

    test('Home key resets to start pose', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const homePos = await getGeoPos(page);

        await page.keyboard.press('KeyW');
        await page.keyboard.press('KeyW');
        await page.waitForTimeout(1500);

        const movedPos = await getGeoPos(page);
        const moved = Math.sqrt(
            (movedPos.lat - homePos.lat) ** 2 +
            (movedPos.lon - homePos.lon) ** 2
        );
        expect(moved).toBeGreaterThan(0.001);

        await page.keyboard.press('Home');
        await page.waitForTimeout(100);

        const resetPos = await getGeoPos(page);
        expect(resetPos.lat).toBeCloseTo(homePos.lat, 4);
        expect(resetPos.lon).toBeCloseTo(homePos.lon, 4);
    });

    test('P pauses and resumes', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        await page.keyboard.press('KeyW');
        await page.waitForTimeout(50);

        await page.keyboard.press('KeyP');
        await page.waitForTimeout(50);

        expect(await page.evaluate(() => window._flightApp.nav.paused)).toBe(true);
        await expect(page.locator('#status-overlay')).toBeVisible();

        const pos1 = await getGeoPos(page);
        await page.waitForTimeout(500);
        const pos2 = await getGeoPos(page);
        expect(pos2.lat).toBeCloseTo(pos1.lat, 6);
        expect(pos2.lon).toBeCloseTo(pos1.lon, 6);

        await page.keyboard.press('KeyP');
        await page.waitForTimeout(50);
        expect(await page.evaluate(() => window._flightApp.nav.paused)).toBe(false);
    });

    test('terrain readiness exposes zoom, scale, and footprint', async ({ page }) => {
        const pageErrors = [];
        page.on('pageerror', err => pageErrors.push(err.message));

        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const info = await page.evaluate(() => {
            const { terrain, nav } = window._flightApp;
            const result = terrain.update(nav.geoLat, nav.geoLon, nav.viewScale, nav.heading);
            return {
                hasResult: !!result,
                effectiveZoom: result?.effectiveZoom,
                footprintLon: result?.footprintLon,
                footprintLat: result?.footprintLat,
                viewScale: nav.viewScale,
            };
        });

        expect(info.hasResult).toBe(true);
        expect(info.effectiveZoom).toBeGreaterThanOrEqual(0);
        expect(info.effectiveZoom).toBeLessThanOrEqual(9);
        // Footprint should be finite and reasonable
        expect(info.footprintLon).toBeGreaterThan(0);
        expect(info.footprintLon).toBeLessThan(360);
        expect(info.footprintLat).toBeGreaterThan(0);
        expect(info.footprintLat).toBeLessThan(180);

        expect(pageErrors).toHaveLength(0);
    });

    test('yaw changes heading and terrain streams correctly', async ({ page }, testInfo) => {
        const pageErrors = [];
        page.on('pageerror', err => pageErrors.push(err.message));

        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const before = await page.evaluate(() => ({
            heading: window._flightApp.nav.heading,
            lon: window._flightApp.nav.geoLon,
        }));

        // Yaw right via ArrowRight key for 1 second
        await page.keyboard.down('ArrowRight');
        await page.waitForTimeout(1000);
        await page.keyboard.up('ArrowRight');

        const after = await page.evaluate(() => ({
            heading: window._flightApp.nav.heading,
            lon: window._flightApp.nav.geoLon,
        }));

        // Heading should have changed significantly
        expect(Math.abs(after.heading - before.heading)).toBeGreaterThan(0.3);
        // Pure yaw (no speed) should not change geographic position
        expect(after.lon).toBeCloseTo(before.lon, 2);

        const shot = await page.screenshot();
        await testInfo.attach('after-yaw', { body: shot, contentType: 'image/png' });

        expect(pageErrors).toHaveLength(0);
    });

    test('flight app does not exist in main prism-app.html', async ({ page }) => {
        await page.goto(`${APP_BASE}/prism-app.html`, { waitUntil: 'domcontentloaded', timeout: 20000 });
        const hasFlight = await page.evaluate(() => typeof window._flightApp !== 'undefined');
        expect(hasFlight).toBe(false);
    });

    test('roll persists through frames without leveling', async ({ page }, testInfo) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        // Apply roll via direct API (diagnostic, not keyboard interaction)
        await page.evaluate(() => {
            const nav = window._flightApp.nav;
            nav.setRoll(1);
            // Use small steps to accumulate real roll (maxDt=0.1)
            for (let i = 0; i < 5; i++) nav.update(0.1);
            nav.setRoll(0);
        });

        const quatAfterRoll = await page.evaluate(() => {
            const q = window._flightApp.APP.camera.quaternion;
            return { x: q.x, y: q.y, z: q.z, w: q.w };
        });
        expect(Math.abs(quatAfterRoll.z)).toBeGreaterThan(0.1);

        // Let 60 real frames pass
        await page.waitForTimeout(1000);

        const quatLater = await page.evaluate(() => {
            const q = window._flightApp.APP.camera.quaternion;
            return { x: q.x, y: q.y, z: q.z, w: q.w };
        });

        // Roll should be preserved (not leveled)
        expect(Math.abs(quatLater.z)).toBeCloseTo(Math.abs(quatAfterRoll.z), 1);

        const shot = await page.screenshot();
        await testInfo.attach('rolled-view', { body: shot, contentType: 'image/png' });
    });

    test('Q/E keys produce real roll via keyboard input', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const quatBefore = await page.evaluate(() => {
            const q = window._flightApp.APP.camera.quaternion;
            return { x: q.x, y: q.y, z: q.z, w: q.w };
        });

        // Hold Q key for left roll (~1 second at rollSpeed=1 rad/s)
        await page.keyboard.down('KeyQ');
        await page.waitForTimeout(1000);
        await page.keyboard.up('KeyQ');

        const quatAfter = await page.evaluate(() => {
            const q = window._flightApp.APP.camera.quaternion;
            return { x: q.x, y: q.y, z: q.z, w: q.w };
        });

        // Roll changes the Z component of the quaternion
        const dz = Math.abs(quatAfter.z - quatBefore.z);
        expect(dz).toBeGreaterThan(0.1);
    });

    test('window resize preserves camera quaternion', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        // Apply a non-default orientation
        await page.evaluate(() => {
            window._flightApp.nav.applyMouseDelta(100, 50);
        });
        await page.waitForTimeout(100);

        const quatBefore = await page.evaluate(() => {
            const q = window._flightApp.APP.camera.quaternion;
            return { x: q.x, y: q.y, z: q.z, w: q.w };
        });

        // Resize viewport
        await page.setViewportSize({ width: 800, height: 400 });
        await page.waitForTimeout(300);

        const quatAfter = await page.evaluate(() => {
            const q = window._flightApp.APP.camera.quaternion;
            return { x: q.x, y: q.y, z: q.z, w: q.w };
        });

        expect(quatAfter.x).toBeCloseTo(quatBefore.x, 6);
        expect(quatAfter.y).toBeCloseTo(quatBefore.y, 6);
        expect(quatAfter.z).toBeCloseTo(quatBefore.z, 6);
        expect(quatAfter.w).toBeCloseTo(quatBefore.w, 6);
    });

    test('dispose() is callable, idempotent, and stops RAF', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const result = await page.evaluate(() => {
            const app = window._flightApp;
            const terrainReadyBefore = app.terrain.ready;

            // First dispose
            app.dispose();
            const terrainReadyAfter = app.terrain.ready;
            const demAfter = app.terrain.dem;

            // Second dispose — must not throw
            let idempotent = false;
            try { app.dispose(); idempotent = true; } catch { /* */ }

            // Keydown after dispose should not change speed (input disposed)
            const speedBefore = app.nav.forwardSpeed;
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', bubbles: true }));
            const speedAfter = app.nav.forwardSpeed;

            return {
                terrainReadyBefore,
                terrainReadyAfter,
                demAfter,
                idempotent,
                speedBefore,
                speedAfter,
            };
        });

        expect(result.terrainReadyBefore).toBe(true);
        expect(result.terrainReadyAfter).toBe(false);
        expect(result.demAfter).toBeNull();
        expect(result.idempotent).toBe(true);
        expect(result.speedAfter).toBe(result.speedBefore);
    });

    test('dispose during init does not throw or resurrect RAF', async ({ page }) => {
        const pageErrors = [];
        page.on('pageerror', err => pageErrors.push(err.message));

        // Hold the metadata response so boot() is still awaiting terrain.init()
        let releaseMetadata;
        const metadataGate = new Promise(r => { releaseMetadata = r; });
        await page.route('**/GEBCO_2024_metadata**', async route => {
            await metadataGate;
            const response = await route.fetch();
            await route.fulfill({ response });
        });

        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });

        // Wait for boot to have started (nav/input exist, but terrain not ready)
        await page.waitForFunction(
            () => window._flightApp?.nav != null,
            { timeout: 10000 }
        );

        // Dispose while metadata is still pending
        await page.evaluate(() => window._flightApp.dispose());

        // Release the held metadata response
        releaseMetadata();
        await page.waitForTimeout(500);

        // Verify: no page errors, terrain disposed, no RAF resurrection
        const after = await page.evaluate(() => {
            const app = window._flightApp;
            return {
                terrainDem: app.terrain.dem,
                terrainReady: app.terrain.ready,
                appRunning: app.APP.running,
            };
        });

        expect(pageErrors, `Page errors: ${pageErrors.join('; ')}`).toHaveLength(0);
        expect(after.terrainDem).toBeNull();
        expect(after.terrainReady).toBe(false);
        expect(after.appRunning).toBe(false);
    });

    test('rigid yaw: camera quaternion independent of heading', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const result = await page.evaluate(() => {
            const { nav, terrain } = window._flightApp;
            const cam = window._flightApp.APP.camera;

            const q0 = { x: cam.quaternion.x, y: cam.quaternion.y,
                         z: cam.quaternion.z, w: cam.quaternion.w };

            const headings = [0, Math.PI / 2, Math.PI, -Math.PI / 2, 3 * Math.PI / 4];
            const quats = [];
            for (const h of headings) {
                nav.heading = h;
                terrain.update(nav.geoLat, nav.geoLon, nav.viewScale, h);
                quats.push({ x: cam.quaternion.x, y: cam.quaternion.y,
                             z: cam.quaternion.z, w: cam.quaternion.w });
            }
            return { q0, quats };
        });

        for (const q of result.quats) {
            expect(q.x).toBeCloseTo(result.q0.x, 6);
            expect(q.y).toBeCloseTo(result.q0.y, 6);
            expect(q.z).toBeCloseTo(result.q0.z, 6);
            expect(q.w).toBeCloseTo(result.q0.w, 6);
        }
    });

    test('heading-invariant production LOD at fixed centre and scale', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const result = await page.evaluate(() => {
            const { nav, terrain } = window._flightApp;
            const headings = [0, Math.PI / 4, Math.PI / 2, Math.PI,
                              -Math.PI / 2, 3 * Math.PI / 4];
            const zooms = [];
            for (const h of headings) {
                nav.heading = h;
                const info = terrain.update(nav.geoLat, nav.geoLon, nav.viewScale, h);
                zooms.push(info?.effectiveZoom);
            }
            return { zooms };
        });

        const z0 = result.zooms[0];
        expect(z0).toBeGreaterThanOrEqual(0);
        for (const z of result.zooms) {
            expect(z).toBe(z0);
        }
    });

    test('circular disk: inscribed circle area and boundary match scene metric', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const result = await page.evaluate(() => {
            const { terrain } = window._flightApp;
            if (!terrain?.dem?.planeMesh) return null;

            const mesh = terrain.dem.planeMesh;
            const geo = mesh.geometry;
            const idx = geo.getIndex();
            const posAttr = geo.getAttribute('position');
            const posArr = posAttr.array;
            const cosLat = terrain._diskCosLat;
            const S = 1023;

            const diskQuads = idx.count / 6;
            const totalQuads = S * S;
            const actualRatio = diskQuads / totalQuads;
            const expectedRatio = Math.PI * cosLat / 4;

            // Derive boundary extents from ACTUAL active index vertex
            // positions multiplied by mesh scale — not from the ellipse
            // predicate.  mesh.scale.x = scalePerPixel*cosLat (E-W),
            // mesh.scale.y = scalePerPixel (N-S, mesh Y → world -Z).
            const scaleX = mesh.scale.x;
            const scaleY = mesh.scale.y;
            let maxLocalX = 0, maxLocalY = 0;
            for (let i = 0; i < idx.count; i++) {
                const vi = idx.array[i];
                const vx = Math.abs(posArr[vi * 3]);
                const vy = Math.abs(posArr[vi * 3 + 1]);
                if (vx > maxLocalX) maxLocalX = vx;
                if (vy > maxLocalY) maxLocalY = vy;
            }
            const maxSceneX = maxLocalX * scaleX;
            const maxSceneZ = maxLocalY * scaleY;

            // Expected scene half-extents for inscribed circle:
            // East: mesh spans ±PLANE_SIZE/2 in X → scene = PS/2 * scaleX
            // South: ellipse semi-axis = 0.5*cosLat in norm → PS/2*cosLat in mesh
            //        → PS/2*cosLat*scaleY in scene
            const PS = terrain.mosaicSize;   // mesh extent follows the mosaic
            const expectedSceneX = (PS / 2) * scaleX;
            const expectedSceneZ = (PS / 2) * cosLat * scaleY;
            // One grid cell in scene coordinates (tolerance)
            const cellSceneX = (PS / S) * scaleX;
            const cellSceneZ = (PS / S) * scaleY;

            return {
                diskQuads, totalQuads, actualRatio, expectedRatio,
                cosLat, maxSceneX, maxSceneZ,
                expectedSceneX, expectedSceneZ,
                cellSceneX, cellSceneZ,
                originalIndexCount: S * S * 6,
            };
        });

        expect(result).not.toBeNull();
        // Area ratio matches inscribed circle formula (not arbitrary subset)
        expect(result.actualRatio).toBeCloseTo(result.expectedRatio, 2);
        // Scene X extent within one cell of expected east semi-axis
        expect(Math.abs(result.maxSceneX - result.expectedSceneX)).toBeLessThan(result.cellSceneX);
        // Scene Z extent within one cell of expected south semi-axis
        expect(Math.abs(result.maxSceneZ - result.expectedSceneZ)).toBeLessThan(result.cellSceneZ);
        // Circle in scene space: X and Z extents approximately equal
        expect(result.maxSceneX).toBeCloseTo(result.maxSceneZ, 1);
        // Smaller than full rectangle
        expect(result.diskQuads * 6).toBeLessThan(result.originalIndexCount);
        expect(result.originalIndexCount).toBe(1023 * 1023 * 6);
    });

    test('forward motion: yaw pivot stays at world origin, geographic position moves', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const result = await page.evaluate(() => {
            const { nav, terrain } = window._flightApp;
            const pivot = terrain._yawPivot;
            const pos0 = { x: pivot.position.x, y: pivot.position.y, z: pivot.position.z };
            const geo0 = { lat: nav.geoLat, lon: nav.geoLon };

            // Ensure unfrozen before speed changes
            nav.paused = false;
            nav._frozen = false;
            nav.increaseSpeed();
            nav.increaseSpeed();
            for (let i = 0; i < 10; i++) nav.update(0.1);
            terrain.update(nav.geoLat, nav.geoLon, nav.viewScale, nav.heading);

            const pos1 = { x: pivot.position.x, y: pivot.position.y, z: pivot.position.z };
            const geo1 = { lat: nav.geoLat, lon: nav.geoLon };
            const speed = nav.forwardSpeed;

            return { pos0, pos1, geo0, geo1, speed };
        });

        // Speed was applied
        expect(result.speed).toBe(1.0);
        // Geographic position actually moved
        const geoDist = Math.sqrt(
            (result.geo1.lat - result.geo0.lat) ** 2 +
            (result.geo1.lon - result.geo0.lon) ** 2
        );
        expect(geoDist).toBeGreaterThan(0.001);
        // Yaw pivot stays at world origin throughout motion
        expect(result.pos0.x).toBe(0);
        expect(result.pos0.y).toBe(0);
        expect(result.pos0.z).toBe(0);
        expect(result.pos1.x).toBe(0);
        expect(result.pos1.y).toBe(0);
        expect(result.pos1.z).toBe(0);
    });

    test('default local mode: GEBCO gradient active, zero NASA/GIBS requests', async ({ page }) => {
        const gibsRequests = [];
        page.on('request', req => {
            try {
                // NASA's server, or PRISM's own copy of its Blue Marble (the imagery drape, off by default)
                if (new URL(req.url()).hostname === 'gibs.earthdata.nasa.gov' || req.url().includes('/data/BlueMarble/')) {
                    gibsRequests.push(req.url());
                }
            } catch { /* ignore non-URL requests */ }
        });

        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        // Move forward to exercise streaming during motion
        await page.evaluate(() => {
            const nav = window._flightApp.nav;
            nav.paused = false;
            nav._frozen = false;
            nav.increaseSpeed();
            nav.increaseSpeed();
            for (let i = 0; i < 10; i++) nav.update(0.1);
            const { terrain } = window._flightApp;
            terrain.update(nav.geoLat, nav.geoLon, nav.viewScale, nav.heading);
        });
        await page.waitForTimeout(2000);

        // Zero NASA/GIBS requests in default local mode
        expect(gibsRequests, `Expected zero GIBS requests, got ${gibsRequests.length}`).toHaveLength(0);

        // GEBCO gradient ramp active: overlayOpacity 0, no WMS, rampTexture present,
        // gradientStops match metadata.stopColors (positions / 100)
        const rampCheck = await page.evaluate(() => {
            const dem = window._flightApp.terrain.dem;
            if (!dem) return { ok: false, reason: 'no dem' };
            const u = dem.planeMesh?.material?.uniforms;
            const md = dem.metadata;
            // Compare gradientStops against metadata.stopColors
            let stopsMatch = false;
            if (md?.stopColors && dem.gradientStops) {
                stopsMatch = md.stopColors.length === dem.gradientStops.length &&
                    md.stopColors.every((sc, i) => {
                        const gs = dem.gradientStops[i];
                        return Math.abs(gs.position - sc.position / 100) < 1e-9 &&
                               gs.color === sc.color;
                    });
            }
            return {
                ok: true,
                overlayOpacity: u?.overlayOpacity?.value ?? -1,
                hasRampTexture: u?.rampTexture?.value != null,
                hasWms: !!window._flightApp.terrain.wms,
                surfaceMode: window._flightApp.terrain.surfaceMode,
                stopsMatch,
                stopCount: dem.gradientStops?.length ?? 0,
                metaStopCount: md?.stopColors?.length ?? 0,
            };
        });
        expect(rampCheck.ok).toBe(true);
        expect(rampCheck.overlayOpacity).toBe(0);
        expect(rampCheck.hasRampTexture, 'rampTexture uniform must be present').toBe(true);
        expect(rampCheck.stopsMatch,
            `gradientStops (${rampCheck.stopCount}) must match metadata.stopColors (${rampCheck.metaStopCount})`
        ).toBe(true);
        expect(rampCheck.hasWms).toBe(false);
        expect(rampCheck.surfaceMode).toBe('ramp');
    });

    test("?imagery=nasa enables WMS overlay and reads PRISM's copy of NASA's Blue Marble, not NASA", async ({ page }) => {
        // Kaveh 2026-11-12, "Our own copy": the drape's tiles from data/BlueMarble, none from NASA's server
        const gibsRequests = [];
        const ownRequests = [];
        page.on('request', req => {
            try {
                if (new URL(req.url()).hostname === 'gibs.earthdata.nasa.gov') {
                    gibsRequests.push(req.url());
                }
                if (req.url().includes('/data/BlueMarble/500m/')) ownRequests.push(req.url());
            } catch { /* ignore non-URL requests */ }
        });

        await page.goto(FLIGHT_URL + '?imagery=nasa', {
            waitUntil: 'domcontentloaded', timeout: 20000,
        });
        await waitForFlight(page);

        // WMS overlay created with nasa imagery option
        const wmsCheck = await page.evaluate(() => {
            const terrain = window._flightApp.terrain;
            return {
                hasWms: !!terrain.wms,
                surfaceMode: terrain.surfaceMode,
            };
        });
        expect(wmsCheck.hasWms).toBe(true);
        expect(wmsCheck.surfaceMode).toBe('imagery');

        // Its tiles read from PRISM's copy during init/rendering, none from NASA
        await expect.poll(() => ownRequests.length, { timeout: 15000 }).toBeGreaterThan(0);
        expect(gibsRequests, `Expected zero GIBS requests with ?imagery=nasa`).toHaveLength(0);
    });

    test('depth precision: near=0.02 reduces distant steep-terrain artifacts vs 0.0001', async ({ page }, testInfo) => {
        // Needs real relief on screen: slots without a tile render flat at the
        // mean elevation, which has no depth conflicts to measure.  The 8192
        // default streams ~1089 tiles (minutes under SwiftShader); 2048 needs
        // ~72, so wait until that view is fully resident.
        await page.goto(`${FLIGHT_URL}?mosaic=2048`, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);
        await expect.poll(() => page.evaluate(() => {
            const dem = window._flightApp.terrain.dem;
            const n = dem?.planeMaterial?.uniforms?.visibleTileCount?.value;
            return !!n && dem._atlasFilled >= n.x * n.y;
        }), { timeout: 90000, message: 'visible tiles not resident in time' }).toBe(true);

        const result = await page.evaluate(() => {
            const { APP } = window._flightApp;
            const cam = APP.camera;
            const renderer = APP.renderer;
            const scene = APP.scene;
            const canvas = renderer.domElement;
            const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
            if (!gl) return { ok: false, reason: 'no gl context' };

            const w = canvas.width, h = canvas.height;
            const productionNear = cam.near;

            // Snapshot Float32 X/Y projection entries [0,5,8,9,11]
            // for Math.fround comparison across all three near values.
            const e = cam.projectionMatrix.elements;
            const savedXY = [e[0], e[5], e[8], e[9], e[11]].map(Math.fround);

            function getXYEntries() {
                const el = cam.projectionMatrix.elements;
                return [el[0], el[5], el[8], el[9], el[11]].map(Math.fround);
            }

            // Count distant pixels (middle + top thirds) differing >8
            // from a reference render. GL y=0 is screen bottom (near terrain).
            const thirdH = Math.floor(h / 3);
            function countDistantErrors(pixA, pixB) {
                let count = 0;
                for (let y = thirdH; y < h; y++) {
                    for (let x = 0; x < w; x++) {
                        const i = (y * w + x) * 4;
                        if (Math.abs(pixA[i] - pixB[i]) > 8 ||
                            Math.abs(pixA[i+1] - pixB[i+1]) > 8 ||
                            Math.abs(pixA[i+2] - pixB[i+2]) > 8) count++;
                    }
                }
                return count;
            }

            try {
                // High-precision reference render (near=0.05)
                cam.near = 0.05;
                cam.updateProjectionMatrix();
                const refXY = getXYEntries();
                renderer.render(scene, cam);
                const pixelsRef = new Uint8Array(w * h * 4);
                gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixelsRef);

                // Production render (near=0.02)
                cam.near = productionNear;
                cam.updateProjectionMatrix();
                const prodXY = getXYEntries();
                renderer.render(scene, cam);
                const pixelsProd = new Uint8Array(w * h * 4);
                gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixelsProd);

                // Old problematic render (near=0.0001)
                cam.near = 0.0001;
                cam.updateProjectionMatrix();
                const oldXY = getXYEntries();
                renderer.render(scene, cam);
                const pixelsOld = new Uint8Array(w * h * 4);
                gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixelsOld);

                // Float32 X/Y match: entries [0,5,8,9,11] identical across all
                const xyMatch = savedXY.every((v, i) =>
                    v === refXY[i] && v === prodXY[i] && v === oldXY[i]);

                const prodErrors = countDistantErrors(pixelsProd, pixelsRef);
                const oldErrors = countDistantErrors(pixelsOld, pixelsRef);

                return {
                    ok: true, productionNear,
                    width: w, height: h,
                    prodErrors, oldErrors, xyMatch,
                    savedXY, refXY, prodXY, oldXY,
                };
            } finally {
                cam.near = productionNear;
                cam.updateProjectionMatrix();
            }
        });

        // Attach full result as reviewable JSON artifact
        await testInfo.attach('depth-precision-result', {
            body: JSON.stringify(result, null, 2),
            contentType: 'application/json',
        });

        expect(result.ok, result.reason ?? '').toBe(true);
        expect(result.productionNear).toBeCloseTo(0.02, 3);

        // Float32 X/Y projection entries [0,5,8,9,11] unchanged across all near values
        expect(result.xyMatch, 'Float32 X/Y projection must be identical at all near values').toBe(true);

        // Old near=0.0001 must produce substantial distant-terrain errors
        expect(result.oldErrors,
            `Old near=0.0001 must show significant depth artifacts (got ${result.oldErrors})`
        ).toBeGreaterThan(100);

        // Production near=0.02 must have <10% of old errors vs reference
        expect(result.prodErrors,
            `Production errors (${result.prodErrors}) must be <10% of old (${result.oldErrors})`
        ).toBeLessThan(result.oldErrors * 0.1);
    });
});
