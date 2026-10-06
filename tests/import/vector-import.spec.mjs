/**
 * Vector features are one layer per dataset: two shapefiles with the same
 * name imported through Import Data stay two datasets with their own
 * features, eye and Raw Data (the shared renderer keyed layers by name, so
 * the second import took over the first).
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

test.setTimeout(120000);

/** A point shapefile (.shp only, WGS84) holding the given [lon, lat] points. */
function pointShp(points) {
    const size = 100 + points.length * 28;
    const b = Buffer.alloc(size);
    const lons = points.map((p) => p[0]);
    const lats = points.map((p) => p[1]);
    b.writeInt32BE(9994, 0);
    b.writeInt32BE(size / 2, 24);
    b.writeInt32LE(1000, 28);
    b.writeInt32LE(1, 32); // Point
    [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)].forEach((v, i) =>
        b.writeDoubleLE(v, 36 + i * 8)
    );
    points.forEach(([lon, lat], i) => {
        const o = 100 + i * 28;
        b.writeInt32BE(i + 1, o);
        b.writeInt32BE(10, o + 4); // content length in 16-bit words
        b.writeInt32LE(1, o + 8);
        b.writeDoubleLE(lon, o + 12);
        b.writeDoubleLE(lat, o + 20);
    });
    return [...b];
}

test('two same-name shapefiles import as two independent layers', async ({ page }) => {
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof APP !== 'undefined' && APP.datasetEventRouter != null, null, {
        timeout: 60000,
    });
    const shps = {
        a: pointShp([
            [4, 42],
            [6, 43],
            [8, 44],
        ]),
        b: pointShp([
            [22, 41],
            [24, 42],
            [26, 43],
            [28, 44],
        ]),
    };
    const r = await page.evaluate(async (shps) => {
        const files = new Map([
            ['x/sites.shp', new File([new Uint8Array(shps.a)], 'sites.shp')],
            ['y/sites.shp', new File([new Uint8Array(shps.b)], 'sites.shp')],
        ]);
        APP.dataImportPanel._scanFiles(files);
        await APP.dataImportPanel._importSelected();
        const { typeRegistry } = await import('./src/types/TypeRegistry.js');
        const datasets = [...projectManager.datasets.values()].filter((d) => d.dataSpec === 'vector-features');
        const drawn = () =>
            datasets.map((d) => {
                const r = APP.layers.get(d.id)?.renderer;
                return {
                    name: d.name,
                    features: r?.layers.get('sites')?.data.features.length ?? 0,
                    shown: !!r?.groupPlanar.visible,
                    rawRows: typeRegistry.get('vector-features').rawData(APP, d)?.rows.length ?? 0,
                };
            });
        const before = drawn();
        datasets[0].setVisible(false);
        return { ids: new Set(datasets.map((d) => d.id)).size, before, afterHidingFirst: drawn() };
    }, shps);

    expect(r.ids).toBe(2);
    const counts = r.before.map((d) => d.features).sort();
    expect(counts).toEqual([3, 4]);
    expect(r.before.every((d) => d.name === 'sites' && d.shown && d.rawRows === d.features)).toBe(true);
    expect(r.afterHidingFirst.map((d) => d.shown)).toEqual([false, true]);
    expect(r.afterHidingFirst.map((d) => d.features)).toEqual(r.before.map((d) => d.features));
});
