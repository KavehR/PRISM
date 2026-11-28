/**
 * Dataset.js - Dataset wrapper class with metadata and per-dataset history
 *
 * Each dataset represents a loaded data file (volumetric, DEM, etc.) with its own
 * visualization settings and undo/redo history.
 */

import { uuidv7 } from '../../libs/uuidv7-main/dist/index.js';
import { eventBus } from '../utils/EventBus.js';
import { createLogger } from '../utils/Logger.js';
import { typeRegistry } from '../types/TypeRegistry.js';
import { DEPTH_BOUNDS_KM } from '../utils/CoordinateTransforms.js';
import '../types/coreTypes.js';

const log = createLogger('Dataset');

/**
 * Depth window (km down) a dataset's clipping starts with: its own depth
 * extent, else the scene's depth frame until its data says (ClippingManager
 * narrows that one to the extent the first time it clips).
 */
export function startDepthClip(meta) {
    const d = meta?.bounds?.depth;
    if (Array.isArray(d) && d.length === 2 && d.every(Number.isFinite)) {
        const km = d.map((m) => -m / 1000);
        return { top: Math.min(...km), bottom: Math.max(...km) };
    }
    return { top: DEPTH_BOUNDS_KM.top, bottom: DEPTH_BOUNDS_KM.bottom };
}

/** The lowest exaggeration the setters accept (App.js clamps the global pair the same way). */
export const MIN_EXAGGERATION = 0.1;

/**
 * A dataset's Elevation state as saved or given: {allSync: true} (follows
 * the global pair), or {allSync: false, surface, depth} (its own pair).
 * @param {Object} [state]
 * @returns {{allSync: boolean, surface?: number, depth?: number}}
 */
export function elevationState(state) {
    const surface = Number(state?.surface);
    const depth = Number(state?.depth);
    if (state?.allSync !== false || !Number.isFinite(surface) || !Number.isFinite(depth)) return { allSync: true };
    return {
        allSync: false,
        surface: Math.max(MIN_EXAGGERATION, surface),
        depth: Math.max(MIN_EXAGGERATION, depth),
    };
}

/**
 * @param {Object} [dataset]
 * @returns {{surface: number, depth: number}|null} The dataset's own exaggeration (its "(all sync)" box
 *   unticked), null when it follows the global pair
 */
export function ownExaggeration(dataset) {
    const e = dataset?.elevation;
    return e?.allSync === false ? { surface: e.surface, depth: e.depth } : null;
}

/**
 * Dataset type ids (registrations in src/types/ and src/modules/). Strings
 * saved by older versions resolve through the registry's aliases.
 */
export const DataSpec = {
    VOLUMETRIC_3D: 'volume',
    DEM_TILED: 'dem',
    TRACKING_DATA: 'tracks',
    COASTLINES: 'coastlines',
    S111_CURRENT: 'vector-field',
    TS_WATER_COLUMN: 'ts-water-column', // module: tropical-signals
    GEOTRACES_STATION: 'geotraces-station', // module: geotraces
    WMS_OVERLAY: 'wms',
    SOS_STATIONS: 'sos',
    OVERLAY_2D: '2d-field',
    GEO_TECTONIC: 'vector-features',
    PARTICLES: 'particles',
    MOSAIC_SOURCE: 'mosaic-source', // a finer source of the terrain's mosaic
    KEGG_NETWORK: 'kegg-network', // module: metacube
    METAGENOME: 'metagenome', // module: metacube
};

/**
 * Dataset Events
 */
export const DatasetEvents = {
    VISUALIZATION_CHANGED: 'dataset:visualization:changed',
    VISIBILITY_CHANGED: 'dataset:visibility:changed',
    NAME_CHANGED: 'dataset:name:changed',
};

/**
 * Dataset class - wrapper for loaded data with metadata and history
 */
export class Dataset {
    /**
     * Create a new Dataset
     * @param {Object} options - Configuration options
     */
    constructor(options = {}) {
        // Unique identifier
        this.id = options.id || uuidv7();

        // Display name
        this.name = options.name || 'Untitled Dataset';

        // Type id (determines visualization aptitudes)
        this.dataSpec = typeRegistry.resolve(options.dataSpec || DataSpec.VOLUMETRIC_3D);

        // Data source information
        this.dataSource = options.dataSource || {
            type: 'file', // 'file', 'url', 'embedded'
            path: null, // File path or URL
            format: 'binary', // 'binary', 'netcdf', 'nrrd'
        };

        // Metadata from import (NRRD/NetCDF headers, etc.).
        // actualRange = raw extents the data was quantized over; widening
        //   the gradient beyond this requires re-loading.
        // valueRange  = extents the gradient currently maps colors across;
        //   may be narrower than actualRange (user-selected sub-range).
        // remoteQuery = verbatim snapshot of the cascade that produced this
        //   dataset (protocol/server/dataset/parameter/extents/strides/time/
        //   valueSubRange). Non-null marks the dataset as remote-origin and
        //   lets OutlinerPanel re-pop RemoteDataPanel on double-click with
        //   the same query pre-seeded. See RemoteDataPanel._buildRemoteQuery.
        this.dataMetadata = {
            dimensions: null, // { x, y, z }
            bounds: null, // { lon: [min, max], lat: [min, max], depth: [min, max] }
            valueRange: null, // { min, max } — gradient mapping range
            actualRange: null, // { min, max } — raw data extents (quantization)
            unit: '', // Physical unit (K, m, etc.)
            description: '', // Dataset description
            remoteQuery: null, // { protocolId, serverUrl, datasetId, parameter, extents, strides, timeRange, valueSubRange, savedAt } | null
            ...options.dataMetadata,
        };

        // Visualization settings (current state)
        this.visualization = {
            visible: true,
            projection: 'planar', // 'planar' or 'spherical'
            renderMode: 'iso', // 'iso' or 'mip'
            interpolation: 'bilinear', // 'nearest', 'bilinear', 'trilinear', 'tricubic'
            thresholdMin: 0.1,
            thresholdMax: 0.9,
            thresholdToMaterial: false,
            opacity: 0.8,
            lighting: 1.0,
            raySteps: 300,
            gradientStops: [], // Color gradient configuration
            ...options.visualization,
        };

        // Geographic clipping state — per-dataset bucket (Session 11).
        // `allSync` is sync-participation for the Geographic Clipping folder's
        // "(all sync)" group: true → follows APP.clipping (shared window);
        // false → uses this dataset's own geo + depth values. Clipping itself
        // is always-on for clippable datasets; the header checkbox controls
        // participation in the synced group only.
        this.clipping = {
            geo: {
                west: -180,
                east: 180,
                south: -90,
                north: 90,
            },
            depth: startDepthClip(options.dataMetadata),
            allSync: true,
            ...options.clipping,
        };

        // Elevation exaggeration: the Elevation folder's "(all sync)" box. Ticked
        // ({allSync: true}) the layer follows the global surface / depth pair;
        // unticked it keeps its own (Kaveh 2026-11-13: UU-P07 at 103 / 7 while
        // GEBCO shows 40×). ownExaggeration() reads it.
        this.elevation = elevationState(options.elevation);

        // Lasso clipping data (if any)
        this.lassoClipping = options.lassoClipping || null;

        // Tiled DEM metadata (for DEM_TILED type)
        this.tileMetadata = {
            folder: '',
            metadataUrl: '',
            maxZoom: 9,
            tileSize: 256,
            bounds: null, // { minX, maxX, minY, maxY }
            statistics: null, // { mean, stdDev, min, max }
            gradientStops: [], // Color gradient stops
            ...options.tileMetadata,
        };

        // Tracking data metadata (for TRACKING_DATA type)
        this.trackingMetadata = {
            csvUrl: '',
            columnMapping: {}, // { lat: 'Latitude', lon: 'Longitude', ... }
            hierarchy: {}, // { country: [individuals] }
            timeRange: { min: 0, max: 0 },
            artifactFilter: null,
            individualColors: {},
            ...options.trackingMetadata,
        };

        // S-111 surface current metadata (for S111_CURRENT type)
        this.s111Metadata = {
            hierarchy: {}, // { tierKey: { label, periods: { periodKey: { label, layers: [] } } } }
            timeRange: { min: 0, max: 0 },
            layerCount: 0,
            ...options.s111Metadata,
        };

        // TS water column metadata (for TS_WATER_COLUMN type)
        this.tsMetadata = {
            hierarchy: {},
            timeRange: { min: 0, max: 0 },
            periodCount: 0,
            station: null,
            depths: [],
            temperature: null,
            ...options.tsMetadata,
        };

        // WMS overlay metadata (for WMS_OVERLAY type). The renderer re-reads
        // `activeStyle` / `activeTime` / `activeElevation` on each refresh,
        // and `version` + `serverUrl` + `layerName` to build GetMap URLs.
        // `styles` / `dimensions` are the catalog snapshot the style/time
        // pickers bind against.
        this.wmsMetadata = {
            serverUrl: '',
            layerName: '',
            version: '1.3.0',
            styles: [], // [{ name, title, legendUrl? }]
            dimensions: {}, // { time?: {values[], default}, elevation?: {values[], default, units} }
            formats: [], // server-advertised MIME list (first supported image/* wins)
            activeStyle: '',
            activeTime: '',
            activeElevation: '',
            ...options.wmsMetadata,
        };

        // WFS feature type of a vector-features dataset. GeoJSON is fetched
        // once by the dataset's layer; `color` / `pointSize` are
        // cosmetic only. `outputFormats` is a snapshot of the server's
        // advertised GetFeature outputFormat list.
        this.wfsMetadata = {
            serverUrl: '',
            typeName: '',
            version: '2.0.0',
            outputFormats: [],
            featureCount: 0,
            truncated: false,
            color: 0xffd95a,
            pointSize: 6,
            ...options.wfsMetadata,
        };

        // SOS station metadata (for SOS_STATIONS type). Stations are
        // populated AFTER the DATASET_IMPORTED handler finishes its
        // GetObservation fan-out. `timeRange` / `valueRange` are filled
        // in the same pass. `stations[]` holds per-station timeseries.
        this.sosMetadata = {
            serverUrl: '',
            offeringId: '',
            observedProperty: '',
            version: '2.0.0',
            responseFormats: [],
            stations: [], // [{id, lat, lon, name, timeseries:[{time,value}], uom}]
            bbox: null, // { west, south, east, north }
            timeRange: { min: 0, max: 0 }, // ms-epoch window
            valueRange: null, // { min, max } — resolved post-fetch
            decodedAt: 0,
            ...options.sosMetadata,
        };

        // OGC WCS coverage a 2-D field reads (its layer fills in the decoded
        // bbox and no-data value).
        this.wcsMetadata = {
            serverUrl: '',
            coverageId: '',
            version: '2.0.1',
            formats: [],
            bbox: null, // { west, south, east, north }
            nodataValue: null,
            decodedAt: 0,
            ...options.wcsMetadata,
        };

        // 2-D field metadata (2d-field type): what the values mean vertically
        // and how they are coloured. Its layer writes valueRange and tiles.
        this.fieldMetadata = {
            relief: 'flat', // 'height' (metres up) | 'depth' (metres down) | 'flat'
            gradientStops: [], // [{ position, color }]; empty = the type's default ramp
            valueRange: null, // { min, max } of the raw values
            timeRange: null, // { min, max } epoch ms when the grids are frames over time
            tiles: null, // [{ name, group?, visible, bounds }] per grid
            ...options.fieldMetadata,
        };

        // Particles (particles type): how their runs read and what their layer
        // found (groups, count, died, timeRange)
        this.particleMetadata = { ...options.particleMetadata };

        // GEOTRACES station (module geotraces): its section, station and parameters
        this.geotracesMetadata = { ...options.geotracesMetadata };

        // Comparison settings for curtain comparison
        this.comparison = {
            enabled: false,
            compareWith: null, // Dataset ID to compare with
            clipSide: 0, // +1 right, -1 left
            clipValue: 0.5, // 0-1 slider position
            ...options.comparison,
        };

        // Per-dataset history manager (will be set by ProjectManager)
        this.historyManager = null;

        // Runtime data (not serialized to project file)
        // Data of a local import or stream, read by the dataset's layer and
        // embedded by its type when the project is saved (DatasetEntries.js).
        this._localData = options.localData ?? null;

        // Gradient editor stops of a volume (grapick CSS), restored when it is selected again
        this._gradientStopsCss = options.gradientCss ?? null;

        // The Gradient Editor's "Color Ramp" choice (src/utils/colorRamps.js): {name, preset?, custom?},
        // made the first time its ramp is shown; saved with it
        this.colorRamp = options.colorRamp ? structuredClone(options.colorRamp) : null;

        log.info(`Dataset created: ${this.name} (${this.id})`);
    }

    /**
     * Visualization aptitudes from the type registration: render modes,
     * projections, and clipping (in depth too) / lasso / timeline support.
     * @returns {{renderModes: Object[], projections: Object[], supportsClipping: boolean,
     *   clipsDepth: boolean, supportsLasso: boolean, supportsTimeline: boolean}}
     */
    getVisualizationAptitudes() {
        const type = typeRegistry.get(this.dataSpec);
        if (!type) log.warn(`Unknown dataSpec: ${this.dataSpec}`);
        const timeline = type?.supportsTimeline;
        return {
            renderModes: [...(type?.renderModes || [])],
            projections: [...(type?.projections || [])],
            supportsClipping: !!type?.supportsClipping,
            clipsDepth: !!type?.clipsDepth,
            supportsLasso: !!type?.supportsLasso,
            supportsTimeline: typeof timeline === 'function' ? !!timeline(this) : !!timeline,
        };
    }

    /**
     * Control schema from the type registration: one entry per UI control the
     * ControlPanel auto-generates for this dataset.
     * @returns {Array<Object>} Array of control definition objects
     */
    getControlSchema() {
        return typeRegistry.get(this.dataSpec)?.controls?.(this) || [];
    }

    /**
     * Infer a best-effort control schema from arbitrary netCDF/ERDDAP metadata.
     * Useful for auto-generating controls from streamed data sources.
     *
     * @param {Object} metadata - Data source metadata
     * @param {Array<Object>} [metadata.variables] - Variable descriptors:
     *   { name, longName, units, dataType, dimensions, range: [min, max] }
     * @param {Object} [metadata.dimensions] - Dimension sizes: { x, y, z, time }
     * @param {Object} [metadata.globalAttributes] - Global attributes (title, institution, etc.)
     * @returns {Array<Object>} Inferred control schema array
     */
    static inferControlSchema(metadata) {
        const schema = [];
        const vars = metadata.variables || [];
        const dims = metadata.dimensions || {};
        const groupName = 'Inferred';

        // Detect dimension variables vs data variables
        const dimNames = new Set(Object.keys(dims));
        const dataVars = vars.filter((v) => !dimNames.has(v.name));

        for (const v of dataVars) {
            const range = v.range || [0, 1];
            const unit = v.units || '';
            const name = v.longName || v.name;

            // Determine control type from units/name heuristics
            const lowerName = (v.name + ' ' + (v.longName || '')).toLowerCase();
            const lowerUnit = unit.toLowerCase();

            if (
                lowerUnit.includes('degrees_north') ||
                lowerUnit.includes('degrees_south') ||
                lowerName.includes('latitude')
            ) {
                schema.push({
                    id: `inferred_${v.name}`,
                    label: name,
                    type: 'vec2Slider',
                    group: 'Geographic Clipping',
                    valueKey: `inferred.${v.name}.min,inferred.${v.name}.max`,
                    options: { min: Math.max(-90, range[0]), max: Math.min(90, range[1]), step: 0.1, unit: '°N' },
                    lockable: false,
                    default: [range[0], range[1]],
                });
            } else if (
                lowerUnit.includes('degrees_east') ||
                lowerUnit.includes('degrees_west') ||
                lowerName.includes('longitude')
            ) {
                schema.push({
                    id: `inferred_${v.name}`,
                    label: name,
                    type: 'vec2Slider',
                    group: 'Geographic Clipping',
                    valueKey: `inferred.${v.name}.min,inferred.${v.name}.max`,
                    options: { min: Math.max(-180, range[0]), max: Math.min(180, range[1]), step: 0.1, unit: '°E' },
                    lockable: false,
                    default: [range[0], range[1]],
                });
            } else if (
                lowerName.includes('depth') ||
                lowerName.includes('elevation') ||
                lowerName.includes('altitude') ||
                lowerUnit === 'm' ||
                lowerUnit === 'km'
            ) {
                schema.push({
                    id: `inferred_${v.name}`,
                    label: name,
                    type: 'vec2Slider',
                    group: 'Geographic Clipping',
                    valueKey: `inferred.${v.name}.min,inferred.${v.name}.max`,
                    options: { min: range[0], max: range[1], step: 1, unit: unit },
                    lockable: false,
                    default: [range[0], range[1]],
                });
            } else if (
                lowerName.includes('time') ||
                lowerUnit.includes('since') ||
                lowerUnit.includes('seconds since') ||
                lowerUnit.includes('days since')
            ) {
                schema.push({
                    id: `inferred_${v.name}`,
                    label: name,
                    type: 'dateRange',
                    group: 'Timeline',
                    valueKey: `inferred.${v.name}.min,inferred.${v.name}.max`,
                    options: { min: range[0], max: range[1] },
                    lockable: false,
                    default: [range[0], range[1]],
                });
            } else {
                // Default: scalar data variable → threshold slider
                const step = Dataset._inferStep(range[0], range[1]);
                schema.push({
                    id: `inferred_${v.name}`,
                    label: name,
                    type: 'slider',
                    group: groupName,
                    valueKey: `inferred.${v.name}.value`,
                    options: { min: range[0], max: range[1], step, unit },
                    lockable: true,
                    default: range[0],
                });
            }
        }

        // If there are 3D dimensions (x,y,z or lon,lat,depth), add a projection dropdown
        const hasZ = dims.z || dims.depth || dims.level || dims.lev;
        if (hasZ) {
            schema.push({
                id: 'inferred_projection',
                label: 'Projection',
                type: 'dropdown',
                group: 'Projection',
                valueKey: 'visualization.projection',
                options: {
                    choices: [
                        { value: 'planar', label: 'Planar' },
                        { value: 'spherical', label: 'Spherical' },
                    ],
                },
                lockable: false,
                default: 'planar',
            });
        }

        return schema;
    }

    /**
     * Infer a reasonable step size from a value range
     * @param {number} min
     * @param {number} max
     * @returns {number}
     * @private
     */
    static _inferStep(min, max) {
        const span = Math.abs(max - min);
        if (span === 0) return 1;
        if (span <= 1) return 0.001;
        if (span <= 10) return 0.01;
        if (span <= 100) return 0.1;
        if (span <= 1000) return 1;
        return Math.pow(10, Math.floor(Math.log10(span)) - 3);
    }

    /**
     * Set the dataset name
     * @param {string} name - New name
     */
    setName(name) {
        const oldName = this.name;
        this.name = name;
        log.info(`Dataset renamed: ${oldName} -> ${name}`);
        eventBus.emit(DatasetEvents.NAME_CHANGED, {
            datasetId: this.id,
            oldName,
            newName: name,
        });
    }

    /**
     * Set visibility
     * @param {boolean} visible - Visibility state
     */
    setVisible(visible) {
        this.visualization.visible = visible;
        eventBus.emit(DatasetEvents.VISIBILITY_CHANGED, {
            datasetId: this.id,
            visible,
        });
    }

    /**
     * Update visualization settings
     * @param {Object} settings - Settings to update
     */
    updateVisualization(settings) {
        Object.assign(this.visualization, settings);
        eventBus.emit(DatasetEvents.VISUALIZATION_CHANGED, {
            datasetId: this.id,
            settings,
        });
    }

    /**
     * Store the serialized grapick CSS gradient string so the editor can
     * restore this dataset's curve exactly as the user left it on re-activation.
     * @param {string|null} css
     */
    setGradientStopsCss(css) {
        this._gradientStopsCss = css || null;
    }

    /** @returns {string|null} */
    getGradientStopsCss() {
        return this._gradientStopsCss;
    }

    /**
     * Serialize dataset for project file.
     * @returns {Object} Serialized dataset
     */
    serialize() {
        const out = {
            id: this.id,
            name: this.name,
            dataSpec: this.dataSpec,
            dataSource: { ...this.dataSource },
            dataMetadata: { ...this.dataMetadata },
            visualization: { ...this.visualization },
            gradientCss: this._gradientStopsCss || null,
            colorRamp: this.colorRamp ? structuredClone(this.colorRamp) : null,
            clipping: {
                geo: { ...this.clipping.geo },
                depth: { ...this.clipping.depth },
                allSync: this.clipping.allSync !== false,
            },
            elevation: { ...this.elevation },
            lassoClipping: this.lassoClipping ? { ...this.lassoClipping } : null,
            tileMetadata: { ...this.tileMetadata },
            trackingMetadata: { ...this.trackingMetadata },
            s111Metadata: { ...this.s111Metadata },
            tsMetadata: { ...this.tsMetadata },
            wmsMetadata: { ...this.wmsMetadata },
            wfsMetadata: { ...this.wfsMetadata },
            wcsMetadata: { ...this.wcsMetadata },
            fieldMetadata: { ...this.fieldMetadata },
            sosMetadata: { ...this.sosMetadata },
            particleMetadata: { ...this.particleMetadata },
            comparison: { ...this.comparison },
            history: this.historyManager ? this.historyManager.serialize() : null,
        };

        return out;
    }

    /**
     * Decode a base64 string back to a Float32Array.
     * @param {string} b64
     * @returns {Float32Array}
     */
    static _base64ToFloat32(b64) {
        const binary = atob(b64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        return new Float32Array(bytes.buffer);
    }

    /**
     * Create a Dataset from serialized data
     * @param {Object} data - Serialized dataset data
     * @returns {Dataset}
     */
    static deserialize(data) {
        // Legacy .prism files pre-date the actualRange/valueRange split;
        // mirror valueRange into actualRange so the gradient rebuild's
        // remap collapses to a no-op on load.
        const meta = data.dataMetadata ? { ...data.dataMetadata } : null;
        if (meta && meta.valueRange && meta.actualRange == null) {
            meta.actualRange = { ...meta.valueRange };
        }

        const dataset = new Dataset({
            id: data.id,
            name: data.name,
            dataSpec: data.dataSpec,
            dataSource: data.dataSource,
            dataMetadata: meta,
            visualization: data.visualization,
            clipping: data.clipping,
            elevation: data.elevation,
            lassoClipping: data.lassoClipping,
            tileMetadata: data.tileMetadata,
            trackingMetadata: data.trackingMetadata,
            s111Metadata: data.s111Metadata,
            tsMetadata: data.tsMetadata,
            wmsMetadata: data.wmsMetadata,
            wfsMetadata: data.wfsMetadata,
            wcsMetadata: data.wcsMetadata,
            fieldMetadata: data.fieldMetadata,
            sosMetadata: data.sosMetadata,
            particleMetadata: data.particleMetadata,
            comparison: data.comparison,
            // Gradient CSS stops (persisted since prism-project/v1)
            gradientCss: data.gradientCss || null,
            colorRamp: data.colorRamp || null,
        });

        // Older files: a volume's values embedded in the dataset record
        const ed = data.embeddedData;
        if (ed?.type === 'volumeData' && ed.base64) {
            dataset._localData = { frames: [{ data: Dataset._base64ToFloat32(ed.base64) }] };
        } else if (ed?.type === 'streamedFrames' && Array.isArray(ed.frames)) {
            const frames = ed.frames.map((f) => ({ data: Dataset._base64ToFloat32(f.base64), timeMs: f.timeMs }));
            dataset._localData = { frames };
            if (ed.timeRange) dataset.dataMetadata.timeRange = { ...ed.timeRange };
        }

        // History will be restored by ProjectManager after DatasetHistoryManager is attached
        dataset._serializedHistory = data.history;

        return dataset;
    }

    /**
     * Clone the dataset (creates new ID)
     * @returns {Dataset}
     */
    clone() {
        const cloned = new Dataset({
            name: `${this.name} (Copy)`,
            dataSpec: this.dataSpec,
            dataSource: { ...this.dataSource },
            dataMetadata: { ...this.dataMetadata },
            visualization: { ...this.visualization },
            clipping: {
                geo: { ...this.clipping.geo },
                depth: { ...this.clipping.depth },
                allSync: this.clipping.allSync !== false,
            },
            elevation: { ...this.elevation },
        });

        // Copy runtime data reference (not cloned)
        cloned._localData = this._localData;
        cloned._gradientStopsCss = this._gradientStopsCss;
        cloned.colorRamp = this.colorRamp ? structuredClone(this.colorRamp) : null;

        return cloned;
    }

    /**
     * Dispose of runtime resources
     */
    dispose() {
        this._gradientStopsCss = null;
        log.info(`Dataset disposed: ${this.name}`);
    }
}
