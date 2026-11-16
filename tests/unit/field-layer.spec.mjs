/**
 * 2-D field layer (src/layers/FieldLayer.js): the shared vertical rule (K07)
 * and the time mosaic of tiles. Runs the layer in a small WebGL scene.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__field-layer-harness.html`;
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

test('relief lifts the surface by metres × the shared factor × surface or depth exaggeration', async ({ page }) => {
    const rows = await page.evaluate(async () => {
        const THREE = await import('three');
        const { Dataset } = await import('../../src/project/Dataset.js');
        const { LayerList } = await import('../../src/layers/LayerList.js');
        const { metersToWorldY } = await import('../../src/utils/CoordinateTransforms.js');

        const SIZE = 128;
        const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true });
        renderer.setSize(SIZE, SIZE, false);
        const target = new THREE.WebGLRenderTarget(SIZE, SIZE);
        const scene = new THREE.Scene();
        // Seen from 45° above the south: height shifts the surface's rows on screen.
        const camera = new THREE.OrthographicCamera(-1.5, 1.5, 1.5, -1.5, 0.1, 100);
        camera.position.set(0, 10, 10);
        camera.lookAt(0, 0, 0);
        const exag = { surface: 6000, depth: 4000 };
        const view = { lonMin: 0, lonMax: 20, latMin: 30, latMax: 50, scaleX: 2, scaleZ: 2 };
        const host = {
            scene,
            projection: () => 'planar',
            view: () => view,
            exaggeration: () => exag,
        };
        const buffer = new Uint8Array(SIZE * SIZE * 4);
        /** First and last screen rows the scene lights. */
        function litRows() {
            renderer.setRenderTarget(target);
            renderer.setClearColor(0x000000, 0);
            renderer.clear();
            renderer.render(scene, camera);
            renderer.readRenderTargetPixels(target, 0, 0, SIZE, SIZE, buffer);
            renderer.setRenderTarget(null);
            let first = -1;
            let last = -1;
            for (let y = 0; y < SIZE; y++) {
                let lit = false;
                for (let x = 0; x < SIZE && !lit; x++) lit = buffer[(y * SIZE + x) * 4 + 3] > 0;
                if (lit) {
                    if (first < 0) first = y;
                    last = y;
                }
            }
            return [first, last];
        }

        const V = 600; // metres, every cell
        const values = new Float32Array(32 * 32).fill(V);
        const meta = {
            grid: { nLon: 32, nLat: 32 },
            bounds: { west: 5, east: 15, south: 35, north: 45 },
            noDataValue: -9999,
        };
        const out = {};
        for (const relief of ['height', 'depth', 'flat']) {
            const list = new LayerList(host);
            const ds = new Dataset({
                name: relief,
                dataSpec: '2d-field',
                fieldMetadata: { relief },
                visualization: { visible: true, opacity: 1 },
                localData: { tiles: [{ meta, data: values }] },
            });
            const layer = list.create(ds);
            await layer.ready;
            const field = litRows();
            list.clear();

            // Reference: the same footprint as a plain plane at the rule's height
            const h = relief === 'height' ? V : relief === 'depth' ? -V : 0;
            const y = metersToWorldY(h) * (h >= 0 ? exag.surface : exag.depth);
            const ref = new THREE.Mesh(
                new THREE.PlaneGeometry(1, 1),
                new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })
            );
            ref.rotation.x = -Math.PI / 2;
            ref.position.set(0, y, 0);
            ref.scale.set(1, 1, 1);
            scene.add(ref);
            out[relief] = { field, reference: litRows(), y };
            scene.remove(ref);
        }
        return out;
    });
    for (const relief of ['height', 'depth', 'flat']) {
        const { field, reference } = rows[relief];
        expect(Math.abs(field[0] - reference[0]), `${relief} first row`).toBeLessThanOrEqual(1);
        expect(Math.abs(field[1] - reference[1]), `${relief} last row`).toBeLessThanOrEqual(1);
    }
    // The cases are apart on screen: +0.3 / −0.2 world units ≈ +9 / −6 px
    expect(rows.height.field[0]).toBeGreaterThan(rows.flat.field[0] + 6);
    expect(rows.depth.field[0]).toBeLessThan(rows.flat.field[0] - 4);
});

test('on the timeline each area shows the tile whose period holds the time', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const { Dataset } = await import('../../src/project/Dataset.js');
        const { LayerList } = await import('../../src/layers/LayerList.js');
        const H = 3600e3;
        const t0 = Date.UTC(2025, 11, 1);
        const iso = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace('.000', '');
        const area = { west: 5, east: 15, south: 35, north: 45 };
        const other = { west: 16, east: 19, south: 35, north: 45 };
        // Each frame holds one value: 100 × tile + step
        const tile = (k, bounds, startMs) => {
            const steps = startMs === null ? 1 : 4;
            const data = new Float32Array(4 * 4 * steps);
            for (let s = 0; s < steps; s++) data.fill(100 * k + s, s * 16, (s + 1) * 16);
            const time = startMs === null ? undefined : { steps, first: iso(startMs), last: iso(startMs + 3 * H) };
            return { meta: { grid: { nLon: 4, nLat: 4 }, bounds, noDataValue: -9999, time }, data };
        };
        let progress = 0;
        const host = {
            scene: new THREE.Scene(),
            projection: () => 'planar',
            view: () => ({ lonMin: 0, lonMax: 20, latMin: 30, latMax: 50, scaleX: 2, scaleZ: 2 }),
            exaggeration: () => ({ surface: 1, depth: 1 }),
            timeline: { register() {}, unregister() {}, progress: () => progress },
        };
        const ds = new Dataset({
            name: 'tides',
            dataSpec: '2d-field',
            fieldMetadata: { relief: 'height', timeRange: { min: t0, max: t0 + 7 * H } },
            visualization: { visible: true, opacity: 1 },
            localData: { tiles: [tile(1, area, t0), tile(2, area, t0 + 4 * H), tile(3, other, null)] },
        });
        const list = new LayerList(host);
        const layer = list.create(ds);
        await layer.ready;
        const state = () => layer.tiles.map((t) => (t.surface.planar.visible ? t.surface.frame[0] : null));
        const at = {};
        for (const hours of [0, 2, 3.5, 5, 7]) {
            layer.setProgress(hours / 7);
            at[hours] = state();
        }
        layer.setTileVisible(1, false);
        layer.setProgress(5 / 7);
        at.hiddenSecond = state();
        const timeline = list.get(ds.id).setProgress !== undefined;
        list.clear();
        return { at, timeline };
    });
    expect(r.timeline).toBe(true);
    expect(r.at[0]).toEqual([100, null, 300]);
    expect(r.at[2]).toEqual([102, null, 300]);
    expect(r.at[3.5]).toEqual([103, null, 300]); // between periods: the last frame of the first
    expect(r.at[5]).toEqual([null, 201, 300]);
    expect(r.at[7]).toEqual([null, 203, 300]);
    expect(r.at.hiddenSecond).toEqual([103, null, 300]);
});

test("on the globe the Sun lights the surface from the data viewport centre's sky, set before or after the layer; on the plane its light stays on the view", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const { Dataset } = await import('../../src/project/Dataset.js');
        const { LayerList } = await import('../../src/layers/LayerList.js');
        const { lonLatToSphere } = await import('../../src/utils/CoordinateTransforms.js');

        const SIZE = 64;
        const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true });
        renderer.setSize(SIZE, SIZE, false);
        const target = new THREE.WebGLRenderTarget(SIZE, SIZE);
        const scene = new THREE.Scene();
        // Straight above the grid's middle (10°E 40°N), on the globe
        const up = new THREE.Vector3(...lonLatToSphere(10, 40, 1));
        const camera = new THREE.PerspectiveCamera(20, 1, 0.01, 10);
        camera.position.copy(up).multiplyScalar(1.8);
        camera.lookAt(0, 0, 0);
        const view = { lonMin: -180, lonMax: 180, latMin: -90, latMax: 90, scaleX: 2, scaleZ: 1 };
        const host = {
            scene,
            projection: () => 'spherical',
            view: () => view,
            exaggeration: () => ({ surface: 1, depth: 1 }),
        };
        const buffer = new Uint8Array(SIZE * SIZE * 4);
        /** Mean red + green + blue of the pixels the surface covers */
        function brightness() {
            renderer.setRenderTarget(target);
            renderer.setClearColor(0x000000, 0);
            renderer.clear();
            renderer.render(scene, camera);
            renderer.readRenderTargetPixels(target, 0, 0, SIZE, SIZE, buffer);
            renderer.setRenderTarget(null);
            let sum = 0;
            let n = 0;
            for (let i = 0; i < SIZE * SIZE; i++) {
                if (buffer[i * 4 + 3] === 0) continue;
                sum += buffer[i * 4] + buffer[i * 4 + 1] + buffer[i * 4 + 2];
                n++;
            }
            return n ? sum / n : 0;
        }
        const values = new Float32Array(16 * 16).map((_, i) => i);
        const meta = {
            grid: { nLon: 16, nLat: 16 },
            bounds: { west: 0, east: 20, south: 30, north: 50 },
            noDataValue: -9999,
        };
        const sun = (direction) => ({ frame: new THREE.Quaternion(), direction });
        const list = new LayerList(host);
        // Set before the layer: a layer made later takes it
        list.setSun(sun(up.clone()));
        const layer = list.create(
            new Dataset({
                name: 'field',
                dataSpec: '2d-field',
                fieldMetadata: { relief: 'flat' },
                visualization: { visible: true, opacity: 1 },
                localData: { tiles: [{ meta, data: values }] },
            })
        );
        await layer.ready;
        const overhead = brightness();
        list.setSun(sun(up.clone().negate()));
        const below = brightness();
        // From the camera (Kaveh 2026-11-16, Lighting Mode): the camera's light wins over a Sun below the horizon
        list.setSun({ frame: null, direction: up.clone().negate(), view: new THREE.Vector3(0, 0, 1) });
        const fromCamera = brightness();
        list.setSun(null);
        const material = layer.tiles[0].surface.sphereMaterial;
        return {
            overhead,
            below,
            fromCamera,
            plane: material.uniforms.sunDirection.value.toArray(),
            planeView: material.uniforms.viewLight.value.toArray(),
            shown: layer.tiles[0].surface.sphere.visible,
        };
    });
    expect(r.shown).toBe(true);
    // Overhead: fully lit; from under its horizon: the ambient 0.3 alone
    expect(r.overhead).toBeGreaterThan(r.below * 2.5);
    expect(r.below).toBeGreaterThan(0);
    expect(r.fromCamera).toBeGreaterThan(r.below * 2.5);
    // The plane's light again: none from the globe, none from the camera
    expect(r.plane).toEqual([0, 0, 0]);
    expect(r.planeView).toEqual([0, 0, 0]);
});
