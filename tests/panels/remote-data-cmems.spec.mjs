/**
 * Test: Remote Data Stream — CMEMS (Copernicus Marine) protocol adapter.
 *
 * CMEMS is the eighth and final live protocol. It's the first adapter
 * that requires authentication; these tests exercise registry wiring,
 * the STAC catalog cascade (stubbed fetches), folder navigation,
 * parameter extraction from cube:variables, import with cached
 * credentials (no dialog), import with missing credentials (dialog
 * stub), WMS-less dataset fallback, and the no-streaming contract.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

const ROOT_CATALOG = {
    type: 'Catalog',
    id: 'cmems-root',
    title: 'Copernicus Marine Root',
    links: [
        { rel: 'self', href: 'catalog.stac.json' },
        { rel: 'child', href: 'global/product.stac.json', title: 'Global Analysis' },
        { rel: 'child', href: 'arctic/product.stac.json', title: 'Arctic Observations' },
    ],
};

const CHILD_CATALOG = {
    type: 'Catalog',
    id: 'global-analysis',
    title: 'Global Analysis',
    links: [
        { rel: 'self', href: 'product.stac.json' },
        { rel: 'parent', href: '../catalog.stac.json' },
        { rel: 'item', href: 'items/thetao.stac.json', title: 'Sea Water Temperature' },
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
            roles: ['arco-geo-series', 'data'],
        },
    },
    bbox: [-180, -80, 180, 90],
    links: [{ rel: 'self', href: 'thetao.stac.json' }],
};

const ITEM_NO_WMS = {
    type: 'Item',
    id: 'arco-only',
    properties: {
        title: 'ARCO-only dataset',
        'cube:variables': { data: { unit: '' } },
    },
    assets: {
        'arco-geo-series': {
            href: 's3://mdl-native-eu-west-3/arco-only.zarr',
            roles: ['arco-geo-series', 'data'],
        },
    },
    bbox: [-10, -10, 10, 10],
    links: [{ rel: 'self', href: 'arco-only.stac.json' }],
};

// A version listed before it is published (Copernicus Marine's …_202611 items today): no area, 1970, a NetCDF file
const ITEM_UNPUBLISHED = {
    type: 'Feature',
    id: 'temp-unpublished',
    bbox: [0, 0, 0, 0],
    properties: { title: 'Temperature, daily', datetime: '1970-01-01T00:00:00.000000Z' },
    assets: {
        native: { href: 'https://s3.example.test/native/temp', type: 'application/x-netcdf', roles: ['data'] },
    },
    links: [{ rel: 'self', href: 'thetao.stac.json' }],
};

// Copernicus Marine's shape today: native data, Zarr and a WMTS, no WMS
const ITEM_WMTS = {
    type: 'Feature',
    id: 'thetao-wmts',
    properties: {
        'cube:variables': { thetao: { description: 'Sea water potential temperature', unit: 'degrees_C' } },
    },
    assets: {
        native: { href: 'https://s3.example.test/native/thetao-wmts', type: 'application/x-netcdf', roles: ['data'] },
        wmts: {
            href: 'https://wmts.example.test/teroWmts/PRODUCT/thetao-wmts?service=WMTS&request=GetCapabilities',
            type: 'application/xml',
            roles: ['visual'],
        },
    },
    links: [{ rel: 'self', href: 'thetao.stac.json' }],
};

// Its WMTS: thetao on EPSG:4326 (matrix n = 2^(n+1) × 2^n tiles), GetTile at the service root;
// its styles, days and depths as Copernicus Marine lists them
const WMTS_CAPS = `<Capabilities xmlns="http://www.opengis.net/wmts/1.0" xmlns:ows="http://www.opengis.net/ows/1.1" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.0.0">
  <ows:OperationsMetadata><ows:Operation name="GetTile"><ows:DCP><ows:HTTP><ows:Get xlink:href="https://wmts.example.test/teroWmts"/></ows:HTTP></ows:DCP></ows:Operation></ows:OperationsMetadata>
  <Contents>
    <Layer><ows:Identifier>PRODUCT/thetao-wmts/thetao</ows:Identifier><ows:Title>Sea temperature (thetao)</ows:Title>
      <ows:WGS84BoundingBox><ows:LowerCorner>-6 30</ows:LowerCorner><ows:UpperCorner>36 46</ows:UpperCorner></ows:WGS84BoundingBox>
      <Style isDefault="true"><ows:Identifier>cmap:thermal</ows:Identifier><ows:Title>Linear scale</ows:Title></Style>
      <Style><ows:Identifier>cmap:thermal,logScale</ows:Identifier><ows:Title>Log scale</ows:Title></Style>
      <Format>image/png</Format><TileMatrixSetLink><TileMatrixSet>EPSG:4326</TileMatrixSet></TileMatrixSetLink>
      <Dimension><ows:Identifier>time</ows:Identifier><ows:UOM>ISO8601</ows:UOM><Default>2026-10-21T00:00:00.000Z</Default>
        <Value>2026-10-18T00:00:00.000000000Z/2026-10-22T00:00:00Z/P1D</Value></Dimension>
      <Dimension><ows:Identifier>elevation</ows:Identifier><UnitSymbol>m</UnitSymbol><Default>-1.0182366371154785</Default>
        <Value>-5754.0439453125</Value><Value>-100.5</Value><Value>-1.0182366371154785</Value></Dimension></Layer>
    <TileMatrixSet><ows:Identifier>EPSG:4326</ows:Identifier><ows:SupportedCRS>urn:ogc:def:crs:EPSG::4326</ows:SupportedCRS>
      ${[0, 1, 2, 3, 4]
          .map(
              (n) =>
                  `<TileMatrix><ows:Identifier>${n}</ows:Identifier><TopLeftCorner>90 -180</TopLeftCorner><TileWidth>256</TileWidth><TileHeight>256</TileHeight><MatrixWidth>${2 ** (n + 1)}</MatrixWidth><MatrixHeight>${2 ** n}</MatrixHeight></TileMatrix>`
          )
          .join('')}
    </TileMatrixSet>
  </Contents>
</Capabilities>`;

const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

async function clearCredentials(page) {
    await page.evaluate(() => {
        for (const key of Object.keys(window.sessionStorage || {})) {
            if (key.startsWith('prism:credentials:')) sessionStorage.removeItem(key);
        }
        for (const key of Object.keys(window.localStorage || {})) {
            if (key.startsWith('prism:credentials:')) localStorage.removeItem(key);
        }
    });
}

test.describe('Remote Data Stream — CMEMS adapter', () => {
    test.beforeEach(async ({ prismPage: page }) => {
        await clearCredentials(page);
    });

    test('PROTOCOL_REGISTRY exposes CMEMS with a non-null factory', async ({ prismPage: page }) => {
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
        const cmems = entries.find((o) => o.value === 'cmems');
        expect(cmems).toBeDefined();
        expect(cmems.disabled).toBe(false);
        expect(cmems.text).not.toMatch(/coming soon/i);
        await page.evaluate(() => APP.remoteDataPanel.hide());
    });

    test('CMEMSAdapter declares an import, never a numeric stream', async ({ prismPage: page }) => {
        const protocol = await page.evaluate(async () => {
            const mod = await import('./src/data/adapters/CMEMSAdapter.js');
            return new mod.CMEMSAdapter().protocol;
        });
        expect(protocol.kind).toBe('stac-item');
        expect(protocol.loader).toBeUndefined();
    });

    test('fetchServers returns the curated preset list', async ({ prismPage: page }) => {
        const servers = await page.evaluate(async () => {
            const mod = await import('./src/data/adapters/CMEMSAdapter.js');
            const adapter = new mod.CMEMSAdapter();
            return await adapter.fetchServers();
        });
        expect(servers.length).toBeGreaterThanOrEqual(1);
        expect(servers[0].url).toMatch(/^https?:\/\//);
    });

    test('fetchDatasets returns folder entries from a stubbed STAC catalog', async ({ prismPage: page }) => {
        const entries = await page.evaluate(
            async ({ rootCat, baseUrl }) => {
                const mod = await import('./src/data/adapters/CMEMSAdapter.js');
                const adapter = new mod.CMEMSAdapter();
                adapter._fetchJson = async () => rootCat;
                return await adapter.fetchDatasets(baseUrl);
            },
            { rootCat: ROOT_CATALOG, baseUrl: 'https://stac.example.org/metadata/catalog.stac.json' }
        );
        const folders = entries.filter((e) => e.isFolder);
        expect(folders.length).toBeGreaterThanOrEqual(2);
        expect(folders.some((f) => /Global/.test(f.title))).toBe(true);
    });

    test('_onDatasetChanged folder-navigation: re-fetches without calling fetchParameters', async ({
        prismPage: page,
    }) => {
        const outcome = await page.evaluate(
            async ({ rootCat, childCat }) => {
                const panel = APP.remoteDataPanel;
                panel.show();

                panel._protocolSection.select.value = 'cmems';
                await panel._onProtocolChanged();
                const adapter = panel._adapter;

                let fetchParamCalled = false;
                adapter.fetchParameters = async () => {
                    fetchParamCalled = true;
                    return [];
                };
                adapter._fetchJson = async (url) => {
                    if (url.endsWith('catalog.stac.json')) return rootCat;
                    if (url.includes('global/')) return childCat;
                    throw new Error('unexpected: ' + url);
                };

                panel._selectedServer = 'https://stac.example.org/metadata/catalog.stac.json';
                await panel._fetchDatasets(panel._selectedServer);

                const folder = panel._datasets.find((d) => d.isFolder && /Global/.test(d.title));
                panel._datasetSection.select.value = folder.id;
                await panel._onDatasetChanged();

                return {
                    fetchParamCalled,
                    titles: panel._datasets.map((d) => d.title),
                };
            },
            { rootCat: ROOT_CATALOG, childCat: CHILD_CATALOG }
        );
        expect(outcome.fetchParamCalled).toBe(false);
        expect(outcome.titles.some((t) => /Parent/.test(t))).toBe(true);
        expect(outcome.titles.some((t) => /Temperature/i.test(t))).toBe(true);
        await page.evaluate(() => APP.remoteDataPanel.hide());
    });

    test('selecting a leaf Item populates the parameter dropdown from cube:variables', async ({ prismPage: page }) => {
        const outcome = await page.evaluate(
            async ({ rootCat, childCat, item }) => {
                const panel = APP.remoteDataPanel;
                panel.show();

                panel._protocolSection.select.value = 'cmems';
                await panel._onProtocolChanged();
                const adapter = panel._adapter;
                adapter._fetchJson = async (url) => {
                    // Item check first — the resolved item URL contains
                    // `global/` too, and would otherwise match the folder
                    // rule.
                    if (/thetao\.stac\.json$|arco-only\.stac\.json$/.test(url)) return item;
                    if (url.includes('global/')) return childCat;
                    if (url.endsWith('/catalog.stac.json')) return rootCat;
                    throw new Error('unexpected: ' + url);
                };

                panel._selectedServer = 'https://stac.example.org/metadata/catalog.stac.json';
                await panel._fetchDatasets(panel._selectedServer);

                // Descend into the Global folder.
                const folder = panel._datasets.find((d) => d.isFolder && /Global/.test(d.title));
                panel._datasetSection.select.value = folder.id;
                await panel._onDatasetChanged();

                // Select the temperature leaf.
                const leaf = panel._datasets.find((d) => !d.isFolder && /Temperature/i.test(d.title));
                panel._datasetSection.select.value = leaf.id;
                await panel._onDatasetChanged();

                return {
                    paramIds: panel._parameters.map((p) => p.id),
                    accessMethods: panel._parameters[0]?.cmemsAccessMethods || [],
                };
            },
            { rootCat: ROOT_CATALOG, childCat: CHILD_CATALOG, item: ITEM }
        );
        expect(outcome.paramIds).toContain('thetao');
        expect(outcome.accessMethods).toEqual(expect.arrayContaining(['wms', 'arco']));
        await page.evaluate(() => APP.remoteDataPanel.hide());
    });

    test('CMEMS import does NOT probe value range or build value-range row', async ({ prismPage: page }) => {
        const state = await page.evaluate(
            async ({ rootCat, childCat, item }) => {
                const panel = APP.remoteDataPanel;
                panel.show();

                panel._protocolSection.select.value = 'cmems';
                await panel._onProtocolChanged();
                const adapter = panel._adapter;
                adapter._fetchJson = async (url) => {
                    // Item check first — the resolved item URL contains
                    // `global/` too, and would otherwise match the folder
                    // rule.
                    if (/thetao\.stac\.json$|arco-only\.stac\.json$/.test(url)) return item;
                    if (url.includes('global/')) return childCat;
                    if (url.endsWith('/catalog.stac.json')) return rootCat;
                    throw new Error('unexpected: ' + url);
                };

                panel._selectedServer = 'https://stac.example.org/metadata/catalog.stac.json';
                await panel._fetchDatasets(panel._selectedServer);
                const folder = panel._datasets.find((d) => d.isFolder && /Global/.test(d.title));
                panel._datasetSection.select.value = folder.id;
                await panel._onDatasetChanged();
                const leaf = panel._datasets.find((d) => !d.isFolder && /Temperature/i.test(d.title));
                panel._datasetSection.select.value = leaf.id;
                await panel._onDatasetChanged();

                panel._paramSection.select.value = panel._parameters[0]?.id;
                panel._onParameterChanged();

                return {
                    valueRangeDisplay: panel._valueRangeContainer.style.display,
                    probeState: panel._probeState,
                    importBtnDisabled: panel._importBtn.disabled,
                    actionLabel: panel._importBtn.textContent,
                    streamable: panel._isStreamable(),
                };
            },
            { rootCat: ROOT_CATALOG, childCat: CHILD_CATALOG, item: ITEM }
        );
        expect(state.valueRangeDisplay).toBe('none');
        expect(state.probeState).toBeNull();
        expect(state.importBtnDisabled).toBe(false);
        expect(state.actionLabel).toBe('Import');
        expect(state.streamable).toBe(false);
        await page.evaluate(() => APP.remoteDataPanel.hide());
    });

    test('importing a CMEMS dataset with cached credentials emits WMS_OVERLAY with authContext', async ({
        prismPage: page,
    }) => {
        const outcome = await page.evaluate(
            async ({ rootCat, childCat, item }) => {
                const panel = APP.remoteDataPanel;
                panel.show();

                // Seed credentials so the dialog doesn't pop up.
                const { credentialManager } = await import('./src/utils/CredentialManager.js');
                credentialManager.setCredentials('cmems', { username: 'alice', secret: 'pw' });

                panel._protocolSection.select.value = 'cmems';
                await panel._onProtocolChanged();
                const adapter = panel._adapter;
                adapter._fetchJson = async (url) => {
                    // Item check first — the resolved item URL contains
                    // `global/` too, and would otherwise match the folder
                    // rule.
                    if (/thetao\.stac\.json$|arco-only\.stac\.json$/.test(url)) return item;
                    if (url.includes('global/')) return childCat;
                    if (url.endsWith('/catalog.stac.json')) return rootCat;
                    throw new Error('unexpected: ' + url);
                };

                panel._selectedServer = 'https://stac.example.org/metadata/catalog.stac.json';
                await panel._fetchDatasets(panel._selectedServer);
                const folder = panel._datasets.find((d) => d.isFolder && /Global/.test(d.title));
                panel._datasetSection.select.value = folder.id;
                await panel._onDatasetChanged();
                const leaf = panel._datasets.find((d) => !d.isFolder && /Temperature/i.test(d.title));
                panel._datasetSection.select.value = leaf.id;
                await panel._onDatasetChanged();
                panel._paramSection.select.value = panel._parameters[0]?.id;
                panel._onParameterChanged();

                const { DataSpec } = await import('./src/project/Dataset.js');
                const preCount = [...APP.projectManager.datasets.values()].filter(
                    (d) => d.dataSource?.type === 'cmems'
                ).length;

                panel._onActionClicked();
                // _importCmemsDataset is async; wait one microtask tick.
                await new Promise((r) => setTimeout(r, 20));

                const postDatasets = [...APP.projectManager.datasets.values()].filter(
                    (d) => d.dataSource?.type === 'cmems'
                );
                const last = postDatasets[postDatasets.length - 1];
                return {
                    preCount,
                    postCount: postDatasets.length,
                    dataSpec: last?.dataSpec,
                    authContext: last?.dataSource?.authContext,
                    layerName: last?.wmsMetadata?.layerName,
                    name: last?.name,
                    bounds: last?.dataMetadata?.bounds,
                };
            },
            { rootCat: ROOT_CATALOG, childCat: CHILD_CATALOG, item: ITEM }
        );
        expect(outcome.postCount).toBe(outcome.preCount + 1);
        expect(outcome.dataSpec).toBe('wms');
        expect(outcome.authContext).toEqual({ serviceId: 'cmems', label: 'Copernicus Marine' });
        expect(outcome.layerName).toBe('sea_water_potential_temperature/instant');
        // The Item's own title and area
        expect(outcome.name).toBe('Sea Water Potential Temperature');
        expect(outcome.bounds.lon[0]).toBeCloseTo(-180);
        expect(outcome.bounds.lon[1]).toBeCloseTo(180);
        expect(outcome.bounds.lat).toEqual([-80, 90]);
        await page.evaluate(() => APP.remoteDataPanel.hide());
    });

    test('an item with a WMTS imports its public tiles and their styles, days and depths: no sign-in, kept by a saved project', async ({
        prismPage: page,
    }) => {
        const tiles = [];
        await page.route('https://wmts.example.test/**', (route) => {
            tiles.push(route.request().url());
            route.fulfill({
                contentType: 'image/png',
                headers: { 'Access-Control-Allow-Origin': '*' },
                body: Buffer.from(PNG_1PX, 'base64'),
            });
        });
        const outcome = await page.evaluate(
            async ({ rootCat, childCat, item, caps }) => {
                const panel = APP.remoteDataPanel;
                panel.show();

                const dialogs = [];
                const cred = await import('./src/ui/components/CredentialDialog.js');
                cred.CredentialDialog.show = async () => dialogs.push('sign-in') && null;
                const prism = await import('./src/ui/components/PrismDialog.js');
                const prismShow = prism.PrismDialog.show;
                prism.PrismDialog.show = async (opts) => dialogs.push(opts?.title) && null;

                panel._protocolSection.select.value = 'cmems';
                await panel._onProtocolChanged();
                const adapter = panel._adapter;
                adapter._fetchJson = async (url) => {
                    if (/thetao\.stac\.json$/.test(url)) return item;
                    if (url.includes('global/')) return childCat;
                    if (url.endsWith('/catalog.stac.json')) return rootCat;
                    throw new Error('unexpected: ' + url);
                };
                adapter._fetchText = async () => caps;

                panel._selectedServer = 'https://stac.example.org/metadata/catalog.stac.json';
                await panel._fetchDatasets(panel._selectedServer);
                const folder = panel._datasets.find((d) => d.isFolder && /Global/.test(d.title));
                panel._datasetSection.select.value = folder.id;
                await panel._onDatasetChanged();
                const leaf = panel._datasets.find((d) => !d.isFolder && /Temperature/i.test(d.title));
                panel._datasetSection.select.value = leaf.id;
                await panel._onDatasetChanged();
                panel._paramSection.select.value = 'thetao';
                panel._onParameterChanged();
                await panel._importCmemsDataset();
                prism.PrismDialog.show = prismShow;
                panel.hide();

                const ds = [...APP.projectManager.datasets.values()].find((d) => d.dataSource?.format === 'wmts');
                if (!ds) return { dialogs };
                const { saveEntry, entryDataset } = await import('./src/project/DatasetEntries.js');
                const wm = ds.wmsMetadata;
                const restored = entryDataset(JSON.parse(JSON.stringify(saveEntry(ds)))).wmsMetadata;
                // Its Rendering menus: each one's default and what it lists
                const menus = Object.fromEntries(
                    ds
                        .getControlSchema()
                        .filter((c) => c.id.startsWith('wms_'))
                        .map((c) => [c.id, [c.default, ...c.options.choices.map((x) => x.label)]])
                );
                return {
                    dialogs,
                    name: ds.name,
                    source: { ...ds.dataSource },
                    wmts: wm.wmts,
                    bounds: ds.dataMetadata.bounds,
                    restored: restored.wmts,
                    menus,
                    drawn: [wm.activeStyle, wm.activeTime, wm.activeElevation],
                    menusKept:
                        JSON.stringify([restored.styles, restored.dimensions]) ===
                        JSON.stringify([wm.styles, wm.dimensions]),
                    drawOrder: APP.layers.get(ds.id).root.renderOrder,
                };
            },
            { rootCat: ROOT_CATALOG, childCat: CHILD_CATALOG, item: ITEM_WMTS, caps: WMTS_CAPS }
        );
        expect(outcome.dialogs).toEqual([]);
        expect(outcome.name).toBe('Sea Water Temperature: Sea temperature (thetao)');
        expect(outcome.source).toEqual({
            type: 'cmems',
            path: 'https://wmts.example.test/teroWmts',
            format: 'wmts',
            serverUrl: 'https://wmts.example.test/teroWmts',
            layerName: 'PRODUCT/thetao-wmts/thetao',
            stacItemUrl: 'https://stac.example.org/metadata/global/items/thetao.stac.json',
        });
        expect(outcome.wmts).toEqual({ matrixSet: 'EPSG:4326', matrices: ['0', '1', '2', '3', '4'] });
        expect(outcome.restored).toEqual(outcome.wmts);
        expect(outcome.bounds).toEqual({ lon: [-6, 36], lat: [30, 46], depth: [0, 0] });
        // Rendering › Style / Time / Elevation: the server's defaults drawn, depths from the top down
        expect(outcome.menus).toEqual({
            wms_style: ['cmap:thermal', 'Linear scale', 'Log scale'],
            wms_time: [
                '2026-10-21T00:00:00Z',
                '2026-10-18T00:00:00Z',
                '2026-10-19T00:00:00Z',
                '2026-10-20T00:00:00Z',
                '2026-10-21T00:00:00Z',
                '2026-10-22T00:00:00Z',
            ],
            wms_elevation: ['-1.0182366371154785', '-1.018 m', '-100.5 m', '-5754 m'],
        });
        expect(outcome.drawn).toEqual(['cmap:thermal', '2026-10-21T00:00:00Z', '-1.0182366371154785']);
        expect(outcome.menusKept).toBe(true);
        // Drawn over GEBCO (terrain 1, depth clear 2) before any Outliner drag
        expect(outcome.drawOrder).toBe(100);
        // The overlay asks the WMTS for tiles of its grid, of the drawn style, day and depth
        await expect.poll(() => tiles.length).toBeGreaterThan(0);
        const q = new URL(tiles[0]).searchParams;
        expect(['REQUEST', 'LAYER', 'TILEMATRIXSET', 'STYLE', 'TIME', 'ELEVATION'].map((k) => q.get(k))).toEqual([
            'GetTile',
            'PRODUCT/thetao-wmts/thetao',
            'EPSG:4326',
            'cmap:thermal',
            '2026-10-21T00:00:00Z',
            '-1.0182366371154785',
        ]);
        // A depth picked in its menu is the one the tiles ask for
        await page.evaluate(async () => {
            const { createWmsBridge } = await import('./src/ui/bridges/ControlBridges.js');
            const ds = [...APP.projectManager.datasets.values()].find((d) => d.dataSource?.format === 'wmts');
            createWmsBridge(APP, ds.id).applyValue('wms_elevation', '-100.5');
        });
        await expect
            .poll(() => tiles.some((url) => new URL(url).searchParams.get('ELEVATION') === '-100.5'))
            .toBe(true);
    });

    test('importing without cached credentials fires the credential dialog', async ({ prismPage: page }) => {
        const outcome = await page.evaluate(
            async ({ rootCat, childCat, item }) => {
                const panel = APP.remoteDataPanel;
                panel.show();

                // Stub the credential dialog so the test runs unattended.
                const dlg = await import('./src/ui/components/CredentialDialog.js');
                let dialogCount = 0;
                dlg.CredentialDialog.show = async () => {
                    dialogCount++;
                    return { username: 'stub', secret: 'stub', persist: false };
                };

                panel._protocolSection.select.value = 'cmems';
                await panel._onProtocolChanged();
                const adapter = panel._adapter;
                adapter._fetchJson = async (url) => {
                    // Item check first — the resolved item URL contains
                    // `global/` too, and would otherwise match the folder
                    // rule.
                    if (/thetao\.stac\.json$|arco-only\.stac\.json$/.test(url)) return item;
                    if (url.includes('global/')) return childCat;
                    if (url.endsWith('/catalog.stac.json')) return rootCat;
                    throw new Error('unexpected: ' + url);
                };

                panel._selectedServer = 'https://stac.example.org/metadata/catalog.stac.json';
                await panel._fetchDatasets(panel._selectedServer);
                const folder = panel._datasets.find((d) => d.isFolder && /Global/.test(d.title));
                panel._datasetSection.select.value = folder.id;
                await panel._onDatasetChanged();
                const leaf = panel._datasets.find((d) => !d.isFolder && /Temperature/i.test(d.title));
                panel._datasetSection.select.value = leaf.id;
                await panel._onDatasetChanged();
                panel._paramSection.select.value = panel._parameters[0]?.id;
                panel._onParameterChanged();

                panel._onActionClicked();
                await new Promise((r) => setTimeout(r, 30));

                const { credentialManager } = await import('./src/utils/CredentialManager.js');
                return {
                    dialogCount,
                    stored: credentialManager.hasCredentials('cmems'),
                };
            },
            { rootCat: ROOT_CATALOG, childCat: CHILD_CATALOG, item: ITEM }
        );
        expect(outcome.dialogCount).toBe(1);
        expect(outcome.stored).toBe(true);
        await page.evaluate(() => APP.remoteDataPanel.hide());
    });

    test('an item without map tiles says why: a version not published yet, or files only', async ({
        prismPage: page,
    }) => {
        const outcome = await page.evaluate(
            async ({ rootCat, childCat, items }) => {
                const panel = APP.remoteDataPanel;
                panel.show();

                const { credentialManager } = await import('./src/utils/CredentialManager.js');
                credentialManager.setCredentials('cmems', { username: 'alice', secret: 'pw' });

                // Stub PrismDialog.show to read the dialog without rendering it
                const dlg = await import('./src/ui/components/PrismDialog.js');
                const dialogs = [];
                const origShow = dlg.PrismDialog.show;
                dlg.PrismDialog.show = async (opts) => {
                    if (!opts?.title?.startsWith('Copernicus Marine:')) return origShow.call(dlg.PrismDialog, opts);
                    dialogs.push({ title: opts.title, message: opts.message });
                    return null;
                };
                const imported = () =>
                    [...APP.projectManager.datasets.values()].filter((d) => d.dataSource?.type === 'cmems').length;

                const importItem = async (item) => {
                    panel._protocolSection.select.value = 'cmems';
                    await panel._onProtocolChanged();
                    panel._adapter.resetNavigation();
                    panel._adapter._fetchJson = async (url) => {
                        // Item check first — the resolved item URL contains `global/` too
                        if (/thetao\.stac\.json$/.test(url)) return item;
                        if (url.includes('global/')) return childCat;
                        if (url.endsWith('/catalog.stac.json')) return rootCat;
                        throw new Error('unexpected: ' + url);
                    };
                    panel._selectedServer = 'https://stac.example.org/metadata/catalog.stac.json';
                    await panel._fetchDatasets(panel._selectedServer);
                    const folder = panel._datasets.find((d) => d.isFolder && /Global/.test(d.title));
                    panel._datasetSection.select.value = folder.id;
                    await panel._onDatasetChanged();
                    const leaf = panel._datasets.find((d) => !d.isFolder && /Temperature/i.test(d.title));
                    panel._datasetSection.select.value = leaf.id;
                    await panel._onDatasetChanged();
                    panel._paramSection.select.value = panel._parameters[0]?.id;
                    panel._onParameterChanged();
                    const before = imported();
                    panel._onActionClicked();
                    await new Promise((r) => setTimeout(r, 30));
                    return { status: panel._statusEl.textContent, added: imported() - before };
                };
                try {
                    const filesOnly = await importItem(items[0]);
                    const unpublished = await importItem(items[1]);
                    return { dialogs, filesOnly, unpublished };
                } finally {
                    dlg.PrismDialog.show = origShow;
                }
            },
            { rootCat: ROOT_CATALOG, childCat: CHILD_CATALOG, items: [ITEM_NO_WMS, ITEM_UNPUBLISHED] }
        );
        expect(outcome.dialogs).toEqual([
            {
                title: 'Copernicus Marine: No Map Tiles',
                message:
                    'This dataset offers its data only as files (Zarr), no map tiles (WMTS) or WMS layer. ' +
                    'PRISM draws Copernicus data from its map tiles; reading the files is not available yet.',
            },
            {
                title: 'Copernicus Marine: Not Published Yet',
                message:
                    'This version is not published yet: its catalogue entry has no area, no dates and no map ' +
                    'tiles. Pick another version.',
            },
        ]);
        expect(outcome.filesOnly).toEqual({ status: 'Import cancelled — no map tiles here', added: 0 });
        expect(outcome.unpublished).toEqual({ status: 'Import cancelled — version not published yet', added: 0 });
        await page.evaluate(() => APP.remoteDataPanel.hide());
    });

    test('a name listed once per version shows its version; an item brings no sliders or day pickers', async ({
        prismPage: page,
    }) => {
        const outcome = await page.evaluate(
            async ({ rootCat, item }) => {
                const panel = APP.remoteDataPanel;
                panel.show();
                panel._protocolSection.select.value = 'cmems';
                await panel._onProtocolChanged();
                panel._adapter.resetNavigation();
                // A product as Copernicus Marine lists it today: two versions of each dataset, statics once
                const product = {
                    type: 'Collection',
                    id: 'medsea-phy',
                    title: 'Mediterranean Sea Physics',
                    links: [
                        { rel: 'self', href: 'product.stac.json' },
                        { rel: 'item', href: 'med-tem_P1D-m_202511/dataset.stac.json', title: 'Temperature, daily' },
                        { rel: 'item', href: 'med-temp_P1D-m_202611/dataset.stac.json', title: 'Temperature, daily' },
                        { rel: 'item', href: 'med-static_202511/dataset.stac.json', title: 'Statics (bathymetry)' },
                    ],
                };
                panel._adapter._fetchJson = async (url) => {
                    if (url.endsWith('/dataset.stac.json')) return item;
                    if (url.endsWith('/product.stac.json')) return product;
                    if (url.endsWith('/catalog.stac.json')) return rootCat;
                    throw new Error('unexpected: ' + url);
                };
                panel._selectedServer = 'https://stac.example.org/metadata/catalog.stac.json';
                await panel._fetchDatasets(panel._selectedServer);
                const folder = panel._datasets.find((d) => d.isFolder && /Global/.test(d.title));
                panel._datasetSection.select.value = folder.id;
                await panel._onDatasetChanged();
                const leaves = panel._datasets.filter((d) => !d.isFolder);
                // The item has an area and a title: the import's own, no window to pick
                panel._datasetSection.select.value = leaves[0].id;
                await panel._onDatasetChanged();
                return {
                    names: leaves.map((d) => d.title),
                    extents: panel._extents,
                    sliders: panel._extentsContainer.style.display,
                    days: panel._timeContainer.style.display,
                };
            },
            { rootCat: ROOT_CATALOG, item: ITEM }
        );
        expect(outcome).toEqual({
            names: ['Temperature, daily (202511)', 'Temperature, daily (202611)', 'Statics (bathymetry)'],
            extents: {},
            sliders: 'none',
            days: 'none',
        });
        await page.evaluate(() => APP.remoteDataPanel.hide());
    });

    test('CMEMSAdapter.resetNavigation clears nav stack + item cache', async ({ prismPage: page }) => {
        const ok = await page.evaluate(async () => {
            const mod = await import('./src/data/adapters/CMEMSAdapter.js');
            const adapter = new mod.CMEMSAdapter();
            adapter._navStack.push('a');
            adapter._navStack.push('b');
            adapter._itemCache.set('x', { foo: 1 });
            adapter._lastItem = { foo: 2 };
            adapter.resetNavigation();
            return adapter._navStack.length === 0 && adapter._itemCache.size === 0 && adapter._lastItem === null;
        });
        expect(ok).toBe(true);
    });

    test('CMEMS adapter is not routed to any numeric stream loader from the panel', async ({ prismPage: page }) => {
        const ok = await page.evaluate(async () => {
            const panel = APP.remoteDataPanel;
            panel.show();
            panel._protocolSection.select.value = 'cmems';
            await panel._onProtocolChanged();
            return panel._adapter.protocol.kind === 'stac-item' && panel._isStreamable() === false;
        });
        expect(ok).toBe(true);
        await page.evaluate(() => APP.remoteDataPanel.hide());
    });
});
