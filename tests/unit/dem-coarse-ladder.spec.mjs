/**
 * The coarser levels a large terrain fetch shows first (DEMTileRenderer._coarseLadder; Kaveh 2026-11-13: "start
 * with level 3, to render level 3 as a "welcoming" quick event, and continue to stream to level 5, displaying
 * progressively level 4 and eventually level 5"): from the first coarser level of at most 64 tiles, every level up
 * to the fetch's own, each without its cached or failed tiles, from the view's centre out, columns wrapping round
 * the world.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const IMPORT_MAP = JSON.stringify({ imports: { three: `${APP_BASE}/libs/three.js-master/build/three.module.min.js` } });

test.beforeEach(async ({ page }) => {
    // Three.js by name, as the app's import map gives it
    await page.route('**/tests/unit/harness.html', async (route) => {
        const response = await route.fetch();
        const body = (await response.text()).replace(
            '</head>',
            `<script type="importmap">${IMPORT_MAP}</script>\n</head>`
        );
        await route.fulfill({ body, headers: response.headers() });
    });
    await page.goto(`${APP_BASE}/tests/unit/harness.html`);
    await page.evaluate(
        async ({ base }) => {
            const { DEMTileRenderer } = await import(`${base}/src/rendering/renderers/DEMTileRenderer.js`);
            /** Keys of a block of tiles at one level */
            window.block = (z, x0, x1, y0, y1) => {
                const tiles = [];
                for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) tiles.push({ key: `dem/${z}/${x}/${y}` });
                return tiles;
            };
            /** The ladder of a fetch: [{zoom, keys}], with these tiles cached and failed */
            window.ladder = (tiles, zoom, centre, cached = [], failed = []) =>
                DEMTileRenderer.prototype._coarseLadder
                    .call(
                        {
                            options: { folder: 'dem' },
                            tileCache: new Set(cached),
                            _failedTiles: new Set(failed),
                            _tileUrl: (z, x, y) => `dem/${z}/${x}/${y}.bin`,
                        },
                        tiles,
                        zoom,
                        centre
                    )
                    .map((step) => ({ zoom: step.zoom, keys: step.list.map((t) => t.key) }));
        },
        { base: APP_BASE }
    );
});

/** Column and row of a key */
const xy = (key) => key.split('/').slice(-2).map(Number);

test('the world at level 5: level 3, then level 4, each tile once, the centre first', async ({ page }) => {
    const steps = await page.evaluate(() => window.ladder(window.block(5, 0, 31, 0, 15), 5, { x: 16, y: 8 }));
    expect(steps.map((s) => s.zoom)).toEqual([3, 4]);
    expect(steps.map((s) => s.keys.length)).toEqual([32, 128]);
    for (const step of steps) expect(new Set(step.keys).size).toBe(step.keys.length);
    // The four tiles round the centre first: level 3's centre is (4, 2), level 4's (8, 4)
    const [l3, l4] = steps;
    for (const key of l3.keys.slice(0, 4))
        expect(xy(key).map((v, i) => Math.abs(v + 0.5 - [4, 2][i]))).toEqual([0.5, 0.5]);
    for (const key of l4.keys.slice(0, 4))
        expect(xy(key).map((v, i) => Math.abs(v + 0.5 - [8, 4][i]))).toEqual([0.5, 0.5]);
    // Never nearer after farther
    const dist = (key) => Math.hypot(xy(key)[0] + 0.5 - 8, xy(key)[1] + 0.5 - 4);
    const d = l4.keys.map(dist);
    expect(d.every((v, i) => i === 0 || v >= d[i - 1])).toBe(true);
});

test('cached and failed tiles are left out; a level all cached stays, empty, shown at once by the render', async ({
    page,
}) => {
    const steps = await page.evaluate(() => {
        const level3 = window.block(3, 0, 7, 0, 3).map((t) => t.key);
        return window.ladder(window.block(5, 0, 31, 0, 15), 5, { x: 16, y: 8 }, level3, ['dem/4/0/0']);
    });
    expect(steps.map((s) => [s.zoom, s.keys.length])).toEqual([
        [3, 0],
        [4, 127],
    ]);
    expect(steps[1].keys).not.toContain('dem/4/0/0');
});

test('a fetch whose next level up is small enough: that level alone', async ({ page }) => {
    // 10 × 10 tiles at level 7: 25 at level 6
    const steps = await page.evaluate(() => window.ladder(window.block(7, 40, 49, 30, 39), 7, { x: 45, y: 35 }));
    expect(steps.map((s) => [s.zoom, s.keys.length])).toEqual([[6, 25]]);
});

test('columns wrap round the world: a view across the date line sharpens there first', async ({ page }) => {
    // Level 5, columns 28-31 and 0-3, its centre on the date line (column 32 = 0)
    const steps = await page.evaluate(() =>
        window.ladder([...window.block(5, 28, 31, 6, 9), ...window.block(5, 0, 3, 6, 9)], 5, { x: 32, y: 8 })
    );
    expect(steps.map((s) => [s.zoom, s.keys.length])).toEqual([[4, 8]]);
    const columns = steps[0].keys.map((key) => xy(key)[0]);
    // Level 4: columns 15 and 0 meet at the line, 14 and 1 are a column farther
    expect(new Set(columns.slice(0, 4))).toEqual(new Set([15, 0]));
    expect(new Set(columns.slice(4))).toEqual(new Set([14, 1]));
});
