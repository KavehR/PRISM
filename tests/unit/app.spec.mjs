/**
 * The app every page boots (src/app/App.js, step 5 piece 8): window.APP with
 * the project, the event bus and the scene frame's constants; exaggeration
 * setters that clamp, reach every layer and the station stings, and mirror
 * the sliders once; the viewport in step with the labels and the layers,
 * the held keys every frame; the project in step with the layers (the
 * router, removal, render order, quake depths).
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__app-harness.html`;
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

test('window.APP with the project and the event bus, its own copy of the scene frame, exaggeration 40/40', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { createApp } = await import('../../src/app/App.js');
        const { projectManager } = await import('../../src/project/ProjectManager.js');
        const { eventBus } = await import('../../src/utils/EventBus.js');
        const frame = await import('../../src/utils/CoordinateTransforms.js');
        const app = createApp();
        return {
            global: window.APP === app,
            project: app.projectManager === projectManager && window.projectManager === projectManager,
            bus: app.eventBus === eventBus && window.eventBus === eventBus,
            worldSize: app.WORLD_SIZE,
            ownCopy: app.WORLD_SIZE !== frame.WORLD_SIZE,
            yPerMeter: app.WORLD_Y_PER_METER === frame.WORLD_Y_PER_METER,
            seaLevel: app.metersToWorldY(0) === frame.metersToWorldY(0),
            labels: app.cornerLabels,
            masking: app.seabedMaskingEnabled,
            exaggeration: [app.elevationExaggerationSurface, app.elevationExaggerationDepth],
            projection: app.currentProjection,
            // No layers yet: no terrain, no volume for the quake dots
            terrainDem: app.terrainDem(),
            depthReference: app.volumeDepthReference(),
        };
    });
    expect(r).toEqual({
        global: true,
        project: true,
        bus: true,
        worldSize: { x: 720, y: 360, z: 29 },
        ownCopy: true,
        yPerMeter: true,
        seaLevel: true,
        labels: [],
        masking: true,
        exaggeration: [40, 40],
        projection: 'planar',
        terrainDem: null,
        depthReference: null,
    });
});

test('the exaggeration setters clamp, reach every layer and the station stings; the sliders mirror them once', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { createApp } = await import('../../src/app/App.js');
        const app = createApp();
        const fanned = [];
        const mirrored = [];
        let stings = 0;
        app.layers = { setExaggeration: (s, d) => fanned.push([s, d]) };
        app.dataAnalysisPanel = { rebuildTSStings: () => stings++ };
        // A slider's change handler calls a setter again: the guard keeps it to one pass
        app.controlPanel = {
            setValue: (label, v) => {
                mirrored.push([label, v]);
                app.setSurfaceExaggeration(v * 2);
            },
        };
        app.setSurfaceExaggeration(0.05);
        app.setDepthExaggeration('400');
        app.setElevationExaggeration(0);
        // Start-up: every layer to the current values, no slider involved
        app.applyExaggeration();
        return { fanned, mirrored, stings, values: [app.elevationExaggerationSurface, app.elevationExaggerationDepth] };
    });
    expect(r.fanned).toEqual([
        [0.1, 40],
        [0.1, 400],
        [1, 1],
        [1, 1],
    ]);
    expect(r.mirrored).toEqual([
        ['Exaggeration (surface)', 0.1],
        ['Exaggeration (depth)', 400],
        ['Exaggeration (surface)', 1],
        ['Exaggeration (depth)', 1],
    ]);
    expect(r.stings).toBe(4);
    expect(r.values).toEqual([1, 1]);
});

test('a layer whose dataset keeps its own exaggeration ("(all sync)" unticked) keeps it; ticked again it follows; a new project starts from 40/40', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { createApp } = await import('../../src/app/App.js');
        const { LayerList } = await import('../../src/layers/LayerList.js');
        const { Dataset } = await import('../../src/project/Dataset.js');
        const { ProjectEvents } = await import('../../src/project/ProjectManager.js');
        const { eventBus } = await import('../../src/utils/EventBus.js');
        const { typeRegistry } = await import('../../src/types/TypeRegistry.js');
        typeRegistry.register({
            id: 'exag-probe',
            label: 'Exaggeration probe',
            projections: [{ value: 'planar', label: 'Planar' }],
            createLayer: () => ({
                exag: null,
                setProjection() {},
                setViewport() {},
                setVisible() {},
                setExaggeration(surface, depth) {
                    this.exag = [surface, depth];
                },
                dispose() {},
            }),
        });
        const app = createApp();
        app.layers = new LayerList({
            projection: () => 'planar',
            view: () => ({}),
            exaggeration: () => ({ surface: app.elevationExaggerationSurface, depth: app.elevationExaggerationDepth }),
        });
        const pm = app.projectManager;
        const make = (name, elevation) => {
            const ds = new Dataset({ name, dataSpec: 'exag-probe', elevation });
            pm.addDataset(ds);
            return { ds, layer: app.layers.create(ds) };
        };
        const terrain = make('terrain');
        const mantle = make('mantle', { allSync: false, surface: 103, depth: 7 });
        const at = () => [terrain.layer.exag, mantle.layer.exag];
        const out = { start: at() };
        app.setDepthExaggeration(60);
        out.globalDepth = at();
        app.setDatasetExaggeration(mantle.ds.id, { surface: 103, depth: 12 });
        out.ownDepth = at();
        app.setDatasetExaggeration(mantle.ds.id, null);
        out.ticked = at();
        out.of = app.exaggerationOf(mantle.ds.id);
        eventBus.emit(ProjectEvents.NEW_PROJECT);
        out.newProject = [app.elevationExaggerationSurface, app.elevationExaggerationDepth];
        return out;
    });
    expect(r.start).toEqual([
        [40, 40],
        [103, 7],
    ]);
    // The global setter passes the own pair by; the own pair moves alone
    expect(r.globalDepth).toEqual([
        [40, 60],
        [103, 7],
    ]);
    expect(r.ownDepth).toEqual([
        [40, 60],
        [103, 12],
    ]);
    // Ticked again: it follows the global pair
    expect(r.ticked).toEqual([
        [40, 60],
        [40, 60],
    ]);
    expect(r.of).toEqual({ surface: 40, depth: 60 });
    expect(r.newProject).toEqual([40, 40]);
});

test('a viewport change moves the labels (lasso bounds, status centre), gives every layer the view, tells listeners; held keys move it', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { createApp, linkViewport } = await import('../../src/app/App.js');
        const app = createApp();
        const calls = [];
        const dims = { lonMin: 0, lonMax: 10, latMin: 0, latMax: 5, scaleX: 2, scaleZ: 1 };
        app.viewportManager = {
            getSubRectDims: () => dims,
            processKeyboardInput: (moved) => {
                calls.push('keys');
                moved();
            },
        };
        app.layers = { size: 1, setViewport: (view) => calls.push(['view', view === dims]) };
        app.clippingManager = { setPlanarClippingToViewport: () => calls.push('clip') };
        app.lassoTool = { setGeoBounds: (bounds) => calls.push(['lasso', bounds.centerLon]) };
        const status = document.createElement('span');
        status.id = 'status-position';
        document.body.appendChild(status);
        const labels = {
            centerVisible: true,
            update: () => {
                calls.push('labels');
                return { centerLon: 5, centerLat: 2.5 };
            },
        };
        let heard = 0;
        app.eventBus.on('viewport:changed', () => heard++);

        const links = linkViewport(app, { labels });
        app.viewportManager.onViewportChanged();
        const changed = calls.splice(0);
        links.keyboard();
        return {
            changed,
            heard,
            // The status bar's Position: its two fields (PositionField.js)
            status: [...status.querySelectorAll('input')].map((input) => input.value),
            keys: calls,
            hooks: [typeof app.viewportManager.onIdlePrefetch, typeof app.viewportManager.onResetDEMThrottle],
            updateLabels: typeof links.updateLabels,
        };
    });
    expect(r.changed).toEqual(['labels', ['lasso', 5], ['view', true]]);
    expect(r.heard).toBe(1);
    expect(r.status).toEqual(['5.00°E', '2.50°N']);
    // The keys move the viewport: the planar clipping, then the labels follow
    expect(r.keys).toEqual(['keys', 'clip', 'labels', ['lasso', 5]]);
    expect(r.hooks).toEqual(['function', 'function']);
    expect(r.updateLabels).toBe('function');
});

test("the project: the router made and bound with the timeline's rows and the page's Mantle row; a removed dataset's layer goes; the Outliner's order is the render order; quake dots re-read the depth reference", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { createApp, linkProject } = await import('../../src/app/App.js');
        const { ProjectEvents } = await import('../../src/project/ProjectManager.js');
        const app = createApp();
        const removed = [];
        const orders = {};
        const layer = (id) => ({ setRenderOrder: (n) => (orders[id] = n) });
        const layers = new Map([
            ['a', layer('a')],
            ['b', layer('b')],
        ]);
        layers.remove = (id) => removed.push(id) > 0;
        app.layers = layers;
        let reads = 0;
        app.volumeDepthReference = () => {
            reads++;
            return null;
        };
        const rows = {
            ensureS111TrailSlider: () => 'trail',
            ensureTrackingArrowToggle: () => 'tracks',
            typeRow: (type) => `type ${type.id}`,
            typeRows: () => ['type rows'],
            effectRow: (effect) => `effect ${effect.id}`,
            effectRows: () => ['effect rows'],
        };
        let labelled = 0;
        const router = linkProject(app, { timeline: rows, labelsChanged: () => labelled++, mantle: () => 'mantle' });

        app.eventBus.emit(ProjectEvents.DATASET_REMOVED, { datasetId: 'gone' });
        app.eventBus.emit('dataset:render-order', { orderedIds: ['a', 'b'] });
        app.eventBus.emit(ProjectEvents.DATASET_ADDED, { datasetId: 'new' });
        router._updateCornerLabels();
        return {
            bound: app.datasetEventRouter === router,
            rows: [
                router._ensureS111TrailSlider(),
                router._ensureTrackingArrowToggle(),
                router._typeRow({ id: 't' }),
                router._typeRows()[0],
                router._effectRow({ id: 'x' }),
                router._effectRows()[0],
            ],
            mantle: router._ensureMantleDynamicsToggle(),
            labelled,
            removed,
            orders,
            // Removal and addition each read it
            reads,
        };
    });
    expect(r).toEqual({
        bound: true,
        rows: ['trail', 'tracks', 'type t', 'type rows', 'effect x', 'effect rows'],
        mantle: 'mantle',
        labelled: 1,
        removed: ['gone'],
        orders: { a: 200, b: 100 },
        reads: 2,
    });
});
