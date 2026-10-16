/**
 * The reference terrain (src/layers/Terrain.js): the first elevation DEM
 * holds the role, a DEM of other values never does, a pick moves it and a
 * removal hands it back; elevationAt answers the holder's signed metres. A
 * draped WMS overlay paints on whichever DEM holds the role.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { DEM_DATASETS, DEM_GRAVITY, routeDems } from '../helpers/dem-fixtures.mjs';
import { OGC_DATASETS, routeOgc } from '../helpers/ogc-fixtures.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__terrain-harness.html`;
const IMPORTS = {
    three: '../../libs/three.js-master/build/three.module.min.js',
    'three/addons/': '../../libs/three.js-master/examples/jsm/',
    fflate: '../../node_modules/fflate/esm/browser.js',
    xlsx: '../../node_modules/xlsx/xlsx.mjs',
};

test.describe.configure({ timeout: 180000 });

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await routeDems(page);
    await routeOgc(page);
    await page.goto(HARNESS_URL);
    // Helpers for the page: a list on the conformance harness, DEMs read and drawn
    await page.evaluate(async () => {
        const { Dataset } = await import('../../src/project/Dataset.js');
        const { LayerList } = await import('../../src/layers/LayerList.js');
        const conf = await import('../helpers/layer-conformance.mjs');
        const list = new LayerList(conf.createHarness().host);
        const until = async (ok, ms = 60000) => {
            const t0 = performance.now();
            while (!ok() && performance.now() - t0 < ms) await new Promise((r) => setTimeout(r, 100));
            return ok();
        };
        window.T = {
            Dataset,
            list,
            until,
            add: async (options) => {
                const layer = list.create(new Dataset(structuredClone(options)));
                await layer.ready;
                return layer;
            },
            drawn: (layer) => until(() => layer.renderer._renderedZoom != null),
        };
    });
});

test('the first elevation DEM holds the role; a DEM of other values never does', async ({ page }) => {
    const r = await page.evaluate(
        async ({ gravity, high, deep }) => {
            const { list, add, drawn } = window.T;
            const terrain = list.terrain;
            const holders = [];
            const tiles = [];
            terrain.onChange((what) => (what === 'holder' ? holders : tiles).push(terrain.datasetId));
            const out = { empty: terrain.datasetId, emptyAt: terrain.elevationAt(10, 10) };

            const g = await add(gravity);
            out.gravityDrawn = await drawn(g);
            out.afterGravity = terrain.datasetId;

            const a = await add(high);
            out.highDrawn = await drawn(a);
            out.high = terrain.elevationAt(10, 10);

            const b = await add(deep);
            out.firstStays = terrain.datasetId === a.dataset.id;
            out.pickGravity = terrain.use(g.dataset.id);
            out.pickDeep = terrain.use(b.dataset.id);
            out.deepDrawn = await drawn(b);
            out.deep = terrain.elevationAt(10, 10);

            list.remove(b.dataset.id);
            out.afterRemove = terrain.datasetId === a.dataset.id;
            const names = { [g.dataset.id]: 'g', [a.dataset.id]: 'a', [b.dataset.id]: 'b' };
            list.clear();
            out.afterClear = terrain.datasetId;
            out.holders = holders.map((id) => names[id] ?? id);
            out.tilesFromGravity = tiles.some((id) => names[id] === 'g');
            return out;
        },
        { gravity: DEM_GRAVITY, high: DEM_DATASETS.dem.a, deep: DEM_DATASETS.dem.b }
    );
    expect(r.empty).toBeNull();
    expect(r.emptyAt).toBeNaN();
    expect(r.gravityDrawn).toBe(true);
    expect(r.afterGravity).toBeNull();
    expect(r.highDrawn).toBe(true);
    expect(r.high).toBeCloseTo(2000, 3);
    expect(r.firstStays).toBe(true);
    expect(r.pickGravity).toBe(false);
    expect(r.pickDeep).toBe(true);
    expect(r.deepDrawn).toBe(true);
    expect(r.deep).toBeCloseTo(-2000, 3);
    expect(r.afterRemove).toBe(true);
    expect(r.afterClear).toBeNull();
    expect(r.holders).toEqual(['a', 'b', 'a', null]);
    expect(r.tilesFromGravity).toBe(false);
});

test('a WMS overlay asks for a frame when its tiles land', async ({ page }) => {
    const asked = await page.evaluate(async (wms) => {
        const { list, until, Dataset } = window.T;
        const frames = [];
        list.host.requestRender = (n) => frames.push(n);
        list.create(new Dataset(wms));
        const ok = await until(() => frames.length > 0, 30000);
        list.clear();
        return ok;
    }, OGC_DATASETS.wms.b);
    expect(asked).toBe(true);
});

test('a draped WMS overlay paints on the DEM holding the role', async ({ page }) => {
    const wms = structuredClone(OGC_DATASETS.wms.b);
    wms.wmsMetadata.drapeOnTerrain = true;
    const r = await page.evaluate(
        async ({ high, deep, wms }) => {
            const { list, add, drawn, until, Dataset } = window.T;
            const overlay = (layer) => layer.renderer.planeMaterial?.uniforms?.overlayTexture?.value ?? null;
            const a = await add(high);
            await drawn(a);
            const w = list.create(new Dataset(wms));
            const out = { onHigh: w.drapeTerrain === a.renderer, highPainted: await until(() => !!overlay(a)) };

            const b = await add(deep);
            await drawn(b);
            list.terrain.use(b.dataset.id);
            out.onDeep = w.drapeTerrain === b.renderer;
            out.deepPainted = await until(() => !!overlay(b));
            out.highBare = !overlay(a);

            list.remove(b.dataset.id);
            out.backOnHigh = w.drapeTerrain === a.renderer;
            out.highPaintedAgain = await until(() => !!overlay(a));
            list.clear();
            return out;
        },
        { high: DEM_DATASETS.dem.a, deep: DEM_DATASETS.dem.b, wms }
    );
    expect(r).toEqual({
        onHigh: true,
        highPainted: true,
        onDeep: true,
        deepPainted: true,
        highBare: true,
        backOnHigh: true,
        highPaintedAgain: true,
    });
});
