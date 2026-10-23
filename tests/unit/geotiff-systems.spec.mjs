/**
 * GeoTIFFs in other coordinate systems (tests/fixtures/geotiff,
 * tools/geotiff_fixtures.py): a file's geo keys read as the system GDAL wrote
 * (EPSG numbers; projections and datums of their own, a linear unit in US
 * survey feet), placing its cell centres where PROJ does
 * (systems.json); redrawn onto latitude/longitude, each node holding the
 * value of the source cell it falls in (NaN outside it), a pole inside a
 * grid opening its box to every longitude.
 */
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { APP_BASE } from '../helpers/app-base.mjs';

const IMPORT = '../../src/data/import/geotiffImport.js';
const DIR = `${APP_BASE}/tests/fixtures/geotiff/`;
const SYSTEMS = JSON.parse(fs.readFileSync(new URL('../fixtures/geotiff/systems.json', import.meta.url), 'utf8'));

test.beforeEach(async ({ page }) => {
    await page.goto(`${APP_BASE}/tests/unit/harness.html`);
});

test("a file's geo keys place its cells as PROJ does: EPSG numbers, its own projection, datum and feet", async ({
    page,
}) => {
    const r = await page.evaluate(
        async ({ IMPORT, DIR, SYSTEMS }) => {
            const { geotiffRows } = await import(IMPORT);
            const out = {};
            for (const [name, { points }] of Object.entries(SYSTEMS)) {
                const file = new File([await (await fetch(`${DIR}${name}.tif`)).blob()], `${name}.tif`);
                const { crs } = (await geotiffRows(file)).rows[0].grid.system;
                out[name] = points.map((p) => {
                    const [lon, lat] = crs.toLonLat(p.x, p.y);
                    return Math.max(Math.abs(lon - p.lon), Math.abs(lat - p.lat));
                });
            }
            return out;
        },
        { IMPORT, DIR, SYSTEMS }
    );
    expect(Object.keys(r)).toEqual(['utm', 'web', 'ed50', 'lcc', 'polar', 'feet']);
    // Within 1e-7° (a centimetre) of PROJ
    for (const [name, misses] of Object.entries(r)) expect(Math.max(...misses), name).toBeLessThan(1e-7);
});

test('redrawn onto latitude/longitude: each node the value of the cell it falls in; a pole opens the box', async ({
    page,
}) => {
    const r = await page.evaluate(
        async ({ IMPORT, DIR, names }) => {
            const { geotiffRows, geotiffDataset } = await import(IMPORT);
            const out = {};
            for (const name of names) {
                const file = new File([await (await fetch(`${DIR}${name}.tif`)).blob()], `${name}.tif`);
                const { reader, rows } = await geotiffRows(file);
                const row = rows[0];
                const { lats, lons, redraw } = row.plan;
                const { x0, y0, dx, dy, width, height } = redraw.source;
                const { crs } = row.grid.system;
                const ds = await geotiffDataset(reader, row, file.name);
                const { data } = ds.localData.tiles[0];
                // Each node against the cell it falls in, away from cell edges (positions between exact
                // ones are interpolated within 0.01 cell); the tile's rows run south first
                let checked = 0;
                let outside = 0;
                const wrong = [];
                lats.forEach((lat, j) => {
                    lons.forEach((lon, i) => {
                        const [x, y] = crs.fromLonLat(lon, lat);
                        const [u, v] = [(x - x0) / dx, (y - y0) / dy];
                        const got = data[(lats.length - 1 - j) * lons.length + i];
                        const edge = Math.min(u - Math.floor(u), Math.ceil(u) - u, v - Math.floor(v), Math.ceil(v) - v);
                        if (edge < 0.02) return;
                        if (u > 0 && u < width && v > 0 && v < height) {
                            checked++;
                            const want = Math.floor(v) * 100 + Math.floor(u);
                            if (got !== want) wrong.push({ i, j, got, want });
                        } else {
                            outside++;
                            if (got === got) wrong.push({ i, j, got, want: NaN });
                        }
                    });
                });
                out[name] = {
                    nodes: lats.length * lons.length,
                    checked,
                    outside,
                    wrong: wrong.slice(0, 5),
                    box: row.grid.box,
                };
            }
            return out;
        },
        { IMPORT, DIR, names: ['utm', 'web', 'ed50', 'lcc', 'polar', 'feet'] }
    );
    for (const [name, { nodes, checked, outside, wrong }] of Object.entries(r)) {
        expect(wrong, name).toEqual([]);
        // About 8% of nodes lie within 0.02 cell of an edge and are skipped
        expect(checked + outside, name).toBeGreaterThan(0.85 * nodes);
        expect(checked, name).toBeGreaterThan(0);
    }
    // UTM, Web Mercator, ED50 and feet fill their boxes; a conic's and the polar grid's corners lie outside
    expect(r.utm.outside).toBe(0);
    expect(r.lcc.outside).toBeGreaterThan(0);
    // The pole inside: every longitude, up to 90°N
    expect(r.polar.box).toMatchObject({ west: -180, east: 180, north: 90 });
    expect(r.polar.box.south).toBeCloseTo(77.037, 3);
});
