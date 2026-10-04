/**
 * F12 regression: local S-102 / S-104 (.json + .bin) imports register a
 * visible Dataset that replaces the current one (one slot each), and a
 * ticked candidate without an importer is reported instead of skipped.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

const BOUNDS = { west: -2.15, east: -1.95, south: 48.6, north: 48.75 };

/** Stage .json/.bin pairs in the Data Import panel and import the ticked ones. */
async function importPairs(page, pairs, tick = []) {
    return page.evaluate(
        async ({ pairs, tick }) => {
            const panel = APP.dataImportPanel;
            panel.show();
            const files = new Map();
            for (const { name, meta, values } of pairs) {
                files.set(`${name}.json`, new File([JSON.stringify(meta)], `${name}.json`));
                files.set(`${name}.bin`, new File([new Float32Array(values).buffer], `${name}.bin`));
            }
            panel._scanFiles(files);
            await new Promise((r) => setTimeout(r, 300));
            for (const c of panel.candidates) if (tick.includes(c.name)) c.checked = true;
            await panel._importSelected();
        },
        { pairs, tick }
    );
}

/**
 * The Outliner rebuilds asynchronously (fancytree.reload) after DATASET_ADDED,
 * and IHO anchor groups holding one dataset are flattened into the group
 * node, so look for any node bound to the dataset id.
 */
async function expectInOutliner(page, idField) {
    const bound = (f) => {
        let found = false;
        APP.outlinerPanel.fancytree.visit((n) => {
            if (n.data?.datasetId === APP[f]) found = true;
        });
        return found;
    };
    await expect.poll(() => page.evaluate(bound, idField), { timeout: 5000 }).toBe(true);
}

test.describe('Local IHO import (F12)', () => {
    test('local S-102 replaces the current one and shows in the Outliner', async ({ prismPage: page }) => {
        const meta = {
            format: 's102',
            bounds: BOUNDS,
            grid: { nLon: 4, nLat: 3 },
            depth: { min: 1, max: 12, coverage: 1 },
            noDataValue: -9999,
        };
        const values = Array.from({ length: 12 }, (_, i) => i + 1);
        await importPairs(page, [{ name: 's102_local_test', meta, values }]);
        const r = await page.evaluate(() => {
            const ds = projectManager.getDataset(APP.s102DatasetId);
            const all = projectManager.getAllDatasets().filter((d) => d.dataSpec === ds?.dataSpec);
            return {
                count: all.length,
                name: ds?.name,
                visible: ds?.visualization.visible,
                source: ds?.dataSource.type,
                meshVisible: APP.ihoSurfaceManager._s102Mesh?.visible,
            };
        });
        expect(r).toEqual({
            count: 1,
            name: 's102_local_test',
            visible: true,
            source: 'file',
            meshVisible: true,
        });
        await expectInOutliner(page, 's102DatasetId');
    });

    test('local S-104 files become one dataset with one layer each', async ({ prismPage: page }) => {
        const meta = {
            format: 's104',
            bounds: BOUNDS,
            grid: { nLon: 3, nLat: 2 },
            time: { steps: 2, first: '20251201T000000Z', last: '20251201T010000Z' },
            height: { min: 0, max: 2 },
            noDataValue: -9999,
        };
        const values = Array.from({ length: 12 }, (_, i) => i / 6);
        const names = ['s104_local_a', 's104_local_b'];
        await importPairs(
            page,
            names.map((name) => ({ name, meta, values })),
            names
        );
        const r = await page.evaluate(() => {
            const ds = projectManager.getDataset(APP.s104DatasetId);
            const layers = APP.ihoSurfaceManager.s104Layers;
            return {
                datasets: projectManager.getAllDatasets().filter((d) => d.dataSpec === ds?.dataSpec).length,
                layers: layers.length,
                visible: ds?.visualization.visible,
                source: ds?.dataSource.type,
                meshesVisible: layers.every((l) => l.mesh.visible),
            };
        });
        expect(r).toEqual({
            datasets: 1,
            layers: 2,
            visible: true,
            source: 'file',
            meshesVisible: true,
        });
        await expectInOutliner(page, 's104DatasetId');
    });

    test('a ticked candidate without an importer is reported', async ({ prismPage: page }) => {
        const meta = { format: 'not-a-format', bounds: BOUNDS };
        await importPairs(page, [{ name: 'mystery_grid', meta, values: [0] }], ['mystery_grid']);
        const dialog = await page.evaluate(() => ({
            title: document.querySelector('.prism-dialog-overlay .prism-dialog-title')?.textContent,
            message: document.querySelector('.prism-dialog-overlay .prism-dialog-message')?.textContent,
        }));
        expect(dialog.title).toBe('Import Error');
        expect(dialog.message).toContain('mystery_grid');
        expect(dialog.message).toContain('no importer for format "not-a-format"');
    });
});
