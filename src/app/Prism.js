/**
 * Prism.js - The shared boot. PRISM.boot(manifest, page) gives the app its
 * dataset layers (LayerList on the app's host, Host.js) and the bundle
 * loader, loads the bundles the manifest lists in boot phases, applies the
 * manifest's view and selection, and runs the render loop. The loop renders
 * while the user is active, while something animates and for the frames a
 * layer requests, and idles otherwise. The page brings its own start-up
 * parts (`steps`, each run at its place) and per-frame parts (`frame`).
 */
import { LayerList } from '../layers/LayerList.js';
import { PrismDialog } from '../ui/components/PrismDialog.js';
import { createLogger } from '../utils/Logger.js';
import { bundledDataset } from './BundledData.js';
import { Bundles, readBootMode } from './Bundles.js';
import { createHost } from './Host.js';

const log = createLogger('PRISM');

const IDLE_TIMEOUT = 3000; // ms after the last input before the loop goes idle

/**
 * Boot phases by what a dataset is: coastlines with the scene, DEMs early
 * with their tiles held until the list is done, tracks before the page's
 * project listeners, the rest after them in the list's order.
 */
const BOOT_PHASES = { coastlines: 'scene', dem: 'terrain', tracks: 'tracks' };
const bootPhase = (entry) => BOOT_PHASES[entry.type] ?? 'rest';

export const PRISM = Object.freeze({ boot });

/**
 * @param {string|Object} manifest - A boot mode of data/autoload.json, by
 *   name or as read: {bundles: string[], view?, select?}
 * @param {Object} page
 * @param {Object} page.app - The app state (scene, camera, renderer,
 *   controls, labelRenderer, viewportManager, projectManager, loading, …);
 *   the boot adds layers, bundles, requestRender and startRenderLoop
 * @param {Function} [page.progress] - (percent, text) of the start-up
 * @param {Object} [page.steps] - The page's start-up parts, awaited in turn:
 *   begin (before any data), scene (the scene's datasets in), terrain (DEMs
 *   added, their tiles held), tracks (tracks in), running (render loop
 *   started), loaded (every bundle in, view applied, DEMs shown), ready
 *   (selection made)
 * @param {Object} [page.effects] - Bundle key → {after(datasets)}: what
 *   loading that bundle also does
 * @param {boolean} [page.selects] - The page selects itself (an example run)
 * @param {Object} [page.frame] - Per-frame parts: input(now) first in every
 *   frame; busy() true while the page animates (render); draw(now) in a
 *   rendered frame before the scene renders; after(now) last in every frame
 * @param {Function} [page.failed] - (error): the start-up failed
 * @returns {Promise<Object>} The app
 */
async function boot(manifest, page) {
    const app = page.app;
    const steps = page.steps ?? {};
    const progress = page.progress ?? (() => {});

    // Dataset layers (src/layers): one per dataset whose type registers createLayer
    app.layers = new LayerList(createHost(app));
    // The data shipped with PRISM (data/bundles/<key>.json): one loader
    app.bundles = new Bundles({
        projectManager: app.projectManager,
        layers: app.layers,
        loading: app.loading,
        failed: (bundle) =>
            PrismDialog.show({
                title: 'Data Not Loaded',
                message: `${bundle.label} could not be loaded.`,
                buttons: [
                    { label: 'Retry', value: true, primary: true },
                    { label: 'Skip', value: false },
                ],
            }),
        after: (key, datasets) => page.effects?.[key]?.after?.(datasets),
    });
    renderLoop(app, page.frame ?? {});

    try {
        await steps.begin?.();
        // The manifest's bundles (read first), view and selection
        const mode = await readBoot(app, manifest);
        const list = mode.bundles;

        progress(70, 'Loading coastlines...');
        await load(app, list, 'scene');
        await steps.scene?.();

        // The DEMs now, their layers held hidden: their tiles once the list
        // is in (earlier they would race the boot)
        const heldDems = load(app, list, 'terrain', { hold: true });
        await steps.terrain?.();

        if (await has(app, list, 'tracks')) {
            progress(99, 'Loading tracking data...');
            await load(app, list, 'tracks');
        }
        await steps.tracks?.();

        app.startRenderLoop();
        await steps.running?.();
        log.info('PRISM Application initialized');

        // The rest of the list, in its order, then the manifest's view
        // before the held tiles are fetched
        await load(app, list, 'rest');
        if (mode.view) applyView(app, mode.view);
        for (const ds of await heldDems) app.layers.setVisible(ds.id, ds.visualization.visible);
        await steps.loaded?.();

        if (!page.selects) selectBundled(app, mode.select);
        await steps.ready?.();
    } catch (error) {
        log.error('Initialization failed:', error);
        page.failed?.(error);
    }
    return app;
}

/**
 * A boot mode: the bundles it lists, each read (those that cannot be are
 * left out), its view and selection. Nothing when the boot manifest cannot
 * be read.
 */
async function readBoot(app, manifest) {
    let boot = typeof manifest === 'object' && manifest ? manifest : {};
    if (typeof manifest === 'string') {
        try {
            boot = await readBootMode(manifest);
        } catch (e) {
            log.warn('Boot list not read:', e.message);
        }
    }
    const list = boot.bundles || [];
    const read = await Promise.allSettled(list.map((key) => app.bundles.read(key)));
    read.forEach((r, i) => r.status === 'rejected' && log.warn(`Bundle ${list[i]}: ${r.reason?.message}`));
    return { ...boot, bundles: list.filter((_, i) => read[i].status === 'fulfilled') };
}

/** Load one boot phase of the listed bundles. @returns {Promise<Object[]>} The datasets added */
async function load(app, list, phase, options = {}) {
    const added = [];
    const only = (entry) => bootPhase(entry) === phase;
    for (const key of list) added.push(...(await app.bundles.load(key, { ...options, only })));
    return added;
}

/** Whether the listed bundles hold datasets of that boot phase. */
async function has(app, list, phase) {
    for (const key of list) if ((await app.bundles.read(key)).entries.some((e) => bootPhase(e) === phase)) return true;
    return false;
}

/**
 * A view in the saved-project format (project files, boot and example
 * manifests): camera, projection, exaggeration and data viewport, each
 * when given; the viewport comes back cell for cell.
 * @param {Object} app
 * @param {Object} view
 */
export function applyView(app, view) {
    if (view.camera) {
        const pos = view.camera.position;
        const tgt = view.camera.target;
        const up = view.camera.up;
        if (Array.isArray(pos) && pos.length === 3 && app.camera) {
            app.camera.position.set(pos[0], pos[1], pos[2]);
        }
        if (Array.isArray(tgt) && tgt.length === 3 && app.controls) {
            app.controls.target.set(tgt[0], tgt[1], tgt[2]);
        }
        if (Array.isArray(up) && up.length === 3 && app.camera) {
            app.camera.up.set(up[0], up[1], up[2]);
        }
        if (app.camera) app.camera.lookAt(app.controls.target);
        if (app.controls) app.controls.update();
    }
    // Projection through the control panel dropdown (the full switch cascade)
    if (view.currentProjection && view.currentProjection !== app.currentProjection) {
        const label = view.currentProjection === 'spherical' ? 'Spherical' : 'Planar';
        if (app.controlPanel) app.controlPanel.setValue('Projection', label);
    }
    if (view.elevationExaggerationSurface != null) app.setSurfaceExaggeration(view.elevationExaggerationSurface);
    if (view.elevationExaggerationDepth != null) app.setDepthExaggeration(view.elevationExaggerationDepth);
    // Data viewport (pan/zoom from arrow keys and +/-)
    if (view.viewport) {
        const vp = view.viewport;
        app.viewportManager.setViewportToRange(vp.lonMin, vp.lonMax, vp.latMin, vp.latMax);
        app.viewportManager.recreateTexture();
    }
}

/**
 * Select the bundled dataset of that key (BundledData), if it is in the project.
 * @param {Object} app
 * @param {string} [key]
 */
export function selectBundled(app, key) {
    const ds = key ? bundledDataset(app.projectManager, key) : null;
    if (ds) app.projectManager.setActiveDataset(ds.id);
}

/**
 * The render loop: renders while the user is active (mouse, keys, touch,
 * resize), while the page animates or the timeline plays, and for the
 * frames app.requestRender(n) asks (async completions after input stops);
 * idle, it skips rendering and the GPU rests.
 */
function renderLoop(app, frame) {
    let lastActivity = performance.now();
    let budget = 0; // frames requested

    const active = () => {
        lastActivity = performance.now();
    };
    for (const type of ['mousemove', 'mousedown', 'keydown', 'wheel', 'touchstart']) {
        document.addEventListener(type, active, { passive: true });
    }
    window.addEventListener('resize', active, { passive: true });

    /** Request N rendered frames for async events (data load, worker). */
    app.requestRender = (frames) => {
        budget = Math.max(budget, frames ?? 2);
    };

    function animate() {
        if (!app.running) return;
        requestAnimationFrame(animate);
        app.perfMonitor?.begin();
        const now = performance.now();

        frame.input?.(now);
        const render =
            now - lastActivity < IDLE_TIMEOUT || budget > 0 || !!frame.busy?.() || app.timelineAnimator?.isPlaying;
        if (render) {
            if (budget > 0) budget--;
            // Per-frame layer work (screen-space arrows, particle and smoke flow)
            app.layers.tick();
            frame.draw?.(now);
            if (app.perfMonitor) {
                app.perfMonitor.beginRender();
                app.perfMonitor.beginGpuTimer();
            }
            app.renderer.render(app.scene, app.camera);
            if (app.perfMonitor) {
                app.perfMonitor.endGpuTimer();
                app.perfMonitor.endRender();
            }
            app.labelRenderer?.render(app.scene, app.camera);
            // FPS counts only rendered frames
            app.frameCount++;
        }
        frame.after?.(now);
        app.perfMonitor?.end();
    }

    app.startRenderLoop = () => {
        app.running = true;
        app.lastFpsUpdate = performance.now();
        lastActivity = performance.now(); // ensure first frames render
        animate();
        log.info('Render loop started');
    };
}
