/**
 * Prism.js - The shared boot. PRISM.boot(manifest, page) gives the app its
 * dataset layers (LayerList on the app's host, Host.js) and the bundle
 * loader, loads the bundles the manifest (Manifest.js) lists and its own
 * entries in boot phases, applies the manifest's view and selection, and
 * runs the render loop. The loop renders while the user is active, while
 * something animates and for the frames a layer requests, and idles
 * otherwise. The page brings its own start-up parts (`steps`, each run at
 * its place) and per-frame parts (`frame`).
 */
import { LayerList } from '../layers/LayerList.js';
import { createBridgeForDataset } from '../ui/bridges/ControlBridges.js';
import { PrismDialog } from '../ui/components/PrismDialog.js';
import { createLogger } from '../utils/Logger.js';
import { BUNDLED, bundledDataset } from './BundledData.js';
import { Bundles } from './Bundles.js';
import { createHost } from './Host.js';
import { readManifest } from './Manifest.js';
import { completeProfile, NEUTRAL_PROFILE, spinoffTitle } from './profile.js';
import { createShaderWarmup } from './ShaderWarmup.js';
import { createTerrainDetail } from './TerrainDetail.js';
import { loadVersion, versionLine } from './version.js';
import { projectHistory } from '../history/ProjectHistory.js';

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
 * @param {string|Object} manifest - What to boot (Manifest.js readManifest):
 *   a boot mode's name, '#id' of a JSON script element, a manifest file's
 *   URL, or the manifest: {bundles?, entries?, view?, select?, profile?, spinoff?}
 * @param {Object} page
 * @param {Object} page.app - The app state (scene, camera, renderer,
 *   controls, labelRenderer, viewportManager, projectManager, loading, …);
 *   the boot adds layers, bundles, manifest (as read), requestRender and
 *   startRenderLoop, and the manifest's profile when it names one (every
 *   field); a spin-off's tab shows its title; `booted` once start-up is
 *   over (its selection made, the page's ready step run)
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
    // The start is no step of the project's history (an example it runs neither); each step keeps the view of its
    // moment (a tutorial flies the camera there: src/tutorial/)
    const recording = projectHistory.hold();
    projectHistory.setView(() => captureView(app));

    // Dataset layers (src/layers): one per dataset whose type registers createLayer
    app.layers = new LayerList(createHost(app));
    // The data shipped with PRISM (data/bundles/<key>.json) and the datasets
    // a project or manifest holds itself: one loader
    const retry = (message) =>
        PrismDialog.show({
            title: 'Data Not Loaded',
            message,
            buttons: [
                { label: 'Retry', value: true, primary: true },
                { label: 'Skip', value: false },
            ],
        });
    app.bundles = new Bundles({
        projectManager: app.projectManager,
        layers: app.layers,
        loading: app.loading,
        failed: (bundle) => retry(`${bundle.label} could not be loaded.`),
        notLoaded: (label, entries, total) =>
            retry(`${notLoadedText(entries, total)} of ${label} could not be loaded.`),
        bridgeFor: (dataset) => createBridgeForDataset(app, dataset),
        after: (key, datasets) => page.effects?.[key]?.after?.(datasets),
    });
    renderLoop(app, page.frame ?? {});

    try {
        await steps.begin?.();
        // The manifest's bundles (read first), its own entries, view and selection; the code's version
        const [mode] = await Promise.all([readBoot(app, manifest), loadVersion()]);
        // The version in the page's console (the logger may show warnings only)
        console.info(`PRISM ${versionLine()}`);
        app.manifest = mode;
        // The manifest's profile signs the page (every field); a spin-off's tab shows its title
        if (mode.profile) app.profile = completeProfile(mode.profile);
        if (mode.spinoff) document.title = spinoffTitle(app.profile ?? NEUTRAL_PROFILE, mode.spinoff.about);
        // The manifest's entries that do not load, named once the list is in
        const lost = [];

        progress(70, 'Loading coastlines...');
        await load(app, mode, 'scene', lost);
        await steps.scene?.();

        // The DEMs now, their layers held hidden: their tiles once the list
        // is in (earlier they would race the boot)
        const heldDems = load(app, mode, 'terrain', lost, { hold: true });
        await steps.terrain?.();

        if (await has(app, mode, 'tracks')) {
            progress(99, 'Loading tracking data...');
            await load(app, mode, 'tracks', lost);
        }
        await steps.tracks?.();

        app.startRenderLoop();
        await steps.running?.();
        log.info('PRISM Application initialized');

        // The rest of the list, in its order, then the manifest's view
        // before the held tiles are fetched
        await load(app, mode, 'rest', lost);
        if (mode.view) applyView(app, mode.view);
        for (const ds of await heldDems) app.layers.setVisible(ds.id, ds.visualization.visible);
        app.bundles.askAgain(mode.label, lost, mode.entries.length);
        await steps.loaded?.();

        if (!page.selects) select(app, mode.select);
        await steps.ready?.();
        app.booted = true;
    } catch (error) {
        log.error('Initialization failed:', error);
        page.failed?.(error);
    } finally {
        recording();
    }
    return app;
}

/**
 * The manifest, its bundles each read (those that cannot be are left out).
 * An empty one when the manifest cannot be read.
 */
async function readBoot(app, manifest) {
    let boot;
    try {
        boot = await readManifest(manifest);
    } catch (e) {
        log.warn('Boot list not read:', e.message);
        boot = await readManifest({});
    }
    const list = boot.bundles;
    const read = await Promise.allSettled(list.map((key) => app.bundles.read(key)));
    read.forEach((r, i) => r.status === 'rejected' && log.warn(`Bundle ${list[i]}: ${r.reason?.message}`));
    return { ...boot, bundles: list.filter((_, i) => read[i].status === 'fulfilled') };
}

/**
 * Load one boot phase: the listed bundles', then the manifest's own entries
 * (those that do not load join `lost`).
 * @returns {Promise<Object[]>} The datasets added
 */
async function load(app, mode, phase, lost, options = {}) {
    const added = [];
    const only = (entry) => bootPhase(entry) === phase;
    for (const key of mode.bundles) added.push(...(await app.bundles.load(key, { ...options, only })));
    const own = mode.entries.filter(only);
    if (own.length) {
        const restored = await app.bundles.restore(mode.label, own, { ...options, ask: false });
        added.push(...restored.added);
        lost.push(...restored.failed);
    }
    return added;
}

/** Whether the listed bundles or the manifest's entries hold datasets of that boot phase. */
async function has(app, mode, phase) {
    if (mode.entries.some((e) => bootPhase(e) === phase)) return true;
    for (const key of mode.bundles) {
        if ((await app.bundles.read(key)).entries.some((e) => bootPhase(e) === phase)) return true;
    }
    return false;
}

/** "3 of 857 datasets (A, B, C, +2 more)" */
function notLoadedText(entries, total) {
    const names = entries.map((e) => e.name || e.type);
    const more = names.length > 5 ? `, +${names.length - 5} more` : '';
    return `${entries.length} of ${total} datasets (${names.slice(0, 5).join(', ')}${more})`;
}

/**
 * A view in the saved-project format (project files, boot and example
 * manifests): camera, projection, exaggeration, data viewport and the
 * shared clipping box, each when given; the viewport comes back cell for
 * cell, the box over it.
 * @param {Object} app
 * @param {Object} view
 */
export function applyView(app, view) {
    // The camera the user moves (on the globe the scene is drawn with its twin: GlobeCamera.js)
    const cam = app.userCamera ?? app.camera;
    if (view.camera) {
        const pos = view.camera.position;
        const tgt = view.camera.target;
        const up = view.camera.up;
        if (Array.isArray(pos) && pos.length === 3 && cam) {
            cam.position.set(pos[0], pos[1], pos[2]);
        }
        if (Array.isArray(tgt) && tgt.length === 3 && app.controls) {
            app.controls.target.set(tgt[0], tgt[1], tgt[2]);
        }
        if (Array.isArray(up) && up.length === 3 && cam) {
            cam.up.set(up[0], up[1], up[2]);
        }
        if (cam) cam.lookAt(app.controls.target);
        if (app.controls) app.controls.update();
    }
    // The projection switch the Projection dropdown runs (ControlFolders.js)
    if (view.currentProjection && view.currentProjection !== app.currentProjection) {
        app.setProjection?.(view.currentProjection);
    }
    if (view.elevationExaggerationSurface != null) app.setSurfaceExaggeration(view.elevationExaggerationSurface);
    if (view.elevationExaggerationDepth != null) app.setDepthExaggeration(view.elevationExaggerationDepth);
    // Data viewport (pan/zoom from arrow keys and +/-)
    if (view.viewport) {
        const vp = view.viewport;
        app.viewportManager.setViewportToRange(vp.lonMin, vp.lonMax, vp.latMin, vp.latMax);
        app.viewportManager.recreateTexture();
    }
    // The box the synced datasets clip to (ClippingManager)
    if (view.clipping) app.clippingManager?.setBox(view.clipping);
    // The globe's data viewport (Kaveh 2026-11-14, "Save it"): a file saved on the globe keeps its centre, turn and
    // box (the whole globe since 2026-11-23); one saved on the plane takes its centre from its plane view. Either way
    // it stands until the plane's view moves (GlobeViewport.handed)
    const vm = app.viewportManager;
    if (vm?.globe && (view.globe || view.viewport)) {
        const plane = vm.planeView();
        if (view.globe) vm.globe.setState(view.globe);
        else vm.globe.fromPlane(plane);
        // Saved on the globe: its own while the clipping stays the file's (GlobeViewport.enter)
        vm.globe.handed(plane.key, view.globe ? (app.clippingManager?.box() ?? null) : null);
    }
    // The camera drawn with follows the user's and the globe's
    app.syncCamera?.();
}

/**
 * The view now in the saved-project format (applyView's twin: what File > Save writes, what each step of the project's
 * history keeps): the camera the user moves (on the globe the scene is drawn with its twin: GlobeCamera.js), the data
 * viewport, the named view, the projection, the orthographic camera, both exaggerations, the shared clipping box and,
 * on the globe, its data viewport (centre, turn, box).
 * @param {Object} app
 * @returns {Object|null} null before the page has its camera and orbit
 */
export function captureView(app) {
    const cam = app.userCamera ?? app.camera;
    const ctrl = app.controls;
    const vm = app.viewportManager;
    if (!cam || !ctrl || !vm) return null;
    return {
        camera: {
            position: [cam.position.x, cam.position.y, cam.position.z],
            target: [ctrl.target.x, ctrl.target.y, ctrl.target.z],
            up: [cam.up.x, cam.up.y, cam.up.z],
        },
        viewport: vm.getEffectiveLatLonRange(),
        currentView: app.currentView || 'persp',
        currentProjection: app.currentProjection || 'planar',
        isOrthographic: app.isOrthographic || false,
        elevationExaggerationSurface: app.elevationExaggerationSurface,
        elevationExaggerationDepth: app.elevationExaggerationDepth,
        clipping: app.clippingManager?.box(),
        // On the globe, its data viewport: centre, turn, box width
        globe: app.currentProjection === 'spherical' ? vm.globe?.state() : undefined,
    };
}

/**
 * Select a dataset of the project: by its id, or the bundled dataset of that
 * key (BundledData).
 * @param {Object} app
 * @param {string} [key]
 */
export function select(app, key) {
    const pm = app.projectManager;
    const ds = !key ? null : (pm.getDataset(key) ?? (key in BUNDLED ? bundledDataset(pm, key) : null));
    if (ds) pm.setActiveDataset(ds.id);
}

/**
 * The render loop: renders while the user is active (mouse, keys, touch,
 * resize), while the page animates or the timeline plays, and for the
 * frames app.requestRender(n, ms) asks (async completions after input stops;
 * ms: that long, tiles easing in); idle, it skips rendering and the GPU rests.
 */
function renderLoop(app, frame) {
    let lastActivity = performance.now();
    let budget = 0; // frames requested
    let until = 0; // rendering asked for until then (performance.now())
    // A page drawing in the background (the website's globe) draws at most frame.maxFps frames a second, its animations
    // too (a 300 Hz screen asked it 300): their schedule, a frame drawn at each point reached
    const gap = frame.maxFps > 0 ? 1000 / frame.maxFps : 0;
    let drawnAt = -Infinity;

    const active = () => {
        lastActivity = performance.now();
    };
    for (const type of ['mousemove', 'mousedown', 'keydown', 'wheel', 'touchstart']) {
        document.addEventListener(type, active, { passive: true });
    }
    window.addEventListener('resize', active, { passive: true });

    /**
     * Request N rendered frames for async events (data load, worker), and every frame for `ms` (tiles easing in:
     * Kaveh 2026-11-23, "a cheap fade")
     */
    app.requestRender = (frames, ms = 0) => {
        budget = Math.max(budget, frames ?? 2);
        if (ms > 0) until = Math.max(until, performance.now() + ms);
    };

    // The materials not drawn yet (the globe's on the plane, hidden layers'), compiled while the page rests
    const warmup = createShaderWarmup(app);
    app.shaderWarmup = warmup;
    // The terrain's quadtrees: their detail from the frames' pace, the camera's flights told to them (Kaveh
    // 2026-11-23, "Adapt to the GPU", "No tiles while flying")
    const detail = createTerrainDetail(app);
    app.terrainDetail = detail;

    function animate() {
        if (!app.running) return;
        requestAnimationFrame(animate);
        app.perfMonitor?.begin();
        const now = performance.now();

        frame.input?.(now);
        // The page's camera flies (its animated move: frame.busy, CameraMotion's on both pages): told the terrain
        // before the camera reaches it, so a flight asks for no tiles from its first pose
        detail.fly(!!frame.busy?.());
        // The camera drawn with, from the user's camera and the globe's turn and growth (GlobeCamera.js)
        app.syncCamera?.();
        let render =
            now - lastActivity < IDLE_TIMEOUT ||
            budget > 0 ||
            now < until ||
            !!frame.busy?.() ||
            app.timelineAnimator?.isPlaying;
        if (render && gap) {
            // Too soon: the next animation frame (its input ran: the animations go on by the clock)
            if (now - drawnAt < gap - 1) render = false;
            else drawnAt = now - drawnAt < 2 * gap ? drawnAt + gap : now;
        }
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
        detail.tick(now, render);
        // Not while the page animates (a flight, the timeline): its frames first
        if (!frame.busy?.() && !app.timelineAnimator?.isPlaying) warmup.tick(now, now - lastActivity);
    }

    app.startRenderLoop = () => {
        app.running = true;
        app.lastFpsUpdate = performance.now();
        lastActivity = performance.now(); // ensure first frames render
        animate();
        log.info('Render loop started');
    };
}
