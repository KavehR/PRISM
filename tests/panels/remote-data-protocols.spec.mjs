/**
 * H16: the Remote Data panel's protocols describe themselves
 * (ProtocolAdapter.protocol, listed by src/data/adapters/protocols.js) and
 * the panel acts on that: its menu, Custom URL example, saved names, error
 * titles, sign-in and query form.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

const DAP_URL = 'https://dap.example.test/thredds/dodsC/h16.nc';

test('the protocol menu lists each registered adapter as it describes itself', async ({ prismPage: page }) => {
    const r = await page.evaluate(async () => {
        const { PROTOCOLS } = await import('./src/data/adapters/protocols.js');
        const panel = APP.remoteDataPanel;
        const select = panel._protocolSection.select;
        const menu = [...select.options].slice(1).map((o) => [o.value, o.textContent]);
        const examples = {};
        for (const { protocol } of PROTOCOLS) {
            select.value = protocol.id;
            await panel._onProtocolChanged();
            examples[protocol.id] = panel._customUrlInput.placeholder;
        }
        return { menu, examples, protocols: PROTOCOLS.map((A) => A.protocol) };
    });
    // The ids saved projects name (remoteQuery.protocolId)
    const ids = ['erddap', 'opendap', 'thredds', 'wms', 'wfs', 'wcs', 'sos', 'cmems', 'rest'];
    expect(r.protocols.map((p) => p.id)).toEqual(ids);
    expect(r.menu).toEqual(r.protocols.map((p) => [p.id, p.label]));
    for (const p of r.protocols) {
        // Custom URL shows the chosen protocol's example
        expect(p.urlExample, p.id).toMatch(/^https:\/\//);
        expect(r.examples[p.id], p.id).toBe(p.urlExample);
        if (p.kind === 'grid') {
            expect(['erddap', 'opendap'], p.id).toContain(p.loader);
            expect(p.savedName, p.id).toBe(p.id);
        } else {
            expect(p.importLabel && p.datasetType, p.id).toBeTruthy();
        }
    }
    expect(r.examples.opendap).not.toMatch(/erddap/);
});

test('an OPeNDAP or THREDDS stream saves its own protocol and dataset URL', async ({ prismPage: page }) => {
    const r = await page.evaluate(async (url) => {
        const { OPeNDAPAdapter } = await import('./src/data/adapters/OPeNDAPAdapter.js');
        const { THREDDSAdapter } = await import('./src/data/adapters/THREDDSAdapter.js');
        const { currentsFromFrames } = await import('./src/data/loaders/RemoteCurrentsLoader.js');
        const panel = APP.remoteDataPanel;
        const source = (name) => {
            const { type, format, path } = projectManager
                .getAllDatasets()
                .find((d) => d.name.startsWith(name)).dataSource;
            return { type, format, path };
        };
        Object.assign(panel, {
            _adapter: new OPeNDAPAdapter(),
            _selectedServer: url,
            _selectedDataset: { id: url, title: 'H16 volume' },
            _selectedParameter: { id: 'sst', longName: 'SST', units: 'degC', range: [0, 30] },
            _extentValues: { lon: { min: 0, max: 10 }, lat: { min: 30, max: 40 }, depth: { min: 0, max: 10 } },
            _strides: { lat: 1, lon: 1, depth: 1 },
        });
        panel._finalizeStream(panel._selectedParameter, {
            frames: [{ data: new Float32Array(8).fill(0.5), timeMs: Date.UTC(2024, 0, 1) }],
            nLon: 2,
            nLat: 2,
            nDepth: 2,
            depths: [0, 10],
        });
        const volume = source('H16 volume');

        panel._adapter = new THREDDSAdapter();
        panel._selectedDataset = { id: url, title: 'H16 currents' };
        panel._currentsPair = { u: { id: 'u', units: 'm/s' }, v: { id: 'v', units: 'm/s' } };
        panel._selectedParameter = panel._buildCurrentsPseudoParam();
        const frame = (ms) => ({
            u: new Float32Array(4).fill(0.5),
            v: new Float32Array(4).fill(0),
            lats: [30, 40],
            lons: [0, 10],
            nLat: 2,
            nLon: 2,
            timeMs: ms,
            timeISO: new Date(ms).toISOString(),
        });
        const t0 = Date.UTC(2024, 0, 1);
        panel._finalizeCurrentsStream(
            currentsFromFrames([frame(t0), frame(t0 + 3600000)], { latAscending: true }),
            null
        );
        return { volume, currents: source('H16 currents') };
    }, DAP_URL);
    expect(r.volume).toEqual({ type: 'opendap-stream', format: 'opendap', path: DAP_URL });
    expect(r.currents).toEqual({ type: 'thredds-stream-currents', format: 'thredds', path: DAP_URL });
});

test('a server that asks for sign-in names its own service', async ({ prismPage: page }) => {
    await page.route('**/data/servers.json', (route) =>
        route.fulfill({
            json: {
                format: 'prism-servers/v1',
                proxyHosts: [],
                servers: {
                    opendap: [
                        {
                            id: 'h16-named',
                            name: 'Named server',
                            url: 'https://named.example.test/a.nc',
                            status: 'auth',
                            signIn: { service: 'h16-svc', label: 'H16 Service' },
                        },
                        { id: 'h16-bare', name: 'Bare server', url: 'https://bare.example.test/b.nc', status: 'auth' },
                    ],
                },
            },
        })
    );
    const r = await page.evaluate(async () => {
        const { CredentialDialog } = await import('./src/ui/components/CredentialDialog.js');
        const { credentialManager } = await import('./src/utils/CredentialManager.js');
        const titles = [];
        const show = CredentialDialog.show;
        CredentialDialog.show = async ({ title }) => {
            titles.push(title);
            return { username: 'u', secret: 's', persist: false };
        };
        const panel = APP.remoteDataPanel;
        try {
            panel._protocolSection.select.value = 'opendap';
            await panel._onProtocolChanged();
            const options = [...panel._serverSection.select.options].map((o) => o.textContent);
            for (const url of ['https://named.example.test/a.nc', 'https://bare.example.test/b.nc']) {
                panel._serverSection.select.value = url;
                await panel._onServerChanged();
            }
            return {
                titles,
                options,
                stored: ['h16-svc', 'h16-bare', 'cmems'].map((id) => credentialManager.hasCredentials(id)),
            };
        } finally {
            CredentialDialog.show = show;
        }
    });
    expect(r.options).toContain('Named server 🔒');
    expect(r.titles).toEqual(['Sign in — H16 Service', 'Sign in — Bare server']);
    expect(r.stored).toEqual([true, true, false]);
});

test('rejected credentials of any service are asked again, naming it', async ({ prismPage: page }) => {
    const titles = await page.evaluate(async () => {
        const { CredentialDialog } = await import('./src/ui/components/CredentialDialog.js');
        const { eventBus } = await import('./src/utils/EventBus.js');
        const seen = [];
        const show = CredentialDialog.show;
        CredentialDialog.show = async ({ title }) => {
            seen.push(title);
            return null;
        };
        try {
            eventBus.emit('credentials:auth-failed', { serviceId: 'earthdata', label: 'NASA Earthdata' });
            eventBus.emit('credentials:auth-failed', { serviceId: 'cmems' });
            await new Promise((r) => setTimeout(r, 50));
            return seen;
        } finally {
            CredentialDialog.show = show;
        }
    });
    expect(titles).toEqual(['NASA Earthdata — Sign In Again', 'Sign In Again']);
});

test("a failed stream's error names its protocol", async ({ prismPage: page }) => {
    const title = await page.evaluate(async (url) => {
        const { OPeNDAPAdapter } = await import('./src/data/adapters/OPeNDAPAdapter.js');
        const { PrismDialog } = await import('./src/ui/components/PrismDialog.js');
        const panel = APP.remoteDataPanel;
        let shown = null;
        const showError = PrismDialog.showError;
        PrismDialog.showError = (t) => {
            shown = t;
        };
        Object.assign(panel, {
            _adapter: new OPeNDAPAdapter(),
            _selectedServer: url,
            _selectedDataset: { id: url, title: 'H16 failing' },
            _selectedParameter: { id: 'sst', range: [0, 30] },
            _extents: { lat: { min: 30, max: 40 }, lon: { min: 0, max: 10 }, depth: { min: 0, max: 10 } },
        });
        panel._getDepthCoord = async () => {
            throw new Error('no depth axis today');
        };
        try {
            await panel._streamVolumeDataset();
            return shown;
        } finally {
            PrismDialog.showError = showError;
            delete panel._getDepthCoord;
        }
    }, DAP_URL);
    expect(title).toBe('OPeNDAP Stream Error');
});

test('a parameter that declares query fields shows its form, gone after a protocol switch', async ({
    prismPage: page,
}) => {
    const r = await page.evaluate(async () => {
        const panel = APP.remoteDataPanel;
        const select = panel._protocolSection.select;
        select.value = 'wfs';
        await panel._onProtocolChanged();
        panel._parameters = [
            { id: 'q', name: 'Query', queryFields: [{ id: 'mag', label: 'Magnitude', type: 'number', default: 5 }] },
        ];
        panel._populateParameterDropdown();
        panel._paramSection.select.value = 'q';
        panel._onParameterChanged();
        const shown = {
            form: !!panel.panel.querySelector('.rest-query-fields'),
            values: panel._collectQueryValues(),
            label: panel._importBtn.textContent,
        };
        select.value = 'erddap';
        await panel._onProtocolChanged();
        return { shown, after: !!panel.panel.querySelector('.rest-query-fields') };
    });
    expect(r.shown).toEqual({ form: true, values: { mag: '5' }, label: 'Import Features' });
    expect(r.after).toBe(false);
});
