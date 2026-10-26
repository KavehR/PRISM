/**
 * Geo markers' sampling sites (plugins/metacube/mc-ncbi-sites.js): a
 * species' NCBI sample records that hold a lat/lon become points (at their
 * depth below the sea surface when they give one; a record naming a place
 * without coordinates gives none), read page after page and stoppable; a row
 * of them offers Placement 'Data' (its default) and keeps its points, its
 * species and its look in a project file (src/types/vector-features.js).
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { biosample, standInNcbi } from '../helpers/ncbi.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__geo-markers-harness.html`;
const IMPORTS = importsFor('../../');

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
});

test('coordinates and depths as NCBI records write them', async ({ page }) => {
    await page.goto(HARNESS_URL);
    const r = await page.evaluate(async () => {
        const { latLon, depthMetres } = await import('../../plugins/metacube/mc-ncbi-sites.js');
        return {
            latLon: [
                '43.12 N 6.52 E',
                '40.71 N 74.01 W',
                '26.25 S 104 W',
                '-33.5 151.2',
                '43.12N, 6.52E',
                'missing',
                'not collected',
                '43.12 N 6.52',
                '95 N 10 E',
                '',
            ].map(latLon),
            depth: [
                '5m',
                '150 m',
                '0-10 m',
                '135 meters',
                '0.5 km',
                '20 cm',
                '-5',
                'not applicable',
                '5 m below',
                '',
            ].map(depthMetres),
        };
    });
    expect(r.latLon).toEqual([
        { lat: 43.12, lon: 6.52 },
        { lat: 40.71, lon: -74.01 },
        { lat: -26.25, lon: -104 },
        { lat: -33.5, lon: 151.2 },
        { lat: 43.12, lon: 6.52 },
        null,
        null,
        null,
        null,
        null,
    ]);
    expect(r.depth.slice(0, 7)).toEqual([5, 150, 5, 135, 500, 0.2, 5]);
    expect(r.depth.slice(7).every(Number.isNaN)).toBe(true);
});

test("a record becomes a point with its fields; one without coordinates doesn't", async ({ page }) => {
    await page.goto(HARNESS_URL);
    const docs = [
        biosample(1, {
            lat_lon: '43.12 N 6.52 E',
            depth: '5m',
            strain: 'MED4x',
            geo_loc_name: 'Mediterranean Sea',
            collection_date: '1989-01',
            isolation_source: 'missing',
            env_medium: 'sea water &amp; plankton',
        }),
        biosample(2, { lat_lon: '22.75 N 158 W', geo_loc_name: 'not applicable' }),
        biosample(3, { lat_lon: 'not collected', geo_loc_name: 'USA: Philadelphia, Pennsylvania' }),
    ];
    const r = await page.evaluate(async (docs) => {
        const { siteFeature } = await import('../../plugins/metacube/mc-ncbi-sites.js');
        return docs.map(siteFeature);
    }, docs);
    expect(r[0]).toEqual({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [6.52, 43.12, -5] },
        properties: {
            Record: 'SAMN1',
            Strain: 'MED4x',
            Organism: 'Prochlorococcus marinus',
            Place: 'Mediterranean Sea',
            Collected: '1989-01',
            Source: 'sea water & plankton',
            NCBI: 'https://www.ncbi.nlm.nih.gov/biosample/SAMN1',
        },
    });
    // No depth: no altitude (it stands on the surface); a missing place left out
    expect(r[1].geometry.coordinates).toEqual([-158, 22.75]);
    expect(r[1].properties.Place).toBeUndefined();
    expect(r[2]).toBeNull();
});

test("a species' records are read page after page, as NCBI asks; a fetch stops", async ({ page }) => {
    // 501 records: two pages of NCBI's 500; every third gives no coordinates
    const docs = Array.from({ length: 501 }, (_, i) =>
        biosample(i + 1, { lat_lon: i % 3 === 2 ? 'missing' : `${(i % 80) - 40} N 10 E`, depth: `${i + 1} m` })
    );
    const asked = await standInNcbi(page, { 1219: docs });
    await page.goto(HARNESS_URL);
    const r = await page.evaluate(async () => {
        const { samplingSites } = await import('../../plugins/metacube/mc-ncbi-sites.js');
        const steps = [];
        const t0 = performance.now();
        const sites = await samplingSites({ id: 1219 }, { progress: (done, total) => steps.push([done, total]) });
        const ms = performance.now() - t0;
        // Stopped at once: no point, the fetch refused
        const stop = new AbortController();
        const stopped = samplingSites({ id: 1219 }, { signal: stop.signal }).then(
            () => 'read',
            (err) => err.name
        );
        stop.abort();
        return { count: sites.length, first: sites[0].geometry.coordinates, steps, ms, stopped: await stopped };
    });
    expect(r.count).toBe(334);
    expect(r.first).toEqual([10, -40, -1]);
    expect(r.steps).toEqual([
        [0, 501],
        [500, 501],
        [501, 501],
    ]);
    // Three requests a second at most
    expect(r.ms).toBeGreaterThanOrEqual(2 * 340);
    expect(r.stopped).toBe('AbortError');
    expect(asked[0]).toContain('esearch.fcgi?db=biosample');
    expect(decodeURIComponent(asked[0])).toContain('txid1219[Organism:exp] AND lat_lon[Attribute Name]');
    expect(asked.slice(1, 3).map((q) => new URLSearchParams(q.split('?')[1]).get('retstart'))).toEqual(['0', '500']);
});

test('a row of sampling sites: Placement Data by default, kept in a project file with its species', async ({
    page,
}) => {
    await page.goto(HARNESS_URL);
    const r = await page.evaluate(async () => {
        const { Dataset } = await import('../../src/project/Dataset.js');
        const { saveEntry, entryDataset } = await import('../../src/project/DatasetEntries.js');
        const { typeRegistry } = await import('../../src/types/TypeRegistry.js');
        const features = [
            {
                type: 'Feature',
                geometry: { type: 'Point', coordinates: [6.52, 43.12, -5] },
                properties: { Record: 'A' },
            },
        ];
        const row = new Dataset({
            name: 'Prochlorococcus marinus — NCBI sampling sites',
            dataSpec: 'vector-features',
            dataSource: { type: 'file', format: 'ncbi-biosample' },
            dataMetadata: {
                group: 'Metacube',
                taxon: { source: 'ncbi', id: 1219, name: 'Prochlorococcus marinus' },
                ownHeights: true,
                pointSize: 6,
            },
            localData: { geomType: 'Point', features },
        });
        const placement = typeRegistry
            .get('vector-features')
            .controls(row)
            .find((c) => c.id === 'placement');
        const entry = saveEntry(row);
        const back = entryDataset(entry);
        return {
            placement: { default: placement.default, choices: placement.options.choices.map((c) => c.value) },
            assets: Object.keys(entry.assets || {}),
            metadata: entry.source.dataMetadata,
            source: back.dataSource,
            features: back._localData.features,
        };
    });
    expect(r.placement).toEqual({ default: 'data', choices: ['sea-level', 'surface', 'seabed', 'data'] });
    expect(r.assets).toEqual(['features.json']);
    expect(r.metadata).toMatchObject({
        group: 'Metacube',
        taxon: { source: 'ncbi', id: 1219, name: 'Prochlorococcus marinus' },
        ownHeights: true,
        pointSize: 6,
    });
    expect(r.source).toEqual({ type: 'file', format: 'ncbi-biosample' });
    expect(r.features[0].geometry.coordinates).toEqual([6.52, 43.12, -5]);
});
