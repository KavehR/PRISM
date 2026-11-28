/**
 * ControlFolders.js - The Visualization Controls panel and its own folders:
 * View (named views, orbit mode, orthographic, inertia, the data viewport's
 * labels), Projection (the switch every layer follows; the selected DEM's
 * resolution and detail rows), Geographic Clipping, Lasso Tool and Data
 * Info. The selected dataset's folders come after View and Projection, Data
 * Info last. A spin-off's manifest leaves folders out (foldersOf) and hides
 * the dataset controls its author left out (controlExclusions).
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLOBE_STRUCTURES, activeDemLayer, demLayerOf, setStructure, structureOf } from '../layers/DemLayer.js';
import { DataSpec } from '../project/Dataset.js';
import { ProjectEvents } from '../project/ProjectManager.js';
import { DEMTileRenderer } from '../rendering/renderers/DEMTileRenderer.js';
import { syncTypeGlobalRows } from '../ui/bridges/ControlBridges.js';
import { ControlFactory } from '../ui/components/ControlFactory.js';
import { ControlPanel } from '../ui/components/ControlPanel.js';
import { PrismDialog } from '../ui/components/PrismDialog.js';
import { eventBus } from '../utils/EventBus.js';
import { createLogger } from '../utils/Logger.js';
import { VIEWS } from './CameraMotion.js';
import { CLIP_CONTROL_LABELS } from './ClippingManager.js';
import { createDataCentre } from './DataCentre.js';
import { FRONT_DISTANCE } from './GlobeCamera.js';
import { PrismOrbitControls } from './PrismOrbitControls.js';

const log = createLogger('ControlFolders');

/**
 * The View folder's orbit modes: the stock orbit, or Prism's with a focus mode; Data Centre (Kaveh 2026-11-27) turns
 * camera and gaze about the barycenter of the shown volumes and grids and keeps a view per Outliner row (DataCentre.js)
 */
export const ORBIT_MODES = Object.freeze(['Standard', 'Auto-Center', 'Horizontal', 'Free', 'Data Centre']);
/**
 * The orbit every page starts with, and every new project (each example opened, File > New Project): Data Centre
 * (Kaveh 2026-11-28, "We also need all our examples Orbit Mode and first page load autoload, to be set by default on
 * "Data Centre"", his choices "Every page", "Each example starts in it"; Auto-Center before)
 */
export const DEFAULT_ORBIT_MODE = 'Data Centre';
const FOCUS_MODES = {
    'Auto-Center': 'auto-center',
    Horizontal: 'auto-center-xz',
    Free: 'free',
    'Data Centre': 'data-centre',
};

const PROJECTION_LABELS = { planar: 'Planar', spherical: 'Spherical' };
const CLIPPING_FOLDER = 'Geographic Clipping';

/** Sphere Detail levels: the globe mesh's segments (width, height) */
const TESS_LEVELS = [
    [64, 32],
    [128, 64],
    [256, 128],
    [512, 256],
    [1024, 512],
    [2048, 1024],
    [4096, 2048],
    [8192, 4096],
    [16384, 8192],
    [32768, 16384],
];

/**
 * The Front pose the user's switch to the globe takes from the plane's whole world (Kaveh 2026-11-16, "like a Front
 * one"): on the Z axis at the grid's level, facing the data viewport centre (the globe's front, GlobeViewport.matrix)
 * and the globe's centre behind it, the grid seen edge on; as far as the start camera is from the grid's centre. A
 * narrower plane view is framed nearer (GlobeCamera.framePose; Kaveh 2026-11-23, "Frame it, globe stays whole").
 * @returns {{position: THREE.Vector3, target: THREE.Vector3, up: THREE.Vector3}}
 */
const FRONT_POSE = () => ({
    position: new THREE.Vector3(0, 0, FRONT_DISTANCE),
    target: new THREE.Vector3(0, 0, 0),
    up: new THREE.Vector3(0, 1, 0),
});

/**
 * The orbit of a mode: Standard is the stock OrbitControls, the others
 * PrismOrbitControls with that focus mode and the page's pivot finder. A
 * Prism orbit only changes its focus mode (and takes the pivot: the page's
 * first, SceneFactory's, has none); a swap keeps target and inertia.
 * @param {Object} app - userCamera (else camera), renderer, controls (replaced on a swap)
 * @param {string} mode - One of ORBIT_MODES
 * @param {Object} [pivot] - {pivotOnGroundPlane, getRaycastTargets, findPivot}
 */
export function setOrbitMode(app, mode, pivot = null) {
    const focus = FOCUS_MODES[mode];
    if (focus && app.controls.focusMode !== undefined) {
        if (pivot) takePivot(app.controls, pivot);
        app.controls.focusMode = focus;
        // Data Centre's pivot and kept views (DataCentre.js), on in that mode alone
        app.dataCentre?.setActive(focus === 'data-centre');
        return;
    }
    const old = app.controls;
    const target = old.target.clone();
    const damping = old.enableDamping;
    const dampFactor = old.dampingFactor;
    old.dispose();

    const camera = app.userCamera ?? app.camera;
    const ctrl = focus
        ? new PrismOrbitControls(camera, app.renderer.domElement)
        : new OrbitControls(camera, app.renderer.domElement);
    ctrl.enableDamping = damping;
    ctrl.dampingFactor = dampFactor;
    ctrl.minDistance = 0;
    ctrl.target.copy(target);
    if (focus) {
        if (pivot) takePivot(ctrl, pivot);
        ctrl.focusMode = focus;
    } else {
        ctrl.screenSpacePanning = true;
    }
    app.controls = ctrl;
    // The camera drawn with follows its moves at once (GlobeCamera.js)
    app.globeCamera?.bindControls(ctrl);
    ctrl.update();
    // The tooltip's drag cooldown follows the new orbit
    app.tooltipDispatcher?.bindControls?.(ctrl);
    app.dataCentre?.setActive(focus === 'data-centre');
}

/** A Prism orbit pivots where the page finds a pivot (Hover's: the volume under the pointer) */
function takePivot(ctrl, pivot) {
    ctrl.pivotOnGroundPlane = pivot.pivotOnGroundPlane;
    ctrl.getRaycastTargets = pivot.getRaycastTargets;
    ctrl.findPivot = pivot.findPivot;
}

/**
 * Back on the plane (Kaveh 2026-11-15): the camera's up to north again where it is not (a file saved on the globe
 * before it turned under the camera), its place and target kept; Prism's orbit reads the camera again.
 * @param {Object} app - userCamera (else camera), controls
 */
export function planeUpright(app) {
    const camera = app.userCamera ?? app.camera;
    const up = camera.up;
    if (up.x === 0 && up.y === 1 && up.z === 0) return;
    up.set(0, 1, 0);
    camera.lookAt(app.controls.target);
    app.controls.syncFromCamera?.();
}

/**
 * The folders a manifest's page shows: every one for the app; a spin-off
 * shows View when it keeps the camera, Projection when it keeps the
 * projection, Clipping unless its Global Settings are left out, and neither
 * Lasso Tool nor Data Info.
 * @param {Object} [manifest] - As read (Manifest.js)
 * @returns {{view: boolean, projection: boolean, clipping: boolean, lasso: boolean, dataInfo: boolean}}
 */
export function foldersOf(manifest) {
    if (!manifest?.spinoff) return { view: true, projection: true, clipping: true, lasso: true, dataInfo: true };
    const global = manifest.spinoff.sections?.globalSettings !== false;
    return {
        view: global && !!manifest.view?.camera,
        projection: global && !!manifest.view?.currentProjection,
        clipping: global,
        lasso: false,
        dataInfo: false,
    };
}

/**
 * The dataset controls a spin-off's author left out (manifest
 * spinoff.exclusions, by dataset id: groups, control ids, clipping rows; the
 * Geographic Clipping group is the whole folder). A group's merged controls
 * leave out what any of its datasets does.
 * @param {Object} [manifest] - As read (Manifest.js)
 * @returns {{schema: Function, clipping: Function}}
 */
export function controlExclusions(manifest) {
    const byId = manifest?.spinoff?.exclusions ?? {};
    const none = Object.keys(byId).length === 0;
    const of = (datasets) => {
        const out = { groups: new Set(), controls: new Set(), clip: new Set() };
        for (const ds of datasets) {
            for (const [key, set] of Object.entries(out)) for (const v of byId[ds.id]?.[key] ?? []) set.add(v);
        }
        return out;
    };
    return {
        /**
         * @param {Object[]} schema - The selection's control schema
         * @param {Object[]} datasets - The selected dataset, or a group's
         * @returns {Object[]} The schema without what they leave out
         */
        schema(schema, datasets) {
            if (none) return schema;
            const { groups, controls } = of(datasets);
            return schema.filter((c) => !controls.has(c.id) && !groups.has(c.group));
        },
        /**
         * Hide the clipping folder or rows they leave out (the other rows shown).
         * @param {Object} panel - The ControlPanel
         * @param {Object[]} datasets
         */
        clipping(panel, datasets) {
            const folder = panel?.getFolder(CLIPPING_FOLDER);
            if (none || !folder) return;
            const { groups, clip } = of(datasets);
            if (groups.has(CLIPPING_FOLDER)) folder.element.style.display = 'none';
            for (const [dir, label] of Object.entries(CLIP_CONTROL_LABELS)) {
                const row = panel.controls.get(label)?.element?.closest('.prism-control-row');
                if (row) row.style.display = clip.has(dir) ? 'none' : '';
            }
        },
    };
}

/**
 * Build the Visualization Controls panel with the page's folders and mount
 * it. app.controlPanel, app.controlFactory (the dataset's controls) and
 * app.setProjection(mode) (the switch the Projection dropdown runs) come
 * with it; with a View folder the orbit starts as its Orbit Mode shows
 * (Data Centre, DEFAULT_ORBIT_MODE).
 * @param {Object} app - camera, controls, renderer, scene, projectManager,
 *   layers, clippingManager, currentProjection, currentView, manifest;
 *   volumeRenderer, lassoTool, requestRender when the page has them
 * @param {Object} page
 * @param {Object} page.motion - CameraMotion.js (switchView, setOrthographic)
 * @param {Object} [page.folders] - Which folders (foldersOf); default the app manifest's
 * @param {Object} [page.pivot] - The page's orbit pivot (setOrbitMode); the
 *   projection sets its ground plane
 * @param {Object} [page.labels] - CornerLabels: the data viewport center and corners toggles
 * @param {Function} [page.labelsChanged] - Redraw the labels and what follows them (default labels.update())
 * @returns {ControlPanel}
 */
export function createControlFolders(app, page) {
    const folders = page.folders ?? foldersOf(app.manifest);
    const labelsChanged = page.labelsChanged ?? (() => page.labels?.update());
    const panel = new ControlPanel({ title: 'Visualization Controls', width: 300, position: 'right' });
    app.controlPanel = panel;

    // Planar Detail in planar, Sphere Detail on the globe, the Acceleration Structure on the globe, when the selected
    // type declares them
    const syncDetailRows = () =>
        syncTypeGlobalRows(app, app.projectManager?.getActiveDataset?.(), [
            'Planar Detail',
            'Sphere Detail',
            'Acceleration Structure',
        ]);

    // The camera's pose on the plane when the user switched to the globe: back there on the user's switch to Planar
    let planePose = null;

    /**
     * The projection every layer follows, with the data viewport, clipping, camera, lasso and scene furniture. The
     * user's switch (the Projection dropdown: `user`) moves the camera too (Kaveh 2026-11-16, "like a Front one"): to
     * the globe, on the Z axis at the grid's level, facing the data viewport centre, the Front pose from the plane's
     * whole world, a narrower view framed nearer (Kaveh 2026-11-23, "Frame it, globe stays whole"); back on the plane,
     * the pose it had there ("Back to its plane pose"). A view restored (files, examples) keeps its own camera.
     * @param {'planar'|'spherical'} mode
     * @param {{user?: boolean}} [options]
     */
    app.setProjection = (mode, { user = false } = {}) => {
        const cm = app.clippingManager;
        const vm = app.viewportManager;
        const planar = mode === 'planar';
        const from = app.currentProjection;
        const camera = app.userCamera ?? app.camera;
        const leavesGlobe = planar && from === 'spherical' && !!vm?.globe;

        // Back on the plane (Kaveh 2026-11-14; 2026-11-23, "Frame it, globe stays whole"): its view takes what the
        // globe shows in the middle of the screen when the globe or its camera moved there, before the layers draw
        // the plane again
        const handedBack = leavesGlobe && vm.fromGlobe(app.globeCamera?.middleArea?.() ?? null);

        // To the globe (Kaveh 2026-11-23, "Frame it, globe stays whole"): the globe whole, turned to face what the plane
        // shows, its view framed (GlobeViewport.enter); the clipping box it takes: the whole globe, none where the
        // clipping cuts the plane's view (an example's narrowed area kept)
        const globeBox = planar ? null : (vm?.globe?.enter(vm.planeView(), cm?.box()) ?? null);

        // The globe is seen in perspective; on the user's switch from the Front pose (below), else from the Persp view
        if (mode === 'spherical' && app.currentView !== 'persp') {
            if (user) app.currentView = 'persp';
            else page.motion.switchView('persp');
            panel.setValue('Camera', 'persp');
            log.info('Auto-switched to perspective view for spherical projection');
        }
        if (user && camera && app.controls && mode !== from) {
            if (!planar) {
                planePose = {
                    position: camera.position.clone(),
                    target: app.controls.target.clone(),
                    up: camera.up.clone(),
                    view: app.currentView,
                };
                const pose = app.globeCamera?.framePose?.(vm?.globe?.framed) ?? FRONT_POSE();
                page.motion.animateTo({ ...pose, duration: 400, enableRotate: true });
            } else if (planePose) {
                const pose = planePose;
                planePose = null;
                page.motion.animateTo({
                    position: pose.position,
                    target: pose.target,
                    up: pose.up,
                    duration: 400,
                    enableRotate: true,
                });
            }
        }

        // Every volume slot follows, each within its own Outliner eye state
        app.volumeRenderer?.setProjection(mode);
        app.layers.setProjection(mode);

        // The camera's up back to north on the plane (unless it goes back to its plane pose); the Orbit Mode's orbit on
        // both
        if (planar && app.controls && camera && !page.motion.busy) planeUpright(app);

        // The orbit's pivot under the pointer (Auto-Center, Kaveh 2026-11-15: on the globe as on the plane, where
        // the page finds one: the volume under the pointer)
        if (page.pivot) {
            const pivots = planar || !!page.pivot.findPivot;
            if (app.controls) app.controls.pivotOnGroundPlane = pivots;
            page.pivot.pivotOnGroundPlane = pivots;
        }

        // The new mode before the redraw: layers read it
        app.currentProjection = mode;

        // The lasso's vertices follow
        if (app.lassoTool) {
            app.lassoTool.currentProjection = mode;
            if (app.lassoTool.vertices.length > 0) app.lassoTool.reprojectVertices(mode);
        }

        // The clipping box as it was (Kaveh 2026-11-14): its values for the shaders follow the mode. Back on the plane its
        // view sets it, as the arrow keys there, when the plane took what the globe showed or nothing cut the globe
        const whole = (b) => !!b && b.west <= -180 && b.east >= 180 && b.south <= -90 && b.north >= 90;
        if (handedBack || (leavesGlobe && whole(cm?.box()))) cm?.setPlanarClippingToViewport();
        cm?.followProjection();
        if (globeBox) cm?.setGlobeClippingToViewport(globeBox);
        if (handedBack && cm) vm.globe.handed(vm.planeView().key, cm.box());

        // The scene drawn with the user's camera on the plane, its twin in the globe's frame on the globe, turned and
        // grown as the globe's data viewport stands now (GlobeCamera.js)
        app.syncCamera?.();

        // The pivot's floor on the plane only; the grid stays on the globe, a reference (Kaveh 2026-11-15)
        if (app._gridFloor) app._gridFloor.visible = planar;

        // Corner labels (hidden on the globe)
        labelsChanged();

        // Mantle Dynamics: the simulation into the globe when active
        app._mantleDynamicsOnProjectionSwitch?.(mode);

        const label = PROJECTION_LABELS[mode];
        if (panel.controls.has('Projection')) panel.setValue('Projection', label);
        // The Acceleration Structure shows the new projection's own (Kaveh 2026-11-20, phase 5)
        if (panel.controls.has('Acceleration Structure'))
            panel.setValue('Acceleration Structure', structureOf(app, mode));
        const status = document.getElementById('mode-value');
        if (status) status.textContent = label;
        syncDetailRows();
        // The selected DEM's Sphere Detail (its globe goes to level 6 the first time it shows)
        const dem = activeDemLayer(app)?.renderer;
        if (dem && panel.controls.has('Sphere Detail'))
            panel.setValue('Sphere Detail', String(dem._sphereTessellation));

        // Render-on-demand: the switch needs a redraw
        app.requestRender?.(5);
        log.info('Projection mode:', mode);
    };

    const viewFolder = folders.view ? addViewFolder(app, page, panel) : null;
    const projFolder = folders.projection ? addProjectionFolder(app, panel) : null;
    if (projFolder) syncDetailRows();

    // The selected dataset's controls (schema-driven)
    app.controlFactory = new ControlFactory(panel);

    if (folders.clipping) app.clippingManager.createFolder(panel);
    if (folders.lasso) addLassoFolder(app, panel);

    let dataFolder = null;
    if (folders.dataInfo) {
        dataFolder = panel.addFolder('Data Info', false);
        dataFolder.addLabel('No data loaded');
        app._dataInfoFolder = dataFolder;
    }

    panel.mount(document.body);

    // The dataset's folders after View and Projection, Data Info last
    const ce = panel.contentElement;
    const anchor = (projFolder ?? viewFolder)?.element;
    ce.insertBefore(panel.datasetContentElement, anchor ? anchor.nextSibling : ce.firstChild);
    if (dataFolder) ce.appendChild(dataFolder.element);

    return panel;
}

/** View: named views, orbit mode, orthographic, inertia, the data viewport's labels. */
function addViewFolder(app, page, panel) {
    const folder = panel.addFolder('View');
    folder.addDropdown('Camera', [...VIEWS], 'persp', (value) => page.motion.switchView(value));
    // The Data Centre orbit's pivot and the views it keeps per Outliner row (Kaveh 2026-11-27), off until chosen
    app.dataCentre = createDataCentre(app, { motion: page.motion });
    // The orbit as the dropdown shows it: Data Centre from the start (DEFAULT_ORBIT_MODE), on the plane and the globe
    // alike (Kaveh 2026-11-15: Blender's turntable, the camera's base parallel to the grid, over the poles)
    setOrbitMode(app, DEFAULT_ORBIT_MODE, page.pivot);
    folder.addDropdown('Orbit Mode', [...ORBIT_MODES], DEFAULT_ORBIT_MODE, (value) =>
        setOrbitMode(app, value, page.pivot)
    );
    // Every new project starts in it again (each example opened, File > New Project), as from the 40x exaggeration;
    // the user's pick lasts until then
    eventBus.on(ProjectEvents.NEW_PROJECT, () => {
        if (app.controls.focusMode === FOCUS_MODES[DEFAULT_ORBIT_MODE]) return;
        setOrbitMode(app, DEFAULT_ORBIT_MODE, page.pivot);
        panel.setValue('Orbit Mode', DEFAULT_ORBIT_MODE);
    });
    folder.addToggle('Orthographic', false, (value) => page.motion.setOrthographic(value));
    folder.addToggle('Camera Inertia', false, (value) => {
        app.controls.enableDamping = !!value;
    });
    const labels = page.labels;
    if (labels) {
        // The label in the 3-D view; the status bar's Position stays (Kaveh 2026-11-27: it moves the centre)
        folder.addToggle('Data viewport center', true, (value) => {
            labels.centerVisible = value;
            labels.update();
            app.requestRender?.(2);
        });
        folder.addToggle('Data viewport corners', true, (value) => {
            labels.cornersVisible = value;
            labels.update();
            app.requestRender?.(2);
        });
    }
    return folder;
}

/** Projection: the switch (app.setProjection) and the selected DEM's resolution and detail rows. */
function addProjectionFolder(app, panel) {
    const folder = panel.addFolder('Projection');
    folder.addDropdown('Projection', ['Planar', 'Spherical'], 'Planar', (value) =>
        app.setProjection(value.toLowerCase(), { user: true })
    );
    // How the terrain is drawn (Kaveh 2026-11-20): the Visible Patch (one level over what the camera sees; on the plane
    // its one-level window) or the Quadtree (GEBCO's own tiles, each at the level its distance needs); on both
    // projections from phase 5, each its own choice (the row shows and sets the projection shown's), one choice for
    // every DEM, not saved
    folder.addDropdown(
        'Acceleration Structure',
        [...GLOBE_STRUCTURES],
        structureOf(app, app.currentProjection ?? 'planar'),
        (value) => {
            setStructure(app, value, app.currentProjection === 'spherical' ? 'spherical' : 'planar');
            syncTypeGlobalRows(app, app.projectManager?.getActiveDataset?.(), ['Planar Detail', 'Sphere Detail']);
        }
    );

    // Data Resolution (the tile pyramid's level): the selected DEM's own
    // levels; levels 0-9 otherwise (WMS overlays)
    const zoomOptions = (min = 0, max = 9, tileSize = 256) => {
        const options = [{ value: 'auto', label: 'Auto (follow viewport)' }];
        for (let z = min; z <= max; z++) {
            options.push({ value: String(z), label: `Level ${z} (${tileSize * Math.pow(2, z)}px)` });
        }
        return options;
    };
    // The per-DEM rows act on the selected DEM (else the terrain)
    folder.addDropdown('Data Resolution', zoomOptions(), 'auto', (value) => {
        const demLayer = activeDemLayer(app);
        const dem = demLayer?.renderer;
        if (dem) {
            // The whole sphere has its own globe texture; the globe's patch takes levels as the plane (resync below),
            // its quadtree its own
            const sphere = dem.projection === 'spherical' && !dem._patch && !dem._quadtree;
            if (value === 'auto') {
                dem._userZoom = null; // re-enable auto-zoom
                // The globe back to its best level
                if (sphere) dem.setZoomForProjection(dem.globeLevel());
            } else {
                const zoom = Math.max(dem.minZoom, Math.min(dem.maxZoom, parseInt(value)));
                dem._userZoom = zoom;
                // The globe reloads at it (as far as its memory allows); the
                // plane takes it as far as the view allows (resync below)
                if (sphere) dem.setZoomForProjection(zoom);
            }
        }
        // WMS overlays' tiles follow the Data Resolution
        for (const [id, layer] of app.layers) {
            if (app.projectManager.getDataset(id)?.dataSpec !== DataSpec.WMS_OVERLAY) continue;
            layer.renderer.setDataResolution(value === 'auto' ? null : parseInt(value));
        }
        demLayer?.resync();
    });

    // Sphere Detail (the globe mesh's resolution)
    const tessOptions = TESS_LEVELS.map((seg, i) => {
        const level = i + 1;
        const idx = DEMTileRenderer.getTessellationIndexCount(level);
        const suffix = idx > DEMTileRenderer.MAX_SAFE_INDEX_COUNT ? '  ⚠' : '';
        return { value: String(level), label: `Level ${level} (${seg[0]}×${seg[1]})${suffix}` };
    });
    // False if the SphereGeometry alloc failed (Firefox JS-OOM at level 9+)
    const applyTessLevel = (level) => activeDemLayer(app)?.renderer?.setSphereTessellation(level) !== false;
    folder.addDropdown('Sphere Detail', tessOptions, '3', async (value) => {
        const level = parseInt(value);
        const indexCount = DEMTileRenderer.getTessellationIndexCount(level);
        if (indexCount <= DEMTileRenderer.MAX_SAFE_INDEX_COUNT) {
            applyTessLevel(level);
            return;
        }
        const [w, h] = TESS_LEVELS[level - 1];
        const safeLevel = DEMTileRenderer.getMaxSafeTessellationLevel();
        const [sw, sh] = TESS_LEVELS[safeLevel - 1];
        const decision = await PrismDialog.show({
            title: 'Tessellation Safety Guard',
            message:
                `Level ${level} (${w}×${h}) needs ~${Math.round(indexCount / 1e6)}M indices ` +
                `— WebGL caps near 30M. Likely outcome: Chrome crashes the tab; Firefox silently ` +
                `refuses the draw. Use the safe maximum Level ${safeLevel} (${sw}×${sh}) instead?`,
            buttons: [
                { label: `Use Level ${safeLevel} (safe)`, value: 'safe', primary: true },
                { label: 'Apply anyway (may crash)', value: 'force' },
            ],
        });
        const setDropdown = (lvl) => panel.controls.get('Sphere Detail')?.update(String(lvl));
        if (decision === 'force') {
            if (!applyTessLevel(level)) {
                // JS-side allocation failed (Firefox OOM at level 9+: 3.2GB index buffer).
                // Renderer state stayed valid via allocate-then-commit; fall back to safe level.
                await PrismDialog.show({
                    title: 'Tessellation Allocation Failed',
                    message:
                        `Level ${level} (${w}×${h}) exceeded available memory before reaching ` +
                        `the GPU. Reverting to safe Level ${safeLevel} (${sw}×${sh}).`,
                    buttons: [{ label: 'OK', value: 'ok', primary: true }],
                });
                setDropdown(safeLevel);
                applyTessLevel(safeLevel);
            }
        } else {
            setDropdown(safeLevel);
            applyTessLevel(safeLevel);
        }
    });

    // Planar Detail (the vertex density of the DEM's displacement)
    const planarTessOptions = DEMTileRenderer.PLANAR_TESS_PRESETS.map((p) => ({
        value: String(p.segs),
        label: p.label,
    }));
    folder.addDropdown('Planar Detail', planarTessOptions, '2047', (value) => {
        const demLayer = activeDemLayer(app);
        demLayer?.renderer.setPlanarTessellation(parseInt(value));
        demLayer?.resync();
    });

    // GPU Atlas (CPU displacement texture vs GPU tile atlas shader); without it no quadtree (nor the globe's patch):
    // the detail rows follow what then draws
    folder.addToggle('GPU Atlas', true, (enabled) => {
        activeDemLayer(app)?.renderer?.setUseAtlas(enabled);
        syncTypeGlobalRows(app, app.projectManager?.getActiveDataset?.(), ['Planar Detail', 'Sphere Detail']);
    });

    // The per-DEM rows show the selected DEM's own settings
    eventBus.on(ProjectEvents.ACTIVE_DATASET_CHANGED, () => {
        const dem = demLayerOf(app, app.projectManager.activeDatasetId)?.renderer;
        panel._updateDropdownOptions(
            'Data Resolution',
            dem ? zoomOptions(dem.minZoom, dem.maxZoom, dem.tileSize) : zoomOptions()
        );
        if (!dem) return;
        panel.setValue('Data Resolution', dem._userZoom != null ? String(dem._userZoom) : 'auto');
        panel.setValue('Planar Detail', String(dem.planarSegments));
        panel.setValue('Sphere Detail', String(dem._sphereTessellation));
        // The choice, not the path one render took (a view past the atlas falls back for that render only)
        panel.setValue('GPU Atlas', !!(dem._atlasWanted ?? dem.useAtlas));
    });
    return folder;
}

/** Lasso Tool: mode, vertices, start and clear. */
function addLassoFolder(app, panel) {
    const folder = panel.addFolder('Lasso Tool');
    folder.addDropdown('Mode', ['Polygonal', 'Freehand'], 'Polygonal', (value) => {
        if (!app.lassoTool) return;
        const mode = value.toLowerCase();
        app.lassoTool.setMode(mode);
        log.info('Lasso mode:', mode);
    });
    folder.addEditableSlider(
        'Max Vertices',
        3,
        64,
        1,
        8,
        (value) => {
            if (!app.lassoTool) return;
            // Re-resamples existing freehand paths
            app.lassoTool.setMaxVertices(value);
            log.debug('Max vertices set to:', value);
        },
        {
            onDragStart: () => app.lassoTool?.showOriginalFreehandPreview(true),
            onDragEnd: () => app.lassoTool?.showOriginalFreehandPreview(false),
        }
    );
    folder.addButton('Start Lasso', () => {
        if (!app.lassoTool) return;
        app.lassoTool.startDrawing();
        app.controls.enabled = false;
        log.info('Lasso tool activated');
    });
    folder.addButton('Clear Lasso', () => {
        if (app.lassoTool) {
            app.lassoTool.clear(); // resets all state, the creation plane included
            app.controls.enabled = true;
        }
        for (const [, layer] of app.layers.declaring('lasso')) layer.setLasso(null);
        log.info('Lasso cleared');
    });
}
