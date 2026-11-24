/**
 * Examples > Marine Geosciences (C1) > Multi-source Bathymetry Mosaic (Kaveh 2026-11-24; data/examples/
 * bathymetry-mosaic.prism, its sources heavy data: data/GEBCO_2026_tile, data/EMODnet_2024_tile). One seafloor from
 * several sources, the finest shown on top ("One surface, finest wins": src/rendering/renderers/demMosaic.js): EMODnet's
 * DTM joins the terrain (GEBCO 2026) as a source of its mosaic, a row with its eye; over its sea the terrain reads its
 * data at its level 11 and names it, the land stays GEBCO's; hidden, the terrain is GEBCO's alone again. NASA's Blue
 * Marble is drawn on land only ("On land only": the sea in the terrain's depth colours), a box in its Visualization
 * Controls, saved with it. GEBCO 2026 for every example ("Whole app on 2026"), its values at its pixels' centres (no
 * alignment shift). No console error.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

test.setTimeout(300000);

/** A minimal boot, then the example */
async function openExample(page) {
    const errors = [];
    page.on('pageerror', (err) => errors.push(String(err)));
    page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () => typeof APP !== 'undefined' && APP.datasetEventRouter != null && !document.querySelector('.prism-splash'),
        null,
        { timeout: 240000 }
    );
    await page.evaluate(() => APP.handleExampleLoad('data/examples/bathymetry-mosaic.prism'));
    await page.waitForFunction(() => (APP.layers?.terrain?.layer()?.mosaicSources?.length ?? 0) > 0, null, {
        timeout: 120000,
    });
    return errors;
}

/**
 * The terrain's reading at a point once its quadtree drew it there at `minLevel` or finer (its tiles come coarse
 * first): value, level, source named
 */
const READ = async ([lon, lat, minLevel = 0]) => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const terrain = APP.layers.terrain.layer();
    let out = null;
    for (let i = 0; i < 200; i++) {
        const read = {};
        const v = terrain.elevationAt(lon, lat, read);
        out = { value: v, level: read.level ?? -1, source: read.source?.name ?? null };
        if (Number.isFinite(v) && out.level >= minLevel) break;
        await sleep(200);
    }
    return out;
};

test("the mosaic: EMODnet over GEBCO 2026 where it has data, at its level 11, named; the land GEBCO's; its eye hides it", async ({
    page,
}) => {
    const errors = await openExample(page);
    // The example's datasets and what the terrain is drawn from
    const opened = await page.evaluate(() => {
        const names = APP.projectManager.getAllDatasets().map((d) => [d.name, d.dataSpec]);
        const terrain = APP.layers.terrain.layer();
        return {
            names,
            terrain: terrain.dataset.name,
            alignment: terrain.renderer.alignmentOffset,
            sources: terrain.mosaicSources.map((s) => [s.name, s.minZoom, s.maxZoom]),
            selected: APP.projectManager.getDataset(APP.projectManager.activeDatasetId)?.name,
        };
    });
    expect(opened.names).toEqual(
        expect.arrayContaining([
            ['Coastlines', 'coastlines'],
            ['Coastlines HD', 'coastlines'],
            ['GEBCO_2026', 'dem'],
            ['NASA BlueMarble Shaded Relief + Bathymetry', 'wms'],
            ['EMODnet DTM 2024', 'mosaic-source'],
        ])
    );
    expect(opened.terrain).toBe('GEBCO_2026');
    expect(opened.alignment).toEqual({ x: 0, y: 0 });
    expect(opened.sources).toEqual([['EMODnet DTM 2024', 6, 11]]);
    expect(opened.selected).toBe('EMODnet DTM 2024');

    // Close over the Gulf of Lion's canyons (sea) and the Provence coast (land)
    await page.evaluate(() => {
        const vm = APP.viewportManager;
        vm.setViewportFromGeo(3.6, 5.4, 42.4, 43.6);
        vm.recreateTexture?.();
        vm.onViewportChanged?.();
        const c = APP.controls;
        c.target.set(0, 0, 0);
        c.object.position.set(0, 0.5, 0.7);
        c.object.lookAt(c.target);
        c.syncFromCamera?.();
        c.update();
        APP.syncCamera();
    });
    const sea = await page.evaluate(READ, [4.4, 42.8, 10]);
    const land = await page.evaluate(READ, [4.9, 43.55]);
    expect(sea.value).toBeLessThan(0);
    expect(sea.source).toBe('EMODnet DTM 2024');
    expect(sea.level).toBeGreaterThan(9);
    expect(land.value).toBeGreaterThan(0);
    expect(land.source).toBeNull();

    // The label beside the cursor while EMODnet's row is selected (the example's selection): the terrain read there,
    // the source named (the view's middle: the shelf off the Camargue)
    const middle = await page.evaluate(() => {
        const r = APP.renderer.domElement.getBoundingClientRect();
        return [r.left + r.width / 2, r.top + r.height / 2];
    });
    let label = null;
    for (let i = 0; i < 40 && !/EMODnet/.test(label ?? ''); i++) {
        await page.mouse.move(middle[0] + (i % 2), middle[1]);
        await page.waitForTimeout(300);
        label = await page.evaluate(
            () =>
                [...document.body.children].find((e) => e.style?.zIndex === '10001' && e.style.display === 'block')
                    ?.innerText ?? null
        );
    }
    expect(label).toMatch(/Depth -\d/);
    expect(label).toContain('Source EMODnet DTM 2024');

    // Hidden: GEBCO's alone (its level 9 at most), the source named nowhere
    const hidden = await page.evaluate(async () => {
        const ds = APP.projectManager.getAllDatasets().find((d) => d.name === 'EMODnet DTM 2024');
        APP.outlinerPanel._toggleDatasetVisibility(ds.id);
        const terrain = APP.layers.terrain.layer();
        return terrain.mosaicSources.length;
    });
    expect(hidden).toBe(0);
    const gebco = await page.evaluate(READ, [4.4, 42.8]);
    expect(gebco.source).toBeNull();
    expect(gebco.level).toBeLessThanOrEqual(9);

    const { filterKnownErrors } = await import('../helpers/known-errors.mjs');
    expect(filterKnownErrors(errors)).toEqual([]);
});

test("On land only: Blue Marble over the land, the terrain's depth colours under the sea; a box in its controls, saved with it", async ({
    page,
}) => {
    const errors = await openExample(page);
    const r = await page.evaluate(async () => {
        const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
        const bm = APP.projectManager.getAllDatasets().find((d) => /BlueMarble/i.test(d.name));
        const layer = APP.layers.get(bm.id);
        const q = APP.layers.terrain.layer().renderer._globeQuadtree;
        // The drape's flags once its tiles are mapped
        let flags = null;
        for (let i = 0; i < 100 && !(flags?.[3] > 0); i++) {
            await sleep(200);
            flags = q?.material?.uniforms?.qtDrapeLayer?.value?.[0]?.toArray();
        }
        const keeps = q?.material?.uniforms?.drapeKeepsGround?.value;
        // Its Visualization Controls: the box
        APP.projectManager.setActiveDataset(bm.id);
        await sleep(800);
        const labels = [...document.querySelectorAll('.prism-panel-folder .prism-control-label')].map((l) =>
            l.textContent.trim()
        );
        // Off again: drawn everywhere
        layer.setLandOnly(false);
        await sleep(500);
        const off = q?.material?.uniforms?.qtDrapeLayer?.value?.[0]?.toArray();
        return {
            landOnly: bm.wmsMetadata.landOnly,
            flags,
            keeps,
            control: labels.includes('On land only'),
            off,
            offKeeps: q?.material?.uniforms?.drapeKeepsGround?.value,
        };
    });
    // The example turned it on: its flag in the drape, the ground's colours kept under it
    expect(r.flags?.[3]).toBe(1);
    expect(r.keeps).toBe(1);
    expect(r.control).toBe(true);
    // Off: everywhere, black under it as before (an opaque bottom layer)
    expect(r.landOnly).toBe(false);
    expect(r.off?.[3]).toBe(0);
    expect(r.offKeeps).toBe(0);
    const { filterKnownErrors } = await import('../helpers/known-errors.mjs');
    expect(filterKnownErrors(errors)).toEqual([]);
});
