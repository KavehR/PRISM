/**
 * Volume layer (VolumeLayer.js): a world grid uploads only the cells under
 * the view (at most the resolution controls' sizes), frames follow the
 * timeline by time, clipping is set in the texture's own frame within the
 * view, the globe keeps true Earth proportions, the probe samples the
 * volume along a ray, the ramp comes from the dataset's stops, each volume
 * has its own depth ruler and earthquake ripples, and picks and readouts
 * (pivot, voxel hover, sting labels) are in the volume's own frame.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__volume-layer-harness.html`;
const IMPORTS = {
    three: '../../libs/three.js-master/build/three.module.min.js',
    'three/addons/': '../../libs/three.js-master/examples/jsm/',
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

/** In the page: a host and window.T.volume(options) making a volume layer from dataset options. */
async function setup(page) {
    await page.evaluate(async () => {
        const THREE = await import('three');
        // The pages' modules: the seismology module's volume effect is in the shaders
        await import('../../src/modules/seismology/index.js');
        const { Dataset } = await import('../../src/project/Dataset.js');
        const { createVolumeLayer } = await import('../../src/layers/VolumeLayer.js');
        const state = { projection: 'planar', progress: 0 };
        const view = (lonMin, lonMax, latMin, latMax) => ({ lonMin, lonMax, latMin, latMax, scaleX: 2, scaleZ: 1 });
        const host = {
            scene: new THREE.Scene(),
            projection: () => state.projection,
            view: () => view(-180, 180, -90, 90),
            exaggeration: () => ({ surface: 1, depth: 1 }),
            timeline: { register() {}, unregister() {}, progress: () => state.progress },
        };
        const volume = async (options) => {
            const ds = new Dataset({ dataSpec: 'volume', name: 'v', ...options });
            const layer = createVolumeLayer(ds, host);
            await layer.ready;
            return { ds, layer };
        };
        // Cell value = its x + 100·y + 10000·z
        const grid = (nx, ny, nz) => {
            const d = new Float32Array(nx * ny * nz);
            for (let z = 0; z < nz; z++)
                for (let y = 0; y < ny; y++)
                    for (let x = 0; x < nx; x++) d[(z * ny + y) * nx + x] = x + 100 * y + 10000 * z;
            return d;
        };
        const until = async (fn, ms = 5000) => {
            const end = performance.now() + ms;
            while (performance.now() < end) {
                if (fn()) return true;
                await new Promise((r) => setTimeout(r, 20));
            }
            return false;
        };
        window.T = { THREE, state, view, volume, grid, until, host, Dataset, createVolumeLayer };
    });
}

test('a world grid uploads the cells under the view, at most the resolution sizes', async ({ page }) => {
    await setup(page);
    const out = await page.evaluate(async () => {
        const { volume, grid, view, until } = window.T;
        const { layer, ds } = await volume({
            dataMetadata: {
                dimensions: { x: 36, y: 18, z: 3 },
                bounds: { lon: [-180, 180], lat: [-90, 90], depth: [0, -3000] },
            },
            localData: { frames: [{ data: grid(36, 18, 3) }] },
        });
        layer.setViewport(view(0, 40, 30, 50));
        await until(() => layer.planarTex?.image.width === 4);
        const tex = layer.planarTex.image;
        const window1 = { size: [tex.width, tex.height, tex.depth], first: tex.data[0], box: layer.textureBox };
        const globe = [layer.sphericalTex.image.width, layer.sphericalTex.image.height];
        ds.visualization.resolutionLon = 2;
        layer.setResolution();
        await until(() => layer.planarTex.image.width === 2);
        return { window1, globe, reduced: [layer.planarTex.image.width, layer.planarTex.image.height] };
    });
    // 10° cells: lon 0..40 → x 18..21; lat 50..30 → rows 4..5 (from the north)
    expect(out.window1).toEqual({
        size: [4, 2, 3],
        first: 18 + 100 * 4,
        box: { west: 0, east: 40, north: 50, south: 30 },
    });
    expect(out.globe).toEqual([36, 18]);
    expect(out.reduced).toEqual([2, 2]);
});

test('frames follow the timeline by time; a hidden volume catches up when shown', async ({ page }) => {
    await setup(page);
    const out = await page.evaluate(async () => {
        const { volume, state } = window.T;
        const times = [0, 1000, 5000];
        const frame = (v) => ({ data: new Float32Array(8).fill(v) });
        const { layer } = await volume({
            dataMetadata: {
                dimensions: { x: 2, y: 2, z: 2 },
                bounds: { lon: [0, 10], lat: [0, 10], depth: [0, -100] },
                timeRange: { min: 0, max: 5000 },
            },
            localData: { frames: [0.1, 0.2, 0.3].map((v, i) => ({ ...frame(v), timeMs: times[i] })) },
        });
        const value = () => +layer.planarTex.image.data[0].toFixed(3);
        layer.setProgress(0.5); // t = 2500 → frame of t = 1000
        const mid = value();
        layer.setVisible(false);
        layer.setProgress(1);
        const hidden = value();
        layer.setVisible(true);
        state.progress = 1;
        const shown = value();
        layer.setProgress(0); // back to the first frame: its values were not overwritten
        return { mid, hidden, shown, back: value(), frames: layer.frameCount };
    });
    expect(out).toEqual({ mid: 0.2, hidden: 0.2, shown: 0.3, back: 0.1, frames: 3 });
});

test("clipping in the texture box within the view, on the globe in its own box; the shell at true proportions while the plane's depth scale would reach deeper, the plane's once it is the shallower", async ({
    page,
}) => {
    await setup(page);
    const out = await page.evaluate(async () => {
        const { volume, view } = window.T;
        const { layer } = await volume({
            dataMetadata: {
                dimensions: { x: 2, y: 2, z: 2 },
                bounds: { lon: [10, 20], lat: [40, 50], depth: [0, -6371] },
            },
            localData: { frames: [{ data: new Float32Array(8).fill(0.5) }] },
        });
        const clip = () => [...layer.slot.clipValues].map((v) => +v.toFixed(3));
        layer.setViewport(view(0, 15, 30, 60));
        layer.setClipping({ west: 0, east: 30, south: 42, north: 48, topDepth: 0, bottomDepth: 3.1855 });
        const planar = clip();
        layer.setProjection('spherical');
        const globe = clip();
        const u = layer.slot.materialSpherical.uniforms;
        const radii = [u.outerRadius.value, +u.innerRadius.value.toFixed(6)];
        layer.setExaggeration(10, 250);
        const afterExag = [u.outerRadius.value, +u.innerRadius.value.toFixed(6)];
        // Dug in: the globe grown 20 times, the depth exaggeration 7
        layer.setExaggeration(10, 7);
        layer.setGrowth(20);
        const dug = u.innerRadius.value;
        const box = [u.geoLonMin, u.geoLonMax, u.geoLatMin, u.geoLatMax].map(
            (x) => +((x.value * 180) / Math.PI).toFixed(3)
        );
        return { planar, globe, radii, afterExag, dug, box };
    });
    // Planar: west/east cut by the view (lon 10..15 of 10..20), lat 42..48 of 40..50, half the depth
    expect(out.planar).toEqual([0, 0.2, 0, 0.5, 0.8, 0.5]);
    // Globe: the box the shell maps the grid into (lon 10..20, lat 40..50), not the view
    expect(out.globe).toEqual([0, 0.2, 0, 1, 0.8, 0.5]);
    // Kaveh 2026-11-16, "Like the plane": per metre min(1 / R_earth, WORLD_Y_PER_METER × exaggeration / growth)
    const W = 0.5 / 6000000;
    // Exaggeration 1: the plane's scale is the shallower (6.371 km × W)
    expect(out.radii).toEqual([1, +(1 - 6371 * W).toFixed(6)]);
    // 250×: true proportions (6.371 km of 6371 km)
    expect(out.afterExag).toEqual([1, 0.999]);
    // Grown 20 times at 7×: the plane's depth in the user's frame (× 20)
    expect((1 - out.dug) * 20).toBeCloseTo(6371 * W * 7, 9);
    expect(out.box).toEqual([10, 20, 40, 50]);
});

test('a regional volume clipped by its view keeps its whole box on the globe', async ({ page }) => {
    await setup(page);
    const out = await page.evaluate(async () => {
        const { volume } = window.T;
        const { layer } = await volume({
            dataMetadata: {
                dimensions: { x: 2, y: 2, z: 2 },
                // MEDSEA's box
                bounds: { lon: [-6, 36.29], lat: [30.19, 45.98], depth: [0, -5000] },
            },
            localData: { frames: [{ data: new Float32Array(8).fill(0.5) }] },
        });
        layer.setProjection('spherical');
        // Its example's view, which the projection switch copies into the globe clip
        layer.setClipping({ west: -6.24, east: 36.2, south: 30.17, north: 46.12 });
        return [...layer.slot.clipValues].map((v) => +v.toFixed(3));
    });
    expect(out).toEqual([0, 0, 0, 0.998, 1, 1]);
});

test('the probe samples the volume along a ray, plane and globe', async ({ page }) => {
    await setup(page);
    const out = await page.evaluate(async () => {
        const { THREE, volume, grid, view, state } = window.T;
        const { layer } = await volume({
            dataMetadata: {
                dimensions: { x: 4, y: 4, z: 4 },
                bounds: { lon: [0, 40], lat: [0, 40], depth: [0, -1000000] },
            },
            localData: { frames: [{ data: grid(4, 4, 4).map((v) => v / 40000) }] },
        });
        layer.setViewport(view(-20, 60, -20, 60));
        layer.slot.meshPlanar.updateMatrixWorld(true);
        const ray = new THREE.Raycaster();
        // Straight down through the centre of cell x=1, y=2 (lon 15, lat 15)
        const x = ((15 + 20) / 80 - 0.5) * 2;
        const z = ((60 - 15) / 80 - 0.5) * 1;
        ray.set(new THREE.Vector3(x, 10, z), new THREE.Vector3(0, -1, 0));
        const planar = layer.sampleAt(ray);
        const values = [...new Set(planar.samples.map((s) => Math.round(s.norm * 40000)))];

        state.projection = 'spherical';
        layer.setProjection('spherical');
        layer.slot.meshSpherical.updateMatrixWorld(true);
        const dir = new THREE.Vector3(
            Math.cos(Math.PI / 12) * Math.sin(Math.PI / 12),
            Math.sin(Math.PI / 12),
            Math.cos(Math.PI / 12) * Math.cos(Math.PI / 12)
        );
        ray.set(dir.clone().multiplyScalar(3), dir.clone().negate());
        const globe = layer.sampleAt(ray);
        const globeCells = [...new Set(globe.samples.map((s) => Math.round(s.norm * 40000) % 10000))];
        return { values, globeCells, globeShallowest: Math.round(globe.samples[0].norm * 40000) };
    });
    // Cell x=1, y=2 (from the north: lat 15 is the third row) through all four depths
    expect(out.values).toEqual([201, 10201, 20201, 30201]);
    // The globe: the same column, entered at its top
    expect(out.globeCells).toEqual([201]);
    expect(out.globeShallowest).toBe(201);
});

test("the ramp comes from the dataset's stops", async ({ page }) => {
    await setup(page);
    const out = await page.evaluate(async () => {
        const { Dataset, createVolumeLayer, host } = window.T;
        const ramp = (css) => {
            const ds = new Dataset({
                dataSpec: 'volume',
                name: 'v',
                dataMetadata: {
                    dimensions: { x: 2, y: 2, z: 2 },
                    bounds: { lon: [0, 10], lat: [0, 10], depth: [0, -100] },
                },
                localData: { frames: [{ data: new Float32Array(8) }] },
            });
            if (css) ds.setGradientStopsCss(css);
            const layer = createVolumeLayer(ds, host);
            const out = {
                first: [...layer.gradientTexture.image.data.slice(0, 3)],
                bound: layer.slot.materialPlanar.uniforms.gradientMap.value === layer.gradientTexture,
            };
            layer.dispose();
            return out;
        };
        return {
            byDefault: ramp(null),
            red: ramp('linear-gradient(90deg, rgb(255,0,0) 0%, rgb(0,0,255) 100%)'),
        };
    });
    // The default ramp starts deep blue; red stops start red
    expect(out.byDefault.first[2]).toBeGreaterThan(out.byDefault.first[0]);
    expect(out.red).toEqual({ first: [255, 0, 0], bound: true });
});

test('a deep volume shows its own depth ruler, planar only', async ({ page }) => {
    await setup(page);
    const out = await page.evaluate(async () => {
        const { volume, view, until } = window.T;
        const { layer } = await volume({
            dataMetadata: {
                dimensions: { x: 2, y: 2, z: 4 },
                bounds: { lon: [10, 20], lat: [40, 50], depth: [-5000, -2815000] },
                depthMarks: [660],
            },
            visualization: { depthRuler: true },
            localData: { frames: [{ data: new Float32Array(16).fill(0.5) }] },
        });
        await until(() => layer._ruler);
        layer.setViewport(view(0, 40, 30, 60));
        const labels = layer._ruler.labels;
        const at = (km) => labels.find((l) => l.userData.depthKm === km).position;
        const mesh = layer.slot.meshPlanar;
        const out = {
            depths: labels.map((l) => l.userData.depthKm),
            x: +at(660).x.toFixed(4),
            ordered: at(5).y > at(660).y && at(660).y > at(2815).y,
            bottomAtVolume: Math.abs(at(2815).y - (mesh.position.y - mesh.scale.z / 2)) < 1e-9,
            shown: labels.every((l) => l.visible),
        };
        layer.setProjection('spherical');
        out.globe = labels.some((l) => l.visible);
        layer.setProjection('planar');
        layer.setVisible(false);
        out.hidden = labels.some((l) => l.visible);
        await layer.setDepthRuler(false);
        out.left = layer.root.children.filter((c) => c.isCSS2DObject).length;
        return out;
    });
    // Round depths over its own span (no levels: drawn linearly) and the depth its data names;
    // at the box's east edge (lon 20 of the view 0..40), the bottom label at the volume's bottom
    expect(out).toEqual({
        depths: [5, 200, 400, 660, 1000, 1200, 1500, 1800, 2000, 2200, 2500, 2815],
        x: 0.01,
        ordered: true,
        bottomAtVolume: true,
        shown: true,
        globe: false,
        hidden: false,
        left: 0,
    });
});

test('an effect belongs to each volume that uses it (earthquake shells), in its own frame', async ({ page }) => {
    await setup(page);
    const out = await page.evaluate(async () => {
        const { volume } = window.T;
        const { SHOCKWAVE_EFFECT } = await import('../../src/modules/seismology/index.js');
        const { setQuakes } = await import('../../src/modules/seismology/shockwave.js');
        const options = (lon) => ({
            dataMetadata: { dimensions: { x: 2, y: 2, z: 2 }, bounds: { lon, lat: [40, 50], depth: [0, -100000] } },
            localData: { frames: [{ data: new Float32Array(8) }] },
        });
        const a = await volume(options([10, 20]));
        const b = await volume(options([20, 30]));
        const frame = a.layer.textureFrame();
        for (const u of a.layer.effectUniforms(SHOCKWAVE_EFFECT))
            setQuakes(u, new Float32Array([0.5, 0.5, 0.5, 5.1]), 1);
        // The effect's uniforms where it is on (planar, globe); none where it never was
        const count = (l) => l.effectUniforms(SHOCKWAVE_EFFECT, false).map((u) => u.quakeCount.value);
        return {
            frame: { ...frame, levelsKm: frame.levelsKm.map((v) => v + 0) },
            a: count(a.layer),
            b: count(b.layer),
        };
    });
    expect(out.frame).toEqual({ lonMin: 10, lonMax: 20, latMin: 40, latMax: 50, levelsKm: [0, 100] });
    expect(out.a).toEqual([1, 1]);
    expect(out.b).toEqual([]);
});

test('the pick finds the first visible voxel; readouts are in the volume frame', async ({ page }) => {
    await setup(page);
    const out = await page.evaluate(async () => {
        const { THREE, volume, view } = window.T;
        // 4 × 4 × 4 over lon 0..40, lat 0..40, 0..400 km; only cell x=1, y=2, z=1 is drawn
        const data = new Float32Array(64);
        data[(1 * 4 + 2) * 4 + 1] = 0.8;
        const { layer } = await volume({
            dataMetadata: {
                dimensions: { x: 4, y: 4, z: 4 },
                bounds: { lon: [0, 40], lat: [0, 40], depth: [0, -400000] },
            },
            visualization: { thresholdMin: 0.5, thresholdMax: 1 },
            localData: { frames: [{ data }] },
        });
        layer.setViewport(view(-20, 60, -20, 60));
        const mesh = layer.slot.meshPlanar;
        mesh.updateMatrixWorld(true);
        const ray = new THREE.Raycaster();
        // Straight down through lon 15, lat 15 (cell x=1, y=2 from the north)
        ray.set(
            new THREE.Vector3(((15 + 20) / 80 - 0.5) * 2, 10, ((60 - 15) / 80 - 0.5) * 1),
            new THREE.Vector3(0, -1, 0)
        );
        const hit = layer.voxelAt(ray);
        const geo = layer.geoAtUVW(hit.uvw.x, hit.uvw.y, 0);
        const back = layer.geoAt(hit.point);
        ray.set(new THREE.Vector3(((35 + 20) / 80 - 0.5) * 2, 10, 0), new THREE.Vector3(0, -1, 0));
        return {
            cell: [hit.ix, hit.iy, hit.iz],
            norm: +hit.norm.toFixed(3),
            geo: [geo.lon, geo.lat, +geo.depthKm.toFixed(3)],
            back: [+back.lon.toFixed(3), +back.lat.toFixed(3), +back.depthKm.toFixed(3)],
            miss: layer.voxelAt(ray),
        };
    });
    expect(out.cell).toEqual([1, 2, 1]);
    expect(out.norm).toBe(0.8);
    // Cell centre lon 15, lat 15; depth at w = 0 is the top
    expect(out.geo).toEqual([15, 15, 0]);
    // The voxel centre: lon 15, lat 15, 150 km (depth level 1.5 of 0..400 km in 4 levels)
    expect(out.back).toEqual([15, 15, 150]);
    expect(out.miss).toBe(null);
});
