/**
 * DEM layer placement: the plane covers the degrees its pyramid spans. A
 * pyramid narrower than ±90° in latitude (SWOT VGGA spans ±80°) keeps true
 * proportions: as many world units per degree north–south as east–west.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { DEM_NARROW, routeDems } from '../helpers/dem-fixtures.mjs';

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
