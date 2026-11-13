/**
 * Dataset entries (K04): embedded data travels as ZIP files and comes back
 * as bytes; a portable save embeds remote data; reading an older file, the
 * datasets its recipe steps restore with their data stay with those steps,
 * the others become entries; a dataset's own clipping and own exaggeration
 * travel with it; a bundle's datasets start from an example's settings.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__entries-harness.html`;
const IMPORTS = importsFor('../../');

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

test("a dataset's own clipping travels in its entry when it is not the one it starts with", async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { Dataset } = await import('../../src/project/Dataset.js');
        const { saveEntry, entryDataset } = await import('../../src/project/DatasetEntries.js');
        const make = () =>
            new Dataset({
                name: 'DEM a',
                dataSpec: 'dem',
                dataSource: { type: 'tiled', metadataPath: 'data/a.json' },
                dataMetadata: { bounds: { depth: [-5000, -2815000] } },
            });
        const own = make();
        own.clipping.geo = { west: 12, east: 20, south: 36, north: 42 };
        own.clipping.allSync = false;
        const cut = make();
        cut.clipping.depth = { top: 100, bottom: 600 };
        const [ownEntry, cutEntry] = [own, cut].map((ds) => JSON.parse(JSON.stringify(saveEntry(ds))));
        return {
            plain: 'clipping' in saveEntry(make()),
            own: ownEntry.clipping,
            cut: cutEntry.clipping,
            ownBack: entryDataset(ownEntry).clipping,
            cutBack: entryDataset(cutEntry).clipping,
        };
    });
    expect(r.plain).toBe(false);
    expect(r.own).toEqual({
        geo: { west: 12, east: 20, south: 36, north: 42 },
        depth: { top: 5, bottom: 2815 },
        allSync: false,
    });
    expect(r.cut).toEqual({
        geo: { west: -180, east: 180, south: -90, north: 90 },
        depth: { top: 100, bottom: 600 },
        allSync: true,
    });
    expect(r.ownBack).toEqual(r.own);
    expect(r.cutBack).toEqual(r.cut);
});

test('a dataset\'s own exaggeration (Elevation "(all sync)" unticked) travels in its entry, its project record and an example\'s settings', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { Dataset, ownExaggeration } = await import('../../src/project/Dataset.js');
        const { saveEntry, entryDataset } = await import('../../src/project/DatasetEntries.js');
        const make = (elevation) =>
            new Dataset({
                name: 'UU-P07',
                dataSpec: 'dem',
                dataSource: { type: 'tiled', metadataPath: 'data/a.json' },
                elevation,
            });
        const own = make({ allSync: false, surface: 103, depth: 7 });
        const entry = JSON.parse(JSON.stringify(saveEntry(own)));
        return {
            synced: make().elevation,
            plain: 'elevation' in saveEntry(make()),
            // A pair missing a value, or below the setters' floor
            partial: make({ allSync: false, surface: 50 }).elevation,
            floor: make({ allSync: false, surface: 0, depth: 7 }).elevation,
            entry: entry.elevation,
            back: ownExaggeration(entryDataset(entry)),
            record: ownExaggeration(Dataset.deserialize(JSON.parse(JSON.stringify(own.serialize())))),
        };
    });
    expect(r.synced).toEqual({ allSync: true });
    expect(r.plain).toBe(false);
    expect(r.partial).toEqual({ allSync: true });
    expect(r.floor).toEqual({ allSync: false, surface: 0.1, depth: 7 });
    expect(r.entry).toEqual({ allSync: false, surface: 103, depth: 7 });
    expect(r.back).toEqual({ surface: 103, depth: 7 });
    expect(r.record).toEqual({ surface: 103, depth: 7 });
});

test('an entry saved as a WFS layer restores as vector features', async ({ page }) => {
    const r = await page.evaluate(async () => {
        await import('../../src/project/Dataset.js');
        const { restoreEntry } = await import('../../src/project/DatasetEntries.js');
        const added = [];
        const entry = {
            type: 'wfs',
            id: 'w1',
            name: 'WFS a',
            source: {
                dataSource: { type: 'wfs' },
                dataMetadata: { bounds: { lon: [2, 12], lat: [40, 46] } },
                wfsMetadata: { serverUrl: 'https://ogc.test/wfs', typeName: 'a', version: '2.0.0', outputFormats: [] },
            },
            state: { visible: true, opacity: 0.5, wfs_color: 0x33cc66 },
        };
        const ds = restoreEntry(entry, {
            projectManager: { addDataset: (d) => added.push(d.id) },
            layers: { create() {} },
            bridgeFor: () => ({ applyValue() {} }),
        });
        return {
            type: ds.dataSpec,
            typeName: ds.wfsMetadata.typeName,
            color: ds.wfsMetadata.color,
            opacity: ds.visualization.opacity,
            added,
        };
    });
    expect(r).toEqual({ type: 'vector-features', typeName: 'a', color: 0x33cc66, opacity: 0.5, added: ['w1'] });
});

test('a type without map layers reopens its saved datasets itself (Bundles)', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { typeRegistry } = await import('../../src/types/TypeRegistry.js');
        const { Bundles } = await import('../../src/app/Bundles.js');
        const reopened = [];
        // A plugin's type that shows its datasets in its own windows (as MetaCube)
        typeRegistry.register({
            id: 'own-views',
            label: 'Own views',
            controls: () => [{ id: 'size', type: 'slider', valueKey: 'visualization.size' }],
            save: (ds) => ({ dataSource: { ...ds.dataSource } }),
            restore: ({ id, name, type, source }) => ({ id, name, dataSpec: type, ...source }),
            reopen: async (ds) => {
                reopened.push(ds.id);
                return ds.dataSource.reads;
            },
        });
        const added = [];
        const replayed = [];
        const named = [];
        const bundles = new Bundles({
            projectManager: { getDataset: () => null, addDataset: (ds) => added.push(ds.id) },
            layers: { create: () => null, remove: () => false },
            bridgeFor: (ds) => ({ applyValue: (id, value) => replayed.push([ds.id, id, value]) }),
            notLoaded: async (label, entries) => {
                named.push(...entries.map((e) => e.id));
                return false;
            },
        });
        const entry = (id, reads) => ({
            type: 'own-views',
            id,
            name: id,
            source: { dataSource: { type: 'own', reads } },
            state: { visible: true, size: 3 },
        });
        const { failed } = await bundles.restore('a file', [entry('a', true), entry('b', false)]);
        return { reopened, added, replayed, failed: failed.map((e) => e.id), named };
    });
    expect(r).toEqual({
        reopened: ['a', 'b'],
        added: ['a'],
        replayed: [['a', 'size', 3]],
        failed: ['b'],
        named: ['b'],
    });
});

test("a bundle's datasets start from an example's settings and know their entry; an older step's eye leaves a set one", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { typeRegistry } = await import('../../src/types/TypeRegistry.js');
        const { Bundles } = await import('../../src/app/Bundles.js');
        typeRegistry.register({
            id: 'own-views',
            label: 'Own views',
            controls: () => [{ id: 'size', type: 'slider', valueKey: 'visualization.size' }],
            save: (ds) => ({ dataSource: { ...ds.dataSource } }),
            restore: ({ id, name, type, source }) => ({ id, name, dataSpec: type, ...source }),
            reopen: async () => true,
        });
        // The coastlines and GEBCO bundles as an older step loads them (it shows the coastlines)
        const entry = (name, path) => ({
            type: 'own-views',
            name,
            source: { dataSource: { type: 'own', path } },
            state: { visible: false, size: 1 },
        });
        const bundlesWith = (settings) => {
            const datasets = [];
            const replayed = [];
            const bundles = new Bundles({
                projectManager: {
                    getDataset: () => null,
                    getAllDatasets: () => datasets,
                    addDataset: (ds) => datasets.push(ds),
                },
                layers: { create: () => null, remove: () => false },
                bridgeFor: (ds) => ({ applyValue: (id, value) => replayed.push([ds.name, id, value]) }),
            });
            const read = (key, entries) => bundles._read.set(key, Promise.resolve({ key, label: key, entries }));
            read('coastlines', [entry('Coastlines', 'data/coastlines.json')]);
            read('gebco', [entry('GEBCO_2024', 'data/gebco')]);
            return bundles.step('coastlinesGebco', { settings }).then(() => ({
                datasets: datasets.map((ds) => [
                    ds.name,
                    ds._bundleEntry,
                    ds.visualization.visible,
                    ds.visualization.size,
                    ds.elevation,
                ]),
                replayed,
            }));
        };
        return {
            plain: await bundlesWith(null),
            set: await bundlesWith({
                coastlines: { Coastlines: { visible: false, size: 7 } },
                // Its own exaggeration from the start, as an entry carries it (not a control value)
                gebco: { GEBCO_2024: { size: 3, elevation: { allSync: false, surface: 103, depth: 7 } } },
            }),
        };
    });
    const synced = { allSync: true };
    // Without settings: the step shows the coastlines; nothing replayed
    expect(r.plain).toEqual({
        datasets: [
            ['Coastlines', { bundle: 'coastlines', name: 'Coastlines' }, true, 1, synced],
            ['GEBCO_2024', { bundle: 'gebco', name: 'GEBCO_2024' }, false, 1, synced],
        ],
        replayed: [],
    });
    // With them: their values from the start, replayed; the coastlines' eye as set
    expect(r.set).toEqual({
        datasets: [
            ['Coastlines', { bundle: 'coastlines', name: 'Coastlines' }, false, 7, synced],
            [
                'GEBCO_2024',
                { bundle: 'gebco', name: 'GEBCO_2024' },
                false,
                3,
                { allSync: false, surface: 103, depth: 7 },
            ],
        ],
        replayed: [
            ['Coastlines', 'size', 7],
            ['GEBCO_2024', 'size', 3],
        ],
    });
});
