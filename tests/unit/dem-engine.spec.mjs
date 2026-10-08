/**
 * The shared DEM engine: every DEM renderer of a host decodes on one worker
 * pool, caches in one tile cache and draws from one GPU atlas; the last
 * renderer disposed frees them. In the shared atlas a tile one DEM shows is
 * never evicted by another DEM's uploads.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__dem-engine-harness.html`;
const IMPORTS = {
    three: '../../libs/three.js-master/build/three.module.min.js',
    'three/addons/': '../../libs/three.js-master/examples/jsm/',
};

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.goto(HARNESS_URL);
});

test('three DEMs share one worker pool, tile cache and atlas; the last one frees them', async ({ page }) => {
    const out = await page.evaluate(async () => {
        const THREE = await import('three');
        const { DEMEngine } = await import('../../src/rendering/renderers/DEMEngine.js');
        const { DEMTileRenderer } = await import('../../src/rendering/renderers/DEMTileRenderer.js');
        const { workerCount } = await import('../../src/utils/EngineConfig.js');
        const webgl = new THREE.WebGLRenderer();
        const engine = new DEMEngine();
        const dems = ['a', 'b', 'c'].map((name) => {
            const dem = new DEMTileRenderer(new THREE.Scene(), {
                folder: `dem-${name}`,
                planeSize: 256,
                planarSegments: 16,
                engine,
            });
            dem.init();
            dem.setGLContext(webgl.getContext(), webgl);
            return dem;
        });
        const [a, b, c] = dems;
        const shared = {
            pool: dems.every((d) => d.workerPool === engine.workerPool),
            workers: engine.workerPool.workers.length,
            expectedWorkers: workerCount(),
            cache: dems.every((d) => d.tileCache === engine.tileCache),
            atlas: !!engine.atlas && dems.every((d) => d._tileAtlas === engine.atlas),
            users: engine.users,
        };
        const pool = engine.workerPool;
        a.dispose();
        b.dispose();
        const afterTwo = { users: engine.users, poolAlive: !pool.isDisposed, atlas: !!engine.atlas };
        engine.tileCache.set('dem-c/0/0/0', { floatData: new Float32Array(4) });
        c.dispose();
        const afterAll = {
            users: engine.users,
            poolDisposed: pool.isDisposed,
            pool: engine.workerPool,
            atlas: engine.atlas,
            cached: engine.tileCache.size,
        };
        webgl.dispose();
        return { shared, afterTwo, afterAll };
    });
    expect(out.shared).toEqual({
        pool: true,
        workers: out.shared.expectedWorkers,
        expectedWorkers: out.shared.expectedWorkers,
        cache: true,
        atlas: true,
        users: 3,
    });
    expect(out.afterTwo).toEqual({ users: 1, poolAlive: true, atlas: true });
    expect(out.afterAll).toEqual({ users: 0, poolDisposed: true, pool: null, atlas: null, cached: 0 });
});

test('a shared atlas never evicts a tile another DEM shows', async ({ page }) => {
    const out = await page.evaluate(async () => {
        const THREE = await import('three');
        const { TileAtlas } = await import('../../src/rendering/TileAtlas.js');
        const webgl = new THREE.WebGLRenderer();
        const atlas = new TileAtlas(webgl, 256, 4); // 4 slots
        atlas.initGL();
        const tile = new Float32Array(256 * 256);
        const slot = {};
        for (const key of ['a', 'b', 'c', 'd']) slot[key] = atlas.upload(key, tile);
        const demA = {};
        const demB = {};
        atlas.pin(demA, [Int32Array.of(slot.a, -1), Int32Array.of(slot.b, -1)], 1); // a + its parent b
        atlas.pin(demB, [Int32Array.of(slot.c)], 1);
        const e = atlas.upload('e', tile); // only d is free to go
        atlas.pin(demB, [Int32Array.of(slot.c, e)], 2);
        const full = atlas.upload('f', tile); // everything is shown
        atlas.unpin(demA);
        const g = atlas.upload('g', tile); // a and b free again: a is older
        const result = {
            eTookD: e === slot.d,
            dGone: !atlas.has('d'),
            full,
            gTookA: g === slot.a,
            kept: ['b', 'c', 'e'].every((k) => atlas.has(k)),
        };
        atlas.dispose();
        webgl.dispose();
        return result;
    });
    expect(out).toEqual({ eTookD: true, dGone: true, full: -1, gTookA: true, kept: true });
});
