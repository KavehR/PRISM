/**
 * Surface Mode selector tests for the bathymetric flight spinoff.
 *
 * Covers: HUD select wiring, mode state transitions (GEBCO/NASA/wireframe),
 * material mutations (wireframe flag, ramp texels, overlay opacity),
 * disk-index wireframe-cache invalidation with rendered line counts,
 * material-swap ramp resilience via real _ensurePlanarMaterial,
 * resource lifecycle, navigation preservation, input isolation,
 * and metadata-delayed startup selection.
 *
 * Runs against the real flight entry point with local GEBCO tiles.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { FLIGHT_TEST_TIMEOUT } from '../helpers/flight-helpers.mjs';

test.describe.configure({ mode: 'serial', timeout: FLIGHT_TEST_TIMEOUT });

const FLIGHT_URL = `${APP_BASE}/programs/bathymetric-flight/`;

/** Wait for DEM metadata + first tile render. */
async function waitForFlight(page) {
    await page.waitForFunction(
        () => window._flightApp?.terrain?.ready,
        null,
        { timeout: 30000 },
    );
    await page.evaluate(() => {
        const nav = window._flightApp.nav;
        if (nav.paused) nav.paused = false;
        nav._frozen = false;
    });
}

// ── HUD select structure, labels, and default ────────────────────────

test('HUD select: three labelled options in order, default GEBCO, exact labels', async ({ page }) => {
    await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await waitForFlight(page);

    const info = await page.evaluate(() => {
        const sel = document.getElementById('surface-select');
        if (!sel) return { exists: false };
        const opts = Array.from(sel.options).map(o => ({
            value: o.value, label: o.textContent,
        }));
        return {
            exists: true,
            value: sel.value,
            options: opts,
            surfaceMode: window._flightApp.terrain.surfaceMode,
        };
    });
    expect(info.exists).toBe(true);
    expect(info.options).toEqual([
        { value: 'nasa',      label: 'NASA Blue Marble' },
        { value: 'gebco',     label: 'GEBCO' },
        { value: 'wireframe', label: 'Wireframe (Debug)' },
    ]);
    expect(info.value).toBe('gebco');
    expect(info.surfaceMode).toBe('gebco');
});

// ── ?imagery=nasa boots NASA with synced select ──────────────────────

test('?imagery=nasa: boots NASA mode, WMS created, select synced', async ({ page }) => {
    await page.goto(FLIGHT_URL + '?imagery=nasa', {
        waitUntil: 'domcontentloaded', timeout: 20000,
    });
    await waitForFlight(page);

    const info = await page.evaluate(() => ({
        selectValue: document.getElementById('surface-select')?.value,
        surfaceMode: window._flightApp.terrain.surfaceMode,
        hasWms: !!window._flightApp.terrain.wms,
        wmsVisible: window._flightApp.terrain.wms?._datasetVisible ?? false,
    }));
    expect(info.selectValue).toBe('nasa');
    expect(info.surfaceMode).toBe('nasa');
    expect(info.hasWms).toBe(true);
    expect(info.wmsVisible).toBe(true);
});

// ── Wireframe: material flags, 7-texel ramp, exact stop colors,
//    draw cost, and return to GEBCO ───────────────────────────────────

test('wireframe mode: material state, debug ramp texels, filled restore', async ({ page }) => {
    await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await waitForFlight(page);

    // Baseline filled state
    const baseline = await page.evaluate(() => {
        const mat = window._flightApp.terrain.dem.planeMaterial;
        return {
            wireframe: mat.wireframe,
            debugRampStops: mat.uniforms.debugRampStops?.value ?? -1,
            forceSinglePass: !!mat.forceSinglePass,
        };
    });
    expect(baseline.wireframe).toBe(false);
    expect(baseline.debugRampStops).toBe(0);

    // Switch to wireframe and inspect
    const wf = await page.evaluate(() => {
        const t = window._flightApp.terrain;
        t.setSurfaceMode('wireframe');
        const mat = t.dem.planeMaterial;
        const ramp = mat.uniforms.rampTexture?.value;
        const texels = [];
        if (ramp?.image?.data) {
            const d = ramp.image.data;
            for (let i = 0; i < 7; i++) {
                const idx = i * 4;
                texels.push([d[idx], d[idx+1], d[idx+2]]);
            }
        }
        return {
            surfaceMode: t.surfaceMode,
            wireframe: mat.wireframe,
            debugRampStops: mat.uniforms.debugRampStops?.value,
            rampWidth: ramp?.image?.width ?? -1,
            overlayOpacity: mat.uniforms.overlayOpacity?.value,
            forceSinglePass: !!mat.forceSinglePass,
            texels,
            gradientIsDebug: t.dem.gradientTexture === ramp,
        };
    });
    expect(wf.surfaceMode).toBe('wireframe');
    expect(wf.wireframe).toBe(false);
    expect(wf.debugRampStops).toBe(7);
    expect(wf.rampWidth).toBe(7);
    expect(wf.overlayOpacity).toBe(0);
    expect(wf.forceSinglePass).toBe(baseline.forceSinglePass);
    expect(wf.gradientIsDebug).toBe(true);

    // Exact stop colors at texel centers (Uint8)
    expect(wf.texels[0]).toEqual([0, 0, 102]);    // dark blue
    expect(wf.texels[1]).toEqual([0, 0, 255]);     // blue
    expect(wf.texels[2]).toEqual([0, 255, 255]);   // cyan
    expect(wf.texels[3]).toEqual([0, 255, 0]);     // green
    expect(wf.texels[4]).toEqual([255, 255, 0]);   // yellow
    expect(wf.texels[5]).toEqual([255, 0, 0]);     // red
    expect(wf.texels[6]).toEqual([255, 255, 255]); // white

    // Return to GEBCO
    const restored = await page.evaluate(() => {
        const t = window._flightApp.terrain;
        t.setSurfaceMode('gebco');
        const mat = t.dem.planeMaterial;
        return {
            wireframe: mat.wireframe,
            debugRampStops: mat.uniforms.debugRampStops?.value,
            gradientIsGebco: t.dem.gradientTexture === t._gebcoRamp,
            selectValue: document.getElementById('surface-select')?.value,
        };
    });
    expect(restored.wireframe).toBe(false);
    expect(restored.debugRampStops).toBe(0);
    expect(restored.gradientIsGebco).toBe(true);
    expect(restored.selectValue).toBe('gebco');
});

// ── Index version + rendered line counts across disk rebuilds ─────────

test('disk index identity; rendered wireframe line counts change with latitude', async ({ page }) => {
    await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await waitForFlight(page);

    const result = await page.evaluate(() => {
        const t = window._flightApp.terrain;
        const geom = t.dem.planeMesh.geometry;
        const renderer = window._flightApp.APP.renderer;
        const scene = window._flightApp.APP.scene;
        const camera = window._flightApp.APP.camera;

        let prevIdx = geom.index;

        // Rebuild at polar latitude while FILLED
        t._buildDiskIndex(Math.cos(60 * Math.PI / 180));
        const rebuild1 = geom.index !== prevIdx; prevIdx = geom.index;

        // Rebuild at equatorial latitude while FILLED
        t._buildDiskIndex(Math.cos(10 * Math.PI / 180));
        const rebuild2 = geom.index !== prevIdx; prevIdx = geom.index;
        const filledTriCount = t._diskTriCount;

        // Switch to wireframe — companion renders, not filled mesh
        t.setSurfaceMode('wireframe');
        const modeSwitch1 = geom.index !== prevIdx; prevIdx = geom.index;
        renderer.render(scene, camera);
        const wireLines1 = renderer.info.render.lines;
        const wireTri1 = t._diskTriCount;

        // Rebuild at different latitude WHILE wireframe
        t._buildDiskIndex(Math.cos(60 * Math.PI / 180));
        const rebuild3 = geom.index !== prevIdx; prevIdx = geom.index;
        renderer.render(scene, camera);
        const wireLines2 = renderer.info.render.lines;
        const wireTri2 = t._diskTriCount;

        // Rebuild back while still wireframe
        t._buildDiskIndex(Math.cos(10 * Math.PI / 180));
        const rebuild4 = geom.index !== prevIdx; prevIdx = geom.index;
        renderer.render(scene, camera);
        const wireLines3 = renderer.info.render.lines;
        const wireTri3 = t._diskTriCount;

        // Switch back to filled, rebuild, render
        t.setSurfaceMode('gebco');
        t._buildDiskIndex(Math.cos(45 * Math.PI / 180));
        const rebuild5 = geom.index !== prevIdx; prevIdx = geom.index;
        renderer.render(scene, camera);
        const filledTris = renderer.info.render.triangles;
        const filledTri45 = t._diskTriCount;

        // Switch back to wireframe after filled rebuild
        t.setSurfaceMode('wireframe');
        const modeSwitch2 = geom.index !== prevIdx; prevIdx = geom.index;
        renderer.render(scene, camera);
        const wireLines4 = renderer.info.render.lines;
        const wireTri4 = t._diskTriCount;

        return {
            rebuild1, rebuild2, modeSwitch1, rebuild3, rebuild4, rebuild5, modeSwitch2,
            filledTriCount,
            wireLines1, wireLines2, wireLines3, wireLines4,
            wireTri1, wireTri2, wireTri3, wireTri4,
            filledTris, filledTri45,
        };
    });

    // Each _buildDiskIndex creates a new index object
    expect(result.rebuild1).toBe(true);
    expect(result.rebuild2).toBe(true);
    // Mode switch alone doesn't rebuild
    expect(result.modeSwitch1).toBe(false);
    // Rebuilds while wireframe create new index
    expect(result.rebuild3).toBe(true);
    expect(result.rebuild4).toBe(true);
    expect(result.rebuild5).toBe(true);
    // No rebuild on mode switch only
    expect(result.modeSwitch2).toBe(false);

    // Wireframe renders produce lines (not triangles)
    expect(result.wireLines1).toBeGreaterThan(0);
    expect(result.wireLines2).toBeGreaterThan(0);
    expect(result.wireLines3).toBeGreaterThan(0);
    expect(result.wireLines4).toBeGreaterThan(0);
    // Different latitudes produce different line counts (companion drawRange refreshed)
    expect(result.wireLines1).not.toBe(result.wireLines2);
    // Same latitude produces same count (wireLines1 was equatorial, wireLines3 also)
    expect(result.wireLines3).toBe(result.wireLines1);

    // Rendered lines === _diskTriCount * 3 (each triangle = 3 wireframe edges)
    expect(result.wireLines1).toBe(result.wireTri1 * 3);
    expect(result.wireLines2).toBe(result.wireTri2 * 3);
    expect(result.wireLines3).toBe(result.wireTri3 * 3);
    expect(result.wireLines4).toBe(result.wireTri4 * 3);

    // Final wireframe after filled rebuild renders the lat-45 disk
    expect(result.wireTri4).toBe(result.filledTri45);

    // Filled mode renders triangles
    expect(result.filledTris).toBeGreaterThan(0);
});

// ── NASA mode: black fallback semantics, late composite guard ────────

test('NASA: black fallback shader semantics, stale composite blocked after switch away', async ({ page }) => {
    await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await waitForFlight(page);

    // Switch to NASA — shader suppresses gradient when overlayOpacity > 0
    const nasaEntry = await page.evaluate(() => {
        const t = window._flightApp.terrain;
        t.setSurfaceMode('nasa');
        const mat = t.dem.planeMaterial;
        return {
            surfaceMode: t.surfaceMode,
            overlayOpacity: mat.uniforms.overlayOpacity?.value,
            hasWms: !!t.wms,
            wmsVisible: t.wms?._datasetVisible,
            wireframe: mat.wireframe,
            debugRampStops: mat.uniforms.debugRampStops?.value,
        };
    });
    expect(nasaEntry.surfaceMode).toBe('nasa');
    expect(nasaEntry.overlayOpacity).toBe(1);
    expect(nasaEntry.hasWms).toBe(true);
    expect(nasaEntry.wmsVisible).toBe(true);
    expect(nasaEntry.wireframe).toBe(false);
    expect(nasaEntry.debugRampStops).toBe(0);

    // Switch to GEBCO — late WMS composites must not override
    const afterGebco = await page.evaluate(() => {
        const t = window._flightApp.terrain;
        t.setSurfaceMode('gebco');
        if (t.wms?.onTileComposite) {
            const fakeTex = { isTexture: true };
            const fakeBounds = { west: 0, east: 10, south: 40, north: 50 };
            t.wms.onTileComposite(fakeTex, fakeBounds);
        }
        const mat = t.dem.planeMaterial;
        return {
            overlayOpacity: mat.uniforms.overlayOpacity?.value,
            wmsVisible: t.wms?._datasetVisible,
        };
    });
    expect(afterGebco.overlayOpacity).toBe(0);
    expect(afterGebco.wmsVisible).toBe(false);

    // Move position via navigation API AND update terrain, then re-enter NASA
    const reEntry = await page.evaluate(() => {
        const nav = window._flightApp.nav;
        const t = window._flightApp.terrain;
        const origLon = nav.geoLon;
        nav.geoLon += 5;
        // Update terrain with new position so DEM commits changed location
        t.update(nav.geoLat, nav.geoLon, nav.viewScale, nav.heading);
        t.setSurfaceMode('nasa');
        const mat = t.dem.planeMaterial;
        return {
            surfaceMode: t.surfaceMode,
            overlayOpacity: mat.uniforms.overlayOpacity?.value,
            movedLon: nav.geoLon !== origLon,
            wmsVisible: t.wms?._datasetVisible,
        };
    });
    expect(reEntry.surfaceMode).toBe('nasa');
    expect(reEntry.overlayOpacity).toBe(1);
    expect(reEntry.movedLon).toBe(true);
    expect(reEntry.wmsVisible).toBe(true);
});

// ── Material-swap ramp resilience via real _ensurePlanarMaterial ──────

test('DEM material swap preserves debug ramp in wireframe mode', async ({ page }) => {
    await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await waitForFlight(page);

    const result = await page.evaluate(() => {
        const t = window._flightApp.terrain;
        const dem = t.dem;
        t.setSurfaceMode('wireframe');

        const debugRamp = dem.planeMaterial.uniforms.rampTexture.value;
        const gradientIsDebug = dem.gradientTexture === debugRamp;
        const debugStops = dem.planeMaterial.uniforms.debugRampStops.value;

        // Both CPU and atlas materials must exist for the swap test
        const hadBoth = !!(dem._cpuMaterial && dem._atlasMaterial);

        // Force swap to CPU material via real _ensurePlanarMaterial
        dem._ensurePlanarMaterial(false);
        const cpuRampCorrect = dem.planeMaterial.uniforms.rampTexture.value === debugRamp;
        const cpuStopsCorrect = dem.planeMaterial.uniforms.debugRampStops.value === 7;

        // Force swap back to atlas material
        dem._ensurePlanarMaterial(true);
        const atlasRampCorrect = dem.planeMaterial.uniforms.rampTexture.value === debugRamp;

        return {
            gradientIsDebug,
            debugStops,
            hadBoth,
            cpuRampCorrect,
            cpuStopsCorrect,
            atlasRampCorrect,
        };
    });
    expect(result.gradientIsDebug).toBe(true);
    expect(result.debugStops).toBe(7);
    expect(result.hadBoth).toBe(true);
    expect(result.cpuRampCorrect).toBe(true);
    expect(result.cpuStopsCorrect).toBe(true);
    expect(result.atlasRampCorrect).toBe(true);
});

// ── Navigation and camera preservation across all mode switches ──────

test('mode cycles preserve position, heading, speed, camera', async ({ page }) => {
    await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await waitForFlight(page);

    const result = await page.evaluate(() => {
        const nav = window._flightApp.nav;
        const cam = window._flightApp.APP.camera;
        const snap = () => ({
            lat: nav.geoLat, lon: nav.geoLon,
            heading: nav.heading, speed: nav.forwardSpeed,
            camY: cam.position.y, pitch: nav.pitch,
        });

        const before = snap();
        const t = window._flightApp.terrain;
        t.setSurfaceMode('wireframe');
        t.setSurfaceMode('nasa');
        t.setSurfaceMode('gebco');
        t.setSurfaceMode('wireframe');
        t.setSurfaceMode('gebco');
        const after = snap();
        return { before, after };
    });
    expect(result.after).toEqual(result.before);
});

// ── Resource lifecycle: debug ramp singleton, disposal ───────────────

test('debug ramp created once; disposal cleans up exactly', async ({ page }) => {
    await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await waitForFlight(page);

    const result = await page.evaluate(() => {
        const t = window._flightApp.terrain;

        const rampBeforeWf = t._debugRamp;

        t.setSurfaceMode('wireframe');
        const ramp1 = t._debugRamp;

        t.setSurfaceMode('gebco');
        t.setSurfaceMode('wireframe');
        const ramp2 = t._debugRamp;

        const isSingleton = ramp1 === ramp2;

        t.setSurfaceMode('gebco');
        const gradientBeforeDispose = t.dem.gradientTexture === t._gebcoRamp;

        t.dispose();
        return {
            rampBeforeWf,
            isSingleton,
            gradientBeforeDispose,
            debugRampAfterDispose: t._debugRamp,
            gebcoRampAfterDispose: t._gebcoRamp,
            demAfterDispose: t.dem,
            callbackAfterDispose: t.onSurfaceModeChange,
        };
    });
    expect(result.rampBeforeWf).toBeNull();
    expect(result.isSingleton).toBe(true);
    expect(result.gradientBeforeDispose).toBe(true);
    expect(result.debugRampAfterDispose).toBeNull();
    expect(result.gebcoRampAfterDispose).toBeNull();
    expect(result.demAfterDispose).toBeNull();
    expect(result.callbackAfterDispose).toBeNull();
});

// ── Disposed terrain: setSurfaceMode is no-op ────────────────────────

test('setSurfaceMode is no-op after dispose', async ({ page }) => {
    await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await waitForFlight(page);

    const result = await page.evaluate(() => {
        const t = window._flightApp.terrain;
        t.dispose();
        t.setSurfaceMode('wireframe');
        return { surfaceMode: t.surfaceMode, disposed: t._disposed };
    });
    expect(result.disposed).toBe(true);
    expect(result.surfaceMode).toBe('gebco');
});

// ── Select change + programmatic sync ────────────────────────────────

test('DOM select change drives mode; programmatic setSurfaceMode syncs select', async ({ page }) => {
    await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await waitForFlight(page);

    // DOM → model
    await page.evaluate(() => {
        const sel = document.getElementById('surface-select');
        sel.value = 'wireframe';
        sel.dispatchEvent(new Event('change'));
    });
    const domDriven = await page.evaluate(() => ({
        surfaceMode: window._flightApp.terrain.surfaceMode,
        wireframe: window._flightApp.terrain.dem.planeMaterial.wireframe,
    }));
    expect(domDriven.surfaceMode).toBe('wireframe');
    expect(domDriven.wireframe).toBe(false);

    // Model → DOM (programmatic)
    await page.evaluate(() => {
        window._flightApp.terrain.setSurfaceMode('gebco');
    });
    const modelDriven = await page.evaluate(() =>
        document.getElementById('surface-select')?.value
    );
    expect(modelDriven).toBe('gebco');
});

// ── Input isolation: dropdown keys/wheel don't leak to flight ────────

test('input isolation: keys/wheel on select do not affect flight nav', async ({ page }) => {
    await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await waitForFlight(page);

    const result = await page.evaluate(() => {
        const nav = window._flightApp.nav;
        const input = window._flightApp.input;
        const sel = document.getElementById('surface-select');

        const beforeSpeed = nav.forwardSpeed;

        sel.dispatchEvent(new KeyboardEvent('keydown', {
            code: 'KeyW', key: 'w', bubbles: true,
        }));

        sel.dispatchEvent(new WheelEvent('wheel', {
            deltaY: -100, bubbles: true,
        }));

        sel.dispatchEvent(new KeyboardEvent('keydown', {
            code: 'KeyR', key: 'r', bubbles: true,
        }));

        return {
            speedUnchanged: nav.forwardSpeed === beforeSpeed,
            pressedEmpty: input._pressed.size === 0,
        };
    });
    expect(result.speedUnchanged).toBe(true);
    expect(result.pressedEmpty).toBe(true);
});

// ── Metadata-delayed startup selection ───────────────────────────────

test('setSurfaceMode before metadata applies after init completes', async ({ page }) => {
    // Hold the metadata response so init() blocks at the fetch
    let releaseMetadata;
    const metadataGate = new Promise(resolve => { releaseMetadata = resolve; });
    let metadataBody;

    await page.route('**/GEBCO_2024_metadata.json', async route => {
        // Fetch the real metadata so we can release it later
        const response = await route.fetch();
        metadataBody = await response.body();
        // Signal that the route is held
        releaseMetadata();
        // Wait until test explicitly releases
        await new Promise(resolve => { releaseMetadata = resolve; });
        await route.fulfill({ body: metadataBody, headers: response.headers() });
    });

    await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });

    // Wait for the metadata request to be intercepted
    await metadataGate;

    // Wait for window._flightApp to exist (module loaded, terrain constructed)
    await page.waitForFunction(() => !!window._flightApp?.terrain, null, { timeout: 10000 });

    // Pause RAF loop to stop expensive wireframe renders from starving init
    await page.evaluate(() => { window._flightApp.APP.running = false; });

    // Select wireframe via DOM while metadata is definitely blocked
    await page.evaluate(() => {
        const sel = document.getElementById('surface-select');
        sel.value = 'wireframe';
        sel.dispatchEvent(new Event('change'));
    });

    const whileHeld = await page.evaluate(() => {
        const t = window._flightApp.terrain;
        return {
            surfaceMode: t.surfaceMode,
            gebcoRampNull: t._gebcoRamp === null,
            ready: t.ready,
        };
    });
    expect(whileHeld.surfaceMode).toBe('wireframe');
    expect(whileHeld.gebcoRampNull).toBe(true);
    expect(whileHeld.ready).toBe(false);

    // Release metadata — boot()/init() will complete and apply deferred mode.
    // APP.running is false so the RAF loop won't render, but boot() calls
    // terrain.init() → DEM.init() → renderTiles independently of the loop.
    releaseMetadata();

    // Wait for terrain.ready (DEM metadata loaded, first tiles committed)
    await page.waitForFunction(
        () => window._flightApp?.terrain?.ready === true,
        null,
        { timeout: 45000 },
    );

    // Manually render one frame to populate renderer.info
    const afterInit = await page.evaluate(() => {
        const app = window._flightApp;
        const t = app.terrain;
        const mat = t.dem.planeMaterial;
        const renderer = app.APP.renderer;

        renderer.render(app.APP.scene, app.APP.camera);
        const lines = renderer.info.render.lines;
        const triCount = t._diskTriCount;

        return {
            surfaceMode: t.surfaceMode,
            wireframe: mat.wireframe,
            debugRampStops: mat.uniforms.debugRampStops?.value,
            gebcoRampSaved: t._gebcoRamp !== null,
            selectValue: document.getElementById('surface-select')?.value,
            lines,
            triCount,
        };
    });
    expect(afterInit.surfaceMode).toBe('wireframe');
    expect(afterInit.wireframe).toBe(false);
    expect(afterInit.debugRampStops).toBe(7);
    expect(afterInit.gebcoRampSaved).toBe(true);
    expect(afterInit.selectValue).toBe('wireframe');
    expect(afterInit.lines).toBe(afterInit.triCount * 3);
});
