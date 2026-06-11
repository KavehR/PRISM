/**
 * Unit tests for src/data/import/csvColumnDetect.js — header heuristics.
 *
 * These run in-browser via Playwright's page.evaluate so the ES module
 * loads through the same baseURL the app uses (no Node ESM gymnastics).
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

// Relative URL resolves against the harness page's location
const HELPER_URL = '../../src/data/import/csvColumnDetect.js?v=test';

test.describe('csvColumnDetect — column-name heuristics', () => {
    // about:blank gives us a barebones page that can dynamic-import an ESM
    test.beforeEach(async ({ page }) => {
        // Same-origin harness: ESM dynamic-import needs a real base URL
        await page.goto(`${APP_BASE}/tests/import/harness.html`);
    });

    test('Yelkouan-style schema: every role detected', async ({ page }) => {
        const result = await page.evaluate(async (url) => {
            const m = await import(url);
            const csv =
                'dataset,device_id,UTC_datetime,Latitude,Longitude,Altitude_m,speed_km_h,direction_deg\n' +
                'A,abc-1,2024-05-01T00:00:00Z,42.1,8.7,3,5.2,180\n';
            return m.detectTrackingColumns(csv);
        }, HELPER_URL);
        expect(result.kind).toBe('tracking');
        expect(result.delimiter).toBe(',');
        expect(result.columnMap).toMatchObject({
            latitude: 'Latitude',
            longitude: 'Longitude',
            datetime: 'UTC_datetime',
            deviceId: 'device_id',
        });
    });

    test('minimal schema (lat,lon,time only): tracking, no deviceId', async ({ page }) => {
        const result = await page.evaluate(async (url) => {
            const m = await import(url);
            const csv = 'lat,lon,time\n42.1,8.7,2024-05-01T00:00:00Z\n';
            return m.detectTrackingColumns(csv);
        }, HELPER_URL);
        expect(result.kind).toBe('tracking');
        expect(result.columnMap.latitude).toBe('lat');
        expect(result.columnMap.longitude).toBe('lon');
        expect(result.columnMap.datetime).toBe('time');
        expect(result.columnMap.deviceId).toBeUndefined();
    });

    test('alt naming (latitude/longitude/timestamp/tag): tracking', async ({ page }) => {
        const result = await page.evaluate(async (url) => {
            const m = await import(url);
            const csv = 'latitude,longitude,timestamp,tag_id\n' + '42.1,8.7,2024-05-01T00:00:00Z,bird-007\n';
            return m.detectTrackingColumns(csv);
        }, HELPER_URL);
        expect(result.kind).toBe('tracking');
        expect(result.columnMap).toMatchObject({
            latitude: 'latitude',
            longitude: 'longitude',
            datetime: 'timestamp',
            deviceId: 'tag_id',
        });
    });

    test('annotated headers ("Lat (deg)", "Long (deg)"): tracking', async ({ page }) => {
        const result = await page.evaluate(async (url) => {
            const m = await import(url);
            const csv = 'Lat (deg);Long (deg);Date Time;Track\n' + '42.1;8.7;2024-05-01T00:00:00Z;A1\n';
            return m.detectTrackingColumns(csv);
        }, HELPER_URL);
        expect(result.kind).toBe('tracking');
        expect(result.delimiter).toBe(';');
        expect(result.columnMap.latitude).toBe('Lat (deg)');
        expect(result.columnMap.longitude).toBe('Long (deg)');
        expect(result.columnMap.datetime).toBe('Date Time');
        expect(result.columnMap.deviceId).toBe('Track');
    });

    test('non-tracking (lat/lon/temperature only): unknown with reason', async ({ page }) => {
        const result = await page.evaluate(async (url) => {
            const m = await import(url);
            const csv = 'lat,lon,temperature\n42.1,8.7,15.6\n';
            return m.detectTrackingColumns(csv);
        }, HELPER_URL);
        expect(result.kind).toBe('unknown');
        expect(result.reason).toMatch(/no time/i);
        expect(result.headers).toEqual(['lat', 'lon', 'temperature']);
    });

    test('no lat/lon at all: unknown', async ({ page }) => {
        const result = await page.evaluate(async (url) => {
            const m = await import(url);
            const csv = 'name,value\nfoo,1\n';
            return m.detectTrackingColumns(csv);
        }, HELPER_URL);
        expect(result.kind).toBe('unknown');
        expect(result.reason).toMatch(/lat\/lon/i);
    });

    test('tab-delimited file: tracking with delimiter=tab', async ({ page }) => {
        const result = await page.evaluate(async (url) => {
            const m = await import(url);
            const csv = 'lat\tlon\ttime\n42.1\t8.7\t2024-05-01T00:00:00Z\n';
            return m.detectTrackingColumns(csv);
        }, HELPER_URL);
        expect(result.kind).toBe('tracking');
        expect(result.delimiter).toBe('\t');
    });

    test('empty input: unknown', async ({ page }) => {
        const result = await page.evaluate(async (url) => {
            const m = await import(url);
            return m.detectTrackingColumns('');
        }, HELPER_URL);
        expect(result.kind).toBe('unknown');
    });
});

test.describe('csvColumnDetect — building blocks', () => {
    test.beforeEach(async ({ page }) => {
        // Same-origin harness: ESM dynamic-import needs a real base URL
        await page.goto(`${APP_BASE}/tests/import/harness.html`);
    });

    test('normalizeHeader strips parens, punctuation, and case', async ({ page }) => {
        const out = await page.evaluate(async (url) => {
            const m = await import(url);
            return ['Lat (deg)', 'Device-ID', 'UTC_datetime', '  longitude  '].map(m.normalizeHeader);
        }, HELPER_URL);
        expect(out).toEqual(['lat', 'device id', 'utc datetime', 'longitude']);
    });

    test('sniffDelimiter prefers the most frequent separator', async ({ page }) => {
        const out = await page.evaluate(async (url) => {
            const m = await import(url);
            return {
                comma: m.sniffDelimiter('a,b,c'),
                semi: m.sniffDelimiter('a;b;c'),
                tab: m.sniffDelimiter('a\tb\tc'),
                tieBreaksToComma: m.sniffDelimiter('a,b;c'),
            };
        }, HELPER_URL);
        expect(out.comma).toBe(',');
        expect(out.semi).toBe(';');
        expect(out.tab).toBe('\t');
        expect(out.tieBreaksToComma).toBe(',');
    });
});

test.describe('csvColumnDetect — quality-flag detection (V2)', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto(`${APP_BASE}/tests/import/harness.html`);
    });

    test('recognizes qf_*, qc_*, *_qf, *_qc headers', async ({ page }) => {
        const out = await page.evaluate(async (url) => {
            const m = await import(url);
            return m.detectQualityFlags([
                'Latitude',
                'Longitude',
                'qf_position',
                'qc_speed',
                'temperature_qc',
                'altitude_qf',
            ]);
        }, HELPER_URL);
        expect(out).toEqual(['qf_position', 'qc_speed', 'temperature_qc', 'altitude_qf']);
    });

    test('recognizes quality_*, flag, qualityflag headers', async ({ page }) => {
        const out = await page.evaluate(async (url) => {
            const m = await import(url);
            return m.detectQualityFlags(['lat', 'lon', 'quality_position', 'flag', 'QualityFlag']);
        }, HELPER_URL);
        expect(out).toEqual(['quality_position', 'flag', 'QualityFlag']);
    });

    test('ignores non-QF headers (quality-ish words in unrelated names)', async ({ page }) => {
        const out = await page.evaluate(async (url) => {
            const m = await import(url);
            // "high_quality_photo" is not a QF column — naive substring
            // matches would grab it; the anchored pattern must reject it.
            return m.detectQualityFlags(['latitude', 'longitude', 'time', 'high_quality_photo', 'metadata']);
        }, HELPER_URL);
        expect(out).toEqual([]);
    });

    test('tracking detection attaches qualityFlagColumns on success', async ({ page }) => {
        const result = await page.evaluate(async (url) => {
            const m = await import(url);
            const csv =
                'Latitude,Longitude,UTC_datetime,device_id,qf_position,temperature_qc\n' +
                '42.1,8.7,2024-05-01T00:00:00Z,A1,0,good\n';
            return m.detectTrackingColumns(csv);
        }, HELPER_URL);
        expect(result.kind).toBe('tracking');
        expect(result.qualityFlagColumns).toEqual(['qf_position', 'temperature_qc']);
    });

    test('unknown detection still returns qualityFlagColumns (for the binding dialog)', async ({ page }) => {
        const result = await page.evaluate(async (url) => {
            const m = await import(url);
            const csv = 'foo,bar,qf_foo\n1,2,0\n';
            return m.detectTrackingColumns(csv);
        }, HELPER_URL);
        expect(result.kind).toBe('unknown');
        expect(result.qualityFlagColumns).toEqual(['qf_foo']);
    });
});

test.describe('csvColumnDetect — detectTrackingColumnsFromHeaders (V2 helper)', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto(`${APP_BASE}/tests/import/harness.html`);
    });

    test('pre-parsed headers: equivalent to CSV-path detection', async ({ page }) => {
        const out = await page.evaluate(async (url) => {
            const m = await import(url);
            const headers = ['Latitude', 'Longitude', 'UTC_datetime', 'device_id'];
            return m.detectTrackingColumnsFromHeaders(headers);
        }, HELPER_URL);
        expect(out.kind).toBe('tracking');
        expect(out.columnMap).toMatchObject({
            latitude: 'Latitude',
            longitude: 'Longitude',
            datetime: 'UTC_datetime',
            deviceId: 'device_id',
        });
        expect(out.qualityFlagColumns).toEqual([]);
    });

    test('empty header list → unknown with reason', async ({ page }) => {
        const out = await page.evaluate(async (url) => {
            const m = await import(url);
            return m.detectTrackingColumnsFromHeaders([]);
        }, HELPER_URL);
        expect(out.kind).toBe('unknown');
        expect(out.reason).toMatch(/header/i);
        expect(out.qualityFlagColumns).toEqual([]);
    });
});
