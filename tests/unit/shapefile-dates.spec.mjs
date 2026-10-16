/**
 * A shapefile whose records date themselves over Year / Month / Day /
 * Time_hhmms columns (Mascle's earthquake catalogues) gives each feature
 * that one time (epoch ms, UTC), so the timeline reveals them in order;
 * other date columns (the drill sites' DAY / MONTH / YEAR) stay untimed.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

test('a date split over Year / Month / Day / Time_hhmms is the feature time', async ({ page }) => {
    await page.goto(`${APP_BASE}/tests/unit/harness.html`);
    const r = await page.evaluate(async () => {
        const { loadShapefile } = await import('../../src/data/loaders/ShapefileLoader.js');
        // An in-memory point shapefile: .shp (one 2-D point per record) and .dbf (numeric fields)
        const shapefile = (names, records) => {
            const n = records.length;
            const shp = new DataView(new ArrayBuffer(100 + n * 28));
            shp.setInt32(0, 9994);
            shp.setInt32(24, (100 + n * 28) / 2);
            shp.setInt32(28, 1000, true);
            shp.setInt32(32, 1, true);
            records.forEach((_, i) => {
                const o = 100 + i * 28;
                shp.setInt32(o, i + 1);
                shp.setInt32(o + 4, 10);
                shp.setInt32(o + 8, 1, true);
                shp.setFloat64(o + 12, 20 + i, true);
                shp.setFloat64(o + 20, 35 + i, true);
            });
            const width = 16;
            const recLen = 1 + names.length * width;
            const headLen = 32 + names.length * 32 + 1;
            const dbf = new Uint8Array(headLen + n * recLen + 1);
            const dv = new DataView(dbf.buffer);
            dbf[0] = 3;
            dv.setUint32(4, n, true);
            dv.setUint16(8, headLen, true);
            dv.setUint16(10, recLen, true);
            names.forEach((name, f) => {
                const o = 32 + f * 32;
                for (let c = 0; c < name.length; c++) dbf[o + c] = name.charCodeAt(c);
                dbf[o + 11] = 'N'.charCodeAt(0);
                dbf[o + 16] = width;
                dbf[o + 17] = 6;
            });
            dbf[headLen - 1] = 0x0d;
            records.forEach((values, i) => {
                const o = headLen + i * recLen;
                dbf[o] = 0x20;
                values.forEach((v, f) => {
                    const text = v.toFixed(6).padStart(width, ' ');
                    for (let c = 0; c < width; c++) dbf[o + 1 + f * width + c] = text.charCodeAt(c);
                });
            });
            dbf[dbf.length - 1] = 0x1a;
            return { shp: shp.buffer, dbf: dbf.buffer };
        };
        const quakes = await loadShapefile(
            shapefile(
                ['Year', 'Month', 'Day', 'Time_hhmms', 'Magnitude'],
                [
                    [1974, 1, 3, 73947.3, 5.1],
                    [1974, 2, 1, 102.4, 4.2],
                    [2011, 3, 16, 235958.5, 6.0],
                ]
            )
        );
        const sites = await loadShapefile(shapefile(['YEAR', 'MONTH', 'DAY'], [[1975, 6, 1]]));
        return { quakes: quakes.features.map((f) => f.properties.time), site: sites.features[0].properties.time };
    });
    expect(r.quakes).toEqual([
        Date.UTC(1974, 0, 3, 7, 39, 47, 300),
        Date.UTC(1974, 1, 1, 0, 1, 2, 400),
        Date.UTC(2011, 2, 16, 23, 59, 58, 500),
    ]);
    expect(r.site).toBeUndefined();
});
