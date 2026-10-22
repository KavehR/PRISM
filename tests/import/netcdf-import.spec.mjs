/**
 * NetCDF through File > Import Data: a file's data variables are rows (the
 * first importable one ticked); imported, each becomes a dataset whose layer
 * draws it and whose node shows in the Outliner — a volume playing its time
 * steps on the timeline, a 2-D field.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

test.setTimeout(120000);

test('a NetCDF file imports its variables as a volume and a 2-D field', async ({ page }) => {
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof APP !== 'undefined' && APP.datasetEventRouter != null, null, {
        timeout: 60000,
    });
    const r = await page.evaluate(async () => {
        const blob = await (await fetch('tests/fixtures/netcdf/grid_classic.nc')).blob();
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
    });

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

    // Both listed in the Outliner (it rebuilds after DATASET_ADDED)
    const listed = (ids) => {
        const found = new Set();
        APP.outlinerPanel.fancytree.visit((n) => {
            if (ids.includes(n.data?.datasetId)) found.add(n.data.datasetId);
        });
        return found.size;
    };
    const ids = r.datasets.map((d) => d.id);
    await expect.poll(() => page.evaluate(listed, ids), { timeout: 5000 }).toBe(2);
});
