/**
 * H15: the Remote Data panel's servers and the CORS proxy's hosts come from
 * one deployment file, data/servers.json (src/data/servers.js,
 * api/cors-proxy.php). Without it no server is listed and the proxy refuses
 * every host.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HARNESS_URL = `${APP_BASE}/tests/unit/__servers-harness.html`;

const ADAPTERS = {
    erddap: 'ERDDAPAdapter',
    opendap: 'OPeNDAPAdapter',
    thredds: 'THREDDSAdapter',
    wms: 'WMSAdapter',
    wfs: 'WFSAdapter',
    wcs: 'WCSAdapter',
    sos: 'SOSAdapter',
    cmems: 'CMEMSAdapter',
    rest: 'RESTAdapter',
};

const server = (p) => ({ id: `${p}-x`, name: `${p} X`, url: `https://${p}.example.test/x`, status: 'ok' });

/** One server per protocol; OPeNDAP's goes through this install's proxy and asks for sign-in. */
const STAND_IN = {
    format: 'prism-servers/v1',
    proxyHosts: ['example.test'],
    servers: {
        ...Object.fromEntries(Object.keys(ADAPTERS).map((p) => [p, [server(p)]])),
        opendap: [
            {
                id: 'opendap-x',
                name: 'opendap X',
                url: 'api/cors-proxy.php/example.test/x.nc',
                status: 'auth',
                signIn: { service: 'svc', label: 'Service' },
            },
        ],
        rest: [
            {
                ...server('rest'),
                endpoints: [
                    {
                        id: 'quakes',
                        title: 'Quakes',
                        queryFields: [{ id: 'minmag', label: 'Min mag', type: 'number', default: 4 }],
                        presets: [{ id: 'big', name: 'Big ones', params: { minmag: '7' } }],
                    },
                ],
            },
        ],
    },
};

/** A blank page of this install whose data/servers.json answers `reply`. */
async function openHarness(page, reply) {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8">' })
    );
    await page.route(`**${APP_BASE}/data/servers.json`, (route) => route.fulfill(reply));
    await page.goto(HARNESS_URL);
}

/** Every adapter's server list. */
function listAll(page) {
    return page.evaluate(async (adapters) => {
        const lists = {};
        for (const [protocol, name] of Object.entries(adapters)) {
            const mod = await import(`../../src/data/adapters/${name}.js`);
            lists[protocol] = await new mod[name]().fetchServers();
        }
        return { lists, root: new URL('../../', location.href).href };
    }, ADAPTERS);
}

test('each protocol lists the servers data/servers.json names', async ({ page }) => {
    await openHarness(page, { json: STAND_IN });
    const { lists, root } = await listAll(page);
    for (const p of ['erddap', 'thredds', 'wms', 'wfs', 'wcs', 'sos', 'cmems', 'rest']) {
        expect(lists[p], p).toEqual([server(p)]);
    }
    // A path on this install resolves against it
    expect(lists.opendap).toEqual([
        {
            id: 'opendap-x',
            name: 'opendap X',
            url: `${root}api/cors-proxy.php/example.test/x.nc`,
            status: 'auth',
            signIn: { service: 'svc', label: 'Service' },
        },
    ]);
});

test("a REST server's endpoints, query fields and presets come from the file", async ({ page }) => {
    await openHarness(page, { json: STAND_IN });
    const r = await page.evaluate(async () => {
        const { RESTAdapter } = await import('../../src/data/adapters/RESTAdapter.js');
        const rest = new RESTAdapter();
        const [listed] = await rest.fetchServers();
        return {
            endpoints: await rest.fetchDatasets(listed.url),
            params: await rest.fetchParameters(listed.url, 'quakes'),
        };
    });
    expect(r.endpoints).toEqual([{ id: 'quakes', title: 'Quakes', description: '' }]);
    expect(r.params).toEqual([
        {
            id: 'big',
            name: 'Big ones',
            isPreset: true,
            presetConfig: { id: 'big', name: 'Big ones', params: { minmag: '7' } },
        },
        {
            id: '__custom__',
            name: 'Custom query...',
            isCustom: true,
            queryFields: [{ id: 'minmag', label: 'Min mag', type: 'number', default: 4 }],
        },
    ]);
});

for (const [kind, reply] of [
    ['missing', { status: 404, body: '' }],
    ['broken', { json: { format: 'prism-profile/v1', servers: STAND_IN.servers } }],
]) {
    test(`a ${kind} data/servers.json lists no server`, async ({ page }) => {
        await openHarness(page, reply);
        const { lists } = await listAll(page);
        expect(lists).toEqual(Object.fromEntries(Object.keys(ADAPTERS).map((p) => [p, []])));
        // A custom REST URL still answers with its query entry
        const custom = await page.evaluate(async () => {
            const { RESTAdapter } = await import('../../src/data/adapters/RESTAdapter.js');
            return new RESTAdapter().fetchDatasets('https://custom.example.test/api');
        });
        expect(custom).toEqual([{ id: 'query', title: 'Query' }]);
    });
}

test('the shipped file names every host its servers reach through the proxy', () => {
    const file = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/servers.json'), 'utf8'));
    expect(file.format).toBe('prism-servers/v1');
    const proxied = Object.values(file.servers)
        .flat()
        .map((s) => s.url.match(/^api\/cors-proxy\.php\/([^/]+)/)?.[1])
        .filter(Boolean);
    expect(proxied.length).toBeGreaterThan(0);
    expect(proxied.filter((host) => !file.proxyHosts.includes(host))).toEqual([]);
});

test('the NOAA PSL presets go through the proxy: PSL sends no CORS header', () => {
    const file = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/servers.json'), 'utf8'));
    const psl = file.servers.opendap.filter((s) => s.id.startsWith('opendap-psl-'));
    expect(psl.length).toBe(2);
    for (const s of psl) expect(s.url).toMatch(/^api\/cors-proxy\.php\/psl\.noaa\.gov\//);
});

test('NOAA CoastWatch ERDDAP goes through the proxy: it sends no CORS header', () => {
    const file = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/servers.json'), 'utf8'));
    const coastwatch = file.servers.erddap.find((s) => s.id === 'erddap-coastwatch');
    expect(coastwatch.url).toBe('api/cors-proxy.php/coastwatch.pfeg.noaa.gov/erddap');
});

test('no server or proxy host Copernicus Marine retired: cmems-du.eu was taken over, its ERDDAP and WMS have no address', () => {
    const file = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/servers.json'), 'utf8'));
    const retired = /cmems-du\.eu|(erddap|wms)\.marine\.copernicus\.eu/;
    expect(file.proxyHosts.filter((host) => retired.test(host))).toEqual([]);
    const urls = Object.values(file.servers)
        .flat()
        .map((s) => s.url);
    expect(urls.filter((url) => retired.test(url))).toEqual([]);
});

test('the proxy reaches only the hosts data/servers.json names, none without a readable file', async ({ request }) => {
    // A copy of the proxy with its own data folder, removed after
    const dir = fs.mkdtempSync(path.join(ROOT, 'tests', '__proxy-'));
    const file = path.join(dir, 'data', 'servers.json');
    const ask = async (host) => {
        const res = await request.get(`${APP_BASE}/tests/${path.basename(dir)}/api/cors-proxy.php/${host}/x`);
        return { status: res.status(), refused: (await res.text()).startsWith('Host not allowed') };
    };
    try {
        fs.mkdirSync(path.join(dir, 'api'));
        fs.mkdirSync(path.join(dir, 'data'));
        fs.copyFileSync(path.join(ROOT, 'api', 'cors-proxy.php'), path.join(dir, 'api', 'cors-proxy.php'));

        fs.writeFileSync(file, JSON.stringify({ format: 'prism-servers/v1', proxyHosts: ['example.test'] }));
        expect(await ask('tds.hycom.org')).toEqual({ status: 403, refused: true });
        // Listed: the proxy goes upstream (a .test host never resolves)
        const listed = await ask('example.test');
        expect(listed.refused).toBe(false);
        expect(listed.status).not.toBe(403);

        fs.writeFileSync(file, '{ "format": "prism-servers/v1", "proxyHosts": [');
        expect(await ask('example.test')).toEqual({ status: 403, refused: true });

        fs.rmSync(file);
        expect(await ask('example.test')).toEqual({ status: 403, refused: true });
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
