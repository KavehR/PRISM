/**
 * Test: Remote Data Stream — WMS protocol adapter.
 *
 * WMS is a raster service — GetMap returns pre-rendered PNG/JPEG tiles.
 * The adapter parses GetCapabilities into a flat named-layer list and the
 * panel's WMS import path creates a DataSpec.WMS_OVERLAY Dataset without
 * touching the numeric stream loaders. These tests exercise registry
 * wiring, preset list, the stubbed capabilities cascade, and the
 * numeric-loader bypass.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

const BASIC_CAPS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<WMS_Capabilities version="1.3.0">
    <Service>
        <Title>Test WMS Server</Title>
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
                <Name>test:ocean</Name>
                <Title>Ocean Bathymetry</Title>
                <EX_GeographicBoundingBox>
                    <westBoundLongitude>-180</westBoundLongitude>
                    <eastBoundLongitude>180</eastBoundLongitude>
                    <southBoundLatitude>-90</southBoundLatitude>
                    <northBoundLatitude>90</northBoundLatitude>
                </EX_GeographicBoundingBox>
                <Style>
                    <Name>default</Name>
                    <Title>Default</Title>
                </Style>
                <Dimension name="time" default="2020-06-01">2020-01-01,2020-06-01,2020-12-01</Dimension>
            </Layer>
        </Layer>
    </Capability>
</WMS_Capabilities>`;

test.describe('Remote Data Stream — WMS adapter', () => {
    test('PROTOCOL_REGISTRY exposes WMS with a non-null factory', async ({ prismPage: page }) => {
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
        const wms = entries.find((o) => o.value === 'wms');
        expect(wms).toBeDefined();
        expect(wms.disabled).toBe(false);
        expect(wms.text).not.toMatch(/coming soon/i);

        await page.evaluate(() => APP.remoteDataPanel.hide());
    });

    test('_createStreamLoader does NOT route WMSAdapter to any numeric loader', async ({ prismPage: page }) => {
        const routed = await page.evaluate(async () => {
            const mod = await import('./src/data/adapters/WMSAdapter.js');
            const adapter = new mod.WMSAdapter();
            const ids = adapter.protocols;
            // Mirror _createStreamLoader's routing predicate.
            return Array.isArray(ids) && (ids.includes('opendap') || ids.includes('dap') || ids.includes('dap2'));
        });
        // WMS protocols are ['wms', 'wmts'] — never OPeNDAP tokens.
        expect(routed).toBe(false);
    });

    test('fetchServers returns the curated preset list', async ({ prismPage: page }) => {
        const servers = await page.evaluate(async () => {
            const mod = await import('./src/data/adapters/WMSAdapter.js');
            const adapter = new mod.WMSAdapter();
            return await adapter.fetchServers();
        });
        expect(servers.length).toBeGreaterThanOrEqual(4);
        for (const s of servers) {
            expect(s.url).toMatch(/^https?:\/\//);
            expect(s.status).toBeDefined();
        }
    });

    test('fetchDatasets returns flat named-layer list from stubbed GetCapabilities', async ({ prismPage: page }) => {
        const entries = await page.evaluate(
            async ({ capsXml }) => {
                const mod = await import('./src/data/adapters/WMSAdapter.js');
                const adapter = new mod.WMSAdapter();
                adapter._fetchText = async () => capsXml;
                return await adapter.fetchDatasets('https://example.org/geoserver/wms');
            },
            { capsXml: BASIC_CAPS_XML }
        );
        // Only the named layer surfaces — the unnamed root is skipped.
        expect(entries).toHaveLength(1);
        expect(entries[0].id).toBe('test:ocean');
        expect(entries[0].isFolder).toBe(false);
    });

    test('fetchParameters returns synthetic single-entry layer descriptor', async ({ prismPage: page }) => {
        const out = await page.evaluate(
            async ({ capsXml }) => {
                const mod = await import('./src/data/adapters/WMSAdapter.js');
                const adapter = new mod.WMSAdapter();
                adapter._fetchText = async () => capsXml;
                await adapter.fetchDatasets('https://example.org/geoserver/wms');
                const params = await adapter.fetchParameters('https://example.org/geoserver/wms', 'test:ocean');
                const extents = adapter.getExtents(params[0]);
                return { params, extents };
            },
            { capsXml: BASIC_CAPS_XML }
        );
        expect(out.params).toHaveLength(1);
        const p = out.params[0];
        expect(p.id).toBe('test:ocean');
        expect(p.wmsLayer).toBeDefined();
        expect(p.wmsVersion).toBe('1.3.0');
        expect(p.wmsLayer.styles[0].name).toBe('default');
        expect(p.wmsLayer.dimensions.time.values).toHaveLength(3);

        expect(out.extents.lat).toEqual({ min: -90, max: 90 });
        expect(out.extents.lon).toEqual({ min: -180, max: 180 });
    });

    test('selecting WMS in the panel populates the server dropdown', async ({ prismPage: page }) => {
        const state = await page.evaluate(async () => {
            const panel = APP.remoteDataPanel;
            panel.show();
            panel._protocolSection.select.value = 'wms';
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
        expect(state.adapterName).toBe('WMS');
        expect(state.serverCount).toBeGreaterThan(0);
        const hasCustom = state.serverOptions.some((o) => o.value === '__custom__');
        expect(hasCustom).toBe(true);

        await page.evaluate(() => APP.remoteDataPanel.hide());
    });

    test('importing a WMS layer registers a WMS_OVERLAY dataset', async ({ prismPage: page }) => {
        const outcome = await page.evaluate(
            async ({ capsXml }) => {
                const panel = APP.remoteDataPanel;
                panel.show();

                // Wire WMS + stub the adapter's network fetch so GetCapabilities
                // resolves without leaving the browser.
                panel._protocolSection.select.value = 'wms';
                await panel._onProtocolChanged();
                const adapter = panel._adapter;
                adapter._fetchText = async () => capsXml;

                // Drive the cascade: server, dataset, parameter.
                panel._selectedServer = 'https://example.org/geoserver/wms';
                await panel._fetchDatasets(panel._selectedServer);

                panel._datasetSection.select.value = 'test:ocean';
                await panel._onDatasetChanged();

                panel._paramSection.select.value = 'test:ocean';
                panel._onParameterChanged();

                // Count WMS_OVERLAY datasets before + after import.
                const { Dataset, DataSpec } = await import('./src/project/Dataset.js');
                const preCount = [...APP.projectManager.datasets.values()].filter(
                    (d) => d.dataSpec === DataSpec.WMS_OVERLAY
                ).length;

                // The import shows a drape-vs-independent dialog when DEM is
                // loaded. Click the first button ("Drape") automatically.
                const dialogPromise = panel._onActionClicked();
                await new Promise((r) => setTimeout(r, 100));
                const btn = document.querySelector('.prism-dialog-overlay button');
                if (btn) btn.click();
                await dialogPromise;

                const postDatasets = [...APP.projectManager.datasets.values()].filter(
                    (d) => d.dataSpec === DataSpec.WMS_OVERLAY
                );

                return {
                    preCount,
                    postCount: postDatasets.length,
                    firstName: postDatasets[postDatasets.length - 1]?.name,
                    firstLayerName: postDatasets[postDatasets.length - 1]?.wmsMetadata?.layerName,
                    firstBounds: postDatasets[postDatasets.length - 1]?.dataMetadata?.bounds,
                    rendererExists: APP._wmsOverlays?.has(postDatasets[postDatasets.length - 1]?.id),
                };
            },
            { capsXml: BASIC_CAPS_XML }
        );

        expect(outcome.postCount).toBe(outcome.preCount + 1);
        expect(outcome.firstName).toBe('Ocean Bathymetry');
        expect(outcome.firstLayerName).toBe('test:ocean');
        expect(outcome.firstBounds.lon).toEqual([-180, 180]);
        expect(outcome.firstBounds.lat).toEqual([-90, 90]);
        expect(outcome.rendererExists).toBe(true);

        await page.evaluate(() => APP.remoteDataPanel.hide());
    });

    test('WMS import does NOT probe value range or build value-range row', async ({ prismPage: page }) => {
        const state = await page.evaluate(
            async ({ capsXml }) => {
                const panel = APP.remoteDataPanel;
                panel.show();

                panel._protocolSection.select.value = 'wms';
                await panel._onProtocolChanged();
                panel._adapter._fetchText = async () => capsXml;

                panel._selectedServer = 'https://example.org/geoserver/wms';
                await panel._fetchDatasets(panel._selectedServer);

                panel._datasetSection.select.value = 'test:ocean';
                await panel._onDatasetChanged();

                panel._paramSection.select.value = 'test:ocean';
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

        // Value-range row stays hidden; import gate unblocks; action label distinct.
        expect(state.valueRangeDisplay).toBe('none');
        expect(state.probeState).toBeNull();
        expect(state.importBtnDisabled).toBe(false);
        expect(state.actionLabel).toBe('Import Overlay');

        await page.evaluate(() => APP.remoteDataPanel.hide());
    });
});
