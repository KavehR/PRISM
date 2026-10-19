/**
 * Fixed viewport support circle: raster readback + CPU map-anchor tests.
 *
 * Adapted from external raster-support-probe.mjs and cpu-map-center-probe.mjs.
 * Asserts actual rendered pixel support, not just uniform state.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { FLIGHT_TEST_TIMEOUT } from '../helpers/flight-helpers.mjs';

const FLIGHT_URL = `${APP_BASE}/programs/bathymetric-flight/`;

test.describe.configure({ timeout: FLIGHT_TEST_TIMEOUT });
const PRISM_URL  = `${APP_BASE}/prism-app.html`;
const FIXED_SUPPORT_RADIUS = 48 * Math.cos(42.9 * Math.PI / 180);
const SCENE_EXTENT = 16;

// Progressive horizontal support (TerrainScene): the clip radius grows as
// the view zooms in, R(S) = R_ref * clamp((S_ref / S)^0.5, 1, 4).
const SUPPORT_REF_SCALE = 30;
function supportRadiusFor(scale) {
    return FIXED_SUPPORT_RADIUS *
        Math.min(4, Math.max(1, Math.sqrt(SUPPORT_REF_SCALE / scale)));
}

// Expected target zoom for each viewScale (GEBCO 86400×43200, default
// 8192 mosaic, ts=256): the deepest level whose coverage holds the
// backing demand 2·R(S)·S/SCENE_EXTENT plus the lattice margin.
const EXPECTED_TARGETS = { 0.5: 9, 1.875: 8, 15: 6, 30: 6 };

async function waitForFlight(page, timeout = 45000) {
    await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForFunction(
        () => window._flightApp?.terrain?.ready === true &&
              window._flightApp?.terrain?._tilesRendered === true,
        null, { timeout }
    );
    for (const sel of ['#topo-exag-number', '#bathy-exag-number']) {
        await page.locator(sel).fill('0');
        await page.locator(sel).dispatchEvent('change');
    }
    await page.waitForTimeout(800);
    await page.evaluate(() => {
        const nav = window._flightApp.nav;
        nav.paused = false;
        nav._frozen = false;
        nav.forwardSpeed = 0;
    });
}

async function navigateTo(page, lat, lon, scale, settleMs = 700) {
    await page.evaluate(({ lat, lon, scale }) => {
        Object.assign(window._flightApp.nav, {
            geoLat: lat, geoLon: lon, viewScale: scale,
            forwardSpeed: 0, paused: false, _frozen: false,
        });
    }, { lat, lon, scale });
    await page.waitForTimeout(settleMs);
}

// ── Raster readback ────────────────────────────────────────────────

async function rasterReadback(page, scale) {
    return page.evaluate(async (R) => {
        const T = await import('three');
        const a = window._flightApp, t = a.terrain, d = t.dem;
        const r = a.APP.renderer, sc = a.APP.scene;
        // Window holds the whole circle plus a margin for the outside test
        const size = 512, half = Math.ceil(R * 1.15);
        const camera = new T.OrthographicCamera(-half, half, half, -half, 0.1, 250);
        camera.position.set(0, 100, 0);
        camera.up.set(0, 0, -1);
        camera.lookAt(0, 0, 0);
        camera.updateMatrixWorld();
        const rt = new T.WebGLRenderTarget(size, size,
            { depthBuffer: true, stencilBuffer: false });
        const pixels = new Uint8Array(size * size * 4);
        const prev = r.getRenderTarget();
        const clear = r.getClearColor(new T.Color()).clone();
        const alpha = r.getClearAlpha();
        const background = sc.background;
        try {
            sc.background = null;
            r.setClearColor(0, 0);
            r.setRenderTarget(rt);
            r.clear();
            r.render(sc, camera);
            r.readRenderTargetPixels(rt, 0, 0, size, size, pixels);
        } finally {
            sc.background = background;
            r.setClearColor(clear, alpha);
            r.setRenderTarget(prev);
            rt.dispose();
            r.render(sc, a.APP.camera);
        }
        let count = 0, minX = size, maxX = -1, minY = size, maxY = -1;
        let inside = 0, insideMissing = 0, outside = 0, outsideFilled = 0;
        const units = 2 * half / size;
        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                const hit = pixels[(y * size + x) * 4 + 3] > 127;
                const wx = (x + 0.5) * units - half;
                const wz = (y + 0.5) * units - half;
                const rad = Math.hypot(wx, wz);
                if (hit) {
                    count++;
                    minX = Math.min(minX, x);
                    maxX = Math.max(maxX, x);
                    minY = Math.min(minY, y);
                    maxY = Math.max(maxY, y);
                }
                if (rad < R - 0.5) { inside++; if (!hit) insideMissing++; }
                if (rad > R + 0.5) { outside++; if (hit) outsideFilled++; }
            }
        }
        const bbox = {
            minX: minX * units - half,
            maxX: (maxX + 1) * units - half,
            minZ: minY * units - half,
            maxZ: (maxY + 1) * units - half,
        };
        const center = [(bbox.minX + bbox.maxX) / 2, (bbox.minZ + bbox.maxZ) / 2];
        const width = bbox.maxX - bbox.minX;
        const depth = bbox.maxZ - bbox.minZ;
        return {
            R, liveRadius: t.supportRadius,
            insideMissing, insideSamples: inside,
            outsideFilled, outsideSamples: outside,
            count, width, depth,
            center, centerOffset: Math.hypot(...center),
            units,
            target: d.zoom,
            renderedZoom: d._renderedZoom,
        };
    }, supportRadiusFor(scale));
}

/** Shared width/depth/center/coverage assertions — 1 pixel tolerance. */
function assertRasterCircle(r, label, expectedTarget) {
    const twoR = 2 * r.R;
    expect(r.liveRadius,
        `${label}: live support radius ${r.liveRadius} vs R(S)=${r.R}`).toBeCloseTo(r.R, 6);
    expect(r.insideMissing,
        `${label}: ${r.insideMissing}/${r.insideSamples} inside pixels missing`).toBe(0);
    expect(r.outsideFilled,
        `${label}: ${r.outsideFilled}/${r.outsideSamples} outside pixels leaked`).toBe(0);
    expect(Math.abs(r.width - twoR),
        `${label}: width ${r.width} vs 2R=${twoR}`).toBeLessThanOrEqual(r.units);
    expect(Math.abs(r.depth - twoR),
        `${label}: depth ${r.depth} vs 2R=${twoR}`).toBeLessThanOrEqual(r.units);
    expect(r.centerOffset,
        `${label}: center offset ${r.centerOffset}`).toBeLessThanOrEqual(r.units);
    expect(r.target,
        `${label}: target ${r.target} != rendered ${r.renderedZoom}`).toBe(r.renderedZoom);
    if (expectedTarget !== undefined) {
        expect(r.target,
            `${label}: target ${r.target} != expected ${expectedTarget}`).toBe(expectedTarget);
    }
}

// ── CPU map-anchor ─────────────────────────────────────────────────

async function cpuMapAnchor(page) {
    return page.evaluate(() => {
        const a = window._flightApp, d = a.terrain.dem, m = d.planeMesh, n = a.nav;
        const md = d.metadata, z = d._renderedZoom, ps = d.planeSize;
        const ms = d.tileSize * (1 << z);
        const k = ms / md.width;
        const H = md.height * k;
        const pad = (ms - H) / 2;
        const ax = Math.round((d.alignmentOffset?.x || 0) * k);
        const ay = Math.round((d.alignmentOffset?.y || 0) * k);
        const mod = (x, p) => ((x % p) + p) % p;
        const u = 0.5 - m.position.x / (m.scale.x * (d._geoPhysSize || ps));
        const v = 0.5 + m.position.z / (m.scale.y * (d._geoPhysSize || ps));
        // Committed CPU origin in tile space (moX = ax - _renderedOffset.x);
        // its geography is that less the pyramid's alignment (GEBCO -1/-1
        // source px), as the renderer, DemSync and TerrainScene read it.
        const origin = {
            x: Math.round(-d._renderedOffset.x) + ax,
            y: Math.round(-d._renderedOffset.y) + ay,
        };
        const actual = [origin.x - ax + u * ps, origin.y - ay + (1 - v) * ps];
        const expected = [
            (n.geoLon - md.minX) / md.resX * k,
            (n.geoLat - md.maxY) / md.resY * k + pad,
        ];
        const error = [
            mod(actual[0] - expected[0] + ms / 2, ms) - ms / 2,
            mod(actual[1] - expected[1] + H / 2, H) - H / 2,
        ];
        return {
            nav: { lat: n.geoLat, lon: n.geoLon, scale: n.viewScale },
            target: d.zoom, mapping: z,
            errorPixels: error,
            isCPU: d.planeMaterial === d._cpuMaterial,
            pass: error.every(v => Math.abs(v) < 0.032),
        };
    });
}

// ── Tests ──────────────────────────────────────────────────────────

test.describe('Fixed Support — Raster Readback', () => {
    test.describe.configure({ mode: 'serial' });

    test('rendered circle at mid-latitude (42.9N)', async ({ page }) => {
        await waitForFlight(page);
        await navigateTo(page, 42.9, 5.9, 30);
        assertRasterCircle(await rasterReadback(page, 30), '42.9N', EXPECTED_TARGETS[30]);
    });

    test('rendered circle at high latitude (82.5N)', async ({ page }) => {
        await waitForFlight(page);
        await navigateTo(page, 82.473, 47.6386, 30);
        assertRasterCircle(await rasterReadback(page, 30), '82.5N', EXPECTED_TARGETS[30]);
    });

    test('rendered circle at near-pole (87.4N) with Y wrap', async ({ page }) => {
        await waitForFlight(page);
        await navigateTo(page, 87.4219, 46.9749, 30);
        assertRasterCircle(await rasterReadback(page, 30), '87.4N', EXPECTED_TARGETS[30]);
    });

    test('rendered circle at south pole (-87.4S)', async ({ page }) => {
        await waitForFlight(page);
        await navigateTo(page, -87.4299, 5.0757, 30);
        assertRasterCircle(await rasterReadback(page, 30), '-87.4S', EXPECTED_TARGETS[30]);
    });

    test('rendered circle at +90/-90 boundary pair', async ({ page }) => {
        await waitForFlight(page);
        await navigateTo(page, 89.9, 179.9, 30);
        assertRasterCircle(await rasterReadback(page, 30), '+89.9', EXPECTED_TARGETS[30]);
        await navigateTo(page, -89.9, -179.9, 30);
        assertRasterCircle(await rasterReadback(page, 30), '-89.9', EXPECTED_TARGETS[30]);
    });

    test('rendered circle at large-wrap coordinates', async ({ page }) => {
        await waitForFlight(page);
        await navigateTo(page, 180 * 100 + 87.4219, 360 * 100 + 46.9749, 30);
        assertRasterCircle(await rasterReadback(page, 30), 'wrap', EXPECTED_TARGETS[30]);
    });

    test('width and depth constant across latitudes', async ({ page }) => {
        await waitForFlight(page);
        const widths = [];
        for (const pos of [
            { lat: 42.9, lon: 5.9 },
            { lat: 82.473, lon: 47.6386 },
            { lat: -87.4299, lon: 5.0757 },
        ]) {
            await navigateTo(page, pos.lat, pos.lon, 30);
            const r = await rasterReadback(page, 30);
            widths.push({ ...pos, width: r.width, depth: r.depth });
        }
        for (let i = 1; i < widths.length; i++) {
            expect(widths[i].width).toBeCloseTo(widths[0].width, 1);
            expect(widths[i].depth).toBeCloseTo(widths[0].depth, 1);
        }
    });
});

// The radius grows with zoom-in (R(S) reaches 4× R_ref at viewScale ≤ 1.875),
// so each readback window is sized to its own circle.
test.describe('Fixed Support — Zoom Levels', () => {
    test.describe.configure({ mode: 'serial' });

    test('rendered circle at viewScale 0.5 (z9)', async ({ page }) => {
        await waitForFlight(page);
        await navigateTo(page, 87.4219, 46.9749, 0.5, 1500);
        assertRasterCircle(await rasterReadback(page, 0.5), 'vs0.5', EXPECTED_TARGETS[0.5]);
    });

    test('rendered circle at viewScale 1.875 (z8)', async ({ page }) => {
        await waitForFlight(page);
        await navigateTo(page, 87.4219, 46.9749, 1.875, 1200);
        assertRasterCircle(await rasterReadback(page, 1.875), 'vs1.875', EXPECTED_TARGETS[1.875]);
    });

    test('rendered circle at viewScale 15 (z6)', async ({ page }) => {
        await waitForFlight(page);
        await navigateTo(page, 87.4219, 46.9749, 15);
        assertRasterCircle(await rasterReadback(page, 15), 'vs15', EXPECTED_TARGETS[15]);
    });
});

test.describe('Fixed Support — CPU Map-Anchor Rounding', () => {
    test.describe.configure({ mode: 'serial' });

    test('CPU geographic mapping error < 0.032px at mid-lat', async ({ page }) => {
        await waitForFlight(page);
        await page.evaluate(() => window._flightApp.terrain.dem.setUseAtlas(false));
        await navigateTo(page, 42.9, 5.9, 30, 1600);
        const r = await cpuMapAnchor(page);
        expect(r.isCPU, 'must be on CPU material').toBe(true);
        expect(Math.abs(r.errorPixels[0]), `X error ${r.errorPixels[0]}px`).toBeLessThan(0.032);
        expect(Math.abs(r.errorPixels[1]), `Y error ${r.errorPixels[1]}px`).toBeLessThan(0.032);
    });

    test('CPU geographic mapping error < 0.032px at high-lat', async ({ page }) => {
        await waitForFlight(page);
        await page.evaluate(() => window._flightApp.terrain.dem.setUseAtlas(false));
        await navigateTo(page, 87.4219, 46.9749, 15, 1600);
        const r = await cpuMapAnchor(page);
        expect(r.isCPU, 'must be on CPU material').toBe(true);
        expect(Math.abs(r.errorPixels[0]), `X error ${r.errorPixels[0]}px`).toBeLessThan(0.032);
        expect(Math.abs(r.errorPixels[1]), `Y error ${r.errorPixels[1]}px`).toBeLessThan(0.032);
    });

    test('CPU geographic mapping error < 0.032px at large-wrap', async ({ page }) => {
        await waitForFlight(page);
        await page.evaluate(() => window._flightApp.terrain.dem.setUseAtlas(false));
        await navigateTo(page, 18087.4219, 36046.9749, 0.5, 1600);
        const r = await cpuMapAnchor(page);
        expect(r.isCPU, 'must be on CPU material').toBe(true);
        expect(Math.abs(r.errorPixels[0]), `X error ${r.errorPixels[0]}px`).toBeLessThan(0.032);
        expect(Math.abs(r.errorPixels[1]), `Y error ${r.errorPixels[1]}px`).toBeLessThan(0.032);
    });
});

test.describe('Fixed Support — CPU Stationary Idempotence', () => {

    test('publishCachedCPUView on stationary state does not regress offset', async ({ page }) => {
        await waitForFlight(page);
        await page.evaluate(() => window._flightApp.terrain.dem.setUseAtlas(false));
        await navigateTo(page, 42.9, 5.9, 30, 1600);

        const result = await page.evaluate(() => {
            const d = window._flightApp.terrain.dem;
            const before = { x: d._renderedOffset.x, y: d._renderedOffset.y };
            const ok = d.publishCachedCPUView();
            const after = { x: d._renderedOffset.x, y: d._renderedOffset.y };
            return {
                published: ok,
                stable: before.x === after.x && before.y === after.y,
            };
        });
        expect(result.published, 'publishCachedCPUView must succeed').toBe(true);
        expect(result.stable, 'offset must not change on stationary republish').toBe(true);
    });
});

test.describe('Fixed Support — Fast Signed Navigation', () => {

    test('raster circle intact at each crossing during nav-state sweep', async ({ page }) => {
        await waitForFlight(page);

        const positions = [
            { lat: 42.9, lon: 9.6 },
            { lat: 70, lon: 80 },
            { lat: 89, lon: 170 },     // near north pole
            { lat: 91, lon: -170 },    // north pole crossing
            { lat: 60, lon: -50 },
            { lat: -85, lon: 50 },
            { lat: -91, lon: -50 },    // south pole crossing
            { lat: 42.9, lon: 9.6 },   // return
        ];

        for (const pos of positions) {
            await navigateTo(page, pos.lat, pos.lon, 30, 250);
            const r = await rasterReadback(page, 30);
            assertRasterCircle(r, `lat=${pos.lat},lon=${pos.lon}`, EXPECTED_TARGETS[30]);
        }
    });
});

test.describe('Fixed Support — Clip Uniform State', () => {

    test('circular clip enabled on both atlas and CPU materials', async ({ page }) => {
        await waitForFlight(page);
        const result = await page.evaluate(() => {
            const d = window._flightApp.terrain.dem;
            const atlas = d._atlasMaterial?.uniforms;
            const cpu = d._cpuMaterial?.uniforms;
            return {
                hasAtlas: !!atlas,
                hasCPU: !!cpu,
                atlasEnabled: atlas?.circularClipEnabled?.value,
                atlasRadius: atlas?.circularClipRadius?.value,
                cpuEnabled: cpu?.circularClipEnabled?.value,
                cpuRadius: cpu?.circularClipRadius?.value,
                activeEnabled: d.planeMaterial?.uniforms?.circularClipEnabled?.value,
            };
        });
        expect(result.hasAtlas, 'atlas material must exist').toBe(true);
        expect(result.hasCPU, 'CPU material must exist').toBe(true);
        expect(result.atlasEnabled).toBe(1);
        expect(result.cpuEnabled).toBe(1);
        expect(result.activeEnabled).toBe(1);
        expect(result.atlasRadius).toBeCloseTo(FIXED_SUPPORT_RADIUS, 3);
        expect(result.cpuRadius).toBeCloseTo(FIXED_SUPPORT_RADIUS, 3);
    });

    test('mesh scale.x === scale.z at all latitudes (no cosLat)', async ({ page }) => {
        await waitForFlight(page);
        const result = await page.evaluate(() => {
            const t = window._flightApp.terrain, n = window._flightApp.nav;
            const out = [];
            for (const lat of [0, 42.9, 70, 85, -60, -85]) {
                t.update(lat, 9.6, n.viewScale, 0);
                const s = t.dem.planeMesh.scale;
                out.push({ lat, uniform: Math.abs(s.x - s.y) < 1e-10 });
            }
            return out;
        });
        for (const r of result) {
            expect(r.uniform, `scale not uniform at lat=${r.lat}`).toBe(true);
        }
    });

    test('_diskCosLat is exactly 1.0', async ({ page }) => {
        await waitForFlight(page);
        const cosLat = await page.evaluate(() => window._flightApp.terrain._diskCosLat);
        expect(cosLat).toBe(1.0);
    });
});

test.describe('Fixed Support — Main PRISM Default Disabled', () => {

    test('circular clip disabled on the terrain DEM', async ({ page }) => {
        await page.goto(PRISM_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await page.waitForFunction(
            () => typeof APP !== 'undefined' &&
                  APP.controlPanel != null &&
                  APP.terrainDem() != null,
            null,
            { timeout: 30000 },
        );
        await page.waitForTimeout(1500);

        const result = await page.evaluate(() => {
            const dem = APP.terrainDem();
            const mat = dem.planeMaterial;
            return {
                hasDem: !!dem,
                hasMaterial: !!mat,
                hasUniform: !!mat?.uniforms?.circularClipEnabled,
                circularClipEnabled: mat?.uniforms?.circularClipEnabled?.value,
            };
        });
        expect(result.hasDem, 'a terrain DEM must exist').toBe(true);
        expect(result.hasMaterial, 'planeMaterial must exist').toBe(true);
        expect(result.hasUniform, 'circularClipEnabled uniform must exist').toBe(true);
        expect(result.circularClipEnabled, 'circular clip must default to disabled').toBe(0);
    });
});
