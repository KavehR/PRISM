/**
 * Placement (H06.a): vector features and SOS stations stand at sea level, on
 * the surface (land relief over land, the sea surface over water), on the
 * seabed (the terrain, sea floor included) or at the data's own depth
 * (earthquakes; points with their own altitude, never under the ground) — on
 * the plane and on the globe, on the shared vertical rule
 * (metres × frame factor × surface / depth exaggeration), following the
 * reference terrain when it changes.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { DEM_DATASETS, routeDems } from '../helpers/dem-fixtures.mjs';
import { OGC_DATASETS, routeOgc } from '../helpers/ogc-fixtures.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__placement-harness.html`;
const IMPORTS = importsFor('../../');

test.describe.configure({ timeout: 180000 });

const LINE = {
    name: 'Placed lines',
    dataSpec: 'vector-features',
    localData: {
        geomType: 'LineString',
        features: [
            {
                type: 'Feature',
                properties: {},
                geometry: {
                    type: 'LineString',
                    coordinates: [
                        [5, 42],
                        [8, 44],
                    ],
                },
            },
        ],
    },
    visualization: { visible: true, projection: 'planar' },
};

const QUAKES = {
    name: 'Placed quakes',
    dataSpec: 'vector-features',
    // An earthquake catalogue: magnitude colours, its own depths (km, the third coordinate, as USGS gives them)
    dataMetadata: { colorQuantified: true, geoTectonicLayer: 'USGS_Global_Earthquakes' },
    localData: {
        geomType: 'Point',
        features: [
            {
                type: 'Feature',
                properties: { mag: 5, time: 1 },
                geometry: { type: 'Point', coordinates: [6, 43, 10] },
            },
            {
                type: 'Feature',
                properties: { mag: 6, time: 2 },
                geometry: { type: 'Point', coordinates: [7, 44, 40] },
            },
        ],
    },
    visualization: { visible: true, projection: 'planar' },
};

const POINTS = {
    name: 'Placed sampling sites',
    dataSpec: 'vector-features',
    // Their own altitudes (metres, GeoJSON's third coordinate): a sample taken 50 m deep, one without depth
    dataMetadata: { ownHeights: true },
    localData: {
        geomType: 'Point',
        features: [
            { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [6, 43, -50] } },
            { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [7, 44] } },
        ],
    },
    visualization: { visible: true, projection: 'planar' },
};

// The same kind of layer where no point gives an altitude
const NO_DEPTH = {
    ...POINTS,
    name: 'Placed sites without depth',
    localData: {
        geomType: 'Point',
        features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [7, 44] } }],
    },
};

test('the placement rule', async ({ page }) => {
    await page.goto(`${APP_BASE}/tests/unit/harness.html`);
    const r = await page.evaluate(async () => {
        const { placementMetres } = await import('../../src/utils/placement.js');
        const at = (p) => [2000, -2000, NaN].map((ground) => placementMetres(p, ground));
        return { sea: at('sea-level'), surface: at('surface'), seabed: at('seabed'), data: at('data') };
    });
    expect(r).toEqual({ sea: [0, 0, 0], surface: [2000, 0, 0], seabed: [2000, -2000, 0], data: [0, 0, 0] });
});

test('a point keeps the finest ground it has read', async ({ page }) => {
    await page.goto(`${APP_BASE}/tests/unit/harness.html`);
    const r = await page.evaluate(async () => {
        const { FinestGround } = await import('../../src/utils/placement.js');
        // The terrain's answers as the view zooms in and out: [metres, level read]
        const answers = [
            [-1000, 5], // coarse tiles
            [-1200, 7], // finer tiles in
            [-1000, 5], // zoomed out: the coarse parent again
            [NaN, -1], // tiles dropped from the cache
            [-1210, 7], // the same level again
            [-500, 4], // another terrain
        ];
        let next = 0;
        const terrain = {
            datasetId: 'a',
            elevationAt(lon, lat, out) {
                const [v, level] = answers[next++];
                out.level = level;
                return v;
            },
        };
        const ground = new FinestGround();
        const reads = answers.slice(0, 5).map(() => ground.at(terrain, 3, 10, 40));
        terrain.datasetId = 'b';
        return { reads, other: ground.at(terrain, 3, 10, 40) };
    });
    expect(r.reads).toEqual([-1000, -1200, -1200, -1200, -1210]);
    expect(r.other).toBe(-500);
});

test.describe('placed layers', () => {
    test.beforeEach(async ({ page }) => {
        await page.route(HARNESS_URL, (route) =>
            route.fulfill({
                contentType: 'text/html',
                body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
            })
        );
        await routeDems(page);
        await routeOgc(page);
        await page.goto(HARNESS_URL);
        await page.evaluate(async () => {
            const { Dataset } = await import('../../src/project/Dataset.js');
            const { LayerList } = await import('../../src/layers/LayerList.js');
            const { GLOBE_R, WORLD_Y_PER_METER } = await import('../../src/utils/CoordinateTransforms.js');
            const conf = await import('../helpers/layer-conformance.mjs');
            const h = conf.createHarness();
            h.state.view = conf.makeView([0, 32, 36, 50]);
            const list = new LayerList(h.host);
            const until = async (ok, ms = 60000) => {
                const t0 = performance.now();
                while (!ok() && performance.now() - t0 < ms) await new Promise((res) => setTimeout(res, 50));
                return ok();
            };
            const add = async (options) => {
                const layer = list.create(new Dataset(structuredClone(options)));
                await layer.ready;
                return layer;
            };
            // Expected heights: metres × frame factor × exaggeration, the DEM globe's sea level at GLOBE_R.dem
            const y = (m, e) => m * WORLD_Y_PER_METER * (m >= 0 ? e.surface : e.depth);
            const r = (m, e) => GLOBE_R.dem + m * WORLD_Y_PER_METER * (m >= 0 ? e.surface : e.depth);
            window.T = { list, until, add, y, r, Dataset };
        });
    });

    test('features stand where their placement says, on both projections', async ({ page }) => {
        const r = await page.evaluate(
            async ({ high, deep, line }) => {
                const { list, until, add, y, r: radius } = window.T;
                const near = (a, b) => Math.abs(a - b) < 1e-7;
                // Planar Y and globe radius of every vertex of the lines
                const heights = (layer) => {
                    const l = layer.renderer.layers.values().next().value;
                    const p = l.meshLines.geometry.attributes.position.array;
                    const s = l.sphereLines.geometry.attributes.position.array;
                    const ys = [];
                    const rs = [];
                    for (let i = 0; i < p.length; i += 3) ys.push(p[i + 1]);
                    for (let i = 0; i < s.length; i += 3) rs.push(Math.hypot(s[i], s[i + 1], s[i + 2]));
                    return { ys, rs };
                };
                const all = (values, v) => values.length > 0 && values.every((x) => near(x, v));
                const at = (layer, m, e) => {
                    const { ys, rs } = heights(layer);
                    return all(ys, y(m, e) + 0.0001) && all(rs, radius(m, e) + 0.002);
                };
                const e1 = { surface: 1, depth: 1 };
                const a = await add(high);
                await until(() => a.renderer._renderedZoom != null);
                const lines = await add(line);
                const out = { placement: lines.dataset.visualization.placement ?? null };
                // Default: the surface, over land 2000 m high
                out.surfaceOnLand = await until(() => at(lines, 2000, e1));
                lines.setExaggeration(1000, 500);
                out.exaggerated = at(lines, 2000, { surface: 1000, depth: 500 });
                lines.setExaggeration(1, 1);

                // The terrain is now 2000 m deep: the surface is the sea surface
                const b = await add(deep);
                await until(() => b.renderer._renderedZoom != null);
                list.terrain.use(b.dataset.id);
                out.surfaceOnSea = await until(() => at(lines, 0, e1));
                lines.setPlacement('seabed');
                out.seabed = at(lines, -2000, e1);
                lines.setPlacement('sea-level');
                out.seaLevel = at(lines, 0, e1);
                list.clear();
                return out;
            },
            { high: DEM_DATASETS.dem.a, deep: DEM_DATASETS.dem.b, line: LINE }
        );
        expect(r).toEqual({
            placement: null,
            surfaceOnLand: true,
            exaggerated: true,
            surfaceOnSea: true,
            seabed: true,
            seaLevel: true,
        });
    });

    test('earthquakes keep their depth unless placed on the ground', async ({ page }) => {
        const r = await page.evaluate(
            async ({ high, quakes }) => {
                const { list, until, add, y, r: radius } = window.T;
                const a = await add(high);
                await until(() => a.renderer._renderedZoom != null);
                const q = await add(quakes);
                const l = () => q.renderer.layers.values().next().value;
                const read = () => ({
                    ys: [...l().meshPoints.geometry.attributes.position.array].filter((_, i) => i % 3 === 1),
                    rs: [0, 1].map((k) => {
                        const s = l().spherePoints.geometry.attributes.position.array;
                        return Math.hypot(s[k * 3], s[k * 3 + 1], s[k * 3 + 2]);
                    }),
                });
                const atDepth = read();
                q.setPlacement('surface');
                const e1 = { surface: 1, depth: 1 };
                const onGround = await until(() => {
                    const { ys, rs } = read();
                    return (
                        ys.every((v) => Math.abs(v - (y(2000, e1) + 0.0001)) < 1e-7) &&
                        rs.every((v) => Math.abs(v - (radius(2000, e1) + 0.002)) < 1e-7)
                    );
                });
                q.setPlacement('data');
                const back = read();
                list.clear();
                return { atDepth, onGround, back };
            },
            { high: DEM_DATASETS.dem.a, quakes: QUAKES }
        );
        expect(r.onGround).toBe(true);
        // Globe: inside the globe at the volumes' depth scale (Kaveh 2026-11-16, "Like the plane"): true proportions
        // while the plane's would reach deeper, the plane's once it is the shallower, as here at exaggeration 1
        // (10 km and 40 km deep; no volume to follow)
        const perMetre = Math.min(1 / 6371000, 0.5 / 6000000);
        expect(r.atDepth.rs[0]).toBeCloseTo(1 - 10000 * perMetre, 6);
        expect(r.atDepth.rs[1]).toBeCloseTo(1 - 40000 * perMetre, 6);
        // Back to their depth, as first placed
        expect(r.back.ys.map((v) => +v.toFixed(9))).toEqual(r.atDepth.ys.map((v) => +v.toFixed(9)));
        expect(r.back.rs.map((v) => +v.toFixed(9))).toEqual(r.atDepth.rs.map((v) => +v.toFixed(9)));
    });

    test('points with their own altitude stand at it, never under the ground; without one, on the surface', async ({
        page,
    }) => {
        const r = await page.evaluate(
            async ({ high, deep, points, noDepth }) => {
                const { list, until, add, y, r: radius } = window.T;
                const e1 = { surface: 1, depth: 1 };
                const p = await add(points);
                const q = await add(noDepth);
                // Each point's planar Y and globe radius against the heights expected, in metres
                const at = (layer, metres) => {
                    const l = layer.renderer.layers.values().next().value;
                    const ys = l.meshPoints.geometry.attributes.position.array;
                    const s = l.spherePoints.geometry.attributes.position.array;
                    return metres.every(
                        (m, k) =>
                            Math.abs(ys[k * 3 + 1] - (y(m, e1) + 0.0001)) < 1e-7 &&
                            Math.abs(Math.hypot(s[k * 3], s[k * 3 + 1], s[k * 3 + 2]) - (radius(m, e1) + 0.002)) < 1e-7
                    );
                };
                const out = { placement: [p._placement, q._placement] };
                // The terrain 2000 m deep: the sample in the water, 50 m down; the others on the sea surface
                const b = await add(deep);
                await until(() => b.renderer._renderedZoom != null);
                list.terrain.use(b.dataset.id);
                out.atSea = await until(() => at(p, [-50, 0]) && at(q, [0]));
                // 2000 m high land: all on the land, a depth below the sea surface not under the ground
                const a = await add(high);
                await until(() => a.renderer._renderedZoom != null);
                list.terrain.use(a.dataset.id);
                out.onLand = await until(() => at(p, [2000, 2000]) && at(q, [2000]));
                list.clear();
                return out;
            },
            { high: DEM_DATASETS.dem.a, deep: DEM_DATASETS.dem.b, points: POINTS, noDepth: NO_DEPTH }
        );
        expect(r).toEqual({ placement: ['data', 'data'], atSea: true, onLand: true });
    });

    test('SOS stations stand on the ground; the timeline recolours them', async ({ page }) => {
        const r = await page.evaluate(
            async ({ high, sos }) => {
                const { list, until, add, y, r: radius } = window.T;
                const a = await add(high);
                await until(() => a.renderer._renderedZoom != null);
                const s = list.create(new window.T.Dataset(structuredClone(sos)));
                const e1 = { surface: 1, depth: 1 };
                const read = () => {
                    const p = s.renderer._planarMesh?.geometry.attributes.position.array ?? [];
                    const g = s.renderer._sphericalMesh?.geometry.attributes.position.array ?? [];
                    const ys = [];
                    const rs = [];
                    for (let i = 0; i < p.length; i += 3) ys.push(p[i + 1]);
                    for (let i = 0; i < g.length; i += 3) rs.push(Math.hypot(g[i], g[i + 1], g[i + 2]));
                    return { ys, rs };
                };
                const at = (m) => {
                    const { ys, rs } = read();
                    return (
                        ys.length > 0 &&
                        ys.every((v) => Math.abs(v - y(m, e1)) < 1e-7) &&
                        rs.every((v) => Math.abs(v - (radius(m, e1) + 0.002)) < 1e-7)
                    );
                };
                const out = { surface: await until(() => at(2000)) };
                s.setPlacement('sea-level');
                out.seaLevel = at(0);
                let error = null;
                try {
                    s.setProgress(0.5);
                } catch (err) {
                    error = err.message;
                }
                out.progressError = error;
                list.clear();
                return out;
            },
            { high: DEM_DATASETS.dem.a, sos: OGC_DATASETS.sos.a }
        );
        expect(r).toEqual({ surface: true, seaLevel: true, progressError: null });
    });
});
