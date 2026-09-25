/**
 * Exaggeration regression tests for the Bathymetric Flight spin-off.
 *
 * Tests TerrainScene.setExaggeration validation boundary:
 *   - Type/NaN/Infinity rejection
 *   - Clamping 0..500, 0.1 precision rounding
 *   - Skip unchanged, independence, disposed guard
 *   - Callback + dirty flag
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const HARNESS_URL  = `${APP_BASE}/tests/unit/harness.html`;
const TERRAIN_URL  = `${APP_BASE}/src/spinoffs/bathymetric-flight/TerrainScene.js`;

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

async function setupTerrain(page, opts = {}) {
    await page.evaluate(async ({ url, opts }) => {
        const THREE = await import('three');
        const { TerrainScene } = await import(url);
        const scene = new THREE.Scene();
        const renderer = { getContext() { return null; } };
        const ts = new TerrainScene(scene, renderer, opts);
        // Mock DEM to capture setElevationExaggeration calls
        ts.dem = {
            _lastCall: null,
            setElevationExaggeration(s, d) { this._lastCall = [s, d]; },
        };
        window._ts = ts;
    }, { url: TERRAIN_URL, opts });
}

// ── Initial state ──────────────────────────────────────────────────────

test('initial exaggeration matches constructor default 4/4', async ({ page }) => {
    await gotoHarness(page);
    await setupTerrain(page);
    const exag = await page.evaluate(() => window._ts.getExaggeration());
    expect(exag).toEqual({ surface: 4, depth: 4 });
});

test('initial exaggeration uses verticalExaggeration option', async ({ page }) => {
    await gotoHarness(page);
    await setupTerrain(page, { verticalExaggeration: 10 });
    const exag = await page.evaluate(() => window._ts.getExaggeration());
    expect(exag).toEqual({ surface: 10, depth: 10 });
});

// ── Factor application ────────────────────────────────────────────────

test('setExaggeration applies independent factors to DEM', async ({ page }) => {
    await gotoHarness(page);
    await setupTerrain(page);
    const result = await page.evaluate(() => {
        window._ts.setExaggeration(7.5, 125.3);
        return {
            exag: window._ts.getExaggeration(),
            demCall: window._ts.dem._lastCall,
        };
    });
    expect(result.exag).toEqual({ surface: 7.5, depth: 125.3 });
    expect(result.demCall).toEqual([7.5, 125.3]);
});

test('exact 0 preserved — flat terrain', async ({ page }) => {
    await gotoHarness(page);
    await setupTerrain(page);
    const exag = await page.evaluate(() => {
        window._ts.setExaggeration(0, 0);
        return window._ts.getExaggeration();
    });
    expect(exag).toEqual({ surface: 0, depth: 0 });
});

test('exact 1 and 500 preserved', async ({ page }) => {
    await gotoHarness(page);
    await setupTerrain(page);
    const result = await page.evaluate(() => {
        window._ts.setExaggeration(1, 500);
        return window._ts.getExaggeration();
    });
    expect(result).toEqual({ surface: 1, depth: 500 });
});

// ── Validation boundary ────────────────────────────────────────────────

test('clamps to 0..500', async ({ page }) => {
    await gotoHarness(page);
    await setupTerrain(page);
    const exag = await page.evaluate(() => {
        window._ts.setExaggeration(-5, 777);
        return window._ts.getExaggeration();
    });
    expect(exag).toEqual({ surface: 0, depth: 500 });
});

test('rounds to 0.1 precision', async ({ page }) => {
    await gotoHarness(page);
    await setupTerrain(page);
    const exag = await page.evaluate(() => {
        window._ts.setExaggeration(12.34, 99.99);
        return window._ts.getExaggeration();
    });
    expect(exag).toEqual({ surface: 12.3, depth: 100 });
});

test('rejects NaN, Infinity, non-number types', async ({ page }) => {
    await gotoHarness(page);
    await setupTerrain(page);
    const results = await page.evaluate(() => {
        const ts = window._ts;
        const checks = [];
        for (const [s, d] of [
            [NaN, 10], [10, Infinity], ['25', 10],
            [null, 10], [10, undefined],
        ]) {
            ts.setExaggeration(s, d);
            checks.push({ ...ts.getExaggeration() });
        }
        return checks;
    });
    for (const r of results) {
        expect(r).toEqual({ surface: 4, depth: 4 });
    }
});

// ── State invariants ───────────────────────────────────────────────────

test('skip unchanged — no callback or dirty flag', async ({ page }) => {
    await gotoHarness(page);
    await setupTerrain(page);
    const result = await page.evaluate(() => {
        const ts = window._ts;
        let cbCount = 0;
        ts.onExaggerationChange = () => cbCount++;
        ts.setExaggeration(10, 20); // first call — fires
        ts._exagSamplingDirty = false;
        cbCount = 0;
        ts.dem._lastCall = null;
        ts.setExaggeration(10, 20); // same values — skipped
        return { cbCount, dirty: ts._exagSamplingDirty, demCall: ts.dem._lastCall };
    });
    expect(result.cbCount).toBe(0);
    expect(result.dirty).toBe(false);
    expect(result.demCall).toBeNull();
});

test('independence — surface 0 does not affect depth', async ({ page }) => {
    await gotoHarness(page);
    await setupTerrain(page);
    const result = await page.evaluate(() => {
        const ts = window._ts;
        ts.setExaggeration(0, 250);
        const a = { ...ts.getExaggeration() };
        ts.setExaggeration(0, 125);
        const b = { ...ts.getExaggeration() };
        return { a, b };
    });
    expect(result.a).toEqual({ surface: 0, depth: 250 });
    expect(result.b).toEqual({ surface: 0, depth: 125 });
});

test('disposed guard — silently rejects', async ({ page }) => {
    await gotoHarness(page);
    await setupTerrain(page);
    const exag = await page.evaluate(() => {
        window._ts._disposed = true;
        window._ts.setExaggeration(100, 200);
        return window._ts.getExaggeration();
    });
    expect(exag).toEqual({ surface: 4, depth: 4 });
});

test('callback fires with applied values and sets dirty', async ({ page }) => {
    await gotoHarness(page);
    await setupTerrain(page);
    const result = await page.evaluate(() => {
        let cbArgs = null;
        window._ts.onExaggerationChange = (s, d) => { cbArgs = [s, d]; };
        window._ts.setExaggeration(25.5, 0);
        return { cbArgs, dirty: window._ts._exagSamplingDirty };
    });
    expect(result.cbArgs).toEqual([25.5, 0]);
    expect(result.dirty).toBe(true);
});

// ── Shared DEM split-uniform sync ─────────────────────────────────────

test('DEM.setElevationExaggeration fans out to all material paths', async ({ page }) => {
    await gotoHarness(page);
    const result = await page.evaluate(async ({ url }) => {
        const mod = await import(url);
        const DEM = mod.DEMTileRenderer;
        const mkUni = () => ({ uniforms: {
            rescaleYSurface: { value: 0 }, rescaleYDepth: { value: 0 },
        }});
        // Lightweight fixture — only the fields setElevationExaggeration touches
        const dem = Object.create(DEM.prototype);
        dem._baseRescaleY = 0.01;
        dem._baseSphericalRescaleY = 5e-6;
        dem.settings = { rescaleY: 0, sphericalRescaleY: 0 };
        dem.planeMaterial  = mkUni();
        dem._cpuMaterial   = mkUni();   // different ref → must sync
        dem._atlasMaterial = mkUni();
        dem.sphereMaterial = mkUni();

        // Independent factors
        dem.setElevationExaggeration(7.5, 125);
        const split = {
            planeSurf:  dem.planeMaterial.uniforms.rescaleYSurface.value,
            planeDepth: dem.planeMaterial.uniforms.rescaleYDepth.value,
            cpuSurf:    dem._cpuMaterial.uniforms.rescaleYSurface.value,
            cpuDepth:   dem._cpuMaterial.uniforms.rescaleYDepth.value,
            atlasSurf:  dem._atlasMaterial.uniforms.rescaleYSurface.value,
            atlasDepth: dem._atlasMaterial.uniforms.rescaleYDepth.value,
            sphereSurf: dem.sphereMaterial.uniforms.rescaleYSurface.value,
            sphereDepth:dem.sphereMaterial.uniforms.rescaleYDepth.value,
        };

        // Zero surface, nonzero depth
        dem.setElevationExaggeration(0, 50);
        const zeroSurf = {
            planeSurf: dem.planeMaterial.uniforms.rescaleYSurface.value,
            planeDepth: dem.planeMaterial.uniforms.rescaleYDepth.value,
        };

        // Zero depth, nonzero surface
        dem.setElevationExaggeration(10, 0);
        const zeroDepth = {
            planeSurf: dem.planeMaterial.uniforms.rescaleYSurface.value,
            planeDepth: dem.planeMaterial.uniforms.rescaleYDepth.value,
        };

        // Legacy single-argument (depthMult defaults to surfMult)
        dem.setElevationExaggeration(3);
        const legacy = {
            planeSurf: dem.planeMaterial.uniforms.rescaleYSurface.value,
            planeDepth: dem.planeMaterial.uniforms.rescaleYDepth.value,
        };

        return { split, zeroSurf, zeroDepth, legacy };
    }, { url: `${APP_BASE}/src/rendering/renderers/DEMTileRenderer.js` });

    const B = 0.01; // _baseRescaleY
    // Split factors
    expect(result.split.planeSurf).toBeCloseTo(B * 7.5, 10);
    expect(result.split.planeDepth).toBeCloseTo(B * 125, 10);
    expect(result.split.cpuSurf).toBeCloseTo(B * 7.5, 10);
    expect(result.split.cpuDepth).toBeCloseTo(B * 125, 10);
    expect(result.split.atlasSurf).toBeCloseTo(B * 7.5, 10);
    expect(result.split.atlasDepth).toBeCloseTo(B * 125, 10);
    expect(result.split.sphereSurf).toBeCloseTo(5e-6 * 7.5, 14);
    expect(result.split.sphereDepth).toBeCloseTo(5e-6 * 125, 14);
    // Zero in one domain doesn't affect the other
    expect(result.zeroSurf.planeSurf).toBe(0);
    expect(result.zeroSurf.planeDepth).toBeCloseTo(B * 50, 10);
    expect(result.zeroDepth.planeSurf).toBeCloseTo(B * 10, 10);
    expect(result.zeroDepth.planeDepth).toBe(0);
    // Legacy single-arg: both match
    expect(result.legacy.planeSurf).toBeCloseTo(B * 3, 10);
    expect(result.legacy.planeDepth).toBeCloseTo(B * 3, 10);
});
