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
 *      A link whose example cannot run says so in a dialog.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { installBundledIds } from '../helpers/bundled.mjs';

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

    await installBundledIds(page);
    try {
        await page.goto(MINIMAL_URL, { waitUntil: 'networkidle', timeout: 30000 });
    } catch {
        // networkidle may not settle while DEM tiles stream — that's OK
    }
    await page.waitForFunction(
        () =>
            typeof APP !== 'undefined' &&
            APP.controlPanel != null &&
            bundledId('gebco') != null &&
            typeof APP.handleExampleLoad === 'function',
        { timeout: 30000 }
    );
    await page.waitForTimeout(500);

    const before = await page.evaluate(() => ({
        vgg: !!bundledId('vgg'),
        tracking: !!bundledId('yelkouan'),
        bundles: typeof APP.bundles?.step === 'function',
    }));
    expect(before.vgg).toBe(false);
    expect(before.tracking).toBe(false);
    expect(before.bundles).toBe(true);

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
        await page.waitForFunction(() => !!bundledId('vgg') && !!bundledId('yelkouan'), {
            timeout: 60000,
        });
    } catch (err) {
        const state = await page.evaluate(() => ({
            vgg: !!bundledId('vgg'),
            tracking: !!bundledId('yelkouan'),
            running: !!APP._exampleRunning,
            progress: APP._exampleProgress,
            handleExists: typeof APP.handleExampleLoad === 'function',
            vggMetadata: !!APP.layers.get(bundledId('vgg'))?.renderer?.metadata,
            trackingRenderer: !!APP.trackingRenderer,
        }));
        console.error('Diag:', JSON.stringify(state, null, 2));
        console.error('Console log (last 40):');
        for (const line of consoleLog.slice(-40)) console.error('  ' + line);
        throw err;
    }

    const after = await page.evaluate(() => ({
        vgg: !!bundledId('vgg'),
        tracking: !!bundledId('yelkouan'),
        volume: !!bundledId('uup07'), // already loaded in minimal
    }));
    expect(after).toEqual({ vgg: true, tracking: true, volume: true });
});

test('Examples: every bundle step names bundle files; vggDem idempotent', async ({ page }) => {
    // Older files' and the examples' step names keep loading (H02): each
    // names bundle files the loader reads.
    test.setTimeout(180000);

    await installBundledIds(page);
    try {
        await page.goto(MINIMAL_URL, { waitUntil: 'networkidle', timeout: 30000 });
    } catch {}
    await page.waitForFunction(() => typeof APP !== 'undefined' && APP.bundles && APP.controlPanel != null, {
        timeout: 30000,
    });
    await page.waitForTimeout(500);

    const steps = [
        'coastlinesGebco',
        'gebco',
        'geoTectonic',
        'geotraces',
        'iho',
        'ihoS111',
        'maloGSA',
        'medsea',
        'medseaCurrents',
        'medseaCurrents3mo',
        'medseaCurrentsHiRes',
        'medseaDaily',
        'medseaDailySalinity',
        'names',
        'nasaBlueMarble',
        'tracking',
        'tropicalSignals',
        'tsunami',
        'usgsEarthquakes',
        'vggDem',
        'volume',
    ];
    const read = await page.evaluate(async (names) => {
        const { OLDER_STEPS } = await import('./src/app/Bundles.js');
        const out = {};
        for (const name of names) {
            const { bundles } = OLDER_STEPS[name] || { bundles: [name] };
            out[name] = [];
            for (const key of bundles) out[name].push((await APP.bundles.read(key)).entries.length > 0);
        }
        return { out, legacy: 'bundleLoaders' in APP };
    }, steps);
    expect(read.legacy).toBe(false);
    for (const name of steps) expect(read.out[name], name).not.toContain(false);

    // Idempotency: calling vggDem twice must not double-register or throw.
    await page.evaluate(async () => {
        await APP.bundles.step('vggDem');
        await APP.bundles.step('vggDem');
    });
    const after = await page.evaluate(() => ({
        vgg: projectManager.getAllDatasets().filter((d) => d.id === bundledId('vgg')).length,
        vggCount: projectManager.getAllDatasets().filter((d) => d.name === 'SWOT - VGGA 2025').length,
        rendererReady: !!APP.layers.get(bundledId('vgg'))?.renderer?.metadata,
    }));
    expect(after).toEqual({ vgg: 1, vggCount: 1, rendererReady: true });
});

test('Examples → HYCOM uv3z currents (?example=hycom-uv3z): cascade pre-filled', async ({ page }) => {
    // 9 s alone; the cascade reads the live HYCOM server through the proxy,
    // and under load the boot alone can take a minute.
    test.setTimeout(180000);
    await page.goto(HYCOM_URL, { waitUntil: 'domcontentloaded' });

    // Recipe drives the panel post-init; wait for the parameter to be
    // selected, which is the last cascade-bound step before the static
    // extents/time writes.
    await page.waitForFunction(() => APP?.remoteDataPanel?._selectedParameter?.id === '__currents_uv__', {
        timeout: 150000,
    });

    const state = await page.evaluate(() => {
        const panel = APP.remoteDataPanel;
        return {
            adapter: panel._adapter?.name,
            customUrl: panel._customUrlInput?.value,
            selectedParam: panel._selectedParameter?.id,
            label: panel._importBtn?.textContent,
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
    expect(state.label).toBe('Stream Currents');
    expect(state.latMin).toBe(30);
    expect(state.latMax).toBe(46);
    expect(state.lonMin).toBe(-6);
    expect(state.lonMax).toBe(36);
    expect(state.timeStart).toBe('2024-08-25');
    expect(state.timeEnd).toBe('2024-09-04');
});

test('a ?example= link that cannot run says why in a dialog', async ({ page }) => {
    test.setTimeout(120000);
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await page.goto(`${APP_BASE}/prism-app.html?example=__no-such-example__`, { waitUntil: 'domcontentloaded' });

    const dialog = page.locator('.prism-dialog-content.error');
    await expect(dialog).toBeVisible({ timeout: 90000 });
    await expect(dialog.locator('.prism-dialog-title')).toHaveText('Example Failed');
    await expect(dialog).toContainText('__no-such-example__');
    await expect(dialog.locator('.prism-dialog-btn')).toHaveText(['OK']);
    expect(errors).toEqual([]);
});
