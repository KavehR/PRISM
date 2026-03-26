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
            viewFolder.addDropdown('Camera', ['Front', 'Top', 'Right', 'Left', 'Back', 'Bottom'], 'Front', (val) => {
                const presets = {
                    Front: [0, 0.3, 1.5],
                    Top: [0, 1.5, 0.01],
                    Right: [1.5, 0.3, 0],
                    Left: [-1.5, 0.3, 0],
                    Back: [0, 0.3, -1.5],
                    Bottom: [0, -1.5, 0.01],
                };
                const p = presets[val];
                if (p) APP.camera.position.set(...p);
            });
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

        // Spin-off panel (enables spin-off from spin-off)
        APP.spinoffPanel = new SpinoffPanel(document.body, { appRef: APP });
        APP.dockManager.registerPanel(APP.spinoffPanel);
        applyDockableBehavior(APP.spinoffPanel, APP.dockManager);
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

        APP.running = true;
        APP.lastFpsUpdate = performance.now();

        const animate = () => {
            requestAnimationFrame(animate);
            if (hasVolume) vm.processKeyboardInput();
            APP.controls.update();
            if (hasVolume && APP.volumeRenderer) APP.volumeRenderer.update(0);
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

        log.info('Initializing...');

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
            await this.initTimelineComponents();
        }
        if (hasVolume) await this.loadVolumeData();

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
