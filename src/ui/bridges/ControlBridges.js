/**
 * ControlBridges.js - Bridge functions connecting schema-driven controls to renderer APIs.
 *
 * Each bridge maps control IDs (from Dataset.getControlSchema()) to the app-specific
 * renderer method calls. Bridges are created per-dataset and passed to ControlFactory.
 *
 * @license MIT
 */

import { ownExaggeration } from '../../project/Dataset.js';
import { typeRegistry } from '../../types/TypeRegistry.js';
import { controlFields, setField } from '../../types/common.js';
import { createLogger } from '../../utils/Logger.js';

const log = createLogger('ControlBridges');

/** DEM shading controls → DEMTileRenderer setters. */
const DEM_SHADING = {
    shading_model: 'setShadingModel',
    ambient: 'setAmbient',
    diffuse_intensity: 'setDiffuseIntensity',
    specular_intensity: 'setSpecularIntensity',
    specular_color: 'setSpecularColor',
    shininess: 'setShininess',
    glossiness: 'setGlossiness',
    fresnel_boost: 'setFresnelBoost',
    roughness: 'setRoughness',
    anisotropy: 'setAnisotropy',
    aniso_rotation: 'setAnisoRotation',
    ao_intensity: 'setAoIntensity',
    light_azimuth: 'setLightAzimuth',
    light_elevation: 'setLightElevation',
    lighting_mode: 'setLightingMode',
};

/**
 * Create a bridge for tiled DEM datasets: controls reach the dataset's own
 * DEM layer (`app.layers`).
 * @param {Object} app - APP global object
 * @param {string} datasetId
 * @returns {{ applyValue(controlId: string, value: any): void }}
 */
export function createDEMBridge(app, datasetId) {
    const _layer = () => app.layers?.get(datasetId) ?? null;
    return {
        applyValue(controlId, value) {
            const layer = _layer();
            if (!layer) return;
            const dem = layer.renderer;
            if (DEM_SHADING[controlId]) {
                dem[DEM_SHADING[controlId]](value);
                return;
            }
            switch (controlId) {
                case 'render_mode':
                    layer.setWireframe(value === 'wireframe');
                    break;
                case 'opacity':
                    layer.setOpacity(value);
                    // The WMS overlay painting this DEM fades with it
                    for (const other of app.layers.values()) {
                        if (other.drapeTerrain === dem && other.paintsTerrain) {
                            dem.setOverlayOpacity(value);
                            break;
                        }
                    }
                    break;
                case 'sampling_mode':
                    dem.setSamplingMode(parseInt(value));
                    break;
                case 'color_ramp':
                    if (typeof app.loadGradientForDEM === 'function') app.loadGradientForDEM(layer.gradient);
                    break;
            }
        },
        getInitialValue(controlId) {
            const dem = _layer()?.renderer;
            if (!dem) return undefined;
            switch (controlId) {
                case 'opacity':
                    return dem.settings?.opacity;
                case 'render_mode':
                    return dem.settings?.wireframe ? 'wireframe' : 'surface';
                default:
                    return undefined;
            }
        },
    };
}

/** Volume threshold controls → [VolumeLayer.setThreshold key, dataset field]. */
const THRESHOLD_CONTROLS = {
    threshold_min: ['min', 'thresholdMin'],
    threshold_max: ['max', 'thresholdMax'],
    threshold_to_material: ['toMaterial', 'thresholdToMaterial'],
};

/** Volume resolution controls → dataset visualization fields. */
const RESOLUTION_FIELDS = {
    resolution_lon: 'resolutionLon',
    resolution_lat: 'resolutionLat',
    resolution_depth: 'resolutionDepth',
};

/**
 * Create a bridge for VOLUMETRIC_3D datasets.
 * @param {Object} app - APP global object
 * @param {string} datasetId
 * @returns {{ applyValue(controlId: string, value: any): void }}
 */
export function createVolumeBridge(app, datasetId) {
    const _vis = () => app.projectManager?.getDataset(datasetId)?.visualization;
    // The dataset's own volume layer
    const _layer = () => app.layers?.get(datasetId) ?? null;
    let _resDebounce = null;
    return {
        applyValue(controlId, value) {
            const v = _vis();
            const layer = _layer();
            switch (controlId) {
                case 'render_mode':
                    if (v) v.renderMode = value;
                    layer?.setRenderMode(value);
                    break;
                case 'interpolation':
                    if (v) v.interpolation = value;
                    layer?.setInterpolation(value);
                    break;
                case 'resolution_lon':
                case 'resolution_lat':
                case 'resolution_depth':
                    // A world grid uploads the cells in view at most at these sizes
                    if (v) v[RESOLUTION_FIELDS[controlId]] = Math.round(value);
                    clearTimeout(_resDebounce);
                    _resDebounce = setTimeout(() => _layer()?.setResolution(), 150);
                    break;
                case 'threshold_min':
                case 'threshold_max':
                case 'threshold_to_material': {
                    const [key, field] = THRESHOLD_CONTROLS[controlId];
                    if (v) v[field] = value;
                    layer?.setThreshold({ [key]: value });
                    if (typeof app.updateTemperatureLabels === 'function') app.updateTemperatureLabels();
                    break;
                }
                case 'opacity':
                    if (v) v.opacity = value;
                    layer?.setOpacity(value);
                    break;
                case 'lighting':
                    if (v) v.lighting = value;
                    layer?.setLighting(value);
                    break;
                case 'ray_steps':
                    if (v) v.raySteps = value;
                    layer?.setSteps(value);
                    break;
                case 'color_ramp':
                    if (typeof app.restoreVolumeGradient === 'function') {
                        app.restoreVolumeGradient();
                    }
                    break;
                case 'depth_ruler':
                    if (v) v.depthRuler = value;
                    layer?.setDepthRuler(value);
                    break;
            }
        },
        getInitialValue(controlId) {
            const u = _layer()?.slot.materialPlanar.uniforms;
            switch (controlId) {
                case 'render_mode':
                    return _vis()?.renderMode;
                case 'threshold_min':
                    return u?.rangeMin.value;
                case 'threshold_max':
                    return u?.rangeMax.value;
                case 'threshold_to_material':
                    return _vis()?.thresholdToMaterial;
                case 'opacity':
                    return u?.opacity.value;
                case 'lighting':
                    return u?.lightingIntensity.value;
                case 'ray_steps':
                    return u?.steps.value;
                default:
                    return undefined;
            }
        },
    };
}

/**
 * Create a bridge for TRACKING_DATA datasets. Opacity reaches the dataset's
 * layer (`app.layers`).
 * @param {Object} app - APP global object
 * @param {string} datasetId
 * @returns {{ applyValue(controlId: string, value: any): void }}
 */
export function createTrackingBridge(app, datasetId) {
    return {
        applyValue(controlId, value) {
            switch (controlId) {
                case 'render_mode':
                    log.info('Tracking render mode:', value);
                    break;
                case 'opacity':
                    app.layers?.get(datasetId)?.setOpacity(value);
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
            // The dataset's layer
            const target = app.layers?.get(datasetId);
            switch (controlId) {
                case 'opacity':
                    target?.setOpacity(value);
                    break;
            }
        },
    };
}

/**
 * Create a bridge for WMS_OVERLAY datasets. Routes schema control changes
 * (opacity, style, time, elevation) to the dataset's layer (`app.layers`).
 */
export function createWmsBridge(app, datasetId) {
    return {
        applyValue(controlId, value) {
            const layer = app.layers?.get(datasetId);
            if (!layer) return;
            // Drape mode: shading controls route to the host DEM renderer.
            const dem = layer.drapeTerrain;
            switch (controlId) {
                case 'opacity': {
                    layer.setOpacity(value);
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
                case 'land_only':
                    layer.setLandOnly?.(!!value);
                    break;
                case 'color_ramp':
                    if (layer.gradient && typeof app.loadGradientForDEM === 'function') {
                        app.loadGradientForDEM(layer.gradient, app.projectManager?.getDataset(datasetId));
                        layer.gradient.read?.();
                    }
                    break;
                case 'wms_style':
                    layer.renderer.setStyle(value);
                    // Its legend is the style's: its scale read again (recoloured on it, Server Bitmap's stops)
                    layer.styleChanged?.();
                    break;
                case 'wms_time':
                    layer.renderer.setTime(value);
                    break;
                case 'wms_elevation':
                    layer.renderer.setElevation(value);
                    break;
            }
        },
    };
}

/**
 * Create a bridge for 2-D field datasets. Routes opacity, relief and the
 * gradient editor to the dataset's layer (`app.layers`).
 */
export function createFieldBridge(app, datasetId) {
    return {
        applyValue(controlId, value) {
            const layer = app.layers?.get(datasetId);
            if (!layer) return;
            switch (controlId) {
                case 'opacity':
                    layer.setOpacity(value);
                    break;
                case 'relief':
                    layer.setRelief(value);
                    break;
                case 'color_ramp':
                    if (typeof app.loadGradientForDEM === 'function') app.loadGradientForDEM(layer.gradient);
                    break;
            }
        },
    };
}

/**
 * Create a bridge for SOS_STATIONS datasets. Routes opacity + point size
 * to the dataset's layer (`app.layers`).
 */
export function createSosBridge(app, datasetId) {
    return {
        applyValue(controlId, value) {
            const layer = app.layers?.get(datasetId);
            if (!layer) return;
            switch (controlId) {
                case 'placement':
                    layer.setPlacement(value);
                    break;
                case 'opacity':
                    layer.setOpacity(value);
                    break;
                case 'sos_point_size':
                    layer.renderer.setPointSize(value);
                    break;
            }
        },
    };
}

/**
 * Create a bridge for vector-field datasets (IHO S-111, MEDSEA and streamed currents).
 */
export function createS111Bridge(app, datasetId) {
    return {
        applyValue(controlId, value) {
            const layer = app.layers?.get(datasetId);
            switch (controlId) {
                case 'opacity':
                    layer?.setOpacity(value);
                    break;
                // The Elevation rows: every dataset's bridge is wrapped (_wrapWithElevation)
                case 'color_ramp':
                    if (layer?.gradient && typeof app.loadGradientForDEM === 'function') {
                        app.loadGradientForDEM(layer.gradient);
                    }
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

/**
 * Create a bridge for vector-features datasets: colour, point size (and,
 * for a WFS feature type, opacity) reach the dataset's layer.
 */
export function createGeoTectonicBridge(app, datasetId) {
    return {
        // The points' drawn size (a style file's or the renderer's own)
        getInitialValue(controlId) {
            if (controlId !== 'point_size') return undefined;
            return app.layers?.get(datasetId)?.style?.pointSize ?? undefined;
        },
        applyValue(controlId, value) {
            const layer = app.layers?.get(datasetId);
            if (!layer) return;
            switch (controlId) {
                case 'placement':
                    layer.setPlacement(value);
                    break;
                case 'layer_color':
                case 'wfs_color':
                    layer.setColor(value);
                    break;
                case 'opacity':
                    layer.setOpacity(value);
                    break;
                case 'point_size':
                case 'wfs_point_size':
                    layer.setPointSize(value);
                    break;
            }
        },
    };
}

/**
 * Create a merged (fan-out) bridge that applies control values to children
 * in a group simultaneously.
 * - Homogeneous groups: the type's groupBridge when it registers one, else
 *   fan-out to all children.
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
        // All children share the same type — its own group bridge, else simple fan-out
        const groupBridge = typeRegistry.get(firstSpec)?.groupBridge;
        if (groupBridge) return groupBridge(app, childDatasets);
        const bridges = childDatasets.map((d) => createBridgeForDataset(app, d));
        return {
            applyValue(controlId, value) {
                for (const bridge of bridges) {
                    bridge.applyValue(controlId, value);
                }
            },
        };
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

/** The Elevation rows' control ids → the pair member each sets */
const EXAGGERATION_ROWS = { exaggeration_surface: 'surface', exaggeration_depth: 'depth' };

/**
 * The Elevation rows of a dataset: its own pair while its "(all sync)" box is
 * unticked (dataset.elevation), else the global pair every synced layer follows.
 */
function _wrapWithElevation(app, inner, dataset) {
    return wrapBridge(inner, {
        applyValue(controlId, value) {
            const key = EXAGGERATION_ROWS[controlId];
            if (!key) {
                inner.applyValue(controlId, value);
                return;
            }
            const own = ownExaggeration(dataset);
            if (own) app.setDatasetExaggeration?.(dataset.id, { ...own, [key]: value });
            else if (key === 'surface') app.setSurfaceExaggeration?.(value);
            else app.setDepthExaggeration?.(value);
        },
        getInitialValue(controlId) {
            const key = EXAGGERATION_ROWS[controlId];
            if (!key) return inner.getInitialValue?.(controlId);
            const value =
                ownExaggeration(dataset)?.[key] ??
                (key === 'surface' ? app.elevationExaggerationSurface : app.elevationExaggerationDepth);
            return Number.isFinite(value) ? value : undefined;
        },
    });
}

/**
 * Dispatcher: create the appropriate bridge for a dataset (its type's bridge).
 * @param {Object} app - APP global object
 * @param {Object} dataset - Dataset instance
 * @returns {{ applyValue(controlId: string, value: any): void }}
 */
export function createBridgeForDataset(app, dataset) {
    const type = typeRegistry.get(dataset.dataSpec);
    const inner = type?.bridge ? type.bridge(app, dataset.id) : { applyValue() {} };
    return _wrapWithElevation(app, type?.save ? _keepingValues(inner, type, dataset) : inner, dataset);
}

/** A type that saves itself keeps each applied control value on the dataset, where saving reads it. */
function _keepingValues(inner, type, dataset) {
    const fields = controlFields(type, dataset);
    return wrapBridge(inner, {
        applyValue(controlId, value) {
            const path = fields.get(controlId);
            if (path) setField(dataset, path, value);
            inner.applyValue(controlId, value);
        },
    });
}

/** Global control rows a type can show (registration `globalControls`). */
const TYPE_GLOBAL_ROWS = ['Data Resolution', 'Planar Detail', 'Sphere Detail', 'GPU Atlas', 'Acceleration Structure'];

/**
 * Show the global rows the dataset's type declares and hide the others.
 * Planar Detail shows where the plane's mesh draws: on the plane, and on the
 * globe when its terrain's patch is that mesh (Kaveh 2026-11-15, "A: patch
 * over the box"); Sphere Detail on the globe drawn as a whole sphere; neither
 * under the Quadtree, the globe's or the plane's (its nodes' grids are fixed:
 * Kaveh 2026-11-20); the Acceleration Structure on both projections (each its
 * own choice: phase 5, "Quadtree on the plane too").
 * @param {Object} app - APP global object
 * @param {Object|null} dataset - Active dataset (none: rows hidden)
 * @param {string[]} [names] - Rows to update (default: all)
 */
export function syncTypeGlobalRows(app, dataset, names = TYPE_GLOBAL_ROWS) {
    const cp = app.controlPanel;
    if (!cp) return;
    const declared = typeRegistry.get(dataset?.dataSpec)?.globalControls || [];
    const planar = (app.currentProjection || 'planar') === 'planar';
    const renderer = app.layers?.get?.(dataset?.id)?.renderer;
    const patch = !planar && !!renderer?._patch;
    // The quadtree draws the projection shown: the globe's, or laid flat on the plane (Kaveh 2026-11-20, phase 5)
    const quadtree = !!renderer?._quadtree;
    for (const name of names) {
        let vis = declared.includes(name);
        // The plane's engine's mesh: on the plane unless its quadtree draws it, on the globe's patch
        if (name === 'Planar Detail') vis = vis && ((planar && !quadtree) || patch);
        if (name === 'Sphere Detail') vis = vis && !planar && !patch && !quadtree;
        const row = cp.controls.get(name)?.element?.closest('.prism-control-row');
        if (row) row.style.display = vis ? '' : 'none';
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

    syncTypeGlobalRows(app, dataset);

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

    // Elevation exaggeration: the sliders show the dataset's pair (its own
    // while its "(all sync)" box is unticked, else the global one), so
    // switching datasets doesn't snap them back to the 1.0 default.
    const own = ownExaggeration(dataset);
    const surfExag =
        own?.surface ?? (Number.isFinite(app.elevationExaggerationSurface) ? app.elevationExaggerationSurface : 1);
    const depthExag =
        own?.depth ?? (Number.isFinite(app.elevationExaggerationDepth) ? app.elevationExaggerationDepth : 1);
    if (app.controlPanel.controls.has('Exaggeration (surface)')) {
        app.controlPanel.setValue('Exaggeration (surface)', surfExag);
    }
    if (app.controlPanel.controls.has('Exaggeration (depth)')) {
        app.controlPanel.setValue('Exaggeration (depth)', depthExag);
    }
    app.controlPanel.getFolder('Elevation')?.setHeaderCheckboxValue?.(!own);

    // The type loads the dataset's ramp into the gradient editor (registration
    // `loadGradient`). Gradient-capable datasets always show the editor docked
    // to bottom; non-gradient datasets hide it.
    const hasGradient = !!typeRegistry.get(dataset.dataSpec)?.loadGradient?.(app, dataset);

    // Auto-show docked to bottom for gradient-capable datasets;
    // hide for non-gradient datasets (Coastlines, Tracking, TS, etc.).
    const gm = app.gradientManager;
    const gc = gm?.panelElement;
    if (hasGradient && gc) {
        if (!app._gradientEditorVisible) gm.show();
        // Docked to the bottom by default; where the user put it, it stays
        if (app.dockManager && gm.panelId) {
            const entry = app.dockManager.panels.get(gm.panelId);
            if (entry && entry.edge !== 'bottom' && !entry.userPlaced && !entry.maximized) {
                app.dockManager.dockPanel(gm, 'bottom');
            } else if (entry) {
                app.dockManager.recalculateLayout();
            }
        }
    } else if (!hasGradient && gc && app._gradientEditorVisible) {
        gm.hide();
    }
}
