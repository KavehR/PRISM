/**
 * GeoTIFF through File > Import Data: a file's bands of values are rows (the
 * first one ticked); others say why they are not read (a projected grid, a
 * picture); imported, each row becomes a 2-D field whose layer draws it and
 * whose node shows in the Outliner.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

test.setTimeout(120000);

test('a GeoTIFF imports its bands as 2-D fields; a projected grid and a picture say why not', async ({ page }) => {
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
            });
        }
        return { rows, datasets };
    });

    // A file's further rows join the list after every file's first
    expect(r.rows).toEqual([
        ['temperature — bands.tif', 'GeoTIFF — 2-D fields', true, false],
        ['utm.tif', 'GeoTIFF — not read', false, true],
        ['rgb.tif', 'GeoTIFF — not read', false, true],
        ['salinity — bands.tif', 'GeoTIFF — 2-D fields', false, false],
        ['oxygen — bands.tif', 'GeoTIFF — 2-D fields', false, false],
    ]);
    const bounds = { west: -5, east: -3, south: 34.5, north: 36 };
    expect(r.datasets.map(({ id, ...d }) => d)).toEqual([
        { name: 'bands — temperature', dataSpec: '2d-field', ready: true, bounds },
        { name: 'bands — oxygen', dataSpec: '2d-field', ready: true, bounds },
    ]);

    // Both listed in the Outliner (it rebuilds after DATASET_ADDED; slower under a full run's load)
    const listed = (ids) => {
        const found = new Set();
        APP.outlinerPanel.fancytree.visit((n) => {
            if (ids.includes(n.data?.datasetId)) found.add(n.data.datasetId);
        });
        return found.size;
    };
    const ids = r.datasets.map((d) => d.id);
    await expect.poll(() => page.evaluate(listed, ids), { timeout: 15000 }).toBe(2);
});
