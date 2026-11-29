/**
 * DatasetEventRouter.js — Routes dataset lifecycle events to renderers and UI.
 *
 * Extracted from prism-app.html to reduce the god-module.  Handles:
 *   - ACTIVE_DATASET_CHANGED  → texture swap, controls rebuild, timeline sync
 *   - ACTIVE_GROUP_CHANGED    → merged controls, composite timeline
 *   - VISIBILITY_CHANGED      → per-renderer show/hide dispatch
 *   - DATASET_REMOVED         → the control sections for what the selection keeps
 *
 * All state accessed through the constructor-injected APP reference.
 *
 * @license MIT
 */

import * as THREE from 'three';
import { DataSpec, DatasetEvents } from '../project/Dataset.js';
import { ProjectEvents } from '../project/ProjectManager.js';
import { typeRegistry } from '../types/TypeRegistry.js';
import { createLogger } from '../utils/Logger.js';
import { isBundled } from './BundledData.js';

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
     * @param {Function} [opts.typeRow] - A type's timeline row (registration timelineRow), made once (Timeline.js)
     * @param {Function} [opts.typeRows] - The types' rows made so far
     * @param {Function} [opts.effectRow] - A volume effect's timeline row, made once (Timeline.js)
     * @param {Function} [opts.effectRows] - The volume effects' rows made so far
     * @param {Function} [opts.ensureMantleDynamicsToggle] - The page's Mantle Dynamics row (prism-app)
     * @param {Function} opts.updateCornerLabels
     * @param {Object} [opts.exclusions] - The dataset controls a spin-off
     *   leaves out (ControlFolders.js controlExclusions)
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
        this._typeRow = opts.typeRow;
        this._typeRows = opts.typeRows;
        this._effectRow = opts.effectRow;
        this._effectRows = opts.effectRows;
        this._ensureMantleDynamicsToggle = opts.ensureMantleDynamicsToggle;
        this._updateCornerLabels = opts.updateCornerLabels;
        this._exclusions = opts.exclusions ?? null;
    }

    /** The selection's control schema without what a spin-off leaves out */
    _schema(schema, datasets) {
        return this._exclusions ? this._exclusions.schema(schema, datasets) : schema;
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

        // A dataset of the selection removed: the sections that no longer apply leave
        eventBus.on(ProjectEvents.DATASET_REMOVED, () =>
            this._showSections(this.APP.projectManager.getSelectedDatasets())
        );
    }

    /** The registered control sections under the selection's folders */
    _showSections(datasets) {
        this.APP.controlFactory?.showSections(datasets, this.APP);
    }

    // ================================================================
    // Active volume
    // ================================================================

    /**
     * A volume was selected: the lasso takes its extents. (Each volume's
     * layer owns its slot, settings, textures and timeline.)
     */
    _activateVolume(dataset) {
        const APP = this.APP;
        const mesh = dataset?.dataSpec === DataSpec.VOLUMETRIC_3D && APP.layers?.get(dataset.id)?.slot?.meshPlanar;
        if (!mesh) return;
        if (APP.lassoTool) {
            const s = mesh.scale;
            APP.lassoTool.setVolumeHalfSize(new THREE.Vector3(s.x / 2, s.z / 2, s.y / 2));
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
        for (const row of this._typeRows?.() || []) row.style.display = 'none';
        for (const row of this._effectRows?.() || []) row.style.display = 'none';
        const mantleToggle = document.getElementById('mantle-dynamics-toggle');
        if (mantleToggle) mantleToggle.style.display = 'none';
        APP._disableMantleDynamics?.();
        // The volume effects' rows this dataset shows (e.g. an earthquake dataset's Shockwaves)
        for (const effect of typeRegistry.volumeEffects()) {
            if (!effect.timeline?.shows?.(dataset)) continue;
            const row = this._effectRow?.(effect);
            if (row) row.style.display = 'flex';
        }

        // The bundled UU-P07 volume — Mantle Dynamics simulation (no supportsTimeline
        // flag), on a page that has it; elsewhere a volume without time
        if (isBundled(dataset, 'uup07') && this._ensureMantleDynamicsToggle) {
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

        // Tropical Signals station: the timeline shows all its periods
        if (dataset.dataSpec === DataSpec.TS_WATER_COLUMN) {
            const tr = dataset.tsMetadata?.timeRange;
            if (tr?.max > tr?.min) APP.timelinePanel.setTimeRange(tr, { snapToHour: true });
            APP.timelinePanel.setTitle(`Timeline: TS \u2013 ${dataset.name}`);
            APP.timelinePanel.show();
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
            return;
        }

        // A type that gives its span and clock (registration timeSpan, e.g. particles)
        const type = typeRegistry.get(dataset.dataSpec);
        const span = type?.timeSpan?.(dataset);
        if (span) APP.timelinePanel.setTimeRange(span.range, span.options);
        // and its own row (registration timelineRow, e.g. the particles' Currents, Size, Trail)
        const row = type?.timelineRow && this._typeRow?.(type);
        if (row) {
            row.style.display = 'flex';
            row.sync?.(dataset);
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

        if (!APP.timelinePanel || !childIds || childIds.length === 0) {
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
        for (const row of this._typeRows?.() || []) row.style.display = 'none';
        for (const row of this._effectRows?.() || []) row.style.display = 'none';
        const mantleToggle2 = document.getElementById('mantle-dynamics-toggle');
        if (mantleToggle2) mantleToggle2.style.display = 'none';
        APP._disableMantleDynamics?.();

        const firstChild = APP.projectManager.getDataset(childIds[0]);
        if (!firstChild) {
            APP.timelinePanel.hide();
            return;
        }
        const apt = firstChild.getVisualizationAptitudes();
        if (!apt.supportsTimeline) {
            APP.timelinePanel.hide();
            return;
        }

        // Single-child group — delegate to per-dataset sync
        if (childIds.length === 1) {
            this.syncTimelineForDataset(firstChild);
            return;
        }

        // Multi-child TS group — the timeline spans all its stations
        if (firstChild.dataSpec === DataSpec.TS_WATER_COLUMN) {
            let min = Infinity,
                max = -Infinity;
            for (const ds of childDatasets) {
                const tr = ds.tsMetadata?.timeRange;
                if (!(tr?.max > tr?.min)) continue;
                min = Math.min(min, tr.min);
                max = Math.max(max, tr.max);
            }

            if (!(max > min)) {
                APP.timelinePanel.hide();
                return;
            }

            APP.timelinePanel.setTimeRange({ min, max }, { snapToHour: true });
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
            const schema = this._schema(dataset._inferredSchema || dataset.getControlSchema(), [dataset]);
            APP.controlFactory.buildFromSchema(schema, dataset, bridge);
            APP.navigationHelpers?.attachElevationSyncCheckbox();
            this._showSections([dataset]);
        }

        this._syncGlobalControls(APP, dataset);
        this._exclusions?.clipping(APP.controlPanel, [dataset]);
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
                const schema = this._schema(child._inferredSchema || child.getControlSchema(), [child]);
                const bridge = this._createBridgeForDataset(APP, child);
                APP.controlFactory.buildFromSchema(schema, child, bridge);
                APP.navigationHelpers?.attachElevationSyncCheckbox();
                this._showSections([child]);
            }
            this._syncGlobalControls(APP, child);
            this._exclusions?.clipping(APP.controlPanel, [child]);
            APP.navigationHelpers?.updateDataInfo(child);
            APP.navigationHelpers?.updateGoToBar();
            this.syncTimelineForDataset(child);
            return;
        }

        // Multi-child group — merged controls, without what any child leaves out
        if (childDatasets.length > 0 && APP.controlFactory) {
            const firstChild = childDatasets[0];
            const schema = this._schema(this._mergeGroupSchemas(childDatasets), childDatasets);
            const mergedBridge = this._createMergedBridge(APP, childDatasets);
            APP.controlFactory.buildFromSchema(schema, firstChild, mergedBridge, childDatasets);
            APP.navigationHelpers?.attachElevationSyncCheckbox();
            APP.navigationHelpers?.showGroupHeader(groupKey, childDatasets.length);
            this._showSections(childDatasets);
            this._syncGlobalControls(APP, firstChild);
            this._exclusions?.clipping(APP.controlPanel, childDatasets);
        } else {
            APP.navigationHelpers?.showGroupPlaceholder(groupKey, childIds);
            this._showSections([]);
        }

        APP.navigationHelpers?.updateGoToBar();
        this.syncTimelineForGroup(groupKey, childIds);
    }

    _onVisibilityChanged(datasetId, visible) {
        const APP = this.APP;
        const projectManager = APP.projectManager;

        const volDs = projectManager.getDataset(datasetId);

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
            // A terrain shown again: the WMS overlay painting it at that overlay's opacity
            const terrain = visible ? APP.layers.get(datasetId).renderer : null;
            for (const [wmsId, layer] of terrain ? APP.layers : []) {
                if (layer.drapeTerrain === terrain && layer.paintsTerrain) {
                    // A stack of draped layers carries every layer's opacity in its image
                    const opacity =
                        layer.terrainOverlayOpacity ?? projectManager.getDataset(wmsId)?.visualization?.opacity ?? 1.0;
                    terrain.setOverlayOpacity(opacity);
                    break;
                }
            }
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

        // Tropical Signals station outside a selected group: the eye also
        // shows the timeline over its periods, or hides it
        if (volDs?.dataSpec === DataSpec.TS_WATER_COLUMN && APP.timelinePanel && !projectManager.activeGroupId) {
            if (visible) {
                const tr = volDs.tsMetadata?.timeRange;
                if (tr?.max > tr?.min) APP.timelinePanel.setTimeRange(tr, { snapToHour: true });
                APP.timelinePanel.setTitle(`Timeline: TS \u2013 ${volDs.name}`);
                APP.timelinePanel.show();
            } else {
                APP.timelinePanel.hide();
            }
        }
        APP.requestRender?.();
    }
}
