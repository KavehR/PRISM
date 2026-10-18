/**
 * K08: the included datasets a spin-off page leaves out, as Create Spin-off
 * marks them "not exported yet": those of the types spin-offs do not carry
 * yet (vector features, WMS, SOS) and those that keep their data only
 * embedded (imported from disk). Every other one, whatever its type's
 * source (files, tiles, a service request), is carried by reference.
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
    d('wms', 'wms', { type: 'wms' }),
    d('sos', 'sos', { type: 'sos' }),
    d('faults', 'vector-features', { type: 'file', path: 'data/x.geojson' }),
    d('wmsOff', 'wms', { type: 'wms' }, { included: false }),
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
        for (const { id, name, dataSpec, dataSource, localData, frames } of datasets) {
            const options = { id, name, dataSpec, dataSource, localData };
            if (frames) {
                options.localData = { frames: Array.from({ length: frames }, () => ({ data: new Float32Array(8) })) };
            }
            projectManager.addDataset(new Dataset(options));
        }
        // A spin-off with every dataset ticked but one
        const config = {
            datasets: datasets.map((x) => ({ id: x.id, dataSpec: x.dataSpec, included: x.included !== false })),
            globalSettings: {},
        };
        const app = {
            projectManager,
            viewportManager: {
                getEffectiveLatLonRange: () => ({ lonMin: -180, lonMax: 180, latMin: -90, latMax: 90 }),
            },
        };
        return {
            left: [...leftOut(app, config)].sort(),
            carried: datasets.filter((x) => carried(x)).map((x) => x.id),
        };
    }, DATASETS);
    expect(r.left).toEqual(['faults', 'sos', 'tracksImported', 'volumeImported', 'wms']);
    expect(r.carried).not.toContain('faults');
    expect(r.carried).not.toContain('wms');
    expect(r.carried).not.toContain('sos');
    expect(r.carried).toContain('station');
});
