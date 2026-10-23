/**
 * NetCDF through File > Import Data: a file's data variables are rows (the
 * first importable one ticked); imported, each becomes a dataset whose layer
 * draws it and whose node shows in the Outliner — a volume playing its time
 * steps on the timeline, a 2-D field. The same for NetCDF-3 and NetCDF-4.
 * Each importable row has Subset…; a subset applied rewrites the row and is
 * what imports.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

test.setTimeout(120000);

for (const [format, path] of [
    ['NetCDF-3', 'tests/fixtures/netcdf/grid_classic.nc'],
    ['NetCDF-4', 'tests/fixtures/netcdf/nc4/grid_classic.nc'],
]) {
    test(`a ${format} file imports its variables as a volume and a 2-D field`, async ({ page }) => {
        await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => typeof APP !== 'undefined' && APP.datasetEventRouter != null, null, {
            timeout: 60000,
        });
        const r = await page.evaluate(async (path) => {
            const blob = await (await fetch(path)).blob();
            const panel = APP.dataImportPanel;
            await panel._scanFiles(new Map([['grid_classic.nc', new File([blob], 'grid_classic.nc')]]));
            const rows = panel.candidates.map((c) => [c.name, c.type, !!c.checked, !!c.disabled]);
            panel.candidates.find((c) => c.name.startsWith('sst')).checked = true;
            await panel._importSelected();
            const { typeRegistry } = await import('./src/types/TypeRegistry.js');
            const imported = [...projectManager.datasets.values()].filter((d) => d.dataSource?.format === 'netcdf');
            const datasets = [];
            for (const d of imported) {
                const layer = APP.layers.get(d.id);
                datasets.push({
                    id: d.id,
                    name: d.name,
                    dataSpec: d.dataSpec,
                    ready: await layer?.ready,
                    timed: !!typeRegistry.get(d.dataSpec).supportsTimeline(d),
                    frames: layer?.frameCount ?? layer?.tiles?.length,
                });
            }
            return { rows, datasets };
        }, path);

        expect(r.rows).toEqual([
            ['temp — grid_classic.nc', 'NetCDF — 3-D volumes', true, false],
            ['sst — grid_classic.nc', 'NetCDF — 2-D fields', false, false],
            ['mask — grid_classic.nc', 'NetCDF — 2-D fields', false, false],
        ]);
        expect(r.datasets.map(({ id, ...d }) => d)).toEqual([
            {
                name: 'grid_classic — Sea water temperature',
                dataSpec: 'volume',
                ready: true,
                timed: true,
                frames: 3,
            },
            { name: 'grid_classic — sst', dataSpec: '2d-field', ready: true, timed: true, frames: 1 },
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
}

test('Subset… on a NetCDF row: its description rewritten, the dataset read as chosen', async ({ page }) => {
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof APP !== 'undefined' && APP.datasetEventRouter != null, null, {
        timeout: 60000,
    });
    const r = await page.evaluate(async () => {
        const blob = await (await fetch('tests/fixtures/netcdf/grid_classic.nc')).blob();
        const panel = APP.dataImportPanel;
        await panel._scanFiles(new Map([['grid_classic.nc', new File([blob], 'grid_classic.nc')]]));
        const buttons = [...panel.listEl.querySelectorAll('button')].filter((b) => b.textContent === 'Subset…');
        const temp = panel.candidates.find((c) => c.name.startsWith('temp'));
        const t0 = Date.UTC(2020, 0, 1);
        await panel._applySubsetResult(temp, {
            area: { west: -4, east: -2, south: 31, north: 32 },
            levels: [10, 50],
            times: [t0 + 1.5 * 86400000, t0 + 31 * 86400000],
        });
        await panel._importSelected();
        const d = [...projectManager.datasets.values()].find((x) => x.dataSource?.format === 'netcdf');
        const layer = APP.layers.get(d.id);
        return {
            buttons: buttons.length,
            description: temp.description,
            checked: temp.checked,
            name: d.name,
            dimensions: d.dataMetadata.dimensions,
            bounds: d.dataMetadata.bounds,
            ready: await layer?.ready,
            frames: layer?.frameCount,
        };
    });
    expect(r).toEqual({
        buttons: 3,
        description:
            'Sea water temperature (degC) · 3 × 2 × 2 levels · 31°N–32°N 4°W–2°W · 10–50 m · 2 times · ' +
            '2020-01-02 12:00 → 2020-02-01 00:00 · ≈ 1 KB',
        checked: true,
        name: 'grid_classic — Sea water temperature',
        dimensions: { x: 3, y: 2, z: 2 },
        bounds: { lon: [-4.5, -1.5], lat: [30.5, 32.5], depth: [-10, -50] },
        ready: true,
        frames: 2,
    });
});
