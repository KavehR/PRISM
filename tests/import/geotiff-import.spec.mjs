/**
 * GeoTIFF through File > Import Data: a file's bands of values are rows (each
 * file's first ticked), a grid in another system redrawn onto latitude/
 * longitude, a picture one row; imported, each row becomes a 2-D field (a
 * picture a WMS overlay) whose layer draws it and whose node shows in the
 * Outliner. Each importable row has Subset…; a subset applied rewrites the
 * row and is what imports.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

test.setTimeout(120000);

test('a GeoTIFF imports its bands as 2-D fields, a UTM grid redrawn, a picture as a WMS overlay', async ({ page }) => {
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
        ['rgb.tif', 'GeoTIFF — pictures', true, false],
        ['salinity — bands.tif', 'GeoTIFF — 2-D fields', false, false],
        ['oxygen — bands.tif', 'GeoTIFF — 2-D fields', false, false],
    ]);
    const bounds = { west: -5, east: -3, south: 34.5, north: 36 };
    const [temperature, utm, rgb, oxygen] = r.datasets.map(({ id, ...d }) => d);
    // The picture: a WMS overlay over its cells (it draws at once: no `ready`)
    expect(rgb).toEqual({
        name: 'rgb',
        dataSpec: 'wms',
        bounds: { west: 0, east: 4, south: 8, north: 10 },
        redrawnFrom: null,
    });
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

    // All four listed in the Outliner (it rebuilds after DATASET_ADDED; slower under a full run's load)
    const listed = (ids) => {
        const found = new Set();
        APP.outlinerPanel.fancytree.visit((n) => {
            if (ids.includes(n.data?.datasetId)) found.add(n.data.datasetId);
        });
        return found.size;
    };
    const ids = r.datasets.map((d) => d.id);
    await expect.poll(() => page.evaluate(listed, ids), { timeout: 15000 }).toBe(4);
});

test('Subset… on a GeoTIFF row: its description rewritten, the dataset read as chosen', async ({ page }) => {
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof APP !== 'undefined' && APP.datasetEventRouter != null, null, {
        timeout: 60000,
    });
    const r = await page.evaluate(async () => {
        const files = new Map();
        for (const name of ['overviews.tif', 'rgb.tif']) {
            const blob = await (await fetch(`tests/fixtures/geotiff/${name}`)).blob();
            files.set(name, new File([blob], name));
        }
        const panel = APP.dataImportPanel;
        await panel._scanFiles(files);
        const buttons = [...panel.listEl.querySelectorAll('button')].filter((b) => b.textContent === 'Subset…');
        const row = panel.candidates.find((c) => c.name.endsWith('overviews.tif'));
        row.checked = false;
        // The file's 1:2 overview, 1 value in 2 of it
        await panel._applySubsetResult(row, { area: { west: 5, east: 10, south: 2, north: 6 }, copy: 1, step: 2 });
        await panel._importSelected();
        const d = [...projectManager.datasets.values()].find((x) => x.dataSource?.format === 'geotiff');
        const { meta, data } = d._localData.tiles[0];
        return {
            buttons: buttons.length,
            description: row.description,
            checked: row.checked,
            name: d.name,
            source: [d.dataSource.image, d.dataSource.step],
            grid: meta.grid,
            bounds: d.dataMetadata.bounds.lon.concat(d.dataMetadata.bounds.lat).map((v) => +v.toFixed(9)),
            corners: [data[0], data[12], data[data.length - 13], data[data.length - 1]],
            ready: await APP.layers.get(d.id)?.ready,
        };
    });
    expect(r).toEqual({
        // The picture's row has one too
        buttons: 2,
        description: "band 1 · 13 × 10 · 2.1°N–5.9°N 4.9°E–9.9°E · the file's overview 1:2 · 1 value in 2 · ≈ 1 KB",
        checked: true,
        name: 'overviews — band 1',
        source: [1, 2],
        grid: { nLon: 13, nLat: 10 },
        // Nodes 4.9°E–9.7°E and 2.3°N–5.9°N, 0.4° apart
        bounds: [4.7, 9.9, 2.1, 6.1],
        // The overview's v = 2*y*1000 + 2*x: rows 52 (south) to 34, columns 24 to 48
        corners: [104048, 104096, 68048, 68096],
        ready: true,
    });
});
