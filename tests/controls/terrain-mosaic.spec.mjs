/**
 * Examples > Marine Geosciences (C1) > Multi-source Bathymetry Mosaic (Kaveh 2026-11-24; data/examples/
 * bathymetry-mosaic.prism, its sources heavy data: data/GEBCO_2026_tile, data/EMODnet_2024_tile). One seafloor from
 * several sources, the finest shown on top ("One surface, finest wins": src/rendering/renderers/demMosaic.js): EMODnet's
 * DTM joins the terrain (GEBCO 2026) as a source of its mosaic, a row with its eye; over its sea the terrain reads its
 * data at its level 11 and names it, the land stays GEBCO's; hidden, the terrain is GEBCO's alone again. NASA's Blue
 * Marble is drawn on land only ("On land only": the sea in the terrain's depth colours), a box in its Visualization
 * Controls, saved with it. GEBCO 2026 for every example ("Whole app on 2026"), its values at its pixels' centres (no
 * alignment shift). Ifremer's and SHOM's survey grids over EMODnet (Kaveh 2026-11-26), finest first, among equal levels
 * the later in the example's list above; a source's Outliner row hovered, the outline of where it has data pulses.
 * No console error.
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
    // Every source row of the example joined the terrain (each once its description came)
    await page.waitForFunction(
        () => {
            const rows = APP.projectManager.getAllDatasets().filter((d) => d.dataSpec === 'mosaic-source');
            return rows.length > 0 && APP.layers?.terrain?.layer()?.mosaicSources?.length === rows.length;
        },
        null,
        { timeout: 120000 }
    );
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
            ['Var canyon off Nice (Ifremer EM1000, 1991)', 'mosaic-source'],
            ['Ligurian shelf 10 m (ROV3G, 2021)', 'mosaic-source'],
            ['Ligurian shelf 5 m (ROV3G, 2021)', 'mosaic-source'],
            ['La Baule bay 1 m (topo-bathymetric LiDAR, 2018)', 'mosaic-source'],
            ['La Baule bay 4 m (topo-bathymetric LiDAR, 2017)', 'mosaic-source'],
            ['Sea of Marmara 2 m (AsterX AUV)', 'mosaic-source'],
            ['Spartel shelf edge 15 m (SHOM NOMADS09, 2009)', 'mosaic-source'],
            ['Var canyon 25 m (Ifremer synthesis, 2007)', 'mosaic-source'],
            ['Rhône deep-sea fan (MARION, 2000)', 'mosaic-source'],
            ['Hérault, Sète and Montpellier canyons 25 m (STRATAFORM 1, 2002)', 'mosaic-source'],
            ['Bourcart and Hérault canyons 20 m (STRATAFORM 1, 2002)', 'mosaic-source'],
            ['Cassidaigne canyon 25 m (STRATAFORM 1, 2002)', 'mosaic-source'],
            ['Capbreton canyon 40 m (Ifremer synthesis, 2007)', 'mosaic-source'],
            ['Grande Vasière 60 m (TROPHAL I, 2002)', 'mosaic-source'],
            ['Karreg Jean 5 m (Pla-GV, 2006)', 'mosaic-source'],
        ])
    );
    expect(opened.terrain).toBe('GEBCO_2026');
    expect(opened.alignment).toEqual({ x: 0, y: 0 });
    // The surveys from Ifremer's catalogues (Kaveh 2026-11-26) over EMODnet, finest first; among equal last levels the
    // later in the example's list above, whatever order their descriptions came in ("Fixed: example's order")
    expect(opened.sources).toEqual([
        ['La Baule bay 1 m (topo-bathymetric LiDAR, 2018)', 11, 17],
        ['Sea of Marmara 2 m (AsterX AUV)', 11, 16],
        ['Karreg Jean 5 m (Pla-GV, 2006)', 10, 15],
        ['La Baule bay 4 m (topo-bathymetric LiDAR, 2017)', 11, 15],
        ['Ligurian shelf 5 m (ROV3G, 2021)', 10, 15],
        ['Ligurian shelf 10 m (ROV3G, 2021)', 10, 14],
        ['Cassidaigne canyon 25 m (STRATAFORM 1, 2002)', 10, 13],
        ['Bourcart and Hérault canyons 20 m (STRATAFORM 1, 2002)', 10, 13],
        ['Hérault, Sète and Montpellier canyons 25 m (STRATAFORM 1, 2002)', 10, 13],
        ['Var canyon 25 m (Ifremer synthesis, 2007)', 10, 13],
        ['Spartel shelf edge 15 m (SHOM NOMADS09, 2009)', 11, 13],
        ['Var canyon off Nice (Ifremer EM1000, 1991)', 10, 13],
        ['Grande Vasière 60 m (TROPHAL I, 2002)', 10, 12],
        ['Capbreton canyon 40 m (Ifremer synthesis, 2007)', 10, 12],
        ['Rhône deep-sea fan (MARION, 2000)', 10, 12],
        ['EMODnet DTM 2024', 6, 11],
    ]);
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

    // Hidden: it leaves the mosaic (the surveys stay), GEBCO's heights there, the source named nowhere (the Rhône fan's
    // survey has tiles there, none of its data at that point: their level, GEBCO's values)
    const hidden = await page.evaluate(async () => {
        const ds = APP.projectManager.getAllDatasets().find((d) => d.name === 'EMODnet DTM 2024');
        APP.outlinerPanel._toggleDatasetVisibility(ds.id);
        const terrain = APP.layers.terrain.layer();
        return terrain.mosaicSources.map((s) => s.name);
    });
    expect(hidden).toEqual(opened.sources.map((s) => s[0]).filter((name) => name !== 'EMODnet DTM 2024'));
    const gebco = await page.evaluate(READ, [4.4, 42.8]);
    expect(gebco.source).toBeNull();

    // Equal levels: off Nice the 2007 synthesis covers the 1991 grid (both level 13), listed after it: drawn above
    const VAR = [7.161283, 43.642073];
    await page.evaluate(([lon, lat]) => {
        const vm = APP.viewportManager;
        vm.setViewportFromGeo(7.06, 7.26, 43.57, 43.71);
        vm.recreateTexture?.();
        vm.onViewportChanged?.();
        // The camera over the point: the view is one 0.5° cell, a square filling the scene's grid (its edges the
        // cell's sides); the quadtree draws nothing off the screen
        const e = vm.getViewEdges();
        const half = APP.SCENE_GRID_SIZE / 2;
        const x = ((lon - e.lonMin) / (e.lonMax - e.lonMin) - 0.5) * 2 * half;
        const z = ((e.latMax - lat) / (e.latMax - e.latMin) - 0.5) * 2 * half;
        const c = APP.controls;
        c.target.set(x, 0, z);
        c.object.position.set(x, 0.25, z + 0.35);
        c.object.lookAt(c.target);
        c.syncFromCamera?.();
        c.update();
        APP.syncCamera();
    }, VAR);
    const var2007 = await page.evaluate(READ, [...VAR, 13]);
    expect(var2007.source).toBe('Var canyon 25 m (Ifremer synthesis, 2007)');
    expect(var2007.level).toBe(13);

    // Its Outliner row hovered: the outline of where it has data pulses on the ground (Kaveh 2026-11-26, "Its data
    // footprint"), gone when the pointer leaves the Outliner
    const varName = 'Var canyon 25 m (Ifremer synthesis, 2007)';
    const varId = await page.evaluate(
        (name) => APP.projectManager.getAllDatasets().find((d) => d.name === name).id,
        varName
    );
    // The surveys in a sub-folder of "Bathymetry sources" per owner, closed at first (Kaveh 2026-11-26, "IFREMER
    // samples"; 2026-11-28, the other owners' in their own): opened, their rows shown
    const ownerRows = await page.evaluate(async () => {
        const folders = [];
        APP.outlinerPanel.fancytree.visit((n) => {
            if (n.data?.isSubgroup && n.parent?.title === 'Bathymetry sources') folders.push(n);
        });
        const rows = {};
        for (const folder of folders) {
            // Opened at once: while its rows slide open the pointer would land on the row above
            await folder.setExpanded(true, { noAnimation: true });
            rows[folder.title] = folder.children.map((c) => c.title).sort();
        }
        return rows;
    });
    expect(Object.keys(ownerRows).sort()).toEqual([
        'Géoazur samples',
        'IFREMER samples',
        'SHOM samples',
        'Université de Nantes samples',
    ]);
    expect(ownerRows['IFREMER samples']).toContain(varName);
    expect(ownerRows['IFREMER samples']).toHaveLength(10);
    expect(ownerRows['Géoazur samples']).toEqual([
        'Ligurian shelf 10 m (ROV3G, 2021)',
        'Ligurian shelf 5 m (ROV3G, 2021)',
    ]);
    expect(ownerRows['Université de Nantes samples']).toEqual([
        'La Baule bay 1 m (topo-bathymetric LiDAR, 2018)',
        'La Baule bay 4 m (topo-bathymetric LiDAR, 2017)',
    ]);
    expect(ownerRows['SHOM samples']).toEqual(['Spartel shelf edge 15 m (SHOM NOMADS09, 2009)']);
    await page.locator('#outliner-panel .fancytree-title', { hasText: varName }).hover();
    await page.waitForFunction((id) => APP.layers.get(id).outline?.shown === true, varId, { timeout: 30000 });
    const outline = await page.evaluate(async (id) => {
        const o = APP.layers.get(id).outline;
        const before = o.opacity;
        await new Promise((done) => setTimeout(done, 400));
        return {
            segments: o.segments,
            planar: o.planar.visible,
            sphere: o.sphere.visible,
            pulsed: o.opacity !== before,
        };
    }, varId);
    expect(outline.segments).toBeGreaterThan(100);
    expect(outline).toMatchObject({ planar: true, sphere: false, pulsed: true });
    await page.mouse.move(middle[0], middle[1]);
    await page.waitForFunction((id) => APP.layers.get(id).outline?.shown === false, varId, { timeout: 10000 });
    // Selected, its outline kept, steady red ("if the layer is selected, keep a red outline on it"); another selected,
    // gone
    const selected = await page.evaluate(async (id) => {
        const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
        APP.projectManager.setActiveDataset(id);
        await sleep(300);
        const o = APP.layers.get(id).outline;
        const a = { shown: o.shown, hovered: o.hovered, color: o.color, opacity: o.opacity };
        await sleep(400);
        a.steady = o.opacity === a.opacity;
        const other = APP.projectManager.getAllDatasets().find((d) => d.name === 'EMODnet DTM 2024');
        APP.projectManager.setActiveDataset(other.id);
        await sleep(300);
        a.after = o.shown;
        return a;
    }, varId);
    expect(selected).toEqual({ shown: true, hovered: false, color: 0xff3b30, opacity: 1, steady: true, after: false });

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
