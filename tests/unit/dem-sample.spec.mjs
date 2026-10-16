/**
 * Unit tests for src/utils/DemSample.js — the pure bilinear (lon, lat)
 * sampler of a DEM's tiles behind the reference terrain's elevationAt
 * (signed metres, NaN where unknown).
 *
 * Runs in-browser via Playwright's page.evaluate so the ES module loads
 * through the same baseURL the app uses (no Node ESM gymnastics).
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const HELPER_URL = '../../src/utils/DemSample.js?v=test';

// Build a dem-like stub whose math lines up 1:1 with real DEMTileRenderer
// shape: tileSize × 2^zoom = mosaicSize, scale = mosaicSize / width, etc.
// A 2×2 grid at zoom 0 (tileSize=2) sized exactly to cover [0,2]°×[0,-2]°
// geography keeps algebra hand-checkable.
function buildDem(values2x2, { assemblyOriginX = 0, assemblyOriginY = 0 } = {}) {
    const data = new Float32Array(values2x2);
    return {
        currentAssembledData: data,
        currentAssembledSize: 2,
        assemblyOriginX,
        assemblyOriginY,
        tileSize: 2,
        zoom: 0,
        metadata: {
            minX: 0,
            maxY: 0,
            resX: 1,
            resY: -1,
            width: 2,
            height: 2,
        },
    };
}

test.describe('demValueAt — bilinear (lon, lat) DEM sampling', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto(`${APP_BASE}/tests/unit/harness.html`);
    });

    test('centre of grid: bilinear average of 4 corners', async ({ page }) => {
        const depth = await page.evaluate(
            async ({ url, values }) => {
                const m = await import(url);
                const dem = {
                    currentAssembledData: new Float32Array(values),
                    currentAssembledSize: 2,
                    assemblyOriginX: 0,
                    assemblyOriginY: 0,
                    tileSize: 2,
                    zoom: 0,
                    metadata: { minX: 0, maxY: 0, resX: 1, resY: -1, width: 2, height: 2 },
                };
                // (lon=0.5, lat=-0.5) sits at fx=fy=0.5 between all 4 corners.
                return m.demValueAt(dem, 0.5, -0.5);
            },
            { url: HELPER_URL, values: [-100, -200, -300, -400] }
        );
        // Mean elevation of the 4 corners.
        expect(depth).toBeCloseTo(-250, 3);
    });

    test('NW corner: reads v00 exactly', async ({ page }) => {
        const depth = await page.evaluate(
            async ({ url, values }) => {
                const m = await import(url);
                const dem = {
                    currentAssembledData: new Float32Array(values),
                    currentAssembledSize: 2,
                    assemblyOriginX: 0,
                    assemblyOriginY: 0,
                    tileSize: 2,
                    zoom: 0,
                    metadata: { minX: 0, maxY: 0, resX: 1, resY: -1, width: 2, height: 2 },
                };
                return m.demValueAt(dem, 0, 0);
            },
            { url: HELPER_URL, values: [-100, -200, -300, -400] }
        );
        expect(depth).toBeCloseTo(-100, 3);
    });

    test('NaN corner: falls back to nearest valid neighbour', async ({ page }) => {
        const depth = await page.evaluate(
            async ({ url }) => {
                const m = await import(url);
                // v00 NaN. Probe at (fx=0.25, fy=0.25) — closest VALID corner
                // is v10 (dx=0.75, dy=0.25) vs v01 (dx=0.25, dy=0.75), tied
                // by Euclidean distance. The code picks whichever the loop
                // visits first that strictly beats the running best: v10.
                const data = new Float32Array([NaN, -200, -300, -400]);
                const dem = {
                    currentAssembledData: data,
                    currentAssembledSize: 2,
                    assemblyOriginX: 0,
                    assemblyOriginY: 0,
                    tileSize: 2,
                    zoom: 0,
                    metadata: { minX: 0, maxY: 0, resX: 1, resY: -1, width: 2, height: 2 },
                };
                return m.demValueAt(dem, 0.25, -0.25);
            },
            { url: HELPER_URL }
        );
        // Should pick a valid corner (not NaN-propagate through bilinear).
        // Nearest valid is v10 (-200).
        expect(depth).toBeCloseTo(-200, 3);
    });

    test('all 4 corners NaN: returns NaN (no coverage)', async ({ page }) => {
        const depth = await page.evaluate(
            async ({ url }) => {
                const m = await import(url);
                const data = new Float32Array([NaN, NaN, NaN, NaN]);
                const dem = {
                    currentAssembledData: data,
                    currentAssembledSize: 2,
                    assemblyOriginX: 0,
                    assemblyOriginY: 0,
                    tileSize: 2,
                    zoom: 0,
                    metadata: { minX: 0, maxY: 0, resX: 1, resY: -1, width: 2, height: 2 },
                };
                return m.demValueAt(dem, 0.5, -0.5);
            },
            { url: HELPER_URL }
        );
        expect(depth).toBeNaN();
    });

    test('land keeps its height (signed, not clamped)', async ({ page }) => {
        const depth = await page.evaluate(
            async ({ url }) => {
                const m = await import(url);
                // All 4 corners at +50 m (land above sea level).
                const data = new Float32Array([50, 50, 50, 50]);
                const dem = {
                    currentAssembledData: data,
                    currentAssembledSize: 2,
                    assemblyOriginX: 0,
                    assemblyOriginY: 0,
                    tileSize: 2,
                    zoom: 0,
                    metadata: { minX: 0, maxY: 0, resX: 1, resY: -1, width: 2, height: 2 },
                };
                return m.demValueAt(dem, 0.5, -0.5);
            },
            { url: HELPER_URL }
        );
        expect(depth).toBe(50);
    });

    test('assembly origin shifted out of probe range: returns NaN', async ({ page }) => {
        const depth = await page.evaluate(
            async ({ url }) => {
                const m = await import(url);
                // The assembled 2×2 starts at mosaic pixel (100, 100). The
                // probe at (lon=0.5, lat=-0.5) maps to mosaic pixel (0.5,
                // 0.5) — way outside lx/ly ∈ [0, size-1]. Must return NaN.
                const dem = {
                    currentAssembledData: new Float32Array([-100, -200, -300, -400]),
                    currentAssembledSize: 2,
                    assemblyOriginX: 100,
                    assemblyOriginY: 100,
                    tileSize: 2,
                    zoom: 0,
                    metadata: { minX: 0, maxY: 0, resX: 1, resY: -1, width: 2, height: 2 },
                };
                return m.demValueAt(dem, 0.5, -0.5);
            },
            { url: HELPER_URL }
        );
        expect(depth).toBeNaN();
    });

    test('missing dem / data / metadata all return NaN (graceful)', async ({ page }) => {
        const results = await page.evaluate(
            async ({ url }) => {
                const m = await import(url);
                return {
                    nullDem: m.demValueAt(null, 0, 0),
                    noData: m.demValueAt({ currentAssembledData: null, currentAssembledSize: 2, metadata: {} }, 0, 0),
                    noMeta: m.demValueAt(
                        { currentAssembledData: new Float32Array(4), currentAssembledSize: 2, metadata: null },
                        0,
                        0
                    ),
                    nanLon: m.demValueAt(
                        {
                            currentAssembledData: new Float32Array([-100, -100, -100, -100]),
                            currentAssembledSize: 2,
                            assemblyOriginX: 0,
                            assemblyOriginY: 0,
                            tileSize: 2,
                            zoom: 0,
                            metadata: { minX: 0, maxY: 0, resX: 1, resY: -1, width: 2, height: 2 },
                        },
                        NaN,
                        0
                    ),
                };
            },
            { url: HELPER_URL }
        );
        expect(results.nullDem).toBeNaN();
        expect(results.noData).toBeNaN();
        expect(results.noMeta).toBeNaN();
        expect(results.nanLon).toBeNaN();
    });

    test('GEBCO-shaped metadata (global 15-arcsec): probe returns the elevation', async ({ page }) => {
        // Build a grid that imitates a pair of GEBCO tiles near Cyprus. We
        // stash known elevations at 4 known (row, col) positions in the
        // assembled buffer, then probe at a (lon, lat) that maps to the
        // centre of those 4 cells. The probe should read the mean.
        const depth = await page.evaluate(
            async ({ url }) => {
                const m = await import(url);
                const tileSize = 256;
                const zoom = 5;
                const mosaicSize = tileSize * Math.pow(2, zoom); // 8192
                const width = 86400;
                const height = 43200;
                // One-tile assembled buffer starting at mosaic origin (0,0).
                // Elevations: all -2000 m. Any (lon, lat) that lands in this
                // assembled region should return -2000. We pick (-180,
                // 90) = NW corner of the whole world → mosaic (0, offsetY)
                // where offsetY = (mosaicSize - height*scale)/2. Must be
                // inside our assembled buffer (size=tileSize).
                const scale = mosaicSize / width;
                const scaledH = height * scale;
                const offsetY = (mosaicSize - scaledH) / 2;
                const data = new Float32Array(tileSize * tileSize).fill(-2000);
                const dem = {
                    currentAssembledData: data,
                    currentAssembledSize: tileSize,
                    assemblyOriginX: 0,
                    assemblyOriginY: Math.floor(offsetY), // align buffer so (-180, 90) lands inside
                    tileSize,
                    zoom,
                    metadata: {
                        minX: -180,
                        maxY: 90,
                        resX: 360 / width,
                        resY: -180 / height,
                        width,
                        height,
                    },
                };
                return m.demValueAt(dem, -179.9, 89.9);
            },
            { url: HELPER_URL }
        );
        expect(depth).toBeCloseTo(-2000, 1);
    });

    test('reports the level it read; the assembled grid is read at its own level', async ({ page }) => {
        const r = await page.evaluate(
            async ({ url }) => {
                const m = await import(url);
                const metadata = { minX: 0, maxY: 0, resX: 1, resY: -1, width: 2, height: 2 };
                // Tile cache at zoom 5: the west corners come from a coarser parent (level 3)
                const atlas = {
                    useAtlas: true,
                    tileSize: 2,
                    zoom: 5,
                    metadata,
                    sampleAtMosaic(mx, my, out) {
                        if (out) out.level = mx <= 16 ? 3 : 5;
                        return 100;
                    },
                };
                const a = {};
                const atlasValue = m.demValueAt(atlas, 0.5, -0.5, a);
                // CPU grid: it holds level 0 while the live zoom already moved to 1
                const cpu = {
                    currentAssembledData: new Float32Array([-100, -200, -300, -400]),
                    currentAssembledSize: 2,
                    assemblyOriginX: 0,
                    assemblyOriginY: 0,
                    tileSize: 2,
                    zoom: 1,
                    _renderedZoom: 0,
                    metadata,
                };
                const c = {};
                const cpuValue = m.demValueAt(cpu, 0.5, -0.5, c);
                return { atlasValue, atlasLevel: a.level, cpuValue, cpuLevel: c.level };
            },
            { url: HELPER_URL }
        );
        expect(r).toEqual({ atlasValue: 100, atlasLevel: 3, cpuValue: -250, cpuLevel: 0 });
    });
});
