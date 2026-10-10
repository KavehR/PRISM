/**
 * One loader adds the data shipped with PRISM (H02): each dataset of a
 * bundle file is restored from its entry once its layer has read its data,
 * nothing is added twice, older step names show what they added, and a
 * bundle that loads nothing says so (partial failures only warn).
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { installBundledIds } from '../helpers/bundled.mjs';

test.setTimeout(180000);

/** A station entry (TS module) read from its file. */
const station = (jsonFile) => ({
    type: 'ts-water-column',
    source: { dataSource: { type: 'ts-station', jsonFile, basePath: 'data/TS/converted/' } },
    state: { visible: false },
});
const FAKE = {
    'test-missing': { format: 'prism-bundle/v1', label: 'Test missing', entries: [station('no_such_wc.json')] },
    'test-partial': {
        format: 'prism-bundle/v1',
        label: 'Test partial',
        entries: [station('la_spezia_wc.json'), station('no_such_wc.json')],
    },
};

test.beforeEach(async ({ page }) => {
    await page.route('**/data/bundles/test-*.json', (route) => {
        const [, key] = /(test-[a-z]+)\.json/.exec(route.request().url());
        route.fulfill({ contentType: 'application/json', body: JSON.stringify(FAKE[key]) });
    });
    await installBundledIds(page);
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () => typeof APP !== 'undefined' && APP.datasetEventRouter != null && !document.querySelector('.prism-splash'),
        null,
        { timeout: 60000 }
    );
});

test('a bundle loads as its file says, once', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { saveEntry } = await import('./src/project/DatasetEntries.js');
        const file = async (key) => (await APP.bundles.read(key)).entries[0];
        const uu = await APP.bundles.load('uup07');
        const again = await APP.bundles.load('uup07');
        const daily = await APP.bundles.load('medseaDaily');
        // An older step: the tracks it adds show
        await APP.bundles.step('tracking');
        await APP.bundles.step('tracking');
        const tracks = projectManager.getAllDatasets().filter((d) => d.name === 'Yelkouan Tracking');
        return {
            legacy: ['bundleLoaders', 'autoLoaders'].filter((k) => k in APP),
            added: [uu.length, again.length, daily.length],
            uu: { saved: saveEntry(uu[0]), file: await file('uup07') },
            daily: {
                saved: saveEntry(daily[0]),
                file: await file('medseaDaily'),
                timed: typeof APP.layers.get(daily[0].id).setProgress === 'function',
            },
            tracks: { count: tracks.length, visible: tracks[0]?.visualization.visible, file: await file('yelkouan') },
        };
    });
    expect(r.legacy).toEqual([]);
    expect(r.added).toEqual([1, 0, 1]);
    // What the file says, the dataset holds
    for (const { saved, file } of [r.uu, r.daily]) {
        expect(saved.name).toBe(file.name);
        expect(saved.source).toMatchObject(file.source);
        expect(saved.state).toMatchObject(file.state);
    }
    // What the data holds, its layer read
    expect(r.daily.saved.source.dataMetadata).toMatchObject({ unit: 'degC', dimensions: { x: 256, y: 96, z: 32 } });
    expect(r.daily.timed).toBe(true);
    expect(r.tracks).toMatchObject({ count: 1, visible: true, file: { state: { visible: false } } });
});

test('a bundle that loads nothing says so; partial failures only warn', async ({ page }) => {
    const none = await page.evaluate(async () => (await APP.bundles.load('test-missing')).length);
    expect(none).toBe(0);
    const dialog = page.locator('.prism-dialog-overlay');
    await expect(dialog.locator('.prism-dialog-title')).toHaveText('Data Not Loaded');
    await expect(dialog.locator('.prism-dialog-message')).toContainText('Test missing');
    await dialog.getByRole('button', { name: 'Skip' }).click();
    await expect(dialog).toHaveCount(0);

    const partial = await page.evaluate(async () => (await APP.bundles.load('test-partial')).map((d) => d.name));
    expect(partial).toEqual(['La Spezia Water Column']);
    await expect(dialog).toHaveCount(0);
});
