/**
 * Unit tests for OmObservationParser.
 *
 * Exercises WaterML 2.0 TVP extraction, O&M 2.0 SWE Common fallback,
 * nil-value handling, multi-observation documents, empty timeseries,
 * and malformed-XML error path. Runs against the browser DOMParser via
 * the PRISM fixture.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

const WATERML_SINGLE = `<?xml version="1.0" encoding="UTF-8"?>
<GetObservationResponse
    xmlns="http://www.opengis.net/sos/2.0"
    xmlns:sos="http://www.opengis.net/sos/2.0"
    xmlns:om="http://www.opengis.net/om/2.0"
    xmlns:wml2="http://www.opengis.net/waterml/2.0"
    xmlns:xlink="http://www.w3.org/1999/xlink"
    xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
    <sos:observationData>
        <om:OM_Observation>
            <om:observedProperty xlink:href="http://vocab.nerc.ac.uk/collection/P07/current/TEMP/"/>
            <om:featureOfInterest xlink:href="station:buoy-01"/>
            <om:result>
                <wml2:MeasurementTimeseries>
                    <wml2:defaultPointMetadata>
                        <wml2:uom code="Cel"/>
                    </wml2:defaultPointMetadata>
                    <wml2:point>
                        <wml2:MeasurementTVP>
                            <wml2:time>2024-06-01T00:00:00Z</wml2:time>
                            <wml2:value>18.5</wml2:value>
                        </wml2:MeasurementTVP>
                    </wml2:point>
                    <wml2:point>
                        <wml2:MeasurementTVP>
                            <wml2:time>2024-06-01T01:00:00Z</wml2:time>
                            <wml2:value>18.7</wml2:value>
                        </wml2:MeasurementTVP>
                    </wml2:point>
                    <wml2:point>
                        <wml2:MeasurementTVP>
                            <wml2:time>2024-06-01T02:00:00Z</wml2:time>
                            <wml2:value xsi:nil="true"/>
                        </wml2:MeasurementTVP>
                    </wml2:point>
                </wml2:MeasurementTimeseries>
            </om:result>
        </om:OM_Observation>
    </sos:observationData>
</GetObservationResponse>`;

const WATERML_MULTI = `<?xml version="1.0" encoding="UTF-8"?>
<GetObservationResponse
    xmlns="http://www.opengis.net/sos/2.0"
    xmlns:sos="http://www.opengis.net/sos/2.0"
    xmlns:om="http://www.opengis.net/om/2.0"
    xmlns:wml2="http://www.opengis.net/waterml/2.0"
    xmlns:xlink="http://www.w3.org/1999/xlink">
    <sos:observationData>
        <om:OM_Observation>
            <om:observedProperty xlink:href="prop:TEMP"/>
            <om:featureOfInterest xlink:href="station:A"/>
            <om:result>
                <wml2:MeasurementTimeseries>
                    <wml2:point>
                        <wml2:MeasurementTVP>
                            <wml2:time>2024-06-01T00:00:00Z</wml2:time>
                            <wml2:value>10.1</wml2:value>
                        </wml2:MeasurementTVP>
                    </wml2:point>
                </wml2:MeasurementTimeseries>
            </om:result>
        </om:OM_Observation>
    </sos:observationData>
    <sos:observationData>
        <om:OM_Observation>
            <om:observedProperty xlink:href="prop:TEMP"/>
            <om:featureOfInterest xlink:href="station:B"/>
            <om:result>
                <wml2:MeasurementTimeseries>
                    <wml2:point>
                        <wml2:MeasurementTVP>
                            <wml2:time>2024-06-01T00:00:00Z</wml2:time>
                            <wml2:value>22.0</wml2:value>
                        </wml2:MeasurementTVP>
                    </wml2:point>
                </wml2:MeasurementTimeseries>
            </om:result>
        </om:OM_Observation>
    </sos:observationData>
</GetObservationResponse>`;

const SWE_DATAARRAY = `<?xml version="1.0"?>
<GetObservationResponse xmlns="http://www.opengis.net/sos/2.0"
    xmlns:om="http://www.opengis.net/om/2.0"
    xmlns:swe="http://www.opengis.net/swe/2.0"
    xmlns:xlink="http://www.w3.org/1999/xlink">
    <observationData>
        <om:OM_Observation>
            <om:observedProperty xlink:href="prop:TEMP"/>
            <om:featureOfInterest xlink:href="station:SWE-01"/>
            <om:result>
                <swe:DataArray>
                    <swe:encoding>
                        <swe:TextEncoding tokenSeparator="," blockSeparator="@@"/>
                    </swe:encoding>
                    <swe:values>2024-06-01T00:00:00Z,5.5@@2024-06-01T01:00:00Z,6.1@@2024-06-01T02:00:00Z,6.4</swe:values>
                </swe:DataArray>
            </om:result>
        </om:OM_Observation>
    </observationData>
</GetObservationResponse>`;

test.describe('OmObservationParser', () => {
    test('parses WaterML 2.0 TVP timeseries with nil-value handling', async ({ prismPage: page }) => {
        const result = await page.evaluate(async (xml) => {
            const mod = await import('./src/data/parsers/sos/OmObservationParser.js');
            return mod.parseObservations(xml);
        }, WATERML_SINGLE);
        expect(result.observations).toHaveLength(1);
        const obs = result.observations[0];
        expect(obs.stationId).toBe('station:buoy-01');
        expect(obs.observedProperty).toMatch(/TEMP/);
        expect(obs.uom).toBe('Cel');
        expect(obs.timeseries).toHaveLength(3);
        expect(obs.timeseries[0].value).toBeCloseTo(18.5);
        expect(obs.timeseries[1].value).toBeCloseTo(18.7);
        expect(Number.isNaN(obs.timeseries[2].value)).toBe(true);
        expect(Number.isFinite(obs.timeseries[0].time)).toBe(true);
    });

    test('parses multi-observation document (multi-station)', async ({ prismPage: page }) => {
        const result = await page.evaluate(async (xml) => {
            const mod = await import('./src/data/parsers/sos/OmObservationParser.js');
            return mod.parseObservations(xml);
        }, WATERML_MULTI);
        expect(result.observations).toHaveLength(2);
        const ids = result.observations.map((o) => o.stationId);
        expect(ids).toEqual(expect.arrayContaining(['station:A', 'station:B']));
        const a = result.observations.find((o) => o.stationId === 'station:A');
        expect(a.timeseries[0].value).toBeCloseTo(10.1);
    });

    test('falls back to SWE Common DataArray when WaterML is absent', async ({ prismPage: page }) => {
        const result = await page.evaluate(async (xml) => {
            const mod = await import('./src/data/parsers/sos/OmObservationParser.js');
            return mod.parseObservations(xml);
        }, SWE_DATAARRAY);
        expect(result.observations).toHaveLength(1);
        const obs = result.observations[0];
        expect(obs.stationId).toBe('station:SWE-01');
        expect(obs.timeseries).toHaveLength(3);
        expect(obs.timeseries[0].value).toBeCloseTo(5.5);
        expect(obs.timeseries[2].value).toBeCloseTo(6.4);
    });

    test('returns empty timeseries gracefully when no points are present', async ({ prismPage: page }) => {
        const xml = `<?xml version="1.0"?>
        <GetObservationResponse xmlns:om="http://www.opengis.net/om/2.0"
            xmlns:wml2="http://www.opengis.net/waterml/2.0"
            xmlns:xlink="http://www.w3.org/1999/xlink">
            <observationData>
                <om:OM_Observation>
                    <om:featureOfInterest xlink:href="station:empty"/>
                    <om:result>
                        <wml2:MeasurementTimeseries/>
                    </om:result>
                </om:OM_Observation>
            </observationData>
        </GetObservationResponse>`;
        const result = await page.evaluate(async (x) => {
            const mod = await import('./src/data/parsers/sos/OmObservationParser.js');
            return mod.parseObservations(x);
        }, xml);
        expect(result.observations).toHaveLength(1);
        expect(result.observations[0].timeseries).toEqual([]);
    });

    test('throws on invalid XML', async ({ prismPage: page }) => {
        const threw = await page.evaluate(async () => {
            const mod = await import('./src/data/parsers/sos/OmObservationParser.js');
            try {
                mod.parseObservations('<<not-xml>>');
                return false;
            } catch {
                return true;
            }
        });
        expect(threw).toBe(true);
    });

    test('throws on empty input', async ({ prismPage: page }) => {
        const threw = await page.evaluate(async () => {
            const mod = await import('./src/data/parsers/sos/OmObservationParser.js');
            try {
                mod.parseObservations('');
                return false;
            } catch {
                return true;
            }
        });
        expect(threw).toBe(true);
    });

    test('groupByStation indexes observations by stationId', async ({ prismPage: page }) => {
        const grouped = await page.evaluate(async (xml) => {
            const mod = await import('./src/data/parsers/sos/OmObservationParser.js');
            const parsed = mod.parseObservations(xml);
            const g = mod.groupByStation(parsed);
            const entries = {};
            for (const [k, v] of g.entries()) entries[k] = v.length;
            return entries;
        }, WATERML_MULTI);
        expect(grouped['station:A']).toBe(1);
        expect(grouped['station:B']).toBe(1);
    });

    test('skips malformed TVPs without throwing', async ({ prismPage: page }) => {
        const xml = `<?xml version="1.0"?>
        <GetObservationResponse xmlns:om="http://www.opengis.net/om/2.0"
            xmlns:wml2="http://www.opengis.net/waterml/2.0"
            xmlns:xlink="http://www.w3.org/1999/xlink">
            <observationData>
                <om:OM_Observation>
                    <om:featureOfInterest xlink:href="station:S"/>
                    <om:result>
                        <wml2:MeasurementTimeseries>
                            <wml2:point>
                                <wml2:MeasurementTVP>
                                    <wml2:time>not-a-date</wml2:time>
                                    <wml2:value>99</wml2:value>
                                </wml2:MeasurementTVP>
                            </wml2:point>
                            <wml2:point>
                                <wml2:MeasurementTVP>
                                    <wml2:time>2024-06-01T00:00:00Z</wml2:time>
                                    <wml2:value>1.0</wml2:value>
                                </wml2:MeasurementTVP>
                            </wml2:point>
                        </wml2:MeasurementTimeseries>
                    </om:result>
                </om:OM_Observation>
            </observationData>
        </GetObservationResponse>`;
        const result = await page.evaluate(async (x) => {
            const mod = await import('./src/data/parsers/sos/OmObservationParser.js');
            return mod.parseObservations(x);
        }, xml);
        // Only the second TVP (valid time) makes it through.
        expect(result.observations[0].timeseries).toHaveLength(1);
        expect(result.observations[0].timeseries[0].value).toBeCloseTo(1.0);
    });
});
