/**
 * Unit tests for WcsCapabilitiesParser.
 *
 * Exercises both WCS 2.0.1 and 1.1.2 flavours, bbox axis-order variants,
 * format harvesting, and error paths (invalid XML, wrong root, empty
 * Contents). The parser runs in-page (browser DOMParser), so these use
 * the PRISM fixture's `prismPage.evaluate` to get a real DOM context.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

const CAPS_201 = `<?xml version="1.0" encoding="UTF-8"?>
<Capabilities version="2.0.1"
    xmlns="http://www.opengis.net/wcs/2.0"
    xmlns:wcs="http://www.opengis.net/wcs/2.0"
    xmlns:ows="http://www.opengis.net/ows/2.0">
    <ows:ServiceIdentification>
        <ows:Title>Test WCS</ows:Title>
        <ows:Abstract>Demo endpoint</ows:Abstract>
    </ows:ServiceIdentification>
    <ows:OperationsMetadata>
        <ows:Operation name="GetCoverage">
            <ows:Parameter name="Format">
                <ows:AllowedValues>
                    <ows:Value>image/tiff</ows:Value>
                    <ows:Value>application/x-netcdf</ows:Value>
                </ows:AllowedValues>
            </ows:Parameter>
        </ows:Operation>
    </ows:OperationsMetadata>
    <wcs:ServiceMetadata>
        <wcs:formatSupported>image/tiff</wcs:formatSupported>
    </wcs:ServiceMetadata>
    <wcs:Contents>
        <wcs:CoverageSummary>
            <wcs:CoverageId>nurc__Arc_Sample</wcs:CoverageId>
            <ows:Title>Arc Sample</ows:Title>
            <wcs:CoverageSubtype>RectifiedGridCoverage</wcs:CoverageSubtype>
            <ows:WGS84BoundingBox>
                <ows:LowerCorner>-180 -90</ows:LowerCorner>
                <ows:UpperCorner>180 90</ows:UpperCorner>
            </ows:WGS84BoundingBox>
        </wcs:CoverageSummary>
        <wcs:CoverageSummary>
            <wcs:CoverageId>nurc__mosaic</wcs:CoverageId>
            <ows:Title>Mosaic</ows:Title>
            <ows:WGS84BoundingBox>
                <ows:LowerCorner>6.3 36.5</ows:LowerCorner>
                <ows:UpperCorner>20.8 46.8</ows:UpperCorner>
            </ows:WGS84BoundingBox>
        </wcs:CoverageSummary>
    </wcs:Contents>
</Capabilities>`;

const CAPS_112 = `<?xml version="1.0" encoding="UTF-8"?>
<Capabilities version="1.1.2"
    xmlns="http://www.opengis.net/wcs/1.1"
    xmlns:wcs="http://www.opengis.net/wcs/1.1"
    xmlns:ows="http://www.opengis.net/ows/1.1">
    <ows:ServiceIdentification>
        <ows:Title>Legacy WCS</ows:Title>
    </ows:ServiceIdentification>
    <wcs:Contents>
        <wcs:CoverageSummary>
            <wcs:Identifier>legacy:coverage1</wcs:Identifier>
            <ows:Title>Legacy Coverage</ows:Title>
            <ows:WGS84BoundingBox>
                <ows:LowerCorner>-10 -20</ows:LowerCorner>
                <ows:UpperCorner>30 40</ows:UpperCorner>
            </ows:WGS84BoundingBox>
        </wcs:CoverageSummary>
    </wcs:Contents>
</Capabilities>`;

test.describe('WcsCapabilitiesParser', () => {
    test('parses WCS 2.0.1 — version, service, coverage list, formats', async ({ prismPage: page }) => {
        const result = await page.evaluate(async (xml) => {
            const mod = await import('./src/data/parsers/wcs/WcsCapabilitiesParser.js');
            return mod.parseCapabilities(xml, 'https://example.org/wcs');
        }, CAPS_201);
        expect(result.version).toBe('2.0.1');
        expect(result.service.title).toBe('Test WCS');
        expect(result.service.abstract).toBe('Demo endpoint');
        expect(result.coverages).toHaveLength(2);
        const arc = result.coverages.find((c) => c.id === 'nurc__Arc_Sample');
        expect(arc).toBeDefined();
        expect(arc.title).toBe('Arc Sample');
        expect(arc.subtype).toBe('RectifiedGridCoverage');
        expect(arc.bbox.west).toBeCloseTo(-180);
        expect(arc.bbox.east).toBeCloseTo(180);
        expect(arc.bbox.south).toBeCloseTo(-90);
        expect(arc.bbox.north).toBeCloseTo(90);
        expect(result.formats).toEqual(expect.arrayContaining(['image/tiff']));
    });

    test('parses WCS 1.1.2 using <Identifier> as coverage id', async ({ prismPage: page }) => {
        const result = await page.evaluate(async (xml) => {
            const mod = await import('./src/data/parsers/wcs/WcsCapabilitiesParser.js');
            return mod.parseCapabilities(xml, 'https://legacy.example.org/wcs');
        }, CAPS_112);
        expect(result.version).toBe('1.1.2');
        expect(result.coverages).toHaveLength(1);
        expect(result.coverages[0].id).toBe('legacy:coverage1');
        expect(result.coverages[0].bbox).toEqual({ west: -10, south: -20, east: 30, north: 40 });
    });

    test('throws on invalid XML', async ({ prismPage: page }) => {
        const threw = await page.evaluate(async () => {
            const mod = await import('./src/data/parsers/wcs/WcsCapabilitiesParser.js');
            try {
                mod.parseCapabilities('<<not-xml', 'x');
                return false;
            } catch {
                return true;
            }
        });
        expect(threw).toBe(true);
    });

    test('throws when root element is not <Capabilities>', async ({ prismPage: page }) => {
        const threw = await page.evaluate(async () => {
            const mod = await import('./src/data/parsers/wcs/WcsCapabilitiesParser.js');
            try {
                mod.parseCapabilities('<?xml version="1.0"?><Foo/>', 'x');
                return false;
            } catch {
                return true;
            }
        });
        expect(threw).toBe(true);
    });

    test('empty <Contents> returns empty coverage list', async ({ prismPage: page }) => {
        const empty = `<?xml version="1.0"?>
        <Capabilities version="2.0.1" xmlns="http://www.opengis.net/wcs/2.0"
            xmlns:wcs="http://www.opengis.net/wcs/2.0">
            <wcs:Contents/>
        </Capabilities>`;
        const result = await page.evaluate(async (xml) => {
            const mod = await import('./src/data/parsers/wcs/WcsCapabilitiesParser.js');
            return mod.parseCapabilities(xml, 'x');
        }, empty);
        expect(result.coverages).toEqual([]);
    });

    test('pickGeoTiffFormat prefers image/tiff, falls through to variants', async ({ prismPage: page }) => {
        const [a, b, c, d] = await page.evaluate(async () => {
            const mod = await import('./src/data/parsers/wcs/WcsCapabilitiesParser.js');
            return [
                mod.pickGeoTiffFormat(['image/tiff', 'application/x-netcdf']),
                mod.pickGeoTiffFormat(['application/x-netcdf', 'image/geotiff']),
                mod.pickGeoTiffFormat(['application/x-netcdf', 'image/tiff;application=geotiff']),
                mod.pickGeoTiffFormat(['application/x-netcdf']),
            ];
        });
        expect(a).toBe('image/tiff');
        expect(b).toBe('image/geotiff');
        expect(c).toBe('image/tiff;application=geotiff');
        expect(d).toBeNull();
    });

    test('generic <BoundingBox> with urn EPSG::4326 is flipped to lon-first', async ({ prismPage: page }) => {
        const xml = `<?xml version="1.0"?>
        <Capabilities version="2.0.1" xmlns="http://www.opengis.net/wcs/2.0"
            xmlns:wcs="http://www.opengis.net/wcs/2.0"
            xmlns:ows="http://www.opengis.net/ows/2.0">
            <wcs:Contents>
                <wcs:CoverageSummary>
                    <wcs:CoverageId>latfirst_coverage</wcs:CoverageId>
                    <ows:BoundingBox crs="urn:ogc:def:crs:EPSG::4326">
                        <ows:LowerCorner>36.5 6.3</ows:LowerCorner>
                        <ows:UpperCorner>46.8 20.8</ows:UpperCorner>
                    </ows:BoundingBox>
                </wcs:CoverageSummary>
            </wcs:Contents>
        </Capabilities>`;
        const result = await page.evaluate(async (x) => {
            const mod = await import('./src/data/parsers/wcs/WcsCapabilitiesParser.js');
            return mod.parseCapabilities(x, 'x');
        }, xml);
        const bbox = result.coverages[0].bbox;
        expect(bbox.south).toBeCloseTo(36.5);
        expect(bbox.west).toBeCloseTo(6.3);
        expect(bbox.north).toBeCloseTo(46.8);
        expect(bbox.east).toBeCloseTo(20.8);
    });
});
