/**
 * The hover (src/app/Hover.js, step 5 piece 4b): it makes the tooltip
 * dispatcher on the 3-D view and gives the Prism orbits their pivot (ground
 * plane, raycast targets, the voxel pick); the pick keeps the orbit target in
 * Free mode and clears the highlight when no voxel is under the ray; every
 * rendered frame ticks the highlighted voxel; leaving the view clears the
 * status readout and the Raw Data row, and a page without the readout goes on.
 * On the globe (Kaveh 2026-11-14) the DEM's point under a ray is on the
 * sphere raised by the relief there, read in longitude and latitude, its
 * normal along the relief.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__hover-harness.html`;
const IMPORTS = importsFor('../../');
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

test("on the globe the DEM's point under a ray: on the sphere raised by the relief there, in longitude and latitude, its normal along the relief", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const { globeSurfaceHit, globeRelief } = await import('../../src/app/Hover.js');
        const { lonLatToSphere } = await import('../../src/utils/CoordinateTransforms.js');
        const mesh = new THREE.Object3D();
        mesh.updateMatrixWorld();
        // 1 000 m raise the radius by 0.01, clamped at ±5 000 m
        const relief = { radius: 1, minZ: -5000, maxZ: 5000, up: 1e-5, down: 1e-5 };
        /** A ray from far out straight down onto a longitude and latitude */
        const rayTo = (lon, lat) => {
            const dir = new THREE.Vector3(...lonLatToSphere(lon, lat, 1));
            return new THREE.Ray(dir.clone().multiplyScalar(5), dir.clone().negate());
        };
        const flat = (value) => () => value;
        const round = (v) => +v.toFixed(6) + 0;
        const hitOf = (h) =>
            h && {
                point: h.point.toArray().map(round),
                normal: h.normal.toArray().map(round),
                lon: round(h.lon),
                lat: round(h.lat),
                value: h.value,
            };
        const out = {
            // 0°E 0°N faces +Z: 1 000 m high, radius 1.01
            land: hitOf(globeSurfaceHit(rayTo(0, 0), mesh, relief, flat(1000), 0.1)),
            // 90°E 30°N, 2 000 m deep: radius 0.98
            sea: hitOf(globeSurfaceHit(rayTo(90, 30), mesh, relief, flat(-2000), 0.1)),
            // 8 000 m counts as 5 000 (the colour range's clamp)
            clamped: round(globeSurfaceHit(rayTo(-120, -45), mesh, relief, flat(8000), 0.1).point.length()),
            // A ray past the globe; a point without a value
            miss: globeSurfaceHit(
                new THREE.Ray(new THREE.Vector3(0, 3, 5), new THREE.Vector3(0, 0, -1)),
                mesh,
                relief,
                flat(0),
                0.1
            ),
            none: globeSurfaceHit(rayTo(10, 10), mesh, relief, flat(NaN), 0.1),
        };
        // An oblique ray over relief rising eastward (100 m a degree): found where it meets the raised sphere,
        // the normal leaning west
        const height = (lon) => 1000 + 100 * lon;
        const ray = new THREE.Ray(new THREE.Vector3(2, 0.5, 4), new THREE.Vector3(-0.45, -0.1, -0.9).normalize());
        const slope = globeSurfaceHit(ray, mesh, relief, (lon) => height(lon), 0.1);
        const lon = (slope.lon * Math.PI) / 180;
        const east = new THREE.Vector3(Math.cos(lon), 0, -Math.sin(lon));
        out.slope = {
            onSurface: Math.abs(slope.point.length() - (1 + height(slope.lon) * 1e-5)) < 1e-6,
            onRay: ray.distanceToPoint(slope.point) < 1e-9,
            leansWest: slope.normal.dot(east) < 0,
            outward: slope.normal.dot(slope.point) > 0,
        };
        // A globe moved and scaled: the point and the normal in the world
        const moved = new THREE.Object3D();
        moved.position.set(10, 0, 0);
        moved.scale.setScalar(2);
        moved.updateMatrixWorld();
        const down = new THREE.Ray(new THREE.Vector3(10, 0, 10), new THREE.Vector3(0, 0, -1));
        out.moved = hitOf(globeSurfaceHit(down, moved, relief, flat(1000), 0.1));
        // A DEM's globe relief: its own colour range when set, else the mean ± its spread
        const material = (normMin, normMax) => ({
            uniforms: {
                normMin: { value: normMin },
                normMax: { value: normMax },
                mean: { value: -1000 },
                stdDev: { value: 2000 },
                stdDev_mult: { value: 2 },
                sphereRadius: { value: 1.005 },
                rescaleYSurface: { value: 3e-6 },
                rescaleYDepth: { value: 2e-6 },
            },
        });
        out.relief = [
            globeRelief({ sphereMaterial: material(0, 0) }),
            globeRelief({ sphereMaterial: material(-11000, 9000) }),
        ];
        return out;
    });
    expect(r.land).toEqual({ point: [0, 0, 1.01], normal: [0, 0, 1], lon: 0, lat: 0, value: 1000 });
    expect(r.sea).toEqual({ point: [0.848705, 0.49, 0], normal: [0.866025, 0.5, 0], lon: 90, lat: 30, value: -2000 });
    expect(r.clamped).toBe(1.05);
    expect(r.miss).toBe(null);
    expect(r.none).toBe(null);
    expect(r.slope).toEqual({ onSurface: true, onRay: true, leansWest: true, outward: true });
    expect(r.moved).toEqual({ point: [10, 0, 2.02], normal: [0, 0, 1], lon: 0, lat: 0, value: 1000 });
    expect(r.relief).toEqual([
        { radius: 1.005, minZ: -5000, maxZ: 3000, up: 3e-6, down: 2e-6 },
        { radius: 1.005, minZ: -11000, maxZ: 9000, up: 3e-6, down: 2e-6 },
    ]);
});
