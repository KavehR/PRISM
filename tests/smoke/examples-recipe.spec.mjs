/**
 * Smoke tests: declarative example files (`data/examples/*.prism`) hydrate
 * the scene via RecipeRunner. Two paths verified:
 *
 *   1. Programmatic invocation (mirrors the menu click path):
 *      `APP.handleExampleLoad(file)` runs the recipe in-place. Boots
 *      minimal, then hydrates the fast bundles from `all-datasets.prism`
 *      and checks VGG + Yelkouan land in projectManager.
 *   2. URL boot (`?example=hycom-uv3z`): the cascade pre-fill recipe runs
 *      automatically post-init. Checks panel state matches what the
 *      removed HycomUv3zExample.js module used to drive imperatively.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const MINIMAL_URL = `${APP_BASE}/prism-app.html?autoload=minimal`;
const HYCOM_URL = `${APP_BASE}/prism-app.html?example=hycom-uv3z`;

test('Examples → All dataset types: bundle.* recipe hydrates VGG + Yelkouan (fast bundles)', async ({ page }) => {
    // Verifies the *fast* bundles wired through the recipe runner.
    // IHO (~90 files) and Tropical Signals (~80 files) are the same
    // sequential workload as `?autoload=full` and load slowly under
    // local-disk latency; they're spot-checked separately rather than
    // gating this smoke test on wallclock that exceeds Playwright budgets.
    test.setTimeout(240000);

    const consoleLog = [];
    page.on('console', (msg) => consoleLog.push(`[${msg.type()}] ${msg.text()}`));
    page.on('pageerror', (err) => consoleLog.push(`[pageerror] ${err.message}`));

    try {
        await page.goto(MINIMAL_URL, { waitUntil: 'networkidle', timeout: 30000 });
    } catch {
        // networkidle may not settle while DEM tiles stream — that's OK
    }
    await page.waitForFunction(
        () =>
            typeof APP !== 'undefined' &&
            APP.controlPanel != null &&
            projectManager.gebcoDatasetId != null &&
            typeof APP.handleExampleLoad === 'function',
        { timeout: 30000 }
    );
    await page.waitForTimeout(500);

    const before = await page.evaluate(() => ({
        vgg: !!projectManager.vggDatasetId,
        tracking: !!projectManager.trackingDatasetId,
        bundleLoaders: typeof APP.bundleLoaders === 'object',
    }));
    expect(before.vgg).toBe(false);
    expect(before.tracking).toBe(false);
    expect(before.bundleLoaders).toBe(true);

    // Fire-and-forget the recipe; poll for the fast bundles only. The
    // returned promise from APP.handleExampleLoad resolves only after
    // every bundle (incl. slow IHO/TS) finishes — the test asserts the
    // fast subset to keep wallclock predictable.
    await page.evaluate(() => {
        // Stash recipe progress on APP so the test can introspect on
        // failure. `void` discards the returned promise so this evaluate
        // resolves immediately.
        APP._exampleProgress = 'starting';
        const p = APP.handleExampleLoad('data/examples/all-datasets.prism');
        p.then(() => {
            APP._exampleProgress = 'done';
        }).catch((e) => {
            APP._exampleProgress = 'error: ' + (e?.message || String(e));
        });
        return null;
    });

    try {
        await page.waitForFunction(() => !!projectManager.vggDatasetId && !!projectManager.trackingDatasetId, {
            timeout: 60000,
        });
    } catch (err) {
        const state = await page.evaluate(() => ({
            vgg: !!projectManager.vggDatasetId,
            tracking: !!projectManager.trackingDatasetId,
            running: !!APP._exampleRunning,
            progress: APP._exampleProgress,
            handleExists: typeof APP.handleExampleLoad === 'function',
            bundleKeys: APP.bundleLoaders ? Object.keys(APP.bundleLoaders) : null,
            vggMetadata: !!APP.layers.get(projectManager.vggDatasetId)?.renderer?.metadata,
            trackingRenderer: !!APP.trackingRenderer,
        }));
        console.error('Diag:', JSON.stringify(state, null, 2));
        console.error('Console log (last 40):');
        for (const line of consoleLog.slice(-40)) console.error('  ' + line);
        throw err;
    }

    const after = await page.evaluate(() => ({
        vgg: !!projectManager.vggDatasetId,
        tracking: !!projectManager.trackingDatasetId,
        volume: !!projectManager.volumeDatasetId, // already loaded in minimal
    }));
    expect(after).toEqual({ vgg: true, tracking: true, volume: true });
});

test('Examples: bundleLoaders surface + vggDem idempotent', async ({ page }) => {
    // Spot-check the bundle surface and idempotency. Avoids driving the
    // full recipe so this test stays under a tight budget.
    test.setTimeout(180000);

    try {
        await page.goto(MINIMAL_URL, { waitUntil: 'networkidle', timeout: 30000 });
    } catch {}
    await page.waitForFunction(() => typeof APP !== 'undefined' && APP.bundleLoaders && APP.controlPanel != null, {
        timeout: 30000,
    });
    await page.waitForTimeout(500);

    const surface = await page.evaluate(() => Object.keys(APP.bundleLoaders).sort());
    expect(surface).toEqual([
        'coastlinesGebco',
        'gebco',
        'geoTectonic',
        'iho',
        'ihoS111',
        'maloGSA',
        'maloSqualus',
        'medsea',
        'medseaCurrents',
        'medseaCurrents3mo',
        'medseaCurrentsHiRes',
        'medseaDaily',
        'medseaDailySalinity',
        'nasaBlueMarble',
        'tracking',
        'tropicalSignals',
        'usgsEarthquakes',
        'vggDem',
        'volume',
    ]);

    // Idempotency: calling vggDem twice must not double-register or throw.
    await page.evaluate(async () => {
        await APP.bundleLoaders.vggDem();
        await APP.bundleLoaders.vggDem();
    });
    const after = await page.evaluate(() => ({
        vgg: !!projectManager.vggDatasetId,
        rendererReady: !!APP.layers.get(projectManager.vggDatasetId)?.renderer?.metadata,
    }));
    expect(after.vgg).toBe(true);
    expect(after.rendererReady).toBe(true);
});

test('Examples → HYCOM uv3z currents (?example=hycom-uv3z): cascade pre-filled', async ({ page }) => {
    await page.goto(HYCOM_URL, { waitUntil: 'domcontentloaded' });

    // Recipe drives the panel post-init; wait for the parameter to be
    // selected, which is the last cascade-bound step before the static
    // extents/time writes.
    await page.waitForFunction(() => APP?.remoteDataPanel?._selectedParameter?.id === '__currents_uv__', {
        timeout: 60000,
    });

    const state = await page.evaluate(() => {
        const panel = APP.remoteDataPanel;
        return {
            adapter: panel._adapter?.name,
            customUrl: panel._customUrlInput?.value,
            selectedParam: panel._selectedParameter?.id,
            latMin: panel._extentValues?.lat?.min,
            latMax: panel._extentValues?.lat?.max,
            lonMin: panel._extentValues?.lon?.min,
            lonMax: panel._extentValues?.lon?.max,
            timeStart: panel._timeStart?.input?.value,
            timeEnd: panel._timeEnd?.input?.value,
        };
    });

    expect(state.adapter).toBe('OPeNDAP');
    expect(state.customUrl).toContain('GLBy0.08/expt_93.0/uv3z');
    expect(state.selectedParam).toBe('__currents_uv__');
    expect(state.latMin).toBe(30);
    expect(state.latMax).toBe(46);
    expect(state.lonMin).toBe(-6);
    expect(state.lonMax).toBe(36);
    expect(state.timeStart).toBe('2024-08-25');
    expect(state.timeEnd).toBe('2024-09-04');
});
