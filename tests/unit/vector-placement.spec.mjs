/**
 * Shapefiles and GeoPackages place their features through projections.js
 * (proj4js), as PROJ does: Mascle's WGS 84 Mercator layers (standard
 * parallel 0 and 34) where their own points are (the sphere formula
 * ShapefileLoader had put them 16–20 km south), a UTM .prj, a GeoPackage
 * layer in Lambert-93; a .prj or GeoPackage system that is not read is
 * refused, saying why. Reference points: tests/fixtures/projections/points.json
 * (tools/projection_tables.py).
 */
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { APP_BASE } from '../helpers/app-base.mjs';

const FIXTURE = new URL('../fixtures/projections/points.json', import.meta.url);
const { points, extra } = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const mascle = extra.filter((e) => e.label.startsWith('Mascle'));
const utm = points.find((p) => p.code === 32632);
const lambert = points.find((p) => p.code === 2154);

const TOKYO =
    'PROJCS["Tokyo_UTM_Zone_54N",GEOGCS["GCS_Tokyo",DATUM["D_Tokyo",SPHEROID["Bessel_1841",6377397.155,299.1528128]],' +
    'PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],' +
    'PARAMETER["False_Easting",500000.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",141.0],' +
    'PARAMETER["Scale_Factor",0.9996],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]';

test.beforeEach(async ({ page }) => {
    await page.goto(`${APP_BASE}/tests/unit/harness.html`);
});

test('a shapefile places its points by its .prj: Mascle Mercator, UTM; an unknown datum is refused', async ({
    page,
}) => {
    const cases = [...mascle.map((e) => ({ prj: e.text, x: e.x, y: e.y })), { prj: utm.wktEsri, x: utm.x, y: utm.y }];
    const r = await page.evaluate(
        async ({ cases, tokyo }) => {
            const { loadShapefile } = await import('../../src/data/loaders/ShapefileLoader.js');
            // A one-point .shp
            const shp = (x, y) => {
                const dv = new DataView(new ArrayBuffer(128));
                dv.setInt32(0, 9994);
                dv.setInt32(24, 64);
                dv.setInt32(28, 1000, true);
                dv.setInt32(32, 1, true);
                dv.setInt32(100, 1);
                dv.setInt32(104, 10);
                dv.setInt32(108, 1, true);
                dv.setFloat64(112, x, true);
                dv.setFloat64(120, y, true);
                return dv.buffer;
            };
            const placed = [];
            for (const c of cases) {
                const data = await loadShapefile({ shp: shp(c.x, c.y), prj: c.prj });
                placed.push(data.features[0].geometry.coordinates);
            }
            const refused = await loadShapefile({ shp: shp(500000, 3900000), prj: tokyo }).then(
                () => 'read',
                (err) => err.message
            );
            return { placed, refused };
        },
        { cases, tokyo: TOKYO }
    );
    const want = [...mascle, utm];
    r.placed.forEach(([lon, lat], i) => {
        expect(lon).toBeCloseTo(want[i].lon, 7);
        expect(lat).toBeCloseTo(want[i].lat, 7);
    });
    // Captain Arutyunov mud volcano at 35.66°N, no longer 35.48°N
    expect(r.placed[0][1]).toBeCloseTo(35.6573, 4);
    expect(r.refused).toBe('datum D_Tokyo: its shift to WGS 84 is not known yet');
});

test('a GeoPackage layer places its points by its system; an undefined Cartesian one is refused', async ({ page }) => {
    const r = await page.evaluate(
        async ({ lambert }) => {
            const { loadGpkgLayer } = await import('../../src/data/loaders/GeoPackageLoader.js');
            await new Promise((resolve, reject) => {
                const s = document.createElement('script');
                s.src = '../../libs/sql.js/sql-wasm.js';
                s.onload = resolve;
                s.onerror = reject;
                document.head.appendChild(s);
            });
            const SQL = await window.initSqlJs({ locateFile: () => '../../libs/sql.js/sql-wasm.wasm' });
            // A GeoPackage point: "GP", version 0, flags (little-endian, no envelope), srs_id, WKB Point
            const point = (srsId, x, y) => {
                const dv = new DataView(new ArrayBuffer(29));
                dv.setUint8(0, 0x47);
                dv.setUint8(1, 0x50);
                dv.setUint8(3, 1);
                dv.setInt32(4, srsId, true);
                dv.setUint8(8, 1);
                dv.setUint32(9, 1, true);
                dv.setFloat64(13, x, true);
                dv.setFloat64(21, y, true);
                return new Uint8Array(dv.buffer);
            };
            const db = new SQL.Database();
            db.run(`CREATE TABLE gpkg_spatial_ref_sys (srs_name TEXT, srs_id INTEGER PRIMARY KEY, organization TEXT,
                organization_coordsys_id INTEGER, definition TEXT, description TEXT)`);
            db.run(`CREATE TABLE gpkg_geometry_columns (table_name TEXT, column_name TEXT, geometry_type_name TEXT,
                srs_id INTEGER, z INTEGER, m INTEGER)`);
            db.run('INSERT INTO gpkg_spatial_ref_sys VALUES (?, ?, ?, ?, ?, ?)', [
                'RGF93 v1 / Lambert-93',
                2154,
                'EPSG',
                2154,
                lambert.wktGdal,
                '',
            ]);
            db.run(
                "INSERT INTO gpkg_spatial_ref_sys VALUES ('Undefined Cartesian SRS', -1, 'NONE', -1, 'undefined', '')"
            );
            for (const [table, srsId, x, y] of [
                ['sites', 2154, lambert.x, lambert.y],
                ['grid', -1, 10, 20],
            ]) {
                db.run(`CREATE TABLE ${table} (fid INTEGER PRIMARY KEY, geom BLOB, name TEXT)`);
                db.run('INSERT INTO gpkg_geometry_columns VALUES (?, ?, ?, ?, 0, 0)', [table, 'geom', 'POINT', srsId]);
                db.run(`INSERT INTO ${table} (geom, name) VALUES (?, 'a')`, [point(srsId, x, y)]);
            }
            const buffer = db.export().buffer;
            db.close();
            const sites = await loadGpkgLayer(buffer.slice(0), 'sites');
            const refused = await loadGpkgLayer(buffer.slice(0), 'grid').then(
                () => 'read',
                (err) => err.message
            );
            return { placed: sites.features[0].geometry.coordinates, refused };
        },
        { lambert: { wktGdal: lambert.wktGdal, x: lambert.x, y: lambert.y } }
    );
    expect(r.placed[0]).toBeCloseTo(lambert.lon, 7);
    expect(r.placed[1]).toBeCloseTo(lambert.lat, 7);
    expect(r.refused).toBe('coordinates in an undefined Cartesian system: not placed');
});
