/**
 * DEM layer placement: the plane covers the degrees its pyramid spans. A
 * pyramid narrower than ±90° in latitude (SWOT VGGA spans ±80°) keeps true
 * proportions: as many world units per degree north–south as east–west. A
 * pyramid with fewer levels (VGGA stops at zoom 7) fills narrower views with
 * its last level instead of asking for levels it does not have. A clipping
 * box cuts the plane where the tiles were drawn, and the globe.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { DEM_DATASETS, DEM_NARROW, DEM_SHALLOW, routeDems } from '../helpers/dem-fixtures.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__dem-layer-harness.html`;
const IMPORTS = {
    three: '../../libs/three.js-master/build/three.module.min.js',
    'three/addons/': '../../libs/three.js-master/examples/jsm/',
    fflate: '../../node_modules/fflate/esm/browser.js',
    xlsx: '../../node_modules/xlsx/xlsx.mjs',
};

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await routeDems(page);
    await page.goto(HARNESS_URL);
});

test('a pyramid spanning ±45° of latitude keeps square degrees', async ({ page }) => {
    const r = await page.evaluate(async (options) => {
        const { Dataset } = await import('../../src/project/Dataset.js');
        const { LayerList } = await import('../../src/layers/LayerList.js');
        const conf = await import('../helpers/layer-conformance.mjs');
        const h = conf.createHarness();
        h.state.view = conf.makeView([0, 32, 36, 50]);
        const list = new LayerList(h.host);
        const layer = list.create(new Dataset(structuredClone(options)));
        await layer.ready;
        const t0 = performance.now();
        while (layer.renderer._renderedZoom == null && performance.now() - t0 < 20000) {
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        layer.setViewport(h.state.view);
        const { x, y } = layer.renderer.planeMesh.scale;
        list.clear();
        return { rendered: performance.now() - t0 < 20000, ratio: y / x };
    }, DEM_NARROW);
    expect(r.rendered).toBe(true);
    // World units per plane pixel north–south over east–west
    expect(r.ratio).toBeCloseTo(1, 4);
});

test("a pyramid's last level fills views narrower than it covers", async ({ page }) => {
    const r = await page.evaluate(async (options) => {
        const { Dataset } = await import('../../src/project/Dataset.js');
        const { LayerList } = await import('../../src/layers/LayerList.js');
        const conf = await import('../helpers/layer-conformance.mjs');
        const h = conf.createHarness();
        // 10° wide: a zoom-6 view, two levels past this pyramid's last
        h.state.view = conf.makeView([10, 20, 40, 45]);
        const list = new LayerList(h.host);
        const layer = list.create(new Dataset(structuredClone(options)));
        await layer.ready;
        const dem = layer.renderer;
        const t0 = performance.now();
        while (dem._renderedZoom == null && performance.now() - t0 < 20000) {
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        const ps = dem.planeSize;
        const centre = dem.snapshotRawData?.[(ps / 2) * ps + ps / 2];
        list.clear();
        return { zoom: dem._renderedZoom, centre };
    }, DEM_SHALLOW);
    expect(r).toEqual({ zoom: 4, centre: 800 });
});

test('tiles ask for a frame when they land; a jump inside the render throttle still gets its tiles', async ({
    page,
}) => {
    const r = await page.evaluate(async (options) => {
        const { Dataset } = await import('../../src/project/Dataset.js');
        const { LayerList } = await import('../../src/layers/LayerList.js');
        const conf = await import('../helpers/layer-conformance.mjs');
        const h = conf.createHarness();
        const frames = [];
        h.host.requestRender = (n) => frames.push(n);
        h.state.view = conf.makeView([0, 32, 36, 50]);
        const list = new LayerList(h.host);
        const layer = list.create(new Dataset(structuredClone(options)));
        await layer.ready;
        const dem = layer.renderer;
        const t0 = performance.now();
        while (dem._renderedZoom == null && performance.now() - t0 < 20000) {
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        const asked = frames.length;
        // Two jumps in a row at the same zoom: the second lands inside the throttle
        const fetched = [];
        const renderTiles = dem.renderTiles.bind(dem);
        dem.renderTiles = () => {
            fetched.push(Math.round(dem._getCurrentCenter().lon));
            return renderTiles();
        };
        layer.setViewport(conf.makeView([40, 72, 36, 50]));
        layer.setViewport(conf.makeView([80, 112, 36, 50]));
        await new Promise((resolve) => setTimeout(resolve, 1000));
        list.clear();
        return { asked, last: fetched.at(-1) };
    }, DEM_DATASETS.dem.a);
    expect(r.asked).toBeGreaterThan(0);
    // The view the jumps ended on was fetched
    expect(r.last).toBe(96);
});

test('a clipping box cuts the drawn plane and the globe', async ({ page }) => {
    const r = await page.evaluate(async (options) => {
        const { Dataset } = await import('../../src/project/Dataset.js');
        const { LayerList } = await import('../../src/layers/LayerList.js');
        const conf = await import('../helpers/layer-conformance.mjs');
        const h = conf.createHarness();
        h.state.view = conf.makeView([0, 32, 36, 50]);
        const list = new LayerList(h.host);
        const layer = list.create(new Dataset(structuredClone(options)));
        await layer.ready;
        const t0 = performance.now();
        while (layer.renderer._renderedZoom == null && performance.now() - t0 < 30000) {
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        // Lit pixels west and east of lon 16, the frame's middle column (x 64 of 128)
        const halves = () => {
            const img = h.render();
            let west = 0;
            let east = 0;
            for (let y = 0; y < 128; y++) {
                for (let x = 0; x < 128; x++) {
                    const i = (y * 128 + x) * 4;
                    if (!(img[i] | img[i + 1] | img[i + 2] | img[i + 3])) continue;
                    if (x < 60) west++;
                    else if (x > 68) east++;
                }
            }
            return { west, east };
        };
        const whole = halves();
        layer.setClipping({ west: 16, east: 180, south: -90, north: 90 });
        const clipped = halves();
        layer.setProjection('spherical');
        const globe = [...layer.renderer.sphereMaterial.uniforms.clippingValues.value].map((v) => +v.toFixed(4));
        list.clear();
        return { whole, clipped, globe };
    }, DEM_DATASETS.dem.a);
    expect(r.whole.west).toBeGreaterThan(0);
    expect(r.whole.east).toBeGreaterThan(0);
    expect(r.clipped).toEqual({ west: 0, east: r.whole.east });
    expect(r.globe).toEqual([0.5444, 0, 0, 1, 1, 1]);
});

test('a clip set while the next zoom level loads keeps the drawn plane', async ({ page }) => {
    const r = await page.evaluate(async (options) => {
        const { Dataset } = await import('../../src/project/Dataset.js');
        const { LayerList } = await import('../../src/layers/LayerList.js');
        const conf = await import('../helpers/layer-conformance.mjs');
        const h = conf.createHarness();
        h.state.view = conf.makeView([0, 32, 36, 50]);
        const list = new LayerList(h.host);
        const layer = list.create(new Dataset(structuredClone(options)));
        await layer.ready;
        const dem = layer.renderer;
        const t0 = performance.now();
        while (dem._renderedZoom == null && performance.now() - t0 < 20000) {
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        const lit = () => {
            const img = h.render();
            let n = 0;
            for (let i = 0; i < img.length; i += 4) if (img[i] | img[i + 1] | img[i + 2] | img[i + 3]) n++;
            return n;
        };
        const before = lit();
        // Zoom out one level, same centre: its tiles are not in yet, and a
        // keyboard zoom clips to the view on every frame meanwhile
        const wide = conf.makeView([-16, 48, 29, 57]);
        layer.setViewport(wide);
        const loading = dem.zoom !== dem._renderedZoom;
        layer.setClipping({ west: wide.lonMin, east: wide.lonMax, south: wide.latMin, north: wide.latMax });
        const during = lit();
        list.clear();
        return { before, loading, during };
    }, DEM_DATASETS.dem.a);
    expect(r.before).toBeGreaterThan(0);
    expect(r.loading).toBe(true);
    expect(r.during).toBeGreaterThan(0);
});
