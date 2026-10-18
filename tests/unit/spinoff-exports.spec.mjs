/**
 * K08: the included datasets a spin-off page leaves out, as Create Spin-off
 * marks them "not exported yet": those whose data only the author's app
 * holds (imported from disk, a GeoJSON saved to the author's disk) and a
 * draped WMS when the spin-off holds no elevation DEM to drape it on. Every
 * other one, whatever its type's source (files, tiles, a service request),
 * is carried by reference.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__spinoff-harness.html`;
const IMPORTS = {
    three: '../../libs/three.js-master/build/three.module.min.js',
    'three/addons/': '../../libs/three.js-master/examples/jsm/',
    fflate: '../../node_modules/fflate/esm/browser.js',
    xlsx: '../../node_modules/xlsx/xlsx.mjs',
};

const d = (id, dataSpec, dataSource = {}, extra = {}) => ({ id, name: id, dataSpec, dataSource, ...extra });
const WMS = { serverUrl: 'https://ogc.test/wms', layerName: 'a', version: '1.3.0' };

const DATASETS = [
    d('coast', 'coastlines', { type: 'file', path: 'data/coastlines.json', format: 'json' }),
    d('coastHD', 'coastlines', { type: 'tiles', path: 'data/CoastlinesHD/tiles', format: 'json-tiles' }),
    d('gebco', 'dem', { type: 'tiled', metadataPath: 'data/GEBCO_2024_metadata.json' }),
    d('vgga', 'dem', { type: 'tiled', metadataPath: 'data/vgg_smooth_Oct16_metadata.json' }),
    d('tracks', 'tracks', { type: 'csv', path: 'data/all-datasets-yelkouans_latest.csv' }),
    d('tracksImported', 'tracks', { type: 'file', format: 'csv' }, { localData: { text: 'id,time\n1,2' } }),
    d('volume', 'volume', { type: 'file', path: 'data/sat_world.bin', format: 'binary' }),
    d('volumeStream', 'volume', { type: 'remote', request: {} }),
    d('volumeImported', 'volume', { type: 'file', format: 'netcdf' }, { frames: 2 }),
    d('s111', 'vector-field', { type: 'grid-files', files: ['a.json'] }),
    d('currents', 'vector-field', { type: 'remote', request: {} }),
    d('s102', '2d-field', { type: 'grid-files', format: 's102', files: ['b.json'] }),
    d('wcs', '2d-field', { type: 'wcs' }),
    d('s104', '2d-field', { type: 'grid-files', format: 's104', files: ['c.json'] }),
    d('station', 'ts-water-column', { jsonFile: 'data/TS/converted/x.json' }),
    // Vector features: a bundled shapefile, a WFS feature type, a REST catalogue, the catalogue saved
    // to the author's disk (Convert to Static › Download)
    d('faults', 'vector-features', { type: 'local', path: 'data/Mascle/faults.shp' }),
    d('wfs', 'vector-features', { type: 'wfs' }, { wfsMetadata: { serverUrl: 'https://ogc.test/wfs', typeName: 'a' } }),
    d(
        'quakes',
        'vector-features',
        { type: 'remote' },
        { dataMetadata: { remoteQuery: { type: 'rest-api', baseUrl: 'https://rest.test/query', requests: [] } } }
    ),
    d('quakesOnDisk', 'vector-features', { type: 'file', format: 'geojson', path: 'Quakes.geojson' }),
    d('wms', 'wms', { type: 'wms' }, { wmsMetadata: WMS }),
    d('wmsDraped', 'wms', { type: 'wms' }, { wmsMetadata: { ...WMS, drapeOnTerrain: true } }),
    d('sos', 'sos', { type: 'sos' }, { sosMetadata: { serverUrl: 'https://ogc.test/sos', stations: [] } }),
    d('wmsOff', 'wms', { type: 'wms' }, { wmsMetadata: WMS, included: false }),
];

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.goto(HARNESS_URL);
});

test('the datasets a spin-off page leaves out', async ({ page }) => {
    const r = await page.evaluate(async (datasets) => {
        await import('../../src/types/coreTypes.js');
        await import('../../src/modules/tropical-signals/index.js');
        const { Dataset } = await import('../../src/project/Dataset.js');
        const { projectManager } = await import('../../src/project/ProjectManager.js');
        const { leftOut, carried } = await import('../../src/ui/generators/SpinoffGenerator.js');
        for (const { frames, ...options } of datasets) {
            if (frames) {
                options.localData = { frames: Array.from({ length: frames }, () => ({ data: new Float32Array(8) })) };
            }
            projectManager.addDataset(new Dataset(options));
        }
        // A spin-off with every dataset ticked but one, then GEBCO unticked too
        const config = (off = []) => ({
            datasets: datasets.map((x) => ({
                id: x.id,
                dataSpec: x.dataSpec,
                included: x.included !== false && !off.includes(x.id),
            })),
            globalSettings: {},
        });
        const app = {
            projectManager,
            viewportManager: {
                getEffectiveLatLonRange: () => ({ lonMin: -180, lonMax: 180, latMin: -90, latMax: 90 }),
            },
            // GEBCO holds metres (the reference terrain); VGGA does not
            layers: { terrain: { accepts: (id) => id === 'gebco' } },
        };
        return {
            left: [...leftOut(app, config())].sort(),
            withoutGebco: [...leftOut(app, config(['gebco']))].sort(),
            carried: datasets.filter((x) => carried(x)).map((x) => x.id),
        };
    }, DATASETS);
    expect(r.left).toEqual(['quakesOnDisk', 'tracksImported', 'volumeImported']);
    // Only an elevation DEM takes a drape: VGGA does not
    expect(r.withoutGebco).toEqual(['quakesOnDisk', 'tracksImported', 'volumeImported', 'wmsDraped']);
    expect(r.carried).toEqual(DATASETS.map((x) => x.id));
});
