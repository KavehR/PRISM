/**
 * Integration test: Smart Importer V1 + V2 (tracking binding).
 *
 * Stages in-memory CSV/XLSX via the panel's single-file path, then
 * exercises the full pipeline: scanner → sniff → preview → import →
 * projectManager registration → Outliner entry visible.
 *
 * V1 coverage (CSV): tracking detection, preview, end-to-end import.
 * V2 coverage (new): XLSX end-to-end, multi-sheet candidates, manual
 *     binding dialog, quality-flag filtering.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

/** In the page: the imported dataset of that name, and its layer's tracks renderer. */
const IMPORTED = `
    window.__imported = (name) => {
        const ds = [...projectManager.datasets.values()].find((d) => d.name === name);
        return { ds, tracks: ds && APP.layers.get(ds.id)?.renderer };
    };
`;

const SYNTHETIC_CSV =
    'dataset,device_id,UTC_datetime,Latitude,Longitude,Altitude_m,speed_km_h,direction_deg\n' +
    'Italy,bird-001,2024-05-01T00:00:00Z,42.10,8.70,3,5,180\n' +
    'Italy,bird-001,2024-05-01T01:00:00Z,42.11,8.71,3,5,190\n' +
    'Italy,bird-002,2024-05-01T00:00:00Z,42.20,8.80,3,4,170\n' +
    'Italy,bird-002,2024-05-01T01:00:00Z,42.21,8.81,3,4,175\n';

test.describe('Smart Importer V1 — CSV tracking binding', () => {
    test('panel opens with both Folder + File buttons', async ({ prismPage: page }) => {
        const buttons = await page.evaluate(() => {
            APP.dataImportPanel.show();
            const root = document.getElementById('data-import-panel');
            const txts = Array.from(root.querySelectorAll('button')).map((b) => b.textContent.trim());
            return txts;
        });
        // Folder + File pickers + Import + Close (×)
        expect(buttons.some((t) => /Select Folder/.test(t))).toBe(true);
        expect(buttons.some((t) => /Select File/.test(t))).toBe(true);
    });

    test('CSV scan: tracking-eligible CSV becomes enabled candidate with column map', async ({ prismPage: page }) => {
        const result = await page.evaluate(async (csvText) => {
            APP.dataImportPanel.show();
            const file = new File([csvText], 'test-tracking.csv', { type: 'text/csv' });
            const fileMap = new Map([[file.name, file]]);
            // Drive the same code path as the file-picker change handler
            APP.dataImportPanel._scanFiles(fileMap);
            // _scanFiles kicks off async validation; wait for it to finish
            await new Promise((r) => setTimeout(r, 300));
            const csv = APP.dataImportPanel.candidates.find((c) => c.format === 'csv-tracking');
            return csv
                ? {
                      type: csv.type,
                      checked: csv.checked,
                      disabled: !!csv.disabled,
                      columnMap: csv.columnMap,
                      headerCount: (csv.headerPreview || []).length,
                  }
                : null;
        }, SYNTHETIC_CSV);
        expect(result).not.toBeNull();
        expect(result.type).toMatch(/Tracking/);
        expect(result.checked).toBe(true);
        expect(result.disabled).toBe(false);
        expect(result.columnMap).toMatchObject({
            latitude: 'Latitude',
            longitude: 'Longitude',
            datetime: 'UTC_datetime',
            deviceId: 'device_id',
        });
        expect(result.headerCount).toBe(8);
    });

    test('end-to-end import: registers tracking dataset in projectManager + Outliner', async ({ prismPage: page }) => {
        const before = await page.evaluate(() => projectManager.trackingDatasetId);
        expect(before).not.toBeNull(); // Yelkouan auto-load

        await page.evaluate(IMPORTED);
        const after = await page.evaluate(async (csvText) => {
            APP.dataImportPanel.show();
            const file = new File([csvText], 'imported-tracking.csv', { type: 'text/csv' });
            APP.dataImportPanel._scanFiles(new Map([[file.name, file]]));
            await new Promise((r) => setTimeout(r, 300));
            // Simulate the user clicking Import
            await APP.dataImportPanel._importSelected();
            // onImport is awaited inside _importSelected → results are applied
            const { ds, tracks } = window.__imported('imported-tracking');
            const inOutliner = !!document.querySelector('#outliner-panel')?.textContent.includes('imported-tracking');
            return {
                datasetName: ds?.name || null,
                source: ds?.dataSource?.path || null,
                hasIndividuals: Object.keys(ds?.trackingMetadata?.individualColors || {}).length,
                inOutliner,
                rendererLoaded: !!tracks?.dataLoaded,
                recordCount: tracks?.dataLoader?.allData?.length || 0,
                yelkouan: projectManager.getDataset(projectManager.trackingDatasetId)?.name || null,
            };
        }, SYNTHETIC_CSV);

        // The import is a dataset of its own; Yelkouan stays
        expect(after.yelkouan).toBe('Yelkouan Tracking');
        expect(after.datasetName).toBe('imported-tracking');
        expect(after.source).toMatch(/imported-tracking\.csv$/);
        expect(after.hasIndividuals).toBe(2); // bird-001 + bird-002
        expect(after.rendererLoaded).toBe(true);
        expect(after.recordCount).toBe(4);
        expect(after.inOutliner).toBe(true);
    });
});

test.describe('Smart Importer V2 — XLSX tracking binding', () => {
    test('single-sheet XLSX: enabled tracking candidate with column map', async ({ prismPage: page }) => {
        const result = await page.evaluate(async () => {
            const XLSX = await import('xlsx');
            const wb = XLSX.utils.book_new();
            const sheet = XLSX.utils.aoa_to_sheet([
                ['device_id', 'UTC_datetime', 'Latitude', 'Longitude'],
                ['A', '2024-05-01T00:00:00Z', 42.1, 8.7],
                ['A', '2024-05-01T01:00:00Z', 42.2, 8.8],
            ]);
            XLSX.utils.book_append_sheet(wb, sheet, 'Tracks');
            const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
            const file = new File([buf], 'single.xlsx', { type: 'application/vnd.ms-excel' });

            APP.dataImportPanel.show();
            APP.dataImportPanel._scanFiles(new Map([[file.name, file]]));
            await new Promise((r) => setTimeout(r, 800)); // allow SheetJS lazy import + sniff

            const xlsx = APP.dataImportPanel.candidates.find((c) => c.format === 'xlsx-tracking');
            return xlsx
                ? {
                      type: xlsx.type,
                      checked: xlsx.checked,
                      disabled: !!xlsx.disabled,
                      columnMap: xlsx.columnMap,
                      sheetName: xlsx._sheetName,
                  }
                : null;
        });
        expect(result).not.toBeNull();
        expect(result.type).toMatch(/Tracking/);
        expect(result.checked).toBe(true);
        expect(result.disabled).toBe(false);
        expect(result.sheetName).toBe('Tracks');
        expect(result.columnMap).toMatchObject({
            latitude: 'Latitude',
            longitude: 'Longitude',
            datetime: 'UTC_datetime',
            deviceId: 'device_id',
        });
    });

    test('multi-sheet XLSX: one candidate per sheet', async ({ prismPage: page }) => {
        const result = await page.evaluate(async () => {
            const XLSX = await import('xlsx');
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(
                wb,
                XLSX.utils.aoa_to_sheet([
                    ['Latitude', 'Longitude', 'timestamp'],
                    [42.1, 8.7, '2024-05-01T00:00:00Z'],
                ]),
                'TrackingSheet'
            );
            XLSX.utils.book_append_sheet(
                wb,
                XLSX.utils.aoa_to_sheet([
                    ['name', 'value'],
                    ['foo', 1],
                ]),
                'Metadata'
            );
            const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
            const file = new File([buf], 'multi.xlsx', { type: 'application/vnd.ms-excel' });

            APP.dataImportPanel.show();
            APP.dataImportPanel._scanFiles(new Map([[file.name, file]]));
            await new Promise((r) => setTimeout(r, 800));

            const xlsxOnly = APP.dataImportPanel.candidates.filter((c) => /^xlsx/.test(c.format));
            return xlsxOnly.map((c) => ({
                format: c.format,
                sheetName: c._sheetName,
                needsBinding: !!c.needsBinding,
            }));
        });
        expect(result.length).toBe(2);
        const tracks = result.find((r) => r.sheetName === 'TrackingSheet');
        const meta = result.find((r) => r.sheetName === 'Metadata');
        expect(tracks).toBeTruthy();
        expect(tracks.format).toBe('xlsx-tracking');
        expect(meta).toBeTruthy();
        expect(meta.format).toBe('xlsx-bindable');
        expect(meta.needsBinding).toBe(true);
    });

    test('XLSX end-to-end import: registers tracking dataset', async ({ prismPage: page }) => {
        await page.evaluate(IMPORTED);
        const after = await page.evaluate(async () => {
            const XLSX = await import('xlsx');
            const wb = XLSX.utils.book_new();
            const sheet = XLSX.utils.aoa_to_sheet([
                ['device_id', 'UTC_datetime', 'Latitude', 'Longitude'],
                ['A', '2024-05-01T00:00:00Z', 42.1, 8.7],
                ['A', '2024-05-01T01:00:00Z', 42.2, 8.8],
                ['B', '2024-05-01T00:00:00Z', 41.0, 9.0],
            ]);
            XLSX.utils.book_append_sheet(wb, sheet, 'Data');
            const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
            const file = new File([buf], 'xlsx-import.xlsx', { type: 'application/vnd.ms-excel' });

            APP.dataImportPanel.show();
            APP.dataImportPanel._scanFiles(new Map([[file.name, file]]));
            await new Promise((r) => setTimeout(r, 800));
            await APP.dataImportPanel._importSelected();

            const { ds, tracks } = window.__imported('xlsx-import');
            const inOutliner = !!document.querySelector('#outliner-panel')?.textContent.includes('xlsx-import');
            return {
                datasetName: ds?.name || null,
                sourceType: ds?.dataSource?.type || null,
                individuals: Object.keys(ds?.trackingMetadata?.individualColors || {}).length,
                recordCount: tracks?.dataLoader?.allData?.length || 0,
                inOutliner,
            };
        });
        expect(after.datasetName).toBe('xlsx-import');
        expect(after.sourceType).toBe('xlsx');
        expect(after.individuals).toBe(2); // A + B
        expect(after.recordCount).toBe(3);
        expect(after.inOutliner).toBe(true);
    });

    test('manual binding: bindable candidate → promoted via _applyBindingResult → import succeeds', async ({
        prismPage: page,
    }) => {
        await page.evaluate(IMPORTED);
        const after = await page.evaluate(async () => {
            // CSV with Yelkouan-flavoured but renamed columns the heuristic
            // can't fully recognize — "recordedAt" isn't in the datetime list,
            // and "y"/"x"/"unit" aren't top-choice matches either (though
            // "x"/"y" are last-resort fallbacks, so we rely on datetime to
            // miss and route the candidate through the bindable path).
            const csv =
                'unit,recordedAt,y,x\n' + 'A,2024-05-01T00:00:00Z,42.1,8.7\n' + 'A,2024-05-01T01:00:00Z,42.2,8.8\n';
            const file = new File([csv], 'bind-me.csv', { type: 'text/csv' });

            APP.dataImportPanel.show();
            APP.dataImportPanel._scanFiles(new Map([[file.name, file]]));
            await new Promise((r) => setTimeout(r, 300));

            const cand = APP.dataImportPanel.candidates.find((c) => c.needsBinding);
            if (!cand) return { missingBindable: true };

            // Drive the binding path directly — _applyBindingResult is the
            // pure state-transition the dialog's resolve() flows into.
            const applied = APP.dataImportPanel._applyBindingResult(cand, {
                columnMap: { latitude: 'y', longitude: 'x', datetime: 'recordedAt', deviceId: 'unit' },
                qualityFlagColumns: [],
                qualityFilterEnabled: false,
            });
            if (!applied) return { applied: false };
            await APP.dataImportPanel._importSelected();

            const { ds, tracks } = window.__imported('bind-me');
            return {
                promotedFormat: cand.format,
                datasetName: ds?.name || null,
                recordCount: tracks?.dataLoader?.allData?.length || 0,
            };
        });
        expect(after.missingBindable).toBeUndefined();
        expect(after.promotedFormat).toBe('csv-tracking');
        expect(after.datasetName).toBe('bind-me');
        expect(after.recordCount).toBe(2);
    });

    test('QF filtering: rows with non-good qf_position are dropped', async ({ prismPage: page }) => {
        await page.evaluate(IMPORTED);
        const result = await page.evaluate(async () => {
            // 4 data rows: 2 good (QF=0 / empty), 2 bad (QF=3 / "bad")
            const csv =
                'device_id,UTC_datetime,Latitude,Longitude,qf_position\n' +
                'A,2024-05-01T00:00:00Z,42.1,8.7,0\n' +
                'A,2024-05-01T01:00:00Z,42.2,8.8,\n' +
                'A,2024-05-01T02:00:00Z,42.3,8.9,3\n' +
                'A,2024-05-01T03:00:00Z,42.4,9.0,bad\n';
            const file = new File([csv], 'qf-filtered.csv', { type: 'text/csv' });

            APP.dataImportPanel.show();
            APP.dataImportPanel._scanFiles(new Map([[file.name, file]]));
            await new Promise((r) => setTimeout(r, 300));
            await APP.dataImportPanel._importSelected();

            const { tracks } = window.__imported('qf-filtered');
            const stats = tracks.dataLoader.getStatistics();
            const qfDetected =
                APP.dataImportPanel.candidates.find((c) => c.format === 'csv-tracking')?.qualityFlagColumns || [];
            return {
                recordCount: tracks.dataLoader.allData.length,
                qualityFiltered: stats.qualityFiltered,
                qfDetected,
            };
        });
        expect(result.qfDetected).toEqual(['qf_position']);
        expect(result.recordCount).toBe(2); // 0 and empty pass, 3 and "bad" drop
        expect(result.qualityFiltered).toBe(2);
    });
});
