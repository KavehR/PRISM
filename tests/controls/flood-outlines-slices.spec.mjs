/**
 * C6's flood outlines placed in slices of the main thread's idle time (src/modules/tsunami/FloodOutlinesLayer.js;
 * Kaveh 2026-11-22, "Fix the C6 freeze after camera stops"): their 645,000 points stopped the page 0.4-0.9 s after
 * each camera stop (a terrain read a point, a position a segment, all at once). A terrain notice now only schedules
 * the work; each slice keeps under a frame; once the pass is done the lines lie exactly where the one-go placement put
 * them, on the terrain as it is now; the exaggeration moves them from the heights already read; a new set of tiles
 * shows once all its lines are placed.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

test.setTimeout(240000);

test.beforeEach(async ({ page }) => {
    await page.goto(`${APP_BASE}/prism-app.html?example=tsunami-world`);
    await page.waitForFunction(
        () => typeof APP !== 'undefined' && APP.booted === true && !document.querySelector('.prism-splash'),
        null,
        { timeout: 180000 }
    );
    await page.evaluate(async () => {
        const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
        const { placedY, placedR, placementMetres } = await import('./src/utils/placement.js');
        const { lonLatToSphere } = await import('./src/utils/CoordinateTransforms.js');
        const { grownRadius } = await import('./src/layers/grownGlobe.js');
        /** The two Outlines rows' layers (recorded and potential tsunamis) */
        window.outlines = () =>
            projectManager
                .getAllDatasets()
                .filter((d) => d.dataSpec === 'flood-outlines')
                .map((d) => APP.layers.get(d.id))
                .filter(Boolean);
        /**
         * Every outline layer's set placed and shown, nothing under way, and the terrain's tiles all in: both calm
         * for 1.2 s, past the terrain's last notice (its commits rest 300 ms, the lines follow 200 ms later)
         */
        window.placed = async () => {
            let calm = 0;
            for (let i = 0; i < 1500 && calm < 12; i++) {
                await sleep(100);
                const dem = APP.terrainDem();
                const q = dem?._globeQuadtree;
                const cv = dem?._quadtree ? q.coverage() : null;
                const terrain =
                    !cv ||
                    (cv.inFlight === 0 &&
                        cv.queued === 0 &&
                        !q._commitTimer &&
                        !q._pagesDirty &&
                        cv.withData === cv.nodes);
                const all = window.outlines();
                const lines =
                    all.length === 2 &&
                    all.every(
                        (l) =>
                            l._geometry &&
                            l._built === l._want?.id &&
                            !l._job &&
                            !l._pendingBuild &&
                            !l._needRead &&
                            !l._needMove
                    );
                calm = terrain && lines ? calm + 1 : 0;
            }
            return calm >= 12;
        };
        /**
         * Its lines against the one-go placement from the same heights (largest difference, ends not a number), and
         * its heights against the terrain now (a sample)
         */
        window.check = (L) => {
            const pos = L._geometry.attributes.instanceStart.data.array;
            const ll = L._lonLat;
            const first = L._first;
            const h = L._heights;
            const out = new Float32Array(6);
            let worst = 0;
            let nan = 0;
            for (let s = 0; s < first.length; s++) {
                for (const [k, o] of [
                    [first[s], 0],
                    [first[s] + 1, 3],
                ]) {
                    if (L._builtPlanar) {
                        out[o] = ll[2 * k];
                        out[o + 1] = placedY(h[k], L._exag) + 0.00005;
                        out[o + 2] = -ll[2 * k + 1];
                    } else {
                        lonLatToSphere(
                            ll[2 * k],
                            ll[2 * k + 1],
                            grownRadius(placedR(h[k], L._exag) + 0.0003, L._growth),
                            out,
                            o
                        );
                    }
                }
                for (let i = 0; i < 6; i++) {
                    const d = Math.abs(out[i] - pos[s * 6 + i]);
                    if (!(d === d)) nan++;
                    else if (d > worst) worst = d;
                }
            }
            // The height the next read would give (FinestGround's rule, read without changing what it keeps)
            let stale = 0;
            const terrain = L.host.terrain;
            const read = { level: -1 };
            for (let k = 0; k < h.length; k += 97) {
                read.level = -1;
                const now = terrain.elevationAt(ll[2 * k], ll[2 * k + 1], read);
                const kept = L._ground._level[k] === -2 ? NaN : L._ground._metres[k];
                const v = placementMetres(
                    'surface',
                    Number.isFinite(now) && read.level >= L._ground._level[k] ? now : kept
                );
                if (!(Math.abs(v - h[k]) <= 1e-3) && !(Number.isNaN(v) && Number.isNaN(h[k]))) stale++;
            }
            return { segments: first.length, worst, nan, stale };
        };
        /** Each slice's length (ms) from now on */
        window.slices = [];
        for (const L of window.outlines()) {
            const slice = L._slice.bind(L);
            L._slice = (job, deadline) => {
                const t = performance.now();
                const r = slice(job, deadline);
                window.slices.push(performance.now() - t);
                return r;
            };
        }
    });
    expect(await page.evaluate(() => window.placed())).toBe(true);
});

test('a terrain notice only schedules the work; each slice keeps under a frame; the lines end where the one-go placement put them, on the terrain as it is now', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const all = window.outlines();
        const points = all.reduce((n, l) => n + l._heights.length, 0);
        window.slices.length = 0;
        // What a 'tiles' notice runs (followTerrain): the set wanted, the lines read again
        const t = performance.now();
        for (const L of all) {
            L._update();
            L._place();
        }
        const scheduled = performance.now() - t;
        const busy = all.every((l) => !!l._job);
        await window.placed();
        return {
            points,
            scheduled,
            busy,
            slices: window.slices.length,
            longest: Math.max(...window.slices),
            lines: all.map((l) => window.check(l)),
        };
    });
    // C6's two layers: the 645,000 points the freeze came from
    expect(r.points).toBeGreaterThan(600000);
    expect(r.busy).toBe(true);
    expect(r.scheduled).toBeLessThan(20);
    // Many slices, none a long task (50 ms; each stops after 6 ms of work, a chunk past it at most)
    expect(r.slices).toBeGreaterThan(10);
    expect(r.longest).toBeLessThan(50);
    for (const line of r.lines) expect(line).toMatchObject({ worst: 0, nan: 0, stale: 0 });
});

test('the exaggeration moves the lines from the heights read; a new set of tiles shows once all its lines are placed; the globe too', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const out = {};
        /**
         * The lines read again, then checked against the terrain now: the Quadtree may draw a finer level from tiles
         * it holds already (the exaggeration's relief, its rest), told the ground layers by no notice ('nodes')
         */
        const reread = async () => {
            for (const L of window.outlines()) L._place();
            await window.placed();
            return window.outlines().map((l) => window.check(l).stale);
        };
        // The exaggeration: 40 → 80
        APP.setElevationExaggeration(80);
        await window.placed();
        out.exaggeration = window.outlines().map((l) => ({ exag: l._exag.surface, ...window.check(l) }));
        out.exaggerationStale = await reread();
        // A narrower view: the outlines' tiles at a finer level, shown once placed (the old ones until then)
        const before = window.outlines().map((l) => l._built);
        window.slices.length = 0;
        const vm = APP.viewportManager;
        vm.setViewportFromGeo(120, 160, 25, 45);
        vm.recreateTexture?.();
        vm.onViewportChanged?.();
        // While a new set is being placed, the old lines stay shown
        let shownMeanwhile = null;
        for (let i = 0; i < 1200 && shownMeanwhile === null; i++) {
            await new Promise((done) => setTimeout(done, 5));
            const placing = window.outlines().filter((l) => l._building);
            if (placing.length) {
                shownMeanwhile = placing.every(
                    (l) => l._meshes?.length === 2 && l._built === before[window.outlines().indexOf(l)]
                );
            }
        }
        await window.placed();
        out.rebuilt = window.outlines().map((l, i) => ({
            changed: l._built !== before[i],
            level: Number(l._want.keys[0].split('/')[0]),
            ...window.check(l),
        }));
        out.shownMeanwhile = shownMeanwhile;
        out.longest = Math.max(...window.slices);
        out.rebuiltStale = await reread();
        // On the globe
        APP.setProjection('spherical');
        await window.placed();
        out.globe = window.outlines().map((l) => ({ planar: l._builtPlanar, ...window.check(l) }));
        out.globeStale = await reread();
        return out;
    });
    // Each set's lines where the one-go placement puts them from their heights, at 80×, on the globe
    for (const line of r.exaggeration) expect(line).toMatchObject({ exag: 80, worst: 0, nan: 0 });
    expect(r.shownMeanwhile).toBe(true);
    for (const line of r.rebuilt) {
        expect(line).toMatchObject({ changed: true, worst: 0, nan: 0 });
        expect(line.level).toBeGreaterThan(3);
    }
    expect(r.longest).toBeLessThan(50);
    for (const line of r.globe) expect(line).toMatchObject({ planar: false, worst: 0, nan: 0 });
    // Read again, on the terrain as it is now
    expect([...r.exaggerationStale, ...r.rebuiltStale, ...r.globeStale]).toEqual([0, 0, 0, 0, 0, 0]);
});
