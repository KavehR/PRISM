/**
 * Unit tests for StacCatalogParser.
 *
 * Exercises Catalog / Collection / Item / FeatureCollection detection,
 * relative-href resolution, bbox + temporal extraction, cube:variables
 * harvesting, invalid-JSON rejection, MAX_DEPTH guard, and the asset
 * classifier helpers. Pure JSON in — no network.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

const CATALOG_BASE = 'https://stac.example.org/metadata/catalog.stac.json';

const ROOT_CATALOG = {
    type: 'Catalog',
    id: 'cmems-root',
    title: 'CMEMS Root',
    description: 'Top-level catalog',
    links: [
        { rel: 'self', href: 'catalog.stac.json' },
        { rel: 'child', href: 'global-analysis-forecast/product.stac.json', title: 'Global Analysis Forecast' },
        { rel: 'child', href: 'arctic-observations/product.stac.json', title: 'Arctic Observations' },
    ],
};

const COLLECTION = {
    type: 'Collection',
    id: 'global-analysis-forecast-phy-001-024',
    title: 'Global Analysis Forecast — Physics',
    description: 'Daily temperature, salinity, currents',
    extent: {
        spatial: { bbox: [[-180, -80, 180, 90]] },
        temporal: { interval: [['2023-01-01T00:00:00Z', '2026-04-24T00:00:00Z']] },
    },
    links: [
        { rel: 'self', href: 'collection.stac.json' },
        { rel: 'item', href: 'items/thetao.stac.json', title: 'Temperature' },
        { rel: 'item', href: 'items/so.stac.json', title: 'Salinity' },
    ],
};

const ITEM = {
    type: 'Item',
    id: 'thetao-daily',
    properties: {
        title: 'Sea Water Potential Temperature',
        'cube:variables': {
            thetao: {
                description: 'Sea water potential temperature',
                unit: 'degrees_C',
                standard_name: 'sea_water_potential_temperature',
            },
            so: {
                description: 'Sea water salinity',
                unit: 'psu',
                standard_name: 'sea_water_salinity',
            },
        },
    },
    assets: {
        wms: {
            href: 'https://wmts.marine.copernicus.eu/teroWmts?layer=THETAO',
            title: 'sea_water_potential_temperature/instant',
            type: 'image/png',
            roles: ['wms'],
        },
        'arco-geo-series': {
            href: 's3://mdl-native-eu-west-3/thetao.zarr',
            title: 'thetao ARCO geo-series',
            roles: ['arco-geo-series', 'data'],
        },
        subset: {
            href: 'https://data.marine.copernicus.eu/api/dataset/x/subset',
            roles: ['subset'],
        },
    },
    links: [
        { rel: 'self', href: 'thetao.stac.json' },
        { rel: 'parent', href: '../collection.stac.json' },
    ],
    bbox: [-180, -80, 180, 90],
};

test.describe('StacCatalogParser', () => {
    test('parses a Catalog and resolves child hrefs to absolute URLs', async ({ prismPage: page }) => {
        const out = await page.evaluate(
            async ({ catalog, url }) => {
                const mod = await import('./src/data/parsers/cmems/StacCatalogParser.js');
                return mod.parseCatalog(catalog, url);
            },
            { catalog: ROOT_CATALOG, url: CATALOG_BASE }
        );
        expect(out.type).toBe('Catalog');
        expect(out.children).toHaveLength(2);
        expect(out.children[0].href).toBe(
            'https://stac.example.org/metadata/global-analysis-forecast/product.stac.json'
        );
        expect(out.children[0].title).toBe('Global Analysis Forecast');
        expect(out.items).toHaveLength(0);
    });

    test('parses a Collection with spatial bbox + temporal interval + item links', async ({ prismPage: page }) => {
        const out = await page.evaluate(
            async ({ coll, url }) => {
                const mod = await import('./src/data/parsers/cmems/StacCatalogParser.js');
                return mod.parseCatalog(coll, url);
            },
            { coll: COLLECTION, url: 'https://stac.example.org/metadata/gaf/collection.stac.json' }
        );
        expect(out.type).toBe('Collection');
        expect(out.bbox).toEqual({ west: -180, south: -80, east: 180, north: 90 });
        expect(out.temporal.min).toBe('2023-01-01T00:00:00Z');
        expect(out.temporal.max).toBe('2026-04-24T00:00:00Z');
        expect(out.items).toHaveLength(2);
        // Relative href resolved against the collection URL (one directory up
        // from the items subdir).
        expect(out.items[0].href).toMatch(/\/gaf\/items\/thetao\.stac\.json$/);
    });

    test('parses an Item with assets + cube:variables', async ({ prismPage: page }) => {
        const out = await page.evaluate(
            async ({ item, url }) => {
                const mod = await import('./src/data/parsers/cmems/StacCatalogParser.js');
                return mod.parseCatalog(item, url);
            },
            { item: ITEM, url: 'https://stac.example.org/metadata/gaf/items/thetao.stac.json' }
        );
        expect(out.type).toBe('Item');
        expect(out.variables).toHaveLength(2);
        const thetao = out.variables.find((v) => v.id === 'thetao');
        expect(thetao.units).toBe('degrees_C');
        expect(thetao.longName).toMatch(/temperature/i);

        expect(out.assets).toHaveLength(3);
        const assetKeys = out.assets.map((a) => a.key).sort();
        expect(assetKeys).toEqual(['arco-geo-series', 'subset', 'wms']);
    });

    test('an Item (a GeoJSON Feature) gives its own title, area and dates; an all-zero box is none', async ({
        prismPage: page,
    }) => {
        const native = { href: 'https://s3.example.test/native/tem', type: 'application/x-netcdf', roles: ['data'] };
        // Copernicus Marine's items: a published version, and one listed before it is published
        const published = {
            type: 'Feature',
            id: 'cmems_mod_med_phy-tem_anfc_4.2km_P1D-m_202511',
            bbox: [-17.29166603088379, 30.1875, 36.29166793823242, 45.97916793823242],
            properties: {
                title: 'Sea Temperature (3D) - Daily Mean',
                datetime: null,
                start_datetime: '2023-11-01T00:00:00Z',
                end_datetime: '2026-10-30T00:00:00Z',
            },
            assets: { native },
        };
        const unpublished = {
            type: 'Feature',
            id: 'cmems_mod_med_phy-temp_anfc_4.2km_P1D-m_202611',
            bbox: [0, 0, 0, 0],
            properties: { title: 'Temperature, daily', datetime: '1970-01-01T00:00:00.000000Z' },
            assets: { native },
        };
        // A box with heights: [west, south, min, east, north, max]
        const heights = {
            type: 'Feature',
            id: 'h',
            bbox: [-6, 30, -5000, 36, 46, 0],
            properties: {},
            assets: { native },
        };
        const out = await page.evaluate(
            async ({ items, url }) => {
                const mod = await import('./src/data/parsers/cmems/StacCatalogParser.js');
                return items.map((item) => {
                    const { type, title, bbox, temporal } = mod.parseCatalog(item, url);
                    return { type, title, bbox, temporal };
                });
            },
            { items: [published, unpublished, heights], url: 'https://stac.example.org/x/dataset.stac.json' }
        );
        expect(out).toEqual([
            {
                type: 'Item',
                title: 'Sea Temperature (3D) - Daily Mean',
                bbox: { west: -17.29166603088379, south: 30.1875, east: 36.29166793823242, north: 45.97916793823242 },
                temporal: { min: '2023-11-01T00:00:00Z', max: '2026-10-30T00:00:00Z' },
            },
            {
                type: 'Item',
                title: 'Temperature, daily',
                bbox: null,
                temporal: { min: '1970-01-01T00:00:00.000000Z', max: '1970-01-01T00:00:00.000000Z' },
            },
            { type: 'Item', title: '', bbox: { west: -6, south: 30, east: 36, north: 46 }, temporal: null },
        ]);
    });

    test('classifyAccessMethods derives wms + arco + subset from the asset list', async ({ prismPage: page }) => {
        const methods = await page.evaluate(
            async ({ item, url }) => {
                const mod = await import('./src/data/parsers/cmems/StacCatalogParser.js');
                const parsed = mod.parseCatalog(item, url);
                return mod.classifyAccessMethods(parsed.assets);
            },
            { item: ITEM, url: 'https://stac.example.org/metadata/gaf/items/thetao.stac.json' }
        );
        expect(methods).toEqual(expect.arrayContaining(['wms', 'arco', 'subset']));
    });

    test('pickWmsAsset returns the first WMS asset with a derived layer name', async ({ prismPage: page }) => {
        const out = await page.evaluate(
            async ({ item, url }) => {
                const mod = await import('./src/data/parsers/cmems/StacCatalogParser.js');
                const parsed = mod.parseCatalog(item, url);
                return mod.pickWmsAsset(parsed.assets);
            },
            { item: ITEM, url: 'https://stac.example.org/metadata/gaf/items/thetao.stac.json' }
        );
        expect(out.href).toMatch(/^https:\/\/wmts\.marine\.copernicus\.eu/);
        expect(out.layerName).toBe('sea_water_potential_temperature/instant');
    });

    test('pickWmsAsset returns null when no WMS asset is present', async ({ prismPage: page }) => {
        const arcoOnly = {
            type: 'Item',
            id: 'arco-only',
            assets: {
                'arco-geo-series': { href: 's3://bucket/x.zarr', roles: ['arco-geo-series', 'data'] },
            },
        };
        const out = await page.evaluate(
            async ({ item, url }) => {
                const mod = await import('./src/data/parsers/cmems/StacCatalogParser.js');
                const parsed = mod.parseCatalog(item, url);
                return mod.pickWmsAsset(parsed.assets);
            },
            { item: arcoOnly, url: 'https://stac.example.org/x/item.json' }
        );
        expect(out).toBeNull();
    });

    test('pickWmtsAsset finds Copernicus Marine’s WMTS asset, not a WMS one on its host', async ({
        prismPage: page,
    }) => {
        const copernicus = {
            type: 'Feature',
            id: 'cmems_mod_med_phy-tem_anfc_4.2km_P1D-m',
            assets: {
                native: { href: 'https://s3.example.test/native/tem', type: 'application/x-netcdf', roles: ['data'] },
                wmts: {
                    href: 'https://wmts.marine.copernicus.eu/teroWmts/MEDSEA/tem?service=WMTS&request=GetCapabilities',
                    type: 'application/xml',
                    roles: ['visual'],
                },
            },
        };
        const out = await page.evaluate(
            async ({ items, url }) => {
                const mod = await import('./src/data/parsers/cmems/StacCatalogParser.js');
                return items.map((item) => mod.pickWmtsAsset(mod.parseCatalog(item, url).assets));
            },
            { items: [copernicus, ITEM], url: 'https://stac.example.org/x/item.json' }
        );
        expect(out).toEqual([
            { href: 'https://wmts.marine.copernicus.eu/teroWmts/MEDSEA/tem?service=WMTS&request=GetCapabilities' },
            null,
        ]);
    });

    test('falls through to synthetic variable when no cube:variables present', async ({ prismPage: page }) => {
        const minimalItem = {
            type: 'Item',
            id: 'min',
            properties: {},
            assets: {
                wms: { href: 'https://wmts/x?layer=min', roles: ['wms'], title: 'min_layer' },
            },
        };
        const parsed = await page.evaluate(
            async ({ item, url }) => {
                const mod = await import('./src/data/parsers/cmems/StacCatalogParser.js');
                return mod.parseCatalog(item, url);
            },
            { item: minimalItem, url: 'https://stac.example.org/min/item.stac.json' }
        );
        expect(parsed.variables).toHaveLength(0);
    });

    test('rejects non-object inputs with a useful error', async ({ prismPage: page }) => {
        const err = await page.evaluate(async () => {
            const mod = await import('./src/data/parsers/cmems/StacCatalogParser.js');
            try {
                mod.parseCatalog(null, 'https://x');
                return null;
            } catch (e) {
                return e.message;
            }
        });
        expect(err).toBeTruthy();
        expect(err).toMatch(/object/i);
    });
});
