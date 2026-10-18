/**
 * H01 regression: one resolver with two roots. codeUrl resolves from the
 * module's own location (any install path), dataUrl from one data root set
 * at boot (default: the app root). In prism-app both give the same URLs the
 * page-relative paths gave before.
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { codeUrl, dataUrl, setDataRoot } from '../../src/utils/appUrls.js';

const ROOT = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..') + path.sep).href;

test('codeUrl and dataUrl resolve from the app root; the data root can move', () => {
    expect(codeUrl('libs/geotiff/geotiff.min.js')).toBe(ROOT + 'libs/geotiff/geotiff.min.js');
    expect(codeUrl()).toBe(ROOT);
    expect(dataUrl('data/coastlines.json')).toBe(ROOT + 'data/coastlines.json');
    try {
        setDataRoot('https://data.example.org/prism');
        expect(dataUrl('api/cors-proxy.php')).toBe('https://data.example.org/prism/api/cors-proxy.php');
        expect(codeUrl('src/x.js')).toBe(ROOT + 'src/x.js');
    } finally {
        setDataRoot(codeUrl());
    }
    expect(dataUrl('data/x')).toBe(ROOT + 'data/x');
});

test('vendor scripts load from the code root', async ({ prismPage: page }) => {
    const r = await page.evaluate(async () => {
        const urls = await import('./src/utils/appUrls.js');
        const { decodeCoverage } = await import('./src/data/decoders/GeoTIFFDecoder.js');
        const { listGpkgLayers } = await import('./src/data/loaders/GeoPackageLoader.js');
        performance.clearResourceTimings();
        await decodeCoverage(new ArrayBuffer(8)).catch(() => {});
        const gpkgError = await listGpkgLayers(new ArrayBuffer(8)).then(
            () => '',
            (e) => String(e?.message || e)
        );
        const pageRelative = (p) => new URL(p, location.href).href;
        return {
            code: urls.codeUrl('libs/x.js') === pageRelative('./libs/x.js'),
            data: urls.dataUrl('data/x.json') === pageRelative('data/x.json'),
            geotiff: document.querySelector('script[data-geotiff-umd="1"]')?.src,
            sqljs: [...document.scripts].map((s) => s.src).find((s) => s.endsWith('sql-wasm.js')),
            wasm: performance
                .getEntriesByType('resource')
                .map((e) => e.name)
                .find((n) => n.endsWith('sql-wasm.wasm')),
            gpkgError,
            expected: pageRelative('./libs/'),
        };
    });
    expect(r.code).toBe(true);
    expect(r.data).toBe(true);
    expect(r.geotiff).toBe(r.expected + 'geotiff/geotiff.min.js');
    expect(r.sqljs).toBe(r.expected + 'sql.js/sql-wasm.js');
    expect(r.wasm).toBe(r.expected + 'sql.js/sql-wasm.wasm');
    // sql.js started: the 8-byte buffer fails as a database, not as a load.
    expect(r.gpkgError).toMatch(/not a database/i);
});

test('old spin-off pages read data from the data root, 2-D field shaders from the code root', async ({
    prismPage: page,
}) => {
    const r = await page.evaluate(async () => {
        const { oldManifest } = await import('./src/app/AppInitializer.js');
        // A copy of its own: the app's has fetched the shaders already
        const { loadFieldShaders } = await import(`./src/rendering/renderers/FieldSurface.js?copy=${Date.now()}`);
        const fetched = [];
        const realFetch = window.fetch;
        window.fetch = (url, opts) => {
            if (/bundles\/gebco|shaders\/iho\//.test(String(url))) {
                fetched.push(new URL(String(url), location.href).href);
            }
            return realFetch(url, opts);
        };
        try {
            // The base path old pages carry is not read
            await oldManifest({
                _basePath: '/elsewhere/',
                datasets: [
                    {
                        id: 'g',
                        name: 'GEBCO_2024',
                        dataSpec: 'Tiled DEM',
                        included: true,
                        dataSource: { type: 'tiled', metadataPath: 'data/GEBCO_2024_metadata.json' },
                    },
                ],
            });
            await loadFieldShaders();
        } finally {
            window.fetch = realFetch;
        }
        return { fetched, root: new URL('./', location.href).href };
    });
    expect(r.fetched).toEqual([
        `${r.root}data/bundles/gebco.json`,
        `${r.root}src/rendering/shaders/iho/surface.vert.glsl?v=2`,
        `${r.root}src/rendering/shaders/iho/surface-sphere.vert.glsl?v=2`,
        `${r.root}src/rendering/shaders/iho/surface.frag.glsl?v=2`,
    ]);
});

test('Tropical Signals stations load from the data root', async ({ prismPage: page }) => {
    await page.waitForFunction(() => APP.layers, null, { timeout: 60000 });
    const r = await page.evaluate(async () => {
        const { loadStation } = await import('./src/modules/tropical-signals/stations.js');
        const fetched = [];
        const realFetch = window.fetch;
        window.fetch = (url, opts) => {
            if (String(url).includes('h01-missing-station')) fetched.push(new URL(String(url), location.href).href);
            return realFetch(url, opts);
        };
        try {
            await loadStation(APP, 'h01-missing-station.json');
        } finally {
            window.fetch = realFetch;
        }
        return { fetched, root: new URL('./', location.href).href };
    });
    expect(r.fetched).toEqual([`${r.root}data/TS/converted/h01-missing-station.json`]);
});

test('Coastlines HD tiles load from the data root', async ({ prismPage: page }) => {
    const r = await page.evaluate(async () => {
        const fetched = [];
        const realFetch = window.fetch;
        window.fetch = (url, opts) => {
            if (String(url).includes('h01-missing')) fetched.push(new URL(String(url), location.href).href);
            return realFetch(url, opts);
        };
        const tiles = APP.layers.get(bundledId('coastlinesHD')).renderer;
        try {
            await tiles._fetchTile('h01-missing/0/0');
        } finally {
            window.fetch = realFetch;
            tiles._tileCache.delete('h01-missing/0/0');
        }
        return { fetched, root: new URL('./', location.href).href };
    });
    expect(r.fetched).toEqual([
        `${r.root}data/CoastlinesHD/tiles/h01-missing/0/0.bin`,
        `${r.root}data/CoastlinesHD/tiles/h01-missing/0/0.json`,
    ]);
});

test('proxied OPeNDAP presets go through this install', async ({ prismPage: page }) => {
    const r = await page.evaluate(async () => {
        const { OPeNDAPAdapter } = await import('./src/data/adapters/OPeNDAPAdapter.js');
        const servers = await new OPeNDAPAdapter().fetchServers();
        return {
            hycom: servers.find((s) => s.id === 'opendap-hycom-uv3z').url,
            cmems: servers.find((s) => s.id === 'opendap-cmems-medsea-phy').url,
            root: new URL('./', location.href).href,
        };
    });
    expect(r.hycom).toBe(`${r.root}api/cors-proxy.php/tds.hycom.org/thredds/dodsC/GLBy0.08/expt_93.0/uv3z`);
    expect(r.cmems).toBe(`${r.root}api/cors-proxy.php/my.cmems-du.eu/thredds/dodsC/cmems_mod_med_phy_my_4.28km_P1D-m`);
});
