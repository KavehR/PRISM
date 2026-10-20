/**
 * A WCS coverage's GeoTIFF rows run north first or south first. EMODnet places
 * its image with a ModelTransformation, Rasdaman with ModelTiepoint +
 * ModelPixelScale: the decoder tells north-up from where the file's origin
 * lies, so either kind is drawn north up (visual check P10-09).
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__geotiff-harness.html`;

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script src="${APP_BASE}/libs/geotiff/geotiff.min.js"></script>`,
        })
    );
    await page.goto(HARNESS_URL);
});

test('a GeoTIFF is north-up when its origin is the north edge, whichever tags place it', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { decodeCoverage } = await import('../../src/data/decoders/GeoTIFFDecoder.js');
        // 2 × 2 cells, 1° each: the first row in the file holds 10, the second -5
        const values = Float32Array.from([10, 10, -5, -5]);
        // A geographic key, or the writer ties the image at 180°W 90°N
        const tiff = (tags) =>
            window.GeoTIFF.writeArrayBuffer(values, { height: 2, width: 2, GeographicTypeGeoKey: 4326, ...tags });
        const files = {
            // EMODnet: row 0 at 44°N, rows step south
            transform: tiff({ ModelTransformation: [1, 0, 0, 5, 0, -1, 0, 44, 0, 0, 0, 0, 0, 0, 0, 1] }),
            // Rasdaman: the north-west corner tied, a positive pixel scale
            tiepoint: tiff({ ModelTiepoint: [0, 0, 0, 5, 44, 0], ModelPixelScale: [1, 1, 0] }),
            // Rows from the south edge up
            southFirst: tiff({ ModelTransformation: [1, 0, 0, 5, 0, 1, 0, 42, 0, 0, 0, 0, 0, 0, 0, 1] }),
        };
        const out = {};
        for (const [name, buf] of Object.entries(files)) {
            const d = await decodeCoverage(buf);
            out[name] = { northUp: d.northUp, south: d.bbox.south, north: d.bbox.north };
        }
        return out;
    });
    expect(r.transform).toEqual({ northUp: true, south: 42, north: 44 });
    expect(r.tiepoint).toEqual({ northUp: true, south: 42, north: 44 });
    expect(r.southFirst).toEqual({ northUp: false, south: 42, north: 44 });
});
