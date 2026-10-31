/**
 * The HD coastlines ask only for the tiles that exist: a square without
 * coastline has none, and their folder's index.json lists those that do
 * (tools/coastline_json_to_bin.cjs). A view over the Ionian Sea, mostly open
 * sea, draws its coasts without a tile answered 404 or a console error.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { filterKnownErrors } from '../helpers/known-errors.mjs';

const TILES = 'data/CoastlinesHD/tiles/';

test('a tile the index does not list is not asked for; a listed one is read once, as .bin', async ({
    prismPage: page,
}) => {
    const r = await page.evaluate(async (dir) => {
        const tiles = APP.layers.get(bundledId('coastlinesHD')).renderer;
        const index = await tiles._tileIndex();
        // At the closest zoom: the first square with coastline and the first without, as the index says
        const listed = [...index].find((key) => key.startsWith('9/'));
        let missing = null;
        for (let x = 0; x < 512 && !missing; x++) {
            for (let y = 0; y < 256 && !missing; y++) if (!index.has(`9/${x}/${y}`)) missing = `9/${x}/${y}`;
        }
        const asked = [];
        const realFetch = window.fetch;
        window.fetch = (url, opts) => {
            if (String(url).includes(dir)) asked.push(String(url).split(dir)[1]);
            return realFetch(url, opts);
        };
        try {
            await tiles._fetchTile(missing);
            await tiles._fetchTile(listed);
            await tiles._fetchTile(listed);
        } finally {
            window.fetch = realFetch;
        }
        const lines = (key) => tiles._tileCache.get(key).lines.length;
        return { size: index.size, asked, listed, lines: [lines(missing), lines(listed) > 0] };
    }, TILES);
    expect(r.size).toBeGreaterThan(18000);
    expect(r.asked).toEqual([`${r.listed}.bin`]);
    expect(r.lines).toEqual([0, true]);
});

test('a view over the Ionian Sea draws its coasts, no tile answered 404, no console error', async ({
    prismPage: page,
}) => {
    const notFound = [];
    page.on('response', (res) => res.url().includes(TILES) && res.status() === 404 && notFound.push(res.url()));
    await page.evaluate(() => {
        projectManager.getDataset(bundledId('coastlinesHD')).setVisible(true);
        APP.viewportManager.setViewportFromGeo(14, 20, 34, 38);
        APP.viewportManager.onViewportChanged?.();
    });
    // Every tile in view read; Malta, Sicily and Calabria drawn
    await expect
        .poll(
            () =>
                page.evaluate(() => {
                    const tiles = APP.layers.get(bundledId('coastlinesHD')).renderer;
                    const reading = [...tiles._tileCache.values()].some((t) => t.fetching);
                    const points = tiles.groupPlanar.children.reduce(
                        (n, o) => n + (o.geometry?.attributes?.position?.count ?? 0),
                        0
                    );
                    return !reading && points > 0 ? tiles._currentZoom : null;
                }),
            { timeout: 30000 }
        )
        .toBeGreaterThanOrEqual(7);
    expect(notFound).toEqual([]);
    expect(filterKnownErrors(page._prismConsoleErrors)).toEqual([]);
});
