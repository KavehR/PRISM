/**
 * Vector field drawing (S111Renderer) takes its frame from its context:
 * planar placement from the view (K06), heights through the shared vertical
 * rule (K07: surface or depth exaggeration), and nothing drawn or hovered
 * outside the frame — arrows, particles and smoke alike.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__vector-field-frame-harness.html`;
const IMPORTS = {
    three: '../../libs/three.js-master/build/three.module.min.js',
    'three/addons/': '../../libs/three.js-master/examples/jsm/',
    fflate: '../../node_modules/fflate/esm/browser.js',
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

/** In the page: a renderer over a 3 × 3 grid with a surface and a 100 m slice. */
async function setup(page) {
    await page.evaluate(async () => {
        const THREE = await import('three');
        const { S111Renderer } = await import('../../src/rendering/renderers/S111Renderer.js');
        const { STACK_OFFSET_M } = await import('../../src/utils/CoordinateTransforms.js');
        const scene = new THREE.Scene();
        const state = {
            projection: 'planar',
            view: { lonMin: 0, lonMax: 20, latMin: 30, latMax: 50, scaleX: 2, scaleZ: 2 },
            exag: { surface: 10, depth: 1000 },
        };
        const exagAt = (m) => (m >= 0 ? state.exag.surface : state.exag.depth);
        const ctx = {
            scene,
            projection: () => state.projection,
            view: () => state.view,
            planarY: (m) => m * 1e-4 * exagAt(m),
            globeR: (m) => 1 + m * 1e-7 * exagAt(m),
        };
        const r = new S111Renderer(ctx);
        const n = 9;
        const meta = {
            grid: { nLon: 3, nLat: 3, nDepth: 2 },
            time: { steps: 1, first: null },
            bounds: { west: 4, east: 16, south: 34, north: 46 },
            speed: { max: 1 },
            noDataValue: -9999,
        };
        const fill = (len, v) => new Float32Array(len).fill(v);
        const layer = r.visualize(meta, fill(n, 0.5), fill(n, 90), 'FRAME', {
            speed3D: fill(2 * n, 0.5),
            direction3D: fill(2 * n, 90),
            depthAxis: [0, 100],
        });
        r._applyLayerVisibility(layer, true);
        window.T = { THREE, r, layer, state, ctx, scene, stack: STACK_OFFSET_M.s111 };
    });
}

test('arrows sit where the view and the vertical rule put them', async ({ page }) => {
    await setup(page);
    const out = await page.evaluate(() => {
        const { r, layer, state, ctx, stack } = window.T;
        const pos = layer.mesh.geometry.attributes.position.array;
        const per = layer.vPerArrow * 3;
        // Arrow of cell (z, row, col): shaft midpoint
        const mid = (z, row, col) => {
            const pi = (z * 9 + row * 3 + col) * per;
            return [(pos[pi] + pos[pi + 3]) / 2, (pos[pi + 1] + pos[pi + 4]) / 2, (pos[pi + 2] + pos[pi + 5]) / 2];
        };
        const first = { surface: mid(0, 0, 0), deep: mid(1, 0, 0) };
        const planes = r.clipPlanes.map((p) => p.constant);

        // The view moves east: the same cell moves west on the plane.
        state.view = { lonMin: 10, lonMax: 30, latMin: 30, latMax: 50, scaleX: 2, scaleZ: 2 };
        r.updatePositions();
        const moved = mid(0, 0, 0);
        // Hover: the cell at lon 4 is now outside the view, the one at lon 16 inside
        const vertex = (col) => (0 * 9 + 1 * 3 + col) * layer.vPerArrow;
        const hover = { west: layer.getArrowData(vertex(0)), east: layer.getArrowData(vertex(2)) };

        state.projection = 'spherical';
        r.updatePositions();
        const deepSphere = mid(1, 1, 1);
        return {
            surfaceY: first.surface[1],
            deepY: first.deep[1],
            expected: { surface: ctx.planarY(stack), deep: ctx.planarY(-100) },
            x: { before: first.surface[0], after: moved[0] },
            planes,
            hover: { west: hover.west, east: hover.east?.lon },
            globePlanes: r.clipPlanes.map((p) => p.constant),
            deepRadius: Math.hypot(...deepSphere),
            expectedRadius: ctx.globeR(-100),
        };
    });
    expect(out.surfaceY).toBeCloseTo(out.expected.surface, 9);
    expect(out.deepY).toBeCloseTo(out.expected.deep, 9);
    // lon 4 in view 0..20 spanning 2 units: (4/20 - 0.5) * 2 = -0.6; in 10..30: -1.6
    expect(out.x.before).toBeCloseTo(-0.6, 5);
    expect(out.x.after).toBeCloseTo(-1.6, 5);
    expect(out.planes).toEqual([1, 1, 1, 1]);
    expect(out.hover.west).toBeNull();
    expect(out.hover.east).toBeCloseTo(16, 5);
    expect(out.globePlanes.every((c) => c >= 1e5)).toBe(true);
    expect(out.deepRadius).toBeCloseTo(out.expectedRadius, 4);
});

test('arrows, particles and smoke draw nothing outside the frame', async ({ page }) => {
    await setup(page);
    const out = await page.evaluate(() => {
        const { THREE, r, layer, state, scene } = window.T;
        const SIZE = 128;
        const EXTENT = 1.5; // camera half-width, world units: the frame (±1) and a band around it
        const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true });
        renderer.setSize(SIZE, SIZE, false);
        renderer.localClippingEnabled = true;
        const target = new THREE.WebGLRenderTarget(SIZE, SIZE);
        const camera = new THREE.OrthographicCamera(-EXTENT, EXTENT, EXTENT, -EXTENT, 0.1, 1000);
        camera.up.set(0, 0, -1);
        camera.position.set(0, 100, 0);
        camera.lookAt(0, 0, 0);
        const buffer = new Uint8Array(SIZE * SIZE * 4);
        /** Lit pixels inside and outside the frame (|x|, |z| ≤ scale/2 plus one pixel). */
        function count() {
            renderer.setRenderTarget(target);
            renderer.setClearColor(0x000000, 0);
            renderer.clear();
            renderer.render(scene, camera);
            renderer.readRenderTargetPixels(target, 0, 0, SIZE, SIZE, buffer);
            renderer.setRenderTarget(null);
            const perPx = (2 * EXTENT) / SIZE;
            const hx = state.view.scaleX / 2 + perPx;
            const hz = state.view.scaleZ / 2 + perPx;
            let inside = 0;
            let outside = 0;
            for (let py = 0; py < SIZE; py++) {
                for (let px = 0; px < SIZE; px++) {
                    const i = (py * SIZE + px) * 4;
                    if (!(buffer[i] | buffer[i + 1] | buffer[i + 2] | buffer[i + 3])) continue;
                    const x = ((px + 0.5) / SIZE - 0.5) * 2 * EXTENT;
                    const z = -((py + 0.5) / SIZE - 0.5) * 2 * EXTENT;
                    if (Math.abs(x) > hx || Math.abs(z) > hz) outside++;
                    else inside++;
                }
            }
            return { inside, outside };
        }
        // A view whose east and north edges run through grid cells (lon 10, lat 40);
        // long east-pointing arrows there would reach into the band beyond.
        state.view = { lonMin: 0, lonMax: 10, latMin: 30, latMax: 40, scaleX: 2, scaleZ: 2 };
        r.arrowScale = 10;
        r.updatePositions();
        const arrows = count();

        r.setParticleMode(true);
        r.setShowArrows(false);
        for (let i = 0; i < 5; i++) r.advectParticles();
        const particles = count();
        const particleClip = layer.particles._material.clippingPlanes === r.clipPlanes;

        r.setSmokeMode(true);
        r.setSmokeOptions({ trailPct: 100 });
        for (let i = 0; i < 5; i++) r.advectSmoke();
        const smoke = count();
        const smokeClip =
            layer.smoke._material.clippingPlanes === r.clipPlanes &&
            layer.smoke._trailMat.clippingPlanes === r.clipPlanes;
        return { arrows, particles, particleClip, smoke, smokeClip };
    });
    expect(out.arrows.inside).toBeGreaterThan(0);
    expect(out.arrows.outside).toBe(0);
    expect(out.particles.inside).toBeGreaterThan(0);
    expect(out.particles.outside).toBe(0);
    expect(out.particleClip).toBe(true);
    expect(out.smoke.inside).toBeGreaterThan(0);
    expect(out.smoke.outside).toBe(0);
    expect(out.smokeClip).toBe(true);
});
