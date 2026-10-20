/**
 * Unit tests for src/data/parsers/wms/WmsCapabilitiesParser.js — the WMS
 * GetCapabilities XML parser that underpins the WMSAdapter.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const MOD_URL = '../../src/data/parsers/wms/WmsCapabilitiesParser.js?v=test';
const SERVICE_URL = 'https://example.org/geoserver/wms';

async function parse(page, xmlText, serviceUrl = SERVICE_URL) {
    return await page.evaluate(
        async ({ url, text, svc }) => {
            const m = await import(url);
            return m.parseCapabilities(text, svc);
        },
        { url: MOD_URL, text: xmlText, svc: serviceUrl }
    );
}

async function flatten(page, layers) {
    return await page.evaluate(
        async ({ url, input }) => {
            const m = await import(url);
            return m.flattenLayerTree(input);
        },
        { url: MOD_URL, input: layers }
    );
}

test.describe('WmsCapabilitiesParser — WMS GetCapabilities XML parsing', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto(`${APP_BASE}/tests/unit/harness.html`);
    });

    test('1.3.0 basic: service + one named leaf with EPSG:4326 BBox (lat-first)', async ({ page }) => {
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<WMS_Capabilities version="1.3.0">
    <Service>
        <Title>Test WMS</Title>
        <Abstract>demo</Abstract>
    </Service>
    <Capability>
        <Request>
            <GetMap>
                <Format>image/png</Format>
                <Format>image/jpeg</Format>
            </GetMap>
        </Request>
        <Layer>
            <Title>Root</Title>
            <CRS>EPSG:4326</CRS>
            <Layer queryable="1">
                <Name>ne:coastlines</Name>
                <Title>Natural Earth Coastlines</Title>
                <EX_GeographicBoundingBox>
                    <westBoundLongitude>-180</westBoundLongitude>
                    <eastBoundLongitude>180</eastBoundLongitude>
                    <southBoundLatitude>-90</southBoundLatitude>
                    <northBoundLatitude>90</northBoundLatitude>
                </EX_GeographicBoundingBox>
                <BoundingBox CRS="EPSG:4326" minx="-85" miny="-170" maxx="85" maxy="170"/>
                <Style>
                    <Name>default</Name>
                    <Title>Default</Title>
                </Style>
            </Layer>
        </Layer>
    </Capability>
</WMS_Capabilities>`;
        const result = await parse(page, xml);
        expect(result.version).toBe('1.3.0');
        expect(result.service.title).toBe('Test WMS');
        expect(result.formats).toContain('image/png');

        // Tree shape — parent (unnamed) holds one named child.
        expect(result.layers).toHaveLength(1);
        const root = result.layers[0];
        expect(root.children).toHaveLength(1);
        const leaf = root.children[0];
        expect(leaf.name).toBe('ne:coastlines');
        expect(leaf.queryable).toBe(true);

        // EX_GeographicBoundingBox is the primary; always lon-first regardless of version.
        expect(leaf.bbox).toEqual({ west: -180, south: -90, east: 180, north: 90 });

        // Inherited CRS from parent.
        expect(leaf.crs).toContain('EPSG:4326');

        // Styles on the leaf.
        expect(leaf.styles[0].name).toBe('default');
    });

    test('1.1.1 fallback: LatLonBoundingBox + SRS (lon-first)', async ({ page }) => {
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<WMT_MS_Capabilities version="1.1.1">
    <Service>
        <Title>Legacy WMS</Title>
    </Service>
    <Capability>
        <Request>
            <GetMap>
                <Format>image/png</Format>
            </GetMap>
        </Request>
        <Layer>
            <Title>Root 111</Title>
            <SRS>EPSG:4326</SRS>
            <Layer queryable="1">
                <Name>legacy:temp</Name>
                <Title>Legacy Temp</Title>
                <LatLonBoundingBox minx="-10" miny="20" maxx="30" maxy="60"/>
                <BoundingBox SRS="EPSG:4326" minx="-10" miny="20" maxx="30" maxy="60"/>
                <Style><Name>tempramp</Name><Title>Temperature Ramp</Title></Style>
            </Layer>
        </Layer>
    </Capability>
</WMT_MS_Capabilities>`;
        const result = await parse(page, xml);
        expect(result.version).toBe('1.1.1');

        const leaf = result.layers[0].children[0];
        // LatLonBoundingBox: minx=west, miny=south, maxx=east, maxy=north.
        expect(leaf.bbox).toEqual({ west: -10, south: 20, east: 30, north: 60 });
        // SRS inherited from parent.
        expect(leaf.crs).toContain('EPSG:4326');
    });

    test('1.3.0 EPSG:4326 generic BoundingBox uses LAT-first order (south,west,north,east)', async ({ page }) => {
        const xml = `<?xml version="1.0"?>
<WMS_Capabilities version="1.3.0">
    <Capability>
        <Layer>
            <Name>raw</Name>
            <Title>Raw Generic BBox</Title>
            <BoundingBox CRS="EPSG:4326" minx="20" miny="-10" maxx="60" maxy="30"/>
        </Layer>
    </Capability>
</WMS_Capabilities>`;
        const result = await parse(page, xml);
        const leaf = result.layers[0];
        // 1.3.0 EPSG:4326 → minx=south, miny=west, maxx=north, maxy=east
        expect(leaf.bbox).toEqual({ west: -10, south: 20, east: 30, north: 60 });
    });

    test('CRS:84 is lon-first in both versions', async ({ page }) => {
        const xml = `<?xml version="1.0"?>
<WMS_Capabilities version="1.3.0">
    <Capability>
        <Layer>
            <Name>crs84</Name>
            <Title>CRS:84 test</Title>
            <BoundingBox CRS="CRS:84" minx="-10" miny="20" maxx="30" maxy="60"/>
        </Layer>
    </Capability>
</WMS_Capabilities>`;
        const result = await parse(page, xml);
        expect(result.layers[0].bbox).toEqual({ west: -10, south: 20, east: 30, north: 60 });
    });

    test('nested layers inherit CRS + styles from parent', async ({ page }) => {
        const xml = `<?xml version="1.0"?>
<WMS_Capabilities version="1.3.0">
    <Capability>
        <Layer>
            <Title>Root</Title>
            <CRS>EPSG:4326</CRS>
            <CRS>EPSG:3857</CRS>
            <Style><Name>root-default</Name><Title>Root Default</Title></Style>
            <Layer>
                <Name>child</Name>
                <Title>Child</Title>
                <EX_GeographicBoundingBox>
                    <westBoundLongitude>0</westBoundLongitude>
                    <eastBoundLongitude>10</eastBoundLongitude>
                    <southBoundLatitude>0</southBoundLatitude>
                    <northBoundLatitude>10</northBoundLatitude>
                </EX_GeographicBoundingBox>
                <Style><Name>child-only</Name><Title>Child Only</Title></Style>
            </Layer>
        </Layer>
    </Capability>
</WMS_Capabilities>`;
        const result = await parse(page, xml);
        const child = result.layers[0].children[0];
        // CRS inherited.
        expect(child.crs).toEqual(expect.arrayContaining(['EPSG:4326', 'EPSG:3857']));
        // Styles merged — parent + own (keyed by name).
        const names = child.styles.map((s) => s.name).sort();
        expect(names).toEqual(['child-only', 'root-default']);
    });

    test('missing BBox on child inherits parent bbox', async ({ page }) => {
        const xml = `<?xml version="1.0"?>
<WMS_Capabilities version="1.3.0">
    <Capability>
        <Layer>
            <Title>Parent with bbox</Title>
            <EX_GeographicBoundingBox>
                <westBoundLongitude>-10</westBoundLongitude>
                <eastBoundLongitude>10</eastBoundLongitude>
                <southBoundLatitude>20</southBoundLatitude>
                <northBoundLatitude>30</northBoundLatitude>
            </EX_GeographicBoundingBox>
            <Layer>
                <Name>orphan-bbox</Name>
                <Title>Orphan BBox</Title>
            </Layer>
        </Layer>
    </Capability>
</WMS_Capabilities>`;
        const result = await parse(page, xml);
        const child = result.layers[0].children[0];
        expect(child.bbox).toEqual({ west: -10, south: 20, east: 10, north: 30 });
    });

    test('time dimension: CSV values are enumerated', async ({ page }) => {
        const xml = `<?xml version="1.0"?>
<WMS_Capabilities version="1.3.0">
    <Capability>
        <Layer>
            <Name>temporal</Name>
            <Title>Temporal</Title>
            <Dimension name="time" default="2020-01-03">2020-01-01,2020-01-02,2020-01-03</Dimension>
        </Layer>
    </Capability>
</WMS_Capabilities>`;
        const result = await parse(page, xml);
        const leaf = result.layers[0];
        expect(leaf.dimensions.time).toBeDefined();
        expect(leaf.dimensions.time.values).toHaveLength(3);
        expect(leaf.dimensions.time.values[0]).toBe('2020-01-01');
        expect(leaf.dimensions.time.default).toBe('2020-01-03');
    });

    test('time dimension: ISO range + period is expanded', async ({ page }) => {
        const xml = `<?xml version="1.0"?>
<WMS_Capabilities version="1.3.0">
    <Capability>
        <Layer>
            <Name>range</Name>
            <Title>Range</Title>
            <Dimension name="time">2020-01-01/2020-01-03/P1D</Dimension>
        </Layer>
    </Capability>
</WMS_Capabilities>`;
        const result = await parse(page, xml);
        const vals = result.layers[0].dimensions.time.values;
        // P1D over 3 days = 3 enumerated entries (01, 02, 03).
        expect(vals.length).toBeGreaterThanOrEqual(3);
        expect(vals[0]).toMatch(/^2020-01-01/);
    });

    test('time dimension: a long range keeps its newest days; the default names its listed value', async ({ page }) => {
        const xml = `<?xml version="1.0"?>
<WMS_Capabilities version="1.3.0">
    <Capability>
        <Layer>
            <Name>daily</Name>
            <Title>Daily</Title>
            <Dimension name="time" default="2026-10-20">2000-02-24/2026-10-20/P1D</Dimension>
        </Layer>
    </Capability>
</WMS_Capabilities>`;
        const result = await parse(page, xml);
        const time = result.layers[0].dimensions.time;
        // GIBS-like: 26 years of days; the menu holds the last 366 in the range's own
        // form (GIBS refuses '…T00:00:00.000Z'), the drawn day among them
        expect(time.values).toHaveLength(366);
        expect(time.values[0]).toBe('2025-10-20');
        expect(time.values.at(-1)).toBe('2026-10-20');
        expect(time.default).toBe('2026-10-20');
    });

    test('time dimension: a range of instants lists them to the second', async ({ page }) => {
        const xml = `<?xml version="1.0"?>
<WMS_Capabilities version="1.3.0">
    <Capability>
        <Layer>
            <Name>hourly</Name>
            <Title>Hourly</Title>
            <Dimension name="time" default="2020-01-01T02:00:00.000Z">2020-01-01T00:00:00Z/2020-01-01T02:00:00Z/PT1H</Dimension>
        </Layer>
    </Capability>
</WMS_Capabilities>`;
        const result = await parse(page, xml);
        const time = result.layers[0].dimensions.time;
        expect(time.values).toEqual(['2020-01-01T00:00:00Z', '2020-01-01T01:00:00Z', '2020-01-01T02:00:00Z']);
        // The same instant as listed
        expect(time.default).toBe('2020-01-01T02:00:00Z');
    });

    test('time dimension: a default missing from the list is added in date order', async ({ page }) => {
        const xml = `<?xml version="1.0"?>
<WMS_Capabilities version="1.3.0">
    <Capability>
        <Layer>
            <Name>gap</Name>
            <Title>Gap</Title>
            <Dimension name="time" default="2020-01-02">2020-01-01,2020-01-03</Dimension>
        </Layer>
    </Capability>
</WMS_Capabilities>`;
        const result = await parse(page, xml);
        const time = result.layers[0].dimensions.time;
        expect(time.values).toEqual(['2020-01-01', '2020-01-02', '2020-01-03']);
        expect(time.default).toBe('2020-01-02');
    });

    test('elevation dimension: values parsed + units surfaced', async ({ page }) => {
        const xml = `<?xml version="1.0"?>
<WMS_Capabilities version="1.3.0">
    <Capability>
        <Layer>
            <Name>depths</Name>
            <Title>Depths</Title>
            <Dimension name="elevation" units="m" default="0">0,10,50,100</Dimension>
        </Layer>
    </Capability>
</WMS_Capabilities>`;
        const result = await parse(page, xml);
        const elev = result.layers[0].dimensions.elevation;
        expect(elev.values).toEqual(['0', '10', '50', '100']);
        expect(elev.units).toBe('m');
    });

    test('cyclic <Layer> reference: depth cap prevents stack overflow', async ({ page }) => {
        // Simulate the pathological case by building a DOM with a self-reference.
        // We can't easily encode a true cycle in serialized XML, so we trigger
        // the MAX_DEPTH guard with deeply nested identical layers.
        let deep = '<Layer><Name>leaf</Name><Title>Leaf</Title></Layer>';
        for (let i = 0; i < 20; i++) {
            deep = `<Layer><Title>L${i}</Title>${deep}</Layer>`;
        }
        const xml = `<?xml version="1.0"?>
<WMS_Capabilities version="1.3.0"><Capability>${deep}</Capability></WMS_Capabilities>`;
        // Should complete without error and stop at MAX_DEPTH.
        const result = await parse(page, xml);
        // Walk the tree; depth should be capped well before 20.
        let depth = 0;
        let node = result.layers[0];
        while (node?.children?.length) {
            depth++;
            node = node.children[0];
            if (depth > 25) break;
        }
        expect(depth).toBeLessThanOrEqual(11);
    });

    test('flattenLayerTree: named parent + children surface as indented leaves', async ({ page }) => {
        const xml = `<?xml version="1.0"?>
<WMS_Capabilities version="1.3.0">
    <Capability>
        <Layer>
            <Title>Unnamed root</Title>
            <Layer>
                <Name>parent</Name>
                <Title>Named Parent</Title>
                <Layer>
                    <Name>leaf1</Name>
                    <Title>Leaf 1</Title>
                </Layer>
                <Layer>
                    <Name>leaf2</Name>
                    <Title>Leaf 2</Title>
                </Layer>
            </Layer>
        </Layer>
    </Capability>
</WMS_Capabilities>`;
        const result = await parse(page, xml);
        const flat = await flatten(page, result.layers);

        // Unnamed root is skipped; named parent + two leaves emit, all as leaves.
        const ids = flat.map((e) => e.id);
        expect(ids).toEqual(['parent', 'leaf1', 'leaf2']);
        // None are marked as folders — WMS cascades don't navigate folders.
        expect(flat.every((e) => !e.isFolder)).toBe(true);
        // Indentation signals hierarchy.
        expect(flat[1].title).toMatch(/^\s+/);
        expect(flat[2].title).toMatch(/^\s+/);
    });

    test('invalid XML: throws with descriptive error', async ({ page }) => {
        const err = await page.evaluate(
            async ({ url, svc }) => {
                const m = await import(url);
                try {
                    m.parseCapabilities('<WMS_Capabilities><broken', svc);
                    return null;
                } catch (e) {
                    return e.message;
                }
            },
            { url: MOD_URL, svc: SERVICE_URL }
        );
        expect(err).toMatch(/WMS parser:/);
    });

    test('non-capabilities root: throws', async ({ page }) => {
        const err = await page.evaluate(
            async ({ url, svc }) => {
                const m = await import(url);
                try {
                    m.parseCapabilities('<?xml version="1.0"?><Something/>', svc);
                    return null;
                } catch (e) {
                    return e.message;
                }
            },
            { url: MOD_URL, svc: SERVICE_URL }
        );
        expect(err).toMatch(/expected <WMS_Capabilities>/i);
    });

    test('empty input: throws', async ({ page }) => {
        const err = await page.evaluate(
            async ({ url, svc }) => {
                const m = await import(url);
                try {
                    m.parseCapabilities('', svc);
                    return null;
                } catch (e) {
                    return e.message;
                }
            },
            { url: MOD_URL, svc: SERVICE_URL }
        );
        expect(err).toMatch(/empty or non-string/i);
    });
});
