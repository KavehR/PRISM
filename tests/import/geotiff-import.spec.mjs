/**
 * GeoTIFF through File > Import Data: a file's bands of values are rows (each
 * file's first ticked), a grid in another system redrawn onto latitude/
 * longitude; a picture says why it is not read; imported, each row becomes a
 * 2-D field whose layer draws it and whose node shows in the Outliner.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

test.setTimeout(120000);

test('a GeoTIFF imports its bands as 2-D fields, a UTM grid redrawn; a picture says why not', async ({ page }) => {
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof APP !== 'undefined' && APP.datasetEventRouter != null, null, {
        timeout: 60000,
    });
    const r = await page.evaluate(async () => {
        const files = new Map();
        for (const name of ['bands.tif', 'utm.tif', 'rgb.tif']) {
            const blob = await (await fetch(`tests/fixtures/geotiff/${name}`)).blob();
            files.set(name, new File([blob], name));
        }
        const panel = APP.dataImportPanel;
        await panel._scanFiles(files);
        const rows = panel.candidates.map((c) => [c.name, c.type, !!c.checked, !!c.disabled]);
        panel.candidates.find((c) => c.name.startsWith('oxygen')).checked = true;
        await panel._importSelected();
        const imported = [...projectManager.datasets.values()].filter((d) => d.dataSource?.format === 'geotiff');
        const datasets = [];
        for (const d of imported) {
            const layer = APP.layers.get(d.id);
            datasets.push({
                id: d.id,
                name: d.name,
                dataSpec: d.dataSpec,
                ready: await layer?.ready,
                bounds: layer?.getBounds(),
                redrawnFrom: d.dataSource.redrawnFrom ?? null,
            });
        }
        return { rows, datasets };
    });

    // A file's further rows join the list after every file's first
    expect(r.rows).toEqual([
        ['temperature — bands.tif', 'GeoTIFF — 2-D fields', true, false],
        ['band 1 — utm.tif', 'GeoTIFF — 2-D fields', true, false],
        ['rgb.tif', 'GeoTIFF — not read', false, true],
        ['salinity — bands.tif', 'GeoTIFF — 2-D fields', false, false],
        ['oxygen — bands.tif', 'GeoTIFF — 2-D fields', false, false],
    ]);
    const bounds = { west: -5, east: -3, south: 34.5, north: 36 };
    const [temperature, utm, oxygen] = r.datasets.map(({ id, ...d }) => d);
    expect(temperature).toEqual({
        name: 'bands — temperature',
        dataSpec: '2d-field',
        ready: true,
        bounds,
        redrawnFrom: null,
    });
    expect(oxygen).toEqual({ name: 'bands — oxygen', dataSpec: '2d-field', ready: true, bounds, redrawnFrom: null });
    expect(utm).toMatchObject({ name: 'utm — band 1', ready: true, redrawnFrom: 'WGS 84 / UTM zone 32N' });
    // The UTM grid's box in degrees: 9°E (its central meridian) to 9.5°E, 44.0°N to 44.25°N
    expect(utm.bounds.west).toBeCloseTo(9, 6);
    expect(utm.bounds.east).toBeCloseTo(9.501, 3);
    expect(utm.bounds.south).toBeCloseTo(43.982, 3);
    expect(utm.bounds.north).toBeCloseTo(44.253, 3);

    // All three listed in the Outliner (it rebuilds after DATASET_ADDED; slower under a full run's load)
    const listed = (ids) => {
        const found = new Set();
        APP.outlinerPanel.fancytree.visit((n) => {
            if (ids.includes(n.data?.datasetId)) found.add(n.data.datasetId);
        });
        return found.size;
    };
    const ids = r.datasets.map((d) => d.id);
    await expect.poll(() => page.evaluate(listed, ids), { timeout: 15000 }).toBe(3);
});
