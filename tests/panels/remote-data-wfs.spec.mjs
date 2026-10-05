/**
 * Test: Remote Data Stream — WFS protocol adapter.
 *
 * WFS is a vector service — GetFeature returns a GeoJSON feature
 * collection (points, lines, polygons). The adapter parses
 * GetCapabilities into a flat feature-type list and the panel's WFS
 * import path creates a DataSpec.WFS_VECTOR Dataset without touching the
 * numeric stream loaders. These tests exercise registry wiring, preset
 * list, the stubbed capabilities cascade, and the numeric-loader bypass.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

const BASIC_CAPS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<WFS_Capabilities version="2.0.0" xmlns="http://www.opengis.net/wfs/2.0" xmlns:ows="http://www.opengis.net/ows/1.1">
    <ows:ServiceIdentification>
        <ows:Title>Test WFS Server</ows:Title>
    </ows:ServiceIdentification>
    <ows:OperationsMetadata>
        <ows:Operation name="GetFeature">
            <ows:Parameter name="outputFormat">
                <ows:AllowedValues>
                    <ows:Value>application/json</ows:Value>
                    <ows:Value>application/gml+xml; version=3.2</ows:Value>
                </ows:AllowedValues>
            </ows:Parameter>
        </ows:Operation>
    </ows:OperationsMetadata>
    <FeatureTypeList>
        <FeatureType>
            <Name>topp:states</Name>
            <Title>US States</Title>
            <DefaultCRS>urn:ogc:def:crs:EPSG::4326</DefaultCRS>
            <ows:WGS84BoundingBox>
                <ows:LowerCorner>-124.7 24.5</ows:LowerCorner>
                <ows:UpperCorner>-66.9 49.4</ows:UpperCorner>
            </ows:WGS84BoundingBox>
        </FeatureType>
    </FeatureTypeList>
</WFS_Capabilities>`;

test.describe('Remote Data Stream — WFS adapter', () => {
    test('PROTOCOL_REGISTRY exposes WFS with a non-null factory', async ({ prismPage: page }) => {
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
        const wfs = entries.find((o) => o.value === 'wfs');
        expect(wfs).toBeDefined();
        expect(wfs.disabled).toBe(false);
        expect(wfs.text).not.toMatch(/coming soon/i);

        await page.evaluate(() => APP.remoteDataPanel.hide());
    });

    test('_createStreamLoader does NOT route WFSAdapter to any numeric loader', async ({ prismPage: page }) => {
        const routed = await page.evaluate(async () => {
            const mod = await import('./src/data/adapters/WFSAdapter.js');
            const adapter = new mod.WFSAdapter();
            const ids = adapter.protocols;
            // Mirror _createStreamLoader's routing predicate.
            return Array.isArray(ids) && (ids.includes('opendap') || ids.includes('dap') || ids.includes('dap2'));
        });
        expect(routed).toBe(false);
    });

    test('fetchServers returns the curated preset list', async ({ prismPage: page }) => {
        const servers = await page.evaluate(async () => {
            const mod = await import('./src/data/adapters/WFSAdapter.js');
            const adapter = new mod.WFSAdapter();
            return await adapter.fetchServers();
        });
        expect(servers.length).toBeGreaterThanOrEqual(3);
        for (const s of servers) {
            expect(s.url).toMatch(/^https?:\/\//);
            expect(s.status).toBeDefined();
        }
    });

    test('fetchDatasets returns flat feature-type list from stubbed GetCapabilities', async ({ prismPage: page }) => {
        const entries = await page.evaluate(
            async ({ capsXml }) => {
                const mod = await import('./src/data/adapters/WFSAdapter.js');
                const adapter = new mod.WFSAdapter();
                adapter._fetchText = async () => capsXml;
                return await adapter.fetchDatasets('https://example.org/geoserver/wfs');
            },
            { capsXml: BASIC_CAPS_XML }
        );
        expect(entries).toHaveLength(1);
        expect(entries[0].id).toBe('topp:states');
        expect(entries[0].isFolder).toBe(false);
    });

    test('fetchParameters returns synthetic single-entry feature descriptor', async ({ prismPage: page }) => {
        const out = await page.evaluate(
            async ({ capsXml }) => {
                const mod = await import('./src/data/adapters/WFSAdapter.js');
                const adapter = new mod.WFSAdapter();
                adapter._fetchText = async () => capsXml;
                await adapter.fetchDatasets('https://example.org/geoserver/wfs');
                const params = await adapter.fetchParameters('https://example.org/geoserver/wfs', 'topp:states');
                const extents = adapter.getExtents(params[0]);
                return { params, extents };
            },
            { capsXml: BASIC_CAPS_XML }
        );
        expect(out.params).toHaveLength(1);
        const p = out.params[0];
        expect(p.id).toBe('topp:states');
        expect(p.wfsFeatureType).toBeDefined();
        expect(p.wfsVersion).toBe('2.0.0');
        expect(p.wfsOutputFormats).toEqual(expect.arrayContaining(['application/json']));

        expect(out.extents.lat.min).toBeCloseTo(24.5);
        expect(out.extents.lat.max).toBeCloseTo(49.4);
        expect(out.extents.lon.min).toBeCloseTo(-124.7);
        expect(out.extents.lon.max).toBeCloseTo(-66.9);
    });

    test('selecting WFS in the panel populates the server dropdown', async ({ prismPage: page }) => {
        const state = await page.evaluate(async () => {
            const panel = APP.remoteDataPanel;
            panel.show();
            panel._protocolSection.select.value = 'wfs';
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
        expect(state.adapterName).toBe('WFS');
        expect(state.serverCount).toBeGreaterThan(0);
        const hasCustom = state.serverOptions.some((o) => o.value === '__custom__');
        expect(hasCustom).toBe(true);

        await page.evaluate(() => APP.remoteDataPanel.hide());
    });

    test('importing a WFS feature type registers a WFS_VECTOR dataset', async ({ prismPage: page }) => {
        const outcome = await page.evaluate(
            async ({ capsXml }) => {
                const panel = APP.remoteDataPanel;
                panel.show();

                // Wire WFS + stub adapter's network fetch.
                panel._protocolSection.select.value = 'wfs';
                await panel._onProtocolChanged();
                const adapter = panel._adapter;
                adapter._fetchText = async () => capsXml;

                // Drive the cascade: server → dataset → parameter.
                panel._selectedServer = 'https://example.org/geoserver/wfs';
                await panel._fetchDatasets(panel._selectedServer);

                panel._datasetSection.select.value = 'topp:states';
                await panel._onDatasetChanged();

                panel._paramSection.select.value = 'topp:states';
                panel._onParameterChanged();

                const { DataSpec } = await import('./src/project/Dataset.js');
                const preCount = [...APP.projectManager.datasets.values()].filter(
                    (d) => d.dataSpec === DataSpec.WFS_VECTOR
                ).length;

                panel._onActionClicked();

                const postDatasets = [...APP.projectManager.datasets.values()].filter(
                    (d) => d.dataSpec === DataSpec.WFS_VECTOR
                );
                const last = postDatasets[postDatasets.length - 1];
                return {
                    preCount,
                    postCount: postDatasets.length,
                    name: last?.name,
                    typeName: last?.wfsMetadata?.typeName,
                    bounds: last?.dataMetadata?.bounds,
                    rendererExists: APP._wfsVectors?.has(last?.id),
                    yPosition: APP._wfsVectors?.get(last?.id)?.yPosition,
                };
            },
            { capsXml: BASIC_CAPS_XML }
        );

        expect(outcome.postCount).toBe(outcome.preCount + 1);
        expect(outcome.name).toBe('US States');
        expect(outcome.typeName).toBe('topp:states');
        expect(outcome.bounds.lon[0]).toBeCloseTo(-124.7);
        expect(outcome.bounds.lon[1]).toBeCloseTo(-66.9);
        expect(outcome.bounds.lat[0]).toBeCloseTo(24.5);
        expect(outcome.bounds.lat[1]).toBeCloseTo(49.4);
        expect(outcome.rendererExists).toBe(true);
        expect(outcome.yPosition).toBe(0); // F09: sea level, like WMS

        await page.evaluate(() => APP.remoteDataPanel.hide());
    });

    test('WFS import does NOT probe value range or build value-range row', async ({ prismPage: page }) => {
        const state = await page.evaluate(
            async ({ capsXml }) => {
                const panel = APP.remoteDataPanel;
                panel.show();

                panel._protocolSection.select.value = 'wfs';
                await panel._onProtocolChanged();
                panel._adapter._fetchText = async () => capsXml;

                panel._selectedServer = 'https://example.org/geoserver/wfs';
                await panel._fetchDatasets(panel._selectedServer);

                panel._datasetSection.select.value = 'topp:states';
                await panel._onDatasetChanged();

                panel._paramSection.select.value = 'topp:states';
                panel._onParameterChanged();

                return {
                    valueRangeDisplay: panel._valueRangeContainer.style.display,
                    probeState: panel._probeState,
                    importBtnDisabled: panel._importBtn.disabled,
                    actionLabel: panel._importBtn.textContent,
                };
            },
            { capsXml: BASIC_CAPS_XML }
        );

        expect(state.valueRangeDisplay).toBe('none');
        expect(state.probeState).toBeNull();
        expect(state.importBtnDisabled).toBe(false);
        expect(state.actionLabel).toBe('Import Features');

        await page.evaluate(() => APP.remoteDataPanel.hide());
    });
});
