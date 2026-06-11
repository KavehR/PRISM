/**
 * Unit tests for the XLSX path of the Smart Importer (V2).
 *
 * Builds in-memory workbooks via SheetJS (`XLSX.utils.aoa_to_sheet`) and
 * asserts that detectTrackingColumnsFromHeaders returns the same result it
 * would for an equivalent CSV — proving the CSV/XLSX detection paths share
 * a single code path and SheetJS header extraction is faithful.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const DETECT_URL = '../../src/data/import/csvColumnDetect.js?v=test';

test.describe('xlsx → detectTrackingColumnsFromHeaders (V2)', () => {
    test.beforeEach(async ({ page }) => {
        // Same-origin harness with `xlsx` in the importmap
        await page.goto(`${APP_BASE}/tests/import/harness.html`);
    });

    test('Yelkouan-style sheet: tracking detected with full column map', async ({ page }) => {
        const result = await page.evaluate(async (detectUrl) => {
            const [detect, XLSX] = await Promise.all([import(detectUrl), import('xlsx')]);
            const sheet = XLSX.utils.aoa_to_sheet([
                ['dataset', 'device_id', 'UTC_datetime', 'Latitude', 'Longitude'],
                ['IT', 'bird-1', '2024-05-01T00:00:00Z', 42.1, 8.7],
            ]);
            const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
            return detect.detectTrackingColumnsFromHeaders(rows[0]);
        }, DETECT_URL);
        expect(result.kind).toBe('tracking');
        expect(result.columnMap).toMatchObject({
            latitude: 'Latitude',
            longitude: 'Longitude',
            datetime: 'UTC_datetime',
            deviceId: 'device_id',
        });
    });

    test('sheet with no time column: unknown (schema needs binding)', async ({ page }) => {
        const result = await page.evaluate(async (detectUrl) => {
            const [detect, XLSX] = await Promise.all([import(detectUrl), import('xlsx')]);
            const sheet = XLSX.utils.aoa_to_sheet([
                ['lat', 'lon', 'temperature'],
                [42.1, 8.7, 15.6],
            ]);
            const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
            return detect.detectTrackingColumnsFromHeaders(rows[0]);
        }, DETECT_URL);
        expect(result.kind).toBe('unknown');
        expect(result.reason).toMatch(/no time/i);
        expect(result.headers).toEqual(['lat', 'lon', 'temperature']);
    });

    test('QF columns are flagged from an XLSX sheet', async ({ page }) => {
        const result = await page.evaluate(async (detectUrl) => {
            const [detect, XLSX] = await Promise.all([import(detectUrl), import('xlsx')]);
            const sheet = XLSX.utils.aoa_to_sheet([
                ['Latitude', 'Longitude', 'UTC_datetime', 'device_id', 'qf_position'],
                [42.1, 8.7, '2024-05-01T00:00:00Z', 'A1', 0],
            ]);
            const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
            return detect.detectTrackingColumnsFromHeaders(rows[0]);
        }, DETECT_URL);
        expect(result.kind).toBe('tracking');
        expect(result.qualityFlagColumns).toEqual(['qf_position']);
    });

    test('multi-sheet workbook: detection runs per sheet independently', async ({ page }) => {
        const result = await page.evaluate(async (detectUrl) => {
            const [detect, XLSX] = await Promise.all([import(detectUrl), import('xlsx')]);
            const wb = XLSX.utils.book_new();
            const s1 = XLSX.utils.aoa_to_sheet([
                ['Latitude', 'Longitude', 'timestamp'],
                [42.1, 8.7, '2024-05-01T00:00:00Z'],
            ]);
            const s2 = XLSX.utils.aoa_to_sheet([
                ['name', 'value'],
                ['foo', 1],
            ]);
            XLSX.utils.book_append_sheet(wb, s1, 'Tracks');
            XLSX.utils.book_append_sheet(wb, s2, 'Meta');
            // Round-trip through a .xlsx buffer, then re-read — exercises the
            // same path DataImportPanel._sniffXlsxCandidate uses.
            const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
            const rt = XLSX.read(buf, { type: 'array' });
            const out = {};
            for (const name of rt.SheetNames) {
                const rows = XLSX.utils.sheet_to_json(rt.Sheets[name], { header: 1, defval: '' });
                out[name] = detect.detectTrackingColumnsFromHeaders(rows[0]);
            }
            return out;
        }, DETECT_URL);
        expect(result.Tracks.kind).toBe('tracking');
        expect(result.Meta.kind).toBe('unknown');
    });
});
