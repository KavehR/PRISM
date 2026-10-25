/**
 * A fork carries no heavy data: an install without the data home's check
 * file reads the heavy paths data/home.json names from the data home, and
 * everything else (settings, bundles, metadata) from itself. Here the data
 * home is this machine under another address (127.0.0.1), so the browser
 * checks the cross-origin header (data/.htaccess) for real.
 */
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { installBundledIds } from '../helpers/bundled.mjs';

const HOME = JSON.parse(fs.readFileSync(new URL('../../data/home.json', import.meta.url)));
const HOME_ROOT = `http://127.0.0.1${APP_BASE}/`;
const OWN_ROOT = `http://localhost${APP_BASE}/`;

test.setTimeout(240000);

/** The page's requests for heavy paths: {url, home, ok, error}; and its CORS refusals. */
function watch(page) {
    const heavy = [];
    const cors = [];
    const isHeavy = (url) => HOME.paths.some((p) => url.startsWith(HOME_ROOT + p) || url.startsWith(OWN_ROOT + p));
    page.on('response', (res) => {
        if (isHeavy(res.url())) heavy.push({ url: res.url(), home: res.url().startsWith(HOME_ROOT), ok: res.ok() });
    });
    page.on('requestfailed', (req) => {
        const error = req.failure()?.errorText;
        // Tiles a moving view no longer needs are cancelled
        if (isHeavy(req.url()) && error !== 'net::ERR_ABORTED') heavy.push({ url: req.url(), error });
    });
    page.on('console', (msg) => {
        if (msg.type() === 'error' && /CORS/i.test(msg.text())) cors.push(msg.text());
    });
    return { heavy, cors };
}

/** Boot as a fork: no check file here, the data home at 127.0.0.1. */
async function bootFork(page) {
    await page.route(`${OWN_ROOT}data/home.json`, (route) =>
        route.fulfill({ json: { ...HOME, url: HOME_ROOT, check: 'data/no-heavy-data-here.bin' } })
    );
    await installBundledIds(page);
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () => typeof APP !== 'undefined' && APP.datasetEventRouter != null && !document.querySelector('.prism-splash'),
        null,
        { timeout: 60000 }
    );
}

/** Whether a heavy path was read from the data home, answered. */
const fromHome = (heavy, path) => heavy.some((h) => h.home && h.ok && h.url.startsWith(HOME_ROOT + path));

test('the opening screen reads GEBCO and the coastlines from the data home', async ({ page }) => {
    const { heavy, cors } = watch(page);
    const own = [];
    page.on('response', (res) => res.url().startsWith(OWN_ROOT + 'data/') && own.push(res.url()));
    await bootFork(page);
    await expect
        .poll(() => page.evaluate(() => !!APP.layers.get(bundledId('gebco'))?.root.visible), { timeout: 90000 })
        .toBe(true);
    // HD coastlines: their tiles once the view is narrow enough
    await page.evaluate(() => {
        projectManager.getDataset(bundledId('coastlinesHD')).setVisible(true);
        APP.viewportManager.setViewportFromGeo(3, 9, 40, 44);
        APP.viewportManager.onViewportChanged?.();
    });
    await expect.poll(() => fromHome(heavy, 'data/CoastlinesHD/'), { timeout: 60000 }).toBe(true);

    expect(fromHome(heavy, 'data/GEBCO_2024_tile_lz4/')).toBe(true);
    expect(fromHome(heavy, 'data/coastlines.json')).toBe(true);
    // Light files from the install itself: the boot manifest, bundles, the DEM's metadata
    expect(own).toEqual(
        expect.arrayContaining([
            `${OWN_ROOT}data/autoload.json`,
            `${OWN_ROOT}data/bundles/gebco.json`,
            `${OWN_ROOT}data/GEBCO_2024_metadata.json`,
        ])
    );
    // None from this install, none refused (a 404 is an answer: open-sea coastline tiles do not exist)
    expect(heavy.filter((h) => !h.home || h.error)).toEqual([]);
    expect(cors).toEqual([]);
});

test('each heavy family of the examples loads from the data home', async ({ page }) => {
    const { heavy, cors } = watch(page);
    await bootFork(page);
    const added = await page.evaluate(async () => {
        const count = async (key, only) => (await APP.bundles.load(key, { only })).length;
        return {
            uup07: await count('uup07'),
            yelkouan: await count('yelkouan'),
            iho: await count('iho', (e) => e.name === 'S-102 Bathymetry'),
            tropicalSignals: await count(
                'tropicalSignals',
                (e) => e.source?.dataSource?.jsonFile === 'la_spezia_wc.json'
            ),
            // Its frames are read by byte ranges
            medseaDaily: await count('medseaDaily'),
            mascle: await count('mascle', (e) => e.id === 'mascle-ta-failles-normales'),
            maloGSA: await count('maloGSA'),
        };
    });
    expect(added).toEqual({ uup07: 1, yelkouan: 1, iho: 1, tropicalSignals: 1, medseaDaily: 1, mascle: 1, maloGSA: 1 });
    // VGG shown: its tiles
    await page.evaluate(() => APP.bundles.step('vggDem'));
    await expect
        .poll(() => page.evaluate(() => !!APP.layers.get(bundledId('vgg'))?.root.visible), { timeout: 90000 })
        .toBe(true);

    for (const path of [
        'data/sat_world.bin',
        'data/all-datasets-yelkouans_latest.csv',
        'data/IHO/',
        'data/TS/',
        'data/MEDSEA/',
        'data/Mascle/',
        'data/Malo_Rio/',
        'data/vgg_smooth_Oct16_tile_lz4/',
    ]) {
        expect(fromHome(heavy, path), path).toBe(true);
    }
    expect(heavy.filter((h) => !h.home || h.error)).toEqual([]);
    expect(cors).toEqual([]);
});
