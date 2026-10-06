/**
 * K04 / F13 for tracks: imported trajectories (CSV and XLSX) are saved in the
 * project file and come back with their own data, control values and
 * visibility (they used to reload as the Yelkouan bundle). Two imports are
 * two datasets: neither replaces the other.
 */
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { trackCsv } from '../helpers/track-fixtures.mjs';

test.setTimeout(180000);

test.beforeEach(async ({ page }) => {
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    // Boot under a loaded suite can exceed 30 s.
    await page.waitForFunction(() => typeof APP !== 'undefined' && APP.datasetEventRouter != null, null, {
        timeout: 60000,
    });
});

/** Import a CSV and an XLSX sheet through Import Data, restyle them, save; returns the file. */
async function importAndSave(page) {
    await page.evaluate(async (csv) => {
        const XLSX = await import('xlsx');
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(
            wb,
            XLSX.utils.aoa_to_sheet([
                ['device_id', 'UTC_datetime', 'Latitude', 'Longitude'],
                ['A', new Date('2024-05-01T00:00:00Z'), 42.1, 8.7],
                ['A', new Date('2024-05-01T01:00:00Z'), 42.2, 8.8],
                ['B', new Date('2024-05-01T00:00:00Z'), 41.0, 9.0],
            ]),
            'Data'
        );
        const files = [
            new File([csv], 'birds.csv', { type: 'text/csv' }),
            new File([XLSX.write(wb, { type: 'array', bookType: 'xlsx' })], 'sheet.xlsx'),
        ];
        const panel = APP.dataImportPanel;
        panel._scanFiles(new Map(files.map((f) => [f.name, f])));
        for (let i = 0; i < 100 && panel.candidates.some((c) => /pending/.test(c.format)); i++) {
            await new Promise((r) => setTimeout(r, 50));
        }
        await panel._importSelected();
        const { createBridgeForDataset } = await import('./src/ui/bridges/ControlBridges.js');
        const byName = (n) => [...projectManager.datasets.values()].find((d) => d.name === n);
        createBridgeForDataset(APP, byName('birds')).applyValue('opacity', 0.4);
        byName('sheet').setVisible(false);
    }, trackCsv('a'));
    const download = page.waitForEvent('download');
    await page.evaluate(() => {
        window.showSaveFilePicker = undefined;
        return projectManager.saveProject('k04-tracks');
    });
    return fs.readFileSync(await (await download).path());
}

/** The tracks datasets as drawn: data, controls and visibility. */
function readBack(page) {
    return page.evaluate(() =>
        [...projectManager.datasets.values()]
            .filter((d) => d.dataSpec === 'tracks')
            .map((d) => {
                const r = APP.layers.get(d.id)?.renderer;
                const line = Object.values(r?.trajectoryLines || {})[0];
                return {
                    name: d.name,
                    source: d.dataSource.type,
                    records: r?.dataLoader.allData.length ?? 0,
                    individuals: Object.keys(d.trackingMetadata.individualColors).length,
                    timeRange: d.trackingMetadata.timeRange,
                    lineOpacity: line?.material.opacity,
                    visible: d.visualization.visible,
                    shown: !!r?.root.visible,
                };
            })
            .sort((a, b) => a.name.localeCompare(b.name))
    );
}

test('imported tracks come back from a saved project with their own data', async ({ page }) => {
    const buffer = await importAndSave(page);
    const saved = await readBack(page);
    expect(saved.map((t) => [t.name, t.records])).toEqual([
        ['birds', 6],
        ['sheet', 3],
    ]);

    // The file embeds both tables.
    const files = await page.evaluate(async (bytes) => {
        const { readZip } = await import('./src/project/ZipContainer.js');
        return Object.keys(readZip(new Uint8Array(bytes)).assets).map((k) => k.split('/').pop());
    }, Array.from(buffer));
    expect(files.sort()).toEqual(['tracks.csv', 'tracks.json']);

    await page.evaluate(() => {
        projectManager.newProject();
        projectManager.isDirty = false;
    });
    expect(await page.evaluate(() => APP.layers.size)).toBe(0);
    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.press('Control+o');
    await (await chooser).setFiles({ name: 'k04-tracks.prism', mimeType: 'application/zip', buffer });
    await expect.poll(async () => (await readBack(page)).map((t) => t.records), { timeout: 60000 }).toEqual([6, 3]);

    const restored = await readBack(page);
    expect(restored).toEqual(saved);
    expect(restored[0]).toMatchObject({ name: 'birds', source: 'csv', lineOpacity: 0.4, visible: true, shown: true });
    expect(restored[1]).toMatchObject({ name: 'sheet', source: 'xlsx', individuals: 2, visible: false, shown: false });
});
