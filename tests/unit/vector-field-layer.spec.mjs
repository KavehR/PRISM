/**
 * Vector-field layer (src/layers/VectorFieldLayer.js): one per dataset. On
 * the timeline each area shows the grid whose period holds the time (as the
 * 2-D field's S-104 tiles); display settings belong to each dataset; the
 * Outliner eyes of tiers, periods and grids reach the layer; a column too
 * large for arrows at every depth keeps them on its surface.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__vector-field-layer-harness.html`;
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
    await page.evaluate(async () => {
        const THREE = await import('three');
        const { Dataset } = await import('../../src/project/Dataset.js');
        const { LayerList } = await import('../../src/layers/LayerList.js');
        const H = 3600e3;
        const T0 = Date.UTC(2025, 5, 1);
        const iso = (ms) =>
            new Date(ms)
                .toISOString()
                .replace(/[-:]/g, '')
                .replace(/\.\d+Z$/, 'Z');
        /** A 2 × 2 grid over `bounds`, `steps` hourly steps from `startMs`; step k reads speed (k + 1) / 10. */
        const grid = (name, bounds, startMs, steps) => {
            const speed = new Float32Array(steps * 4);
            for (let k = 0; k < steps; k++) speed.fill((k + 1) / 10, k * 4, k * 4 + 4);
            return {
                name,
                meta: {
                    grid: { nLon: 2, nLat: 2 },
                    time: { steps, first: iso(startMs), last: iso(startMs + (steps - 1) * H), intervalSeconds: 3600 },
                    bounds,
                    speed: { max: 1 },
                    noDataValue: -9999,
                },
                speed,
                direction: new Float32Array(steps * 4).fill(90),
            };
        };
        const host = {
            scene: new THREE.Scene(),
            projection: () => 'planar',
            view: () => ({ lonMin: 0, lonMax: 20, latMin: 30, latMax: 50, scaleX: 2, scaleZ: 2 }),
            exaggeration: () => ({ surface: 1, depth: 1 }),
            timeline: { register() {}, unregister() {}, progress: () => 0 },
        };
        window.T = { Dataset, list: new LayerList(host), grid, H, T0 };
    });
});

test('each area shows the grid whose period holds the time, at that step', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { Dataset, list, grid, H, T0 } = window.T;
        const A = { west: 2, east: 4, south: 40, north: 42 };
        const B = { west: 8, east: 10, south: 40, north: 42 };
        // Area A: periods day 1 (4 h) and day 2 (4 h); area B: one grid over both days
        const grids = [grid('A-day1', A, T0, 4), grid('A-day2', A, T0 + 24 * H, 4), grid('B', B, T0, 28)];
        const ds = new Dataset({
            name: 'Mosaic',
            dataSpec: 'vector-field',
            localData: { grids },
            s111Metadata: {
                hierarchy: {
                    t: {
                        label: 'All',
                        periods: {
                            d1: {
                                label: 'Day 1',
                                layers: [
                                    { layerIndex: 0, areaCode: 'A' },
                                    { layerIndex: 2, areaCode: 'B' },
                                ],
                            },
                            d2: { label: 'Day 2', layers: [{ layerIndex: 1, areaCode: 'A' }] },
                        },
                    },
                },
            },
        });
        const layer = list.create(ds);
        await layer.ready;
        const g = layer.renderer.layers;
        const span = ds.s111Metadata.timeRange.max - ds.s111Metadata.timeRange.min;
        const at = (ms) => {
            layer.setProgress((ms - ds.s111Metadata.timeRange.min) / span);
            return g.map((x) => (x._userVisible ? x.currentStep : null));
        };
        const out = {
            timeRange: [ds.s111Metadata.timeRange.min - T0, ds.s111Metadata.timeRange.max - T0],
            day1: at(T0 + 2 * H), // A-day1 at step 2; B at step 2
            day2: at(T0 + 25 * H), // A-day2 at step 1; B at step 25
        };
        // The eye of A-day2 off: area A falls back to day 1 (its last step)
        layer.setGridsVisible([1], false);
        out.eyeOff = at(T0 + 25 * H);
        layer.setVisible(false);
        out.hidden = at(T0 + 25 * H);
        list.clear();
        return out;
    });
    expect(r.timeRange).toEqual([0, 27 * 3600e3]);
    expect(r.day1).toEqual([2, null, 2]);
    expect(r.day2).toEqual([null, 1, 25]);
    expect(r.eyeOff).toEqual([3, null, 25]);
    expect(r.hidden).toEqual([null, null, null]);
});

test('display settings belong to each dataset and travel on it', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { Dataset, list, grid, T0 } = window.T;
        const make = async (name, display) => {
            const ds = new Dataset({
                name,
                dataSpec: 'vector-field',
                localData: { grids: [grid(name, { west: 2, east: 4, south: 40, north: 42 }, T0, 2)] },
                s111Metadata: display ? { display } : {},
            });
            const layer = list.create(ds);
            await layer.ready;
            return layer;
        };
        const preset = await make('preset', { arrows: false, flow: 'smoke', smoke: { trailPct: 2000 } });
        const plain = await make('plain');
        plain.setDisplay({ arrowScale: 3, physics: { vorticity: true } });
        const state = (l) => ({
            arrows: l.renderer.showArrows,
            smoke: l.renderer.smokeMode,
            particles: l.renderer.particleMode,
            arrowScale: l.renderer.arrowScale,
            vorticity: l.renderer.vorticityColor,
            smokeTrail: l.renderer._smokeOptions.trailPct,
        });
        const out = {
            preset: state(preset),
            plain: state(plain),
            saved: plain.dataset.s111Metadata.display,
            shown: plain.display.physics,
        };
        list.clear();
        return out;
    });
    expect(r.preset).toEqual({
        arrows: false,
        smoke: true,
        particles: false,
        arrowScale: 1,
        vorticity: false,
        smokeTrail: 2000,
    });
    expect(r.plain).toEqual({
        arrows: true,
        smoke: false,
        particles: false,
        arrowScale: 3,
        vorticity: true,
        smokeTrail: 0,
    });
    expect(r.saved).toEqual({ arrowScale: 3, physics: { vorticity: true } });
    expect(r.shown).toMatchObject({ vorticity: true, kh: 30, diffusion: false });
});

test('tier, period and grid eyes reach the layer', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { Dataset, list, grid, T0 } = window.T;
        const { typeRegistry } = await import('../../src/types/TypeRegistry.js');
        const A = { west: 2, east: 4, south: 40, north: 42 };
        const B = { west: 8, east: 10, south: 40, north: 42 };
        const ds = new Dataset({
            name: 'Eyes',
            dataSpec: 'vector-field',
            localData: { grids: [grid('a', A, T0, 2), grid('b', B, T0, 2)] },
            s111Metadata: {
                hierarchy: {
                    t: { label: 'T', periods: { p: { label: 'P', layers: [{ layerIndex: 0 }, { layerIndex: 1 }] } } },
                },
            },
        });
        const layer = list.create(ds);
        await layer.ready;
        window.APP = { projectManager: { getDataset: (id) => (id === ds.id ? ds : null) }, layers: list };
        const { toggle } = typeRegistry.get('vector-field').outliner;
        const shown = () => layer.renderer.layers.map((g) => g._userVisible);
        const out = { start: shown() };
        out.gridOff = [toggle({ datasetId: ds.id, gridIndex: 1 }), shown()];
        out.periodOff = [toggle({ datasetId: ds.id, gridTier: 't', gridPeriod: 'p' }), shown()];
        out.tierOn = [toggle({ datasetId: ds.id, gridTier: 't' }), shown()];
        out.flags = ds.s111Metadata.hierarchy.t.periods.p.layers.map((l) => l.visible);
        list.clear();
        return out;
    });
    expect(r.start).toEqual([true, true]);
    expect(r.gridOff).toEqual([false, [true, false]]);
    expect(r.periodOff).toEqual([false, [false, false]]);
    expect(r.tierOn).toEqual([true, [true, true]]);
    expect(r.flags).toEqual([true, true]);
});

test('arrows on the surface only: the column stays for particles', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const { S111Renderer } = await import('../../src/rendering/renderers/S111Renderer.js');
        const r = new S111Renderer({
            scene: new THREE.Scene(),
            projection: () => 'planar',
            view: () => ({ lonMin: 0, lonMax: 20, latMin: 30, latMax: 50, scaleX: 2, scaleZ: 2 }),
            planarY: () => 0,
            globeR: () => 1,
        });
        const meta = {
            grid: { nLon: 2, nLat: 2, nDepth: 3 },
            time: { steps: 1, first: null },
            bounds: { west: 2, east: 4, south: 40, north: 42 },
            speed: { max: 1 },
            noDataValue: -9999,
        };
        const fill = (n) => new Float32Array(n).fill(0.5);
        const column = { speed3D: fill(12), direction3D: fill(12), depthAxis: [0, 10, 20] };
        const vertices = (g) => g.mesh.geometry.attributes.position.count / g.vPerArrow;
        const all = r.visualize(meta, fill(4), fill(4), 'all', column);
        const top = r.visualize(meta, fill(4), fill(4), 'top', column, { surfaceArrows: true });
        return { all: vertices(all), top: vertices(top), column: top._is3D && top._depthAxis.length };
    });
    expect(r).toEqual({ all: 12, top: 4, column: 3 });
});
