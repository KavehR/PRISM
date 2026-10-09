/**
 * K08 interim: the included datasets a spin-off page leaves out, as Create
 * Spin-off marks them "not exported yet". The page draws the overview
 * coastlines, one GEBCO-named DEM, the first tracks and volume, the first
 * vector field when it reads grid files, the first S-102 and S-104 surfaces,
 * and every Tropical Signals station read from a station file.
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

const d = (id, dataSpec, dataSource = {}, name = id, included = true) => ({ id, name, dataSpec, dataSource, included });

const DATASETS = [
    d('coast', 'coastlines', { type: 'file', path: 'data/coastlines.json' }),
    d('coastHD', 'coastlines', { type: 'tiles', path: 'data/CoastlinesHD/tiles' }),
    d('gebco', 'dem', { type: 'tiled' }, 'GEBCO_2024'),
    d('vgga', 'dem', { type: 'tiled' }, 'SWOT - VGGA 2025'),
    d('tracksA', 'tracks', { type: 'csv' }),
    d('tracksB', 'tracks', { type: 'csv' }),
    d('volumeA', 'volume', { type: 'binary' }),
    d('volumeB', 'volume', { type: 'remote' }),
    d('s111', 'vector-field', { type: 'grid-files', files: ['a.json'] }),
    d('currents', 'vector-field', { type: 'remote', request: {} }),
    d('s102', '2d-field', { type: 'grid-files', format: 's102', files: ['b.json'] }),
    d('wcs', '2d-field', { type: 'remote' }),
    d('s104', '2d-field', { type: 'grid-files', format: 's104', files: ['c.json'] }),
    d('station', 'ts-water-column', { jsonFile: 'data/TS/converted/x.json' }),
    d('imported', 'ts-water-column', { type: 'file' }),
    d('wms', 'wms'),
    d('sos', 'sos'),
    d('faults', 'vector-features'),
    d('off', 'wms', {}, 'off', false),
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
        const { notExported } = await import('../../src/ui/generators/SpinoffGenerator.js');
        const left = (list) => [...notExported(list)].sort();
        return {
            all: left(datasets),
            // Without the first volume, the second is the page's
            secondVolume: left(datasets.map((x) => (x.id === 'volumeA' ? { ...x, included: false } : x))),
            // A first vector field without grid files takes the place and draws nothing
            streamFirst: left([datasets[9], datasets[8]]),
        };
    }, DATASETS);
    expect(r.all).toEqual(
        ['coastHD', 'currents', 'faults', 'imported', 'sos', 'tracksB', 'vgga', 'volumeB', 'wcs', 'wms'].sort()
    );
    expect(r.secondVolume).not.toContain('volumeB');
    expect(r.streamFirst).toEqual(['currents', 's111']);
});
