/**
 * DatasetEventRouter.js — Routes dataset lifecycle events to renderers and UI.
 *
 * Extracted from prism-app.html to reduce the god-module.  Handles:
 *   - ACTIVE_DATASET_CHANGED  → texture swap, controls rebuild, timeline sync
 *   - ACTIVE_GROUP_CHANGED    → merged controls, composite timeline, MHW
 *   - VISIBILITY_CHANGED      → per-renderer show/hide dispatch
 *   - s111:visibility:changed → S-111 sub-layer toggles
 *   - DATASET_REMOVED         → streamed-currents cleanup
 *
 * All state accessed through the constructor-injected APP reference.
 *
 * @license MIT
 */

import * as THREE from 'three';
import { DataSpec, DatasetEvents } from '../project/Dataset.js';
import { ProjectEvents } from '../project/ProjectManager.js';
import { createLogger } from '../utils/Logger.js';

const log = createLogger('DatasetEventRouter');

export class DatasetEventRouter {
    /**
     * @param {object} APP - The global application object
     * @param {object} opts
     * @param {Function} opts.createBridgeForDataset
     * @param {Function} opts.syncGlobalControls
     * @param {Function} opts.mergeGroupSchemas
     * @param {Function} opts.createMergedBridge
     * @param {Function} opts.ensureS111TrailSlider
     * @param {Function} opts.ensureS111ParticleToggle
     * @param {Function} opts.ensureS111SmokeToggle
     * @param {Function} opts.ensureS111PhysicsToggles
     * @param {Function} opts.ensureTrackingArrowToggle
     * @param {Function} opts.ensureShockwaveToggle
     * @param {Function} opts.ensureMantleDynamicsToggle
     * @param {Function} opts.updateCoastlines
     * @param {Function} opts.updateCornerLabels
     */
    constructor(APP, opts) {
        this.APP = APP;
        this._createBridgeForDataset = opts.createBridgeForDataset;
        this._syncGlobalControls = opts.syncGlobalControls;
        this._mergeGroupSchemas = opts.mergeGroupSchemas;
        this._createMergedBridge = opts.createMergedBridge;
        this._ensureS111TrailSlider = opts.ensureS111TrailSlider;
        this._ensureS111ParticleToggle = opts.ensureS111ParticleToggle;
        this._ensureS111SmokeToggle = opts.ensureS111SmokeToggle;
        this._ensureS111PhysicsToggles = opts.ensureS111PhysicsToggles;
        this._ensureTrackingArrowToggle = opts.ensureTrackingArrowToggle;
        this._ensureShockwaveToggle = opts.ensureShockwaveToggle;
        this._ensureMantleDynamicsToggle = opts.ensureMantleDynamicsToggle;
        this._updateCoastlines = opts.updateCoastlines;
        this._updateCornerLabels = opts.updateCornerLabels;
    }

    // ================================================================
    // Public — wire all event listeners
    // ================================================================

    bindEvents() {
        const eventBus = this.APP.eventBus;

        eventBus.on(ProjectEvents.ACTIVE_DATASET_CHANGED, ({ datasetId }) => this._onActiveDatasetChanged(datasetId));

        eventBus.on(ProjectEvents.ACTIVE_GROUP_CHANGED, ({ groupKey, childIds }) =>
            this._onActiveGroupChanged(groupKey, childIds)
        );

        eventBus.on(DatasetEvents.VISIBILITY_CHANGED, ({ datasetId, visible }) =>
            this._onVisibilityChanged(datasetId, visible)
        );

        eventBus.on('s111:visibility:changed', (e) => this._onS111SubVisibility(e));

        eventBus.on(ProjectEvents.DATASET_REMOVED, ({ datasetId, dataset }) =>
            this._onStreamedCurrentsRemoved(datasetId, dataset)
        );
    }

    // ================================================================
    // Volume texture swap (per-dataset slot management)
    // ================================================================

    swapVolumeTexturesForDataset(dataset) {
        const APP = this.APP;
        if (!dataset || dataset.dataSpec !== DataSpec.VOLUMETRIC_3D || !APP.volumeRenderer) return;

        // Already the active volume — skip re-application of visualization
        // state. Routine Outliner clicks (dataset or group re-selection)
        // must not mutate renderer state; setRenderMode() has side effects
        // (e.g. zeroing lighting for MIP) that can desync from the live
        // uniform values.
        if (APP.volumeRenderer._activeDatasetId === dataset.id) return;

        // Unregister prior streamed 4D adapter
        if (APP._activeStreamedTimelineAdapter) {
            APP.timelineAnimator?.unregisterRenderer(APP._activeStreamedTimelineAdapter);
            APP._activeStreamedTimelineAdapter = null;
        }
        const streamedAdapter = dataset.getStreamedTimelineAdapter?.();

        const planarTex = dataset.getPlanarVolumeTexture?.();
        const sphericalTex = dataset.getSphericalVolumeTexture?.();
        const gradientTex = dataset.getGradientTexture?.();

        const slots = APP.volumeRenderer._datasetSlots;
        if (slots && !slots.has(dataset.id)) {
            const depth = dataset.dataMetadata?.bounds?.depth;
            const hasValidDepthBounds =
                Array.isArray(depth) && depth.length === 2 && Number.isFinite(depth[0]) && Number.isFinite(depth[1]);
            if (!hasValidDepthBounds) {
                log.error(
                    `Refusing to register volume slot for "${dataset.name}" (${dataset.id}): ` +
                        `dataMetadata.bounds.depth is missing or invalid. This usually means an ` +
                        `OPeNDAP/ERDDAP import emitted a half-formed VOLUMETRIC_3D dataset. ` +
                        `Remove the dataset from the Outliner.`
                );
                return;
            }
            const altBounds = { topM: depth[0], bottomM: depth[1] };
            const isRegional = !!dataset._viewportGeo && dataset.id !== APP.projectManager?.volumeDatasetId;
            APP.volumeRenderer.registerDataset(dataset.id, {
                altBounds,
                planarTex: planarTex || undefined,
                sphericalTex: sphericalTex || undefined,
                gradientTex: gradientTex || undefined,
                visible: dataset.visualization?.visible !== false,
                viewportGeo: isRegional ? dataset._viewportGeo : undefined,
                depthLevels: dataset._depthLevelsVerified ? dataset._depthLevels : undefined,
            });
        } else if (slots) {
            APP.volumeRenderer.setDatasetTexture(dataset.id, planarTex ?? undefined, sphericalTex ?? undefined);
            if (gradientTex && APP.volumeRenderer.setDatasetGradient) {
                APP.volumeRenderer.setDatasetGradient(dataset.id, gradientTex);
            }
        }

        APP.volumeRenderer.setActiveDataset(dataset.id);

        const storedMode = dataset.visualization?.renderMode;
        if (storedMode) APP.volumeRenderer.setRenderMode(storedMode);

        const vis = dataset.visualization || {};
        if (Number.isFinite(vis.thresholdMin)) APP.volumeRenderer.setRangeMin(vis.thresholdMin);
        if (Number.isFinite(vis.thresholdMax)) APP.volumeRenderer.setRangeMax(vis.thresholdMax);
        if (Number.isFinite(vis.opacity)) {
            if (APP.volumeRenderer.materialPlanar)
                APP.volumeRenderer.materialPlanar.uniforms.opacity.value = vis.opacity;
            if (APP.volumeRenderer.materialSpherical)
                APP.volumeRenderer.materialSpherical.uniforms.opacity.value = vis.opacity;
        }
        if (Number.isFinite(vis.lighting)) APP.volumeRenderer.setLightingIntensity(vis.lighting);
        if (Number.isFinite(vis.raySteps)) APP.volumeRenderer.setSteps(vis.raySteps);

        if (APP.volumeRenderer.applyProjectionTexture && APP.currentProjection) {
            APP.volumeRenderer.applyProjectionTexture(APP.currentProjection);
        }

        if (APP.volumeRenderer.setDatasetVisible) {
            APP.volumeRenderer.setDatasetVisible(dataset.id, dataset.visualization?.visible !== false);
        }

        // Wire streamed 4D adapter AFTER setActiveDataset
        if (streamedAdapter && APP.timelineAnimator?.registerRenderer) {
            APP.timelineAnimator.registerRenderer(streamedAdapter);
            APP._activeStreamedTimelineAdapter = streamedAdapter;
            streamedAdapter.setProgress(0);
        }

        // RULE: ACTIVE_DATASET_CHANGED must NEVER move the viewport.
        // Regional volumes position themselves within any viewport via the
        // slot.viewportGeo system in updateMeshScale(). Only "Go to layer"
        // should reposition. The old setViewportFromGeo call here caused
        // desync between volumes, WMS overlays, and DEM basemap.
        APP.viewportManager?.updateMeshScale?.();

        // Refresh LassoTool extents
        if (APP.lassoTool && APP.volumeRenderer?.meshPlanar) {
            const meshScale = APP.volumeRenderer.meshPlanar.scale;
            const volumeHalfSize = new THREE.Vector3(meshScale.x / 2, meshScale.z / 2, meshScale.y / 2);
            APP.lassoTool.setVolumeHalfSize(volumeHalfSize);
        }

        if (this._updateCoastlines) this._updateCoastlines();
        this._updateCornerLabels();
    }

    // ================================================================
    // Group timeline sync helpers
    // ================================================================

    /**
     * Unregister any adapters that were registered for group-sibling sync.
     * Called when leaving a group or switching to a different dataset.
     */
    _cleanupGroupTimelineAdapters() {
        const APP = this.APP;
        if (APP._groupTimelineAdapters) {
            for (const a of APP._groupTimelineAdapters) {
                APP.timelineAnimator?.unregisterRenderer(a);
            }
            APP._groupTimelineAdapters = null;
        }
    }

    /**
     * Register timeline adapters for all visible siblings in the same group.
     * This enables synchronized playback: playing Temperature also advances
     * Salinity and Currents (and vice versa).
     */
    _registerGroupSiblingAdapters(dataset) {
        const APP = this.APP;
        this._cleanupGroupTimelineAdapters();

        const group = dataset.dataMetadata?.group;
        if (!group) return;

        const siblings = APP.projectManager
            .getAllDatasets()
            .filter(
                (d) =>
                    d.id !== dataset.id &&
                    d.dataMetadata?.group === group &&
                    d.getVisualizationAptitudes().supportsTimeline &&
                    d.visualization?.visible !== false
            );
        if (siblings.length === 0) return;

        const adapters = [];
        for (const sib of siblings) {
            const va = sib.getStreamedTimelineAdapter?.();
            if (va) {
                APP.timelineAnimator?.registerRenderer(va);
                adapters.push(va);
            }
            // S111 currents adapter is registered persistently — no action needed
        }
        if (adapters.length > 0) {
            APP._groupTimelineAdapters = adapters;
            log.info(`Group sync: ${adapters.length} sibling adapter(s) registered for "${group}"`);
        }
    }

    // ================================================================
    // Timeline sync helpers
    // ================================================================

    syncTimelineForDataset(dataset) {
        const APP = this.APP;
        if (!APP.timelinePanel || !dataset) return;

        // Hide all dataset-specific timeline widgets
        const s111Slider = document.getElementById('s111-trail-slider');
        if (s111Slider) s111Slider.style.display = 'none';
        const s111Particles = document.getElementById('s111-particle-toggle');
        if (s111Particles) s111Particles.style.display = 'none';
        const s111Smoke = document.getElementById('s111-smoke-toggle');
        if (s111Smoke) s111Smoke.style.display = 'none';
        const s111Physics = document.getElementById('s111-physics-toggles');
        if (s111Physics) s111Physics.style.display = 'none';
        const trackingToggle = document.getElementById('tracking-arrow-toggle');
        if (trackingToggle) trackingToggle.style.display = 'none';
        const shockwaveToggle = document.getElementById('quake-shockwave-toggle');
        if (shockwaveToggle) shockwaveToggle.style.display = 'none';
        const mantleToggle = document.getElementById('mantle-dynamics-toggle');
        if (mantleToggle) mantleToggle.style.display = 'none';
        APP._disableMantleDynamics?.();

        // UU-P07 Volume — Mantle Dynamics Simulation (no supportsTimeline flag)
        if (dataset.id === APP.projectManager?.volumeDatasetId) {
            APP.timelinePanel.setTitle(`Timeline: ${dataset.name}`);
            APP.timelinePanel.show();
            const mdToggle = this._ensureMantleDynamicsToggle?.();
            if (mdToggle) mdToggle.style.display = 'flex';
            APP._enableMantleDynamics?.();
            APP.dockManager?.recalculateLayout();
            return;
        }

        const apt = dataset.getVisualizationAptitudes();

        if (!apt.supportsTimeline) {
            APP.timelinePanel.hide();
            return;
        }

        // S-111 / Currents dataset
        if (dataset.id === APP.s111DatasetId) {
            const tr = dataset.s111Metadata?.timeRange;
            if (tr?.max > 0) APP.timelinePanel.setTimeRange(tr);
            const s111HasHier = Object.keys(dataset.s111Metadata?.hierarchy || {}).length > 0;
            if (s111HasHier) {
                APP.s111Renderer.setTimelineTitle();
            } else {
                APP.timelinePanel.setTitle(`Timeline: ${dataset.name}`);
            }
            APP.timelinePanel.show();
            const trailSl = this._ensureS111TrailSlider();
            if (trailSl) trailSl.style.display = 'flex';
            const ptg = this._ensureS111ParticleToggle();
            if (ptg) ptg.style.display = 'flex';
            const smk = this._ensureS111SmokeToggle();
            if (smk) smk.style.display = 'flex';
            const phy = this._ensureS111PhysicsToggles();
            if (phy) phy.style.display = 'flex';
            APP.dockManager?.recalculateLayout();
            this._registerGroupSiblingAdapters(dataset);
            return;
        }

        // Streamed currents (Phase C1)
        if (dataset.dataSpec === DataSpec.S111_CURRENT) {
            const tr = dataset.s111Metadata?.timeRange;
            if (tr?.max > 0) APP.timelinePanel.setTimeRange(tr);
            APP.timelinePanel.setTitle(`Timeline: Currents \u2014 ${dataset.name}`);
            APP.timelinePanel.show();
            const trailSlider = this._ensureS111TrailSlider();
            if (trailSlider) trailSlider.style.display = 'flex';
            const ptg = this._ensureS111ParticleToggle();
            if (ptg) ptg.style.display = 'flex';
            const smk2 = this._ensureS111SmokeToggle();
            if (smk2) smk2.style.display = 'flex';
            const phy2 = this._ensureS111PhysicsToggles();
            if (phy2) phy2.style.display = 'flex';
            APP.dockManager?.recalculateLayout();
            this._registerGroupSiblingAdapters(dataset);
            return;
        }

        // S-104 Water Level
        if (dataset.id === APP.s104DatasetId) {
            const tr = dataset.s104Metadata?.timeRange;
            if (tr?.max > 0) APP.timelinePanel.setTimeRange(tr);
            const s104Layers = APP.ihoSurfaceManager.s104Layers;
            APP.timelinePanel.setTitle(`Timeline: IHO \u2013 S-104 Water Level \u2013 ${s104Layers.length} layer(s)`);
            APP.timelinePanel.show();
            return;
        }

        // Tropical Signals Water Column
        const tsRenderer = APP.tsRenderer;
        if (tsRenderer.stations[dataset.id]) {
            tsRenderer.switchStation(dataset.id);
            const pm = tsRenderer.periods[tsRenderer.activePeriodIdx]?.meta;
            if (pm) {
                APP.timelinePanel.setTimeRange(
                    { min: pm.firstEpoch * 1000, max: pm.lastEpoch * 1000 },
                    { snapToHour: true }
                );
                APP.timelinePanel.setTitle(`Timeline: TS \u2013 ${pm.label}`);
            } else {
                const tr = dataset.tsMetadata?.timeRange;
                if (tr?.max > 0) APP.timelinePanel.setTimeRange(tr, { snapToHour: true });
                APP.timelinePanel.setTitle(`Timeline: TS \u2013 ${dataset.name}`);
            }
            APP.timelinePanel.show();
            if (APP.dataAnalysisPanel) APP.dataAnalysisPanel.updateMHW();
            return;
        }

        // Yelkouan Tracking
        if (dataset.id === APP.projectManager.trackingDatasetId) {
            const tr = dataset.trackingMetadata?.timeRange;
            if (tr?.max > 0) APP.timelinePanel.setTimeRange(tr);
            APP.timelinePanel.setTitle('Timeline: Yelkouan Tracking');
            APP.timelinePanel.show();
            const toggle = this._ensureTrackingArrowToggle();
            if (toggle) toggle.style.display = 'flex';
            return;
        }

        // Streamed VOLUMETRIC_3D with multiple time frames (S7)
        const streamedTr = dataset.getStreamedTimeRange?.();
        const streamedFrames = dataset.getStreamedFrames?.();
        if (streamedTr && streamedFrames?.length > 1) {
            APP.timelinePanel.setTimeRange(streamedTr);
            APP.timelinePanel.setTitle(`Timeline: ${dataset.name} \u2014 ${streamedFrames.length} frames`);
            APP.timelinePanel.show();
            this._registerGroupSiblingAdapters(dataset);
            return;
        }

        // GeoTectonic seismicity (earthquake progressive reveal)
        if (dataset.dataSpec === DataSpec.GEO_TECTONIC && dataset.dataMetadata?.colorQuantified) {
            const tr = APP._geoTectonicTimeRange;
            if (tr) APP.timelinePanel.setTimeRange(tr);
            APP.timelinePanel.setTitle(`Timeline: ${dataset.name}`);
            APP.timelinePanel.show();
            const swToggle = this._ensureShockwaveToggle?.();
            if (swToggle) swToggle.style.display = 'flex';
            return;
        }

        // Generic
        APP.timelinePanel.setTitle(`Timeline: ${dataset.name}`);
        APP.timelinePanel.show();
    }

    syncTimelineForGroup(groupKey, childIds) {
        const APP = this.APP;
        const tsRenderer = APP.tsRenderer;

        if (!APP.timelinePanel || !childIds || childIds.length === 0) {
            tsRenderer.deactivateCompositeTimeline();
            if (APP.timelinePanel) APP.timelinePanel.hide();
            return;
        }
        const childDatasets = childIds.map((id) => APP.projectManager.getDataset(id)).filter(Boolean);

        // Hide dataset-specific timeline widgets
        const s111Slider = document.getElementById('s111-trail-slider');
        if (s111Slider) s111Slider.style.display = 'none';
        const s111Particles = document.getElementById('s111-particle-toggle');
        if (s111Particles) s111Particles.style.display = 'none';
        const s111Smoke = document.getElementById('s111-smoke-toggle');
        if (s111Smoke) s111Smoke.style.display = 'none';
        const s111Physics = document.getElementById('s111-physics-toggles');
        if (s111Physics) s111Physics.style.display = 'none';
        const trackingToggle = document.getElementById('tracking-arrow-toggle');
        if (trackingToggle) trackingToggle.style.display = 'none';
        const shockwaveToggle2 = document.getElementById('quake-shockwave-toggle');
        if (shockwaveToggle2) shockwaveToggle2.style.display = 'none';
        const mantleToggle2 = document.getElementById('mantle-dynamics-toggle');
        if (mantleToggle2) mantleToggle2.style.display = 'none';
        APP._disableMantleDynamics?.();

        const firstChild = APP.projectManager.getDataset(childIds[0]);
        if (!firstChild) {
            tsRenderer.deactivateCompositeTimeline();
            APP.timelinePanel.hide();
            return;
        }
        const apt = firstChild.getVisualizationAptitudes();
        if (!apt.supportsTimeline) {
            tsRenderer.deactivateCompositeTimeline();
            APP.timelinePanel.hide();
            return;
        }

        // Single-child group — delegate to per-dataset sync
        if (childIds.length === 1) {
            tsRenderer.deactivateCompositeTimeline();
            this.syncTimelineForDataset(firstChild);
            return;
        }

        // Multi-child TS group — composite timeline
        if (firstChild.dataSpec === DataSpec.TS_WATER_COLUMN) {
            let globalMinSec = Infinity,
                globalMaxSec = -Infinity;
            for (const id of childIds) {
                const st = tsRenderer.stations[id];
                if (!st) continue;
                for (const period of st.periods) {
                    if (period.meta.firstEpoch < globalMinSec) globalMinSec = period.meta.firstEpoch;
                    if (period.meta.lastEpoch > globalMaxSec) globalMaxSec = period.meta.lastEpoch;
                }
            }

            if (globalMinSec >= globalMaxSec) {
                tsRenderer.deactivateCompositeTimeline();
                APP.timelinePanel.hide();
                return;
            }

            tsRenderer.activateCompositeTimeline(childIds, globalMinSec, globalMaxSec);

            APP.timelinePanel.setTimeRange(
                { min: globalMinSec * 1000, max: globalMaxSec * 1000 },
                { snapToHour: true }
            );
            APP.timelinePanel.setTitle(`Timeline: ${groupKey} \u2014 ${childIds.length} stations`);

            if (APP.timelinePanel.showAllCampaigns) {
                APP.timelinePanel.showAllCampaigns = false;
                APP.timelinePanel.modeToggle.textContent = 'Chrono';
                APP.timelinePanel.modeToggle.classList.add('chronological');
            }

            APP.timelinePanel.show();
            return;
        }

        // Multi-child timeline group — synchronized playback (e.g., CIESM C2)
        const timelineChildren = childDatasets.filter((d) => d.getVisualizationAptitudes().supportsTimeline);
        if (timelineChildren.length > 1) {
            let tMin = Infinity,
                tMax = -Infinity;
            for (const ds of timelineChildren) {
                const tr = ds.getStreamedTimeRange?.() || ds.s111Metadata?.timeRange;
                if (tr) {
                    if (tr.min < tMin) tMin = tr.min;
                    if (tr.max > tMax) tMax = tr.max;
                }
            }

            if (tMin < tMax) {
                // Unregister any prior standalone adapter
                if (APP._activeStreamedTimelineAdapter) {
                    APP.timelineAnimator?.unregisterRenderer(APP._activeStreamedTimelineAdapter);
                    APP._activeStreamedTimelineAdapter = null;
                }

                // Register all visible children's adapters
                const adapters = [];
                let hasCurrents = false;
                for (const ds of timelineChildren) {
                    if (ds.visualization?.visible === false) continue;
                    const va = ds.getStreamedTimelineAdapter?.();
                    if (va) {
                        APP.timelineAnimator?.registerRenderer(va);
                        adapters.push(va);
                    }
                    if (ds.dataSpec === DataSpec.S111_CURRENT) hasCurrents = true;
                }
                // S111 adapter is registered persistently — included automatically
                APP._groupTimelineAdapters = adapters.length > 0 ? adapters : null;

                APP.timelinePanel.setTimeRange({ min: tMin, max: tMax });
                const visCount = timelineChildren.filter((d) => d.visualization?.visible !== false).length;
                APP.timelinePanel.setTitle(`Timeline: ${groupKey} \u2014 ${visCount} layers synced`);
                APP.timelinePanel.show();

                // Show S111 widgets if currents are in the group
                if (hasCurrents) {
                    const trailSlider = this._ensureS111TrailSlider();
                    if (trailSlider) trailSlider.style.display = 'flex';
                    const ptg2 = this._ensureS111ParticleToggle();
                    if (ptg2) ptg2.style.display = 'flex';
                    const smk3 = this._ensureS111SmokeToggle();
                    if (smk3) smk3.style.display = 'flex';
                    const phy3 = this._ensureS111PhysicsToggles();
                    if (phy3) phy3.style.display = 'flex';
                    APP.dockManager?.recalculateLayout();
                }

                log.info(`Group timeline sync: ${adapters.length} adapters for "${groupKey}"`);
                return;
            }
        }

        // Other multi-child groups — delegate to first child
        tsRenderer.deactivateCompositeTimeline();
        this.syncTimelineForDataset(firstChild);
    }

    // ================================================================
    // Event handlers (private)
    // ================================================================

    _onActiveDatasetChanged(datasetId) {
        const APP = this.APP;
        log.info('Active dataset changed:', datasetId);

        APP.navigationHelpers?.clearGroupState();
        this._cleanupGroupTimelineAdapters();

        const dataset = APP.projectManager.getDataset(datasetId);
        if (!dataset) return;

        this.swapVolumeTexturesForDataset(dataset);

        if (APP.controlFactory) {
            const bridge = this._createBridgeForDataset(APP, dataset);
            APP.controlFactory.clearSchemaFolders();
            const schema = dataset._inferredSchema || dataset.getControlSchema();
            APP.controlFactory.buildFromSchema(schema, dataset, bridge);
            APP.navigationHelpers?.attachElevationSyncCheckbox();
        }

        this._syncGlobalControls(APP, dataset);
        APP.navigationHelpers?.updateDataInfo(dataset);
        APP.navigationHelpers?.updateGoToBar();
        this.syncTimelineForDataset(dataset);
    }

    _onActiveGroupChanged(groupKey, childIds) {
        const APP = this.APP;
        log.info('Active group changed:', groupKey, `(${childIds.length} children)`);

        if (APP.controlFactory) {
            APP.controlFactory.clearSchemaFolders();
        }
        APP.navigationHelpers?.clearGroupState();
        this._cleanupGroupTimelineAdapters();

        const childDatasets = childIds.map((id) => APP.projectManager.getDataset(id)).filter(Boolean);

        // Single-child group — delegate to per-dataset paths
        if (childDatasets.length === 1) {
            const child = childDatasets[0];
            this.swapVolumeTexturesForDataset(child);
            if (APP.controlFactory) {
                const schema = child._inferredSchema || child.getControlSchema();
                const bridge = this._createBridgeForDataset(APP, child);
                APP.controlFactory.buildFromSchema(schema, child, bridge);
                APP.navigationHelpers?.attachElevationSyncCheckbox();
            }
            this._syncGlobalControls(APP, child);
            APP.navigationHelpers?.updateDataInfo(child);
            APP.navigationHelpers?.updateGoToBar();
            this.syncTimelineForDataset(child);
            return;
        }

        // Multi-child group — merged controls
        if (childDatasets.length > 0 && APP.controlFactory) {
            const firstChild = childDatasets[0];
            const schema = this._mergeGroupSchemas(childDatasets);
            const mergedBridge = this._createMergedBridge(APP, childDatasets);
            APP.controlFactory.buildFromSchema(schema, firstChild, mergedBridge);
            APP.navigationHelpers?.attachElevationSyncCheckbox();
            APP.navigationHelpers?.showGroupHeader(groupKey, childDatasets.length);
            this._syncGlobalControls(APP, firstChild);
        } else {
            APP.navigationHelpers?.showGroupPlaceholder(groupKey, childIds);
        }

        APP.navigationHelpers?.updateGoToBar();
        this.syncTimelineForGroup(groupKey, childIds);

        // MHW analysis for multi-child TS groups
        if (APP.dataAnalysisPanel) {
            const firstChild = childDatasets[0];
            const tsRenderer = APP.tsRenderer;
            if (childDatasets.length > 1 && firstChild?.dataSpec === DataSpec.TS_WATER_COLUMN) {
                const stationsData = childIds
                    .map((id) => tsRenderer.stations[id])
                    .filter(Boolean)
                    .map((st) => ({ meta: st.meta, periods: st.periods, name: st.meta?.stationName || '' }));
                APP.dataAnalysisPanel.setMHWGroupMode(stationsData);
            } else {
                APP.dataAnalysisPanel.clearMHWGroupMode();
            }
        }
    }

    _onVisibilityChanged(datasetId, visible) {
        const APP = this.APP;
        const projectManager = APP.projectManager;
        const viewportManager = APP.viewportManager;

        const volDs = projectManager.getDataset(datasetId);

        // Volume visibility
        if (volDs?.dataSpec === DataSpec.VOLUMETRIC_3D && APP.volumeRenderer) {
            APP.volumeRenderer.setDatasetVisible(datasetId, visible);
            log.info(`Volume visibility changed (${volDs.name}):`, visible);
            if (visible && viewportManager._volumeTextureStale) {
                viewportManager.recreateTexture();
            }
        }

        // Coastlines
        if (datasetId === projectManager.coastlineDatasetId && APP.coastlineRenderer) {
            APP.coastlineRenderer.setVisible(visible);
            log.info('Coastlines visibility changed:', visible);
        }

        // Coastlines HD
        if (datasetId === APP.coastlineHDDatasetId && APP.coastlineTileRenderer) {
            APP.coastlineTileRenderer.setVisible(visible);
            log.info('Coastlines HD visibility changed:', visible);
        }

        // GEBCO_2024 DEM
        if (datasetId === projectManager.gebcoDatasetId && APP.demRendererGEBCO) {
            APP.demRendererGEBCO.setVisible(visible);
            if (visible && APP.currentProjection !== 'spherical') APP.demRendererGEBCO.renderTiles();
            // If a WMS drape is visible, restore overlay at stored opacity
            if (visible && APP._wmsOverlays) {
                for (const [wmsId, wmsR] of APP._wmsOverlays) {
                    if (wmsR.onTileComposite && wmsR._datasetVisible !== false) {
                        const wmsDs = projectManager.getDataset(wmsId);
                        const storedOpacity = wmsDs?.visualization?.opacity ?? 1.0;
                        APP.demRendererGEBCO.setOverlayTexture(
                            APP.demRendererGEBCO.planeMaterial?.uniforms?.overlayTexture?.value,
                            storedOpacity
                        );
                        break;
                    }
                }
            }
            log.info('GEBCO_2024 visibility changed:', visible);
        }

        // vgg_smooth_Oct16 DEM
        if (datasetId === projectManager.vggDatasetId && APP.demRendererVGG) {
            APP.demRendererVGG.setVisible(visible);
            if (visible && APP.currentProjection !== 'spherical') APP.demRendererVGG.renderTiles();
            log.info('vgg_smooth_Oct16 visibility changed:', visible);
        }

        // Yelkouan Tracking
        if (datasetId === projectManager.trackingDatasetId && APP.trackingRenderer) {
            if (APP.trackingRenderer.root) {
                APP.trackingRenderer.root.visible = visible;
            }
            if (APP.timelinePanel) {
                if (visible) {
                    APP.timelinePanel.setTitle('Timeline');
                    APP.timelinePanel.show();
                } else {
                    APP.timelinePanel.hide();
                }
            }
            log.info('Yelkouan Tracking visibility changed:', visible);
        }

        // WMS overlays
        const wmsRenderer = APP._wmsOverlays?.get(datasetId);
        if (wmsRenderer) {
            if (wmsRenderer.onTileComposite) {
                // Drape mode: no own geometry. Toggle the DEM overlay texture.
                wmsRenderer._datasetVisible = visible;
                const dem = APP.demRendererGEBCO || APP.demRendererVGG;
                if (dem) {
                    if (visible) {
                        // Drape visible: the overlay blend in the fragment
                        // shader replaces the gradient color at 100% opacity.
                        // The user's chosen shading model (Lambert, Blinn-Phong)
                        // stays active — lighting applies on top of the overlay
                        // color, preserving displacement and surface brightness.
                        // Restore overlay at the dataset's stored opacity
                        const wmsDs = projectManager.getDataset(datasetId);
                        const storedOpacity = wmsDs?.visualization?.opacity ?? 1.0;
                        dem.setOverlayTexture(dem.planeMaterial?.uniforms?.overlayTexture?.value, storedOpacity);
                        wmsRenderer.forceRefresh();
                    } else {
                        // Drape hidden: zero opacity but keep cached texture
                        // so unhide restores instantly (no tile-fetch flash).
                        const cachedTex = dem.planeMaterial?.uniforms?.overlayTexture?.value;
                        dem.setOverlayTexture(cachedTex, 0.0);
                    }
                }
            } else {
                // Independent mode: toggle own mesh visibility.
                wmsRenderer.setVisible(visible);
            }
            log.info(`WMS overlay visibility changed (${datasetId}):`, visible);
        }

        // WFS vectors
        const wfsRenderer = APP._wfsVectors?.get(datasetId);
        if (wfsRenderer) {
            wfsRenderer.setVisible(visible);
            log.info(`WFS vector visibility changed (${datasetId}):`, visible);
        }

        // WCS coverages
        const wcsRenderer = APP._wcsCoverages?.get(datasetId);
        if (wcsRenderer) {
            wcsRenderer.setVisible(visible);
            log.info(`WCS coverage visibility changed (${datasetId}):`, visible);
        }

        // SOS stations
        const sosRenderer = APP._sosStations?.get(datasetId);
        if (sosRenderer) {
            sosRenderer.setVisible(visible);
            log.info(`SOS stations visibility changed (${datasetId}):`, visible);
        }

        // GEO_TECTONIC layers
        if (volDs?.dataSpec === DataSpec.GEO_TECTONIC && APP.geoTectonicRenderer) {
            const layerName = APP._geoTectonicLayerMap?.[datasetId];
            if (layerName) {
                APP.geoTectonicRenderer.setLayerVisible(layerName, visible);
            }
        }

        // S-111 Surface Currents
        const s111Ds = volDs?.dataSpec === DataSpec.S111_CURRENT ? volDs : null;
        const s111Renderer = APP.s111Renderer;
        if (s111Ds && s111Renderer.layers.length > 0) {
            const hier = s111Ds.s111Metadata?.hierarchy;
            const hasHier = hier && Object.keys(hier).length > 0;
            if (hasHier) {
                for (const tk in hier) {
                    for (const pk in hier[tk].periods) {
                        for (const li of hier[tk].periods[pk].layers) {
                            const layer = s111Renderer.findLayer(li.layerIndex);
                            if (!layer) continue;
                            const v = visible && li.visible !== false;
                            s111Renderer._applyLayerVisibility(layer, v);
                        }
                    }
                }
            } else {
                // Flat dataset (no hierarchy) — toggle only this dataset's layers
                const indices = s111Ds.s111Metadata?.layerIndices;
                if (indices) {
                    for (const idx of indices) {
                        const layer = s111Renderer.findLayer(idx);
                        if (layer) s111Renderer._applyLayerVisibility(layer, visible);
                    }
                } else if (datasetId === APP.s111DatasetId) {
                    // Legacy fallback — toggle all layers
                    for (const layer of s111Renderer.layers) s111Renderer._applyLayerVisibility(layer, visible);
                }
            }
            if (APP.timelinePanel) {
                if (visible) {
                    const tr = s111Ds.s111Metadata?.timeRange;
                    if (tr?.max > 0) APP.timelinePanel.setTimeRange(tr);
                    if (hasHier && datasetId === APP.s111DatasetId) {
                        s111Renderer.setTimelineTitle();
                    } else {
                        APP.timelinePanel.setTitle(`Timeline: ${s111Ds.name}`);
                    }
                    APP.timelinePanel.show();
                } else {
                    APP.timelinePanel.setTitle('Timeline');
                    APP.timelinePanel.hide();
                }
            }
            log.info(`S-111 visibility changed (${s111Ds.name}):`, visible);
        }

        // S-102 Bathymetry
        const ihoMgr = APP.ihoSurfaceManager;
        if (datasetId === APP.s102DatasetId && ihoMgr._s102Mesh) {
            const isSpherical = APP.currentProjection === 'spherical';
            ihoMgr._s102Mesh.visible = visible && !isSpherical;
            if (ihoMgr._s102SphereMesh) ihoMgr._s102SphereMesh.visible = visible && isSpherical;
            log.info('S-102 visibility changed:', visible);
        }

        // S-104 Water Level
        const s104Layers = ihoMgr.s104Layers;
        if (datasetId === APP.s104DatasetId && s104Layers.length > 0) {
            const isSpherical = APP.currentProjection === 'spherical';
            for (const layer of s104Layers) {
                layer.mesh.visible = visible && !isSpherical;
                if (layer.sphereMesh) layer.sphereMesh.visible = visible && isSpherical;
            }
            if (APP.timelinePanel) {
                if (visible) {
                    APP.timelinePanel.show();
                } else {
                    APP.timelinePanel.hide();
                }
            }
            log.info('S-104 visibility changed:', visible);
        }

        // TS Water Column (any station)
        const tsRenderer = APP.tsRenderer;
        if (tsRenderer.stations[datasetId]?.mesh) {
            const st = tsRenderer.stations[datasetId];
            st.mesh.visible = visible && APP.currentProjection !== 'spherical';
            if (!tsRenderer.compositeActive) {
                if (visible) {
                    tsRenderer.switchStation(datasetId);
                    if (APP.timelinePanel) {
                        const pm = st.periods[st.activePeriodIdx]?.meta;
                        if (pm) {
                            APP.timelinePanel.setTimeRange(
                                { min: pm.firstEpoch * 1000, max: pm.lastEpoch * 1000 },
                                { snapToHour: true }
                            );
                            APP.timelinePanel.setTitle(`Timeline: TS \u2014 ${pm.label}`);
                        }
                        APP.timelinePanel.show();
                    }
                } else if (APP.timelinePanel) {
                    APP.timelinePanel.hide();
                }
            }
            log.info(`TS ${st.meta.station.name} visibility:`, visible);
        }
        APP.requestRender?.();
    }

    _onS111SubVisibility({ datasetId, tierKey, periodKey, layerIndex, visible }) {
        const APP = this.APP;
        const s111Renderer = APP.s111Renderer;

        if (layerIndex !== undefined) {
            const layer = s111Renderer.findLayer(layerIndex);
            if (layer) s111Renderer._applyLayerVisibility(layer, visible);
        } else {
            const ds = APP.projectManager.getDataset(datasetId);
            if (!ds) return;
            const hier = ds.s111Metadata.hierarchy;
            for (const tk in hier) {
                for (const pk in hier[tk].periods) {
                    for (const layerInfo of hier[tk].periods[pk].layers) {
                        const layer = s111Renderer.findLayer(layerInfo.layerIndex);
                        if (layer) s111Renderer._applyLayerVisibility(layer, layerInfo.visible !== false);
                    }
                }
            }
        }
        s111Renderer.setTimelineTitle();
    }

    _onStreamedCurrentsRemoved(datasetId, dataset) {
        const APP = this.APP;
        const streamed = APP._streamedCurrentsDatasetIds;
        if (!streamed?.has(datasetId)) return;
        streamed.delete(datasetId);

        const s111Renderer = APP.s111Renderer;
        const hier = dataset?.s111Metadata?.hierarchy;
        if (hier) {
            for (const tk in hier) {
                for (const pk in hier[tk].periods) {
                    for (const li of hier[tk].periods[pk].layers) {
                        if (Number.isFinite(li.layerIndex)) {
                            s111Renderer.removeLayerByIndex(li.layerIndex);
                        }
                    }
                }
            }
        }

        const hasIHO = APP.s111DatasetId && APP.projectManager.getDataset(APP.s111DatasetId);
        if (!hasIHO && streamed.size === 0 && APP.timelinePanel) {
            const s111Slider = document.getElementById('s111-trail-slider');
            if (s111Slider) s111Slider.style.display = 'none';
        }

        log.info(`Streamed currents dataset cleaned up: ${dataset?.name || datasetId}`);
    }
}
