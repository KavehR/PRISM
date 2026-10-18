/**
 * The shared boot (D4, PRISM.boot in src/app/Prism.js): it loads the
 * manifest's bundles and its own entries by boot phase around the page's own
 * start-up steps, applies the view, selects, and runs the render loop, which
 * renders while the user is active, while the page animates and for requested
 * frames, and idles otherwise. A failing step stops the boot and is reported.
 * The manifest comes as an object, a JSON script element or a URL
 * (src/app/Manifest.js); its entries that do not load are named in one dialog.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { OGC_DATASETS, routeOgc } from '../helpers/ogc-fixtures.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__prism-boot-harness.html`;
const IMPORTS = {
    three: '../../libs/three.js-master/build/three.module.min.js',
    'three/addons/': '../../libs/three.js-master/examples/jsm/',
    fflate: '../../node_modules/fflate/esm/browser.js',
};

// A bundle: the bundled coastline overview (scene phase; its file served
// small here), added first, and a WMS layer named as the bundled Blue
// Marble (rest phase), selectable by its BundledData key
const { name, dataSpec, ...wms } = OGC_DATASETS.wms.b;
const PROBE_BUNDLE = {
    format: 'prism-bundle/v1',
    label: 'Boot probe',
    entries: [
        {
            type: 'coastlines',
            name: 'Coastlines',
            source: { dataSource: { type: 'file', path: 'data/coastlines.json', format: 'json' } },
            state: { visible: true },
        },
        {
            type: dataSpec,
            name: 'WMS probe',
            source: { ...wms, wmsMetadata: { ...wms.wmsMetadata, layerName: 'BlueMarble_ShadedRelief_Bathymetry' } },
            state: { visible: true },
        },
    ],
};
const LINES = [
    [
        [2, 41],
        [6, 44],
        [11, 45],
    ],
];

test.describe.configure({ timeout: 120000 });

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.route('**/data/bundles/boot-probe.json', (route) => route.fulfill({ json: PROBE_BUNDLE }));
    await page.route('**/data/coastlines.json', (route) => route.fulfill({ json: [LINES] }));
    await routeOgc(page);
    await page.goto(HARNESS_URL);
    // window.T.page(log, extra): a page for PRISM.boot whose steps write to `log`
    await page.evaluate(async () => {
        const THREE = await import('three');
        const { projectManager } = await import('../../src/project/ProjectManager.js');
        const view = { lonMin: 0, lonMax: 36, latMin: 32, latMax: 50, scaleX: 2, scaleZ: 1 };
        const makeApp = () => ({
            scene: new THREE.Scene(),
            camera: new THREE.PerspectiveCamera(),
            renders: 0,
            renderer: {
                render() {
                    this.app.renders++;
                },
            },
            controls: { target: new THREE.Vector3(), update() {} },
            viewportManager: {
                views: [],
                getSubRectDims: () => view,
                setViewportToRange(...range) {
                    this.views.push(range);
                },
                recreateTexture() {},
            },
            clippingManager: {
                boxes: [],
                setBox(box) {
                    this.boxes.push({ box, afterViews: this.app.viewportManager.views.length });
                },
            },
            projectManager,
            currentProjection: 'planar',
            elevationExaggerationSurface: 1,
            elevationExaggerationDepth: 1,
            frameCount: 0,
        });
        const names = () => projectManager.getAllDatasets().map((d) => d.name);
        window.T = {
            projectManager,
            page(log, extra = {}) {
                const app = makeApp();
                app.renderer.app = app;
                app.clippingManager.app = app;
                const step = (name) => () => log.push({ step: name, datasets: names(), running: !!app.running });
                return {
                    app,
                    progress: (percent, text) => log.push({ progress: percent, text }),
                    steps: Object.fromEntries(
                        ['begin', 'scene', 'terrain', 'tracks', 'running', 'loaded', 'ready'].map((s) => [s, step(s)])
                    ),
                    failed: (error) => log.push({ failed: error.message }),
                    ...extra,
                };
            },
        };
    });
});

test('the page steps run around the boot phases; then view and selection', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { PRISM } = await import('../../src/app/Prism.js');
        const { projectManager } = window.T;
        const log = [];
        const p = window.T.page(log);
        const manifest = {
            bundles: ['boot-probe', 'no-such-bundle'],
            view: {
                viewport: { lonMin: 0, lonMax: 20, latMin: 35, latMax: 45 },
                clipping: { west: 2, east: 18, south: 36, north: 44 },
            },
            select: 'blueMarble',
        };
        const app = await PRISM.boot(manifest, p);
        const active = projectManager.getDataset(projectManager.activeDatasetId)?.name ?? null;
        const out = {
            log,
            views: app.viewportManager.views,
            boxes: app.clippingManager.boxes,
            active,
            layers: app.layers.size,
            running: app.running,
        };
        app.running = false;
        for (const ds of projectManager.getAllDatasets()) projectManager.removeDataset(ds.id);
        app.layers.clear();
        return out;
    });
    expect(r.log).toEqual([
        { step: 'begin', datasets: [], running: false },
        { progress: 70, text: 'Loading coastlines...' },
        { step: 'scene', datasets: ['Coastlines'], running: false },
        { step: 'terrain', datasets: ['Coastlines'], running: false },
        { step: 'tracks', datasets: ['Coastlines'], running: false },
        { step: 'running', datasets: ['Coastlines'], running: true },
        { step: 'loaded', datasets: ['Coastlines', 'WMS probe'], running: true },
        { step: 'ready', datasets: ['Coastlines', 'WMS probe'], running: true },
    ]);
    expect(r.views).toEqual([[0, 20, 35, 45]]);
    // The view's clipping box, over its viewport
    expect(r.boxes).toEqual([{ box: { west: 2, east: 18, south: 36, north: 44 }, afterViews: 1 }]);
    // The manifest's selection, not the first dataset added
    expect(r.active).toBe('WMS probe');
    expect(r.layers).toBe(2);
});

test('a page that selects itself keeps the selection; a failing step stops the boot', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { PRISM } = await import('../../src/app/Prism.js');
        const { projectManager } = window.T;
        const selfLog = [];
        const self = await PRISM.boot(
            { bundles: ['boot-probe'], select: 'blueMarble' },
            window.T.page(selfLog, { selects: true })
        );
        self.running = false;
        const active = projectManager.getDataset(projectManager.activeDatasetId)?.name ?? null;

        const failLog = [];
        const failing = window.T.page(failLog);
        failing.steps.terrain = () => {
            throw new Error('no timeline');
        };
        const app = await PRISM.boot({ bundles: [] }, failing);
        return {
            selfSteps: selfLog.map((e) => e.step).filter(Boolean),
            active,
            failSteps: failLog.filter((e) => !('progress' in e)).map((e) => e.step ?? e.failed),
            running: !!app.running,
        };
    });
    expect(r.selfSteps).toEqual(['begin', 'scene', 'terrain', 'tracks', 'running', 'loaded', 'ready']);
    // Still the first dataset added: the manifest's selection was not made
    expect(r.active).toBe('Coastlines');
    expect(r.failSteps).toEqual(['begin', 'scene', 'no timeline']);
    expect(r.running).toBe(false);
});

test('the loop renders while the user is active, the page animates or frames are asked, else idles', async ({
    page,
}) => {
    test.setTimeout(60000);
    const r = await page.evaluate(async () => {
        const { PRISM } = await import('../../src/app/Prism.js');
        const frames = () => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
        const wait = (ms) => new Promise((res) => setTimeout(res, ms));
        let animating = false;
        const calls = { input: 0, draw: 0, after: 0 };
        const p = window.T.page([], {
            frame: {
                input: () => calls.input++,
                busy: () => animating,
                draw: () => calls.draw++,
                after: () => calls.after++,
            },
        });
        const app = await PRISM.boot({ bundles: [] }, p);
        await frames();
        const active = app.renders > 0;
        // Idle after 3 s without input
        await wait(3300);
        const before = app.renders;
        await wait(300);
        const idle = app.renders - before;
        // Three frames asked
        app.requestRender(3);
        await wait(300);
        const asked = app.renders - before - idle;
        // The page animates
        animating = true;
        const atBusy = app.renders;
        await frames();
        await frames();
        const busy = app.renders - atBusy;
        animating = false;
        // Input wakes it
        await wait(100);
        const atInput = app.renders;
        document.dispatchEvent(new MouseEvent('mousemove'));
        await frames();
        await frames();
        const input = app.renders - atInput;
        app.running = false;
        return { active, idle, asked, busy, input, calls, frameCount: app.frameCount, renders: app.renders };
    });
    expect(r.active).toBe(true);
    expect(r.idle).toBe(0);
    expect(r.asked).toBe(3);
    expect(r.busy).toBeGreaterThan(0);
    expect(r.input).toBeGreaterThan(0);
    // input and after every frame, draw only in rendered ones
    expect(r.calls.input).toBe(r.calls.after);
    expect(r.calls.draw).toBe(r.renders);
    expect(r.frameCount).toBe(r.renders);
    expect(r.calls.after).toBeGreaterThan(r.renders);
});

test("a manifest's own entries load in their boot phases; it selects by id, keeps its profile and shell", async ({
    page,
}) => {
    const r = await page.evaluate(async (entries) => {
        const { PRISM } = await import('../../src/app/Prism.js');
        const { projectManager } = window.T;
        const log = [];
        const manifest = {
            entries: entries.map((e, i) => ({ ...e, id: `own-${i}` })),
            select: 'own-0',
            profile: { name: 'Probe PRISM' },
            spinoff: { about: { title: 'Probe page' } },
        };
        const app = await PRISM.boot(manifest, window.T.page(log));
        const out = {
            steps: log.filter((e) => e.step).map((e) => [e.step, e.datasets]),
            active: projectManager.activeDatasetId,
            profile: app.profile?.name,
            title: app.manifest.spinoff.about.title,
            label: app.manifest.label,
        };
        app.running = false;
        for (const ds of projectManager.getAllDatasets()) projectManager.removeDataset(ds.id);
        app.layers.clear();
        return out;
    }, PROBE_BUNDLE.entries);
    expect(r.steps).toEqual([
        ['begin', []],
        ['scene', ['Coastlines']],
        ['terrain', ['Coastlines']],
        ['tracks', ['Coastlines']],
        ['running', ['Coastlines']],
        ['loaded', ['Coastlines', 'WMS probe']],
        ['ready', ['Coastlines', 'WMS probe']],
    ]);
    // Its own selection by id, not the last dataset added
    expect(r.active).toBe('own-0');
    expect(r).toMatchObject({ profile: 'Probe PRISM', title: 'Probe page', label: 'Probe page' });
});

test('a manifest is read from a JSON script element or a URL; a file of another format boots nothing', async ({
    page,
}) => {
    const file = (entry) => ({ format: 'prism-manifest/v1', entries: [entry] });
    await page.route('**/probe.manifest.json', (route) => route.fulfill({ json: file(PROBE_BUNDLE.entries[1]) }));
    await page.route('**/not-a-manifest.json', (route) => route.fulfill({ json: PROBE_BUNDLE }));
    const r = await page.evaluate(async (element) => {
        const { PRISM } = await import('../../src/app/Prism.js');
        const { projectManager } = window.T;
        // The datasets a boot added, cleared after
        const names = async (source) => {
            const app = await PRISM.boot(source, window.T.page([]));
            app.running = false;
            const added = projectManager.getAllDatasets().map((d) => d.name);
            for (const ds of projectManager.getAllDatasets()) projectManager.removeDataset(ds.id);
            app.layers.clear();
            return added;
        };
        const script = document.createElement('script');
        script.type = 'application/json';
        script.id = 'manifest';
        script.textContent = JSON.stringify(element);
        document.body.appendChild(script);
        return {
            element: await names('#manifest'),
            url: await names('probe.manifest.json'),
            other: await names('not-a-manifest.json'),
        };
    }, file(PROBE_BUNDLE.entries[0]));
    expect(r).toEqual({ element: ['Coastlines'], url: ['WMS probe'], other: [] });
});

test('entries that do not load are named in one dialog, whatever their phase; Retry restores them again', async ({
    page,
}) => {
    let served = false;
    await page.route('**/data/missing-coast.json', (route) =>
        served ? route.fulfill({ json: [LINES] }) : route.fulfill({ status: 404, body: '' })
    );
    const { name: _name, dataSpec: _type, ...wfs } = OGC_DATASETS.wfs.b;
    const lost = [
        {
            type: 'coastlines',
            id: 'lost-coast',
            name: 'Lost coast',
            source: { dataSource: { type: 'file', path: 'data/missing-coast.json', format: 'json' } },
            state: { visible: true },
        },
        // No such service: a WFS of the rest phase
        {
            type: 'wfs',
            id: 'lost-features',
            name: 'Lost features',
            source: { ...wfs, wfsMetadata: { ...wfs.wfsMetadata, serverUrl: `${wfs.wfsMetadata.serverUrl}-gone` } },
            state: { visible: true },
        },
    ];
    const names = () => page.evaluate(() => window.T.projectManager.getAllDatasets().map((d) => d.name));
    const booted = await page.evaluate(
        async ({ entries, lost }) => {
            const { PRISM } = await import('../../src/app/Prism.js');
            const { PrismDialog } = await import('../../src/ui/components/PrismDialog.js');
            // The dialog: its message kept, its answer given by the test
            window.T.asked = [];
            PrismDialog.show = ({ message }) =>
                new Promise((resolve) => window.T.asked.push({ message, answer: resolve }));
            const manifest = {
                spinoff: { about: { title: 'Probe page' } },
                entries: [{ ...entries[0], id: 'coast' }, lost[0], { ...entries[1], id: 'wms' }, lost[1]],
            };
            window.T.app = await PRISM.boot(manifest, window.T.page([]));
            return window.T.asked.map((a) => a.message);
        },
        { entries: PROBE_BUNDLE.entries, lost }
    );
    const loaded = await names();
    // The coast file is there now: Retry
    served = true;
    await page.evaluate(() => window.T.asked[0].answer(true));
    await expect.poll(() => page.evaluate(() => window.T.asked.length), { timeout: 30000 }).toBe(2);
    const retried = await names();
    const again = await page.evaluate(() => {
        window.T.asked[1].answer(false);
        const { app, projectManager } = window.T;
        app.running = false;
        for (const ds of projectManager.getAllDatasets()) projectManager.removeDataset(ds.id);
        app.layers.clear();
        return window.T.asked[1].message;
    });
    expect(booted).toEqual(['2 of 4 datasets (Lost coast, Lost features) of Probe page could not be loaded.']);
    expect(loaded).toEqual(['Coastlines', 'WMS probe']);
    expect(retried).toEqual(['Coastlines', 'WMS probe', 'Lost coast']);
    expect(again).toBe('1 of 2 datasets (Lost features) of Probe page could not be loaded.');
});
