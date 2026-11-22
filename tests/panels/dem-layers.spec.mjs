/**
 * DEM layers (D2): every DEM dataset has its own layer on one shared engine
 * (one worker pool, tile cache and GPU atlas). Three DEMs: each one's eye
 * and controls reach only itself, a hidden one fetches no tiles, removing
 * one frees it, and removing the last frees the engine.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { installBundledIds } from '../helpers/bundled.mjs';
import { DEM_DATASETS, DEM_HOST, routeDems } from '../helpers/dem-fixtures.mjs';
import { usePlaneWindow } from '../helpers/app-helpers.mjs';

test.setTimeout(180000);

const POLL = { timeout: 60000 };

test('three DEMs share one engine and stay independent', async ({ page }) => {
    let tiles = 0;
    page.on('request', (r) => {
        if (r.url().startsWith(DEM_HOST) && r.url().endsWith('.bin')) tiles++;
    });
    await routeDems(page);
    await installBundledIds(page);
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    // The plane's one-level window under test: each DEM's own plane mesh (the plane's default is the Quadtree from 2026-11-22)
    await usePlaneWindow(page);
    await page.waitForFunction(() => typeof APP !== 'undefined' && !!APP.bundles && !!APP.terrainDem?.(), null, {
        timeout: 60000,
    });
    await page.evaluate(() => APP.bundles.step('vggDem'));

    // A third DEM, hidden at first
    const third = await page.evaluate(async (options) => {
        const { Dataset } = await import('./src/project/Dataset.js');
        const ds = new Dataset({
            ...structuredClone(options),
            visualization: { ...options.visualization, visible: false },
        });
        APP.layers.create(ds);
        projectManager.addDataset(ds);
        return ds.id;
    }, DEM_DATASETS.dem.a);
    const ids = await page.evaluate((third) => [bundledId('gebco'), bundledId('vgg'), third], third);
    const drawn = (id) => page.evaluate((id) => !!APP.layers.get(id)?.root.visible, id);
    await expect.poll(() => drawn(ids[0]), POLL).toBe(true);
    await expect.poll(() => drawn(ids[1]), POLL).toBe(true);
    await expect.poll(() => page.evaluate((id) => !!APP.layers.get(id)?.renderer.metadata, third), POLL).toBe(true);

    // One engine behind the three layers
    const shared = await page.evaluate((ids) => {
        const e = APP.demEngine;
        const dems = ids.map((id) => APP.layers.get(id).renderer);
        return {
            users: e.users,
            pool: dems.every((d) => d.workerPool === e.workerPool),
            cache: dems.every((d) => d.tileCache === e.tileCache),
            atlas: dems.filter((d) => d._tileAtlas).every((d) => d._tileAtlas === e.atlas),
        };
    }, ids);
    expect(shared).toEqual({ users: 3, pool: true, cache: true, atlas: true });

    // Hidden: no tiles fetched; shown: drawn
    await page.waitForTimeout(2000);
    expect(tiles).toBe(0);
    await page.evaluate((id) => projectManager.getDataset(id).setVisible(true), third);
    await expect.poll(() => drawn(third), POLL).toBe(true);
    expect(tiles).toBeGreaterThan(0);

    // Its controls and eye reach only itself
    const state = await page.evaluate(
        async ([ids, third]) => {
            const { createBridgeForDataset } = await import('./src/ui/bridges/ControlBridges.js');
            createBridgeForDataset(APP, projectManager.getDataset(third)).applyValue('opacity', 0.3);
            projectManager.getDataset(third).setVisible(false);
            return ids.map((id) => {
                const r = APP.layers.get(id).renderer;
                return { opacity: r.settings.opacity, shown: r.planeMesh.visible };
            });
        },
        [ids, third]
    );
    expect(state).toEqual([
        { opacity: 1, shown: true },
        { opacity: 1, shown: true },
        { opacity: 0.3, shown: false },
    ]);

    // Removal frees the layer; the others keep drawing
    const afterRemove = await page.evaluate(
        ([ids, third]) => {
            const root = APP.layers.get(third).root;
            projectManager.removeDataset(third);
            return {
                layer: APP.layers.has(third),
                inScene: !!root.parent,
                users: APP.demEngine.users,
                others: ids.slice(0, 2).map((id) => APP.layers.get(id).renderer.planeMesh.visible),
            };
        },
        [ids, third]
    );
    expect(afterRemove).toEqual({ layer: false, inScene: false, users: 2, others: [true, true] });

    // The last DEM removed frees the workers, the tile cache and the atlas
    const freed = await page.evaluate((ids) => {
        for (const id of ids.slice(0, 2)) projectManager.removeDataset(id);
        const e = APP.demEngine;
        return { users: e.users, pool: e.workerPool, atlas: e.atlas, cached: e.tileCache.size };
    }, ids);
    expect(freed).toEqual({ users: 0, pool: null, atlas: null, cached: 0 });
});
