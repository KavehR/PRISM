/**
 * Terrain height reads on the atlas path (DEMTileRenderer.sampleAtMosaic, Kaveh 2026-11-13 "Fast tile reads"):
 * the tiles it finds are remembered by number until the tile cache changes (LRUCache version), so a read builds
 * no text key and leaves the cache's order alone (the currents' smoke asks about a million a second). The heights
 * and levels are the ones asking the cache by name gives; a tile that arrives after a miss, heights dropped in
 * place (the CPU tile budget) and an evicted tile are seen at the next read.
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
            const { LRUCache } = await import(`${base}/src/data/cache/LRUCache.js`);
            const TS = 256;
            window.TS = TS;
            window.LRUCache = LRUCache;
            /** A tile whose every height is its own number: level × 1000 + row × 10 + column */
            window.tile = (z, x, y) => ({ floatData: new Float32Array(TS * TS).fill(z * 1000 + y * 10 + x) });
            /** A renderer stand-in at level 2 reading through `cache`: [height or null, level read] */
            window.reader = (cache) => ({
                tileSize: TS,
                zoom: 2,
                _wrapLatitude: false,
                options: { folder: 'dem' },
                tileCache: cache,
                tileKey: DEMTileRenderer.prototype.tileKey,
                read(mx, my) {
                    const out = { level: -1 };
                    const v = DEMTileRenderer.prototype.sampleAtMosaic.call(this, mx, my, out);
                    return [Number.isNaN(v) ? null : v, out.level];
                },
            });
        },
        { base: APP_BASE }
    );
});

test('the heights and levels asking the cache by name gives; the cache keeps its order', async ({ page }) => {
    const r = await page.evaluate(() => {
        const { LRUCache, tile, reader, TS } = window;
        const cache = new LRUCache(1000);
        // Levels 0 and 1 whole, level 2 half: its parents answer the rest
        cache.set('dem/0/0/0', tile(0, 0, 0));
        for (let x = 0; x < 2; x++) for (let y = 0; y < 2; y++) cache.set(`dem/1/${x}/${y}`, tile(1, x, y));
        for (let x = 0; x < 4; x += 2) for (let y = 0; y < 4; y++) cache.set(`dem/2/${x}/${y}`, tile(2, x, y));
        const order = cache.keys().join();
        const remembered = reader(cache);
        // A cache without a version is asked by name, as before
        const byName = reader({ get: (key) => cache.peek(key) });
        let same = 0;
        let differ = 0;
        for (let i = 0; i < 5000; i++) {
            // Over the level's mosaic and a tenth beyond each edge (no tile there)
            const mx = (Math.random() * 1.2 - 0.1) * 4 * TS;
            const my = (Math.random() * 1.2 - 0.1) * 4 * TS;
            const a = remembered.read(mx, my);
            const b = byName.read(mx, my);
            if (a[0] === b[0] && a[1] === b[1]) same++;
            else differ++;
        }
        return {
            same,
            differ,
            fromMemo: remembered._sampleMemo?.version === cache.version,
            orderKept: cache.keys().join() === order,
        };
    });
    expect(r).toEqual({ same: 5000, differ: 0, fromMemo: true, orderKept: true });
});

test('a tile that arrives after a miss, heights dropped in place and an evicted tile: seen at the next read', async ({
    page,
}) => {
    const r = await page.evaluate(() => {
        const { LRUCache, tile, reader, TS } = window;
        // Three tiles at most; an evicted tile's heights dropped, as in the renderer's own cache
        const cache = new LRUCache(3, {
            onEvict: (key, value) => {
                value.floatData = null;
            },
        });
        cache.set('dem/1/0/0', tile(1, 0, 0));
        const dem = reader(cache);
        // A point in level 2's tile (0, 0), under level 1's (0, 0)
        const at = [10, 10];
        const parentOnly = dem.read(...at);
        cache.set('dem/2/0/0', tile(2, 0, 0));
        const arrived = dem.read(...at);
        // The CPU tile budget drops a tile's heights without removing it (_enforceTileBudget)
        cache.peek('dem/2/0/0').floatData = null;
        const dropped = dem.read(...at);
        cache.set('dem/2/0/0', tile(2, 0, 0));
        const back = dem.read(...at);
        // Three more tiles: level 1's, then level 2's (0, 0) evicted
        cache.set('dem/2/1/0', tile(2, 1, 0));
        cache.set('dem/2/2/0', tile(2, 2, 0));
        cache.set('dem/2/3/0', tile(2, 3, 0));
        const evicted = dem.read(...at);
        const neighbour = dem.read(TS + 10, 10);
        return { parentOnly, arrived, dropped, back, evicted, neighbour };
    });
    expect(r).toEqual({
        parentOnly: [1000, 1],
        arrived: [2000, 2],
        dropped: [1000, 1],
        back: [2000, 2],
        evicted: [null, -1],
        neighbour: [2001, 2],
    });
});
