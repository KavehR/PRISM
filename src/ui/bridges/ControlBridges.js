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
    let _resDebounce = null;
    const _debouncedRecreate = () => {
        clearTimeout(_resDebounce);
        _resDebounce = setTimeout(() => {
            if (app.viewportManager) app.viewportManager.recreateTexture();
        }, 150);
    };
    return {
        applyValue(controlId, value) {
            switch (controlId) {
                case 'render_mode': {
                    if (app.volumeRenderer) {
                        app.volumeRenderer.setRenderMode(value);
                    }
                    const v = _vis();
                    if (v) v.renderMode = value;
                    break;
                }
                case 'interpolation': {
                    if (app.volumeRenderer) {
                        const vr = app.volumeRenderer;
                        vr.setInterpolation(value);
                        if (vr.sphericalTexture) {
                            vr.setInterpolation(value, vr.sphericalTexture);
                        }
                    }
                    {
                        const v = _vis();
                        if (v) v.interpolation = value;
                    }
                    break;
                }
                case 'resolution_lon':
                case 'resolution_lat':
                case 'resolution_depth': {
                    const vm = app.viewportManager;
                    if (vm) {
                        const axis = controlId === 'resolution_lon' ? 'x' : controlId === 'resolution_lat' ? 'y' : 'z';
                        const ds = app.projectManager?.getDataset(datasetId);
                        const dimKey = axis === 'x' ? 'x' : axis === 'y' ? 'y' : 'z';
                        const nativeDim = ds?.dataMetadata?.dimensions?.[dimKey];
                        // Value equal to native dimension → no override (null)
                        const v = Math.round(value);
                        vm._resolutionOverride[axis] = nativeDim && v >= nativeDim ? null : v;
                    }
                    _debouncedRecreate();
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
                    {
                        const v = _vis();
                        if (v) v.thresholdToMaterial = value;
                    }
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
                case 'color_ramp':
                    if (typeof app.restoreVolumeGradient === 'function') {
                        app.restoreVolumeGradient();
                    }
                    break;
                case 'depth_ruler':
                    if (typeof app.setDepthRulerVisible === 'function') {
                        app.setDepthRulerVisible(value);
                    }
                    break;
            }
        },
        getInitialValue(controlId) {
            const vr = app.volumeRenderer;
            if (!vr) return undefined;
            const mat = vr.materialPlanar;
            switch (controlId) {
                case 'render_mode':
                    return vr._renderModeString || undefined;
                case 'threshold_min':
                    return mat?.uniforms?.rangeMin?.value;
                case 'threshold_max':
                    return mat?.uniforms?.rangeMax?.value;
                case 'threshold_to_material': {
                    const v = _vis();
                    return v?.thresholdToMaterial;
                }
                case 'opacity':
                    return mat?.uniforms?.opacity?.value;
                case 'lighting':
                    return mat?.uniforms?.lightingIntensity?.value;
                case 'ray_steps':
                    return mat?.uniforms?.steps?.value;
                default:
                    return undefined;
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
            const renderer = datasetId === app.coastlineHDDatasetId ? app.coastlineTileRenderer : app.coastlineRenderer;
            switch (controlId) {
                case 'opacity':
                    if (renderer) renderer.setOpacity(value);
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
                case 'opacity': {
                    if (dem) {
                        dem.setOverlayTexture(dem.planeMaterial?.uniforms?.overlayTexture?.value, value);
                    } else {
                        renderer.setOpacity(value);
                    }
                    // Persist so visibility round-trip + onTileComposite read it back
                    const ds = app.projectManager?.getDataset(datasetId);
                    if (ds?.visualization) ds.visualization.opacity = value;
                    break;
                }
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
/**
 * Layer indices of one S-111 dataset, routed like the visibility handler
 * (DatasetEventRouter._onVisibilityChanged): hierarchy, else flat
 * layerIndices, else every layer for the legacy single dataset (null).
 */
function _s111LayerIndices(app, datasetId) {
    const md = app.projectManager?.getDataset(datasetId)?.s111Metadata;
    const hier = md?.hierarchy;
    if (hier && Object.keys(hier).length > 0) {
        const indices = [];
        for (const tk in hier) {
            for (const pk in hier[tk].periods) {
                for (const li of hier[tk].periods[pk].layers) indices.push(li.layerIndex);
            }
        }
        return indices;
    }
    if (md?.layerIndices) return md.layerIndices;
    return datasetId === app.s111DatasetId ? null : [];
}

export function createS111Bridge(app, datasetId) {
    return {
        applyValue(controlId, value) {
            switch (controlId) {
                case 'opacity':
                    app.s111Renderer?.setOpacity(value, _s111LayerIndices(app, datasetId));
                    break;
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
 * Create a bridge for METAGENOME datasets (Metacube MetaDAG pathway view).
 * Reads/writes APP.mcSettings (settingsGUIParameters) and calls APP.mcUpdateRender.
 */
export function createMetaDAGBridge(app, datasetId) {
    return {
        applyValue(controlId, value) {
            const s = app.mcSettings;
            const u = app.mcUpdateRender;
            if (!s || !u) return;
            // MC state object (optional — only present in Metacube context)
            const mc = app.mcState;

            switch (controlId) {
                case 'reactions_opacity':
                    s.reactions_opacity = value;
                    u.updateReactionsOpacity();
                    break;
                case 'links_opacity':
                    s.links_opacity = value;
                    u.updateLinksOpacity();
                    break;
                case 'pathways_opacity':
                    s.pathways_opacity = value;
                    u.updatePathwaysOpacity();
                    break;
                case 'grid_opacity':
                    s.grid_opacity = value;
                    u.updateGridOpacity();
                    break;
                case 'labels':
                    s.display_all_reactions_labels = value;
                    if (mc) mc.animation.MC_LABELS_OFF = !value;
                    break;
                case 'scale_x':
                    s.reactions_X_scale = value;
                    u.updateReactionsScale();
                    break;
                case 'scale_y':
                    s.reactions_Y_scale = value;
                    u.updateReactionsScale();
                    break;
                case 'scale_z':
                    s.reactions_Z_scale = value;
                    u.updateReactionsScale();
                    break;
                case 'sort_reactions':
                    if (mc) mc.settings.sortReactionsBy = value;
                    u.rebuildGeometry();
                    break;
                case 'sort_pathways':
                    if (mc) mc.settings.sortPathwaysBy = value;
                    u.rebuildGeometry();
                    break;
            }
        },
        getInitialValue(controlId) {
            const s = app.mcSettings;
            const mc = app.mcState;
            if (!s) return undefined;
            switch (controlId) {
                case 'reactions_opacity': return s.reactions_opacity;
                case 'links_opacity':    return s.links_opacity;
                case 'pathways_opacity': return s.pathways_opacity;
                case 'grid_opacity':     return s.grid_opacity;
                case 'labels':           return s.display_all_reactions_labels;
                case 'scale_x':          return s.reactions_X_scale;
                case 'scale_y':          return s.reactions_Y_scale;
                case 'scale_z':          return s.reactions_Z_scale;
                case 'sort_reactions':   return mc?.settings?.sortReactionsBy ?? 'reaction';
                case 'sort_pathways':    return mc?.settings?.sortPathwaysBy ?? 'pathway';
                default: return undefined;
            }
        },
    };
}

/**
 * Create a bridge for KEGG_NETWORK datasets (Metacube metabolic map).
 */
export function createKEGGBridge(app, datasetId) {
    return {
        applyValue(controlId, value) {
            const kr = app.keggRenderer;
            if (!kr) return;

            switch (controlId) {
                case 'compound_opacity':
                    kr.setCompoundOpacity(value);
                    break;
                case 'pipe_opacity':
                    kr.setPipeOpacity(value);
                    break;
                case 'grid_opacity':
                    kr.setGridOpacity(value);
                    break;
                case 'scale_x': {
                    const s = kr.getScale();
                    kr.setScale(value, s.y, s.z);
                    break;
                }
                case 'scale_y': {
                    const s = kr.getScale();
                    kr.setScale(s.x, value, s.z);
                    break;
                }
                case 'scale_z': {
                    const s = kr.getScale();
                    kr.setScale(s.x, s.y, value);
                    break;
                }
            }
        },
        getInitialValue(controlId) {
            const kr = app.keggRenderer;
            if (!kr) return undefined;
            switch (controlId) {
                case 'compound_opacity': return kr.getCompoundOpacity();
                case 'pipe_opacity':     return kr.getPipeOpacity();
                case 'grid_opacity':     return kr.getGridOpacity();
                case 'scale_x':          return kr.getScale().x;
                case 'scale_y':          return kr.getScale().y;
                case 'scale_z':          return kr.getScale().z;
                default: return undefined;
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
        getInitialValue(controlId) {
            if (controlId === 'exaggeration_surface') {
                return Number.isFinite(app.elevationExaggerationSurface) ? app.elevationExaggerationSurface : undefined;
            }
            if (controlId === 'exaggeration_depth') {
                return Number.isFinite(app.elevationExaggerationDepth) ? app.elevationExaggerationDepth : undefined;
            }
            return inner.getInitialValue?.(controlId);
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
        case DataSpec.KEGG_NETWORK:
            inner = createKEGGBridge(app, dataset.id);
            break;
        case DataSpec.METAGENOME:
            inner = createMetaDAGBridge(app, dataset.id);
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

    // Show DEM-specific global controls only for a DEM (Data Resolution also
    // sets WMS overlay tile zoom). Planar Detail only in planar, Sphere Detail
    // only in spherical.
    const isDEM = dataset.dataSpec === DataSpec.DEM_TILED;
    const isWMS = dataset.dataSpec === DataSpec.WMS_OVERLAY;
    const _showControl = (name, vis) => {
        const c = app.controlPanel.controls.get(name);
        if (c?.element) {
            const row = c.element.closest('.prism-control-row');
            if (row) row.style.display = vis ? '' : 'none';
        }
    };
    const planar = (app.currentProjection || 'planar') === 'planar';
    _showControl('Data Resolution', isDEM || isWMS);
    _showControl('Planar Detail', isDEM && planar);
    _showControl('Sphere Detail', isDEM && !planar);
    _showControl('GPU Atlas', isDEM);

    // Reset per-axis resolution override on dataset switch so each
    // dataset starts at native resolution (sliders show schema default).
    if (app.viewportManager?._resolutionOverride) {
        app.viewportManager._resolutionOverride = { x: null, y: null, z: null };
    }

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

    // Elevation exaggeration sync — push the CURRENT global surface/depth
    // exag into the Elevation folder sliders on dataset activation, so
    // switching datasets doesn't snap sliders back to the 1.0 default.
    const surfExag = Number.isFinite(app.elevationExaggerationSurface) ? app.elevationExaggerationSurface : 1;
    const depthExag = Number.isFinite(app.elevationExaggerationDepth) ? app.elevationExaggerationDepth : 1;
    if (app.controlPanel.controls.has('Exaggeration (surface)')) {
        app.controlPanel.setValue('Exaggeration (surface)', surfExag);
    }
    if (app.controlPanel.controls.has('Exaggeration (depth)')) {
        app.controlPanel.setValue('Exaggeration (depth)', depthExag);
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
