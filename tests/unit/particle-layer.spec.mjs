/**
 * Particle layer (src/layers/ParticleLayer.js) over the OceanParcels-like
 * run of tests/fixtures/zarr (tools/zarr_fixtures.py): each particle where
 * its records put it at the time shown, a cross where it died, gone once
 * its records end; a trail of its last hours; its release zone's eye; its
 * tooltip (escaped); a set of runs, another pick read in place, a run whose
 * clock counts back.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__particle-layer-harness.html`;
const IMPORTS = importsFor('../../');

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    // The runs of a set: each the fixture run
    await page.route('**/tests/fixtures/zarr/runs/*/trajectories.zarr/**', (route) =>
        route.continue({
            url: route
                .request()
                .url()
                .replace(/runs\/\w+\//, ''),
        })
    );
    await page.goto(HARNESS_URL);
    await page.evaluate(async () => {
        const THREE = await import('three');
        const { Dataset } = await import('../../src/project/Dataset.js');
        const { LayerList } = await import('../../src/layers/LayerList.js');
        const ranges = [];
        const state = { progress: 0 };
        const host = {
            scene: new THREE.Scene(),
            projection: () => 'planar',
            view: () => ({ lonMin: 0, lonMax: 20, latMin: 30, latMax: 50, scaleX: 2, scaleZ: 2 }),
            exaggeration: () => ({ surface: 1, depth: 1 }),
            timeline: {
                register() {},
                unregister() {},
                setTimeRange: (range, options) =>
                    ranges.push({ range, clock: options?.clock?.(range.min + 12 * 3600e3) }),
                progress: () => state.progress,
            },
        };
        const dataset = (extra = {}) =>
            new Dataset({
                name: 'Testia particularis',
                dataSpec: 'particles',
                dataSource: { type: 'zarr', path: 'tests/fixtures/zarr/trajectories.zarr', zarrFormat: 2 },
                particleMetadata: {
                    species: 'Testia particularis',
                    individual: 'virtual particle',
                    fields: [{ name: 'survival_prob', label: 'Survival', unit: '%', scale: 100, digits: 0 }],
                    colorBy: { name: 'survival_prob', min: 0, max: 1 },
                    release: 'tests/fixtures/zarr/release_points.csv',
                    groupBy: 'zone_name',
                    groupLabels: { zone_a: '<Zone & A>' },
                    releaseFields: [{ label: 'Release zone', text: '{zone_name}', labels: { zone_a: '<Zone & A>' } }],
                    ...extra,
                },
            });
        // What the dots show: particle → [alpha, dead, lon, lat] (scene x, z back to degrees)
        const dots = (layer) => {
            const g = layer.renderer.points.geometry.attributes;
            return Array.from(g.aAlpha.array, (alpha, p) => [
                alpha,
                g.aDead.array[p],
                +((g.position.array[p * 3] / 2 + 0.5) * 20).toFixed(3),
                +(50 - (g.position.array[p * 3 + 2] / 2 + 0.5) * 20).toFixed(3),
            ]);
        };
        // Trail segments drawn per particle
        const trails = (layer) => {
            const a = layer.renderer.trails.geometry.attributes.aAlpha.array;
            const per = a.length / 2 / layer.renderer.run.count;
            return Array.from({ length: layer.renderer.run.count }, (_, p) => {
                let n = 0;
                for (let j = 0; j < per; j++) if (a[(p * per + j) * 2 + 1] > 0) n++;
                return n;
            });
        };
        window.T = { Dataset, list: new LayerList(host), dataset, dots, trails, state, ranges };
    });
});

test('at a time shown: each particle where its records put it, a cross where it died, gone once its records end', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { list, dataset, dots, trails, state } = window.T;
        const ds = dataset();
        const layer = list.create(ds);
        const drawn = await layer.ready;
        const at = (progress) => {
            state.progress = progress;
            layer.setProgress(progress);
            return { dots: dots(layer), trails: trails(layer) };
        };
        return {
            drawn,
            half: at(0.5),
            end: at(1),
            start: at(0),
            meta: ds.particleMetadata,
            bounds: ds.dataMetadata.bounds,
        };
    });
    expect(r.drawn).toBe(true);
    // 3.5 h after the release: between records 3 and 4
    expect(r.half.dots).toEqual([
        [1, 0, 10.35, 40.175],
        [1, 0, 11.35, 40.675],
        [1, 0, 12.35, 41.175],
        [1, 0, 13.35, 41.675],
    ]);
    // 7 h: particle 1 dead at record 4 (a cross), particle 3 without records after record 5
    expect(r.end.dots.map(([alpha, dead]) => [alpha, dead])).toEqual([
        [1, 0],
        [1, 1],
        [1, 0],
        [0, 0],
    ]);
    expect(r.end.dots[1].slice(2)).toEqual([11.4, 40.7]);
    expect(r.end.dots[0].slice(2)).toEqual([10.7, 40.35]);
    // Trails from the release (48 h), particle 3's gone with it
    expect(r.end.trails).toEqual([24, 24, 24, 0]);
    expect(r.start.trails).toEqual([0, 0, 0, 0]);
    expect(r.meta.count).toBe(4);
    expect(r.meta.died).toBe(1);
    expect(r.meta.timeRange).toEqual({ min: Date.UTC(2020, 6, 15), max: Date.UTC(2020, 6, 15, 7) });
    expect(r.bounds.lon[0]).toBeCloseTo(10, 5);
    expect(r.bounds.lon[1]).toBeCloseTo(13.5, 5); // particle 3 at its last record
});

test('a group of release points: its eye hides its particles, kept with the dataset', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { list, dataset, dots, state } = window.T;
        const ds = dataset();
        const layer = list.create(ds);
        await layer.ready;
        state.progress = 0.5;
        layer.setProgress(0.5);
        layer.setGroupVisible('zone_a', false);
        const hidden = dots(layer).map(([alpha]) => alpha);
        const kept = [...ds.particleMetadata.hiddenGroups];
        layer.setGroupVisible('zone_a', true);
        return { groups: ds.particleMetadata.groups, hidden, kept, shown: dots(layer).map(([alpha]) => alpha) };
    });
    expect(r.groups).toEqual([
        { key: 'zone_a', label: '<Zone & A>', count: 2 },
        { key: 'zone_b', label: 'zone_b', count: 2 },
    ]);
    expect(r.hidden).toEqual([0, 0, 1, 1]);
    expect(r.kept).toEqual(['zone_a']);
    expect(r.shown).toEqual([1, 1, 1, 1]);
});

test('the tooltip: where it came from, its age, depth and values, its death; text escaped', async ({ page }) => {
    const html = await page.evaluate(async () => {
        const { list, dataset, state } = window.T;
        const layer = list.create(dataset());
        await layer.ready;
        state.progress = 1;
        layer.setProgress(1);
        return layer._tooltip(1);
    });
    expect(html).toContain('Testia particularis · virtual particle 2 of 4');
    expect(html).toContain('&lt;Zone &amp; A&gt;');
    expect(html).not.toContain('<Zone');
    expect(html).toContain('0.3 days'); // 7 h after its release
    expect(html).toContain('15 Jul 2020 07:00 UTC');
    expect(html).toContain('9.0 m'); // its depth where it died (record 4)
    expect(html).toContain('20 %'); // survival 1 − 0.2 × 4
    expect(html).toContain('after 0.2 days'); // dead at record 4
});

test('a set of runs: another pick read in place, renamed, its clock counted back', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { list, dataset, dots, ranges } = window.T;
        const { createBridgeForDataset } = await import('../../src/ui/bridges/ControlBridges.js');
        const ds = dataset({
            runs: {
                path: 'tests/fixtures/zarr/runs/{mode}/trajectories.zarr',
                name: '{species}, {mode}',
                choices: [
                    {
                        key: 'mode',
                        label: 'Mode',
                        values: [
                            { value: 'forward', short: 'forward' },
                            { value: 'backtracking', short: 'backtracking', set: { clock: 'before the bloom' } },
                        ],
                    },
                ],
                pick: { mode: 'forward' },
            },
        });
        let refreshed = 0;
        const app = {
            layers: list,
            projectManager: { getDataset: () => ds, activeDatasetId: null },
            outlinerPanel: { refresh: () => refreshed++ },
        };
        const layer = list.create(ds);
        await layer.ready;
        const before = { clock: ranges.at(-1).clock, name: ds.name };
        // As Visualization Controls: the pick kept on the dataset, then applied
        createBridgeForDataset(app, ds).applyValue('run_mode', 'backtracking');
        await new Promise((resolve) => setTimeout(resolve, 0));
        await layer.ready;
        await new Promise((resolve) => setTimeout(resolve, 0));
        return {
            before,
            pick: ds.particleMetadata.runs.pick.mode,
            clock: ranges.at(-1).clock,
            name: ds.name,
            refreshed,
            drawn: dots(layer).length,
        };
    });
    expect(r.before).toEqual({ clock: undefined, name: 'Testia particularis' });
    expect(r.pick).toBe('backtracking');
    expect(r.clock).toBe('0.5 days before the bloom');
    expect(r.name).toBe('Testia particularis, backtracking');
    expect(r.refreshed).toBe(1);
    expect(r.drawn).toBe(4);
});
