/**
 * GeoTIFF files read as GDAL wrote them (tests/fixtures/geotiff,
 * tools/geotiff_fixtures.py), through GeoTIFFReader (geotiff.js in a
 * worker): each image's shape and kind (the full data, its overviews), the
 * placement tags and geo keys, GDAL's band names, units, scale and offset,
 * the no-data value; windows at steps from strips and across tiles, no data
 * NaN, a band unpacked, a band of three, an overview's own values; a
 * read after the worker stopped.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const READER = '../../src/data/decoders/GeoTIFFReader.js';
const DIR = `${APP_BASE}/tests/fixtures/geotiff/`;

/** f over the rows and columns chosen at a step, row by row */
function cells([x0, y0, x1, y1], step, f) {
    const out = [];
    for (let y = y0; y < y1; y += step) for (let x = x0; x < x1; x += step) out.push(f(y, x));
    return out;
}

test.beforeEach(async ({ page }) => {
    await page.goto(`${APP_BASE}/tests/unit/harness.html`);
});

test("a file's images, placement, bands and no-data value", async ({ page }) => {
    const r = await page.evaluate(
        async ({ READER, DIR }) => {
            const { GeoTIFFReader } = await import(READER);
            const out = {};
            for (const name of ['lonlat', 'dem_point', 'bands', 'overviews', 'depth']) {
                const tif = await GeoTIFFReader.open(await (await fetch(`${DIR}${name}.tif`)).blob());
                out[name] = {
                    images: tif.images.map((i) => [i.width, i.height, i.tiled, i.samples, i.overview]),
                    first: { ...tif.images[0] },
                    keys: tif.geo.keys && {
                        model: tif.geo.keys.GTModelTypeGeoKey,
                        raster: tif.geo.keys.GTRasterTypeGeoKey,
                        geographic: tif.geo.keys.GeographicTypeGeoKey,
                        vertical: tif.geo.keys.VerticalCSTypeGeoKey,
                    },
                    tiepoint: tif.geo.tiepoint,
                    scale: tif.geo.scale,
                    noData: tif.noData,
                    bands: tif.bands,
                    description: tif.description,
                };
            }
            return out;
        },
        { READER, DIR }
    );
    expect(r.lonlat.images).toEqual([[7, 5, false, 1, false]]);
    expect(r.lonlat.first).toMatchObject({ bits: [32], formats: [3], photometric: 1, compression: 8 });
    expect(r.lonlat.keys).toEqual({ model: 2, raster: 1, geographic: 4326 });
    expect(r.lonlat.tiepoint).toEqual([0, 0, 0, 10, 45, 0]);
    expect(r.lonlat.scale).toEqual([1, 1, 0]);
    expect(r.lonlat.noData).toBe(-9999);
    expect(r.lonlat.bands).toEqual([{ description: 'sst', unit: 'degC', scale: null, offset: null }]);

    // A point raster: its tie point the first cell's centre; Int16 packed as metres
    expect(r.dem_point.keys.raster).toBe(2);
    expect(r.dem_point.tiepoint).toEqual([0, 0, 0, 20, 38, 0]);
    expect(r.dem_point.first).toMatchObject({ bits: [16], formats: [2] });
    expect(r.dem_point.noData).toBeNull();
    expect(r.dem_point.bands).toEqual([{ description: '', unit: 'm', scale: 0.5, offset: -10 }]);

    expect(r.bands.bands.map((b) => b.description)).toEqual(['temperature', 'salinity', 'oxygen']);
    expect(r.bands.images).toEqual([[4, 3, false, 3, false]]);

    // Tiled, with three reduced copies
    expect(r.overviews.images).toEqual([
        [256, 128, true, 1, false],
        [128, 64, true, 1, true],
        [64, 32, true, 1, true],
        [32, 16, true, 1, true],
    ]);
    expect(r.overviews.first).toMatchObject({ tileWidth: 64, tileHeight: 64 });

    // A vertical system of its own (MSL depth) and an image description; none in the others
    expect(r.depth.keys).toEqual({ model: 2, raster: 1, geographic: 4326, vertical: 5715 });
    expect(r.depth.description).toBe('Sea floor depth');
    expect(r.lonlat.description).toBe('');
});

test('windows at steps: strips, across tiles, no data NaN, unpacked, a band of three, an overview', async ({
    page,
}) => {
    const reads = {
        lonlat: { image: 0, band: 0, window: [0, 0, 7, 5], step: 1 },
        lonlatStep: { image: 0, band: 0, window: [1, 0, 7, 5], step: 2 },
        dem: { image: 0, band: 0, window: [0, 0, 6, 4], step: 1 },
        bands: { image: 0, band: 2, window: [1, 1, 4, 3], step: 1 },
        tiles: { image: 0, band: 0, window: [10, 5, 200, 100], step: 7 },
        overview: { image: 2, band: 0, window: [0, 0, 64, 32], step: 1 },
    };
    const files = {
        lonlat: 'lonlat',
        lonlatStep: 'lonlat',
        dem: 'dem_point',
        bands: 'bands',
        tiles: 'overviews',
        overview: 'overviews',
    };
    const r = await page.evaluate(
        async ({ READER, DIR, reads, files }) => {
            const { GeoTIFFReader } = await import(READER);
            const out = {};
            for (const [name, { image, band, window, step }] of Object.entries(reads)) {
                const tif = await GeoTIFFReader.open(await (await fetch(`${DIR}${files[name]}.tif`)).blob());
                const { values, width, height } = await tif.read(image, band, window, step);
                out[name] = { values: Array.from(values, (v) => (Number.isNaN(v) ? 'NaN' : v)), width, height };
            }
            return out;
        },
        { READER, DIR, reads, files }
    );
    const sst = (y, x) => (y === 2 && x === 3 ? 'NaN' : y * 10 + x);
    expect(r.lonlat).toEqual({ values: cells([0, 0, 7, 5], 1, sst), width: 7, height: 5 });
    expect(r.lonlatStep).toEqual({ values: cells([1, 0, 7, 5], 2, sst), width: 3, height: 3 });
    expect(r.dem.values).toEqual(cells([0, 0, 6, 4], 1, (y, x) => (y * 100 + x) * 0.5 - 10));
    expect(r.bands.values).toEqual(cells([1, 1, 4, 3], 1, (y, x) => 200 + y * 10 + x));
    // Rows and columns crossing 64-cell tiles at a step of 7
    expect(r.tiles).toEqual({ values: cells([10, 5, 200, 100], 7, (y, x) => y * 1000 + x), width: 28, height: 14 });
    // The 1:4 overview: each 4 × 4 block's first cell
    expect(r.overview.values).toEqual(cells([0, 0, 64, 32], 1, (y, x) => 4 * y * 1000 + 4 * x));
});

test('the worker stopped (as after a minute without work): the next read starts another', async ({ page }) => {
    const r = await page.evaluate(
        async ({ READER, DIR }) => {
            const { GeoTIFFReader, stopGeoTIFFWorker } = await import(READER);
            const tif = await GeoTIFFReader.open(await (await fetch(`${DIR}bands.tif`)).blob());
            const first = Array.from((await tif.read(0, 1, [0, 0, 4, 3])).values);
            stopGeoTIFFWorker();
            const again = Array.from((await tif.read(0, 1, [0, 0, 4, 3])).values);
            return { first, again };
        },
        { READER, DIR }
    );
    expect(r.first).toEqual(cells([0, 0, 4, 3], 1, (y, x) => 100 + y * 10 + x));
    expect(r.again).toEqual(r.first);
});
