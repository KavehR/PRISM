/**
 * Test: Remote Data Stream — WCS protocol adapter.
 *
 * WCS is a gridded-coverage service — GetCoverage returns a binary raster
 * blob (GeoTIFF most commonly). The adapter parses GetCapabilities into a
 * flat coverage list and the panel's WCS import path creates a
 * DataSpec.WCS_COVERAGE Dataset without touching the numeric stream
 * loaders. These tests exercise registry wiring, preset list, the
 * stubbed capabilities cascade, and the numeric-loader bypass. The actual
 * GetCoverage decode (GeoTIFFDecoder) is covered by its own unit spec.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

const BASIC_CAPS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Capabilities version="2.0.1"
    xmlns="http://www.opengis.net/wcs/2.0"
    xmlns:wcs="http://www.opengis.net/wcs/2.0"
    xmlns:ows="http://www.opengis.net/ows/2.0">
    <ows:ServiceIdentification>
        <ows:Title>Test WCS Server</ows:Title>
    </ows:ServiceIdentification>
    <ows:OperationsMetadata>
        <ows:Operation name="GetCoverage">
            <ows:Parameter name="Format">
                <ows:AllowedValues>
                    <ows:Value>image/tiff</ows:Value>
                </ows:AllowedValues>
            </ows:Parameter>
        </ows:Operation>
    </ows:OperationsMetadata>
    <wcs:Contents>
        <wcs:CoverageSummary>
            <wcs:CoverageId>nurc__Arc_Sample</wcs:CoverageId>
            <ows:Title>Arc Sample</ows:Title>
            <ows:WGS84BoundingBox>
                <ows:LowerCorner>-180 -90</ows:LowerCorner>
                <ows:UpperCorner>180 90</ows:UpperCorner>
            </ows:WGS84BoundingBox>
        </wcs:CoverageSummary>
    </wcs:Contents>
</Capabilities>`;

test.describe('Remote Data Stream — WCS adapter', () => {
    test('PROTOCOL_REGISTRY exposes WCS with a non-null factory', async ({ prismPage: page }) => {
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
        const wcs = entries.find((o) => o.value === 'wcs');
        expect(wcs).toBeDefined();
        expect(wcs.disabled).toBe(false);
        expect(wcs.text).not.toMatch(/coming soon/i);

        await page.evaluate(() => APP.remoteDataPanel.hide());
    });

    test('_createStreamLoader does NOT route WCSAdapter to any numeric loader', async ({ prismPage: page }) => {
        const routed = await page.evaluate(async () => {
            const mod = await import('./src/data/adapters/WCSAdapter.js');
            const adapter = new mod.WCSAdapter();
            const ids = adapter.protocols;
            return Array.isArray(ids) && (ids.includes('opendap') || ids.includes('dap') || ids.includes('dap2'));
        });
        expect(routed).toBe(false);
    });

    test('fetchServers returns the curated preset list', async ({ prismPage: page }) => {
        const servers = await page.evaluate(async () => {
            const mod = await import('./src/data/adapters/WCSAdapter.js');
            const adapter = new mod.WCSAdapter();
            return await adapter.fetchServers();
        });
        expect(servers.length).toBeGreaterThanOrEqual(3);
        for (const s of servers) {
            expect(s.url).toMatch(/^https?:\/\//);
            expect(s.status).toBeDefined();
        }
    });

    test('fetchDatasets returns flat coverage list from stubbed GetCapabilities', async ({ prismPage: page }) => {
        const entries = await page.evaluate(
            async ({ capsXml }) => {
                const mod = await import('./src/data/adapters/WCSAdapter.js');
                const adapter = new mod.WCSAdapter();
                adapter._fetchText = async () => capsXml;
                return await adapter.fetchDatasets('https://example.org/geoserver/wcs');
            },
            { capsXml: BASIC_CAPS_XML }
        );
        expect(entries).toHaveLength(1);
        expect(entries[0].id).toBe('nurc__Arc_Sample');
        expect(entries[0].isFolder).toBe(false);
    });

    test('fetchParameters returns synthetic single-entry coverage descriptor', async ({ prismPage: page }) => {
        const out = await page.evaluate(
            async ({ capsXml }) => {
                const mod = await import('./src/data/adapters/WCSAdapter.js');
                const adapter = new mod.WCSAdapter();
                adapter._fetchText = async () => capsXml;
                await adapter.fetchDatasets('https://example.org/geoserver/wcs');
                const params = await adapter.fetchParameters('https://example.org/geoserver/wcs', 'nurc__Arc_Sample');
                const extents = adapter.getExtents(params[0]);
                return { params, extents };
            },
            { capsXml: BASIC_CAPS_XML }
        );
        expect(out.params).toHaveLength(1);
        const p = out.params[0];
        expect(p.id).toBe('nurc__Arc_Sample');
        expect(p.wcsCoverage).toBeDefined();
        expect(p.wcsVersion).toBe('2.0.1');
        expect(p.wcsFormats).toEqual(expect.arrayContaining(['image/tiff']));

        expect(out.extents.lat.min).toBeCloseTo(-90);
        expect(out.extents.lat.max).toBeCloseTo(90);
        expect(out.extents.lon.min).toBeCloseTo(-180);
        expect(out.extents.lon.max).toBeCloseTo(180);
    });

    test('selecting WCS in the panel populates the server dropdown', async ({ prismPage: page }) => {
        const state = await page.evaluate(async () => {
            const panel = APP.remoteDataPanel;
            panel.show();
            panel._protocolSection.select.value = 'wcs';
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
        expect(state.adapterName).toBe('WCS');
        expect(state.serverCount).toBeGreaterThan(0);
        const hasCustom = state.serverOptions.some((o) => o.value === '__custom__');
        expect(hasCustom).toBe(true);

        await page.evaluate(() => APP.remoteDataPanel.hide());
    });

    test('importing a WCS coverage registers a WCS_COVERAGE dataset', async ({ prismPage: page }) => {
        const outcome = await page.evaluate(
            async ({ capsXml }) => {
                const panel = APP.remoteDataPanel;
                panel.show();

                // Wire WCS + stub adapter network fetch.
                panel._protocolSection.select.value = 'wcs';
                await panel._onProtocolChanged();
                const adapter = panel._adapter;
                adapter._fetchText = async () => capsXml;

                // Drive the cascade.
                panel._selectedServer = 'https://example.org/geoserver/wcs';
                await panel._fetchDatasets(panel._selectedServer);

                panel._datasetSection.select.value = 'nurc__Arc_Sample';
                await panel._onDatasetChanged();

                panel._paramSection.select.value = 'nurc__Arc_Sample';
                panel._onParameterChanged();

                const { DataSpec } = await import('./src/project/Dataset.js');
                const preCount = [...APP.projectManager.datasets.values()].filter(
                    (d) => d.dataSpec === DataSpec.WCS_COVERAGE
                ).length;

                // Stub window.fetch so the GetCoverage call triggered by the
                // DATASET_IMPORTED handler resolves without network; we
                // don't verify the decoded grid here — that's the
                // GeoTIFFDecoder's job — just that the dataset + renderer
                // were registered.
                const origFetch = window.fetch;
                window.fetch = async () =>
                    new Response(new ArrayBuffer(0), { status: 200, headers: { 'Content-Type': 'image/tiff' } });

                panel._onActionClicked();

                // Restore immediately; the async decode pipeline will log a
                // warning about the empty TIFF but won't affect test state.
                window.fetch = origFetch;

                const postDatasets = [...APP.projectManager.datasets.values()].filter(
                    (d) => d.dataSpec === DataSpec.WCS_COVERAGE
                );
                const last = postDatasets[postDatasets.length - 1];
                return {
                    preCount,
                    postCount: postDatasets.length,
                    name: last?.name,
                    coverageId: last?.wcsMetadata?.coverageId,
                    bounds: last?.dataMetadata?.bounds,
                    rendererExists: APP._wcsCoverages?.has(last?.id),
                    yPosition: APP._wcsCoverages?.get(last?.id)?.yPosition,
                };
            },
            { capsXml: BASIC_CAPS_XML }
        );

        expect(outcome.postCount).toBe(outcome.preCount + 1);
        expect(outcome.name).toBe('Arc Sample');
        expect(outcome.coverageId).toBe('nurc__Arc_Sample');
        expect(outcome.bounds.lon[0]).toBeCloseTo(-180);
        expect(outcome.bounds.lon[1]).toBeCloseTo(180);
        expect(outcome.bounds.lat[0]).toBeCloseTo(-90);
        expect(outcome.bounds.lat[1]).toBeCloseTo(90);
        expect(outcome.rendererExists).toBe(true);
        expect(outcome.yPosition).toBe(0); // F09: sea level, like WMS

        await page.evaluate(() => APP.remoteDataPanel.hide());
    });

    test('WCS import does NOT probe value range or build value-range row', async ({ prismPage: page }) => {
        const state = await page.evaluate(
            async ({ capsXml }) => {
                const panel = APP.remoteDataPanel;
                panel.show();

                panel._protocolSection.select.value = 'wcs';
                await panel._onProtocolChanged();
                panel._adapter._fetchText = async () => capsXml;

                panel._selectedServer = 'https://example.org/geoserver/wcs';
                await panel._fetchDatasets(panel._selectedServer);

                panel._datasetSection.select.value = 'nurc__Arc_Sample';
                await panel._onDatasetChanged();

                panel._paramSection.select.value = 'nurc__Arc_Sample';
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
        expect(state.actionLabel).toBe('Import Coverage');

        await page.evaluate(() => APP.remoteDataPanel.hide());
    });

    test('GeoTIFFDecoder module exposes decodeCoverage + NODATA_SENTINEL', async ({ prismPage: page }) => {
        const out = await page.evaluate(async () => {
            const mod = await import('./src/data/decoders/GeoTIFFDecoder.js');
            return {
                hasDecode: typeof mod.decodeCoverage === 'function',
                sentinel: mod.NODATA_SENTINEL,
                defaultIsDecode: mod.default === mod.decodeCoverage,
            };
        });
        expect(out.hasDecode).toBe(true);
        expect(out.sentinel).toBeLessThan(-1e38);
        expect(out.defaultIsDecode).toBe(true);
    });

    test('decodeCoverage rejects non-ArrayBuffer input', async ({ prismPage: page }) => {
        const threw = await page.evaluate(async () => {
            const mod = await import('./src/data/decoders/GeoTIFFDecoder.js');
            try {
                await mod.decodeCoverage(null);
                return false;
            } catch (err) {
                return /ArrayBuffer/i.test(err?.message || '');
            }
        });
        expect(threw).toBe(true);
    });
});
