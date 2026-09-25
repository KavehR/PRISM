/**
 * Wireframe edge cache tests for the Bathymetric Flight spin-off.
 *
 * Verifies the precomputed wireframe cache lifecycle:
 *   - lazy (no allocation until first wireframe activation)
 *   - correct (identity, count, edge pattern match disk index)
 *   - inert in filled modes (disk rebuilds skip edge work)
 *   - catch-up on re-entry (edges recomputed from current index)
 *   - clean disposal (geometry property + JS arrays nulled)
 *
 * Fixed capacity tradeoff: the cache allocates SEGMENTS^2 * 12 Uint32
 * elements (~50.2 MB) on first wireframe use, retained until dispose.
 * A matching GPU buffer of equal size is created on the first wireframe
 * render frame.  No capacity growth occurs — the array is pre-allocated
 * at maximum disk coverage and partial upload (addUpdateRange) limits
 * the per-rebuild transfer to the active edge count.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const FLIGHT_URL = `${APP_BASE}/programs/bathymetric-flight/`;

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

test.describe('Bathymetric Flight — Wireframe Edge Cache', () => {
    test.describe.configure({ mode: 'serial' });

    test('lazy allocation, activation identity/count/edges', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        // Lazy: no allocation in default filled mode
        const lazy = await page.evaluate(() => {
            const t = window._flightApp.terrain;
            const geom = t.dem.planeMesh.geometry;
            return {
                wireEdgeAttr: t._wireEdgeAttr,
                wireEdgeArray: t._wireEdgeArray,
                precomputed: geom._precomputedWireframe ?? null,
            };
        });
        expect(lazy.wireEdgeAttr).toBeNull();
        expect(lazy.wireEdgeArray).toBeNull();
        expect(lazy.precomputed).toBeNull();

        // Activate wireframe
        await page.evaluate(() => {
            window._flightApp.terrain.setSurfaceMode('wireframe');
        });

        const active = await page.evaluate(() => {
            const t = window._flightApp.terrain;
            const geom = t.dem.planeMesh.geometry;
            const idx = geom.index;
            const wa = t._wireEdgeAttr;
            // Sample first triangle → first 6 wireframe entries
            const tri = [idx.array[0], idx.array[1], idx.array[2]];
            const wire = wa ? Array.from(t._wireEdgeArray.slice(0, 6)) : [];
            return {
                hasAttr: wa !== null,
                identity: geom._precomputedWireframe === wa,
                expectedCount: idx.count * 2,
                actualCount: wa?.count ?? 0,
                arrayCapacity: t._wireEdgeArray?.length ?? 0,
                tri,
                wire,
            };
        });
        expect(active.hasAttr).toBe(true);
        expect(active.identity).toBe(true);
        expect(active.actualCount).toBe(active.expectedCount);
        expect(active.arrayCapacity).toBe(1023 * 1023 * 12);
        // Edge pattern: triangle (a,b,c) → edges (a,b, b,c, c,a)
        const [a, b, c] = active.tri;
        expect(active.wire).toEqual([a, b, b, c, c, a]);
    });

    test('filled-mode laziness, re-entry catch-up, disposal', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        // Activate wireframe, record version
        await page.evaluate(() => {
            window._flightApp.terrain.setSurfaceMode('wireframe');
        });
        const v1 = await page.evaluate(() =>
            window._flightApp.terrain._wireEdgeAttr.version
        );

        // Switch back to filled mode
        await page.evaluate(() => {
            window._flightApp.terrain.setSurfaceMode('gebco');
        });

        const filled = await page.evaluate(() => {
            const t = window._flightApp.terrain;
            const geom = t.dem.planeMesh.geometry;
            return {
                precomputed: geom._precomputedWireframe ?? null,
                cacheRetained: t._wireEdgeAttr !== null,
            };
        });
        expect(filled.precomputed).toBeNull();
        expect(filled.cacheRetained).toBe(true);

        // Trigger disk rebuild by jumping to equator (cosLat 1.0 vs ~0.73)
        await page.evaluate(() => {
            const app = window._flightApp;
            app.nav.geoLat = 0;
            app.terrain.update(0, app.nav.geoLon, app.nav.viewScale, app.nav.heading);
        });

        // Wire edge version must NOT have changed (filled mode skips edges)
        const v2 = await page.evaluate(() =>
            window._flightApp.terrain._wireEdgeAttr.version
        );
        expect(v2).toBe(v1);

        // Verify disk actually rebuilt (cosLat changed)
        const diskCosLat = await page.evaluate(() =>
            window._flightApp.terrain._diskCosLat
        );
        expect(diskCosLat).toBeCloseTo(1.0, 2);

        // Re-enter wireframe — catch-up must recompute from current index
        await page.evaluate(() => {
            window._flightApp.terrain.setSurfaceMode('wireframe');
        });

        const reentry = await page.evaluate(() => {
            const t = window._flightApp.terrain;
            const geom = t.dem.planeMesh.geometry;
            return {
                precomputed: geom._precomputedWireframe === t._wireEdgeAttr,
                version: t._wireEdgeAttr.version,
                count: t._wireEdgeAttr.count,
                expectedCount: geom.index.count * 2,
            };
        });
        expect(reentry.precomputed).toBe(true);
        expect(reentry.version).toBeGreaterThan(v1);
        expect(reentry.count).toBe(reentry.expectedCount);

        // Dispose — all references cleared
        const post = await page.evaluate(() => {
            const t = window._flightApp.terrain;
            const geomRef = t.dem.planeMesh.geometry;
            window._flightApp.dispose();
            return {
                wireEdgeAttr: t._wireEdgeAttr,
                wireEdgeArray: t._wireEdgeArray,
                precomputed: geomRef._precomputedWireframe ?? null,
            };
        });
        expect(post.wireEdgeAttr).toBeNull();
        expect(post.wireEdgeArray).toBeNull();
        expect(post.precomputed).toBeNull();
    });
});
