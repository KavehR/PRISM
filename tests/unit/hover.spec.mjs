/**
 * The hover (src/app/Hover.js, step 5 piece 4b): it makes the tooltip
 * dispatcher on the 3-D view and gives the Prism orbits their pivot (ground
 * plane, raycast targets, the voxel pick); the pick keeps the orbit target in
 * Free mode and clears the highlight when no voxel is under the ray; every
 * rendered frame ticks the highlighted voxel; leaving the view clears the
 * status readout and the Raw Data row, and a page without the readout goes on.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__hover-harness.html`;
const IMPORTS = {
    three: '../../libs/three.js-master/build/three.module.min.js',
    'three/addons/': '../../libs/three.js-master/examples/jsm/',
    fflate: '../../node_modules/fflate/esm/browser.js',
    xlsx: '../../node_modules/xlsx/xlsx.mjs',
};
/** prism-app's status bar readout */
const STATUS_BAR =
    '<span id="status-geo"><span id="status-lat"></span><span id="status-lon"></span>' +
    '<span id="status-depth-label"></span><span id="status-depth"></span></span>';

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body:
                `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>` +
                '<div id="canvas-container"></div><div id="prism-tooltip" style="display:none"></div>',
        })
    );
    await page.goto(HARNESS_URL);
    // The probe's helper: the hover made for an app, with the volume renderer's and host's calls it made
    await page.evaluate(() => {
        window.probe = {
            async hover(extra = {}) {
                const THREE = await import('three');
                const { createHover } = await import('../../src/app/Hover.js');
                const canvas = document.createElement('canvas');
                document.getElementById('canvas-container').appendChild(canvas);
                const calls = [];
                const app = {
                    camera: new THREE.PerspectiveCamera(50, 1, 0.1, 100),
                    controls: { focusMode: 'auto-center', target: new THREE.Vector3(), addEventListener() {} },
                    renderer: { domElement: canvas },
                    scene: new THREE.Scene(),
                    layers: Object.assign(new Map(), { host: { hovered: (item) => calls.push(['hovered', item]) } }),
                    projectManager: { activeDatasetId: null, getDataset: () => null },
                    volumeRenderer: {
                        setDebugVoxel: (uvw) => calls.push(['debugVoxel', uvw]),
                        tickDebugVoxelTime: (t) => calls.push(['time', t]),
                    },
                    ...extra,
                };
                return { app, hover: createHover(app), calls, THREE };
            },
        };
    });
});

test("makes the tooltip dispatcher on the 3-D view and the Prism orbits' pivot", async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { TooltipDispatcher } = await import('../../src/ui/TooltipDispatcher.js');
        const floor = { isMesh: true };
        const { app, hover } = await window.probe.hover({ _gridFloor: floor });
        const targets = hover.pivot.getRaycastTargets();
        return {
            dispatcher: app.tooltipDispatcher instanceof TooltipDispatcher,
            keys: Object.keys(hover.pivot),
            groundPlane: hover.pivot.pivotOnGroundPlane,
            // No DEM, no volume: the grid floor alone
            targets: targets.length === 1 && targets[0] === floor,
        };
    });
    expect(r).toEqual({
        dispatcher: true,
        keys: ['pivotOnGroundPlane', 'getRaycastTargets', 'findPivot'],
        groundPlane: true,
        targets: true,
    });
});

test('the pick: Free mode keeps the orbit target; no voxel under the ray clears the highlight', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { app, hover, calls, THREE } = await window.probe.hover();
        const ndc = new THREE.Vector2(0, 0);
        app.controls.focusMode = 'free';
        app.controls._convActive = true;
        const free = {
            pivot: hover.pivot.findPivot(app.camera, ndc),
            converging: app.controls._convActive,
            calls: [...calls],
        };
        app.controls.focusMode = 'auto-center';
        app.controls._convActive = true;
        const none = {
            pivot: hover.pivot.findPivot(app.camera, ndc),
            converging: app.controls._convActive,
            calls: [...calls],
        };
        return { free, none };
    });
    expect(r.free).toEqual({ pivot: null, converging: false, calls: [] });
    expect(r.none).toEqual({ pivot: null, converging: false, calls: [['debugVoxel', null]] });
});

test('each rendered frame ticks the highlighted voxel; a page without a volume renderer ticks nothing', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { hover, calls } = await window.probe.hover();
        hover.tick(2000);
        const bare = await window.probe.hover({ volumeRenderer: undefined });
        bare.hover.tick(2000);
        return { calls, bare: bare.calls };
    });
    expect(r.calls).toEqual([['time', 2]]);
    expect(r.bare).toEqual([]);
});

test('leaving the view clears the status readout and the Raw Data row', async ({ page }) => {
    const r = await page.evaluate(async (statusBar) => {
        document.body.insertAdjacentHTML('beforeend', statusBar);
        const { calls } = await window.probe.hover();
        document.getElementById('status-geo').style.display = '';
        document.getElementById('canvas-container').dispatchEvent(new MouseEvent('mouseleave'));
        return { readout: document.getElementById('status-geo').style.display, calls };
    }, STATUS_BAR);
    expect(r.readout).toBe('none');
    expect(r.calls).toContainEqual(['hovered', null]);
});

test('a page without the status readout goes on', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const errors = [];
        window.addEventListener('error', (e) => errors.push(e.message));
        const { calls } = await window.probe.hover();
        document.getElementById('canvas-container').dispatchEvent(new MouseEvent('mouseleave'));
        return { errors, calls };
    });
    expect(r.errors).toEqual([]);
    expect(r.calls).toContainEqual(['hovered', null]);
});
