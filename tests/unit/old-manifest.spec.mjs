/**
 * The manifest a spin-off page made by the old generator boots
 * (AppInitializer.js oldManifest): each included dataset as an entry, shown,
 * under the page's id and name — its bundle's entry when its data is bundled
 * (the metadata the page never carried: UU-P07's grid, Yelkouan's profile),
 * else its source alone; the controls it leaves out; the view it takes
 * (camera, projection, clipping box); the last dataset selected; its About,
 * menus, sections, panels, timeline; its old dock layout read as the
 * project's. The config is test_exclusions.html's (programs/HMS), with one
 * dataset added that no bundle holds and one unticked.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__old-manifest-harness.html`;
const IMPORTS = {
    three: '../../libs/three.js-master/build/three.module.min.js',
    'three/addons/': '../../libs/three.js-master/examples/jsm/',
    fflate: '../../node_modules/fflate/esm/browser.js',
    xlsx: '../../node_modules/xlsx/xlsx.mjs',
};

const control = (id, included = true) => ({ id, label: id, type: 'slider', included, value: 0 });

/** test_exclusions.html's config (its datasets' ids, types, sources and control choices) */
const CONFIG = {
    _basePath: '/prism/',
    datasets: [
        {
            id: 'coast',
            name: 'Coastlines',
            dataSpec: 'Coastlines',
            included: true,
            controls: [control('opacity')],
            dataSource: { type: 'file', path: 'data/coastlines.json', format: 'json' },
        },
        {
            id: 'gebco',
            name: 'GEBCO_2024',
            dataSpec: 'Tiled DEM',
            included: true,
            controls: [control('elevation_exaggeration', false), control('color_ramp', false), control('opacity')],
            dataSource: {
                type: 'tiled',
                metadataPath: 'data/GEBCO_2024_metadata.json',
                tileFolder: 'data/GEBCO_2024_tile_lz4',
            },
        },
        {
            id: 'vgg',
            name: 'vgg_smooth_Oct16',
            dataSpec: 'Tiled DEM',
            included: true,
            controls: [control('opacity')],
            dataSource: {
                type: 'tiled',
                metadataPath: 'data/vgg_smooth_Oct16_metadata.json',
                tileFolder: 'data/vgg_smooth_Oct16_tile_lz4',
            },
        },
        {
            id: 'yelkouan',
            name: 'Yelkouan Tracking',
            dataSpec: 'Tracking Data',
            included: true,
            controls: [control('opacity')],
            dataSource: { type: 'csv', path: 'data/all-datasets-yelkouans_latest.csv' },
        },
        {
            id: 'own',
            name: 'Own tracks',
            dataSpec: 'Tracking Data',
            included: true,
            controls: [],
            dataSource: { type: 'csv', path: 'data/own-tracks.csv' },
        },
        {
            id: 'unticked',
            name: 'Coastlines HD',
            dataSpec: 'Coastlines',
            included: false,
            controls: [],
            dataSource: { type: 'tiles', path: 'data/CoastlinesHD/tiles', format: 'json-tiles' },
        },
        {
            id: 'uup07',
            name: 'UU-P07',
            dataSpec: '3D Volumetric',
            included: true,
            controls: [control('threshold_to_material', false), control('color_ramp', false), control('trilinear')],
            dataSource: { type: 'file', path: 'data/sat_world.bin', format: 'binary' },
        },
    ],
    viewport: { offsetX: 418, offsetY: 105, sizeX: 16, sizeY: 10, sizeZ: 29, worldZ: 29 },
    globalSettings: {
        projection: 'planar',
        clipping: { west: 29.2, east: 36.7, south: 32.66, north: 37.15 },
        camera: { x: 2, y: 1.5, z: 2 },
    },
    about: { title: 'CIESM Prism 3D data visualization', credits: '' },
    menus: {},
    gradientStops: 'linear-gradient(90deg, rgb(0,0,179) 0%, rgb(255,26,0) 100%)',
    timeline: { duration: 45 },
};

/** CIESM_Prism_3D_data_visualization.html's dock layout (DockManager's old export format) */
const OLD_LAYOUT = {
    left: [
        { panelId: 'outliner-panel', order: 0 },
        { panelId: 'erddap-connector', order: 1 },
    ],
    right: [{ panelId: 'control-panel', order: 0 }],
    top: [],
    bottom: [{ panelId: 'timeline-panel', order: 0 }],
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

test("an old page's config as the manifest its start-up boots", async ({ page }) => {
    const r = await page.evaluate(
        async ({ config, layout }) => {
            const { oldManifest } = await import('../../src/app/AppInitializer.js');
            const m = await oldManifest(config);
            const own = (id) => m.entries.find((e) => e.id === id);
            const { exclusions, ...spinoff } = m.spinoff;
            return {
                format: m.format,
                entries: m.entries.map((e) => [e.id, e.name, e.type, e.state.visible]),
                uup07Grid: own('uup07').source.dataMetadata?.dimensions,
                uup07Depths: own('uup07').source.dataMetadata?.bounds?.depth,
                yelkouanProfile: own('yelkouan').source.trackingMetadata?.profile,
                coastOpacity: own('coast').state.opacity,
                ownSource: own('own').source,
                exclusions,
                view: m.view,
                select: m.select,
                profile: m.profile,
                spinoff,
                layout: (await oldManifest({ datasets: [], dockLayout: layout })).spinoff.dockLayout,
                bare: await oldManifest({}),
            };
        },
        { config: CONFIG, layout: OLD_LAYOUT }
    );
    expect(r.format).toBe('prism-manifest/v1');
    expect(r.entries).toEqual([
        ['coast', 'Coastlines', 'coastlines', true],
        ['gebco', 'GEBCO_2024', 'dem', true],
        ['vgg', 'vgg_smooth_Oct16', 'dem', true],
        ['yelkouan', 'Yelkouan Tracking', 'tracks', true],
        ['own', 'Own tracks', 'tracks', true],
        ['uup07', 'UU-P07', 'volume', true],
    ]);
    // From the bundles: what the old pages never carried
    expect(r.uup07Grid).toEqual({ x: 720, y: 360, z: 29 });
    expect(r.uup07Depths).toEqual([-5000, -2815000]);
    expect(r.yelkouanProfile).toBe('hms-seabirds');
    expect(r.coastOpacity).toBe(0.8);
    expect(r.ownSource).toEqual({ dataSource: { type: 'csv', path: 'data/own-tracks.csv' } });
    expect(r.exclusions).toEqual({
        gebco: { groups: [], controls: ['elevation_exaggeration', 'color_ramp'], clip: [] },
        uup07: { groups: [], controls: ['threshold_to_material', 'color_ramp'], clip: [] },
    });
    expect(r.view).toEqual({
        camera: { position: [2, 1.5, 2], target: [0, 0, 0], up: [0, 1, 0] },
        currentProjection: 'planar',
        clipping: { west: 29.2, east: 36.7, south: 32.66, north: 37.15 },
    });
    expect(r.select).toBe('uup07');
    expect(r.profile).toBeNull();
    expect(r.spinoff).toEqual({
        about: { title: 'CIESM Prism 3D data visualization', credits: '' },
        menus: {},
        sections: {},
        panels: {},
        dockLayout: null,
        timeline: { duration: 45 },
    });
    expect(r.layout).toEqual({
        'outliner-panel': { edge: 'left', order: 0 },
        'erddap-connector': { edge: 'left', order: 1 },
        'control-panel': { edge: 'right', order: 0 },
        'timeline-panel': { edge: 'bottom', order: 0 },
    });
    expect(r.bare).toMatchObject({ entries: [], view: {}, select: null });
});
