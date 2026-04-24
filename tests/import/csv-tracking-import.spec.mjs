/**
 * Integration test: Smart CSV importer V1 (tracking binding).
 *
 * Stages an in-memory CSV via the panel's single-file path, then exercises
 * the full pipeline: scanner → sniff → preview → import → projectManager
 * registration → Outliner entry visible.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

const SYNTHETIC_CSV =
    'dataset,device_id,UTC_datetime,Latitude,Longitude,Altitude_m,speed_km_h,direction_deg\n' +
    'Italy,bird-001,2024-05-01T00:00:00Z,42.10,8.70,3,5,180\n' +
    'Italy,bird-001,2024-05-01T01:00:00Z,42.11,8.71,3,5,190\n' +
    'Italy,bird-002,2024-05-01T00:00:00Z,42.20,8.80,3,4,170\n' +
    'Italy,bird-002,2024-05-01T01:00:00Z,42.21,8.81,3,4,175\n';

test.describe('Smart CSV Importer V1 — tracking binding', () => {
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

    test('XLSX file lands as disabled V2 candidate', async ({ prismPage: page }) => {
        const result = await page.evaluate(async () => {
            APP.dataImportPanel.show();
            const file = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], 'sheet.xlsx');
            const fileMap = new Map([[file.name, file]]);
            APP.dataImportPanel._scanFiles(fileMap);
            await new Promise((r) => setTimeout(r, 200));
            const x = APP.dataImportPanel.candidates.find((c) => c.format === 'xlsx');
            return x ? { type: x.type, disabled: !!x.disabled, checked: !!x.checked } : null;
        });
        expect(result).not.toBeNull();
        expect(result.disabled).toBe(true);
        expect(result.checked).toBe(false);
        expect(result.type).toMatch(/V2/);
    });

    test('non-tracking CSV (lat/lon/temperature) lands disabled with V2 note', async ({ prismPage: page }) => {
        const result = await page.evaluate(async () => {
            APP.dataImportPanel.show();
            const csv = 'lat,lon,temperature\n42.1,8.7,15.6\n';
            const file = new File([csv], 'temps.csv', { type: 'text/csv' });
            APP.dataImportPanel._scanFiles(new Map([[file.name, file]]));
            await new Promise((r) => setTimeout(r, 250));
            const c = APP.dataImportPanel.candidates.find((x) => /csv/.test(x.format));
            return c ? { format: c.format, disabled: !!c.disabled, type: c.type } : null;
        });
        expect(result).not.toBeNull();
        expect(result.format).toBe('csv-other');
        expect(result.disabled).toBe(true);
        expect(result.type).toMatch(/V2/);
    });

    test('end-to-end import: registers tracking dataset in projectManager + Outliner', async ({ prismPage: page }) => {
        const before = await page.evaluate(() => projectManager.trackingDatasetId);
        expect(before).not.toBeNull(); // Yelkouan auto-load

        const after = await page.evaluate(async (csvText) => {
            APP.dataImportPanel.show();
            const file = new File([csvText], 'imported-tracking.csv', { type: 'text/csv' });
            APP.dataImportPanel._scanFiles(new Map([[file.name, file]]));
            await new Promise((r) => setTimeout(r, 300));
            // Simulate the user clicking Import
            await APP.dataImportPanel._importSelected();
            // onImport is awaited inside _importSelected → results are applied
            const ds = projectManager.getDataset(projectManager.trackingDatasetId);
            const inOutliner = !!document.querySelector('#outliner-panel')?.textContent.includes('imported-tracking');
            return {
                datasetName: ds?.name || null,
                source: ds?.dataSource?.path || null,
                hasIndividuals: Object.keys(ds?.trackingMetadata?.individualColors || {}).length,
                inOutliner,
                rendererLoaded: !!APP.trackingRenderer?.dataLoaded,
                recordCount: APP.trackingRenderer?.dataLoader?.allData?.length || 0,
            };
        }, SYNTHETIC_CSV);

        // The new dataset replaced the prior Yelkouan registration
        expect(after.datasetName).toBe('imported-tracking');
        expect(after.source).toMatch(/imported-tracking\.csv$/);
        expect(after.hasIndividuals).toBe(2); // bird-001 + bird-002
        expect(after.rendererLoaded).toBe(true);
        expect(after.recordCount).toBe(4);
        expect(after.inOutliner).toBe(true);
    });
});
