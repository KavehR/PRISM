/**
 * ControlBridges.js - Bridge functions connecting schema-driven controls to renderer APIs.
 *
 * Each bridge maps control IDs (from Dataset.getControlSchema()) to the app-specific
 * renderer method calls. Bridges are created per-dataset and passed to ControlFactory.
 *
 * @license MIT
 */

import { DataSpec } from '../../project/Dataset.js';
import { createLogger } from '../../utils/Logger.js';

const log = createLogger('ControlBridges');

/**
 * Create a bridge for DEM_TILED datasets (GEBCO / VGG).
 * @param {Object} app - APP global object
 * @param {string} datasetId
 * @returns {{ applyValue(controlId: string, value: any): void }}
 */
export function createDEMBridge(app, datasetId) {
    return {
        applyValue(controlId, value) {
            const dem = datasetId === app.gebcoDatasetId ? app.demRendererGEBCO : app.demRendererVGG;
            if (!dem) return;

            switch (controlId) {
                case 'render_mode':
                    log.info('DEM render mode:', value);
                    break;
                case 'opacity':
                    if (dem.setOpacity) dem.setOpacity(value);
                    break;
                case 'elevation_exaggeration':
                    dem.setElevationExaggeration(value);
                    break;
                case 'color_ramp':
                    if (typeof app.loadGradientForDEM === 'function') {
                        app.loadGradientForDEM(dem);
                    }
                    break;
            }
        },
    };
}

/**
 * Create a bridge for VOLUMETRIC_3D datasets.
 * @param {Object} app - APP global object
 * @param {string} datasetId
 * @returns {{ applyValue(controlId: string, value: any): void }}
 */
export function createVolumeBridge(app, datasetId) {
    return {
        applyValue(controlId, value) {
            switch (controlId) {
                case 'render_mode': {
                    if (app.volumeRenderer) app.volumeRenderer.setRenderMode(value);
                    break;
                }
                case 'interpolation': {
                    if (app.volumeRenderer) {
                        app.volumeRenderer.setInterpolation(value, app.volumeTexture);
                        if (app.sphericalTexture) {
                            app.volumeRenderer.setInterpolation(value, app.sphericalTexture);
                        }
                    }
                    log.info('Interpolation mode:', value);
                    break;
                }
                case 'threshold_min':
                    app.rangeMin = value;
                    if (app.volumeRenderer) app.volumeRenderer.setRangeMin(value);
                    if (typeof app.updateTemperatureLabels === 'function') app.updateTemperatureLabels();
                    break;
                case 'threshold_max':
                    app.rangeMax = value;
                    if (app.volumeRenderer) app.volumeRenderer.setRangeMax(value);
                    if (typeof app.updateTemperatureLabels === 'function') app.updateTemperatureLabels();
                    break;
                case 'threshold_to_material':
                    app.thresholdToMaterial = value;
                    if (app.volumeRenderer) app.volumeRenderer.setThresholdToMaterial(value);
                    if (typeof app.updateTemperatureLabels === 'function') app.updateTemperatureLabels();
                    break;
                case 'opacity':
                    if (app.volumeRenderer) {
                        if (app.volumeRenderer.materialPlanar) {
                            app.volumeRenderer.materialPlanar.uniforms.opacity.value = value;
                        }
                        if (app.volumeRenderer.materialSpherical) {
                            app.volumeRenderer.materialSpherical.uniforms.opacity.value = value;
                        }
                    }
                    break;
                case 'lighting':
                    if (app.volumeRenderer) app.volumeRenderer.setLightingIntensity(value);
                    break;
                case 'ray_steps':
                    if (app.volumeRenderer) app.volumeRenderer.setSteps(value);
                    break;
                case 'trilinear':
                    if (app.volumeRenderer) {
                        log.info('Trilinear filtering:', value);
                    }
                    break;
                case 'color_ramp':
                    if (typeof app.restoreVolumeGradient === 'function') {
                        app.restoreVolumeGradient();
                    }
                    break;
            }
        },
    };
}

/**
 * Create a bridge for TRACKING_DATA datasets.
 * @param {Object} app - APP global object
 * @param {string} datasetId
 * @returns {{ applyValue(controlId: string, value: any): void }}
 */
export function createTrackingBridge(app, datasetId) {
    return {
        applyValue(controlId, value) {
            switch (controlId) {
                case 'render_mode':
                    if (app.trackingRenderer) {
                        log.info('Tracking render mode:', value);
                    }
                    break;
                case 'opacity':
                    if (app.trackingRenderer) {
                        app.trackingRenderer.setOpacity(value);
                    }
                    break;
                case 'time_range':
                    if (app.timelinePanel && Array.isArray(value)) {
                        log.info('Tracking time range:', value);
                    }
                    break;
            }
        },
    };
}

/**
 * Create a bridge for COASTLINES datasets.
 * @param {Object} app - APP global object
 * @param {string} datasetId
 * @returns {{ applyValue(controlId: string, value: any): void }}
 */
export function createCoastlineBridge(app, datasetId) {
    return {
        applyValue(controlId, value) {
            switch (controlId) {
                case 'opacity':
                    if (app.coastlineRenderer) {
                        app.coastlineRenderer.setOpacity(value);
                    }
                    break;
            }
        },
    };
}

/**
 * Create a bridge for S-102/S-104 IHO surface datasets.
 * Uses gradient adapter objects on APP that mimic DEMTileRenderer's gradient API.
 */
export function createIHOSurfaceBridge(app, datasetId) {
    return {
        applyValue(controlId, value) {
            switch (controlId) {
                case 'elevation_exaggeration':
                    if (typeof app.setIHOElevationExaggeration === 'function') {
                        app.setIHOElevationExaggeration(value);
                    }
                    break;
                case 'color_ramp': {
                    const adapter = datasetId === app.s102DatasetId ? app.s102GradientAdapter : app.s104GradientAdapter;
                    if (adapter && typeof app.loadGradientForDEM === 'function') {
                        app.loadGradientForDEM(adapter);
                    }
                    break;
                }
            }
        },
    };
}

/**
 * Dispatcher: create the appropriate bridge for a dataset.
 * @param {Object} app - APP global object
 * @param {Object} dataset - Dataset instance
 * @returns {{ applyValue(controlId: string, value: any): void }}
 */
/**
 * Create a bridge for TS_WATER_COLUMN datasets (Tropical Signals).
 */
export function createTSBridge(app, datasetId) {
    return {
        applyValue(controlId, value) {
            switch (controlId) {
                case 'ts_render_mode':
                    if (app.setTSInterpolation) app.setTSInterpolation(value);
                    break;
                case 'ts_opacity':
                    if (app._tsMaterial) app._tsMaterial.uniforms.opacity.value = value;
                    break;
                case 'ts_height_exag':
                    if (app.setTSHeightExaggeration) app.setTSHeightExaggeration(value);
                    break;
            }
        },
    };
}

/**
 * Create a merged (fan-out) bridge that applies control values to ALL children
 * in a group simultaneously. All children share the same DataSpec (Phase 1 policy).
 * @param {Object} app - APP global object
 * @param {Object[]} childDatasets - Array of Dataset instances in the group
 * @returns {{ applyValue(controlId: string, value: any): void }}
 */
export function createMergedBridge(app, childDatasets) {
    if (!childDatasets || childDatasets.length === 0) {
        return { applyValue() {} };
    }

    const firstChild = childDatasets[0];

    // Single-child groups use the standard bridge
    if (childDatasets.length === 1) {
        return createBridgeForDataset(app, firstChild);
    }

    // Defensive check: groups must be homogeneous (all children share same DataSpec)
    const firstSpec = firstChild.dataSpec;
    if (childDatasets.some((d) => d.dataSpec !== firstSpec)) {
        console.warn("createMergedBridge: group contains mixed DataSpec types — only first child's schema applies");
    }

    // Multi-child fan-out by DataSpec
    switch (firstChild.dataSpec) {
        case DataSpec.TS_WATER_COLUMN: {
            // TS stations need direct registry iteration via APP.applyTSValueAll
            const childIds = childDatasets.map((d) => d.id);
            return {
                applyValue(controlId, value) {
                    if (typeof app.applyTSValueAll === 'function') {
                        app.applyTSValueAll(childIds, controlId, value);
                    }
                },
            };
        }
        default: {
            // Generic fan-out: create per-child bridges, call each
            const bridges = childDatasets.map((d) => createBridgeForDataset(app, d));
            return {
                applyValue(controlId, value) {
                    for (const bridge of bridges) {
                        bridge.applyValue(controlId, value);
                    }
                },
            };
        }
    }
}

export function createBridgeForDataset(app, dataset) {
    switch (dataset.dataSpec) {
        case DataSpec.VOLUMETRIC_3D:
            return createVolumeBridge(app, dataset.id);
        case DataSpec.DEM_TILED:
            return createDEMBridge(app, dataset.id);
        case DataSpec.TRACKING_DATA:
            return createTrackingBridge(app, dataset.id);
        case DataSpec.COASTLINES:
            return createCoastlineBridge(app, dataset.id);
        case DataSpec.S102_BATHYMETRY:
        case DataSpec.S104_WATER_LEVEL:
            return createIHOSurfaceBridge(app, dataset.id);
        case DataSpec.TS_WATER_COLUMN:
            return createTSBridge(app, dataset.id);
        default:
            return { applyValue() {} };
    }
}

/**
 * Sync global controls (projection, clipping, gradient editor) for the active dataset.
 * @param {Object} app - APP global object
 * @param {Object} dataset - Dataset instance
 */
export function syncGlobalControls(app, dataset) {
    if (!dataset || !app.controlPanel) return;

    const aptitudes = dataset.getVisualizationAptitudes();

    // Update projection dropdown options
    app.controlPanel._updateDropdownOptions(
        'Projection',
        aptitudes.projections.map((p) => p.label)
    );

    // Show/hide Lasso Tool based on aptitudes
    const lassoFolder = app.controlPanel.getFolder('Lasso Tool');
    if (lassoFolder) {
        lassoFolder.element.style.display = aptitudes.supportsLasso ? '' : 'none';
    }

    // Show/hide clipping folder based on aptitudes (matches lasso folder pattern above)
    const clipFolder = app.controlPanel.getFolder('Geographic Clipping');
    if (clipFolder) {
        clipFolder.element.style.display = aptitudes.supportsClipping ? '' : 'none';

        let checked = true;
        const datasetId = dataset.id;
        if (datasetId === app.volumeDatasetId) checked = app.clipping.enableVolume;
        else if (datasetId === app.gebcoDatasetId) checked = app.clipping.enableGEBCO;
        else if (datasetId === app.vggDatasetId) checked = app.clipping.enableVGG;
        else if (datasetId === app.coastlineDatasetId) checked = app.clipping.enableCoastlines;
        clipFolder.setHeaderCheckboxValue(checked);

        // Sync curtain toggle + slider values
        const cm = app.clippingManager;
        if (cm) {
            app.controlPanel.setValue('Curtain Mode', cm.curtain.enabledSets.has(dataset.id));
            if (cm.curtain.active) {
                cm.syncSlidersForDataset(dataset.id);
            }
        }
    }

    // Switch gradient editor between DEM, IHO surfaces, and volume
    if (dataset.id === app.gebcoDatasetId && app.demRendererGEBCO) {
        if (typeof app.loadGradientForDEM === 'function') app.loadGradientForDEM(app.demRendererGEBCO);
    } else if (dataset.id === app.vggDatasetId && app.demRendererVGG) {
        if (typeof app.loadGradientForDEM === 'function') app.loadGradientForDEM(app.demRendererVGG);
    } else if (dataset.id === app.s102DatasetId && app.s102GradientAdapter) {
        if (typeof app.loadGradientForDEM === 'function') app.loadGradientForDEM(app.s102GradientAdapter);
    } else if (dataset.id === app.s104DatasetId && app.s104GradientAdapter) {
        if (typeof app.loadGradientForDEM === 'function') app.loadGradientForDEM(app.s104GradientAdapter);
    } else {
        if (typeof app.restoreVolumeGradient === 'function') app.restoreVolumeGradient();
    }
}
