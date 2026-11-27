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
import { createGlobeCamera } from './GlobeCamera.js';
import { CELL_DEG } from './GlobeViewport.js';
import { createMeasure } from './Measure.js';
import { createPositionField, niceStep, STEP_SHARE } from './PositionField.js';

const log = createLogger('App');

/** The surface and depth exaggeration a page and every new project start with (Kaveh 2026-11-13) */
export const DEFAULT_EXAGGERATION = 40;

/**
 * The held arrows' pace (Kaveh 2026-11-27: "too violent at high zoom levels, making the user easily lost"): the ground
 * crosses this share of the 3-D view's width a second at every zoom, both projections, whatever the screen's rate (the
 * status bar's Position steps a tenth: about three steps a second)
 */
export const ARROW_SHARE = 1 / 3;

// Where the view's ground is not known (no camera or canvas yet): degrees a second, the old pace at 60 frames a second
const ARROW_FALLBACK_DEG = 15;

/**
 * The direction towards a light from the camera (Kaveh 2026-11-16, Lighting Mode "From Camera"), in the camera's
 * frame: Light Azimuth on screen (0 up, 90 right, 315 upper left), Light Elevation from the screen towards the camera
 * (90: straight from it), as the DEM shaders read them.
 * @param {number} az - Degrees
 * @param {number} el - Degrees
 * @param {THREE.Vector3} out
 * @returns {THREE.Vector3} Unit length
 */
export function towardsLight(az, el, out) {
    const a = THREE.MathUtils.degToRad(az);
    const e = THREE.MathUtils.degToRad(el);
    return out.set(Math.sin(a) * Math.cos(e), Math.cos(a) * Math.cos(e), Math.sin(e));
}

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
        // What the scene is drawn and picked with; on the globe the twin of the camera the user moves (GlobeCamera.js)
        camera: null,
        userCamera: null,
        // The user's frame (the grid): the globe's turn and growth undone there
        userRoot: null,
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
 * viewport instead (GlobeViewport.js): the globe turns and grows under the
 * camera (Kaveh 2026-11-15, "Globe turns, camera stays"; GlobeCamera.js draws
 * it: app.camera, app.syncCamera), the clipping follows its box, the Sun
 * lights its centre.
 * @param {Object} app - viewportManager, clippingManager, layers; lassoTool,
 *   userCamera, userRoot, controls and sunLight when the page has them
 * @param {Object} parts
 * @param {Object} parts.labels - The corner labels (CornerLabels.js)
 * @returns {{updateLabels: Function, keyboard: Function}} updateLabels() after
 *   a view change; keyboard() every frame
 */
export function linkViewport(app, { labels }) {
    const vm = app.viewportManager;
    const globe = vm.globe;

    // The camera the scene is drawn with: the user's on the plane, its twin in the globe's frame on the globe
    const globeCamera = createGlobeCamera(app);
    app.globeCamera = globeCamera;
    app.syncCamera = globeCamera.sync;
    globeCamera.bindControls(app.controls);
    globeCamera.sync();

    const onGlobe = () => app.currentProjection === 'spherical' && !!globe;

    /**
     * The data viewport's centre to (lon, lat) (Kaveh 2026-11-27, the status bar's Position, typed or stepped): on the
     * plane its view, as near as the world allows, the planar clipping with it as the arrows move it, the terrain asked
     * at once; on the globe the globe turns under the camera, its heading kept, the clipping following a box a saved
     * state narrowed
     */
    function moveCentre(lon, lat) {
        if (onGlobe()) {
            const move = globe.moveTo(lon, lat);
            if (!move) return;
            if (move.boxChanged) app.clippingManager?.setGlobeClippingToViewport(globe.box());
            globeCamera.sync();
        } else {
            vm.setCentre(lon, lat);
            app.clippingManager?.setPlanarClippingToViewport();
            vm.onResetDEMThrottle?.();
        }
        updateLabels();
        app.requestRender?.(2);
    }

    // The status bar's Position (Kaveh 2026-11-27): the centre, editable, its steps a tenth of the ground in view
    const position = createPositionField(document.getElementById('status-position'), {
        step: () => niceStep(globeCamera.viewDegrees() * STEP_SHARE),
        room: () => (onGlobe() ? null : (vm.centreRoom?.() ?? null)),
        moveTo: moveCentre,
        // A step button held (Kaveh 2026-11-27): its arrow key held, the centre moving on at the arrows' pace; on the
        // globe upside down (past a pole) the keys turn it the other way round (GlobeViewport.turn): East stays east
        hold: (axis, dir) => {
            if (!vm.keys) return null;
            const upright = !onGlobe() || globe.northUp();
            const forward = upright ? dir > 0 : dir < 0;
            const key = axis === 'lon' ? (forward ? 'ArrowRight' : 'ArrowLeft') : forward ? 'ArrowUp' : 'ArrowDown';
            vm.keys[key] = true;
            return () => {
                vm.keys[key] = false;
            };
        },
    });

    /** The corner labels; the lasso's geographic bounds (the plane's) and the status bar's Position follow */
    function updateLabels() {
        const bounds = labels.update();
        if (bounds && app.lassoTool && !bounds.globe) {
            app.lassoTool.setGeoBounds(bounds);
        }
        if (bounds) position?.show(bounds.centerLon, bounds.centerLat);
    }

    // The held arrows: the time of the frame before (null: none held)
    let arrowsAt = null;

    /**
     * How far the held arrows move the centre this frame, in cells of the plane's grid (Kaveh 2026-11-27): ARROW_SHARE
     * of the ground the view's width shows a second (GlobeCamera.viewDegrees), by the time since the frame before; a
     * page's own fixed pace (`moveSpeed`, cells a frame; on the globe slowed by turnScale, as before)
     * @returns {number} 0 when none is held
     */
    function arrowCells(now) {
        const k = vm.keys ?? {};
        if (!(k.ArrowLeft || k.ArrowRight || k.ArrowUp || k.ArrowDown)) {
            arrowsAt = null;
            return 0;
        }
        if (vm.moveSpeed != null) return vm.moveSpeed * (onGlobe() ? globeCamera.turnScale() : 1);
        const dt = arrowsAt === null ? 1 / 60 : Math.min(Math.max((now - arrowsAt) / 1000, 0), 0.1);
        arrowsAt = now;
        const seen = globeCamera.viewDegrees();
        return ((seen > 0 ? seen * ARROW_SHARE : ARROW_FALLBACK_DEG) * dt) / CELL_DEG;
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
        // Its release lost with the window's focus (Kaveh 2026-11-27): let go
        window.addEventListener('blur', stop);
    }

    /**
     * The held keys on the globe: + and − move the camera as the wheel does (Kaveh 2026-11-23, "Zoom like the wheel":
     * GlobeCamera.keyZoom); the arrows turn the globe under it (Kaveh 2026-11-15, "Globe turns, camera stays"), the
     * ground crossing the view at one pace at every height (arrowCells; Kaveh 2026-11-27); the clipping follows a box a
     * saved state narrowed.
     */
    function globeKeys(now) {
        const zoomed = globeCamera.keyZoom(vm.keys);
        const cells = arrowCells(now);
        const move = cells > 0 ? globe?.navigate(vm.keys, cells) : null;
        if (!move && !zoomed) return;
        if (move?.boxChanged) app.clippingManager?.setGlobeClippingToViewport(globe.box());
        // Drawn turned and grown from this frame on: the labels read it
        globeCamera.sync();
        app.requestRender?.(2);
    }

    /**
     * The scene's light, as the reference terrain's Lighting Mode says (Kaveh 2026-11-16, both projections). "From
     * Camera" (the default) rides with the camera, its Light Azimuth on screen and Elevation from the screen towards
     * the camera: the IHO surfaces get it in the camera's frame (`view`), the scene's light follows the camera every
     * frame. "Sun" (Kaveh 2026-11-14, "Everything lit follows it"): on the globe from the data viewport centre's sky,
     * the plane keeps its lights. Each DEM lights itself from its own Lighting Mode; on the globe it takes the
     * centre's frame for its Sun. Handed on only when something changed.
     */
    const sunAt = { mode: null, version: -1, az: NaN, el: NaN, lighting: null };
    const fromCameraLight = new THREE.Vector3();
    function updateSun() {
        const mode = app.currentProjection;
        const look = app.layers?.terrain?.layer()?.renderer?.settings;
        const az = look?.lightAzimuth ?? 315;
        const el = look?.lightElevation ?? 45;
        const lighting = look?.lightingMode ?? 'camera';
        const onGlobe = mode === 'spherical' && !!globe;
        const fromCamera = lighting === 'camera';
        const light = app.sunLight;
        // From the camera: the scene's light turns with the camera drawn with (its frame is the scene's)
        if (fromCamera && light && app.camera) {
            light.position.copy(towardsLight(az, el, fromCameraLight)).applyQuaternion(app.camera.quaternion);
        }
        const changed =
            mode !== sunAt.mode ||
            lighting !== sunAt.lighting ||
            az !== sunAt.az ||
            el !== sunAt.el ||
            (onGlobe && globe.version !== sunAt.version);
        if (!changed) return;
        Object.assign(sunAt, { mode, version: globe?.version, az, el, lighting });
        const view = fromCamera ? towardsLight(az, el, new THREE.Vector3()) : null;
        const sun =
            onGlobe || view
                ? { frame: onGlobe ? globe.frame.clone() : null, direction: onGlobe ? globe.sun(az, el) : null, view }
                : null;
        app.layers?.setSun?.(sun);
        if (light && !fromCamera) light.position.copy(sun ? sun.direction : (light.userData.planar ?? light.position));
        app.requestRender?.(2);
    }

    /**
     * Every frame: the held arrow and zoom keys move the viewport (the plane's view, the planar clipping with it;
     * on the globe its data viewport), the labels follow, the Sun with the globe's centre. Past the plane's smallest
     * view + moves the camera on, − takes it back first (Kaveh 2026-11-26, "Camera goes on": GlobeCamera.planeKeyZoom)
     */
    function keyboard() {
        const now = performance.now();
        if (onGlobe()) globeKeys(now);
        else {
            const camera = globeCamera.planeKeyZoom(vm.keys);
            vm.processKeyboardInput(() => app.clippingManager.setPlanarClippingToViewport(), {
                zoom: !camera,
                pan: arrowCells(now),
            });
        }
        updateLabels();
        updateSun();
    }

    /**
     * Each drawn frame, the camera placed: the scale ruler and the Measure tool in the view's corner (Kaveh 2026-11-27;
     * Measure.js), made at the first frame (the page makes its renderer after this link), none without that corner
     */
    let measure;
    function overlays() {
        if (measure === undefined && app.renderer) {
            measure = createMeasure(app);
            app.measure = measure;
        }
        measure?.tick();
    }

    return { updateLabels, keyboard, overlays };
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

    // The pointer over a dataset's Outliner row: its layer shows where it has data (Kaveh 2026-11-26, "highlight the
    // extents of a layer when I hover it in the Outliner": capability `highlight`)
    eventBus.on('dataset:outliner-hover', ({ datasetId, entering }) => {
        app.layers.get(datasetId)?.highlight?.(entering);
    });
    // The selection (a dataset, or a group's children): their layers keep that outline, red (Kaveh 2026-11-26, "if the
    // layer is selected, keep a red outline on it")
    const showSelected = () => {
        const chosen = new Set(
            projectManager.activeDatasetId
                ? [projectManager.activeDatasetId]
                : (projectManager.activeGroupChildren ?? [])
        );
        for (const [id, layer] of app.layers.declaring('highlight')) layer.select(chosen.has(id));
    };
    eventBus.on(ProjectEvents.ACTIVE_DATASET_CHANGED, showSelected);
    eventBus.on(ProjectEvents.ACTIVE_GROUP_CHANGED, showSelected);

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
