/**
 * Test: Remote Data Stream — THREDDS protocol adapter.
 *
 * THREDDS is a catalog layer wrapping OPeNDAP (and friends). The adapter
 * parses catalog XML into a flat list of folder entries + OPeNDAP-URL leaves
 * and delegates fetchParameters / canonical / extents to a composed
 * OPeNDAPAdapter. These tests exercise registry wiring, preset list, the
 * stubbed catalog cascade (root → folder → leaf), and routing through
 * `_createStreamLoader` to OPeNDAPStreamLoader.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

const ROOT_CATALOG_XML = `<?xml version="1.0" encoding="UTF-8"?>
<catalog xmlns="http://www.unidata.ucar.edu/namespaces/thredds/InvCatalog/v1.0"
         xmlns:xlink="http://www.w3.org/1999/xlink"
         name="Test THREDDS">
    <service name="all" serviceType="Compound" base="">
        <service name="odap" serviceType="OpenDAP" base="/thredds/dodsC/"/>
        <service name="http" serviceType="HTTPServer" base="/thredds/fileServer/"/>
    </service>
    <dataset name="Surface Data" urlPath="data/surface.nc">
        <serviceName>all</serviceName>
    </dataset>
    <catalogRef xlink:title="Climate Models" xlink:href="climate/catalog.xml"/>
</catalog>`;

const CLIMATE_CATALOG_XML = `<?xml version="1.0" encoding="UTF-8"?>
<catalog xmlns="http://www.unidata.ucar.edu/namespaces/thredds/InvCatalog/v1.0"
         xmlns:xlink="http://www.w3.org/1999/xlink">
    <service name="odap" serviceType="OpenDAP" base="/thredds/dodsC/"/>
    <dataset name="CMIP6 Monthly" urlPath="climate/cmip6.nc">
        <serviceName>odap</serviceName>
    </dataset>
</catalog>`;

// Answered from catalog/catalog.xml (NCEI, Marine.ie): links read from there;
// two models list the same folder names
const MODELS_CATALOG_XML = `<?xml version="1.0" encoding="UTF-8"?>
<catalog xmlns="http://www.unidata.ucar.edu/namespaces/thredds/InvCatalog/v1.0"
         xmlns:xlink="http://www.w3.org/1999/xlink">
    <dataset name="MODEL_A">
        <catalogRef xlink:title="FORECAST" xlink:href="a_forecast.xml"/>
    </dataset>
    <dataset name="MODEL_B">
        <catalogRef xlink:title="FORECAST" xlink:href="b_forecast.xml"/>
    </dataset>
    <catalogRef xlink:title="Climate Models" xlink:href="climate/catalog.xml"/>
</catalog>`;

test.describe('Remote Data Stream — THREDDS adapter', () => {
    test('PROTOCOL_REGISTRY exposes THREDDS with a non-null factory', async ({ prismPage: page }) => {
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
        const thredds = entries.find((o) => o.value === 'thredds');
        expect(thredds).toBeDefined();
        expect(thredds.disabled).toBe(false);
        expect(thredds.text).not.toMatch(/coming soon/i);

        await page.evaluate(() => APP.remoteDataPanel.hide());
    });

    test('THREDDS adapters declare the OPeNDAP stream loader', async ({ prismPage: page }) => {
        // The panel's _createStreamLoader picks the loader the adapter declares
        const protocol = await page.evaluate(async () => {
            const { THREDDSAdapter } = await import('./src/data/adapters/THREDDSAdapter.js');
            return new THREDDSAdapter().protocol;
        });
        expect(protocol).toMatchObject({ kind: 'grid', loader: 'opendap' });
    });

    test('fetchServers returns the curated preset list', async ({ prismPage: page }) => {
        const servers = await page.evaluate(async () => {
            const mod = await import('./src/data/adapters/THREDDSAdapter.js');
            const adapter = new mod.THREDDSAdapter();
            return await adapter.fetchServers();
        });
        expect(servers.length).toBeGreaterThanOrEqual(2);
        for (const s of servers) {
            expect(s.url).toMatch(/^https?:\/\//);
            expect(s.url).toMatch(/catalog\.xml$/);
            expect(s.status).toBeDefined();
        }
    });

    test('fetchDatasets returns folder entries + OPeNDAP leaves from stubbed XML', async ({ prismPage: page }) => {
        const { entries, parentEntries } = await page.evaluate(
            async ({ rootXml, childXml }) => {
                const mod = await import('./src/data/adapters/THREDDSAdapter.js');
                const adapter = new mod.THREDDSAdapter();

                // Stub network: root catalog fetch returns rootXml; nested
                // catalog fetch returns childXml.
                adapter._fetchText = async (url) => {
                    if (url.endsWith('thredds/catalog.xml')) return rootXml;
                    if (url.includes('climate/catalog.xml')) return childXml;
                    throw new Error('unexpected: ' + url);
                };

                const root = await adapter.fetchDatasets('https://example.org/thredds/catalog.xml');
                // Folder selection re-enters fetchDatasets with the folder URL.
                const folder = root.find((e) => e.isFolder && /climate/i.test(e.title));
                const inside = folder ? await adapter.fetchDatasets(folder.id) : null;
                return { entries: root, parentEntries: inside };
            },
            { rootXml: ROOT_CATALOG_XML, childXml: CLIMATE_CATALOG_XML }
        );

        // Root: one folder + one leaf (no parent-back at top level).
        const folders = entries.filter((e) => e.isFolder);
        const leaves = entries.filter((e) => !e.isFolder);
        expect(folders).toHaveLength(1);
        expect(folders[0].title).toContain('Climate Models');
        expect(leaves).toHaveLength(1);
        expect(leaves[0].id).toBe('https://example.org/thredds/dodsC/data/surface.nc');

        // After folder-navigation: parent-back entry prepended, one leaf inside.
        expect(parentEntries).not.toBeNull();
        const parentBack = parentEntries.find((e) => e.isFolder && e.title.includes('Parent'));
        expect(parentBack).toBeDefined();
        expect(parentBack.id).toBe('https://example.org/thredds/catalog.xml');
        const nested = parentEntries.find((e) => !e.isFolder);
        expect(nested).toBeDefined();
        expect(nested.id).toBe('https://example.org/thredds/dodsC/climate/cmip6.nc');
    });

    test('back-navigation truncates the nav stack', async ({ prismPage: page }) => {
        const stackAtRoot = await page.evaluate(
            async ({ rootXml, childXml }) => {
                const mod = await import('./src/data/adapters/THREDDSAdapter.js');
                const adapter = new mod.THREDDSAdapter();
                adapter._fetchText = async (url) => {
                    if (url.endsWith('thredds/catalog.xml')) return rootXml;
                    if (url.includes('climate/catalog.xml')) return childXml;
                    throw new Error('unexpected: ' + url);
                };
                // root → child → back to root
                await adapter.fetchDatasets('https://example.org/thredds/catalog.xml');
                await adapter.fetchDatasets('https://example.org/thredds/climate/catalog.xml');
                await adapter.fetchDatasets('https://example.org/thredds/catalog.xml');
                return adapter._navStack.slice();
            },
            { rootXml: ROOT_CATALOG_XML, childXml: CLIMATE_CATALOG_XML }
        );
        expect(stackAtRoot).toEqual(['https://example.org/thredds/catalog.xml']);
    });

    test('folder links read against the address that answered; a folder in a dataset shows its name', async ({
        prismPage: page,
    }) => {
        const folders = await page.evaluate(async (xml) => {
            const { THREDDSAdapter } = await import('./src/data/adapters/THREDDSAdapter.js');
            const origFetch = window.fetch;
            // catalog.xml answers from catalog/catalog.xml, as after a redirect
            window.fetch = async (url) =>
                url === 'https://example.org/thredds/catalog.xml'
                    ? {
                          ok: true,
                          status: 200,
                          url: 'https://example.org/thredds/catalog/catalog.xml',
                          text: async () => xml,
                      }
                    : origFetch(url);
            try {
                const entries = await new THREDDSAdapter().fetchDatasets('https://example.org/thredds/catalog.xml');
                return entries.filter((e) => e.isFolder).map(({ id, title }) => ({ id, title }));
            } finally {
                window.fetch = origFetch;
            }
        }, MODELS_CATALOG_XML);
        expect(folders).toEqual([
            { id: 'https://example.org/thredds/catalog/a_forecast.xml', title: '📁 MODEL_A / FORECAST' },
            { id: 'https://example.org/thredds/catalog/b_forecast.xml', title: '📁 MODEL_B / FORECAST' },
            { id: 'https://example.org/thredds/catalog/climate/catalog.xml', title: '📁 Climate Models' },
        ]);
    });

    test('resetNavigation clears the nav stack (server-level reset)', async ({ prismPage: page }) => {
        const afterReset = await page.evaluate(async () => {
            const mod = await import('./src/data/adapters/THREDDSAdapter.js');
            const adapter = new mod.THREDDSAdapter();
            adapter._navStack = ['a', 'b'];
            adapter.resetNavigation();
            return adapter._navStack;
        });
        expect(afterReset).toEqual([]);
    });

    test('fetchParameters delegates to composed OPeNDAPAdapter', async ({ prismPage: page }) => {
        const result = await page.evaluate(async () => {
            const mod = await import('./src/data/adapters/THREDDSAdapter.js');
            const adapter = new mod.THREDDSAdapter();
            // Stub the inner OPeNDAPAdapter's _fetchText so fetchParameters
            // runs without network I/O.
            adapter._opendap._fetchText = async (url) => {
                if (url.endsWith('.dds')) {
                    return `Dataset {
    Float64 time[time = 12];
    Float32 lat[lat = 5];
    Float32 lon[lon = 6];
    Float32 salinity[time = 12][lat = 5][lon = 6];
} sample.nc;`;
                }
                if (url.endsWith('.das')) {
                    return `Attributes {
    lat {
        Float64 actual_range 20.0, 50.0;
        String units "degrees_north";
    }
    lon {
        Float64 actual_range -80.0, -60.0;
        String units "degrees_east";
    }
    time {
        Float64 actual_range 0.0, 11.0;
        String units "days since 2020-01-01 00:00:00";
    }
    salinity {
        Float32 actual_range 32.0, 38.0;
        String units "psu";
        String long_name "Salinity";
    }
}`;
                }
                throw new Error('unexpected: ' + url);
            };
            const params = await adapter.fetchParameters('', 'https://example.org/thredds/dodsC/sample.nc');
            return {
                paramIds: params.map((p) => p.id),
                extents: adapter.getExtents(),
                lastInfo: !!adapter.getLastDatasetInfo(),
            };
        });

        expect(result.paramIds).toEqual(['salinity']);
        expect(result.extents.lat).toEqual({ min: 20, max: 50 });
        expect(result.extents.lon).toEqual({ min: -80, max: -60 });
        expect(result.lastInfo).toBe(true);
    });

    test('initial cascade: selecting THREDDS populates the server dropdown', async ({ prismPage: page }) => {
        const state = await page.evaluate(async () => {
            const panel = APP.remoteDataPanel;
            panel.show();
            panel._protocolSection.select.value = 'thredds';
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
        expect(state.adapterName).toBe('THREDDS');
        expect(state.serverCount).toBeGreaterThan(0);
        const hasCustom = state.serverOptions.some((o) => o.value === '__custom__');
        expect(hasCustom).toBe(true);

        await page.evaluate(() => APP.remoteDataPanel.hide());
    });

    test('_onDatasetChanged folder-navigation: re-fetches without calling fetchParameters', async ({
        prismPage: page,
    }) => {
        const outcome = await page.evaluate(
            async ({ rootXml, childXml }) => {
                const panel = APP.remoteDataPanel;
                panel.show();

                // Wire THREDDS and stub the adapter's catalog fetches.
                panel._protocolSection.select.value = 'thredds';
                await panel._onProtocolChanged();
                const adapter = panel._adapter;

                let fetchParamCalled = false;
                // Intercept OPeNDAPAdapter to detect any accidental leaf-fetch
                // during folder navigation.
                adapter._opendap.fetchParameters = async () => {
                    fetchParamCalled = true;
                    return [];
                };

                adapter._fetchText = async (url) => {
                    if (url.endsWith('thredds/catalog.xml')) return rootXml;
                    if (url.includes('climate/catalog.xml')) return childXml;
                    throw new Error('unexpected: ' + url);
                };

                // Point the panel at a (pretend) server URL and fetch root.
                panel._selectedServer = 'https://example.org/thredds/catalog.xml';
                await panel._fetchDatasets(panel._selectedServer);

                // Choose the folder entry.
                const folder = panel._datasets.find((d) => d.isFolder && /Climate/i.test(d.title));
                panel._datasetSection.select.value = folder.id;
                await panel._onDatasetChanged();

                // After navigation, the dataset dropdown has the folder's
                // contents and no fetchParameters happened yet.
                return {
                    fetchParamCalled,
                    datasets: panel._datasets.map((d) => ({
                        title: d.title,
                        isFolder: !!d.isFolder,
                    })),
                };
            },
            { rootXml: ROOT_CATALOG_XML, childXml: CLIMATE_CATALOG_XML }
        );

        expect(outcome.fetchParamCalled).toBe(false);
        // Inside the Climate folder: parent-back + one leaf.
        const titles = outcome.datasets.map((d) => d.title);
        expect(titles.some((t) => /Parent/.test(t))).toBe(true);
        expect(titles.some((t) => /CMIP6/.test(t))).toBe(true);

        await page.evaluate(() => APP.remoteDataPanel.hide());
    });
});
