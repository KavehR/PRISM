/**
 * The shared boot (D4, PRISM.boot in src/app/Prism.js): it loads the
 * manifest's bundles by boot phase around the page's own start-up steps,
 * applies the view, selects, and runs the render loop, which renders while
 * the user is active, while the page animates and for requested frames, and
 * idles otherwise. A failing step stops the boot and is reported.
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
            view: { viewport: { lonMin: 0, lonMax: 20, latMin: 35, latMax: 45 } },
            select: 'blueMarble',
        };
        const app = await PRISM.boot(manifest, p);
        const active = projectManager.getDataset(projectManager.activeDatasetId)?.name ?? null;
        const out = {
            log,
            views: app.viewportManager.views,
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
