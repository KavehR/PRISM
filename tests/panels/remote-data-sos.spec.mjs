/**
 * Test: Remote Data Stream — SOS protocol adapter.
 *
 * SOS (Sensor Observation Service) is a temporal-point service —
 * GetObservation returns time-indexed measurements from physical/virtual
 * sensors. The adapter parses GetCapabilities into a flat offering list,
 * fetches stations via GetFeatureOfInterest, and the panel's SOS import
 * path creates a DataSpec.SOS_STATIONS Dataset without touching the
 * numeric stream loaders. These tests exercise registry wiring, preset
 * list, the stubbed capabilities cascade, adapter bypass, and the
 * import event flow.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

const BASIC_CAPS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Capabilities version="2.0.0"
    xmlns="http://www.opengis.net/sos/2.0"
    xmlns:sos="http://www.opengis.net/sos/2.0"
    xmlns:swes="http://www.opengis.net/swes/2.0"
    xmlns:ows="http://www.opengis.net/ows/1.1"
    xmlns:gml="http://www.opengis.net/gml/3.2"
    xmlns:xlink="http://www.w3.org/1999/xlink">
    <ows:ServiceIdentification>
        <ows:Title>Test SOS Server</ows:Title>
    </ows:ServiceIdentification>
    <ows:OperationsMetadata>
        <ows:Operation name="GetObservation">
            <ows:Parameter name="responseFormat">
                <ows:AllowedValues>
                    <ows:Value>http://www.opengis.net/waterml/2.0</ows:Value>
                </ows:AllowedValues>
            </ows:Parameter>
        </ows:Operation>
    </ows:OperationsMetadata>
    <sos:Contents>
        <sos:offering>
            <sos:ObservationOffering>
                <swes:identifier>offering-aq</swes:identifier>
                <swes:name>Air Quality</swes:name>
                <swes:procedure xlink:href="procedure:aq"/>
                <swes:observableProperty xlink:href="http://vocab.nerc.ac.uk/NO2/"/>
                <sos:observedArea>
                    <gml:Envelope srsName="CRS:84">
                        <gml:lowerCorner>6.0 36.0</gml:lowerCorner>
                        <gml:upperCorner>21.0 47.0</gml:upperCorner>
                    </gml:Envelope>
                </sos:observedArea>
                <sos:phenomenonTime>
                    <gml:TimePeriod>
                        <gml:beginPosition>2024-01-01T00:00:00Z</gml:beginPosition>
                        <gml:endPosition>2024-01-31T23:59:59Z</gml:endPosition>
                    </gml:TimePeriod>
                </sos:phenomenonTime>
                <sos:responseFormat>http://www.opengis.net/waterml/2.0</sos:responseFormat>
            </sos:ObservationOffering>
        </sos:offering>
    </sos:Contents>
</Capabilities>`;

const BASIC_FOI_XML = `<?xml version="1.0" encoding="UTF-8"?>
<GetFeatureOfInterestResponse
    xmlns="http://www.opengis.net/sos/2.0"
    xmlns:sos="http://www.opengis.net/sos/2.0"
    xmlns:sams="http://www.opengis.net/samplingSpatial/2.0"
    xmlns:sf="http://www.opengis.net/sampling/2.0"
    xmlns:gml="http://www.opengis.net/gml/3.2">
    <sos:featureMember>
        <sams:SF_SpatialSamplingFeature gml:id="station-1">
            <gml:identifier>station-1</gml:identifier>
            <gml:name>Buoy A</gml:name>
            <sams:shape>
                <gml:Point srsName="CRS:84">
                    <gml:pos>10.5 42.3</gml:pos>
                </gml:Point>
            </sams:shape>
        </sams:SF_SpatialSamplingFeature>
    </sos:featureMember>
    <sos:featureMember>
        <sams:SF_SpatialSamplingFeature gml:id="station-2">
            <gml:identifier>station-2</gml:identifier>
            <gml:name>Buoy B</gml:name>
            <sams:shape>
                <gml:Point srsName="CRS:84">
                    <gml:pos>15.8 40.1</gml:pos>
                </gml:Point>
            </sams:shape>
        </sams:SF_SpatialSamplingFeature>
    </sos:featureMember>
</GetFeatureOfInterestResponse>`;

test.describe('Remote Data Stream — SOS adapter', () => {
    test('PROTOCOL_REGISTRY exposes SOS with a non-null factory', async ({ prismPage: page }) => {
        await page.evaluate(() => APP.remoteDataPanel.show());

        const entries = await page.evaluate(() => {
            const panel = APP.remoteDataPanel;
            const sel = panel._protocolSection.select;
            return Array.from(sel.options).map((o) => ({
                value: o.value,
                text: o.textContent,
                disabled: o.disabled,
            }));
        });
        const sos = entries.find((o) => o.value === 'sos');
        expect(sos).toBeDefined();
        expect(sos.disabled).toBe(false);
        expect(sos.text).not.toMatch(/coming soon/i);

        await page.evaluate(() => APP.remoteDataPanel.hide());
    });

    test('_createStreamLoader does NOT route SOSAdapter to any numeric loader', async ({ prismPage: page }) => {
        const routed = await page.evaluate(async () => {
            const mod = await import('./src/data/adapters/SOSAdapter.js');
            const adapter = new mod.SOSAdapter();
            const ids = adapter.protocols;
            return Array.isArray(ids) && (ids.includes('opendap') || ids.includes('dap') || ids.includes('dap2'));
        });
        expect(routed).toBe(false);
    });

    test('fetchServers returns the curated preset list', async ({ prismPage: page }) => {
        const servers = await page.evaluate(async () => {
            const mod = await import('./src/data/adapters/SOSAdapter.js');
            const adapter = new mod.SOSAdapter();
            return await adapter.fetchServers();
        });
        expect(servers.length).toBeGreaterThanOrEqual(3);
        for (const s of servers) {
            expect(s.url).toMatch(/^https?:\/\//);
            expect(s.status).toBeDefined();
        }
    });

    test('fetchDatasets returns flat offering list from stubbed GetCapabilities', async ({ prismPage: page }) => {
        const entries = await page.evaluate(
            async ({ capsXml }) => {
                const mod = await import('./src/data/adapters/SOSAdapter.js');
                const adapter = new mod.SOSAdapter();
                adapter._fetchText = async () => capsXml;
                return await adapter.fetchDatasets('https://sos.example.org/kvp');
            },
            { capsXml: BASIC_CAPS_XML }
        );
        expect(entries).toHaveLength(1);
        expect(entries[0].id).toBe('offering-aq');
        expect(entries[0].isFolder).toBe(false);
    });

    test('fetchParameters returns observed-property entries with resolved stations', async ({ prismPage: page }) => {
        const out = await page.evaluate(
            async ({ capsXml, foiXml }) => {
                const mod = await import('./src/data/adapters/SOSAdapter.js');
                const adapter = new mod.SOSAdapter();
                // Route both GetCapabilities and GetFeatureOfInterest
                // responses through the same stub — the URL switch on
                // REQUEST is enough to distinguish them.
                adapter._fetchText = async (url) => {
                    if (/REQUEST=GetFeatureOfInterest/i.test(url)) return foiXml;
                    return capsXml;
                };
                await adapter.fetchDatasets('https://sos.example.org/kvp');
                const params = await adapter.fetchParameters('https://sos.example.org/kvp', 'offering-aq');
                const extents = adapter.getExtents(params[0]);
                return { params, extents };
            },
            { capsXml: BASIC_CAPS_XML, foiXml: BASIC_FOI_XML }
        );
        expect(out.params).toHaveLength(1);
        const p = out.params[0];
        expect(p.sosOffering).toBeDefined();
        expect(p.sosObservedProperty).toMatch(/NO2/);
        expect(p.sosStations).toHaveLength(2);
        const ids = p.sosStations.map((s) => s.id);
        expect(ids).toEqual(expect.arrayContaining(['station-1', 'station-2']));

        expect(out.extents.lat.min).toBeCloseTo(36.0);
        expect(out.extents.lat.max).toBeCloseTo(47.0);
        expect(out.extents.lon.min).toBeCloseTo(6.0);
        expect(out.extents.lon.max).toBeCloseTo(21.0);
    });

    test('selecting SOS in the panel populates the server dropdown', async ({ prismPage: page }) => {
        const state = await page.evaluate(async () => {
            const panel = APP.remoteDataPanel;
            panel.show();
            panel._protocolSection.select.value = 'sos';
            await panel._onProtocolChanged();
            const serverOptions = Array.from(panel._serverSection.select.options).map((o) => ({
                value: o.value,
                text: o.textContent,
            }));
            return {
                adapterName: panel._adapter?.name,
                serverCount: panel._servers.length,
                serverOptions,
            };
        });
        expect(state.adapterName).toBe('SOS');
        expect(state.serverCount).toBeGreaterThan(0);
        const hasCustom = state.serverOptions.some((o) => o.value === '__custom__');
        expect(hasCustom).toBe(true);

        await page.evaluate(() => APP.remoteDataPanel.hide());
    });

    test('SOS import does NOT probe value range or build value-range row', async ({ prismPage: page }) => {
        const state = await page.evaluate(
            async ({ capsXml, foiXml }) => {
                const panel = APP.remoteDataPanel;
                panel.show();

                panel._protocolSection.select.value = 'sos';
                await panel._onProtocolChanged();
                panel._adapter._fetchText = async (url) => {
                    if (/REQUEST=GetFeatureOfInterest/i.test(url)) return foiXml;
                    return capsXml;
                };

                panel._selectedServer = 'https://sos.example.org/kvp';
                await panel._fetchDatasets(panel._selectedServer);

                panel._datasetSection.select.value = 'offering-aq';
                await panel._onDatasetChanged();

                const paramId = panel._parameters[0]?.id;
                panel._paramSection.select.value = paramId;
                panel._onParameterChanged();

                return {
                    valueRangeDisplay: panel._valueRangeContainer.style.display,
                    probeState: panel._probeState,
                    importBtnDisabled: panel._importBtn.disabled,
                    actionLabel: panel._importBtn.textContent,
                };
            },
            { capsXml: BASIC_CAPS_XML, foiXml: BASIC_FOI_XML }
        );

        expect(state.valueRangeDisplay).toBe('none');
        expect(state.probeState).toBeNull();
        expect(state.importBtnDisabled).toBe(false);
        expect(state.actionLabel).toBe('Import Stations');

        await page.evaluate(() => APP.remoteDataPanel.hide());
    });

    test('importing an SOS offering registers an SOS_STATIONS dataset', async ({ prismPage: page }) => {
        const outcome = await page.evaluate(
            async ({ capsXml, foiXml }) => {
                const panel = APP.remoteDataPanel;
                panel.show();

                panel._protocolSection.select.value = 'sos';
                await panel._onProtocolChanged();
                const adapter = panel._adapter;
                adapter._fetchText = async (url) => {
                    if (/REQUEST=GetFeatureOfInterest/i.test(url)) return foiXml;
                    return capsXml;
                };

                panel._selectedServer = 'https://sos.example.org/kvp';
                await panel._fetchDatasets(panel._selectedServer);

                panel._datasetSection.select.value = 'offering-aq';
                await panel._onDatasetChanged();

                const paramId = panel._parameters[0]?.id;
                panel._paramSection.select.value = paramId;
                panel._onParameterChanged();

                const { DataSpec } = await import('./src/project/Dataset.js');
                const preCount = [...APP.projectManager.datasets.values()].filter(
                    (d) => d.dataSpec === DataSpec.SOS_STATIONS
                ).length;

                // Stub GetObservation fetches — return an empty WaterML
                // document so the post-import fan-out completes quickly
                // without real data.
                const origFetch = window.fetch;
                window.fetch = async () =>
                    new Response(
                        '<?xml version="1.0"?><GetObservationResponse xmlns:om="http://www.opengis.net/om/2.0"/>',
                        { status: 200, headers: { 'Content-Type': 'application/xml' } }
                    );

                panel._onActionClicked();
                window.fetch = origFetch;

                const postDatasets = [...APP.projectManager.datasets.values()].filter(
                    (d) => d.dataSpec === DataSpec.SOS_STATIONS
                );
                const last = postDatasets[postDatasets.length - 1];
                return {
                    preCount,
                    postCount: postDatasets.length,
                    name: last?.name,
                    offeringId: last?.sosMetadata?.offeringId,
                    stationCount: last?.sosMetadata?.stations?.length,
                    bounds: last?.dataMetadata?.bounds,
                    rendererExists: APP._sosStations?.has(last?.id),
                    yPosition: APP._sosStations?.get(last?.id)?.yPosition,
                };
            },
            { capsXml: BASIC_CAPS_XML, foiXml: BASIC_FOI_XML }
        );

        expect(outcome.postCount).toBe(outcome.preCount + 1);
        expect(outcome.name).toMatch(/Air Quality/);
        expect(outcome.offeringId).toBe('offering-aq');
        expect(outcome.stationCount).toBe(2);
        expect(outcome.bounds.lon[0]).toBeCloseTo(6.0);
        expect(outcome.bounds.lon[1]).toBeCloseTo(21.0);
        expect(outcome.bounds.lat[0]).toBeCloseTo(36.0);
        expect(outcome.bounds.lat[1]).toBeCloseTo(47.0);
        expect(outcome.rendererExists).toBe(true);
        expect(outcome.yPosition).toBe(0); // F09: sea level, like WMS

        await page.evaluate(() => APP.remoteDataPanel.hide());
    });

    test('SOSAdapter.parseFeaturesOfInterest resolves station lat/lon with axis-order flip', async ({
        prismPage: page,
    }) => {
        const stations = await page.evaluate(async (xml) => {
            const mod = await import('./src/data/adapters/SOSAdapter.js');
            return mod.parseFeaturesOfInterest(xml);
        }, BASIC_FOI_XML);
        expect(stations).toHaveLength(2);
        const a = stations.find((s) => s.id === 'station-1');
        // CRS:84 is lon-first.
        expect(a.lon).toBeCloseTo(10.5);
        expect(a.lat).toBeCloseTo(42.3);
    });

    test('SOS dataset creates a bridge via createBridgeForDataset', async ({ prismPage: page }) => {
        const bridgeOk = await page.evaluate(async () => {
            const { Dataset, DataSpec } = await import('./src/project/Dataset.js');
            const { createBridgeForDataset } = await import('./src/ui/bridges/ControlBridges.js');
            const ds = new Dataset({ name: 'Test SOS', dataSpec: DataSpec.SOS_STATIONS });
            const bridge = createBridgeForDataset(APP, ds);
            return typeof bridge?.applyValue === 'function';
        });
        expect(bridgeOk).toBe(true);
    });

    test('DataSpec.SOS_STATIONS aptitudes expose timeline + planar/spherical', async ({ prismPage: page }) => {
        const { apt, hasOpacity } = await page.evaluate(async () => {
            const { Dataset, DataSpec } = await import('./src/project/Dataset.js');
            const ds = new Dataset({ name: 'SOS', dataSpec: DataSpec.SOS_STATIONS });
            return {
                apt: ds.getVisualizationAptitudes(),
                hasOpacity: ds.getControlSchema().some((c) => c.id === 'opacity'),
            };
        });
        expect(apt.supportsTimeline).toBe(true);
        expect(hasOpacity).toBe(true);
        expect(apt.projections.map((p) => p.value)).toEqual(expect.arrayContaining(['planar', 'spherical']));
    });
});
