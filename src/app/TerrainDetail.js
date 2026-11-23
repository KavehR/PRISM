/**
 * TerrainDetail.js - How much the terrain's quadtrees may draw, from how fast the frames come, and the camera's
 * flights told to them (Kaveh 2026-11-23, "how much the Quadtree may fetch and draw for online visitors ?"). On his
 * RTX 5080 its heaviest views took 6.6 ms a frame (9.4 on a screen of twice the density), the old structures under
 * 1.2; built-in laptop graphics, some 10 to 20 times slower, would show tilted close views at 5 to 15 frames a second.
 *
 * "Adapt to the GPU": while the frames run slow the quadtrees take a step fewer samples a pixel (each step halves
 * their triangles, and their tiles about as much), down to a quarter of them; once the frames come quick again, a step
 * more, up to all. Slow: the frames' GPU time past SLOW_GPU_MS (the Performance Monitor's timer query, where the
 * browser has one), else, while the camera moves, the time between frames drawn back to back past SLOW_FRAME_MS. A
 * step up found slow soon after keeps the detail down for HOLD_MS (no back and forth). His views stay under both.
 * Under automation (navigator.webdriver: the tests, on a graphics card or on the CPU's SwiftShader) it adapts only when
 * asked (`adapt`), so the tests see each view's own rule on any machine.
 *
 * "No tiles while flying": the DEM engine told whether the camera flies (an animated move), its quadtrees asking for no
 * tiles meanwhile.
 *
 * @license MIT
 */
import { createLogger } from '../utils/Logger.js';

const log = createLogger('TerrainDetail');

/** The share of the quadtrees' samples a pixel at each step: each step halves their triangles */
export const DETAIL_STEPS = Object.freeze([1, Math.SQRT1_2, 0.5, Math.SQRT1_2 / 2, 0.25]);
/** A frame's GPU time (ms) over which the detail goes a step down, and under which a step up */
export const SLOW_GPU_MS = 25;
export const FAST_GPU_MS = 10;
/** Without a GPU timer: the time between two frames drawn back to back while the camera moves (ms) */
export const SLOW_FRAME_MS = 28;
export const FAST_FRAME_MS = 19;
/** Frames further apart: a pause (the page resting or hidden), not their pace */
const PAUSE_MS = 400;
/** The samples a judgement takes (their median): a GPU time each GPU_SAMPLE_MS (the monitor's), else each frame's */
export const SAMPLES = 12;
const GPU_SAMPLE_MS = 100;
/** Time between two steps down, and from any step to one up (ms) */
export const STEP_DOWN_MS = 1000;
export const STEP_UP_MS = 4000;
/** A step up found slow within STEP_UP_MS: no step up again for this long (ms) */
export const HOLD_MS = 60000;

/**
 * @param {Object} app - demEngine (made by the first DEM), perfMonitor (its GPU timer), camera
 * @param {{adapt?: boolean}} [options] - Whether it adapts (default: not under automation)
 * @returns {{fly: (flying: boolean) => void, tick: (now: number, rendered: boolean) => void, step: number,
 *   share: number, adapt: boolean}} fly before the camera is handed to the layers each frame; tick after each frame;
 *   the step and its share of the samples a pixel; adapt: whether the frames set it (off: all of them)
 */
export function createTerrainDetail(app, options = {}) {
    let adapt = options.adapt ?? !globalThis.navigator?.webdriver;
    let step = 0;
    let samples = [];
    let lastStep = -Infinity;
    let lastUp = -Infinity;
    let holdUntil = -Infinity;
    let lastFrame = null; // the frame drawn before (null: the one before was not drawn)
    let lastSample = -Infinity;
    let movedBefore = false;
    const camera = new Float64Array(16);

    /** @returns {boolean} Whether the camera drawn with moved since the frame before */
    function cameraMoved() {
        const e = app.camera?.matrixWorld?.elements;
        if (!e) return false;
        let moved = false;
        for (let i = 0; i < 16; i++) {
            if (camera[i] === e[i]) continue;
            camera[i] = e[i];
            moved = true;
        }
        return moved;
    }

    function set(next, now) {
        step = next;
        lastStep = now;
        samples = [];
        app.demEngine?.setDetail(DETAIL_STEPS[step]);
        log.info(`Terrain detail: ${DETAIL_STEPS[step].toFixed(2)} of its samples a pixel (step ${step})`);
    }

    /** @returns {{value: number, slow: number, fast: number}|null} One sample of the frames' pace, if one is due */
    function sample(now, before, moving) {
        const monitor = app.perfMonitor;
        if (monitor?.gpuTimerSupported) {
            if (now - lastSample < GPU_SAMPLE_MS || !(monitor.gpuTime > 0)) return null;
            lastSample = now;
            return { value: monitor.gpuTime, slow: SLOW_GPU_MS, fast: FAST_GPU_MS };
        }
        if (before == null || !moving || now - before > PAUSE_MS) return null;
        return { value: now - before, slow: SLOW_FRAME_MS, fast: FAST_FRAME_MS };
    }

    return {
        /**
         * Whether the camera flies (the page's animated move): told the DEM engine before the camera is handed to the
         * layers, so a flight's first pose asks for no tile
         * @param {boolean} flying
         */
        fly(flying) {
            app.demEngine?.setFlying(flying);
        },
        /**
         * After each frame: the frames' pace sampled while a quadtree draws, the detail a step down or up
         * @param {number} now - performance.now()
         * @param {boolean} rendered - The frame was drawn
         */
        tick(now, rendered) {
            const before = lastFrame;
            lastFrame = rendered ? now : null;
            const engine = app.demEngine;
            if (!rendered || !engine || !adapt) return;
            const movedNow = cameraMoved();
            const moving = movedNow || movedBefore;
            movedBefore = movedNow;
            // Only the frames a quadtree draws in tell its detail
            if (!engine.drawsQuadtree()) {
                samples = [];
                return;
            }
            const s = sample(now, before, moving);
            if (!s) return;
            samples.push(s.value);
            if (samples.length > SAMPLES) samples.shift();
            if (samples.length < SAMPLES) return;
            const median = [...samples].sort((a, b) => a - b)[SAMPLES >> 1];
            if (median > s.slow && step < DETAIL_STEPS.length - 1 && now - lastStep >= STEP_DOWN_MS) {
                if (now - lastUp < STEP_UP_MS) holdUntil = now + HOLD_MS;
                set(step + 1, now);
            } else if (median < s.fast && step > 0 && now - lastStep >= STEP_UP_MS && now >= holdUntil) {
                lastUp = now;
                set(step - 1, now);
            }
        },
        get step() {
            return step;
        },
        get share() {
            return DETAIL_STEPS[step];
        },
        get adapt() {
            return adapt;
        },
        /** On: the frames set the detail; off: all of it, at once */
        set adapt(on) {
            adapt = !!on;
            samples = [];
            if (!adapt && step !== 0) set(0, performance.now());
        },
    };
}
