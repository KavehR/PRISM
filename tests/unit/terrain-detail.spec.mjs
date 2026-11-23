/**
 * The terrain quadtrees' detail from the frames' pace (src/app/TerrainDetail.js; Kaveh 2026-11-23, "how much the
 * Quadtree may fetch and draw for online visitors ?", "Adapt to the GPU"): slow frames take it a step down at a time,
 * no faster than STEP_DOWN_MS, down to a quarter of the samples a pixel; quick ones a step up, no faster than
 * STEP_UP_MS; a step up found slow soon after holds it down for HOLD_MS. The GPU's time where the browser has a timer
 * query, else the time between frames drawn back to back while the camera moves (pauses and a still camera not
 * counted); only while a quadtree draws; under automation only when asked. The DEM engine tells its renderers the
 * detail and the camera's landing ("No tiles while flying"), and whether one draws its quadtree.
 */
/* global D */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__terrain-detail-harness.html`;
const IMPORTS = importsFor('../../');

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.goto(HARNESS_URL);
    // In the page (window.D): a stand-in app, frames run at a pace, the steps taken
    await page.evaluate(async () => {
        const mod = await import('../../src/app/TerrainDetail.js');
        window.D = {
            mod,
            /** An app whose engine draws a quadtree, its monitor with a GPU timer (gpu: null for none) */
            make(gpu = 5, adapt = true) {
                const engine = {
                    quadtree: true,
                    flying: false,
                    steps: [],
                    setDetail(share) {
                        this.steps.push(share);
                    },
                    setFlying(flying) {
                        this.flying = flying;
                    },
                    drawsQuadtree() {
                        return this.quadtree;
                    },
                };
                const monitor = { gpuTimerSupported: gpu !== null, gpuTime: gpu ?? 0 };
                const camera = { matrixWorld: { elements: new Array(16).fill(0) } };
                const app = { demEngine: engine, perfMonitor: monitor, camera };
                return { app, engine, monitor, camera, detail: mod.createTerrainDetail(app, { adapt }) };
            },
            /**
             * Frames from `from` to `to` ms, `every` apart: the GPU time each (else none), the camera moved each
             * (else still); the steps taken, with when
             */
            run(s, from, to, every, { gpu = null, moving = false } = {}) {
                const taken = [];
                for (let t = from; t < to; t += every) {
                    if (gpu !== null) s.monitor.gpuTime = gpu;
                    if (moving) s.camera.matrixWorld.elements[12] += 0.001;
                    const before = s.detail.step;
                    s.detail.tick(t, true);
                    if (s.detail.step !== before) taken.push({ t, step: s.detail.step });
                }
                return taken;
            },
        };
    });
});

test('slow GPU frames: a step down at a time, at most every STEP_DOWN_MS, to a quarter; quick ones a step up, at most every STEP_UP_MS, back to all', async ({
    page,
}) => {
    const r = await page.evaluate(() => {
        const { mod } = D;
        const s = D.make();
        const down = D.run(s, 0, 10000, 16, { gpu: mod.SLOW_GPU_MS + 15 });
        const shares = [...s.engine.steps];
        const up = D.run(s, 10000, 40000, 16, { gpu: mod.FAST_GPU_MS - 5 });
        // Between the two thresholds: no step either way
        const between = D.run(s, 40000, 50000, 16, { gpu: (mod.SLOW_GPU_MS + mod.FAST_GPU_MS) / 2 });
        return {
            steps: mod.DETAIL_STEPS,
            down,
            shares,
            up,
            after: s.engine.steps.slice(shares.length),
            between,
            final: { step: s.detail.step, share: s.detail.share },
            constants: { STEP_DOWN_MS: mod.STEP_DOWN_MS, STEP_UP_MS: mod.STEP_UP_MS, SAMPLES: mod.SAMPLES },
        };
    });
    expect(r.steps).toEqual([1, Math.SQRT1_2, 0.5, Math.SQRT1_2 / 2, 0.25]);
    // Down to the floor, a step at a time, the first once a judgement's samples are in (one a 100 ms)
    expect(r.down.map((d) => d.step)).toEqual([1, 2, 3, 4]);
    expect(r.shares).toEqual(r.steps.slice(1));
    expect(r.down[0].t).toBeGreaterThanOrEqual((r.constants.SAMPLES - 1) * 100);
    for (let i = 1; i < r.down.length; i++) {
        expect(r.down[i].t - r.down[i - 1].t).toBeGreaterThanOrEqual(r.constants.STEP_DOWN_MS);
    }
    // Back up a step at a time, each at least STEP_UP_MS after the step before
    expect(r.up.map((d) => d.step)).toEqual([3, 2, 1, 0]);
    expect(r.after).toEqual([...r.steps.slice(0, 4)].reverse());
    expect(r.up[0].t - r.down[3].t).toBeGreaterThanOrEqual(r.constants.STEP_UP_MS);
    for (let i = 1; i < r.up.length; i++) {
        expect(r.up[i].t - r.up[i - 1].t).toBeGreaterThanOrEqual(r.constants.STEP_UP_MS);
    }
    expect(r.between).toEqual([]);
    expect(r.final).toEqual({ step: 0, share: 1 });
});

test('a step up found slow soon after: down again and held there for HOLD_MS, then up again', async ({ page }) => {
    const r = await page.evaluate(() => {
        const { mod } = D;
        const s = D.make();
        const slow = mod.SLOW_GPU_MS + 15;
        const quick = mod.FAST_GPU_MS - 5;
        let t = 0;
        const frame = (gpu) => {
            s.monitor.gpuTime = gpu;
            s.detail.tick(t, true);
            t += 16;
        };
        while (t < 3000) frame(slow);
        const lowered = s.detail.step;
        // Quick: a step up
        while (s.detail.step === lowered && t < 30000) frame(quick);
        const upAt = t - 16;
        const upTo = s.detail.step;
        // Slow again at once: down
        while (s.detail.step === upTo && t < upAt + 5000) frame(slow);
        const againAt = t - 16;
        const againTo = s.detail.step;
        // Quick frames: held there until HOLD_MS has passed, then up
        while (t < againAt + mod.HOLD_MS - 100) frame(quick);
        const heldStep = s.detail.step;
        while (s.detail.step === heldStep && t < againAt + mod.HOLD_MS + 10000) frame(quick);
        return {
            lowered,
            upTo,
            again: againAt - upAt,
            againTo,
            heldStep,
            freed: t - 16 - againAt,
            freedTo: s.detail.step,
            hold: mod.HOLD_MS,
            stepUp: mod.STEP_UP_MS,
        };
    });
    expect(r.lowered).toBeGreaterThanOrEqual(1);
    expect(r.upTo).toBe(r.lowered - 1);
    // Found slow within STEP_UP_MS of the step up: down again, held
    expect(r.again).toBeLessThan(r.stepUp);
    expect(r.againTo).toBe(r.upTo + 1);
    expect(r.heldStep).toBe(r.againTo);
    expect(r.freed).toBeGreaterThanOrEqual(r.hold);
    expect(r.freedTo).toBe(r.againTo - 1);
});

test('without a GPU timer: the time between frames drawn back to back, only while the camera moves; pauses not counted', async ({
    page,
}) => {
    const r = await page.evaluate(() => {
        const { mod } = D;
        const slowGap = mod.SLOW_FRAME_MS + 12;
        // The camera still: slow frames tell nothing
        const still = D.make(null);
        const stillSteps = D.run(still, 0, 5000, slowGap);
        // Pauses (a page resting, hidden) are not the frames' pace
        const paused = D.make(null);
        const pausedSteps = D.run(paused, 0, 20000, 500, { moving: true });
        // Moving, frames 40 ms apart: a step down; then 10 ms apart: back up
        const moving = D.make(null);
        const down = D.run(moving, 0, 2000, slowGap, { moving: true });
        const up = D.run(moving, 2000, 12000, 10, { moving: true });
        return { stillSteps, pausedSteps, down, up, final: moving.detail.step };
    });
    expect(r.stillSteps).toEqual([]);
    expect(r.pausedSteps).toEqual([]);
    expect(r.down.length).toBeGreaterThanOrEqual(1);
    expect(r.up.length).toBe(r.down.length);
    expect(r.final).toBe(0);
});

test('only while a quadtree draws; under automation only when asked, off again at once; the camera flying told the engine', async ({
    page,
}) => {
    const r = await page.evaluate(() => {
        const { mod } = D;
        const slow = mod.SLOW_GPU_MS + 15;
        const none = D.make();
        none.engine.quadtree = false;
        const noQuadtree = D.run(none, 0, 5000, 16, { gpu: slow });
        // Created under automation (navigator.webdriver) without the option: it does not adapt
        const auto = D.make();
        const plain = mod.createTerrainDetail(auto.app);
        const defaultAdapt = plain.adapt;
        auto.detail = plain;
        const unasked = D.run(auto, 0, 5000, 16, { gpu: slow });
        plain.adapt = true;
        const asked = D.run(auto, 5000, 8000, 16, { gpu: slow });
        const lowered = plain.share;
        plain.adapt = false;
        const off = { step: plain.step, share: plain.share, last: auto.engine.steps.at(-1) };
        // The camera's flights
        const flights = [];
        auto.engine.setFlying = (flying) => flights.push(flying);
        plain.fly(true);
        plain.fly(false);
        return {
            webdriver: navigator.webdriver,
            noQuadtree,
            defaultAdapt,
            unasked,
            asked: asked.length,
            lowered,
            off,
            flights,
        };
    });
    expect(r.noQuadtree).toEqual([]);
    expect(r.webdriver).toBe(true);
    expect(r.defaultAdapt).toBe(false);
    expect(r.unasked).toEqual([]);
    expect(r.asked).toBeGreaterThanOrEqual(1);
    expect(r.lowered).toBeLessThan(1);
    expect(r.off).toEqual({ step: 0, share: 1, last: 1 });
    expect(r.flights).toEqual([true, false]);
});

test("the DEM engine: its detail and the camera's landing told every renderer, once each change; whether one draws its quadtree", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { DEMEngine } = await import('../../src/rendering/renderers/DEMEngine.js');
        const engine = new DEMEngine();
        const heard = [];
        const user = (name, shown) => ({
            detailChanged: () => heard.push(`${name} detail ${engine.detail}`),
            flightEnded: () => heard.push(`${name} landed`),
            quadtreeShown: () => shown,
        });
        const a = user('a', false);
        const b = user('b', true);
        // (acquire would start its workers: the renderers' set itself)
        engine._users.add(a);
        engine._users.add(b);
        const out = { start: { detail: engine.detail, flying: engine.flying } };
        engine.setDetail(0.5);
        engine.setDetail(0.5);
        engine.setDetail(0);
        engine.setDetail(2);
        out.detail = engine.detail;
        engine.setFlying(true);
        engine.setFlying(true);
        out.flying = engine.flying;
        engine.setFlying(false);
        engine.setFlying(false);
        out.heard = heard;
        out.draws = engine.drawsQuadtree();
        engine._users.delete(b);
        out.drawsWithout = engine.drawsQuadtree();
        return out;
    });
    expect(r.start).toEqual({ detail: 1, flying: false });
    expect(r.detail).toBe(1);
    expect(r.flying).toBe(true);
    expect(r.heard).toEqual(['a detail 0.5', 'b detail 0.5', 'a detail 1', 'b detail 1', 'a landed', 'b landed']);
    expect(r.draws).toBe(true);
    expect(r.drawsWithout).toBe(false);
});
