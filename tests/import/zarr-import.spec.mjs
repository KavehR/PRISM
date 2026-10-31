/**
 * Zarr through File > Import Data (tests/fixtures/zarr, tools/zarr_fixtures.py):
 * a picked folder's stores are found by their metadata; a store's gridded
 * variables are rows as a NetCDF file's are (the first importable one
 * ticked, Subset… on each), imported as 2-D fields read chunk by chunk; a
 * store of particle trajectories is one row, imported as particles on the
 * timeline, its store kept for the project file.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

test.setTimeout(120000);

test.beforeEach(async ({ page }) => {
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof APP !== 'undefined' && APP.datasetEventRouter != null, null, {
        timeout: 60000,
    });
    // pick(stores): a folder picked holding those fixture stores (each file the store has), and a CSV
    await page.evaluate(() => {
        window.pick = async (stores) => {
            const fileMap = new Map([['pick/notes.csv', new File(['a,b\n1,2\n'], 'notes.csv')]]);
            for (const store of stores) {
                const base = `tests/fixtures/zarr/${store}`;
                const add = async (key) => {
                    const res = await fetch(`${base}/${key}`);
                    if (res.ok) fileMap.set(`pick/${store}/${key}`, new File([await res.blob()], key.split('/').pop()));
                };
                // Each array's chunks: chunk(path, indices) → its key
                const chunksOf = async (path, shape, chunks, chunk) => {
                    const counts = shape.map((n, d) => Math.ceil(n / chunks[d]));
                    const walk = async (d, idx) => {
                        if (d === counts.length) return add(chunk(path, idx));
                        for (let i = 0; i < counts[d]; i++) await walk(d + 1, [...idx, i]);
                    };
                    await walk(0, []);
                };
                const v3 = await fetch(`${base}/zarr.json`);
                if (v3.ok) {
                    // Format 3: the root's consolidated metadata names each node
                    await add('zarr.json');
                    const nodes = (await v3.json()).consolidated_metadata.metadata;
                    for (const [path, meta] of Object.entries(nodes)) {
                        await add(`${path}/zarr.json`);
                        if (meta.node_type !== 'array') continue;
                        const chunks = meta.chunk_grid.configuration.chunk_shape;
                        await chunksOf(path, meta.shape, chunks, (p, idx) => [p, 'c', ...idx].join('/'));
                    }
                    continue;
                }
                const meta = (await (await fetch(`${base}/.zmetadata`)).json()).metadata;
                await add('.zmetadata');
                for (const key of Object.keys(meta)) await add(key);
                for (const key of Object.keys(meta).filter((k) => k.endsWith('/.zarray'))) {
                    const { shape, chunks } = meta[key];
                    await chunksOf(
                        key.slice(0, -'/.zarray'.length),
                        shape,
                        chunks,
                        (p, idx) => `${p}/${idx.join('.')}`
                    );
                }
            }
            return fileMap;
        };
    });
});

test('a gridded store: a row per variable, a 2-D field over time imported, read chunk by chunk', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const panel = APP.dataImportPanel;
        await panel._scanFiles(await window.pick(['grid_v2.zarr']));
        const rows = panel.candidates
            .filter((c) => c.format?.startsWith('zarr'))
            .map((c) => [c.name, c.type, !!c.checked, !!c.disabled]);
        const buttons = [...panel.listEl.querySelectorAll('button')].filter((b) => b.textContent === 'Subset…');
        // temp: a field over time
        panel.candidates.forEach((c) => (c.checked = c.name.startsWith('temp')));
        await panel._importSelected();
        const d = [...projectManager.datasets.values()].find((x) => x.dataSource?.format === 'zarr');
        const layer = APP.layers.get(d.id);
        return {
            rows,
            buttons: buttons.length,
            name: d.name,
            dataSpec: d.dataSpec,
            group: d.dataMetadata.group,
            bounds: d.dataMetadata.bounds,
            timeRange: d.fieldMetadata.timeRange,
            ready: await layer?.ready,
        };
    });
    // As the store lists its arrays, the first ticked; big (one dimension) is no row
    expect(r.rows.map(([, , checked]) => checked)).toEqual([true, false, false, false]);
    expect(r.rows.map(([name]) => name).sort()).toEqual([
        'be — grid_v2.zarr',
        'gz — grid_v2.zarr',
        'salt — grid_v2.zarr',
        'temp — grid_v2.zarr',
    ]);
    expect(r.rows.every(([, type, , disabled]) => type === 'Zarr — 2-D fields' && !disabled)).toBe(true);
    expect(r.buttons).toBe(4);
    expect(r).toMatchObject({
        name: 'grid_v2 — temperature',
        dataSpec: '2d-field',
        group: 'Imported Zarr',
        // Cell edges of lon 0..6, lat 30..34
        bounds: { lon: [-0.5, 6.5], lat: [29.5, 34.5] },
        timeRange: { min: Date.UTC(2020, 0, 1), max: Date.UTC(2020, 0, 3) },
        ready: true,
    });
});

test('Subset… on a Zarr row: the area chosen is what imports', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const panel = APP.dataImportPanel;
        await panel._scanFiles(await window.pick(['grid_v2.zarr']));
        const salt = panel.candidates.find((c) => c.name.startsWith('salt'));
        panel.candidates.forEach((c) => (c.checked = false));
        await panel._applySubsetResult(salt, { area: { west: 2, east: 4, south: 31, north: 33 } });
        await panel._importSelected();
        const d = [...projectManager.datasets.values()].find((x) => x.dataSource?.format === 'zarr');
        return { checked: salt.checked, description: salt.description, name: d.name, bounds: d.dataMetadata.bounds };
    });
    expect(r.checked).toBe(true);
    expect(r.description).toContain('31°N–33°N 2°E–4°E');
    expect(r.name).toBe('grid_v2 — salt');
    expect(r.bounds).toEqual({ lon: [1.5, 4.5], lat: [30.5, 33.5] });
});

test('a zipped store: picked alone (Select File...), its folder’s rows; in a picked folder too; a zip without one not listed', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const panel = APP.dataImportPanel;
        const zip = async (name) => new File([await (await fetch(`tests/fixtures/zarr/${name}`)).blob()], name);
        const rows = () =>
            panel.candidates.filter((c) => c.format?.startsWith('zarr')).map((c) => [c.name, c.type, !!c.checked]);
        // Picked alone, as Select File... gives it
        await panel._scanFiles(new Map([['grid_v2.zarr.zip', await zip('grid_v2.zarr.zip')]]));
        const alone = rows();
        // A folder picked holding a zipped run and a zip of notes
        const { zipSync, strToU8 } = await import('fflate');
        const notes = new File([zipSync({ 'notes.txt': strToU8('No store here') })], 'notes.zip');
        await panel._scanFiles(
            new Map([
                ['pick/trajectories.zarr.zip', await zip('trajectories.zarr.zip')],
                ['pick/notes.zip', notes],
            ])
        );
        const inFolder = rows();
        const listed = panel.candidates.map((c) => c.name);
        // The run imported, its store's files read from the zip
        panel.candidates.forEach((c) => (c.checked = c.format === 'zarr-particles'));
        await panel._importSelected();
        const d = [...projectManager.datasets.values()].find((x) => x.dataSpec === 'particles');
        const ready = await APP.layers.get(d.id).ready;
        return {
            accept: panel.singleFileInput.accept.split(','),
            opens: panel.panel.querySelector('.data-import-opens').textContent,
            alone,
            inFolder,
            listed,
            name: d.name,
            count: d.particleMetadata.count,
            ready,
        };
    });
    // What each button opens, under it
    expect(r.accept).toContain('.zip');
    expect(r.opens).toContain('Zarr stores (.zarr folders)');
    expect(r.opens).toContain('zipped Zarr (.zip)');
    // The rows grid_v2.zarr's folder has, the first ticked
    expect(r.alone.map(([name]) => name).sort()).toEqual([
        'be — grid_v2.zarr',
        'gz — grid_v2.zarr',
        'salt — grid_v2.zarr',
        'temp — grid_v2.zarr',
    ]);
    expect(r.alone.map(([, type, checked]) => [type, checked])).toEqual([
        ['Zarr — 2-D fields', true],
        ['Zarr — 2-D fields', false],
        ['Zarr — 2-D fields', false],
        ['Zarr — 2-D fields', false],
    ]);
    expect(r.inFolder).toEqual([['trajectories.zarr', 'Zarr — particle trajectories', true]]);
    expect(r.listed).toEqual(['trajectories.zarr']);
    expect(r).toMatchObject({ name: 'trajectories', count: 4, ready: true });
});

test('a store of particle trajectories: one row, imported as particles on the timeline, its store kept', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const panel = APP.dataImportPanel;
        await panel._scanFiles(await window.pick(['trajectories.zarr', 'grid_v3.zarr']));
        const rows = panel.candidates
            .filter((c) => c.format?.startsWith('zarr'))
            .map((c) => [c.name, c.type, c.description, !!c.checked]);
        panel.candidates.forEach((c) => (c.checked = c.format === 'zarr-particles'));
        await panel._importSelected();
        const d = [...projectManager.datasets.values()].find((x) => x.dataSpec === 'particles');
        const layer = APP.layers.get(d.id);
        const ready = await layer.ready;
        const { saveEntry } = await import('./src/project/DatasetEntries.js');
        const entry = saveEntry(d);
        return {
            rows,
            name: d.name,
            group: d.dataMetadata.group,
            fields: d.particleMetadata.fields.map((f) => f.name),
            count: d.particleMetadata.count,
            ready,
            timed: d.getVisualizationAptitudes().supportsTimeline,
            assets: Object.keys(entry.assets || {}).filter((k) => k.endsWith('.zmetadata')),
        };
    });
    expect(r.rows).toContainEqual([
        'trajectories.zarr',
        'Zarr — particle trajectories',
        '4 particles, 10 records each',
        true,
    ]);
    // The format 3 store beside it: its variables as rows
    expect(
        r.rows
            .filter(([name]) => name.endsWith('grid_v3.zarr'))
            .map(([name]) => name)
            .sort()
    ).toEqual(['salt — grid_v3.zarr', 'temp — grid_v3.zarr']);
    expect(r).toMatchObject({
        name: 'trajectories',
        group: 'Imported Zarr',
        fields: ['survival_prob', 'temperature'],
        count: 4,
        ready: true,
        timed: true,
        assets: ['store/.zmetadata'],
    });
});
