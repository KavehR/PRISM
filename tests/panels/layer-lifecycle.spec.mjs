/**
 * Dataset layers through the host (D3): a remote import creates the dataset's
 * layer; the Outliner eye, the projection switch and the viewport reach it;
 * removal and New Project dispose it, releasing its scene objects and
 * timeline registration.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { OGC_DATASETS, routeOgc } from '../helpers/ogc-fixtures.mjs';

test.setTimeout(120000);

// The boot keeps the main thread busy (volume load) after the listeners exist.
const POLL = { timeout: 30000 };

test.beforeEach(async ({ page }) => {
    await routeOgc(page);
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    // The router and the layer listeners are wired in the same step; boot
    // under a loaded suite can exceed 30 s.
    await page.waitForFunction(() => typeof APP !== 'undefined' && APP.datasetEventRouter != null, null, {
        timeout: 60000,
    });
});

/** Import a dataset the way the Remote Data panel does; returns its id. */
function importDataset(page, options) {
    return page.evaluate(async (options) => {
        const { Dataset } = await import('./src/project/Dataset.js');
        const { eventBus } = await import('./src/utils/EventBus.js');
        const { RemoteDataEvents } = await import('./src/ui/panels/RemoteDataPanel.js');
        const dataset = new Dataset(structuredClone(options));
        eventBus.emit(RemoteDataEvents.DATASET_IMPORTED, { dataset, schema: null });
        projectManager.addDataset(dataset);
        return dataset.id;
    }, options);
}

function setProjection(page, label) {
    return page.evaluate((label) => {
        const ctrl = APP.controlPanel.controls.get('Projection');
        ctrl.element.value = label;
        ctrl.element.dispatchEvent(new Event('change', { bubbles: true }));
    }, label);
}

test('an imported layer follows eye, projection and viewport, and removal frees it', async ({ page }) => {
    const id = await importDataset(page, OGC_DATASETS.wfs.a);
    await expect
        .poll(() => page.evaluate((id) => projectManager.getDataset(id).wfsMetadata.featureCount, id), POLL)
        .toBeGreaterThan(0);

    const eye = await page.evaluate((id) => {
        const group = APP.layers.get(id).renderer.groupPlanar;
        const ds = projectManager.getDataset(id);
        ds.setVisible(false);
        const hidden = group.visible;
        ds.setVisible(true);
        return { inScene: group.parent === APP.scene, hidden, shown: group.visible };
    }, id);
    expect(eye).toEqual({ inScene: true, hidden: false, shown: true });

    await page.evaluate((id) => projectManager.setActiveDataset(id), id);
    await setProjection(page, 'Spherical');
    expect(await page.evaluate((id) => APP.layers.get(id).renderer._projection, id)).toBe('spherical');
    await setProjection(page, 'Planar');
    expect(await page.evaluate((id) => APP.layers.get(id).renderer._projection, id)).toBe('planar');

    const view = await page.evaluate((id) => {
        APP.viewportManager.setViewportFromGeo(0, 20, 35, 50);
        APP.viewportManager.recreateTexture();
        const vp = APP.layers.get(id).renderer._viewport;
        const host = APP.viewportManager.getSubRectDims();
        return { layer: [vp.lonMin, vp.latMax], host: [host.lonMin, host.latMax] };
    }, id);
    expect(view.layer).toEqual(view.host);

    const removed = await page.evaluate((id) => {
        const group = APP.layers.get(id).renderer.groupPlanar;
        projectManager.removeDataset(id);
        return { layer: APP.layers.has(id), inScene: group.parent !== null };
    }, id);
    expect(removed).toEqual({ layer: false, inScene: false });
});

test('one view change pushes one view to each layer; other syncs push none', async ({ page }) => {
    const id = await importDataset(page, OGC_DATASETS.wfs.b);
    const calls = await page.evaluate((id) => {
        const layer = APP.layers.get(id);
        const views = [];
        const setViewport = layer.setViewport.bind(layer);
        layer.setViewport = (view) => {
            views.push(view);
            setViewport(view);
        };
        APP.viewportManager.setViewportFromGeo(15, 35, 35, 50);
        APP.viewportManager.recreateTexture();
        const onChange = views.length;
        window.recenterDEM(); // DEM layers re-sync under the same view
        const host = APP.viewportManager.getSubRectDims();
        return { onChange, afterDemSync: views.length, lonMin: views[0]?.lonMin, hostLonMin: host.lonMin };
    }, id);
    expect(calls).toMatchObject({ onChange: 1, afterDemSync: 1 });
    expect(calls.lonMin).toBe(calls.hostLonMin);
});

test('the global exaggeration reaches every layer', async ({ page }) => {
    const id = await importDataset(page, OGC_DATASETS.wfs.a);
    const seen = await page.evaluate((id) => {
        const layer = APP.layers.get(id);
        const calls = [];
        layer.setExaggeration = (surface, depth) => calls.push([surface, depth]);
        APP.setSurfaceExaggeration(200);
        APP.setDepthExaggeration(400);
        return calls;
    }, id);
    expect(seen).toEqual([
        [200, 40],
        [200, 400],
    ]);
});

test('Outliner order reaches the layers (top drawn last)', async ({ page }) => {
    const wfs = await importDataset(page, OGC_DATASETS.wfs.a);
    const wcs = await importDataset(page, OGC_DATASETS.wcs.b);
    const orders = await page.evaluate(
        async ([wfs, wcs]) => {
            const { eventBus } = await import('./src/utils/EventBus.js');
            // Both layers drawn (the features layer makes its renderer as it loads)
            await Promise.all([APP.layers.get(wfs).ready, APP.layers.get(wcs).ready]);
            const read = () => [
                APP.layers.get(wfs).renderer.groupPlanar.renderOrder,
                APP.layers.get(wcs).root.renderOrder,
            ];
            eventBus.emit('dataset:render-order', { orderedIds: [wcs, wfs] });
            const first = read();
            eventBus.emit('dataset:render-order', { orderedIds: [wfs, wcs] });
            return [first, read()];
        },
        [wfs, wcs]
    );
    expect(orders).toEqual([
        [100, 200],
        [200, 100],
    ]);
});

test('a 2-D field starts drawn over the terrain, before any Outliner order', async ({ page }) => {
    const wcs = await importDataset(page, OGC_DATASETS.wcs.b);
    const order = await page.evaluate(async (wcs) => {
        await APP.layers.get(wcs).ready;
        return APP.layers.get(wcs).root.renderOrder;
    }, wcs);
    // After the terrain (1) and its depth clear (2), as a WMS overlay
    expect(order).toBe(100);
});

test('Go to layer frames a layer from its bounds, on the plane and on the globe', async ({ page }) => {
    const id = await importDataset(page, OGC_DATASETS.wfs.a); // lon 2..12, lat 40..46
    const planar = await page.evaluate((id) => {
        const nav = APP.navigationHelpers;
        const { label, bounds: b } = nav.getDatasetGeoBounds(id);
        nav.navigateToGeoBounds(b.west, b.east, b.south, b.north);
        const v = APP.viewportManager.getSubRectDims();
        const c = nav.getDataset3DCenter(id);
        return {
            label,
            bounds: b,
            viewHolds: v.lonMin <= b.west && v.lonMax >= b.east && v.latMin <= b.south && v.latMax >= b.north,
            // the centre, read back through the view
            lon: v.lonMin + (c.x / v.scaleX + 0.5) * (v.lonMax - v.lonMin),
            lat: v.latMax - (c.z / v.scaleZ + 0.5) * (v.latMax - v.latMin),
            y: c.y,
            radius: nav.getDataset3DRadius(id),
        };
    }, id);
    expect(planar).toMatchObject({ label: 'WFS a', bounds: { west: 2, east: 12, south: 40, north: 46 } });
    expect(planar.viewHolds).toBe(true);
    expect(planar.lon).toBeCloseTo(7, 6);
    expect(planar.lat).toBeCloseTo(43, 6);
    expect(planar.y).toBe(0);
    expect(planar.radius).toBeGreaterThan(0.3);

    await page.evaluate((id) => projectManager.setActiveDataset(id), id);
    await setProjection(page, 'Spherical');
    const globe = await page.evaluate((id) => {
        // In the user's frame (the camera frames it there): back in the globe's, on its terrain as grown
        const c = APP.globeCamera.toGlobe(APP.navigationHelpers.getDataset3DCenter(id));
        const r = c.length();
        return {
            r,
            k: APP.globeCamera.growth(),
            lat: (Math.asin(c.y / r) * 180) / Math.PI,
            lon: (Math.atan2(c.x, c.z) * 180) / Math.PI,
        };
    }, id);
    expect(globe.r).toBeCloseTo(1 + 0.005 / globe.k, 6);
    expect(globe.lat).toBeCloseTo(43, 6);
    expect(globe.lon).toBeCloseTo(7, 6);
});

test('an SOS layer joins the timeline once observed and leaves it on removal', async ({ page }) => {
    const id = await importDataset(page, OGC_DATASETS.sos.a);
    await expect
        .poll(() => page.evaluate((id) => APP.timelineAnimator.renderers.has(APP.layers.get(id)), id), POLL)
        .toBe(true);
    const after = await page.evaluate((id) => {
        const layer = APP.layers.get(id);
        projectManager.removeDataset(id);
        return {
            registered: APP.timelineAnimator.renderers.has(layer),
            layer: APP.layers.has(id),
            inScene: layer.renderer._group.parent !== null,
        };
    }, id);
    expect(after).toEqual({ registered: false, layer: false, inScene: false });
});

test('New Project disposes every layer', async ({ page }) => {
    // 1.1 min alone; past 2 min with three heavy tests at once.
    test.setTimeout(300000);
    const ids = [
        await importDataset(page, OGC_DATASETS.wms.b),
        await importDataset(page, OGC_DATASETS.wcs.a),
        await importDataset(page, OGC_DATASETS.sos.b),
    ];
    const r = await page.evaluate((ids) => {
        const roots = ids.map((id) => {
            const layer = APP.layers.get(id);
            return layer.root ?? layer.renderer._group;
        });
        // Its own layers (the boot's coastlines are layers too)
        const before = ids.filter((id) => APP.layers.has(id)).length;
        projectManager.newProject();
        return { before, after: APP.layers.size, attached: roots.filter((o) => o.parent !== null).length };
    }, ids);
    expect(r).toEqual({ before: 3, after: 0, attached: 0 });
});
