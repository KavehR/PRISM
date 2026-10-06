/**
 * Dataset entries (K04): embedded data travels as ZIP files and comes back
 * as bytes; a portable save embeds remote data; reading an older file, the
 * datasets its recipe steps restore with their data stay with those steps,
 * the others become entries.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__entries-harness.html`;
const IMPORTS = {
    three: '../../libs/three.js-master/build/three.module.min.js',
    fflate: '../../node_modules/fflate/esm/browser.js',
};

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.goto(HARNESS_URL);
});

test('embedded data and the portable flag reach the entry and come back', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { Dataset } = await import('../../src/project/Dataset.js');
        const { saveEntry, packEntries, unpackEntries } = await import('../../src/project/DatasetEntries.js');
        const features = [{ type: 'Feature', geometry: { type: 'Point', coordinates: [1, 2] }, properties: {} }];
        const imported = new Dataset({
            name: 'imp',
            dataSpec: 'vector-features',
            dataSource: { type: 'file', format: 'geopackage', file: 'x.gpkg', layer: 'imp' },
            localData: { geomType: 'Point', features },
        });
        const remote = new Dataset({
            name: 'rest',
            dataSpec: 'vector-features',
            dataSource: { type: 'remote' },
            dataMetadata: { remoteQuery: { type: 'rest-api', baseUrl: 'https://r.test', requests: [] } },
        });
        remote._geoJsonFeatures = features;
        const assetNames = (ds, portable) => Object.keys(saveEntry(ds, { portable }).assets || {});
        const { entries, files } = packEntries([saveEntry(imported)]);
        const [back] = unpackEntries(JSON.parse(JSON.stringify(entries)), files);
        return {
            imported: assetNames(imported, false),
            remoteLight: assetNames(remote, false),
            remotePortable: assetNames(remote, true),
            zipPaths: Object.keys(files),
            restored: JSON.parse(new TextDecoder().decode(back.assets['features.json'])).features.length,
        };
    });
    expect(r.imported).toEqual(['features.json']);
    expect(r.remoteLight).toEqual([]);
    expect(r.remotePortable).toEqual(['features.json']);
    expect(r.zipPaths).toEqual([expect.stringMatching(/^assets\/entries\/.+\/features\.json$/)]);
    expect(r.restored).toBe(1);
});

test('an older file keeps recipe-restored datasets with their steps', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { Dataset } = await import('../../src/project/Dataset.js');
        const { projectManager, PROJECT_FORMAT_V2 } = await import('../../src/project/ProjectManager.js');
        const { createZip } = await import('../../src/project/ZipContainer.js');
        const geojson = new Dataset({
            id: 'g1',
            name: 'Static copy',
            dataSpec: 'Geo-Tectonic',
            dataSource: { type: 'file', format: 'geojson', path: '', embedded: true },
        });
        const rest = new Dataset({
            id: 'r1',
            name: 'Catalogue',
            dataSpec: 'Geo-Tectonic',
            dataSource: { type: 'remote' },
            dataMetadata: { remoteQuery: { type: 'rest-api', baseUrl: 'https://r.test', requests: [] } },
        });
        const manifest = {
            format: PROJECT_FORMAT_V2,
            metadata: { name: 'older' },
            recipes: [
                { step: 'file.geojson', datasetId: 'g1', name: 'Static copy', assetKey: 'assets/g1.json' },
                { step: 'remote.restore', datasetId: 'r1', name: 'Catalogue', query: {} },
            ],
            datasets: [geojson.serialize(), rest.serialize()],
        };
        const loaded = await projectManager.loadProject(new File([createZip(manifest)], 'older.prism'));
        return {
            entries: loaded.entries.map((e) => e.id),
            datasets: [...projectManager.datasets.keys()],
        };
    });
    expect(r.entries).toEqual(['r1']);
    expect(r.datasets).toEqual(['g1']);
});
