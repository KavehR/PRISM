/**
 * Coordinate systems (src/data/projections.js, proj4js) place points as PROJ
 * does: every system PRISM knows by number, read by its number, its ESRI
 * .prj text and its GDAL WKT text; texts proj4js reads itself, fixed where
 * it misreads ESRI's forms (Mascle's Mercator .prj files, a north polar
 * stereographic, OGC's Mercator_2SP, an ED50 text given the table's shift).
 * Reference points: tests/fixtures/projections/points.json, written with the
 * table by tools/projection_tables.py (PROJ through pyproj). Then what is
 * refused, and why.
 */
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { APP_BASE } from '../helpers/app-base.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__projections-harness.html`;
const FIXTURE = new URL('../fixtures/projections/points.json', import.meta.url);
const { points, extra } = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8">' })
    );
    await page.goto(HARNESS_URL);
});

/** In the page: each case read and its point placed both ways, the larger miss in metres (or why it failed) */
function misses(page, cases) {
    return page.evaluate(async (cases) => {
        const { coordinateSystem } = await import('../../src/data/projections.js');
        const metres = (lon1, lat1, lon2, lat2) =>
            Math.hypot((lon1 - lon2) * Math.cos((lat1 * Math.PI) / 180), lat1 - lat2) * 111320;
        return cases.map(({ label, def, p, geographic }) => {
            try {
                const crs = coordinateSystem(def);
                const [lon, lat] = crs.toLonLat(p.x, p.y);
                const [x, y] = crs.fromLonLat(p.lon, p.lat);
                const fwd = geographic ? metres(x, y, p.x, p.y) : Math.hypot(x - p.x, y - p.y);
                return { label, miss: Math.max(metres(lon, lat, p.lon, p.lat), fwd) };
            } catch (err) {
                return { label, failed: err.message };
            }
        });
    }, cases);
}

const far = (rows) => rows.filter((r) => !(r.miss < 0.01));

test('every system known by number places its point as PROJ does, by number, ESRI text and GDAL text', async ({
    page,
}) => {
    const cases = points.flatMap((p) =>
        [
            ['number', p.code],
            ['ESRI', p.wktEsri],
            ['GDAL', p.wktGdal],
        ]
            .filter(([, def]) => def)
            .map(([route, def]) => ({ label: `EPSG:${p.code} ${p.name} (${route})`, def, p, geographic: p.geographic }))
    );
    expect(cases.length).toBeGreaterThan(400);
    // Within a centimetre both ways
    expect(far(await misses(page, cases))).toEqual([]);
});

test('texts proj4js reads itself: Mascle Mercator, north polar stereographic, Mercator_2SP, ED50 shifted', async ({
    page,
}) => {
    const cases = extra.map((e) => ({ label: e.label, def: e.text, p: e, geographic: false }));
    expect(cases.length).toBe(5);
    expect(far(await misses(page, cases))).toEqual([]);
    // Mascle's mud volcano lies where PROJ puts it: 35.66°N (ShapefileLoader's sphere formula said 35.48°N)
    const arutyunov = extra.find((e) => /Arutyunov/.test(e.label));
    expect(arutyunov.lat).toBeCloseTo(35.6573, 4);
});

test('what is refused says why; degrees on WGS 84 come back as they are', async ({ page }) => {
    const ntf = points.find((p) => p.code === 27572).wktEsri;
    const r = await page.evaluate(
        async ({ ntf }) => {
            const { coordinateSystem } = await import('../../src/data/projections.js');
            const why = (def) => {
                try {
                    return `read: ${coordinateSystem(def).name}`;
                } catch (err) {
                    return err.message;
                }
            };
            const tokyo =
                'PROJCS["Tokyo_UTM_Zone_54N",GEOGCS["GCS_Tokyo",DATUM["D_Tokyo",SPHEROID["Bessel_1841",' +
                '6377397.155,299.1528128]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],' +
                'PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000.0],PARAMETER["False_Northing",0.0],' +
                'PARAMETER["Central_Meridian",141.0],PARAMETER["Scale_Factor",0.9996],' +
                'PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]';
            const assumed =
                'GEOGCS["GCS_Assumed_Geographic_1",DATUM["D_North_American_1927",SPHEROID["Clarke_1866",' +
                '6378206.4,294.9786982]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';
            const wgs84 = coordinateSystem(4326);
            const etrs89 = coordinateSystem('EPSG:4258');
            return {
                tokyo: why(tokyo),
                // NTF (Paris) Lambert II under a name the table lacks: its angles are grads
                grads: why(ntf.replace('NTF_Paris_Lambert_Zone_II', 'My_Lambert')),
                ntfByName: why(ntf),
                unknownCode: why('EPSG:4807'),
                garbage: why('hello'),
                assumed: why(assumed),
                proj: why('+proj=utm +zone=33 +datum=WGS84 +units=m +no_defs'),
                same: [wgs84.toLonLat(12.5, 41.9), etrs89.toLonLat(12.5, 41.9), wgs84.geographic],
            };
        },
        { ntf }
    );
    expect(r.tokyo).toBe('datum D_Tokyo: its shift to WGS 84 is not known yet');
    expect(r.grads).toBe('angles in grads: not read yet');
    expect(r.ntfByName).toBe('read: NTF_Paris_Lambert_Zone_II');
    expect(r.unknownCode).toBe('EPSG:4807: not known yet');
    expect(r.garbage).toBe('hello: not read');
    expect(r.assumed).toBe('read: GCS_Assumed_Geographic_1');
    expect(r.proj).toBe('read: +proj=utm +zone=33 +datum=WGS84 +units=m +no_defs');
    expect(r.same).toEqual([[12.5, 41.9], [12.5, 41.9], true]);
});
