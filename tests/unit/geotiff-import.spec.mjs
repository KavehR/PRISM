/**
 * GeoTIFF files as Import Data rows (src/data/import/geotiffImport.js): a
 * row per band of values, in degrees or redrawn from another system (named:
 * EPSG numbers, projections of their own), a picture one row
 * (geotiff-pictures.spec), the others refused saying why (no placement,
 * across 180°); the copy a row reads
 * under the budget (the full data, else the finest overview that fits,
 * else the coarsest at a step; a file without overviews at a step); the
 * dataset a row becomes: a 2-D field placed by its cell edges (a point
 * raster half a cell out from its tie points, a 0–360 grid turned), its
 * values south first, metres lifting as relief.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const IMPORT = '../../src/data/import/geotiffImport.js';
const DIR = `${APP_BASE}/tests/fixtures/geotiff/`;

test.beforeEach(async ({ page }) => {
    await page.goto(`${APP_BASE}/tests/unit/harness.html`);
});

/** In the page: each file's rows at a budget, as [label, description or reason] */
function rowsOf(page, files, budget) {
    return page.evaluate(
        async ({ IMPORT, DIR, files, budget }) => {
            const { geotiffRows } = await import(IMPORT);
            const out = {};
            for (const name of files) {
                const file = new File([await (await fetch(`${DIR}${name}.tif`)).blob()], `${name}.tif`);
                const { rows } = await geotiffRows(file, budget ?? undefined);
                out[name] = rows.map((r) => [r.label, r.kind ? r.description : r.reason]);
            }
            return out;
        },
        { IMPORT, DIR, files, budget }
    );
}

test('a row per band: degrees read, other systems redrawn; a picture one row; no placement, across 180° refused', async ({
    page,
}) => {
    const r = await rowsOf(page, [
        'lonlat',
        'dem_point',
        'bands',
        'overviews',
        'lon360',
        'pacific',
        'utm',
        'rgb',
        'palette',
        'plain',
        'depth',
        'web',
        'ed50',
        'lcc',
        'polar',
        'feet',
    ]);
    expect(r).toEqual({
        lonlat: [['sst', 'sst (degC) · 7 × 5 · ≈ 1 KB']],
        dem_point: [['band 1', 'band 1 (m) · 6 × 4 · ≈ 1 KB']],
        bands: [
            ['temperature', 'temperature · 4 × 3 · ≈ 1 KB'],
            ['salinity', 'salinity · 4 × 3 · ≈ 1 KB'],
            ['oxygen', 'oxygen · 4 × 3 · ≈ 1 KB'],
        ],
        overviews: [['band 1', 'band 1 · 256 × 128 · ≈ 128 KB']],
        lon360: [['band 1', 'band 1 · 36 × 18 · ≈ 3 KB']],
        pacific: [['pacific.tif', 'crosses 180° (the date line): not placed in one piece yet']],
        // Other systems redrawn onto latitude/longitude, named
        utm: [['band 1', 'band 1 · 40 × 30 · redrawn from WGS 84 / UTM zone 32N · ≈ 5 KB']],
        // A picture: one row, all its bands
        rgb: [['picture (RGB)', 'picture (RGB) · 4 × 2 · ≈ 1 KB']],
        palette: [['picture (colour table)', 'picture (colour table) · 4 × 2 · ≈ 1 KB']],
        plain: [['plain.tif', 'no placement (no GeoTIFF tags)']],
        // No band name or unit of its own: the file's description, its vertical system's metres
        depth: [['Sea floor depth', 'Sea floor depth (m) · 3 × 2 · ≈ 1 KB']],
        web: [['band 1', 'band 1 · 6 × 4 · redrawn from WGS 84 / Pseudo-Mercator · ≈ 1 KB']],
        ed50: [['band 1', 'band 1 · 6 × 4 · redrawn from ED50 · ≈ 1 KB']],
        lcc: [['band 1', 'band 1 · 30 × 20 · redrawn from a Lambert conformal conic projection of its own · ≈ 2 KB']],
        polar: [['band 1', 'band 1 · 70 × 23 · redrawn from a polar stereographic projection of its own · ≈ 6 KB']],
        feet: [['band 1', 'band 1 · 8 × 6 · redrawn from a Transverse Mercator projection of its own · ≈ 1 KB']],
    });
});

test('the copy a row reads: the full data, the finest overview that fits, the coarsest at a step', async ({ page }) => {
    // overviews.tif: 256 × 128 values (128 KB), copies 1:2 (32 KB), 1:4 (8 KB), 1:8 (2 KB)
    const at = async (budget, name = 'overviews') => (await rowsOf(page, [name], budget))[name][0][1];
    expect(await at(128 * 1024)).toBe('band 1 · 256 × 128 · ≈ 128 KB');
    expect(await at(128 * 1024 - 1)).toBe("band 1 · 128 × 64 · the file's overview 1:2 · ≈ 32 KB");
    expect(await at(4 * 1024)).toBe("band 1 · 32 × 16 · the file's overview 1:8 · ≈ 2 KB");
    expect(await at(1024)).toBe("band 1 · 16 × 8 · the file's overview 1:8 · 1 value in 2 · ≈ 1 KB");
    // No overviews: the full data at the step that fits (7 × 5 at 2: 4 × 3 values, 48 bytes)
    expect(await at(64, 'lonlat')).toBe('sst (degC) · 4 × 3 · 1 value in 2 · ≈ 1 KB');
});

test('a row becomes a 2-D field placed by its cell edges, south first; metres lift as relief', async ({ page }) => {
    const r = await page.evaluate(
        async ({ IMPORT, DIR }) => {
            const { geotiffRows, geotiffDataset } = await import(IMPORT);
            const read = async (name, budget) => {
                const file = new File([await (await fetch(`${DIR}${name}.tif`)).blob()], `${name}.tif`);
                const { reader, rows } = await geotiffRows(file, budget);
                const ds = await geotiffDataset(reader, rows[0], file.name);
                const { meta, data } = ds.localData.tiles[0];
                return {
                    name: ds.name,
                    dataSpec: ds.dataSpec,
                    relief: ds.fieldMetadata.relief,
                    group: ds.dataMetadata.group,
                    grid: meta.grid,
                    // Edges to 1e-9° (cells of 0.1° add float noise; -0 as 0)
                    bounds: Object.fromEntries(Object.entries(meta.bounds).map(([k, v]) => [k, +v.toFixed(9) + 0])),
                    values: Array.from(data, (v) => (Number.isNaN(v) ? 'NaN' : v)),
                };
            };
            return {
                lonlat: await read('lonlat'),
                dem: await read('dem_point'),
                lon360: await read('lon360'),
                overview: await read('overviews', 32 * 1024),
                depth: await read('depth'),
            };
        },
        { IMPORT, DIR }
    );
    // Rows south first: file row 4 (40–41°N) is the first
    const southFirst = (h, w, f) => {
        const out = [];
        for (let y = h - 1; y >= 0; y--) for (let x = 0; x < w; x++) out.push(f(y, x));
        return out;
    };
    expect(r.lonlat).toMatchObject({
        name: 'lonlat — sst',
        dataSpec: '2d-field',
        relief: 'flat',
        group: 'Imported GeoTIFF',
        grid: { nLon: 7, nLat: 5 },
        bounds: { west: 10, east: 17, south: 40, north: 45 },
    });
    expect(r.lonlat.values).toEqual(southFirst(5, 7, (y, x) => (y === 2 && x === 3 ? 'NaN' : y * 10 + x)));
    // A point raster: the first cell centred on 20°E 38°N, 0.25° cells
    expect(r.dem).toMatchObject({
        relief: 'height',
        bounds: { west: 19.875, east: 21.375, south: 37.125, north: 38.125 },
    });
    expect(r.dem.values).toEqual(southFirst(4, 6, (y, x) => (y * 100 + x) * 0.5 - 10));
    // 0–360 turned at 180°: the columns of 180–360°E first
    expect(r.lon360.bounds).toEqual({ west: -180, east: 180, south: -90, north: 90 });
    expect(r.lon360.values.slice(0, 36)).toEqual(Array.from({ length: 36 }, (_, i) => 1700 + ((i + 18) % 36)));
    // The 1:2 overview read whole: each 2 × 2 block's first cell
    expect(r.overview).toMatchObject({
        grid: { nLon: 128, nLat: 64 },
        bounds: { west: 0, east: 25.6, south: 0, north: 12.8 },
    });
    expect(r.overview.values.slice(0, 3)).toEqual([126000, 126002, 126004]);
    // A depth system (MSL depth): metres down lie as depths
    expect(r.depth).toMatchObject({ name: 'depth — Sea floor depth', relief: 'depth' });
});
