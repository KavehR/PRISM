/**
 * AppInitializer.js — Shared initialization sequence for renderers, controls,
 * event handlers, and render loop. Used by both prism-app and spin-offs so
 * that init logic is never duplicated.
 *
 * @license MIT
 */

import * as THREE from 'three';
import { createLogger } from '../utils/Logger.js';
import { eventBus } from '../utils/EventBus.js';
import { ControlPanel } from '../ui/components/ControlPanel.js';
import { ControlFactory } from '../ui/components/ControlFactory.js';
import { OutlinerPanel } from '../ui/panels/OutlinerPanel.js';
import { SpinoffPanel } from '../ui/panels/SpinoffPanel.js';
import { DockManager } from '../ui/DockManager.js';
import { applyDockableBehavior } from '../ui/mixins/DockablePanelMixin.js';
import { createBridgeForDataset, syncGlobalControls } from '../ui/bridges/ControlBridges.js';
import { projectManager, ProjectEvents } from '../project/ProjectManager.js';
import { Dataset, DataSpec, DatasetEvents } from '../project/Dataset.js';
import { GradientManager } from './GradientManager.js';
import { CLIP_CONTROL_LABELS } from './ClippingManager.js';

const log = createLogger('AppInitializer');

export class AppInitializer {
    /**
     * @param {Object} APP - Global APP state
     * @param {Object} config - Spin-off config from getSpinoffConfig()
     * @param {Object} modules - Shared module instances:
     *   { viewportManager, clippingManager, gradientManager, cornerLabels, layerSync }
     */
    constructor(APP, config, modules) {
        this.APP = APP;
        this.config = config;
        this.vm = modules.viewportManager;
        this.cm = modules.clippingManager;
        this.gm = modules.gradientManager;
        this.cl = modules.cornerLabels;
        this.ls = modules.layerSync;

        /** @private Active camera animation state (null when idle) */
        this._cameraAnim = null;
    }

    // ====================================================================
    // CAMERA ANIMATION (mirrors prism-app.html animateCameraTo system)
    // ====================================================================

    /**
     * Animate camera smoothly to a target state.
     * @param {Object} opts
     * @param {THREE.Vector3} [opts.position]   - end camera position
     * @param {THREE.Vector3} [opts.target]     - end orbit target
     * @param {THREE.Vector3} [opts.up]         - end up vector
     * @param {number}        [opts.duration]   - ms (default 300)
     * @param {boolean}       [opts.enableRotate] - set controls.enableRotate on completion
     * @param {Function}      [opts.onComplete] - called when animation finishes
     */
    animateCameraTo(opts) {
        const cam = this.APP.camera;
        const ctrl = this.APP.controls;

        this._cameraAnim = {
            startPos: cam.position.clone(),
            endPos: opts.position ? opts.position.clone() : cam.position.clone(),
            startTarget: ctrl.target.clone(),
            endTarget: opts.target ? opts.target.clone() : ctrl.target.clone(),
            startUp: cam.up.clone(),
            endUp: opts.up ? opts.up.clone() : cam.up.clone(),
            startTime: performance.now(),
            duration: opts.duration ?? 300,
            enableRotate: opts.enableRotate,
            onComplete: opts.onComplete,
        };

        ctrl.enabled = false;
    }

    /** Tick the camera animation (called each frame from render loop) */
    _tickCameraAnimation() {
        if (!this._cameraAnim) return;
        const a = this._cameraAnim;
        const elapsed = performance.now() - a.startTime;
        const t = Math.min(1, elapsed / a.duration);
        const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;

        this.APP.camera.position.lerpVectors(a.startPos, a.endPos, ease);
        this.APP.controls.target.lerpVectors(a.startTarget, a.endTarget, ease);
        this.APP.camera.up.lerpVectors(a.startUp, a.endUp, ease).normalize();
        this.APP.camera.lookAt(this.APP.controls.target);

        if (t >= 1) {
            this.APP.camera.position.copy(a.endPos);
            this.APP.controls.target.copy(a.endTarget);
            this.APP.camera.up.copy(a.endUp).normalize();
            this.APP.camera.lookAt(this.APP.controls.target);

            this.APP.controls.enabled = true;
            if (a.enableRotate !== undefined) {
                this.APP.controls.enableRotate = a.enableRotate;
            }
            this.APP.controls.update();
            if (a.onComplete) a.onComplete();
            this._cameraAnim = null;
        }
    }

    /**
     * Switch camera to a named view with smooth animation.
     * @param {string} view - persp|top|bottom|front|rear|left|right
     */
    switchCameraView(view) {
        log.info(`Switching camera view to: ${view}`);
        this.APP.currentView = view;

        const target = this.APP.controls.target.clone();
        const dist = this.APP.camera.position.distanceTo(target);

        const viewDirs = {
            persp: new THREE.Vector3(1, 0.75, 1).normalize(),
            top: new THREE.Vector3(0, 1, 0),
            bottom: new THREE.Vector3(0, -1, 0),
            front: new THREE.Vector3(0, 0, 1),
            rear: new THREE.Vector3(0, 0, -1),
            left: new THREE.Vector3(-1, 0, 0),
            right: new THREE.Vector3(1, 0, 0),
        };
        const upVectors = {
            persp: new THREE.Vector3(0, 1, 0),
            top: new THREE.Vector3(0, 0, -1),
            bottom: new THREE.Vector3(0, 0, 1),
            front: new THREE.Vector3(0, 1, 0),
            rear: new THREE.Vector3(0, 1, 0),
            left: new THREE.Vector3(0, 1, 0),
            right: new THREE.Vector3(0, 1, 0),
        };

        const dir = viewDirs[view] || viewDirs.persp;
        const endPos = target.clone().addScaledVector(dir, dist);
        const endUp = (upVectors[view] || upVectors.persp).clone();

        this.animateCameraTo({
            position: endPos,
            target,
            up: endUp,
            duration: 400,
            enableRotate: view === 'persp',
        });
    }

    // ====================================================================
    // COASTLINE RENDERER
    // ====================================================================

    async initCoastlineRenderer() {
        const APP = this.APP;
        const { CoastlineRenderer } = await import('../rendering/renderers/CoastlineRenderer.js');
        APP.coastlineRenderer = new CoastlineRenderer(APP.scene, {
            color: 0xffffff,
            opacity: 0.8,
            lineWidth: 1.0,
            yOffset: 0.251,
        });
        try {
            const basePath = this.config._basePath || '/prism/';
            await APP.coastlineRenderer.loadData(basePath + 'data/coastlines.json');
            log.info('Coastlines loaded');
        } catch (e) {
            log.error('Failed to load coastlines:', e);
        }
        APP.coastlineRenderer.init(APP.camera);
        APP.coastlineRenderer.setMeshScale(APP.VOLUME_SCALE.x, APP.VOLUME_SCALE.z);
        APP.coastlineRenderer.setPlanarYOffset(0.251);
        APP.coastlineRenderer.setVisible(true);
    }

    // ====================================================================
    // DEM RENDERER
    // ====================================================================

    async initDEMRenderers() {
        const APP = this.APP;
        const config = this.config;
        const demDatasets = (config.datasets || []).filter((d) => d.included && d.dataSpec === DataSpec.DEM_TILED);
        const gebco = demDatasets.find((d) => d.name.toLowerCase().includes('gebco'));
        if (!gebco) return;

        const basePath = config._basePath || '/prism/';
        const vp = config.viewport || {};
        const centerLat = vp.latMin != null && vp.latMax != null ? (vp.latMin + vp.latMax) / 2 : 34.5;
        const centerLon = vp.lonMin != null && vp.lonMax != null ? (vp.lonMin + vp.lonMax) / 2 : 33.0;

        const { DEMTileRenderer } = await import('../rendering/renderers/DEMTileRenderer.js');
        APP.demRendererGEBCO = new DEMTileRenderer(APP.scene, {
            planeSize: 1024,
            tileSize: 256,
            initialZoom: 3,
            folder: basePath + (gebco.dataSource?.tileFolder || 'data/GEBCO_2024_tile_lz4'),
            coordinateScale: 1 / 1024,
        });
        APP.demRendererGEBCO.init(APP.camera);
        APP.activeDEMRenderer = APP.demRendererGEBCO;

        // IMMEDIATELY hide — before async loadMetadata (Firefox 3s visibility fix)
        APP.demRendererGEBCO._datasetVisible = false;
        if (APP.demRendererGEBCO.planeMesh) {
            APP.demRendererGEBCO.planeMesh.visible = false;
            APP.demRendererGEBCO.planeMesh.frustumCulled = false;
        }

        try {
            await APP.demRendererGEBCO.loadMetadata(
                basePath + (gebco.dataSource?.metadataPath || 'data/GEBCO_2024_metadata.json')
            );
            APP.demRendererGEBCO.settings.rescaleY = 0.005;
            APP.demRendererGEBCO.planeMaterial.uniforms.rescaleY.value = 0.005;
            APP.demRendererGEBCO.settings.sphericalRescaleY = 0.000005;
            APP.demRendererGEBCO._baseRescaleY = 0.005;
            APP.demRendererGEBCO._baseSphericalRescaleY = 0.000005;

            // Pre-compute optimal planeSize for zoom 8 (prevents tile location jump)
            const dem = APP.demRendererGEBCO;
            const savedZoom = dem.zoom;
            dem.zoom = 8;
            const optimalSize = dem._computeOptimalSnapshotSize();
            dem.zoom = savedZoom;
            if (optimalSize !== dem.planeSize) {
                dem._lastResolutionChangeTime = 0;
                dem._updateSnapshotResolution(optimalSize);
            }

            dem.centerOnLatLon(centerLat, centerLon, 8);
            dem._userZoom = 8;

            if (typeof dem.setAlignmentOffset === 'function') {
                dem.setAlignmentOffset(-1, -1);
            }

            // Reveal after first tile render
            const updateDEM = () => this.ls.updateDEMTrackingPosition();
            dem.onTilesRendered = () => {
                if (!dem.planeMesh) return;
                const y = dem.planeMesh.position.y;
                dem.planeMesh.position.set(0, y, 0);
                if (!dem._datasetVisible) {
                    dem._datasetVisible = true;
                    updateDEM();
                    if (APP.currentProjection === 'planar') dem.planeMesh.visible = true;
                }
            };

            log.info('GEBCO DEM loaded');
        } catch (e) {
            log.error('Failed to load GEBCO:', e);
        }
    }

    // ====================================================================
    // TRACKING RENDERER
    // ====================================================================

    async initTrackingRenderer() {
        const APP = this.APP;
        const config = this.config;
        const trackDs = (config.datasets || []).find((d) => d.included && d.dataSpec === DataSpec.TRACKING_DATA);
        if (!trackDs) return;

        const basePath = config._basePath || '/prism/';
        const path = trackDs.dataSource?.path || 'data/tracking.csv';

        const { TrackingRenderer } = await import('../rendering/renderers/TrackingRenderer.js');
        APP.trackingRenderer = new TrackingRenderer(APP.scene, { yOffset: 0.252 });
        APP.trackingRenderer.init();
        try {
            const loaded = await APP.trackingRenderer.loadData(basePath + path);
            if (loaded) {
                APP.trackingRenderer.dataLoader = APP.trackingRenderer._dataLoader || APP.trackingRenderer.dataLoader;
                APP.trackingRenderer.setProgress(0);
                this.ls.updateDEMTrackingPosition();
                log.info('Tracking data loaded');
            }
        } catch (e) {
            log.error('Failed to load tracking data:', e);
        }
    }

    initTrackingTooltip() {
        const APP = this.APP;
        const raycaster = new THREE.Raycaster();
        raycaster.params.Points.threshold = 0.008;
        const mouse = new THREE.Vector2();
        const tooltip = document.getElementById('tracking-tooltip');
        if (!tooltip) return;

        let lastHover = 0;
        document.addEventListener('mousemove', (e) => {
            const now = Date.now();
            if (now - lastHover < 50) return;
            lastHover = now;
            if (!APP.trackingRenderer?.root?.visible) {
                tooltip.style.display = 'none';
                return;
            }

            mouse.x = (e.clientX / window.innerWidth) * 2 - 1;
            mouse.y = -(e.clientY / window.innerHeight) * 2 + 1;
            raycaster.setFromCamera(mouse, APP.camera);
            raycaster.params.Points.threshold = 0.004 * APP.camera.position.length();

            const pointObjects = [];
            APP.trackingRenderer.root.traverse((c) => {
                if (c.isPoints && c.visible) pointObjects.push(c);
            });
            const intersects = raycaster.intersectObjects(pointObjects, false);

            if (intersects.length === 0) {
                tooltip.style.display = 'none';
                return;
            }
            const hit = intersects[0];
            const individual = APP.trackingRenderer._individuals?.find((ind) => ind.dotsMesh === hit.object);
            if (!individual?.records?.[hit.index]) {
                tooltip.style.display = 'none';
                return;
            }

            const rec = individual.records[hit.index];
            tooltip.innerHTML = `<b style="color:#4fc3f7">${individual.key}</b><br>
                ${rec.datetime ? new Date(rec.datetime).toLocaleString() : ''}<br>
                Lat: ${rec.lat?.toFixed(4)} Lon: ${rec.lon?.toFixed(4)}`;
            tooltip.style.display = 'block';
            tooltip.style.left = e.clientX + 15 + 'px';
            tooltip.style.top = e.clientY + 15 + 'px';
        });
    }

    async initTimelineComponents() {
        const APP = this.APP;
        const { TimelinePanel } = await import('../ui/panels/TimelinePanel.js');
        const { TimelineAnimator } = await import('../rendering/controllers/TimelineAnimator.js');

        APP.timelinePanel = new TimelinePanel(document.body, {
            duration: this.config.timeline?.duration || 45,
            speed: 1.0,
            onProgressChange: (progress) => {
                if (APP.trackingRenderer) APP.trackingRenderer.setProgress(progress);
            },
        });
        if (APP.trackingRenderer?.dataLoader) {
            const timeRange = APP.trackingRenderer.dataLoader.getTimeRange();
            if (timeRange) APP.timelinePanel.setTimeRange(timeRange);
        }
        APP.timelinePanel.hide();

        APP.timelineAnimator = new TimelineAnimator({
            duration: this.config.timeline?.duration || 45,
            speed: 1.0,
            loop: false,
        });
        if (APP.trackingRenderer) {
            APP.timelineAnimator.registerRenderer(APP.trackingRenderer);
        }
        APP.timelineAnimator.setTimelinePanel(APP.timelinePanel);

        // Register timeline as dockable (layout applied later by _applyDockLayout)
        if (APP.dockManager) {
            APP.dockManager.registerPanel(APP.timelinePanel);
            applyDockableBehavior(APP.timelinePanel, APP.dockManager);
            if (APP.timelinePanel._closeBtn) {
                const minBtn = APP.timelinePanel.headerElement.querySelector('.dock-minimize-btn');
                if (minBtn) APP.timelinePanel._closeBtn.before(minBtn);
                const emptyContainer = APP.timelinePanel.headerElement.querySelector('.dock-panel-buttons');
                if (emptyContainer && emptyContainer.children.length === 0) emptyContainer.remove();
            }
        }
    }

    // ====================================================================
    // S-111 SURFACE CURRENTS
    // ====================================================================

    async initS111Renderer() {
        const APP = this.APP;
        const config = this.config;
        const s111Datasets = (config.datasets || []).filter((d) => d.included && d.dataSpec === DataSpec.S111_CURRENT);
        if (s111Datasets.length === 0) return;

        const { S111Renderer } = await import('../rendering/renderers/S111Renderer.js');
        const s111 = new S111Renderer(APP);
        APP.s111Renderer = s111;

        const ds = s111Datasets[0];
        const src = ds.dataSource || {};
        const basePath = (config._basePath || '/prism/') + (src.basePath || 'data/IHO/converted/');
        const files = src.files || [];

        if (files.length === 0) {
            log.warn('S-111: no files in dataSource');
            return;
        }

        try {
            s111.clearLayers();
            for (const f of files) {
                const [meta, buf] = await Promise.all([
                    fetch(basePath + f + '.json').then((r) => r.json()),
                    fetch(basePath + f + '.bin').then((r) => r.arrayBuffer()),
                ]);
                const f32 = new Float32Array(buf);
                const frameSize = meta.grid.nLon * meta.grid.nLat;
                const steps = meta.time.steps;
                s111.visualize(meta, f32.subarray(0, steps * frameSize), f32.subarray(steps * frameSize), f);
            }
            s111.finalizeImport(
                s111.layers.map((l) => ({
                    meta: l.meta,
                    speed: null,
                    direction: null,
                    candidate: { name: l.candidateName },
                }))
            );
            s111.initTooltip();
            log.info(`S-111 loaded: ${s111.layers.length} layers`);
        } catch (e) {
            log.error('S-111 init failed:', e);
        }
    }

    // ====================================================================
    // S-102 BATHYMETRIC SURFACE
    // ====================================================================

    async initS102Surface() {
        const APP = this.APP;
        const config = this.config;
        const s102Datasets = (config.datasets || []).filter(
            (d) => d.included && d.dataSpec === DataSpec.S102_BATHYMETRY
        );
        if (s102Datasets.length === 0) return;

        const ds = s102Datasets[0];
        const src = ds.dataSource || {};
        const basePath = config._basePath || '/prism/';
        const jsonUrl = basePath + (src.jsonUrl || 'data/IHO/converted/s102_bathy.json');

        try {
            const { loadS102 } = await import('../data/loaders/S102Loader.js');
            const result = await loadS102({ jsonUrl });
            this._visualizeS102(result.meta, result.data);
            log.info('S-102 loaded');
        } catch (e) {
            log.error('S-102 init failed:', e);
        }
    }

    _visualizeS102(meta, data) {
        const APP = this.APP;
        const { nLon, nLat } = meta.grid;
        const noData = meta.noDataValue;

        const elevTex = new THREE.DataTexture(data, nLon, nLat, THREE.RedFormat, THREE.FloatType);
        elevTex.minFilter = THREE.LinearFilter;
        elevTex.magFilter = THREE.LinearFilter;
        elevTex.wrapS = THREE.ClampToEdgeWrapping;
        elevTex.wrapT = THREE.ClampToEdgeWrapping;
        elevTex.needsUpdate = true;

        const gradTex = this._createBathyGradientTexture();

        this._s102Material = new THREE.ShaderMaterial({
            uniforms: {
                elevationMap: { value: elevTex },
                rampTexture: { value: gradTex },
                elevMin: { value: meta.depth.min },
                elevMax: { value: meta.depth.max },
                rescaleY: { value: 0.02 },
                noDataValue: { value: noData },
                texSize: { value: new THREE.Vector2(nLon, nLat) },
            },
            vertexShader: this._ihoVertexShader(),
            fragmentShader: this._ihoFragmentShader(1.0),
            side: THREE.DoubleSide,
            transparent: true,
            depthWrite: true,
        });

        const segs = 512;
        const aspect = nLon / nLat;
        const geom = new THREE.PlaneGeometry(1, 1, segs, Math.round(segs / aspect));
        this._s102Mesh = new THREE.Mesh(geom, this._s102Material);
        this._s102Mesh.rotation.x = -Math.PI / 2;
        this._s102Mesh.position.y = 0.253;
        this._s102Mesh.frustumCulled = false;
        this._s102Mesh.visible = false;
        this._s102Mesh.name = 's102-bathymetry';
        this._s102Meta = meta;

        APP.scene.add(this._s102Mesh);
        this._updateS102Position();
    }

    _updateS102Position() {
        if (!this._s102Mesh || !this._s102Meta) return;
        const s111 = this.APP.s111Renderer;
        if (!s111) return;
        const { west, east, south, north } = this._s102Meta.bounds;
        s111.refreshScale();
        const x1 = s111.lonToSceneX(west),
            x2 = s111.lonToSceneX(east);
        const z1 = s111.latToSceneZ(north),
            z2 = s111.latToSceneZ(south);
        const w = Math.abs(x2 - x1),
            h = Math.abs(z2 - z1);
        this._s102Mesh.position.x = (x1 + x2) / 2;
        this._s102Mesh.position.z = (z1 + z2) / 2;
        this._s102Mesh.scale.set(w, h, w);
        if (this._s102Material && w > 0) {
            this._s102Material.uniforms.rescaleY.value = this._ihoMatchedRescaleY(w);
        }
    }

    // ====================================================================
    // S-104 WATER LEVEL (animated displacement surface)
    // ====================================================================

    async initS104Surface() {
        const APP = this.APP;
        const config = this.config;
        const s104Datasets = (config.datasets || []).filter(
            (d) => d.included && d.dataSpec === DataSpec.S104_WATER_LEVEL
        );
        if (s104Datasets.length === 0) return;

        this._s104Layers = [];
        const ds = s104Datasets[0];
        const src = ds.dataSource || {};
        const basePath = (config._basePath || '/prism/') + (src.basePath || 'data/IHO/converted/');
        const files = src.files || [];

        if (files.length === 0) {
            log.warn('S-104: no files in dataSource');
            return;
        }

        try {
            const { loadS104 } = await import('../data/loaders/S104Loader.js');
            const gradTex = this._createWaterLevelGradientTexture();

            for (const f of files) {
                const result = await loadS104({ jsonUrl: basePath + f + '.json' });
                this._visualizeS104Layer(result.meta, result.data, f, gradTex);
            }

            // Wire timeline adapter
            if (APP.timelineAnimator) {
                const layers = this._s104Layers;
                APP._s104TimelineAdapter = {
                    setProgress(progress) {
                        for (const layer of layers) {
                            if (!layer.mesh.visible) continue;
                            const step = Math.min(Math.floor(progress * layer.steps), layer.steps - 1);
                            layer.setStep(step);
                        }
                    },
                };
                APP.timelineAnimator.registerRenderer(APP._s104TimelineAdapter);
            }
            log.info(`S-104 loaded: ${this._s104Layers.length} layers`);
        } catch (e) {
            log.error('S-104 init failed:', e);
        }
    }

    _visualizeS104Layer(meta, data, candidateName, gradTex) {
        const APP = this.APP;
        const { nLon, nLat } = meta.grid;
        const steps = meta.time.steps;
        const frameSize = nLon * nLat;
        const noData = meta.noDataValue;

        const frame0 = new Float32Array(frameSize);
        frame0.set(data.subarray(0, frameSize));
        const elevTex = new THREE.DataTexture(frame0, nLon, nLat, THREE.RedFormat, THREE.FloatType);
        elevTex.minFilter = THREE.LinearFilter;
        elevTex.magFilter = THREE.LinearFilter;
        elevTex.wrapS = THREE.ClampToEdgeWrapping;
        elevTex.wrapT = THREE.ClampToEdgeWrapping;
        elevTex.needsUpdate = true;

        const material = new THREE.ShaderMaterial({
            uniforms: {
                elevationMap: { value: elevTex },
                rampTexture: { value: gradTex },
                elevMin: { value: meta.height.min },
                elevMax: { value: meta.height.max },
                rescaleY: { value: 0.02 },
                noDataValue: { value: noData },
                texSize: { value: new THREE.Vector2(nLon, nLat) },
            },
            vertexShader: this._ihoVertexShader(),
            fragmentShader: this._ihoFragmentShader(0.85),
            side: THREE.DoubleSide,
            transparent: true,
            depthWrite: true,
        });

        const geom = new THREE.PlaneGeometry(1, 1, nLon, nLat);
        const mesh = new THREE.Mesh(geom, material);
        mesh.rotation.x = -Math.PI / 2;
        mesh.position.y = 0.254;
        mesh.frustumCulled = false;
        mesh.visible = false;

        APP.scene.add(mesh);

        const s111 = APP.s111Renderer;
        const { west, east, south, north } = meta.bounds;
        const layer = {
            mesh,
            material,
            elevTex,
            data,
            meta,
            steps,
            frameSize,
            currentStep: 0,
            candidateName: candidateName || '',
            geoBounds: { west, east, south, north },
            reposition() {
                if (!s111) return;
                s111.refreshScale();
                const x1 = s111.lonToSceneX(west),
                    x2 = s111.lonToSceneX(east);
                const z1 = s111.latToSceneZ(north),
                    z2 = s111.latToSceneZ(south);
                const w = Math.abs(x2 - x1),
                    h = Math.abs(z2 - z1);
                mesh.position.x = (x1 + x2) / 2;
                mesh.position.z = (z1 + z2) / 2;
                mesh.scale.set(w, h, w);
            },
            setStep(step) {
                if (step === this.currentStep) return;
                this.currentStep = step;
                const off = step * frameSize;
                frame0.set(data.subarray(off, off + frameSize));
                elevTex.needsUpdate = true;
            },
        };
        layer.reposition();
        this._s104Layers.push(layer);
    }

    // ====================================================================
    // TS WATER COLUMN (Tropical Signals)
    // ====================================================================

    async initTSRenderer() {
        const APP = this.APP;
        const config = this.config;
        const tsDatasets = (config.datasets || []).filter((d) => d.included && d.dataSpec === DataSpec.TS_WATER_COLUMN);
        if (tsDatasets.length === 0) return;

        const { TSRenderer } = await import('../rendering/renderers/TSRenderer.js');
        const ts = new TSRenderer(APP);
        APP.tsRenderer = ts;

        // Backward-compat delegates (consumed by ControlBridges)
        APP.setTSHeightExaggeration = (f) => ts.setHeightExaggeration(f);
        APP.setTSInterpolation = (m) => ts.setInterpolation(m);
        APP.applyTSValueAll = (childIds, controlId, value) => ts.applyValueAll(childIds, controlId, value);
        APP._getTSActiveData = () => ts.getActiveData();
        APP.setTSActivePeriod = (datasetId, periodIdx) => ts.setActivePeriod(datasetId, periodIdx);

        const basePath = config._basePath || '/prism/';
        for (const ds of tsDatasets) {
            const src = ds.dataSource || {};
            if (src.jsonFile) {
                try {
                    await ts.loadStation(src.jsonFile);
                } catch (e) {
                    log.error(`TS station ${ds.name} failed:`, e);
                }
            }
        }
        log.info(`TS loaded: ${Object.keys(ts.stations).length} stations`);
    }

    // ====================================================================
    // IHO SHARED HELPERS (shaders + gradient textures)
    // ====================================================================

    _ihoVertexShader() {
        return `
            uniform sampler2D elevationMap;
            uniform float elevMin, elevMax, rescaleY, noDataValue;
            uniform vec2 texSize;
            varying float vElevation;
            varying vec3 vNormal;
            varying vec2 vUv;
            void main() {
                vUv = uv;
                float elev = texture2D(elevationMap, uv).r;
                bool isNoData = elev < (noDataValue + 1.0);
                float clamped = clamp(elev, elevMin, elevMax);
                vElevation = isNoData ? -1.0 : (clamped - elevMin) / (elevMax - elevMin);
                vec3 pos = position;
                pos.z = isNoData ? 0.0 : clamped * rescaleY;
                float dx = 1.0 / texSize.x, dy = 1.0 / texSize.y;
                float l = texture2D(elevationMap, uv - vec2(dx, 0.0)).r;
                float r = texture2D(elevationMap, uv + vec2(dx, 0.0)).r;
                float u = texture2D(elevationMap, uv - vec2(0.0, dy)).r;
                float d = texture2D(elevationMap, uv + vec2(0.0, dy)).r;
                if (l < noDataValue + 1.0) l = elev;
                if (r < noDataValue + 1.0) r = elev;
                if (u < noDataValue + 1.0) u = elev;
                if (d < noDataValue + 1.0) d = elev;
                vNormal = normalMatrix * normalize(vec3((l - r) * rescaleY, 2.0, (u - d) * rescaleY));
                gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
            }`;
    }

    _ihoFragmentShader(alphaMultiplier = 1.0) {
        const alphaLine =
            alphaMultiplier < 1.0
                ? `gl_FragColor = vec4(color.rgb, color.a * ${alphaMultiplier.toFixed(2)});`
                : 'gl_FragColor = color;';
        return `
            uniform sampler2D rampTexture;
            varying float vElevation;
            varying vec3 vNormal;
            varying vec2 vUv;
            void main() {
                if (vElevation < 0.0) discard;
                vec4 color = texture2D(rampTexture, vec2(vElevation, 0.5));
                vec3 lightDir = normalize(vec3(0.5, 1.0, 0.3));
                float diffuse = max(dot(normalize(vNormal), lightDir), 0.0);
                color.rgb *= 0.3 + diffuse * 0.7;
                ${alphaLine}
            }`;
    }

    _createBathyGradientTexture() {
        const W = 256,
            d = new Uint8Array(W * 4);
        const S = [
            [0.0, 10, 20, 60],
            [0.15, 20, 50, 120],
            [0.3, 30, 80, 160],
            [0.45, 50, 120, 190],
            [0.55, 80, 160, 210],
            [0.65, 120, 195, 225],
            [0.72, 180, 220, 200],
            [0.8, 200, 195, 140],
            [0.9, 180, 160, 100],
            [1.0, 150, 130, 80],
        ];
        for (let i = 0; i < W; i++) {
            const t = i / (W - 1);
            let a = S[0],
                b = S[S.length - 1];
            for (let j = 0; j < S.length - 1; j++) {
                if (t >= S[j][0] && t <= S[j + 1][0]) {
                    a = S[j];
                    b = S[j + 1];
                    break;
                }
            }
            const f = b[0] === a[0] ? 0 : (t - a[0]) / (b[0] - a[0]);
            const p = i * 4;
            d[p] = Math.round(a[1] + (b[1] - a[1]) * f);
            d[p + 1] = Math.round(a[2] + (b[2] - a[2]) * f);
            d[p + 2] = Math.round(a[3] + (b[3] - a[3]) * f);
            d[p + 3] = 255;
        }
        const tex = new THREE.DataTexture(d, W, 1, THREE.RGBAFormat);
        tex.needsUpdate = true;
        return tex;
    }

    _createWaterLevelGradientTexture() {
        const W = 256,
            d = new Uint8Array(W * 4);
        const S = [
            [0.0, 10, 30, 100],
            [0.2, 20, 60, 150],
            [0.4, 40, 100, 190],
            [0.6, 70, 150, 210],
            [0.8, 110, 190, 230],
            [1.0, 160, 220, 250],
        ];
        for (let i = 0; i < W; i++) {
            const t = i / (W - 1);
            let a = S[0],
                b = S[S.length - 1];
            for (let j = 0; j < S.length - 1; j++) {
                if (t >= S[j][0] && t <= S[j + 1][0]) {
                    a = S[j];
                    b = S[j + 1];
                    break;
                }
            }
            const f = b[0] === a[0] ? 0 : (t - a[0]) / (b[0] - a[0]);
            const p = i * 4;
            d[p] = Math.round(a[1] + (b[1] - a[1]) * f);
            d[p + 1] = Math.round(a[2] + (b[2] - a[2]) * f);
            d[p + 2] = Math.round(a[3] + (b[3] - a[3]) * f);
            d[p + 3] = 210;
        }
        const tex = new THREE.DataTexture(d, W, 1, THREE.RGBAFormat);
        tex.needsUpdate = true;
        return tex;
    }

    _ihoMatchedRescaleY(meshScaleZ) {
        const gebco = this.APP.demRendererGEBCO;
        if (gebco?.planeMesh && meshScaleZ > 0) {
            const gRescale = gebco.settings?.rescaleY || 0.005;
            const gScaleZ = gebco.planeMesh.scale.z || 1;
            return ((gRescale * gScaleZ) / meshScaleZ) * (this._ihoElevExag || 1.0);
        }
        return 0.0001 * (this._ihoElevExag || 1.0);
    }

    // ====================================================================
    // VOLUME RENDERER
    // ====================================================================

    initVolumeRenderer() {
        const APP = this.APP;
        const { VolumeRenderer } = APP._VolumeRenderer || {};
        if (!VolumeRenderer) {
            log.warn('VolumeRenderer not available');
            return;
        }
        APP.volumeRenderer = new VolumeRenderer(APP.scene, { projection: 'planar', steps: 150 });
        APP.volumeRenderer.init(APP.camera);
        if (APP.gradientTexture) APP.volumeRenderer.setGradientTexture(APP.gradientTexture);
        APP.volumeRenderer.visible = false;
        log.info('VolumeRenderer initialized');
    }

    async loadVolumeData() {
        const APP = this.APP;
        const config = this.config;
        const volDs = (config.datasets || []).find((d) => d.included && d.dataSpec === DataSpec.VOLUMETRIC_3D);
        if (!volDs || !APP.volumeRenderer) return;

        const basePath = config._basePath || '/prism/';
        const path = volDs.dataSource?.path || 'data/sat_world.bin';
        const vp = config.viewport || {};

        try {
            const response = await fetch(basePath + path);
            if (!response.ok) throw new Error('HTTP ' + response.status);
            const arrayBuffer = await response.arrayBuffer();
            const headerView = new DataView(arrayBuffer);
            const dataCount = headerView.getUint32(0, true);
            const data = new Float32Array(arrayBuffer, 4);

            let min = Infinity,
                max = -Infinity;
            for (let i = 0; i < data.length; i++) {
                if (data[i] < min) min = data[i];
                if (data[i] > max) max = data[i];
            }
            const range = max - min;
            APP.worldData = new Float32Array(data.length);
            if (range > 0.001) {
                for (let i = 0; i < data.length; i++) APP.worldData[i] = (data[i] - min) / range;
            } else {
                APP.worldData.set(data);
            }

            this.vm.setViewportFromGeo(vp.lonMin ?? 29, vp.lonMax ?? 37, vp.latMin ?? 32, vp.latMax ?? 37);
            const vpData = this.vm.extractViewportData();
            const dims = APP.viewportSize;

            APP.volumeTexture = new THREE.Data3DTexture(vpData, dims.x, dims.y, dims.z);
            APP.volumeTexture.format = THREE.RedFormat;
            APP.volumeTexture.type = THREE.FloatType;
            APP.volumeTexture.minFilter = THREE.LinearFilter;
            APP.volumeTexture.magFilter = THREE.LinearFilter;
            APP.volumeTexture.unpackAlignment = 1;
            APP.volumeTexture.needsUpdate = true;

            APP.volumeRenderer.setVolumeTexture(APP.volumeTexture);
            if (APP.volumeRenderer.root) APP.volumeRenderer.root.visible = true;
            if (APP.volumeRenderer.meshPlanar) {
                APP.volumeRenderer.meshPlanar.visible = true;
                APP.volumeRenderer.meshPlanar.position.set(0, 0, 0);
            }
            APP.volumeRenderer.setRangeMin(0.0);
            APP.volumeRenderer.setRangeMax(1.0);
            if (APP.gradientTexture) APP.volumeRenderer.setGradientTexture(APP.gradientTexture);
            APP.volumeRenderer.setProjection('planar');

            // Spherical texture (full world for projection switching)
            APP.sphericalTexture = new THREE.Data3DTexture(
                APP.worldData,
                APP.WORLD_SIZE.x,
                APP.WORLD_SIZE.y,
                APP.WORLD_SIZE.z
            );
            APP.sphericalTexture.format = THREE.RedFormat;
            APP.sphericalTexture.type = THREE.FloatType;
            APP.sphericalTexture.minFilter = THREE.LinearFilter;
            APP.sphericalTexture.magFilter = THREE.LinearFilter;
            APP.sphericalTexture.unpackAlignment = 1;
            APP.sphericalTexture.needsUpdate = true;

            this.vm.updateMeshScale();
            log.info('Volume data loaded:', dims);
        } catch (e) {
            log.error('Failed to load volume data:', e);
        }
    }

    // ====================================================================
    // CONTROL PANEL
    // ====================================================================

    initControlPanel() {
        const APP = this.APP;
        const gs = this.config.globalSettings || {};
        const sectionOff = this.config.sections?.globalSettings === false;

        APP.controlPanel = new ControlPanel({ title: 'Visualization Controls' });
        APP.controlPanel.mount(document.body);
        APP.controlFactory = new ControlFactory(APP.controlPanel);

        // View folder (skip if camera excluded)
        if (!sectionOff && gs.camera !== undefined) {
            const viewFolder = APP.controlPanel.addFolder('View');
            viewFolder.addDropdown(
                'Camera',
                ['persp', 'top', 'bottom', 'front', 'rear', 'left', 'right'],
                'persp',
                (val) => {
                    this.switchCameraView(val);
                }
            );
        }

        // Projection folder (skip if projection excluded)
        if (!sectionOff && gs.projection !== undefined) {
            const projFolder = APP.controlPanel.addFolder('Projection');
            projFolder.addDropdown('Projection', ['Planar', 'Spherical'], 'Planar', (val) => {
                const mode = val.toLowerCase();
                APP.currentProjection = mode;
                if (APP.volumeRenderer) {
                    if (mode === 'spherical' && APP.sphericalTexture) {
                        APP.volumeRenderer.setVolumeTexture(APP.sphericalTexture);
                    } else if (mode === 'planar' && APP.volumeTexture) {
                        APP.volumeRenderer.setVolumeTexture(APP.volumeTexture);
                    }
                    APP.volumeRenderer.setProjection(mode);
                }
                if (APP.coastlineRenderer) APP.coastlineRenderer.setProjection(mode);
                if (APP.demRendererGEBCO) APP.demRendererGEBCO.setProjection(mode);
                if (APP.trackingRenderer) APP.trackingRenderer.setProjection(mode);
                this.cm.updateFromGeo();
                log.info('Projection changed to:', mode);
            });
        }

        // Clipping folder (skip if entire global settings section excluded)
        if (!sectionOff) {
            this.cm.createFolder(APP.controlPanel, {
                initialWest: APP.clipping.west,
                initialEast: APP.clipping.east,
                initialSouth: APP.clipping.south,
                initialNorth: APP.clipping.north,
            });
        }

        // Outliner + Dock (panels registered here; layout applied later by _applyDockLayout)
        APP.outlinerPanel = new OutlinerPanel(document.body);
        APP.dockManager = new DockManager('canvas-container', () => {});
        APP.dockManager.registerPanel(APP.controlPanel);
        applyDockableBehavior(APP.controlPanel, APP.dockManager);
        APP.dockManager.registerPanel(APP.outlinerPanel);
        applyDockableBehavior(APP.outlinerPanel, APP.dockManager);

        // TODO: Spin-off from spin-off — needs config filtering before re-enabling
        // APP.spinoffPanel = new SpinoffPanel(document.body, { appRef: APP });
    }

    // ====================================================================
    // EVENT LISTENERS
    // ====================================================================

    initEventListeners() {
        const APP = this.APP;

        eventBus.on(ProjectEvents.ACTIVE_DATASET_CHANGED, ({ datasetId }) => {
            const dataset = projectManager.getDataset(datasetId);
            if (!dataset || !APP.controlFactory) return;
            APP.controlFactory.clearSchemaFolders();
            let schema = dataset.getControlSchema();

            // Filter out excluded controls and groups based on spin-off config
            const configDs = (this.config.datasets || []).find((d) => d.name === dataset.name);
            if (configDs) {
                // Filter individual controls
                if (configDs.controls) {
                    const excluded = new Set(configDs.controls.filter((c) => !c.included).map((c) => c.id));
                    if (excluded.size > 0) {
                        schema = schema.filter((c) => !excluded.has(c.id));
                    }
                }
                // Filter entire groups
                if (configDs.excludedGroups?.length > 0) {
                    const excludedGroups = new Set(configDs.excludedGroups);
                    schema = schema.filter((c) => !excludedGroups.has(c.group));
                }
            }

            const bridge = createBridgeForDataset(APP, dataset);
            APP.controlFactory.buildFromSchema(schema, dataset, bridge);
            syncGlobalControls(APP, dataset);

            // Show/hide clipping folder per-dataset
            const clipFolder = APP.controlPanel?.getFolder?.('Geographic Clipping');
            if (clipFolder?.element) {
                clipFolder.element.style.display = configDs?.clippingExcluded ? 'none' : '';

                // Show/hide individual clipping controls
                const excludedClip = new Set(configDs?.excludedClipControls || []);
                for (const [dir, label] of Object.entries(CLIP_CONTROL_LABELS)) {
                    const ctrl = APP.controlPanel.controls.get(label);
                    const row = ctrl?.element?.closest('.prism-control-row');
                    if (row) row.style.display = excludedClip.has(dir) ? 'none' : '';
                }
            }
        });

        eventBus.on(DatasetEvents.VISIBILITY_CHANGED, ({ datasetId, visible }) => {
            if (datasetId === APP.volumeDatasetId && APP.volumeRenderer) {
                APP.volumeRenderer.setDatasetVisible(visible);
            }
            if (datasetId === APP.coastlineDatasetId && APP.coastlineRenderer) {
                APP.coastlineRenderer.setVisible(visible);
            }
            if (datasetId === APP.gebcoDatasetId && APP.demRendererGEBCO) {
                APP.demRendererGEBCO._datasetVisible = visible;
                if (!visible) {
                    if (APP.demRendererGEBCO.planeMesh) APP.demRendererGEBCO.planeMesh.visible = false;
                } else if (APP.demRendererGEBCO._renderedOffset) {
                    APP.demRendererGEBCO.setVisible(visible);
                    APP.demRendererGEBCO.renderTiles();
                }
            }
            if (datasetId === APP.trackingDatasetId && APP.trackingRenderer?.root) {
                APP.trackingRenderer.root.visible = visible;
                if (APP.timelinePanel) {
                    if (visible) APP.timelinePanel.show();
                    else APP.timelinePanel.hide();
                }
            }

            // S-111 visibility
            if (datasetId === APP.s111DatasetId && APP.s111Renderer) {
                const s111 = APP.s111Renderer;
                if (visible) {
                    for (const layer of s111.layers) layer.mesh.visible = true;
                    if (APP.timelinePanel) {
                        s111.setTimelineTitle();
                        APP.timelinePanel.show();
                    }
                } else {
                    for (const layer of s111.layers) layer.mesh.visible = false;
                    if (APP.timelinePanel) APP.timelinePanel.hide();
                }
            }

            // S-102 visibility (planar only)
            if (datasetId === APP.s102DatasetId && this._s102Mesh) {
                this._s102Mesh.visible = visible && APP.currentProjection !== 'spherical';
            }

            // S-104 visibility (planar only)
            if (datasetId === APP.s104DatasetId && this._s104Layers?.length > 0) {
                const s104vis = visible && APP.currentProjection !== 'spherical';
                for (const layer of this._s104Layers) layer.mesh.visible = s104vis;
                if (APP.timelinePanel) {
                    if (visible) APP.timelinePanel.show();
                    else APP.timelinePanel.hide();
                }
            }

            // TS Water Column visibility (any station, planar only)
            if (APP.tsRenderer?.stations[datasetId]?.mesh) {
                const ts = APP.tsRenderer;
                const st = ts.stations[datasetId];
                st.mesh.visible = visible && APP.currentProjection !== 'spherical';
                if (visible) {
                    ts.switchStation(datasetId);
                    if (APP.timelinePanel) APP.timelinePanel.show();
                } else if (APP.timelinePanel) {
                    APP.timelinePanel.hide();
                }
            }
        });
    }

    // ====================================================================
    // MENU HANDLERS
    // ====================================================================

    initMenuHandlers() {
        document.querySelectorAll('.menu-dropdown-item[data-action]').forEach((item) => {
            item.addEventListener('click', () => {
                const action = item.dataset.action;
                switch (action) {
                    case 'about:dialog':
                        document.getElementById('about-modal')?.classList.add('visible');
                        break;
                    case 'file:import':
                        document.getElementById('xlsx-file-input')?.click();
                        break;
                    case 'window:outliner':
                        if (this.APP.outlinerPanel) this.APP.outlinerPanel.toggle();
                        break;
                    case 'window:fullscreen':
                        if (document.fullscreenElement) document.exitFullscreen();
                        else document.documentElement.requestFullscreen();
                        break;
                    case 'window:timeline':
                        if (this.APP.timelinePanel) this.APP.timelinePanel.toggle();
                        break;
                    case 'window:gradient':
                        if (this.APP.restoreVolumeGradient) this.APP.restoreVolumeGradient();
                        break;
                    case 'create:spinoff':
                        if (this.APP.spinoffPanel) this.APP.spinoffPanel.show();
                        break;
                    default:
                        log.info('Menu action:', action);
                }
            });
        });
    }

    // ====================================================================
    // DATASET CREATION
    // ====================================================================

    createDatasets() {
        const APP = this.APP;
        const config = this.config;
        const included = (config.datasets || []).filter((d) => d.included);

        for (const ds of included) {
            const src = ds.dataSource || {};
            if (ds.dataSpec === DataSpec.COASTLINES && APP.coastlineRenderer) {
                const d = new Dataset({
                    name: ds.name,
                    dataSpec: DataSpec.COASTLINES,
                    dataSource: { type: 'file', path: src.path || 'data/coastlines.json', format: 'json' },
                    visualization: { visible: true, projection: 'planar', opacity: 0.8 },
                });
                projectManager.addDataset(d);
                APP.coastlineDatasetId = d.id;
            } else if (ds.dataSpec === DataSpec.DEM_TILED) {
                const d = new Dataset({
                    name: ds.name,
                    dataSpec: DataSpec.DEM_TILED,
                    dataSource: {
                        type: 'tiled',
                        metadataPath: src.metadataPath || '',
                        tileFolder: src.tileFolder || '',
                    },
                    visualization: { visible: true, projection: 'planar' },
                });
                projectManager.addDataset(d);
                APP.gebcoDatasetId = d.id;
            } else if (ds.dataSpec === DataSpec.TRACKING_DATA && APP.trackingRenderer) {
                const hierarchy = APP.trackingRenderer.dataLoader?.getHierarchy() || {};
                const colors = APP.trackingRenderer.dataLoader?.individualColors || {};
                const d = new Dataset({
                    name: ds.name,
                    dataSpec: DataSpec.TRACKING_DATA,
                    dataSource: { type: 'csv', path: src.path || '' },
                    trackingMetadata: { hierarchy, individualColors: colors },
                    visualization: { visible: true, projection: 'planar' },
                });
                projectManager.addDataset(d);
                APP.trackingDatasetId = d.id;
            } else if (ds.dataSpec === DataSpec.VOLUMETRIC_3D && APP.volumeRenderer) {
                const d = new Dataset({
                    name: ds.name,
                    dataSpec: DataSpec.VOLUMETRIC_3D,
                    dataSource: { type: 'binary', path: src.path || 'data/sat_world.bin' },
                    visualization: { visible: true, projection: 'planar' },
                });
                projectManager.addDataset(d);
                APP.volumeDatasetId = d.id;
            }
        }

        projectManager.setProjectName(config.about?.title || 'PRISM Spin-off');
    }

    // ====================================================================
    // RENDER LOOP
    // ====================================================================

    startRenderLoop() {
        const APP = this.APP;
        const hasVolume = !!APP.volumeRenderer;
        const vm = this.vm;
        const self = this;

        APP.running = true;
        APP.lastFpsUpdate = performance.now();

        const animate = () => {
            requestAnimationFrame(animate);
            if (hasVolume) vm.processKeyboardInput();
            self._tickCameraAnimation();
            if (!self._cameraAnim) APP.controls.update();
            if (hasVolume && APP.volumeRenderer) APP.volumeRenderer.update(0);
            if (APP.s111Renderer) APP.s111Renderer.updatePositions();
            if (APP.tsRenderer) APP.tsRenderer.updatePositions();
            APP.renderer.render(APP.scene, APP.camera);
            APP.labelRenderer.render(APP.scene, APP.camera);

            APP.frameCount++;
            const now = performance.now();
            if (now - APP.lastFpsUpdate > 500) {
                const fps = Math.round(APP.frameCount / ((now - APP.lastFpsUpdate) / 1000));
                const el = document.getElementById('fps-counter');
                if (el) el.textContent = fps;
                APP.frameCount = 0;
                APP.lastFpsUpdate = now;
            }
        };
        animate();
    }

    // ====================================================================
    // FULL INITIALIZATION (orchestration)
    // ====================================================================

    async initialize() {
        const APP = this.APP;
        const config = this.config;
        const hasCoast = this._has(DataSpec.COASTLINES);
        const hasDEM = this._has(DataSpec.DEM_TILED);
        const hasTracking = this._has(DataSpec.TRACKING_DATA);
        const hasVolume = this._has(DataSpec.VOLUMETRIC_3D);
        const hasS111 = this._has(DataSpec.S111_CURRENT);
        const hasS102 = this._has(DataSpec.S102_BATHYMETRY);
        const hasS104 = this._has(DataSpec.S104_WATER_LEVEL);
        const hasTS = this._has(DataSpec.TS_WATER_COLUMN);
        const needsTimeline = hasTracking || hasS111 || hasS104 || hasTS;

        log.info('Initializing...');

        // Expose shared module instances on APP for bridge access
        APP.clippingManager = this.cm;
        APP.switchCameraView = (view) => this.switchCameraView(view);
        APP.animateCameraTo = (opts) => this.animateCameraTo(opts);
        APP.setIHOElevationExaggeration = (v) => {
            this._ihoElevExag = v;
            this._updateS102Position();
            if (this._s104Layers) {
                for (const layer of this._s104Layers) layer.reposition();
            }
        };

        // Ensure DOM elements exist (created by generator HTML or dynamically here)
        if (hasDEM || hasVolume) GradientManager.ensureDOM();
        if (hasTracking) GradientManager.ensureTrackingTooltipDOM();

        this.initControlPanel();
        if (hasDEM || hasVolume) {
            this.gm.init(config.gradientStops || config.volumeGradient || undefined);

            // Register gradient editor with DockManager (mirrors prism-app.html initDockManager)
            if (APP.dockManager) {
                APP.dockManager.registerPanel(this.gm);
                applyDockableBehavior(this.gm, APP.dockManager);
                // Move mixin's minimize into the right-side button group (before close)
                if (this.gm._panelBtnGroup) {
                    const minBtn = this.gm.headerElement.querySelector('.dock-minimize-btn');
                    if (minBtn) this.gm._panelBtnGroup.insertBefore(minBtn, this.gm._closeBtn);
                    const emptyContainer = this.gm.headerElement.querySelector('.dock-panel-buttons');
                    if (emptyContainer && emptyContainer.children.length === 0) emptyContainer.remove();
                }
            }
        }

        if (hasVolume) {
            const { VolumeRenderer } = await import('../rendering/renderers/VolumeRenderer.js');
            APP._VolumeRenderer = { VolumeRenderer };
            this.initVolumeRenderer();
        }
        if (hasCoast) await this.initCoastlineRenderer();
        if (hasDEM) await this.initDEMRenderers();
        if (hasTracking) {
            await this.initTrackingRenderer();
            this.initTrackingTooltip();
        }
        // Timeline components — needed by tracking, S-111, S-104, TS
        if (needsTimeline) await this.initTimelineComponents();
        if (hasVolume) await this.loadVolumeData();

        // IHO datasets (S-111 first — S-102/S-104 use its coordinate helpers)
        if (hasS111) await this.initS111Renderer();
        if (hasS102) await this.initS102Surface();
        if (hasS104) await this.initS104Surface();
        if (hasTS) await this.initTSRenderer();

        this.createDatasets();
        this.initEventListeners();
        this.initMenuHandlers();
        this.cl.create();

        if (hasVolume) this.vm.setupKeyboardControls();

        // Wire viewport change callback
        this.vm.onViewportChanged = () => {
            this.cl.update();
            this.ls.updateCoastlines();
            this.ls.updateDEMTrackingPosition();
        };

        if (hasDEM || hasTracking) this.ls.updateDEMTrackingPosition();

        // Hide loading message
        const msg = document.getElementById('no-data-message');
        if (msg) msg.style.display = 'none';

        // Activate last dataset
        const allDs = projectManager.getAllDatasets();
        if (allDs.length > 0) {
            projectManager.setActiveDataset(allDs[allDs.length - 1].id);
        }
        if (APP.outlinerPanel) APP.outlinerPanel.show();
        if (hasTracking && APP.timelinePanel) APP.timelinePanel.show();

        this.startRenderLoop();

        // Deferred sync
        setTimeout(() => {
            this.ls.updateCoastlines();
            this.ls.updateDEMTrackingPosition();
            this.cl.update();
        }, 500);

        // Apply dock layout from config (or defaults if no config)
        this._applyDockLayout();

        log.info('Initialization complete');
    }

    /**
     * Apply dock layout from config. If config.dockLayout exists, reproduce
     * the saved panel arrangement. Otherwise apply sensible defaults.
     * Called after all panels are registered with DockManager.
     */
    _applyDockLayout() {
        const APP = this.APP;
        if (!APP.dockManager) return;

        const layout = this.config.dockLayout;
        if (layout) {
            // Config-driven layout: dock each panel to its saved edge in order
            for (const edge of ['left', 'right', 'top', 'bottom']) {
                const entries = layout[edge];
                if (!entries) continue;
                for (const { panelId } of entries) {
                    // Find the registered panel by ID
                    const entry = APP.dockManager.panels.get(panelId);
                    if (entry) {
                        APP.dockManager.dockPanel(entry.panel, edge);
                    }
                }
            }
        } else {
            // Defaults: control panel right, timeline bottom
            if (APP.controlPanel) APP.dockManager.dockPanel(APP.controlPanel, 'right');
            if (APP.timelinePanel) APP.dockManager.dockPanel(APP.timelinePanel, 'bottom');
        }
    }

    // ====================================================================
    // HELPERS
    // ====================================================================

    _has(spec) {
        return (this.config.datasets || []).some((d) => d.included && d.dataSpec === spec);
    }
}
