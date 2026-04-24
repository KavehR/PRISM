/**
 * Unit tests for SosCapabilitiesParser.
 *
 * Exercises 2.0.0 offerings, axis-order flip on urn EPSG::4326, response-
 * format harvest, version rejection (1.0.x), empty Contents, invalid XML,
 * and offering wrapper variants (<sos:offering> vs direct
 * <sos:ObservationOffering>). Runs against the browser DOMParser via the
 * PRISM fixture.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

const CAPS_200 = `<?xml version="1.0" encoding="UTF-8"?>
<Capabilities version="2.0.0"
    xmlns="http://www.opengis.net/sos/2.0"
    xmlns:sos="http://www.opengis.net/sos/2.0"
    xmlns:swes="http://www.opengis.net/swes/2.0"
    xmlns:ows="http://www.opengis.net/ows/1.1"
    xmlns:gml="http://www.opengis.net/gml/3.2"
    xmlns:xlink="http://www.w3.org/1999/xlink">
    <ows:ServiceIdentification>
        <ows:Title>Test SOS Server</ows:Title>
        <ows:Abstract>Demo SOS 2.0</ows:Abstract>
    </ows:ServiceIdentification>
    <ows:OperationsMetadata>
        <ows:Operation name="GetObservation">
            <ows:Parameter name="responseFormat">
                <ows:AllowedValues>
                    <ows:Value>http://www.opengis.net/waterml/2.0</ows:Value>
                    <ows:Value>http://www.opengis.net/om/2.0</ows:Value>
                </ows:AllowedValues>
            </ows:Parameter>
        </ows:Operation>
    </ows:OperationsMetadata>
    <sos:Contents>
        <sos:offering>
            <sos:ObservationOffering>
                <swes:identifier>offering-temp</swes:identifier>
                <swes:name>Sea Surface Temperature</swes:name>
                <swes:description>Surface temperature from buoys</swes:description>
                <swes:procedure xlink:href="procedure:buoy-network"/>
                <swes:observableProperty xlink:href="http://vocab.nerc.ac.uk/collection/P07/current/TEMP/"/>
                <swes:observableProperty xlink:href="http://vocab.nerc.ac.uk/collection/P07/current/PSAL/"/>
                <sos:observedArea>
                    <gml:Envelope srsName="http://www.opengis.net/def/crs/EPSG/0/4326">
                        <gml:lowerCorner>36.5 6.3</gml:lowerCorner>
                        <gml:upperCorner>46.8 20.8</gml:upperCorner>
                    </gml:Envelope>
                </sos:observedArea>
                <sos:phenomenonTime>
                    <gml:TimePeriod>
                        <gml:beginPosition>2024-01-01T00:00:00Z</gml:beginPosition>
                        <gml:endPosition>2024-12-31T23:59:59Z</gml:endPosition>
                    </gml:TimePeriod>
                </sos:phenomenonTime>
                <sos:responseFormat>http://www.opengis.net/waterml/2.0</sos:responseFormat>
            </sos:ObservationOffering>
        </sos:offering>
        <sos:ObservationOffering>
            <swes:identifier>offering-aq</swes:identifier>
            <swes:name>Air Quality</swes:name>
            <swes:procedure xlink:href="procedure:aq-network"/>
            <swes:observableProperty xlink:href="http://vocab.nerc.ac.uk/aq/NO2/"/>
        </sos:ObservationOffering>
    </sos:Contents>
</Capabilities>`;

const CAPS_100 = `<?xml version="1.0"?>
<Capabilities version="1.0.0" xmlns="http://www.opengis.net/sos/1.0">
    <Contents/>
</Capabilities>`;

test.describe('SosCapabilitiesParser', () => {
    test('parses SOS 2.0.0 — version, service, offerings, response formats', async ({ prismPage: page }) => {
        const result = await page.evaluate(async (xml) => {
            const mod = await import('./src/data/parsers/sos/SosCapabilitiesParser.js');
            return mod.parseCapabilities(xml, 'https://sensorweb.example.org/sos/kvp');
        }, CAPS_200);
        expect(result.version).toBe('2.0.0');
        expect(result.service.title).toBe('Test SOS Server');
        expect(result.service.abstract).toBe('Demo SOS 2.0');
        expect(result.offerings).toHaveLength(2);

        const temp = result.offerings.find((o) => o.id === 'offering-temp');
        expect(temp).toBeDefined();
        expect(temp.name).toBe('Sea Surface Temperature');
        expect(temp.procedure).toBe('procedure:buoy-network');
        expect(temp.observedProperties).toHaveLength(2);
        expect(temp.observedProperties[0]).toMatch(/TEMP/);
        expect(temp.responseFormats).toEqual(expect.arrayContaining(['http://www.opengis.net/waterml/2.0']));

        // EPSG::4326 with /def/crs/ form is lat-first → expect flip.
        expect(temp.bbox.south).toBeCloseTo(36.5);
        expect(temp.bbox.west).toBeCloseTo(6.3);
        expect(temp.bbox.north).toBeCloseTo(46.8);
        expect(temp.bbox.east).toBeCloseTo(20.8);

        expect(temp.phenomenonTime).toEqual({
            min: '2024-01-01T00:00:00Z',
            max: '2024-12-31T23:59:59Z',
        });

        // Service-level operations response-format harvest.
        expect(result.responseFormats).toEqual(
            expect.arrayContaining(['http://www.opengis.net/waterml/2.0', 'http://www.opengis.net/om/2.0'])
        );
    });

    test('rejects SOS 1.0.0 with a friendly error', async ({ prismPage: page }) => {
        const err = await page.evaluate(async (xml) => {
            const mod = await import('./src/data/parsers/sos/SosCapabilitiesParser.js');
            try {
                mod.parseCapabilities(xml, 'x');
                return null;
            } catch (e) {
                return e.message || String(e);
            }
        }, CAPS_100);
        expect(err).toBeTruthy();
        expect(err).toMatch(/1\.0\.0|not supported|requires 2\.0/i);
    });

    test('throws on invalid XML', async ({ prismPage: page }) => {
        const threw = await page.evaluate(async () => {
            const mod = await import('./src/data/parsers/sos/SosCapabilitiesParser.js');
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
            const mod = await import('./src/data/parsers/sos/SosCapabilitiesParser.js');
            try {
                mod.parseCapabilities('<?xml version="1.0"?><Foo/>', 'x');
                return false;
            } catch {
                return true;
            }
        });
        expect(threw).toBe(true);
    });

    test('empty <Contents> returns empty offerings list', async ({ prismPage: page }) => {
        const empty = `<?xml version="1.0"?>
        <Capabilities version="2.0.0" xmlns="http://www.opengis.net/sos/2.0"
            xmlns:sos="http://www.opengis.net/sos/2.0">
            <sos:Contents/>
        </Capabilities>`;
        const result = await page.evaluate(async (xml) => {
            const mod = await import('./src/data/parsers/sos/SosCapabilitiesParser.js');
            return mod.parseCapabilities(xml, 'x');
        }, empty);
        expect(result.offerings).toEqual([]);
    });

    test('isLatFirstCRS recognises urn and def/crs EPSG::4326 forms', async ({ prismPage: page }) => {
        const out = await page.evaluate(async () => {
            const mod = await import('./src/data/parsers/sos/SosCapabilitiesParser.js');
            return {
                urn: mod.isLatFirstCRS('urn:ogc:def:crs:EPSG::4326'),
                defcrs: mod.isLatFirstCRS('http://www.opengis.net/def/crs/EPSG/0/4326'),
                crs84: mod.isLatFirstCRS('CRS:84'),
                bare: mod.isLatFirstCRS('EPSG:4326'),
                empty: mod.isLatFirstCRS(''),
            };
        });
        expect(out.urn).toBe(true);
        expect(out.defcrs).toBe(true);
        expect(out.crs84).toBe(false);
        expect(out.bare).toBe(false);
        expect(out.empty).toBe(false);
    });

    test('pickWaterMLFormat prefers WaterML, falls through to O&M 2.0', async ({ prismPage: page }) => {
        const out = await page.evaluate(async () => {
            const mod = await import('./src/data/parsers/sos/SosCapabilitiesParser.js');
            return [
                mod.pickWaterMLFormat(['http://www.opengis.net/om/2.0', 'http://www.opengis.net/waterml/2.0']),
                mod.pickWaterMLFormat(['http://www.opengis.net/om/2.0']),
                mod.pickWaterMLFormat(['application/json']),
                mod.pickWaterMLFormat([]),
            ];
        });
        expect(out[0]).toBe('http://www.opengis.net/waterml/2.0');
        expect(out[1]).toBe('http://www.opengis.net/om/2.0');
        expect(out[2]).toBeNull();
        expect(out[3]).toBeNull();
    });

    test('parseGmlPoint flips lat/lon for urn EPSG::4326', async ({ prismPage: page }) => {
        const xml = `<?xml version="1.0"?>
        <Point srsName="urn:ogc:def:crs:EPSG::4326" xmlns="http://www.opengis.net/gml/3.2">
            <pos>42.5 -73.2</pos>
        </Point>`;
        const result = await page.evaluate(async (x) => {
            const mod = await import('./src/data/parsers/sos/SosCapabilitiesParser.js');
            const doc = new DOMParser().parseFromString(x, 'application/xml');
            return mod.parseGmlPoint(doc.documentElement);
        }, xml);
        expect(result.lat).toBeCloseTo(42.5);
        expect(result.lon).toBeCloseTo(-73.2);
    });

    test('parseGmlPoint honours lon-first CRS:84', async ({ prismPage: page }) => {
        const xml = `<?xml version="1.0"?>
        <Point srsName="CRS:84" xmlns="http://www.opengis.net/gml/3.2">
            <pos>-73.2 42.5</pos>
        </Point>`;
        const result = await page.evaluate(async (x) => {
            const mod = await import('./src/data/parsers/sos/SosCapabilitiesParser.js');
            const doc = new DOMParser().parseFromString(x, 'application/xml');
            return mod.parseGmlPoint(doc.documentElement);
        }, xml);
        expect(result.lat).toBeCloseTo(42.5);
        expect(result.lon).toBeCloseTo(-73.2);
    });
});
