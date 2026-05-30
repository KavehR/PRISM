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
            const pm = app.projectManager;
            const dem = datasetId === pm?.gebcoDatasetId ? app.demRendererGEBCO : app.demRendererVGG;
            if (!dem) return;

            switch (controlId) {
                case 'render_mode': {
                    const wire = value === 'wireframe';
                    if (dem.planeMaterial) dem.planeMaterial.wireframe = wire;
                    if (dem._cpuMaterial) dem._cpuMaterial.wireframe = wire;
                    if (dem._atlasMaterial) dem._atlasMaterial.wireframe = wire;
                    dem.settings.wireframe = wire;
                    break;
                }
                case 'opacity':
                    if (dem.setOpacity) dem.setOpacity(value);
                    // Coupled opacity: if a WMS drape is visible on this DEM,
                    // sync the overlay opacity to match.
                    if (app._wmsOverlays) {
                        for (const [, wmsR] of app._wmsOverlays) {
                            if (wmsR.onTileComposite && wmsR._datasetVisible !== false) {
                                dem.setOverlayTexture(dem.planeMaterial?.uniforms?.overlayTexture?.value, value);
                                break;
                            }
                        }
                    }
                    break;
                case 'exaggeration_surface':
                    if (app._elevationAllSync && typeof app.setSurfaceExaggeration === 'function') {
                        app.setSurfaceExaggeration(value);
                    } else {
                        dem.setElevationExaggeration(value, dem._depthExaggeration || 1);
                    }
                    break;
                case 'exaggeration_depth':
                    if (app._elevationAllSync && typeof app.setDepthExaggeration === 'function') {
                        app.setDepthExaggeration(value);
                    } else {
                        dem.setElevationExaggeration(dem._surfaceExaggeration || 1, value);
                    }
                    break;
                case 'shading_model':
                    if (dem.setShadingModel) dem.setShadingModel(value);
                    break;
                case 'ambient':
                    if (dem.setAmbient) dem.setAmbient(value);
                    break;
                case 'diffuse_intensity':
                    if (dem.setDiffuseIntensity) dem.setDiffuseIntensity(value);
                    break;
                case 'specular_intensity':
                    if (dem.setSpecularIntensity) dem.setSpecularIntensity(value);
                    break;
                case 'specular_color':
                    if (dem.setSpecularColor) dem.setSpecularColor(value);
                    break;
                case 'shininess':
                    if (dem.setShininess) dem.setShininess(value);
                    break;
                case 'glossiness':
                    if (dem.setGlossiness) dem.setGlossiness(value);
                    break;
                case 'fresnel_boost':
                    if (dem.setFresnelBoost) dem.setFresnelBoost(value);
                    break;
                case 'roughness':
                    if (dem.setRoughness) dem.setRoughness(value);
                    break;
                case 'anisotropy':
                    if (dem.setAnisotropy) dem.setAnisotropy(value);
                    break;
                case 'aniso_rotation':
                    if (dem.setAnisoRotation) dem.setAnisoRotation(value);
                    break;
                case 'ao_intensity':
                    if (dem.setAoIntensity) dem.setAoIntensity(value);
                    break;
                case 'light_azimuth':
                    if (dem.setLightAzimuth) dem.setLightAzimuth(value);
                    break;
                case 'light_elevation':
                    if (dem.setLightElevation) dem.setLightElevation(value);
                    break;
                case 'sampling_mode':
                    if (dem.setSamplingMode) dem.setSamplingMode(parseInt(value));
                    break;
                case 'color_ramp':
                    if (typeof app.loadGradientForDEM === 'function') {
                        app.loadGradientForDEM(dem);
                    }
                    break;
            }
        },
        getInitialValue(controlId) {
            const pm = app.projectManager;
            const dem = datasetId === pm?.gebcoDatasetId ? app.demRendererGEBCO : app.demRendererVGG;
            if (!dem) return undefined;
            switch (controlId) {
                case 'opacity':
                    return dem.settings?.opacity;
                case 'render_mode':
                    return dem.settings?.wireframe ? 'wireframe' : 'solid';
                default:
                    return undefined;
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
    const _vis = () => {
        const ds = app.projectManager?.getDataset(datasetId);
        return ds?.visualization;
    };
    return {
        applyValue(controlId, value) {
            switch (controlId) {
                case 'render_mode': {
                    if (app.volumeRenderer) {
                        app.volumeRenderer.setRenderMode(value);
                        // setRenderMode already forces lighting off for flat MIP
                        // and restores the stored value for iso/mip_lit
                    }
                    const v = _vis();
                    if (v) v.renderMode = value;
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
                    {
                        const v = _vis();
                        if (v) v.thresholdMin = value;
                    }
                    break;
                case 'threshold_max':
                    app.rangeMax = value;
                    if (app.volumeRenderer) app.volumeRenderer.setRangeMax(value);
                    if (typeof app.updateTemperatureLabels === 'function') app.updateTemperatureLabels();
                    {
                        const v = _vis();
                        if (v) v.thresholdMax = value;
                    }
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
                    {
                        const v = _vis();
                        if (v) v.opacity = value;
                    }
                    break;
                case 'lighting':
                    if (app.volumeRenderer) app.volumeRenderer.setLightingIntensity(value);
                    {
                        const v = _vis();
                        if (v) v.lighting = value;
                    }
                    break;
                case 'ray_steps':
                    if (app.volumeRenderer) app.volumeRenderer.setSteps(value);
                    {
                        const v = _vis();
                        if (v) v.raySteps = value;
                    }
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
                case 'volume_exaggeration':
                    // Independent per-slot exaggeration for deep-Earth volumes.
                    // Only emitted by Dataset.getControlSchema() when the
                    // dataset's |altitude| exceeds ±50 km of sea level.
                    if (typeof app.setVolumeIndependentExaggeration === 'function') {
                        app.setVolumeIndependentExaggeration(datasetId, value);
                    }
                    break;
                case 'depth_ruler':
                    if (typeof app.setDepthRulerVisible === 'function') {
                        app.setDepthRulerVisible(value);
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
 * Create a bridge for WMS_OVERLAY datasets. Routes schema control changes
 * (opacity, style, time, elevation) to the per-dataset WMSOverlayRenderer
 * tracked in `app._wmsOverlays`.
 */
export function createWmsBridge(app, datasetId) {
    return {
        applyValue(controlId, value) {
            const renderer = app._wmsOverlays?.get(datasetId);
            if (!renderer) return;
            // Drape mode: shading controls route to the host DEM renderer.
            const dem = renderer.onTileComposite ? app.demRendererGEBCO || app.demRendererVGG : null;
            switch (controlId) {
                case 'opacity':
                    if (dem) {
                        dem.setOverlayTexture(dem.planeMaterial?.uniforms?.overlayTexture?.value, value);
                        // Coupled opacity: if both drape and host DEM are visible,
                        // sync the DEM's own opacity to match the overlay.
                        const hostDs = app.projectManager?.getDataset(app.projectManager?.gebcoDatasetId);
                        if (hostDs?.visualization?.visible !== false) {
                            dem.setOpacity(value);
                        }
                    } else {
                        renderer.setOpacity(value);
                    }
                    break;
                case 'shading_model': {
                    if (!dem) break;
                    const map = { unlit: 0, lambert: 1, phong: 2, 'blinn-phong': 3 };
                    dem._setShadingUniform('shadingModel', map[value] ?? 0);
                    break;
                }
                case 'diffuse_intensity':
                    if (dem) dem._setShadingUniform('uDiffuseIntensity', value);
                    break;
                case 'ambient':
                    if (dem) dem._setShadingUniform('uAmbient', value);
                    break;
                case 'wms_style':
                    renderer.setStyle(value);
                    break;
                case 'wms_time':
                    renderer.setTime(value);
                    break;
                case 'wms_elevation':
                    renderer.setElevation(value);
                    break;
            }
        },
    };
}

/**
 * Create a bridge for WFS_VECTOR datasets. Routes schema control changes
 * (opacity, color, point size) to the per-dataset WFSVectorRenderer
 * tracked in `app._wfsVectors`.
 */
export function createWfsBridge(app, datasetId) {
    return {
        applyValue(controlId, value) {
            const renderer = app._wfsVectors?.get(datasetId);
            if (!renderer) return;
            switch (controlId) {
                case 'opacity':
                    renderer.setOpacity(value);
                    break;
                case 'wfs_color':
                    renderer.setColor(value);
                    break;
                case 'wfs_point_size':
                    renderer.setPointSize(value);
                    break;
            }
        },
    };
}

/**
 * Create a bridge for WCS_COVERAGE datasets. Routes opacity + elevation
 * exaggeration to the per-dataset WCSCoverageRenderer tracked in
 * `app._wcsCoverages`.
 */
export function createWcsBridge(app, datasetId) {
    return {
        applyValue(controlId, value) {
            const renderer = app._wcsCoverages?.get(datasetId);
            if (!renderer) return;
            switch (controlId) {
                case 'opacity':
                    renderer.setOpacity(value);
                    break;
                case 'wcs_elevation_exaggeration':
                    renderer.setElevationExaggeration(value);
                    break;
            }
        },
    };
}

/**
 * Create a bridge for SOS_STATIONS datasets. Routes opacity + point size
 * to the per-dataset SOSStationRenderer tracked in `app._sosStations`.
 */
export function createSosBridge(app, datasetId) {
    return {
        applyValue(controlId, value) {
            const renderer = app._sosStations?.get(datasetId);
            if (!renderer) return;
            switch (controlId) {
                case 'opacity':
                    renderer.setOpacity(value);
                    break;
                case 'sos_point_size':
                    renderer.setPointSize(value);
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
                case 'exaggeration_surface':
                    if (app._elevationAllSync && typeof app.setSurfaceExaggeration === 'function') {
                        app.setSurfaceExaggeration(value);
                    } else if (typeof app.setIHOElevationExaggeration === 'function') {
                        app.setIHOElevationExaggeration();
                    }
                    break;
                case 'exaggeration_depth':
                    if (app._elevationAllSync && typeof app.setDepthExaggeration === 'function') {
                        app.setDepthExaggeration(value);
                    } else if (typeof app.setIHOElevationExaggeration === 'function') {
                        app.setIHOElevationExaggeration();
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
 * Create a bridge for S-111 current datasets (MEDSEA currents, streamed currents).
 */
export function createS111Bridge(app, datasetId) {
    return {
        applyValue(controlId, value) {
            switch (controlId) {
                case 'exaggeration_surface':
                    if (app._elevationAllSync && typeof app.setSurfaceExaggeration === 'function') {
                        app.setSurfaceExaggeration(value);
                    } else if (typeof app.setElevationExaggeration === 'function') {
                        app.setElevationExaggeration(value);
                    }
                    break;
                case 'exaggeration_depth':
                    if (app._elevationAllSync && typeof app.setDepthExaggeration === 'function') {
                        app.setDepthExaggeration(value);
                    } else if (typeof app.setElevationExaggeration === 'function') {
                        app.setElevationExaggeration(value);
                    }
                    break;
                case 'color_ramp':
                    if (app.s111GradientAdapter && typeof app.loadGradientForDEM === 'function') {
                        app.loadGradientForDEM(app.s111GradientAdapter);
                    }
                    break;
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
 * Merge control schemas from all children in a group into a union schema.
 * - Homogeneous groups (all same DataSpec): returns first child's schema with
 *   slider ranges widened to min-of-mins / max-of-maxes across children.
 * - Heterogeneous groups (mixed DataSpec): returns union of all unique control
 *   IDs, with duplicate-ID sliders merged by range.
 * @param {Object[]} childDatasets - Array of Dataset instances in the group
 * @returns {Array<Object>} Merged control schema
 */
export function mergeGroupSchemas(childDatasets) {
    if (!childDatasets || childDatasets.length === 0) return [];
    if (childDatasets.length === 1) {
        return childDatasets[0]._inferredSchema || childDatasets[0].getControlSchema();
    }

    // Collect all schemas
    const allSchemas = childDatasets.map((d) => d._inferredSchema || d.getControlSchema());

    // Build union: first occurrence wins structure, sliders get range-merged
    const seen = new Map(); // controlId → schema entry (cloned)

    for (const schema of allSchemas) {
        for (const entry of schema) {
            if (!seen.has(entry.id)) {
                seen.set(entry.id, { ...entry, options: { ...entry.options } });
            } else if (entry.type === 'slider') {
                // Widen slider range: min-of-mins, max-of-maxes
                const existing = seen.get(entry.id);
                if (existing.type === 'slider' && entry.options && existing.options) {
                    existing.options.min = Math.min(existing.options.min ?? 0, entry.options.min ?? 0);
                    existing.options.max = Math.max(existing.options.max ?? 1, entry.options.max ?? 1);
                }
            }
        }
    }

    // Drop per-layer color pickers from multi-child groups — a single
    // color control makes no sense when children have different colors.
    if (childDatasets.length > 1) seen.delete('layer_color');

    return Array.from(seen.values());
}

export function createGeoTectonicBridge(app, datasetId) {
    return {
        applyValue(controlId, value) {
            if (controlId === 'layer_color') {
                const layerName = app._geoTectonicLayerMap?.[datasetId];
                if (layerName && app.geoTectonicRenderer) {
                    const hex = typeof value === 'string' ? parseInt(value.replace('#', ''), 16) : value;
                    app.geoTectonicRenderer.setLayerColor(layerName, hex);
                }
            }
        },
    };
}

/**
 * Create a merged (fan-out) bridge that applies control values to children
 * in a group simultaneously.
 * - Homogeneous groups: fan-out to all children (TS uses applyTSValueAll).
 * - Heterogeneous groups: per-control routing — each controlId only fans out
 *   to children whose schema actually contains that control.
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

    const firstSpec = firstChild.dataSpec;
    const isHomogeneous = childDatasets.every((d) => d.dataSpec === firstSpec);

    if (isHomogeneous) {
        // All children share the same DataSpec — simple fan-out
        switch (firstSpec) {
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

    // Heterogeneous group: per-control routing
    // Build map of controlId → [bridges that support it]
    const routingMap = new Map();

    for (const dataset of childDatasets) {
        const schema = dataset._inferredSchema || dataset.getControlSchema();
        const controlIds = new Set(schema.map((e) => e.id));
        const bridge = createBridgeForDataset(app, dataset);

        for (const cid of controlIds) {
            if (!routingMap.has(cid)) routingMap.set(cid, []);
            routingMap.get(cid).push(bridge);
        }
    }

    return {
        applyValue(controlId, value) {
            const bridges = routingMap.get(controlId);
            if (bridges) {
                for (const bridge of bridges) {
                    bridge.applyValue(controlId, value);
                }
            }
        },
    };
}

/**
 * Wrap a bridge with method overrides using a Proxy. Any method NOT
 * listed in `overrides` is auto-forwarded to the inner bridge — so
 * future methods (getInitialValue, serialize, reset, …) can never
 * be silently dropped by a hand-written wrapper.
 */
function wrapBridge(inner, overrides) {
    return new Proxy(inner, {
        get(target, prop) {
            if (prop in overrides) return overrides[prop];
            const val = target[prop];
            return typeof val === 'function' ? val.bind(target) : val;
        },
    });
}

function _wrapWithElevation(app, inner) {
    return wrapBridge(inner, {
        applyValue(controlId, value) {
            if (controlId === 'exaggeration_surface') {
                if (typeof app.setSurfaceExaggeration === 'function') app.setSurfaceExaggeration(value);
                return;
            }
            if (controlId === 'exaggeration_depth') {
                if (typeof app.setDepthExaggeration === 'function') app.setDepthExaggeration(value);
                return;
            }
            inner.applyValue(controlId, value);
        },
    });
}

export function createBridgeForDataset(app, dataset) {
    let inner;
    switch (dataset.dataSpec) {
        case DataSpec.VOLUMETRIC_3D:
            inner = createVolumeBridge(app, dataset.id);
            break;
        case DataSpec.DEM_TILED:
            inner = createDEMBridge(app, dataset.id);
            break;
        case DataSpec.TRACKING_DATA:
            inner = createTrackingBridge(app, dataset.id);
            break;
        case DataSpec.COASTLINES:
            inner = createCoastlineBridge(app, dataset.id);
            break;
        case DataSpec.S111_CURRENT:
            inner = createS111Bridge(app, dataset.id);
            break;
        case DataSpec.S102_BATHYMETRY:
        case DataSpec.S104_WATER_LEVEL:
            inner = createIHOSurfaceBridge(app, dataset.id);
            break;
        case DataSpec.TS_WATER_COLUMN:
            inner = createTSBridge(app, dataset.id);
            break;
        case DataSpec.WMS_OVERLAY:
            inner = createWmsBridge(app, dataset.id);
            break;
        case DataSpec.WFS_VECTOR:
            inner = createWfsBridge(app, dataset.id);
            break;
        case DataSpec.WCS_COVERAGE:
            inner = createWcsBridge(app, dataset.id);
            break;
        case DataSpec.SOS_STATIONS:
            inner = createSosBridge(app, dataset.id);
            break;
        case DataSpec.GEO_TECTONIC:
            inner = createGeoTectonicBridge(app, dataset.id);
            break;
        default:
            inner = { applyValue() {} };
    }
    return _wrapWithElevation(app, inner);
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

        // Session 11: header checkbox reflects the DATASET's sync-participation
        // flag. syncSlidersForDataset below also sets this value from the
        // active bucket, so this assignment is mostly defensive for any
        // host that calls syncGlobalControls without a follow-up sync pass.
        const allSync = dataset.clipping?.allSync !== false;
        clipFolder.setHeaderCheckboxValue(allSync);

        // Sync curtain toggle + slider values + per-dataset depth slider range.
        // syncSlidersForDataset reconfigures the Top/Bottom Depth sliders
        // from the active dataset's dataMetadata.bounds.depth (NCOM 0..5,
        // UU-P07 -5..2815) and loads the correct bucket (synced / curtain /
        // independent) into the slider values.
        const cm = app.clippingManager;
        if (cm) {
            app.controlPanel.setValue('Curtain Mode', cm.curtain.enabledSets.has(dataset.id));
            cm.syncSlidersForDataset(dataset);
        }
    }

    // Elevation exaggeration sync (Operation Unified Elevation).
    //
    // - DEM / S-102 / S-104 activate → push the CURRENT global
    //   `APP.elevationExaggeration` into the per-dataset "Exaggeration"
    //   slider, so activating a second synced dataset after dragging the
    //   first doesn't snap the slider back to the dataset metadata's
    //   1.0 default. Also keeps the renderer state coherent since the
    //   initial-value read-from-metadata path doesn't know about the
    //   global multiplier.
    // - Deep-Earth VOLUMETRIC_3D activate → push the slot's own
    //   `independentExag` into the "Exaggeration (independent)" slider
    //   so the UI mirrors whatever the slot is currently rendering with
    //   across activations.
    // Push split elevation exaggeration values to the Elevation folder sliders
    // (present on ALL dataset types now).
    const surfExag = Number.isFinite(app.elevationExaggerationSurface) ? app.elevationExaggerationSurface : 1;
    const depthExag = Number.isFinite(app.elevationExaggerationDepth) ? app.elevationExaggerationDepth : 1;
    if (app.controlPanel.controls.has('Exaggeration (surface)')) {
        app.controlPanel.setValue('Exaggeration (surface)', surfExag);
    }
    if (app.controlPanel.controls.has('Exaggeration (depth)')) {
        app.controlPanel.setValue('Exaggeration (depth)', depthExag);
    }

    if (dataset.dataSpec === DataSpec.VOLUMETRIC_3D) {
        const slot = app.volumeRenderer?._datasetSlots?.get(dataset.id);
        const indep = Number.isFinite(slot?.independentExag) ? slot.independentExag : 1;
        if (app.controlPanel.controls.has('Exaggeration (independent)')) {
            app.controlPanel.setValue('Exaggeration (independent)', indep);
        }
    }

    // Switch gradient editor between DEM, IHO surfaces, and volume.
    // Gradient-capable datasets always show the editor docked to bottom;
    // non-gradient datasets hide it.
    const pm = app.projectManager;
    let hasGradient = false;
    if (dataset.id === pm?.gebcoDatasetId && app.demRendererGEBCO) {
        if (typeof app.loadGradientForDEM === 'function') app.loadGradientForDEM(app.demRendererGEBCO);
        hasGradient = true;
    } else if (dataset.id === pm?.vggDatasetId && app.demRendererVGG) {
        if (typeof app.loadGradientForDEM === 'function') app.loadGradientForDEM(app.demRendererVGG);
        hasGradient = true;
    } else if (dataset.id === app.s102DatasetId && app.s102GradientAdapter) {
        if (typeof app.loadGradientForDEM === 'function') app.loadGradientForDEM(app.s102GradientAdapter);
        hasGradient = true;
    } else if (dataset.id === app.s104DatasetId && app.s104GradientAdapter) {
        if (typeof app.loadGradientForDEM === 'function') app.loadGradientForDEM(app.s104GradientAdapter);
        hasGradient = true;
    } else if (dataset.dataSpec === DataSpec.VOLUMETRIC_3D) {
        if (typeof app.switchVolumeGradient === 'function') app.switchVolumeGradient(dataset);
        hasGradient = true;
    } else if (dataset.dataSpec === DataSpec.GEO_TECTONIC && dataset.dataMetadata?.colorQuantified) {
        if (app.seismicityGradientAdapter && typeof app.loadGradientForDEM === 'function') {
            app.loadGradientForDEM(app.seismicityGradientAdapter);
        }
        hasGradient = true;
    }

    // Auto-show docked to bottom for gradient-capable datasets;
    // hide for non-gradient datasets (Coastlines, Tracking, TS, etc.).
    const gm = app.gradientManager;
    const gc = gm?.panelElement;
    if (hasGradient && gc) {
        if (!app._gradientEditorVisible) {
            gc.style.display = 'flex';
            app._gradientEditorVisible = true;
        }
        // Ensure docked to bottom
        if (app.dockManager && gm.panelId) {
            const entry = app.dockManager.panels.get(gm.panelId);
            if (entry && entry.edge !== 'bottom') {
                app.dockManager.dockPanel(gm, 'bottom');
            } else if (entry && entry.edge === 'bottom') {
                app.dockManager.recalculateLayout();
            }
        }
    } else if (!hasGradient && gc && app._gradientEditorVisible) {
        gc.style.display = 'none';
        app._gradientEditorVisible = false;
        if (app.dockManager) app.dockManager.recalculateLayout();
    }
}
