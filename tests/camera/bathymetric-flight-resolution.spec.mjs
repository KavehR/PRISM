/**
 * Mesh resolution select tests for the Bathymetric Flight spin-off.
 *
 * Verifies:
 *   - HUD select populated with all six options, default 1024
 *   - setResolution builds correct geometry and preserves nav/surface
 *   - arithmetic disk index matches PlaneGeometry winding
 *   - wire cache capacity tracks resolution
 *   - same-resolution no-op returns true
 *   - DEM _planarSegments updated for stride
 *   - disposables count stable across switches
 *   - surface mode unchanged after resolution change
 *   - invalid inputs rejected
 *   - controlled allocation failure preserves old state
 *   - controlled renderer-probe exception preserves old state
 *   - select disabled until boot, disabled after dispose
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

test.describe('Bathymetric Flight — Mesh Resolution', () => {
    test.describe.configure({ mode: 'serial' });

    test('HUD select: six options, default 1024, disabled until boot', async ({ page }) => {
        // Hold metadata response so init() blocks deterministically
        let releaseMetadata;
        const metadataGate = new Promise(resolve => { releaseMetadata = resolve; });

        await page.route('**/GEBCO_2024_metadata.json', async route => {
            const response = await route.fetch();
            const body = await response.body();
            releaseMetadata();
            await new Promise(resolve => { releaseMetadata = resolve; });
            await route.fulfill({ body, headers: response.headers() });
        });

        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await metadataGate;
        await page.waitForFunction(() => !!window._flightApp?.terrain, null, { timeout: 10000 });

        const preBoot = await page.evaluate(() => {
            const sel = document.getElementById('resolution-select');
            const t = window._flightApp.terrain;
            return {
                disabled: sel ? sel.disabled : null,
                ready: t._ready,
            };
        });
        expect(preBoot.disabled).toBe(true);
        expect(preBoot.ready).toBe(false);

        // Release metadata — boot completes
        releaseMetadata();
        await waitForFlight(page);

        const hud = await page.evaluate(() => {
            const sel = document.getElementById('resolution-select');
            if (!sel) return null;
            const opts = Array.from(sel.options).map(o => ({
                value: parseInt(o.value, 10),
                disabled: o.disabled,
                text: o.textContent,
            }));
            return {
                disabled: sel.disabled,
                value: parseInt(sel.value, 10),
                count: opts.length,
                opts,
            };
        });
        expect(hud).not.toBeNull();
        expect(hud.disabled).toBe(false);
        expect(hud.count).toBe(6);
        expect(hud.value).toBe(1024);
        expect(hud.opts.map(o => o.value)).toEqual([256, 512, 1024, 1536, 2048, 4096]);
        for (const o of hud.opts) {
            expect(o.disabled).toBe(false);
            expect(o.text).toContain('vertices');
        }
    });

    test('setResolution 512: geometry, segments, stride, nav preserved', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const result = await page.evaluate(() => {
            const app = window._flightApp;
            const t = app.terrain;
            const navBefore = { ...app.nav.getState() };
            const surfaceBefore = t.surfaceMode;

            const ok = t.setResolution(512);

            const geom = t.dem.planeMesh.geometry;
            const params = geom.parameters || {};
            const navAfter = app.nav.getState();
            return {
                ok,
                resolution: t.resolution,
                segments: t._segments,
                planarSegments: t.dem._planarSegments,
                vertCount: geom.getAttribute('position').count,
                widthSegs: params.widthSegments,
                heightSegs: params.heightSegments,
                width: params.width,
                height: params.height,
                mosaicSize: t.mosaicSize,
                hasIndex: geom.index !== null,
                diskTriCount: t._diskTriCount,
                surfaceUnchanged: t.surfaceMode === surfaceBefore,
                latUnchanged: navAfter.lat === navBefore.lat,
                lonUnchanged: navAfter.lon === navBefore.lon,
                headingUnchanged: navAfter.heading === navBefore.heading,
                speedUnchanged: navAfter.speed === navBefore.speed,
            };
        });
        expect(result.ok).toBe(true);
        expect(result.resolution).toBe(512);
        expect(result.segments).toBe(511);
        expect(result.planarSegments).toBe(511);
        expect(result.vertCount).toBe(512 * 512);
        expect(result.widthSegs).toBe(511);
        expect(result.heightSegs).toBe(511);
        // Physical extent follows the mosaic (default 8192, ?mosaic=N)
        expect(result.width).toBe(result.mosaicSize);
        expect(result.height).toBe(result.mosaicSize);
        expect(result.hasIndex).toBe(true);
        expect(result.diskTriCount).toBeGreaterThan(0);
        expect(result.surfaceUnchanged).toBe(true);
        expect(result.latUnchanged).toBe(true);
        expect(result.lonUnchanged).toBe(true);
        expect(result.headingUnchanged).toBe(true);
        expect(result.speedUnchanged).toBe(true);
    });

    test('arithmetic disk index matches PlaneGeometry winding', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const winding = await page.evaluate(() => {
            const t = window._flightApp.terrain;
            t.setResolution(256);
            const geom = t.dem.planeMesh.geometry;
            const idx = geom.index.array;
            const S = 255;
            const S1 = 256;
            // Use center quad — guaranteed inside disk at any latitude
            const mid = Math.floor(S / 2);
            const eA = mid + S1 * mid;
            const eB = mid + S1 * (mid + 1);
            const eC = eA + S1 + 1;
            const eD = eA + 1;
            let found = false;
            let tri1 = [], tri2 = [];
            for (let i = 0; i < idx.length; i += 6) {
                if (idx[i] === eA && idx[i+1] === eB && idx[i+2] === eD) {
                    tri1 = [idx[i], idx[i+1], idx[i+2]];
                    tri2 = [idx[i+3], idx[i+4], idx[i+5]];
                    found = true;
                    break;
                }
            }
            return { found, tri1, tri2, eA, eB, eC, eD };
        });
        expect(winding.found).toBe(true);
        expect(winding.tri1).toEqual([winding.eA, winding.eB, winding.eD]);
        expect(winding.tri2).toEqual([winding.eB, winding.eC, winding.eD]);
    });

    test('same-resolution returns true without rebuild', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const result = await page.evaluate(() => {
            const t = window._flightApp.terrain;
            const geomBefore = t.dem.planeMesh.geometry;
            const ok = t.setResolution(1024);
            return {
                ok,
                sameGeom: t.dem.planeMesh.geometry === geomBefore,
            };
        });
        expect(result.ok).toBe(true);
        expect(result.sameGeom).toBe(true);
    });

    test('round-trip 1024->1536->1024: disposables stable', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const result = await page.evaluate(() => {
            const t = window._flightApp.terrain;
            const d0 = t.dem._disposables.length;
            t.setResolution(1536);
            const d1 = t.dem._disposables.length;
            t.setResolution(1024);
            const d2 = t.dem._disposables.length;
            return { d0, d1, d2, resolution: t.resolution };
        });
        expect(result.d1).toBe(result.d0);
        expect(result.d2).toBe(result.d0);
        expect(result.resolution).toBe(1024);
    });

    test('wireframe mode: wire cache tracks resolution', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const result = await page.evaluate(() => {
            const t = window._flightApp.terrain;
            t.setSurfaceMode('wireframe');
            const cap1024 = t._wireEdgeArray.length;
            const companion1024 = t._wireCompanion !== null;
            const companionIdx1024 = t._wireCompanion?.geometry.index === t._wireEdgeAttr;

            t.setResolution(512);
            const cap512 = t._wireEdgeArray.length;
            const companion512 = t._wireCompanion !== null;
            const companionIdx512 = t._wireCompanion?.geometry.index === t._wireEdgeAttr;
            const drawRange512 = t._wireCompanion?.geometry.drawRange.count ?? 0;
            const idx512Count = t.dem.planeMesh.geometry.index.count;

            return {
                cap1024, companion1024, companionIdx1024,
                cap512, companion512, companionIdx512,
                drawRange512, idx512Count,
                surfaceMode: t.surfaceMode,
            };
        });
        expect(result.companion1024).toBe(true);
        expect(result.companionIdx1024).toBe(true);
        expect(result.cap1024).toBe(1023 * 1023 * 12);
        expect(result.companion512).toBe(true);
        expect(result.companionIdx512).toBe(true);
        expect(result.cap512).toBe(511 * 511 * 12);
        expect(result.drawRange512).toBe(result.idx512Count * 2);
        expect(result.surfaceMode).toBe('wireframe');
    });

    test('invalid inputs rejected', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const result = await page.evaluate(() => {
            const t = window._flightApp.terrain;
            return {
                invalidN: t.setResolution(999),
                zeroN: t.setResolution(0),
                resolution: t.resolution,
            };
        });
        expect(result.invalidN).toBe(false);
        expect(result.zeroN).toBe(false);
        expect(result.resolution).toBe(1024);
    });

    test('CPU allocation failure preserves old state and invalidates sampling', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const result = await page.evaluate(() => {
            const app = window._flightApp;
            const t = app.terrain;

            // Enter wireframe so wire cache is active
            t.setSurfaceMode('wireframe');
            const geomBefore = t.dem.planeMesh.geometry;
            const segsBefore = t._segments;
            const wireAttrBefore = t._wireEdgeAttr;
            const wireArrayBefore = t._wireEdgeArray;
            const companionBefore = t._wireCompanion;

            // Track sampling invalidation
            let samplingInvalidated = false;
            const origCb = t.onSamplingInvalidate;
            t.onSamplingInvalidate = () => { samplingInvalidated = true; origCb?.(); };

            // Sabotage _buildCandidateGeometry to throw OOM-like error
            const origBuild = t._buildCandidateGeometry.bind(t);
            t._buildCandidateGeometry = () => { throw new RangeError('simulated allocation failure'); };

            const ok = t.setResolution(2048);

            // Restore
            t._buildCandidateGeometry = origBuild;
            t.onSamplingInvalidate = origCb;

            return {
                ok,
                sameGeom: t.dem.planeMesh.geometry === geomBefore,
                sameSegments: t._segments === segsBefore,
                samePlanarSegs: t.dem._planarSegments === segsBefore,
                sameWireAttr: t._wireEdgeAttr === wireAttrBefore,
                sameWireArray: t._wireEdgeArray === wireArrayBefore,
                companionPreserved: t._wireCompanion === companionBefore,
                samplingInvalidated,
                hudValue: parseInt(document.getElementById('resolution-select')?.value, 10),
            };
        });
        expect(result.ok).toBe(false);
        expect(result.sameGeom).toBe(true);
        expect(result.sameSegments).toBe(true);
        expect(result.samePlanarSegs).toBe(true);
        expect(result.sameWireAttr).toBe(true);
        expect(result.sameWireArray).toBe(true);
        expect(result.companionPreserved).toBe(true);
        expect(result.samplingInvalidated).toBe(true);
        expect(result.hudValue).toBe(1024);
    });

    test('renderer probe exception preserves old state and invalidates sampling', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const result = await page.evaluate(() => {
            const app = window._flightApp;
            const t = app.terrain;
            const geomBefore = t.dem.planeMesh.geometry;
            const segsBefore = t._segments;
            const disposablesBefore = t.dem._disposables.length;

            let samplingInvalidated = false;
            const origCb = t.onSamplingInvalidate;
            t.onSamplingInvalidate = () => { samplingInvalidated = true; origCb?.(); };

            // Sabotage renderer.render to throw during GPU probe
            const origRender = t.renderer.render.bind(t.renderer);
            t.renderer.render = () => { throw new Error('simulated GPU failure'); };

            const ok = t.setResolution(512);

            // Restore
            t.renderer.render = origRender;
            t.onSamplingInvalidate = origCb;

            return {
                ok,
                sameGeom: t.dem.planeMesh.geometry === geomBefore,
                sameSegments: t._segments === segsBefore,
                samePlanarSegs: t.dem._planarSegments === segsBefore,
                disposablesStable: t.dem._disposables.length === disposablesBefore,
                samplingInvalidated,
                resolution: t.resolution,
                hudValue: parseInt(document.getElementById('resolution-select')?.value, 10),
            };
        });
        expect(result.ok).toBe(false);
        expect(result.sameGeom).toBe(true);
        expect(result.sameSegments).toBe(true);
        expect(result.samePlanarSegs).toBe(true);
        expect(result.disposablesStable).toBe(true);
        expect(result.samplingInvalidated).toBe(true);
        expect(result.resolution).toBe(1024);
        expect(result.hudValue).toBe(1024);
    });

    test('resolution select disabled after dispose', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const result = await page.evaluate(() => {
            const sel = document.getElementById('resolution-select');
            const enabledBefore = !sel.disabled;
            window._flightApp.dispose();
            return {
                enabledBefore,
                disabledAfter: sel.disabled,
            };
        });
        expect(result.enabledBefore).toBe(true);
        expect(result.disabledAfter).toBe(true);
    });
});
