/**
 * ShaderWarmup.js - The scene's materials not drawn yet, compiled while the page rests (Kaveh 2026-11-22, "Fix the
 * four new issues"). A material is compiled the first time it is drawn, and the page stops until the driver is done:
 * the full page's first switch to the globe stood 1.66 s on four of them (UU-P07's spherical raymarcher, the geology's
 * globe lines, points and dots), its flight done at 1.87 s instead of 0.4. The globe's layers, the hidden ones and
 * those a layer adds later sit in the scene before they show: compiled ahead in the background (as Three's
 * compileAsync: the driver compiles them in parallel, KHR_parallel_shader_compile, without the page waiting), the
 * switch flies at once. A context restored after a loss starts the count again.
 *
 * @license MIT
 */
import { createLogger } from '../utils/Logger.js';

const log = createLogger('ShaderWarmup');

/** How often the scene is looked over for materials without a program (ms) */
export const WARMUP_CHECK_MS = 2000;
/** How long the page rests first, no input (ms) */
export const WARMUP_REST_MS = 500;
/** How often the programs being compiled are asked whether they are ready (ms; as Three's compileAsync) */
const READY_CHECK_MS = 10;

/**
 * The scene's materials compiled without the page waiting, as Three's compileAsync, but robust to what happens
 * meanwhile (Kaveh 2026-11-26, "Fix it now"): a material disposed while its program compiles (a project closed, an
 * example opened) is dropped, where Three's check read its program and threw ('reading isReady', uncaught: the warmup
 * then never ran again); a context lost meanwhile ends the wait (its programs never report ready).
 * @returns {Promise<boolean>} Whether every program is ready (false: the context was lost)
 */
function compileInBackground(renderer, scene, camera) {
    return new Promise((resolve, reject) => {
        const gl = renderer.getContext();
        const props = renderer.properties;
        const waiting = renderer.compile(scene, camera);
        const check = () => {
            try {
                if (gl.isContextLost()) return resolve(false);
                for (const material of waiting) {
                    const program = props.has(material) ? props.get(material).currentProgram : null;
                    if (!program || program.isReady()) waiting.delete(material);
                }
                if (waiting.size) setTimeout(check, READY_CHECK_MS);
                else resolve(true);
            } catch (err) {
                reject(err);
            }
        };
        setTimeout(check, READY_CHECK_MS);
    });
}

/**
 * @param {Object} app - renderer, scene, camera
 * @returns {{tick: (now: number, restingFor: number) => void, pending: () => number, run: () => Promise<number>}}
 *   tick every frame the page does not animate; pending: the materials without a program; run: compile them now
 */
export function createShaderWarmup(app) {
    let lastCheck = -Infinity;
    let running = null;
    // Materials seen with a program: not looked at again (a restored context forgets them all)
    let compiled = new WeakSet();
    const canvas = app.renderer?.domElement;
    canvas?.addEventListener?.('webglcontextrestored', () => {
        compiled = new WeakSet();
    });

    /** @returns {number} The scene's drawable materials without a program yet (the kinds Three compiles) */
    function pending() {
        const props = app.renderer?.properties;
        if (!props || !app.scene) return 0;
        let count = 0;
        app.scene.traverse((object) => {
            if (!(object.isMesh || object.isPoints || object.isLine || object.isSprite)) return;
            const list = Array.isArray(object.material) ? object.material : [object.material];
            for (const material of list) {
                if (!material || compiled.has(material)) continue;
                if (props.get(material).currentProgram) compiled.add(material);
                else count++;
            }
        });
        return count;
    }

    /** @returns {Promise<number>} The materials that waited, compiled in the background (0: none, or the context lost) */
    function run() {
        if (running) return running;
        const renderer = app.renderer;
        if (!renderer || !app.scene || !app.camera || renderer.getContext().isContextLost()) return Promise.resolve(0);
        const count = pending();
        if (!count) return Promise.resolve(0);
        const start = performance.now();
        running = compileInBackground(renderer, app.scene, app.camera)
            .then((ready) => {
                if (!ready) return 0;
                log.info(`${count} materials compiled ahead (${Math.round(performance.now() - start)} ms)`);
                return count;
            })
            .catch((err) => {
                log.warn(`Materials not compiled ahead: ${err?.message || err}`);
                return 0;
            })
            .finally(() => {
                running = null;
            });
        return running;
    }

    return {
        pending,
        run,
        /**
         * Every frame the page does not animate: now and then, once it rests, the materials without a program
         * @param {number} now - performance.now()
         * @param {number} restingFor - ms since the last input
         */
        tick(now, restingFor) {
            if (running || now - lastCheck < WARMUP_CHECK_MS || restingFor < WARMUP_REST_MS) return;
            lastCheck = now;
            run();
        },
    };
}
