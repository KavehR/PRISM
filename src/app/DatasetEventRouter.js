/**
 * DatasetEventRouter.js — Routes dataset lifecycle events to renderers and UI.
 *
 * Extracted from prism-app.html to reduce the god-module.  Handles:
 *   - ACTIVE_DATASET_CHANGED  → texture swap, controls rebuild, timeline sync
 *   - ACTIVE_GROUP_CHANGED    → merged controls, composite timeline, MHW
 *   - VISIBILITY_CHANGED      → per-renderer show/hide dispatch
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
    }

    // ================================================================
    // Active volume
    // ================================================================

    /**
     * Point the volume engine's active-slot aliases at this volume (read by
     * the bridge, pivot, voxel hover, Go-to and lasso extents) and apply its
     * render mode and lighting, which the engine still shares between slots.
     * Each volume's layer owns its slot, textures and timeline.
     */
    _activateVolume(dataset) {
        const APP = this.APP;
        const vr = APP.volumeRenderer;
        if (dataset?.dataSpec !== DataSpec.VOLUMETRIC_3D || !vr?._datasetSlots.has(dataset.id)) return;
        // Routine re-selection must not re-apply state (setRenderMode zeroes MIP lighting)
        if (vr._activeDatasetId === dataset.id) return;
        vr.setActiveDataset(dataset.id);
        const vis = dataset.visualization || {};
        if (vis.renderMode) vr.setRenderMode(vis.renderMode);
        if (Number.isFinite(vis.lighting)) vr.setLightingIntensity(vis.lighting);

        // Refresh LassoTool extents
        if (APP.lassoTool && vr.meshPlanar) {
            const meshScale = vr.meshPlanar.scale;
            const volumeHalfSize = new THREE.Vector3(meshScale.x / 2, meshScale.z / 2, meshScale.y / 2);
            APP.lassoTool.setVolumeHalfSize(volumeHalfSize);
        }

        this._updateCornerLabels();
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

        // Vector fields (currents): the display widgets act on this dataset
        if (dataset.dataSpec === DataSpec.S111_CURRENT) {
            const tr = dataset.s111Metadata?.timeRange;
            if (tr?.max > 0) APP.timelinePanel.setTimeRange(tr);
            APP.timelinePanel.setTitle(`Timeline: ${dataset.name}`);
            APP.timelinePanel.show();
            this._showVectorFieldWidgets();
            return;
        }

        // 2-D fields whose grids are frames over time (e.g. S-104 water levels)
        if (dataset.dataSpec === DataSpec.OVERLAY_2D) {
            APP.timelinePanel.setTimeRange(dataset.fieldMetadata.timeRange);
            APP.timelinePanel.setTitle(`Timeline: ${dataset.name}`);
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

        // Tracks: the arrows widget acts on this dataset
        if (dataset.dataSpec === DataSpec.TRACKING_DATA) {
            const tr = dataset.trackingMetadata?.timeRange;
            if (tr?.max > 0) APP.timelinePanel.setTimeRange(tr);
            APP.timelinePanel.setTitle(`Timeline: ${dataset.name}`);
            APP.timelinePanel.show();
            const toggle = this._ensureTrackingArrowToggle();
            if (toggle) {
                toggle.style.display = 'flex';
                toggle.sync?.();
            }
            return;
        }

        // Volumes over time (streams, MEDSEA series)
        if (dataset.dataSpec === DataSpec.VOLUMETRIC_3D) {
            const frames = APP.layers?.get(dataset.id)?.frameCount;
            APP.timelinePanel.setTimeRange(dataset.dataMetadata.timeRange);
            APP.timelinePanel.setTitle(`Timeline: ${dataset.name}${frames > 1 ? ` \u2014 ${frames} frames` : ''}`);
            APP.timelinePanel.show();
            return;
        }

        // GeoTectonic seismicity (earthquake progressive reveal)
        if (dataset.dataSpec === DataSpec.GEO_TECTONIC && dataset.dataMetadata?.colorQuantified) {
            const tr = dataset.dataMetadata.timeRange;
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

    /** Show the vector-field display widgets (Arrow Size … physics), synced to their targets. */
    _showVectorFieldWidgets() {
        for (const ensure of [
            this._ensureS111TrailSlider,
            this._ensureS111ParticleToggle,
            this._ensureS111SmokeToggle,
            this._ensureS111PhysicsToggles,
        ]) {
            const el = ensure?.();
            if (el) el.style.display = 'flex';
        }
        this.APP._syncVectorFieldWidgets?.();
        this.APP.dockManager?.recalculateLayout();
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
                const tr = ds.dataMetadata?.timeRange || ds.s111Metadata?.timeRange;
                if (tr) {
                    if (tr.min < tMin) tMin = tr.min;
                    if (tr.max > tMax) tMax = tr.max;
                }
            }

            if (tMin < tMax) {
                // Each child's layer is on the timeline already (its own registration)
                const hasCurrents = timelineChildren.some(
                    (ds) => ds.visualization?.visible !== false && ds.dataSpec === DataSpec.S111_CURRENT
                );

                APP.timelinePanel.setTimeRange({ min: tMin, max: tMax });
                const visCount = timelineChildren.filter((d) => d.visualization?.visible !== false).length;
                APP.timelinePanel.setTitle(`Timeline: ${groupKey} \u2014 ${visCount} layers synced`);
                APP.timelinePanel.show();

                // The display widgets act on the group's vector fields
                if (hasCurrents) this._showVectorFieldWidgets();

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

        const dataset = APP.projectManager.getDataset(datasetId);
        if (!dataset) return;

        this._activateVolume(dataset);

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

        const childDatasets = childIds.map((id) => APP.projectManager.getDataset(id)).filter(Boolean);

        // Single-child group — delegate to per-dataset paths
        if (childDatasets.length === 1) {
            const child = childDatasets[0];
            this._activateVolume(child);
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

        const volDs = projectManager.getDataset(datasetId);

        // GEBCO_2024 DEM
        if (datasetId === projectManager.gebcoDatasetId && APP.demRendererGEBCO) {
            APP.demRendererGEBCO.setVisible(visible);
            if (visible && APP.currentProjection !== 'spherical') APP.demRendererGEBCO.renderTiles();
            // If a WMS drape is visible, restore overlay at stored opacity
            if (visible) {
                for (const [wmsId, layer] of APP.layers ?? []) {
                    if (layer.drapeTerrain && layer.shown) {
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

        // Tracks: the eye also shows or hides the timeline
        if (volDs?.dataSpec === DataSpec.TRACKING_DATA && APP.timelinePanel) {
            if (visible) {
                APP.timelinePanel.setTitle('Timeline');
                APP.timelinePanel.show();
            } else {
                APP.timelinePanel.hide();
            }
        }

        // Dataset layers
        if (APP.layers?.setVisible(datasetId, visible)) {
            log.info(`Layer visibility changed (${datasetId}):`, visible);
        }

        // Vector fields: the eye also shows or hides the timeline
        if (volDs?.dataSpec === DataSpec.S111_CURRENT && APP.timelinePanel) {
            if (visible) {
                const tr = volDs.s111Metadata?.timeRange;
                if (tr?.max > 0) APP.timelinePanel.setTimeRange(tr);
                APP.timelinePanel.setTitle(`Timeline: ${volDs.name}`);
                APP.timelinePanel.show();
            } else {
                APP.timelinePanel.setTitle('Timeline');
                APP.timelinePanel.hide();
            }
        }

        // 2-D fields over time: the eye also shows or hides the timeline
        if (volDs?.dataSpec === DataSpec.OVERLAY_2D && volDs.getVisualizationAptitudes().supportsTimeline) {
            if (visible) APP.timelinePanel?.show();
            else APP.timelinePanel?.hide();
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
}
