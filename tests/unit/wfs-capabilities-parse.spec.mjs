/**
 * Unit tests for src/data/parsers/wfs/WfsCapabilitiesParser.js — the WFS
 * GetCapabilities XML parser that underpins the WFSAdapter.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const MOD_URL = '../../src/data/parsers/wfs/WfsCapabilitiesParser.js?v=test';
const SERVICE_URL = 'https://example.org/geoserver/wfs';

async function parse(page, xmlText, serviceUrl = SERVICE_URL) {
    return await page.evaluate(
        async ({ url, text, svc }) => {
            const m = await import(url);
            return m.parseCapabilities(text, svc);
        },
        { url: MOD_URL, text: xmlText, svc: serviceUrl }
    );
}

async function pickFmt(page, formats) {
    return await page.evaluate(
        async ({ url, input }) => {
            const m = await import(url);
            return m.pickJsonOutputFormat(input);
        },
        { url: MOD_URL, input: formats }
    );
}

test.describe('WfsCapabilitiesParser — WFS GetCapabilities XML parsing', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto(`${APP_BASE}/tests/unit/harness.html`);
    });

    test('2.0.0 basic: feature type with WGS84BoundingBox (lon-first)', async ({ page }) => {
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<WFS_Capabilities version="2.0.0" xmlns="http://www.opengis.net/wfs/2.0" xmlns:ows="http://www.opengis.net/ows/1.1">
    <ows:ServiceIdentification>
        <ows:Title>Test WFS</ows:Title>
        <ows:Abstract>demo</ows:Abstract>
    </ows:ServiceIdentification>
    <ows:OperationsMetadata>
        <ows:Operation name="GetFeature">
            <ows:Parameter name="outputFormat">
                <ows:AllowedValues>
                    <ows:Value>application/gml+xml; version=3.2</ows:Value>
                    <ows:Value>application/json</ows:Value>
                    <ows:Value>text/xml; subtype=gml/3.2</ows:Value>
                </ows:AllowedValues>
            </ows:Parameter>
        </ows:Operation>
    </ows:OperationsMetadata>
    <FeatureTypeList>
        <FeatureType>
            <Name>topp:states</Name>
            <Title>US States</Title>
            <Abstract>Polygonal states of the USA</Abstract>
            <DefaultCRS>urn:ogc:def:crs:EPSG::4326</DefaultCRS>
            <OtherCRS>urn:ogc:def:crs:EPSG::3857</OtherCRS>
            <ows:WGS84BoundingBox>
                <ows:LowerCorner>-124.7 24.5</ows:LowerCorner>
                <ows:UpperCorner>-66.9 49.4</ows:UpperCorner>
            </ows:WGS84BoundingBox>
            <ows:Keywords>
                <ows:Keyword>states</ows:Keyword>
                <ows:Keyword>usa</ows:Keyword>
            </ows:Keywords>
        </FeatureType>
    </FeatureTypeList>
</WFS_Capabilities>`;
        const result = await parse(page, xml);

        expect(result.version).toBe('2.0.0');
        expect(result.service.title).toBe('Test WFS');
        expect(result.featureTypes).toHaveLength(1);

        const ft = result.featureTypes[0];
        expect(ft.name).toBe('topp:states');
        expect(ft.title).toBe('US States');
        expect(ft.defaultCrs).toBe('urn:ogc:def:crs:EPSG::4326');
        expect(ft.otherCrs).toContain('urn:ogc:def:crs:EPSG::3857');

        // WGS84BoundingBox is always lon-first: west=-124.7, south=24.5.
        expect(ft.bbox.west).toBeCloseTo(-124.7);
        expect(ft.bbox.south).toBeCloseTo(24.5);
        expect(ft.bbox.east).toBeCloseTo(-66.9);
        expect(ft.bbox.north).toBeCloseTo(49.4);

        expect(ft.keywords).toEqual(expect.arrayContaining(['states', 'usa']));

        // outputFormats harvested from OperationsMetadata.
        expect(result.outputFormats).toEqual(
            expect.arrayContaining(['application/json', 'application/gml+xml; version=3.2'])
        );
    });

    test('1.1.0 fallback: DefaultSRS + OtherSRS resolved', async ({ page }) => {
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<WFS_Capabilities version="1.1.0" xmlns="http://www.opengis.net/wfs" xmlns:ows="http://www.opengis.net/ows">
    <ows:ServiceIdentification>
        <ows:Title>Legacy WFS</ows:Title>
    </ows:ServiceIdentification>
    <FeatureTypeList>
        <FeatureType>
            <Name>cite:Lakes</Name>
            <Title>Lakes</Title>
            <DefaultSRS>urn:x-ogc:def:crs:EPSG:4326</DefaultSRS>
            <OtherSRS>EPSG:3857</OtherSRS>
            <ows:WGS84BoundingBox>
                <ows:LowerCorner>-180 -90</ows:LowerCorner>
                <ows:UpperCorner>180 90</ows:UpperCorner>
            </ows:WGS84BoundingBox>
        </FeatureType>
    </FeatureTypeList>
</WFS_Capabilities>`;
        const result = await parse(page, xml);
        expect(result.version).toBe('1.1.0');
        expect(result.featureTypes).toHaveLength(1);
        const ft = result.featureTypes[0];
        expect(ft.defaultCrs).toBe('urn:x-ogc:def:crs:EPSG:4326');
        expect(ft.otherCrs).toContain('EPSG:3857');
        expect(ft.bbox).toEqual({ west: -180, south: -90, east: 180, north: 90 });
    });

    test('WGS84BoundingBox preferred over generic ows:BoundingBox', async ({ page }) => {
        // Server emits BOTH — WGS84 wins because it's always lon-first and
        // avoids the axis-order footgun on urn:ogc:def:crs:EPSG::4326.
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<WFS_Capabilities version="2.0.0" xmlns="http://www.opengis.net/wfs/2.0" xmlns:ows="http://www.opengis.net/ows/1.1">
    <FeatureTypeList>
        <FeatureType>
            <Name>test:points</Name>
            <Title>Points</Title>
            <DefaultCRS>urn:ogc:def:crs:EPSG::4326</DefaultCRS>
            <ows:WGS84BoundingBox>
                <ows:LowerCorner>10 20</ows:LowerCorner>
                <ows:UpperCorner>30 40</ows:UpperCorner>
            </ows:WGS84BoundingBox>
            <ows:BoundingBox crs="urn:ogc:def:crs:EPSG::4326">
                <ows:LowerCorner>999 999</ows:LowerCorner>
                <ows:UpperCorner>-999 -999</ows:UpperCorner>
            </ows:BoundingBox>
        </FeatureType>
    </FeatureTypeList>
</WFS_Capabilities>`;
        const result = await parse(page, xml);
        const ft = result.featureTypes[0];
        expect(ft.bbox).toEqual({ west: 10, south: 20, east: 30, north: 40 });
    });

    test('generic ows:BoundingBox with lat-first EPSG:4326 flips axes', async ({ page }) => {
        // WGS84BoundingBox absent; fall back to generic BoundingBox.
        // urn:ogc:def:crs:EPSG::4326 is lat-first in WFS 2.0.0 — LowerCorner
        // (lat_south, lon_west) = (20, 10), UpperCorner (40, 30).
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<WFS_Capabilities version="2.0.0" xmlns="http://www.opengis.net/wfs/2.0" xmlns:ows="http://www.opengis.net/ows/1.1">
    <FeatureTypeList>
        <FeatureType>
            <Name>test:latfirst</Name>
            <Title>Lat-first layer</Title>
            <DefaultCRS>urn:ogc:def:crs:EPSG::4326</DefaultCRS>
            <ows:BoundingBox crs="urn:ogc:def:crs:EPSG::4326">
                <ows:LowerCorner>20 10</ows:LowerCorner>
                <ows:UpperCorner>40 30</ows:UpperCorner>
            </ows:BoundingBox>
        </FeatureType>
    </FeatureTypeList>
</WFS_Capabilities>`;
        const result = await parse(page, xml);
        const ft = result.featureTypes[0];
        expect(ft.bbox).toEqual({ west: 10, south: 20, east: 30, north: 40 });
    });

    test('outputFormats harvest tolerates unprefixed OWS namespaces', async ({ page }) => {
        // Some servers drop the ows: prefix entirely. Local-name lookup
        // should still find Operation / Parameter / AllowedValues / Value.
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<WFS_Capabilities version="2.0.0">
    <OperationsMetadata>
        <Operation name="GetFeature">
            <Parameter name="outputFormat">
                <AllowedValues>
                    <Value>application/geo+json</Value>
                    <Value>application/json</Value>
                </AllowedValues>
            </Parameter>
        </Operation>
    </OperationsMetadata>
    <FeatureTypeList/>
</WFS_Capabilities>`;
        const result = await parse(page, xml);
        expect(result.outputFormats).toEqual(expect.arrayContaining(['application/geo+json', 'application/json']));
        expect(result.featureTypes).toEqual([]);
    });

    test('empty FeatureTypeList resolves without throwing', async ({ page }) => {
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<WFS_Capabilities version="2.0.0" xmlns:ows="http://www.opengis.net/ows/1.1">
    <ows:ServiceIdentification>
        <ows:Title>Empty</ows:Title>
    </ows:ServiceIdentification>
    <FeatureTypeList/>
</WFS_Capabilities>`;
        const result = await parse(page, xml);
        expect(result.version).toBe('2.0.0');
        expect(result.featureTypes).toEqual([]);
        expect(result.outputFormats).toEqual([]);
    });

    test('multi-feature-type list preserves order', async ({ page }) => {
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<WFS_Capabilities version="2.0.0" xmlns:ows="http://www.opengis.net/ows/1.1">
    <FeatureTypeList>
        <FeatureType>
            <Name>a</Name><Title>Alpha</Title>
            <DefaultCRS>urn:ogc:def:crs:EPSG::4326</DefaultCRS>
            <ows:WGS84BoundingBox><ows:LowerCorner>0 0</ows:LowerCorner><ows:UpperCorner>1 1</ows:UpperCorner></ows:WGS84BoundingBox>
        </FeatureType>
        <FeatureType>
            <Name>b</Name><Title>Beta</Title>
            <DefaultCRS>urn:ogc:def:crs:EPSG::4326</DefaultCRS>
            <ows:WGS84BoundingBox><ows:LowerCorner>1 1</ows:LowerCorner><ows:UpperCorner>2 2</ows:UpperCorner></ows:WGS84BoundingBox>
        </FeatureType>
        <FeatureType>
            <Name>c</Name><Title>Gamma</Title>
            <DefaultCRS>urn:ogc:def:crs:EPSG::4326</DefaultCRS>
            <ows:WGS84BoundingBox><ows:LowerCorner>2 2</ows:LowerCorner><ows:UpperCorner>3 3</ows:UpperCorner></ows:WGS84BoundingBox>
        </FeatureType>
    </FeatureTypeList>
</WFS_Capabilities>`;
        const result = await parse(page, xml);
        expect(result.featureTypes.map((t) => t.name)).toEqual(['a', 'b', 'c']);
    });

    test('anonymous feature type (no <Name>) is dropped', async ({ page }) => {
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<WFS_Capabilities version="2.0.0" xmlns:ows="http://www.opengis.net/ows/1.1">
    <FeatureTypeList>
        <FeatureType>
            <Title>Has title but no name</Title>
            <DefaultCRS>urn:ogc:def:crs:EPSG::4326</DefaultCRS>
            <ows:WGS84BoundingBox><ows:LowerCorner>0 0</ows:LowerCorner><ows:UpperCorner>1 1</ows:UpperCorner></ows:WGS84BoundingBox>
        </FeatureType>
        <FeatureType>
            <Name>ok</Name><Title>OK</Title>
            <DefaultCRS>urn:ogc:def:crs:EPSG::4326</DefaultCRS>
            <ows:WGS84BoundingBox><ows:LowerCorner>0 0</ows:LowerCorner><ows:UpperCorner>1 1</ows:UpperCorner></ows:WGS84BoundingBox>
        </FeatureType>
    </FeatureTypeList>
</WFS_Capabilities>`;
        const result = await parse(page, xml);
        expect(result.featureTypes).toHaveLength(1);
        expect(result.featureTypes[0].name).toBe('ok');
    });

    test('invalid XML throws with a descriptive error', async ({ page }) => {
        const err = await page.evaluate(
            async ({ url }) => {
                const m = await import(url);
                try {
                    m.parseCapabilities('<not xml at all', 'https://x');
                    return null;
                } catch (e) {
                    return String(e.message || e);
                }
            },
            { url: MOD_URL }
        );
        expect(err).toBeTruthy();
        expect(err).toMatch(/WFS parser/i);
    });

    test('wrong root element throws', async ({ page }) => {
        const err = await page.evaluate(
            async ({ url }) => {
                const m = await import(url);
                try {
                    m.parseCapabilities('<?xml version="1.0"?><Wrong/>', 'https://x');
                    return null;
                } catch (e) {
                    return String(e.message || e);
                }
            },
            { url: MOD_URL }
        );
        expect(err).toMatch(/expected <WFS_Capabilities>/);
    });

    test('pickJsonOutputFormat prefers application/json when offered', async ({ page }) => {
        const out = await pickFmt(page, [
            'application/gml+xml; version=3.2',
            'application/json',
            'text/xml; subtype=gml/3.2',
        ]);
        expect(out).toBe('application/json');
    });

    test('pickJsonOutputFormat falls back to geo+json', async ({ page }) => {
        const out = await pickFmt(page, ['GML2', 'application/geo+json']);
        expect(out).toBe('application/geo+json');
    });

    test('pickJsonOutputFormat returns null on GML-only servers', async ({ page }) => {
        const out = await pickFmt(page, ['GML2', 'text/xml; subtype=gml/3.2']);
        expect(out).toBeNull();
    });
});
