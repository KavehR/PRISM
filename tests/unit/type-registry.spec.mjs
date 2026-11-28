/**
 * D1 regression: one registration per dataset type, keyed by a stable id.
 * Type strings saved by older versions (.prism files, generated spin-off
 * pages) resolve through aliases; saving writes ids.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__type-registry-harness.html`;
const IMPORTS = importsFor('../../');

// Old saved string → id.
const OLD_TO_ID = {
    '3D Volumetric': 'volume',
    'Tiled DEM': 'dem',
    'Tracking Data': 'tracks',
    Coastlines: 'coastlines',
    'S-111 Current': 'vector-field',
    'Geo-Tectonic': 'vector-features',
    '2D Overlay': '2d-field',
    'WMS Overlay': 'wms',
    'SOS Stations': 'sos',
    'WFS Vector': 'vector-features',
    wfs: 'vector-features',
    'WCS Coverage': '2d-field',
    wcs: '2d-field',
    'S-102 Bathymetry': '2d-field',
    s102: '2d-field',
    'S-104 Water Level': '2d-field',
    s104: '2d-field',
    'TS Water Column': 'ts-water-column',
    'KEGG Network': 'kegg-network',
    Metagenome: 'metagenome',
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

// Types that came later: no older strings name them
const NEWER_IDS = ['particles', 'geotraces-station', 'mosaic-source'];

test('every type id has one registration; old strings are aliases', async ({ page }) => {
    const r = await page.evaluate(async (oldToId) => {
        const { DataSpec } = await import('../../src/project/Dataset.js');
        await import('../../src/modules/tropical-signals/index.js');
        await import('../../src/modules/geotraces/index.js');
        await import('../../plugins/metacube/index.js');
        const { typeRegistry } = await import('../../src/types/TypeRegistry.js');
        let duplicate = null;
        try {
            typeRegistry.register({ id: 'probe', label: 'Probe', aliases: ['Tiled DEM'] });
        } catch (e) {
            duplicate = e.message;
        }
        return {
            ids: Object.values(DataSpec).sort(),
            registered: typeRegistry
                .all()
                .map((t) => t.id)
                .sort(),
            unlabelled: typeRegistry.all().filter((t) => typeof t.label !== 'string' || !t.label).length,
            resolved: Object.fromEntries(Object.keys(oldToId).map((s) => [s, typeRegistry.resolve(s)])),
            unknown: [typeRegistry.resolve('No Such Type'), typeRegistry.get('No Such Type')],
            byAlias: typeRegistry.get('S-111 Current')?.id,
            duplicate,
        };
    }, OLD_TO_ID);
    expect(r.registered).toEqual(r.ids);
    expect(r.ids).toEqual([...new Set([...Object.values(OLD_TO_ID), ...NEWER_IDS])].sort());
    expect(r.unlabelled).toBe(0);
    expect(r.resolved).toEqual(OLD_TO_ID);
    expect(r.unknown).toEqual(['No Such Type', null]);
    expect(r.byAlias).toBe('vector-field');
    expect(r.duplicate).toContain('Tiled DEM');
});

test('old saved strings load as ids and saving writes ids', async ({ page }) => {
    const r = await page.evaluate(async (oldToId) => {
        const { Dataset, DataSpec } = await import('../../src/project/Dataset.js');
        await import('../../src/modules/tropical-signals/index.js');
        await import('../../src/modules/geotraces/index.js');
        await import('../../plugins/metacube/index.js');
        const loaded = {};
        const saved = {};
        for (const old of Object.keys(oldToId)) {
            const ds = Dataset.deserialize({ id: `id-${old}`, name: old, dataSpec: old });
            loaded[old] = ds.dataSpec;
            saved[old] = ds.serialize().dataSpec;
        }

        // Project reload matches saved state by type when names differ.
        const { projectManager } = await import('../../src/project/ProjectManager.js');
        const { reconcileVizState } = await import('../../src/project/RecipeSerializer.js');
        const dem = projectManager.addDataset(new Dataset({ name: 'GEBCO', dataSpec: DataSpec.DEM_TILED }));
        reconcileVizState(projectManager, [
            { id: 'old-id', name: 'Older name', dataSpec: 'Tiled DEM', visualization: { opacity: 0.4 } },
        ]);
        return {
            loaded,
            saved,
            demOpacity: dem.visualization.opacity,
        };
    }, OLD_TO_ID);
    expect(r.loaded).toEqual(OLD_TO_ID);
    expect(r.saved).toEqual(OLD_TO_ID);
    expect(r.demOpacity).toBe(0.4);
});

// D1.b: aptitudes moved from Dataset.js unchanged; the 9 unread flags dropped.
const PS = ['planar:Planar', 'spherical:Spherical'];
const APTITUDES = {
    volume: [['iso:ISO Surface', 'mip:MIP', 'mip_lit:MIP Lit', 'mip_ao:MIP AO', 'mida:MIDA'], PS, true, true, false],
    dem: [['surface:Surface', 'wireframe:Wireframe'], PS, true, false, false],
    tracks: [['lines:Trajectory Lines', 'points:Points Only', 'fatlines:Fat Lines'], PS, false, false, true],
    coastlines: [['lines:Lines'], PS, false, false, false],
    'vector-field': [['arrows:Vector Arrows'], PS, false, false, true],
    'vector-features': [[], PS, false, false, false],
    '2d-field': [['surface:Surface'], PS, false, false, false],
    wms: [['overlay:Raster Overlay'], PS, false, false, false],
    sos: [['points:Station Points'], PS, false, false, true],
    'ts-water-column': [['nearest:Nearest', 'linear:Linear'], ['planar:Planar'], false, false, true],
    'geotraces-station': [['linear:Linear', 'nearest:Nearest'], ['planar:Planar'], false, false, true],
    particles: [[], PS, false, false, true],
    'mosaic-source': [['surface:Surface'], PS, false, false, false],
    'kegg-network': [[], [], false, false, false],
    metagenome: [[], [], false, false, false],
};

test('aptitudes come from the registrations', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { Dataset } = await import('../../src/project/Dataset.js');
        await import('../../src/modules/tropical-signals/index.js');
        await import('../../src/modules/geotraces/index.js');
        await import('../../plugins/metacube/index.js');
        const { typeRegistry } = await import('../../src/types/TypeRegistry.js');
        const opt = (list) => list.map((o) => `${o.value}:${o.label}`);
        const table = {};
        const keys = new Set();
        const deep = [];
        for (const { id } of typeRegistry.all()) {
            const a = new Dataset({ name: id, dataSpec: id }).getVisualizationAptitudes();
            Object.keys(a).forEach((k) => keys.add(k));
            if (a.clipsDepth) deep.push(id);
            table[id] = [
                opt(a.renderModes),
                opt(a.projections),
                a.supportsClipping,
                a.supportsLasso,
                a.supportsTimeline,
            ];
        }
        const timeline = [
            new Dataset({ dataSpec: 'volume', dataMetadata: { timeRange: { min: 0, max: 1 } } }),
            new Dataset({ dataSpec: 'wms', wmsMetadata: { dimensions: { time: { values: ['2025-01-01'] } } } }),
            new Dataset({ dataSpec: 'vector-features', dataMetadata: { colorQuantified: true } }),
            new Dataset({ dataSpec: '2d-field', fieldMetadata: { timeRange: { min: 0, max: 1 } } }),
        ].map((ds) => ds.getVisualizationAptitudes().supportsTimeline);
        return { table, keys: [...keys].sort(), deep, timeline };
    });
    expect(r.table).toEqual(APTITUDES);
    expect(r.keys).toEqual([
        'clipsDepth',
        'projections',
        'renderModes',
        'supportsClipping',
        'supportsLasso',
        'supportsTimeline',
    ]);
    // Top / Bottom cut volumes only
    expect(r.deep).toEqual(['volume']);
    // A WMS time dimension is the Time dropdown, not the timeline (K09.a).
    expect(r.timeline).toEqual([true, false, true, true]);
});

// Control schemas moved from Dataset.js; ids per type for a plain dataset.
const EXAG = ['exaggeration_surface', 'exaggeration_depth'];
const CONTROL_IDS = {
    volume: [
        ...EXAG,
        'render_mode',
        'interpolation',
        'resolution_lon',
        'resolution_lat',
        'resolution_depth',
        'threshold_min',
        'threshold_max',
        'threshold_to_material',
        'opacity',
        'ray_steps',
        'lighting',
        'color_ramp',
    ],
    dem: [
        'render_mode',
        'shading_model',
        'sampling_mode',
        'diffuse_intensity',
        'specular_intensity',
        'specular_color',
        'shininess',
        'glossiness',
        'fresnel_boost',
        'roughness',
        'anisotropy',
        'aniso_rotation',
        'ambient',
        'ao_intensity',
        'lighting_mode',
        'light_azimuth',
        'light_elevation',
        'opacity',
        ...EXAG,
        'color_ramp',
    ],
    tracks: [...EXAG, 'render_mode', 'opacity', 'time_range'],
    coastlines: [...EXAG, 'opacity'],
    'vector-field': [...EXAG, 'color_ramp', 'opacity'],
    'vector-features': ['placement', 'layer_color'],
    '2d-field': [...EXAG, 'opacity', 'relief', 'color_ramp'],
    // Its colours: the Gradient Editor (Kaveh 2026-11-28, "Server Bitmap")
    wms: [...EXAG, 'opacity', 'color_ramp'],
    sos: [...EXAG, 'placement', 'opacity', 'sos_point_size'],
    'ts-water-column': [...EXAG, 'ts_render_mode', 'ts_opacity', 'ts_screen_size'],
    'geotraces-station': [
        ...EXAG,
        'geotraces_parameter',
        'geotraces_scale',
        'geotraces_render_mode',
        'geotraces_opacity',
        'geotraces_screen_size',
    ],
    particles: [...EXAG, 'point_size', 'dead_size', 'trail_hours', 'trail_width', 'opacity'],
    // Its look is the terrain's
    'mosaic-source': [],
    'kegg-network': ['compound_opacity', 'pipe_opacity', 'grid_opacity', 'scale_x', 'scale_y', 'scale_z'],
    metagenome: [
        'reactions_opacity',
        'links_opacity',
        'pathways_opacity',
        'grid_opacity',
        'labels',
        'scale_x',
        'scale_y',
        'scale_z',
        'sort_reactions',
        'sort_pathways',
    ],
};

test('control schemas come from the registrations', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { Dataset } = await import('../../src/project/Dataset.js');
        await import('../../src/modules/tropical-signals/index.js');
        await import('../../src/modules/geotraces/index.js');
        await import('../../plugins/metacube/index.js');
        const { typeRegistry } = await import('../../src/types/TypeRegistry.js');
        const schema = (opts) => new Dataset({ name: 'x', ...opts }).getControlSchema();
        const ids = (s) => s.map((c) => c.id);
        const byId = (s, id) => s.find((c) => c.id === id);
        const plain = {};
        for (const { id } of typeRegistry.all()) plain[id] = ids(schema({ dataSpec: id }));
        const deepVolume = schema({
            dataSpec: 'volume',
            dataMetadata: { dimensions: { x: 100, y: 50, z: 12 }, unit: 'degC', bounds: { depth: [-5000, -2815000] } },
        });
        const wms = schema({
            dataSpec: 'wms',
            wmsMetadata: {
                drapeOnTerrain: true,
                styles: [{ name: 'a', title: 'Style A' }],
                dimensions: { time: { values: ['t1', 't2'] }, elevation: { values: ['10'], units: 'm' } },
            },
        });
        return {
            plain,
            deepVolume: ids(deepVolume).slice(-1)[0],
            lonSamples: byId(deepVolume, 'resolution_lon').default,
            thresholdUnit: byId(deepVolume, 'threshold_min').options.unit,
            wms: ids(wms).slice(4),
            wmsElevation: byId(wms, 'wms_elevation').options.choices[0].label,
            // A server's long depths read rounded; the value sent stays exact
            wmsDepths: byId(
                schema({
                    dataSpec: 'wms',
                    wmsMetadata: {
                        dimensions: {
                            elevation: {
                                values: ['-1.0182366371154785', '-100.5', '-5754.0439453125', '0'],
                                units: 'm',
                            },
                        },
                    },
                }),
                'wms_elevation'
            ).options.choices,
            // A project saved with the server's short date: the Time menu still holds the drawn one
            wmsSavedTime: byId(
                schema({
                    dataSpec: 'wms',
                    wmsMetadata: {
                        activeTime: '2026-10-20',
                        dimensions: { time: { values: ['2026-10-19T00:00:00.000Z'] } },
                    },
                }),
                'wms_time'
            ).options.choices.map((c) => c.value),
            quantified: ids(schema({ dataSpec: 'vector-features', dataMetadata: { colorQuantified: true } })),
            points: ids(schema({ dataSpec: 'vector-features', localData: { geomType: 'Point', features: [] } })),
            wfsFeatures: ids(schema({ dataSpec: 'wfs', wfsMetadata: { serverUrl: 'https://s', typeName: 't' } })),
            opacity: ['volume', 'wcs', 'sos'].map((t) => byId(schema({ dataSpec: t }), 'opacity').default),
            unknown: schema({ dataSpec: 'No Such Type' }),
        };
    });
    expect(r.plain).toEqual(CONTROL_IDS);
    expect(r.deepVolume).toBe('depth_ruler');
    expect(r.lonSamples).toBe(100);
    expect(r.thresholdUnit).toBe('degC');
    expect(r.wms).toEqual([
        'shading_model',
        'diffuse_intensity',
        'ambient',
        'land_only',
        'wms_style',
        'wms_time',
        'wms_elevation',
    ]);
    expect(r.wmsElevation).toBe('10 m');
    expect(r.wmsDepths).toEqual([
        { value: '-1.0182366371154785', label: '-1.018 m' },
        { value: '-100.5', label: '-100.5 m' },
        { value: '-5754.0439453125', label: '-5754 m' },
        { value: '0', label: '0 m' },
    ]);
    expect(r.wmsSavedTime).toEqual(['2026-10-19T00:00:00.000Z', '2026-10-20']);
    expect(r.quantified).toEqual(['placement']);
    // Point layers size their points
    expect(r.points).toEqual(['placement', 'layer_color', 'point_size']);
    expect(r.wfsFeatures).toEqual([...EXAG, 'placement', 'opacity', 'wfs_color', 'wfs_point_size']);
    expect(r.opacity).toEqual([0.8, 1, 0.92]);
    expect(r.unknown).toEqual([]);
});

test('bridges dispatch through the registrations', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { Dataset } = await import('../../src/project/Dataset.js');
        await import('../../src/modules/tropical-signals/index.js');
        await import('../../src/modules/geotraces/index.js');
        await import('../../plugins/metacube/index.js');
        const { typeRegistry } = await import('../../src/types/TypeRegistry.js');
        const { createBridgeForDataset, createMergedBridge } = await import('../../src/ui/bridges/ControlBridges.js');
        const calls = [];
        typeRegistry.register({
            id: 'probe-bridge',
            label: 'Probe',
            bridge: (app, id) => ({ applyValue: (c, v) => calls.push([id, c, v]) }),
        });
        const ts = [new Dataset({ dataSpec: 'ts-water-column' }), new Dataset({ dataSpec: 'ts-water-column' })];
        const coast = new Dataset({ dataSpec: 'coastlines' });
        const app = {
            setSurfaceExaggeration: (v) => calls.push(['surface', v]),
            // The coastlines' layer
            layers: new Map([[coast.id, { setOpacity: (v) => calls.push(['coast', v]) }]]),
            projectManager: { getDataset: (id) => ts.find((d) => d.id === id) },
        };
        const probe = new Dataset({ id: 'p1', dataSpec: 'probe-bridge' });
        createBridgeForDataset(app, probe).applyValue('foo', 1);
        createBridgeForDataset(app, probe).applyValue('exaggeration_surface', 3);
        createBridgeForDataset(app, new Dataset({ dataSpec: 'No Such Type' })).applyValue('foo', 2);
        createBridgeForDataset(app, coast).applyValue('opacity', 0.4);
        createMergedBridge(app, ts).applyValue('ts_opacity', 0.5);
        return {
            calls,
            // A group's value reaches each station
            tsOpacity: ts.map((d) => d.visualization.opacity),
            withoutBridge: typeRegistry
                .all()
                .filter((t) => typeof t.bridge !== 'function')
                .map((t) => t.id),
        };
    });
    expect(r.calls).toEqual([
        ['p1', 'foo', 1],
        ['surface', 3],
        ['coast', 0.4],
    ]);
    expect(r.tsOpacity).toEqual([0.5, 0.5]);
    expect(r.withoutBridge).toEqual([]);
});

test('global rows and gradient editor follow the registrations', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { Dataset } = await import('../../src/project/Dataset.js');
        const { syncGlobalControls } = await import('../../src/ui/bridges/ControlBridges.js');
        const ROWS = ['Data Resolution', 'Planar Detail', 'Sphere Detail', 'GPU Atlas', 'Acceleration Structure'];
        const controls = new Map(
            ROWS.map((name) => {
                const row = document.createElement('div');
                row.className = 'prism-control-row';
                const element = row.appendChild(document.createElement('select'));
                return [name, { element }];
            })
        );
        const gradients = [];
        const app = {
            controlPanel: { controls, _updateDropdownOptions() {}, getFolder: () => null, setValue() {} },
            // Each DEM layer, each earthquake layer carries its own ramp
            layers: new Map([
                ['gebco', { gradient: 'GEBCO' }],
                ['dem-3', { gradient: 'DEM 3' }],
                // A DEM drawn by its quadtree (Kaveh 2026-11-20, phase 5: laid flat on the plane too)
                ['dem-qt', { gradient: 'DEM QT', renderer: { _quadtree: true } }],
                ['quakes', { gradient: 'SEISMIC' }],
            ]),
            loadGradientForDEM: (g) => gradients.push(g),
            switchVolumeGradient: (ds) => gradients.push(`volume:${ds.id}`),
            gradientManager: {
                panelElement: document.createElement('div'),
                show() {
                    this.panelElement.style.display = 'flex';
                    app._gradientEditorVisible = true;
                },
                hide() {
                    this.panelElement.style.display = 'none';
                    app._gradientEditorVisible = false;
                },
            },
            currentProjection: 'planar',
        };
        const state = (ds) => {
            gradients.length = 0;
            syncGlobalControls(app, ds);
            return {
                rows: ROWS.filter((n) => controls.get(n).element.parentElement.style.display !== 'none'),
                gradients: [...gradients],
                editor: app.gradientManager.panelElement.style.display,
            };
        };
        const out = {
            dem: state(new Dataset({ id: 'gebco', dataSpec: 'dem' })),
            wms: state(new Dataset({ dataSpec: 'wms' })),
            volume: state(new Dataset({ id: 'v1', dataSpec: 'volume' })),
            quakes: state(
                new Dataset({ id: 'quakes', dataSpec: 'vector-features', dataMetadata: { colorQuantified: true } })
            ),
            coast: state(new Dataset({ dataSpec: 'coastlines' })),
            planeQuadtree: state(new Dataset({ id: 'dem-qt', dataSpec: 'dem' })),
        };
        app.currentProjection = 'spherical';
        out.demSphere = state(new Dataset({ id: 'gebco', dataSpec: 'dem' }));
        out.otherDem = state(new Dataset({ id: 'dem-3', dataSpec: 'dem' }));
        return out;
    });
    // The Acceleration Structure on both projections, each its own choice (Kaveh 2026-11-20, phase 5)
    expect(r.dem).toEqual({
        rows: ['Data Resolution', 'Planar Detail', 'GPU Atlas', 'Acceleration Structure'],
        gradients: ['GEBCO'],
        editor: 'flex',
    });
    // Under the plane's Quadtree no Planar Detail (its nodes' grids are fixed)
    expect(r.planeQuadtree.rows).toEqual(['Data Resolution', 'GPU Atlas', 'Acceleration Structure']);
    expect(r.wms).toEqual({ rows: ['Data Resolution'], gradients: [], editor: 'none' });
    expect(r.volume).toEqual({ rows: [], gradients: ['volume:v1'], editor: 'flex' });
    expect(r.quakes).toEqual({ rows: [], gradients: ['SEISMIC'], editor: 'flex' });
    expect(r.coast).toEqual({ rows: [], gradients: [], editor: 'none' });
    // On the globe the Acceleration Structure too (Kaveh 2026-11-20: Visible Patch or Quadtree)
    expect(r.demSphere.rows).toEqual(['Data Resolution', 'Sphere Detail', 'GPU Atlas', 'Acceleration Structure']);
    expect(r.otherDem).toEqual({
        rows: ['Data Resolution', 'Sphere Detail', 'GPU Atlas', 'Acceleration Structure'],
        gradients: ['DEM 3'],
        editor: 'flex',
    });
});

test('Outliner order, icons, child trees and rows come from the registrations', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { Dataset } = await import('../../src/project/Dataset.js');
        await import('../../src/modules/tropical-signals/index.js');
        await import('../../src/modules/geotraces/index.js');
        await import('../../plugins/metacube/index.js');
        const { typeRegistry } = await import('../../src/types/TypeRegistry.js');
        const { projectManager } = await import('../../src/project/ProjectManager.js');
        const { OutlinerPanel } = await import('../../src/ui/panels/OutlinerPanel.js');
        const add = (opts) => projectManager.addDataset(new Dataset(opts));
        add({ name: 'Mystery', dataSpec: 'No Such Type' });
        add({
            name: 'Station',
            dataSpec: 'ts-water-column',
            dataMetadata: { group: 'CIESM Tropical Signals', country: 'Italy' },
            tsMetadata: { hierarchy: { P1: { label: 'Jan 2025' }, P2: { label: 'Feb 2025' } } },
        });
        add({
            name: 'Map',
            dataSpec: 'kegg-network',
        }).keggMetadata = {
            hierarchy: [
                {
                    id: 'c1',
                    name: 'Cat',
                    pathways: [{ id: 'p1', name: 'Pw', compounds: [{ id: 'C1', name: 'Water' }] }],
                },
            ],
        };
        add({
            name: 'Mantle',
            dataSpec: 'volume',
            dataMetadata: { dimensions: { x: 10, y: 5, z: 3 }, bounds: { depth: [-5000, -2815000] }, unit: 'K' },
        });
        add({
            name: 'Currents',
            dataSpec: 'vector-field',
            s111Metadata: {
                year: '2025',
                org: 'SHOM',
                hierarchy: {
                    t1: {
                        label: 'Tier 1',
                        periods: { p1: { label: 'Jun 1-4', layers: [{ layerIndex: 0, areaCode: 'AREA1' }] } },
                    },
                },
            },
        });
        add({
            name: 'Birds',
            dataSpec: 'tracks',
            trackingMetadata: {
                hierarchy: {
                    Malta: [
                        { deviceId: 'A', recordCount: 5, key: 'a' },
                        { deviceId: 'B', recordCount: 3, key: 'b' },
                    ],
                },
            },
        });
        add({ name: 'Relief', dataSpec: 'dem' });
        add({ name: 'Coast', dataSpec: 'coastlines' });

        const icon = (n) =>
            n.data?.treeIcon?.char ??
            (n.data?.dataSpec ? typeRegistry.get(n.data.dataSpec)?.outliner?.icon?.char || '●' : null);
        const outline = (nodes) =>
            nodes.map((n) => {
                const row = [n.title, icon(n)];
                if (n.children?.length) row.push(outline(n.children));
                return row;
            });
        const outliner = new OutlinerPanel(document.body);
        const tree = outliner._buildTreeData();
        outliner.show(); // no Fancytree here: the fallback list
        return {
            outline: outline(tree),
            expanded: tree.map((n) => !!n.expanded),
            fallback: [...outliner.treeElement.querySelectorAll('li > span:first-child')].map((s) => s.textContent),
        };
    });
    const P = ['Projection: planar', null];
    expect(r.outline).toEqual([
        ['Coast', '⌇', [P]],
        ['Relief', '☰', [P]],
        [
            'Birds',
            '✈',
            [
                [
                    'Malta (2)',
                    '\u{1F4C1}',
                    [
                        ['A (5 pts)', '●'],
                        ['B (3 pts)', '●'],
                    ],
                ],
                ['Groups: 1', null],
                ['Individuals: 2', null],
                P,
            ],
        ],
        [
            'Currents',
            '⚓',
            [['Tier 1 (1)', '\u{1F4C1}', [['Jun 1-4 (1) 2025 (SHOM)', '\u{1F4C5}', [['AREA1', '→']]]]], P],
        ],
        ['Mantle', '▦', [['Grid: 10 × 5 × 3', null], ['Depth: 5 to 2815 km', null], ['Unit: K', null], P]],
        ['Map', '⬡', [['Cat (1)', '\u{1F5C2}', [['Pw (1)', '\u{1F6E4}', [['C1 Water', '⬢']]]]]]],
        ['Mystery', '●', [P]],
        [
            'CIESM Tropical Signals',
            null,
            [
                [
                    'Italy',
                    '\u{1F1EE}\u{1F1F9}',
                    [['Station', '▥', [['Jan 2025', '\u{1F4C5}'], ['Feb 2025', '\u{1F4C5}'], P]]],
                ],
            ],
        ],
    ]);
    expect(r.expanded).toEqual([false, false, false, true, false, true, false, true]);
    // Fallback list (no Fancytree): same type icons, insertion order.
    expect(r.fallback).toEqual(['●', '▥', '⬡', '▦', '⚓', '✈', '☰', '⌇']);
});

test('Data Info rows, Raw Data tables and probe support come from the registrations', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { Dataset } = await import('../../src/project/Dataset.js');
        await import('../../src/modules/tropical-signals/index.js');
        await import('../../src/modules/geotraces/index.js');
        await import('../../plugins/metacube/index.js');
        const { typeRegistry } = await import('../../src/types/TypeRegistry.js');
        const { NavigationHelpers } = await import('../../src/app/NavigationHelpers.js');
        const { createTrackLayer } = await import('../../src/layers/TrackLayer.js');
        const info = (opts) => {
            const folder = { contentElement: document.createElement('div'), addLabel() {} };
            new NavigationHelpers({ _dataInfoFolder: folder }).updateDataInfo(new Dataset({ name: 'x', ...opts }));
            return [...folder.contentElement.children].map((row) => row.textContent);
        };
        const ids = (field) =>
            typeRegistry
                .all()
                .filter((t) => t[field])
                .map((t) => t.id);
        const fix = { datetime: 't', lat: 1.23456, lon: 2, alt: 3, speed: 4, direction: 5 };
        // A tracks layer whose loader holds that fix (its own load stopped)
        const trackDs = new Dataset({ dataSpec: 'tracks' });
        const layer = createTrackLayer(trackDs, { projection: () => 'planar' });
        layer.dispose();
        layer.renderer = { dataLoader: { dataByIndividual: { b1: { records: [fix] } } } };
        const tracks = typeRegistry.get('tracks').rawData({ layers: new Map([[trackDs.id, layer]]) }, trackDs);
        return {
            // As its layer writes them once the pyramid is read
            dem: info({
                dataSpec: 'dem',
                tileMetadata: { width: 4096, height: 2048, statistics: { min: -10900, max: 8000 }, unit: 'm' },
            }),
            volume: info({ dataSpec: 'volume', dataMetadata: { dimensions: { x: 10, y: 5, z: 3 }, unit: 'K' } }),
            tracks: info({ dataSpec: 'tracks', trackingMetadata: { hierarchy: { Malta: [{}, {}] } } }),
            rawData: ids('rawData'),
            probe: ids('probe'),
            tracksRow: tracks.rows[0],
        };
    });
    const P = 'Projection: planar';
    expect(r.dem).toEqual(['Name: x', 'Type: Tiled DEM', 'Grid: 4096 × 2048', 'Min: -10900.0 m', 'Max: 8000.0 m', P]);
    expect(r.volume).toEqual(['Name: x', 'Type: 3D Volumetric', 'Grid: 10 × 5 × 3', 'Unit: K', P]);
    // No import profile: its words are the neutral ones
    expect(r.tracks).toEqual(['Name: x', 'Type: Tracking Data', 'Groups: 1', 'Individuals: 2', P]);
    expect(r.rawData).toEqual(['volume', 'dem', 'tracks', 'vector-field', 'vector-features', 'metagenome']);
    expect(r.probe).toEqual(['volume', 'ts-water-column', 'geotraces-station']);
    expect(r.tracksRow).toEqual({
        _key: 'b1:0',
        id: 0,
        bird: 'b1',
        datetime: 't',
        lat: 1.2346,
        lon: 2,
        alt: 3,
        speed: 4,
        direction: 5,
    });
});

test('Import Data scans, sniffs and loads through the registered importers', async ({ page }) => {
    const r = await page.evaluate(async () => {
        await import('../../src/project/Dataset.js');
        await import('../../src/modules/iho/index.js');
        const { typeRegistry } = await import('../../src/types/TypeRegistry.js');
        const { DataImportPanel } = await import('../../src/ui/panels/DataImportPanel.js');
        const f = (name, text = 'x') => new File([text], name);
        const csv = 'dataset,device_id,UTC_datetime,Latitude,Longitude\n' + 'Y,A,2024-01-01 00:00:00,43.1,7.2\n';
        const s104 = { format: 's104', grid: { nLon: 2, nLat: 3 }, time: { steps: 4 }, height: { min: -1, max: 2 } };
        const files = [
            f('a.nc'),
            f('102XX.h5'),
            f('roads.shp'),
            f('roads.dbf'),
            f('birds.csv', csv),
            f('scan.tif'),
            f('s104_x.json', JSON.stringify(s104)),
            f('s104_x.bin'),
        ];
        const results = [];
        const panel = new DataImportPanel(document.body, { onImport: (res) => results.push(...res) });
        panel._scanFiles(new Map(files.map((file) => [file.name, file])));
        // Sniffing runs in candidate order; the CSV is the last one sniffed.
        for (let i = 0; i < 50 && panel.candidates.some((c) => /pending|sniffing/.test(c.format + c.type)); i++) {
            await new Promise((res) => setTimeout(res, 20));
        }
        const candidates = panel.candidates.map((c) => [c.importer, c.format, c.type, !!c.checked, !!c.disabled]);
        await panel._importSelected();
        return {
            order: typeRegistry
                .importers()
                .sort((a, b) => a.order - b.order)
                .map((i) => i.id),
            candidates,
            s104: panel.candidates.find((c) => c.format === 's104')?.description,
            results: results.map((x) => [x.format, x.candidate.name]),
        };
    });
    expect(r.order).toEqual([
        'iho-intermediate',
        'hdf5',
        'netcdf',
        'zarr',
        'csv',
        'geotiff',
        'shapefile',
        'geopackage',
        'xlsx',
        'volume-file',
    ]);
    expect(r.candidates).toEqual([
        ['iho-intermediate', 's104', 'S-104 Water Level', false, false],
        ['hdf5', 'hdf5', 'S-102 Bathymetry (HDF5)', false, true],
        ['netcdf', 'netcdf', 'NetCDF — not read', false, true],
        ['csv', 'csv-tracking', 'CSV — Tracking', true, false],
        ['geotiff', 'geotiff', 'GeoTIFF — not read', false, true],
        ['shapefile', 'shapefile', 'Shapefile (no .prj)', true, false],
    ]);
    expect(r.s104).toBe('2x3, 4 steps, height [-1.0, 2.0]m');
    expect(r.results).toEqual([
        ['csv-tracking', 'birds.csv'],
        ['shapefile', 'roads'],
    ]);
});

test("PRISM's own volume files import through Import Data; other .bin and .json files stay off the list", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        await import('../../src/project/Dataset.js');
        await import('../../src/modules/iho/index.js');
        const { DataImportPanel } = await import('../../src/ui/panels/DataImportPanel.js');
        // A PRISM .bin: its value count, then Float32 values (64 × 64 × 29: a known grid)
        const n = 64 * 64 * 29;
        const bin = new Uint8Array(4 + n * 4);
        const view = new DataView(bin.buffer);
        view.setUint32(0, n, true);
        for (let i = 0; i < n; i++) view.setFloat32(4 + i * 4, i % 100, true);
        const s104 = { format: 's104', grid: { nLon: 2, nLat: 3 }, time: { steps: 4 }, height: { min: -1, max: 2 } };
        const f = (name, body) => new File([body], name);
        const results = [];
        const panel = new DataImportPanel(document.body, { onImport: (res) => results.push(...res) });
        const scan = async (files) => {
            await panel._scanFiles(new Map(files.map((file) => [file.name, file])));
            return panel.candidates.map((c) => [c.importer, c.type, c.description, !!c.checked]);
        };
        const folder = await scan([
            f('regional.bin', bin),
            // Not a PRISM .bin (its first 4 bytes are no count of its values)
            f('tile_0_0.bin', new Uint8Array(100)),
            // IHO's pair
            f('s104_x.json', JSON.stringify(s104)),
            f('s104_x.bin', new Uint8Array(8)),
            // A folder's .json: no volume
            f('notes.json', '[1, 2, 3]'),
        ]);
        await panel._importSelected();
        const imported = results.map(({ format, dataset: d }) => [
            format,
            d.name,
            d.dataSpec,
            d.dataSource,
            d.dataMetadata.dimensions,
            d.dataMetadata.bounds,
            d.dataMetadata.valueRange,
            d.localData.frames[0].data.length,
        ]);
        // Picked alone: a .json of values (27: a cube), or no volume at all
        const cube = await scan([f('cube.json', JSON.stringify(Array.from({ length: 27 }, (_, i) => i)))]);
        const config = await scan([f('config.json', '{"a": 1}')]);
        return { folder, imported, cube, config };
    });
    expect(r.folder).toEqual([
        ['iho-intermediate', 'S-104 Water Level', '2x3, 4 steps, height [-1.0, 2.0]m', false],
        ['volume-file', 'Volume — PRISM file', '64 × 64 × 29, 464 KB', true],
    ]);
    expect(r.imported).toEqual([
        [
            'volume-file',
            'regional',
            'volume',
            { type: 'file', path: 'regional.bin', format: 'binary' },
            { x: 64, y: 64, z: 29 },
            // The world unless the file says otherwise; the scene's depth frame
            { lon: [-180, 180], lat: [-90, 90], depth: [-5000, -2815000] },
            { min: 0, max: 99 },
            64 * 64 * 29,
        ],
    ]);
    expect(r.cube).toEqual([['volume-file', 'Volume — PRISM file', '3 × 3 × 3, 0 KB', true]]);
    expect(r.config).toEqual([]);
});

test('Metacube nodes select through the module registration', async ({ page }) => {
    const seen = await page.evaluate(async () => {
        await import('../../src/project/Dataset.js');
        await import('../../plugins/metacube/index.js');
        const { typeRegistry } = await import('../../src/types/TypeRegistry.js');
        const { eventBus } = await import('../../src/utils/EventBus.js');
        const out = [];
        eventBus.on('kegg:node:selected', (e) => out.push(['kegg', e.keggType, e.keggId, e.name]));
        eventBus.on('metadag:node:selected', (e) => out.push(['metadag', e.nodeType, e.nodeKey, e.name]));
        const kegg = typeRegistry.get('kegg-network').outliner;
        kegg.activate({ datasetId: 'k', keggId: 'c1', isKEGGCategory: true }, { title: 'Cat' });
        kegg.activate({ datasetId: 'k', keggId: 'C1', isKEGGCompound: true }, { title: 'C1 Water' });
        typeRegistry
            .get('metagenome')
            .outliner.activate({ datasetId: 'm', metadagKey: 'r1', metadagType: 'reaction' }, { title: 'R1' });
        return out;
    });
    expect(seen).toEqual([
        ['kegg', 'category', 'c1', 'Cat'],
        ['kegg', 'compound', 'C1', 'C1 Water'],
        ['metadag', 'reaction', 'r1', 'R1'],
    ]);
});

test('Data Info shows the type label', async ({ page }) => {
    const text = await page.evaluate(async () => {
        const { Dataset } = await import('../../src/project/Dataset.js');
        const { NavigationHelpers } = await import('../../src/app/NavigationHelpers.js');
        const folder = { contentElement: document.createElement('div'), addLabel() {} };
        new NavigationHelpers({ _dataInfoFolder: folder }).updateDataInfo(
            new Dataset({ name: 'Currents', dataSpec: 'S-111 Current' })
        );
        return folder.contentElement.textContent;
    });
    expect(text).toContain('Type: Vector Field');
});
