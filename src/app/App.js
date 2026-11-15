/**
 * App.js - The app every page boots (prism-app, spin-off pages): its state
 * and the scene frame's constants, the exaggeration every layer follows above
 * and below sea level, the volume the earthquake dots line up with and the
 * volume engine the volume layers share; then what keeps the shared parts in
 * step: the data viewport with the layers and the corner labels
 * (linkViewport), the project with the layers and the selection's controls
 * (linkProject). Each page makes its parts in its own boot steps and hands
 * them over.
 */
import * as THREE from 'three';
import { coastlineLayers } from '../layers/CoastlineLayer.js';
import { demLayers } from '../layers/DemLayer.js';
import { vectorFeatureLayers } from '../layers/VectorFeaturesLayer.js';
import { volumeLayers } from '../layers/VolumeLayer.js';
import { DataSpec, DatasetEvents, MIN_EXAGGERATION, elevationState, ownExaggeration } from '../project/Dataset.js';
import { projectManager, ProjectEvents } from '../project/ProjectManager.js';
import { VolumeRenderer } from '../rendering/renderers/VolumeRenderer.js';
import {
    createBridgeForDataset,
    createMergedBridge,
    mergeGroupSchemas,
    syncGlobalControls,
} from '../ui/bridges/ControlBridges.js';
import { CredentialDialog } from '../ui/components/CredentialDialog.js';
import {
    DATA_EXTENTS,
    GLOBE_R,
    metersToWorldY,
    SCENE_DEPTH_METERS,
    VOLUME_SCALE,
    WORLD_SIZE,
    WORLD_Y_PER_METER,
} from '../utils/CoordinateTransforms.js';
import { credentialManager } from '../utils/CredentialManager.js';
import { depthLevelsKm } from '../utils/depthMapping.js';
import { eventBus } from '../utils/EventBus.js';
import { createLogger } from '../utils/Logger.js';
import { controlExclusions } from './ControlFolders.js';
import { DatasetEventRouter } from './DatasetEventRouter.js';
import { GlobeViewport } from './GlobeViewport.js';

const log = createLogger('App');

/** The surface and depth exaggeration a page and every new project start with (Kaveh 2026-11-13) */
export const DEFAULT_EXAGGERATION = 40;

/**
 * The app (window.APP), with the project and the event bus on it and on the
 * window (tests and devtools observe and fire cross-component events, e.g.
 * `remote:reconfigure`). Its parts (scene, renderers, panels) are null until
 * the page makes them; viewport state lives on app.viewportManager.
 * @returns {Object} The app
 */
export function createApp() {
    window.APP = window.APP || {};
    const app = window.APP;
    window.projectManager = projectManager;
    app.projectManager = projectManager;
    window.eventBus = eventBus;
    app.eventBus = eventBus;
    Object.assign(app, {
        // ── [REF] Three.js core (set once by SceneFactory) ──
        renderer: null,
        scene: null,
        camera: null,
        controls: null,
        labelRenderer: null,

        // ── [REF] Renderers (set once during init) ──
        volumeRenderer: null,
        lassoTool: null,

        // ── [REF] UI panels & managers (set once during init) ──
        controlPanel: null,
        menuBar: null,
        historyPanel: null,
        outlinerPanel: null,
        timelinePanel: null,
        timelineAnimator: null,
        dockManager: null,
        perfMonitor: null,
        // The corner labels' CSS2DObjects: CornerLabels reads and writes this array
        cornerLabels: [],

        // ── [STATE] Volume data & textures (change on import/viewport) ──
        worldData: null,
        volumeTexture: null,
        sphericalTexture: null,
        gradientTexture: null,

        // ── [STATE] Rendering loop ──
        running: false,
        frameCount: 0,
        lastFpsUpdate: 0,

        // ── [STATE] Threshold / gradient (change via control panel) ──
        rangeMin: 0.1,
        rangeMax: 0.9,
        thresholdToMaterial: false,

        // ── [STATE] View & projection (change via camera controls) ──
        currentView: 'persp',
        currentProjection: 'planar',
        isOrthographic: false,
        clipping: null, // set by ClippingManager (one box in both projections)

        // ── [CONST] Viewport grid + S8 sea-level datum ──
        // Defined once in src/utils/CoordinateTransforms.js (scene frame).
        WORLD_SIZE: { ...WORLD_SIZE },
        DATA_EXTENTS: { ...DATA_EXTENTS },
        VOLUME_SCALE: { ...VOLUME_SCALE },
        SCENE_DEPTH_METERS,
        WORLD_Y_PER_METER,
        metersToWorldY,

        // Vector fields cull arrows and particles below the reference
        // terrain's sea floor; false turns that off (console).
        seabedMaskingEnabled: true,
    });

    /** The reference terrain's DEM renderer (tests, console). */
    app.terrainDem = () => app.layers?.terrain.layer()?.renderer ?? null;

    exaggeration(app);

    /**
     * The volume earthquake dots line up with: the deepest visible one (its
     * depth levels in km, altitude bounds in metres), else none (the dots
     * sit at their physical depth).
     * @returns {{id: string, levelsKm: number[], topM: number, bottomM: number}|null}
     */
    app.volumeDepthReference = () => {
        let ref = null;
        for (const layer of volumeLayers(app)) {
            const ds = app.projectManager.getDataset(layer.dataset.id);
            if (!ds || ds.visualization?.visible === false) continue;
            if (!ref || layer.alt.bottomM < ref.bottomM) {
                ref = { id: ds.id, levelsKm: depthLevelsKm(ds), topM: layer.alt.topM, bottomM: layer.alt.bottomM };
            }
        }
        return ref;
    };

    return app;
}

/**
 * Unified elevation exaggeration: every layer maps metres through the surface
 * value (positive altitudes) or the depth value (negative altitudes); a
 * dataset whose "(all sync)" box is ticked (the default) follows them, one
 * unticked keeps its own pair (dataset.elevation, setDatasetExaggeration).
 * The setters clamp, fan out to every layer and mirror the global sliders.
 * 40× both (Kaveh 2026-11-13, "a bit too exaggerated": was 103 / 250), the
 * pair every new project starts from (File > New, each example opened, before
 * its own view): an example that gives none never inherits the last one's.
 */
function exaggeration(app) {
    app.elevationExaggerationSurface = DEFAULT_EXAGGERATION;
    app.elevationExaggerationDepth = DEFAULT_EXAGGERATION;
    app._exagSyncing = false;
    eventBus.on(ProjectEvents.NEW_PROJECT, () => app.setElevationExaggeration(DEFAULT_EXAGGERATION));

    function fanOut() {
        const s = app.elevationExaggerationSurface;
        const d = app.elevationExaggerationDepth;
        app.layers?.setExaggeration(s, d);
        // Station stings follow their columns' heights
        app.dataAnalysisPanel?.rebuildTSStings();
    }

    /** Every layer to the current values (at start-up they match the sliders without a nudge) */
    app.applyExaggeration = fanOut;

    /** @returns {{surface: number, depth: number}} The pair a dataset's layer uses: its own, else the global one */
    app.exaggerationOf = (datasetId) =>
        ownExaggeration(app.projectManager?.getDataset(datasetId)) ?? {
            surface: app.elevationExaggerationSurface,
            depth: app.elevationExaggerationDepth,
        };

    /**
     * A dataset's own exaggeration (its Elevation "(all sync)" box unticked),
     * or null to follow the global pair again; its layer and, when it is the
     * one selected, the sliders follow.
     * @param {string} datasetId
     * @param {{surface: number, depth: number}|null} own
     */
    app.setDatasetExaggeration = (datasetId, own) => {
        const dataset = app.projectManager?.getDataset(datasetId);
        if (!dataset || app._exagSyncing) return;
        app._exagSyncing = true;
        try {
            dataset.elevation = elevationState(own ? { allSync: false, ...own } : null);
            app.layers?.applyExaggeration?.(datasetId);
            app.dataAnalysisPanel?.rebuildTSStings();
            if (app.projectManager.activeDatasetId === datasetId) mirror();
            app.requestRender?.(2);
        } finally {
            app._exagSyncing = false;
        }
    };

    /** The sliders show the selected dataset's pair: its own, else the global one ('surface', 'depth' or both). */
    function mirror(which) {
        const pair = app.exaggerationOf(app.projectManager?.activeDatasetId);
        if (which !== 'depth') app.controlPanel?.setValue?.('Exaggeration (surface)', pair.surface);
        if (which !== 'surface') app.controlPanel?.setValue?.('Exaggeration (depth)', pair.depth);
    }

    app.setSurfaceExaggeration = (mult) => {
        if (app._exagSyncing) return;
        app._exagSyncing = true;
        try {
            app.elevationExaggerationSurface = Math.max(MIN_EXAGGERATION, Number(mult) || 1);
            fanOut();
            mirror('surface');
        } finally {
            app._exagSyncing = false;
        }
    };

    app.setDepthExaggeration = (mult) => {
        if (app._exagSyncing) return;
        app._exagSyncing = true;
        try {
            app.elevationExaggerationDepth = Math.max(MIN_EXAGGERATION, Number(mult) || 1);
            fanOut();
            mirror('depth');
        } finally {
            app._exagSyncing = false;
        }
    };

    // Backward compat: sets both surface and depth to the same value
    app.setElevationExaggeration = (mult) => {
        if (app._exagSyncing) return;
        app._exagSyncing = true;
        try {
            const m = Math.max(MIN_EXAGGERATION, Number(mult) || 1);
            app.elevationExaggerationSurface = m;
            app.elevationExaggerationDepth = m;
            fanOut();
            mirror();
        } finally {
            app._exagSyncing = false;
        }
    };
}

/**
 * The volume engine the volume layers share (app.volumeRenderer, the host's
 * `volumes`): in the app's scene, on the gradient editor's ramp, hidden.
 * @param {Object} app - scene, gradientTexture (the gradient editor made first)
 * @returns {Object} The engine (VolumeRenderer)
 */
export function createVolumeEngine(app) {
    app.volumeRenderer = new VolumeRenderer(app.scene, {
        projection: 'planar',
        steps: 150,
    });
    app.volumeRenderer.init();
    app.volumeRenderer.setGradientTexture(app.gradientTexture);
    app.volumeRenderer.visible = false;
    log.info('VolumeRenderer initialized');
    return app.volumeRenderer;
}

/**
 * The data viewport (arrow and zoom keys, the view's pan/zoom buttons, Go to
 * layer) in step with the layers and the corner labels: on every change each
 * layer gets the same view, the labels follow and listeners hear
 * 'viewport:changed' (Remote Data's Snap to viewport); idle after a pan, the
 * HD coastline tiles around the view load; a pan released, DEM tiles render
 * at once. On the globe (Kaveh 2026-11-14) the keys move the globe's data
 * viewport instead (GlobeViewport.js): the camera turns and closes in with it,
 * the clipping follows its box, the Sun lights its centre.
 * @param {Object} app - viewportManager, clippingManager, layers; lassoTool,
 *   camera, controls and sunLight when the page has them
 * @param {Object} parts
 * @param {Object} parts.labels - The corner labels (CornerLabels.js)
 * @returns {{updateLabels: Function, keyboard: Function}} updateLabels() after
 *   a view change; keyboard() every frame
 */
export function linkViewport(app, { labels }) {
    const vm = app.viewportManager;
    const globe = vm.globe;

    /** The corner labels; the lasso's geographic bounds (the plane's) and the status bar's centre position follow */
    function updateLabels() {
        const bounds = labels.update();
        if (bounds && app.lassoTool && !bounds.globe) {
            app.lassoTool.setGeoBounds(bounds);
        }
        if (bounds && labels.centerVisible) {
            const el = document.getElementById('status-position');
            if (el) el.textContent = `${labels._fmtLon(bounds.centerLon)}, ${labels._fmtLat(bounds.centerLat)}`;
        }
    }

    vm.onViewportChanged = () => {
        updateLabels();
        // One view per change, the same for every layer (getSubRectDims rule).
        if (app.layers?.size > 0) app.layers.setViewport(vm.getSubRectDims());
        eventBus.emit('viewport:changed');
    };
    // Idle after a pan: HD coastline tiles around the view, biased toward the pan
    vm.onIdlePrefetch = (dx, dy) => {
        for (const layer of coastlineLayers(app)) layer.prefetch(dx, dy);
    };
    // Pan released: DEM tiles render at once instead of after their throttle
    vm.onResetDEMThrottle = () => {
        for (const layer of demLayers(app)) layer.settle();
    };

    // The view's pan/zoom buttons (#nav-overlay, where the page has them) hold the keys' flags
    for (const btn of document.querySelectorAll('#nav-overlay button[data-key]')) {
        const key = btn.dataset.key;
        const start = () => {
            vm.keys[key] = true;
            btn.classList.add('active');
        };
        const stop = () => {
            vm.keys[key] = false;
            btn.classList.remove('active');
        };
        btn.addEventListener('pointerdown', (e) => {
            e.preventDefault();
            start();
        });
        btn.addEventListener('pointerup', stop);
        btn.addEventListener('pointerleave', stop);
        btn.addEventListener('pointercancel', stop);
    }

    /**
     * The globe's data viewport under the held keys: the camera turns with its centre and closes in with its box
     * (a camera move under way, Go to layer or a named view, keeps the keys for after it), the clipping follows
     * its box.
     */
    const screen = { up: new THREE.Vector3(), right: new THREE.Vector3() };
    function globeKeys() {
        if (!app.camera || !app.controls || app.controls.enabled === false) return;
        // The camera's up (upside down: sideways reversed) and its level right axis (Kaveh 2026-11-15, "Like the mouse")
        screen.up.set(0, 1, 0).applyQuaternion(app.camera.quaternion);
        screen.right.set(1, 0, 0).applyQuaternion(app.camera.quaternion);
        const move = globe?.navigate(vm.keys, vm.moveSpeed, screen);
        if (!move) return;
        if (move.turn) turnCamera(move.turn);
        if (move.after !== move.before) closeIn(move.before, move.after);
        if (move.boxChanged) app.clippingManager?.setGlobeClippingToViewport(globe.box());
        app.requestRender?.(2);
    }

    /**
     * The camera turns with the centre about the globe's centre (Kaveh 2026-11-14, "State + camera follows"): its
     * position, orbit target and up vector by the same rotation, so over a pole north passes to the bottom of the
     * screen. Prism's orbit turns its own state with them; the stock orbit (Standard) re-reads the camera and
     * orients it by its up vector.
     */
    function turnCamera(q) {
        const ctrl = app.controls;
        if (ctrl.turn) return ctrl.turn(q);
        app.camera.position.applyQuaternion(q);
        ctrl.target.applyQuaternion(q);
        app.camera.up.applyQuaternion(q);
        app.camera.lookAt(ctrl.target);
        ctrl.update?.();
    }

    /**
     * The camera's distance to the globe along its line of sight follows the box (GlobeViewport.closeIn), the
     * target kept; a target short of the surface goes along.
     */
    const ray = new THREE.Ray();
    const sphere = new THREE.Sphere(new THREE.Vector3(), GLOBE_R.dem);
    const hit = new THREE.Vector3();
    function closeIn(before, after) {
        const cam = app.camera;
        const ctrl = app.controls;
        if (cam.position.length() <= sphere.radius) return;
        ray.origin.copy(cam.position);
        ray.direction.copy(ctrl.target).sub(cam.position);
        const length = ray.direction.length();
        if (!(length > 0)) return;
        ray.direction.divideScalar(length);
        const h = ray.intersectSphere(sphere, hit) ? hit.distanceTo(cam.position) : length;
        const step = h - GlobeViewport.closeIn(h, before, after, sphere.radius);
        const targetStep = length < h ? step : 0;
        if (ctrl.slide) return ctrl.slide(step, targetStep);
        cam.position.addScaledVector(ray.direction, step);
        ctrl.target.addScaledVector(ray.direction, targetStep);
        ctrl.update?.();
    }

    /**
     * The Sun (Kaveh 2026-11-14, "Everything lit follows it"): on the globe the lit layers (each DEM from its own
     * Light Azimuth and Elevation, the others from the reference terrain's) and the scene's light shine from the
     * data viewport centre's sky; the plane keeps its lights. Every frame, handed on only when something moved.
     */
    const sunAt = { mode: null, version: -1, az: NaN, el: NaN };
    function updateSun() {
        const mode = app.currentProjection;
        const look = app.layers?.terrain?.layer()?.renderer?.settings;
        const az = look?.lightAzimuth ?? 315;
        const el = look?.lightElevation ?? 45;
        const onGlobe = mode === 'spherical' && !!globe;
        const turned = globe?.version !== sunAt.version || az !== sunAt.az || el !== sunAt.el;
        if (mode === sunAt.mode && !(onGlobe && turned)) return;
        Object.assign(sunAt, { mode, version: globe?.version, az, el });
        const sun = onGlobe ? { frame: globe.frame.clone(), direction: globe.sun(az, el) } : null;
        app.layers?.setSun?.(sun);
        const light = app.sunLight;
        if (light) light.position.copy(sun ? sun.direction : (light.userData.planar ?? light.position));
        app.requestRender?.(2);
    }

    /**
     * Every frame: the held arrow and zoom keys move the viewport (the plane's view, the planar clipping with it;
     * on the globe its data viewport), the labels follow, the Sun with the globe's centre
     */
    function keyboard() {
        if (app.currentProjection === 'spherical' && globe) globeKeys();
        else vm.processKeyboardInput(() => app.clippingManager.setPlanarClippingToViewport());
        updateLabels();
        updateSun();
    }

    return { updateLabels, keyboard };
}

/**
 * The project in step with the layers and the selection's controls: the
 * router (DatasetEventRouter) gives the selected dataset or group its
 * controls and timeline rows, without what a spin-off leaves out; a removed
 * dataset's layer goes; the earthquake dots follow the deepest visible
 * volume; rejected credentials are asked again; the Outliner's order is the
 * render order.
 * @param {Object} app - projectManager, layers, manifest, volumeDepthReference
 * @param {Object} parts
 * @param {Object} parts.timeline - The timeline's rows (Timeline.js)
 * @param {Function} parts.labelsChanged - The corner labels follow a view change (linkViewport)
 * @param {Function} [parts.mantle] - The page's Mantle Dynamics row
 * @returns {Object} The router (app.datasetEventRouter)
 */
export function linkProject(app, { timeline, labelsChanged, mantle }) {
    const router = new DatasetEventRouter(app, {
        createBridgeForDataset,
        syncGlobalControls,
        mergeGroupSchemas,
        createMergedBridge,
        ensureS111TrailSlider: timeline.ensureS111TrailSlider,
        ensureS111ParticleToggle: timeline.ensureS111ParticleToggle,
        ensureS111SmokeToggle: timeline.ensureS111SmokeToggle,
        ensureS111PhysicsToggles: timeline.ensureS111PhysicsToggles,
        ensureTrackingArrowToggle: timeline.ensureTrackingArrowToggle,
        typeRow: timeline.typeRow,
        typeRows: timeline.typeRows,
        effectRow: timeline.effectRow,
        effectRows: timeline.effectRows,
        ensureMantleDynamicsToggle: mantle,
        updateCornerLabels: labelsChanged,
        // A spin-off manifest's left-out controls (none in the app's boot modes)
        exclusions: controlExclusions(app.manifest),
    });
    router.bindEvents();
    app.datasetEventRouter = router;

    eventBus.on(ProjectEvents.DATASET_REMOVED, ({ datasetId }) => {
        if (app.layers.remove(datasetId)) log.info(`Layer disposed: ${datasetId}`);
    });

    // Earthquake dots follow the deepest visible volume's depth levels
    let quakeDepthRefId = null;
    const refreshQuakeDepths = () => {
        const id = app.volumeDepthReference()?.id ?? null;
        if (id === quakeDepthRefId) return;
        quakeDepthRefId = id;
        for (const layer of vectorFeatureLayers(app)) layer.renderer?.refreshSeismicDepths();
    };
    eventBus.on(ProjectEvents.DATASET_ADDED, refreshQuakeDepths);
    eventBus.on(ProjectEvents.DATASET_REMOVED, refreshQuakeDepths);
    eventBus.on(DatasetEvents.VISIBILITY_CHANGED, refreshQuakeDepths);

    // `credentials:auth-failed` fires from authenticated renderers
    // (currently WMSOverlayRenderer) when a stored secret is rejected.
    // `credentialManager` has already cleared the stale record; re-prompt
    // (naming the service when the layer saved its label) and force a
    // refresh on every overlay bound to the same service so the new header
    // lands on the next GetMap fetch.
    eventBus.on('credentials:auth-failed', async ({ serviceId, label }) => {
        if (!serviceId) return;
        const saved = label ? `${label} credentials` : 'credentials';
        const creds = await credentialManager.promptForCredentials(serviceId, () =>
            CredentialDialog.show({
                title: label ? `${label} — Sign In Again` : 'Sign In Again',
                message: `Your saved ${saved} were rejected. Enter them again to keep streaming.`,
            })
        );
        if (!creds) return;
        for (const [id, layer] of app.layers) {
            if (app.projectManager.getDataset(id)?.dataSpec !== DataSpec.WMS_OVERLAY) continue;
            if (layer.renderer.authContext?.serviceId === serviceId) layer.renderer.forceRefresh();
        }
    });

    // The Outliner's order (drag and drop): top of the tree = highest
    // renderOrder (drawn on top); DEM layers keep drawing first, before the
    // depth clear.
    eventBus.on('dataset:render-order', ({ orderedIds }) => {
        const total = orderedIds.length;
        orderedIds.forEach((id, i) => {
            app.layers.get(id)?.setRenderOrder((total - i) * 100); // top=N*100, bottom=100
        });
        // A drag sends no pointer moves: an idle view draws the new order now, not at the next one
        app.requestRender?.();
        log.info('Render order updated from Outliner drag:', orderedIds.length, 'datasets');
    });

    return router;
}
