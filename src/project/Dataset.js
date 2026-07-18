/**
 * Dataset.js - Dataset wrapper class with metadata and per-dataset history
 *
 * Each dataset represents a loaded data file (volumetric, DEM, etc.) with its own
 * visualization settings and undo/redo history.
 */

import { uuidv7 } from '../../libs/uuidv7-main/dist/index.js';
import { eventBus } from '../utils/EventBus.js';
import { createLogger } from '../utils/Logger.js';

const log = createLogger('Dataset');

/**
 * Data specification types that determine visualization aptitudes
 */
export const DataSpec = {
    VOLUMETRIC_3D: '3D Volumetric', // ISO-Surface and MIP rendering
    DEM_3D: '3D DEM', // Surface/terrain visualization (legacy)
    DEM_TILED: 'Tiled DEM', // Tiled DEM with streaming
    TRACKING_DATA: 'Tracking Data', // GPS/tracking trajectory data
    COASTLINES: 'Coastlines', // 2D overlay coastline data
    S111_CURRENT: 'S-111 Current', // IHO S-111 surface current arrows
    S102_BATHYMETRY: 'S-102 Bathymetry', // IHO S-102 bathymetric surface
    S104_WATER_LEVEL: 'S-104 Water Level', // IHO S-104 tidal water level
    TS_WATER_COLUMN: 'TS Water Column', // Time-series water column (4D DVR)
    WMS_OVERLAY: 'WMS Overlay', // OGC WMS raster overlay (pre-rendered GetMap tile)
    WFS_VECTOR: 'WFS Vector', // OGC WFS vector overlay (points/lines/polygons from GeoJSON)
    WCS_COVERAGE: 'WCS Coverage', // OGC WCS gridded coverage (GeoTIFF-decoded Float32 elevation grid)
    SOS_STATIONS: 'SOS Stations', // OGC SOS sensor stations (points + per-station timeseries)
    OVERLAY_2D: '2D Overlay', // Generic 2D overlay (future)
    GEO_TECTONIC: 'Geo-Tectonic', // Vector geoscience features (shapefile-based)
    KEGG_NETWORK: 'KEGG Network', // KEGG metabolic network (Metacube)
    METAGENOME: 'Metagenome', // MetaDAG pathway/reaction view (Metacube)
};

/**
 * Dataset Events
 */
export const DatasetEvents = {
    DATA_LOADED: 'dataset:data:loaded',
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

        // Data specification (determines visualization aptitudes)
        this.dataSpec = options.dataSpec || DataSpec.VOLUMETRIC_3D;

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
            depth: {
                top: 0,
                bottom: 2815,
            },
            allSync: true,
            ...options.clipping,
        };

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
            rescaleY: 1.0, // Vertical exaggeration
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

        // S-102 bathymetry metadata
        this.s102Metadata = {
            bounds: null, // { west, east, south, north }
            depth: null, // { min, max, mean }
            ...options.s102Metadata,
        };

        // S-104 water level metadata
        this.s104Metadata = {
            hierarchy: {}, // { periodKey: { label, layers: [] } }
            timeRange: { min: 0, max: 0 },
            layerCount: 0,
            ...options.s104Metadata,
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

        // WFS vector metadata (for WFS_VECTOR type). GeoJSON is fetched
        // once at import-time by the renderer; `color` / `pointSize` are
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

        // WCS coverage metadata (for WCS_COVERAGE type). `valueRange`/`bbox`
        // are filled in AFTER GeoTIFFDecoder completes; the renderer reads
        // `elevationExaggeration` + the dataset's gradient stops for display.
        this.wcsMetadata = {
            serverUrl: '',
            coverageId: '',
            version: '2.0.1',
            formats: [],
            bbox: null, // { west, south, east, north } — set post-decode
            nodataValue: null,
            valueRange: null, // { min, max } — set post-decode
            decodedAt: 0,
            elevationExaggeration: 1.0,
            ...options.wcsMetadata,
        };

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
        this._volumeData = null; // Float32Array
        this._volumeTexture = null; // THREE.Data3DTexture (planar viewport subset)
        this._sphericalVolumeTexture = null; // THREE.Data3DTexture (full-world spherical)
        this._isLoaded = false;

        // Per-dataset gradient (Session 10). Each VOLUMETRIC_3D dataset owns
        // its own 1D gradient DataTexture + serialized grapick CSS stops so
        // switching active datasets restores each one's editor state without
        // clobbering a shared global. GradientManager lazily creates the
        // texture on first activation.
        this._gradientTexture = null; // THREE.DataTexture
        this._gradientStopsCss = null; // string — grapick.getValue() snapshot

        // Multi-frame streaming (Operation DATA STREAMS S7).
        // Populated when a streamed VOLUMETRIC_3D dataset covers more than
        // one timestamp. Each frame holds its own planar Data3DTexture and
        // backing Float32Array; spherical is built lazily for frame[0] only
        // (per-frame spherical is deferred — see history_data_streams). The
        // existence of `_streamedTimeRange` is the supportsTimeline switch
        // surfaced by getVisualizationAptitudes for VOLUMETRIC_3D.
        this._streamedFrames = null; // null | [{planarTexture, planarArray, timeMs, ...meta}]
        this._streamedTimeRange = null; // null | { min: epochMs, max: epochMs }
        this._streamedTimelineAdapter = null; // null | { setProgress(0..1) }

        log.info(`Dataset created: ${this.name} (${this.id})`);
    }

    /**
     * Get visualization aptitudes based on data specification
     * Returns available render modes, projections, and feature support
     * @returns {Object} Aptitudes configuration
     */
    getVisualizationAptitudes() {
        switch (this.dataSpec) {
            case DataSpec.VOLUMETRIC_3D:
                return {
                    renderModes: [
                        { value: 'iso', label: 'ISO Surface' },
                        { value: 'mip', label: 'MIP' },
                        { value: 'mip_lit', label: 'MIP Lit' },
                        { value: 'mip_ao', label: 'MIP AO' },
                        { value: 'mida', label: 'MIDA' },
                    ],
                    projections: [
                        { value: 'planar', label: 'Planar' },
                        { value: 'spherical', label: 'Spherical' },
                    ],
                    supportsClipping: true,
                    supportsLasso: true,
                    supportsTrilinear: true,
                    supportsLighting: true,
                    // True when a streamed VOLUMETRIC_3D dataset has multiple
                    // time frames (set by RemoteDataPanel._finalizeStream).
                    // Drives _syncTimelineForDataset's panel-show/hide gate.
                    supportsTimeline: !!this._streamedTimeRange,
                };
            case DataSpec.DEM_3D:
                return {
                    renderModes: [{ value: 'surface', label: 'Surface' }],
                    projections: [{ value: 'planar', label: 'Planar' }],
                    supportsClipping: false,
                    supportsLasso: false,
                    supportsTrilinear: false,
                    supportsLighting: true,
                };
            case DataSpec.DEM_TILED:
                return {
                    renderModes: [
                        { value: 'surface', label: 'Surface' },
                        { value: 'wireframe', label: 'Wireframe' },
                    ],
                    projections: [
                        { value: 'planar', label: 'Planar' },
                        { value: 'spherical', label: 'Spherical' },
                    ],
                    supportsClipping: true,
                    supportsLasso: false,
                    supportsTrilinear: false,
                    supportsLighting: true,
                    supportsGradient: true,
                    supportsComparison: true,
                    supportsTileStreaming: true,
                };
            case DataSpec.TRACKING_DATA:
                return {
                    renderModes: [
                        { value: 'lines', label: 'Trajectory Lines' },
                        { value: 'points', label: 'Points Only' },
                        { value: 'fatlines', label: 'Fat Lines' },
                    ],
                    projections: [
                        { value: 'planar', label: 'Planar' },
                        { value: 'spherical', label: 'Spherical' },
                    ],
                    supportsClipping: false,
                    supportsLasso: false,
                    supportsTrilinear: false,
                    supportsLighting: false,
                    supportsAnimation: true,
                    supportsTimeline: true,
                    supportsHierarchy: true,
                };
            case DataSpec.S111_CURRENT:
                return {
                    renderModes: [{ value: 'arrows', label: 'Vector Arrows' }],
                    projections: [
                        { value: 'planar', label: 'Planar' },
                        { value: 'spherical', label: 'Spherical' },
                    ],
                    supportsClipping: false,
                    supportsLasso: false,
                    supportsTrilinear: false,
                    supportsLighting: false,
                    supportsAnimation: true,
                    supportsTimeline: true,
                    supportsHierarchy: true,
                };
            case DataSpec.S102_BATHYMETRY:
                return {
                    renderModes: [{ value: 'surface', label: 'Surface' }],
                    projections: [
                        { value: 'planar', label: 'Planar' },
                        { value: 'spherical', label: 'Spherical' },
                    ],
                    supportsClipping: false,
                    supportsLasso: false,
                    supportsTrilinear: false,
                    supportsLighting: true,
                };
            case DataSpec.S104_WATER_LEVEL:
                return {
                    renderModes: [{ value: 'surface', label: 'Surface' }],
                    projections: [
                        { value: 'planar', label: 'Planar' },
                        { value: 'spherical', label: 'Spherical' },
                    ],
                    supportsClipping: false,
                    supportsLasso: false,
                    supportsTrilinear: false,
                    supportsLighting: true,
                    supportsAnimation: true,
                    supportsTimeline: true,
                    supportsHierarchy: true,
                };
            case DataSpec.COASTLINES:
                return {
                    renderModes: [{ value: 'lines', label: 'Lines' }],
                    projections: [
                        { value: 'planar', label: 'Planar' },
                        { value: 'spherical', label: 'Spherical' },
                    ],
                    supportsClipping: false,
                    supportsLasso: false,
                    supportsTrilinear: false,
                    supportsLighting: false,
                    supportsOpacity: true,
                    supportsColor: true,
                };
            case DataSpec.TS_WATER_COLUMN:
                return {
                    renderModes: [
                        { value: 'nearest', label: 'Nearest' },
                        { value: 'linear', label: 'Linear' },
                    ],
                    projections: [{ value: 'planar', label: 'Planar' }],
                    supportsClipping: false,
                    supportsLasso: false,
                    supportsTrilinear: false,
                    supportsLighting: false,
                    supportsOpacity: true,
                    supportsTimeline: true,
                };
            case DataSpec.WMS_OVERLAY: {
                const hasTime = !!this.wmsMetadata?.dimensions?.time?.values?.length;
                return {
                    renderModes: [{ value: 'overlay', label: 'Raster Overlay' }],
                    projections: [
                        { value: 'planar', label: 'Planar' },
                        { value: 'spherical', label: 'Spherical' },
                    ],
                    supportsClipping: false,
                    supportsLasso: false,
                    supportsTrilinear: false,
                    supportsLighting: false,
                    supportsOpacity: true,
                    supportsTimeline: hasTime,
                };
            }
            case DataSpec.WFS_VECTOR:
                return {
                    renderModes: [{ value: 'vector', label: 'Vector Overlay' }],
                    projections: [
                        { value: 'planar', label: 'Planar' },
                        { value: 'spherical', label: 'Spherical' },
                    ],
                    supportsClipping: false,
                    supportsLasso: false,
                    supportsTrilinear: false,
                    supportsLighting: false,
                    supportsOpacity: true,
                    supportsColor: true,
                };
            case DataSpec.WCS_COVERAGE:
                return {
                    renderModes: [{ value: 'coverage', label: 'Gridded Coverage' }],
                    projections: [
                        { value: 'planar', label: 'Planar' },
                        { value: 'spherical', label: 'Spherical' },
                    ],
                    supportsClipping: false,
                    supportsLasso: false,
                    supportsTrilinear: false,
                    supportsLighting: true,
                    supportsOpacity: true,
                    supportsGradient: true,
                };
            case DataSpec.SOS_STATIONS:
                return {
                    renderModes: [{ value: 'points', label: 'Station Points' }],
                    projections: [
                        { value: 'planar', label: 'Planar' },
                        { value: 'spherical', label: 'Spherical' },
                    ],
                    supportsClipping: false,
                    supportsLasso: false,
                    supportsTrilinear: false,
                    supportsLighting: false,
                    supportsOpacity: true,
                    supportsTimeline: true,
                };
            case DataSpec.OVERLAY_2D:
                return {
                    renderModes: [],
                    projections: [
                        { value: 'planar', label: 'Planar' },
                        { value: 'spherical', label: 'Spherical' },
                    ],
                    supportsClipping: false,
                    supportsLasso: false,
                    supportsTrilinear: false,
                    supportsLighting: false,
                };
            case DataSpec.GEO_TECTONIC:
                return {
                    renderModes: [],
                    projections: [
                        { value: 'planar', label: 'Planar' },
                        { value: 'spherical', label: 'Spherical' },
                    ],
                    supportsClipping: false,
                    supportsLasso: false,
                    supportsTrilinear: false,
                    supportsLighting: false,
                    supportsTimeline: !!this.dataMetadata?.colorQuantified,
                };
            default:
                log.warn(`Unknown dataSpec: ${this.dataSpec}`);
                return {
                    renderModes: [],
                    projections: [],
                    supportsClipping: false,
                    supportsLasso: false,
                    supportsTrilinear: false,
                    supportsLighting: false,
                };
        }
    }

    /**
     * Get a control schema that describes all UI controls for this dataset type.
     * Each entry defines a control the ControlPanel can auto-generate.
     * @returns {Array<Object>} Array of control definition objects
     */
    getControlSchema() {
        const apt = this.getVisualizationAptitudes();
        const meta = this.dataMetadata;
        const vr = meta.valueRange || { min: 0, max: 1 };
        const bounds = meta.bounds || { lon: [-180, 180], lat: [-90, 90], depth: [0, 2815] };

        switch (this.dataSpec) {
            case DataSpec.VOLUMETRIC_3D: {
                const volSchema = [
                    ...Dataset.elevationEntries(),
                    // --- Rendering ---
                    {
                        id: 'render_mode',
                        label: 'Render Mode',
                        type: 'dropdown',
                        group: 'Rendering',
                        valueKey: 'visualization.renderMode',
                        options: { choices: apt.renderModes },
                        lockable: false,
                        default: 'iso',
                    },
                    {
                        id: 'interpolation',
                        label: 'Interpolation',
                        type: 'dropdown',
                        group: 'Rendering',
                        valueKey: 'visualization.interpolation',
                        options: {
                            choices: [
                                { value: 'nearest', label: 'Nearest' },
                                { value: 'bilinear', label: 'Bilinear' },
                                { value: 'trilinear', label: 'Trilinear' },
                                { value: 'tricubic', label: 'Tricubic (B-spline)' },
                            ],
                        },
                        lockable: false,
                        default: 'bilinear',
                    },
                    // --- Resolution (per-axis texture resampling) ---
                    {
                        id: 'resolution_lon',
                        label: 'Lon Samples',
                        type: 'slider',
                        group: 'Resolution',
                        valueKey: 'visualization.resolutionLon',
                        options: { min: 1, max: meta.dimensions?.x || 720, step: 1, unit: '' },
                        lockable: false,
                        default: meta.dimensions?.x || 720,
                    },
                    {
                        id: 'resolution_lat',
                        label: 'Lat Samples',
                        type: 'slider',
                        group: 'Resolution',
                        valueKey: 'visualization.resolutionLat',
                        options: { min: 1, max: meta.dimensions?.y || 360, step: 1, unit: '' },
                        lockable: false,
                        default: meta.dimensions?.y || 360,
                    },
                    {
                        id: 'resolution_depth',
                        label: 'Depth Levels',
                        type: 'slider',
                        group: 'Resolution',
                        valueKey: 'visualization.resolutionDepth',
                        options: { min: 1, max: meta.dimensions?.z || 29, step: 1, unit: '' },
                        lockable: false,
                        default: meta.dimensions?.z || 29,
                    },
                    {
                        id: 'threshold_min',
                        label: 'Threshold Min',
                        type: 'slider',
                        group: 'Threshold',
                        panel: 'analysis', // R5: routed to Data Analysis panel
                        valueKey: 'visualization.thresholdMin',
                        options: { min: 0, max: 1, step: 0.001, unit: meta.unit || 'K', valueRange: meta.valueRange },
                        lockable: true,
                        default: 0.1,
                    },
                    {
                        id: 'threshold_max',
                        label: 'Threshold Max',
                        type: 'slider',
                        group: 'Threshold',
                        panel: 'analysis', // R5: routed to Data Analysis panel
                        valueKey: 'visualization.thresholdMax',
                        options: { min: 0, max: 1, step: 0.001, unit: meta.unit || 'K', valueRange: meta.valueRange },
                        lockable: true,
                        default: 0.9,
                    },
                    {
                        id: 'threshold_to_material',
                        label: 'Threshold to Material',
                        type: 'checkbox',
                        group: 'Threshold',
                        panel: 'analysis', // R5: routed to Data Analysis panel
                        valueKey: 'visualization.thresholdToMaterial',
                        options: {},
                        lockable: false,
                        default: false,
                    },
                    {
                        id: 'opacity',
                        label: 'Opacity',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.opacity',
                        options: { min: 0, max: 1, step: 0.01, unit: '%' },
                        lockable: true,
                        default: 0.8,
                    },
                    {
                        id: 'ray_steps',
                        label: 'Ray Steps',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.raySteps',
                        options: { min: 50, max: 1000, step: 10, unit: '' },
                        lockable: false,
                        default: 300,
                    },
                    {
                        id: 'lighting',
                        label: 'Lighting',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.lighting',
                        options: { min: 0, max: 2, step: 0.01, unit: '' },
                        lockable: true,
                        default: 1.0,
                        visibleWhen: { render_mode: ['iso', 'mip_lit', 'mip_ao', 'mida'] },
                    },
                    // --- Appearance ---
                    {
                        id: 'color_ramp',
                        label: 'Gradient Editor',
                        type: 'colorRamp',
                        group: 'Appearance',
                        valueKey: 'visualization.gradientStops',
                        options: {},
                        lockable: true,
                        default: [],
                    },
                ];

                // Deep-Earth volumes show a depth ruler toggle
                const depth = bounds.depth;
                const isDeep =
                    Array.isArray(depth) &&
                    depth.length === 2 &&
                    Math.max(Math.abs(depth[0] || 0), Math.abs(depth[1] || 0)) >= 50_000;
                if (isDeep) {
                    volSchema.push({
                        id: 'depth_ruler',
                        label: 'Depth Ruler',
                        type: 'checkbox',
                        group: 'Rendering',
                        valueKey: 'visualization.depthRuler',
                        options: {},
                        lockable: false,
                        default: false,
                    });
                }
                return volSchema;
            }

            case DataSpec.DEM_TILED:
                return [
                    // --- Rendering ---
                    {
                        id: 'render_mode',
                        label: 'Render Mode',
                        type: 'dropdown',
                        group: 'Rendering',
                        valueKey: 'visualization.renderMode',
                        options: { choices: apt.renderModes },
                        lockable: false,
                        default: 'surface',
                    },
                    {
                        id: 'shading_model',
                        label: 'Shading',
                        type: 'dropdown',
                        group: 'Rendering',
                        valueKey: 'visualization.shadingModel',
                        options: {
                            choices: [
                                { value: 'unlit', label: 'Unlit' },
                                { value: 'lambert', label: 'Lambert' },
                                { value: 'phong', label: 'Phong' },
                                { value: 'blinn-phong', label: 'Blinn-Phong' },
                                { value: 'anisotropic', label: 'Anisotropic' },
                            ],
                        },
                        lockable: false,
                        default: 'unlit',
                    },
                    {
                        id: 'sampling_mode',
                        label: 'Sampling',
                        type: 'dropdown',
                        group: 'Rendering',
                        options: {
                            choices: [
                                { value: '0', label: 'Per vertex (Gouraud)' },
                                { value: '1', label: 'Per fragment (Pixel)' },
                            ],
                        },
                        default: '0',
                        visibleWhen: { shading_model: ['lambert', 'phong', 'blinn-phong', 'anisotropic'] },
                    },
                    {
                        id: 'diffuse_intensity',
                        label: 'Diffuse',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.diffuseIntensity',
                        options: { min: 0, max: 1, step: 0.01 },
                        lockable: true,
                        default: 0.85,
                        visibleWhen: { shading_model: ['lambert', 'phong', 'blinn-phong', 'anisotropic'] },
                    },
                    {
                        id: 'specular_intensity',
                        label: 'Specular',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.specularIntensity',
                        options: { min: 0, max: 1, step: 0.01 },
                        lockable: true,
                        default: 0.6,
                        visibleWhen: { shading_model: ['phong', 'blinn-phong', 'anisotropic'] },
                    },
                    {
                        id: 'specular_color',
                        label: 'Specular Color',
                        type: 'color',
                        group: 'Rendering',
                        valueKey: 'visualization.specularColor',
                        default: 0xffffff,
                        visibleWhen: { shading_model: ['phong', 'blinn-phong', 'anisotropic'] },
                    },
                    {
                        id: 'shininess',
                        label: 'Shininess',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.shininess',
                        options: { min: 1, max: 128, step: 1 },
                        lockable: true,
                        default: 55,
                        visibleWhen: { shading_model: ['phong'] },
                    },
                    {
                        id: 'glossiness',
                        label: 'Glossiness',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.glossiness',
                        options: { min: 0, max: 1, step: 0.01 },
                        lockable: true,
                        default: 0.43,
                        visibleWhen: { shading_model: ['blinn-phong'] },
                    },
                    {
                        id: 'fresnel_boost',
                        label: 'Fresnel Boost',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.fresnelBoost',
                        options: { min: 0, max: 1, step: 0.01 },
                        lockable: true,
                        default: 0.5,
                        visibleWhen: { shading_model: ['blinn-phong'] },
                    },
                    {
                        id: 'roughness',
                        label: 'Roughness',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.roughness',
                        options: { min: 0.01, max: 1, step: 0.01 },
                        lockable: true,
                        default: 0.4,
                        visibleWhen: { shading_model: ['anisotropic'] },
                    },
                    {
                        id: 'anisotropy',
                        label: 'Anisotropy',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.anisotropy',
                        options: { min: 0, max: 1, step: 0.01 },
                        lockable: true,
                        default: 0.5,
                        visibleWhen: { shading_model: ['anisotropic'] },
                    },
                    {
                        id: 'aniso_rotation',
                        label: 'Rotation',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.anisoRotation',
                        options: { min: 0, max: 180, step: 1, unit: 'deg' },
                        lockable: true,
                        default: 0,
                        visibleWhen: { shading_model: ['anisotropic'] },
                    },
                    {
                        id: 'ambient',
                        label: 'Ambient',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.ambient',
                        options: { min: 0, max: 1, step: 0.01 },
                        lockable: true,
                        default: 0.25,
                        visibleWhen: { shading_model: ['lambert', 'phong', 'blinn-phong', 'anisotropic'] },
                    },
                    {
                        id: 'ao_intensity',
                        label: 'Ambient Occlusion',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.aoIntensity',
                        options: { min: 0, max: 1, step: 0.01 },
                        lockable: true,
                        default: 0.25,
                        visibleWhen: { shading_model: ['lambert', 'phong', 'blinn-phong', 'anisotropic'] },
                    },
                    {
                        id: 'light_azimuth',
                        label: 'Light Azimuth',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.lightAzimuth',
                        options: { min: 0, max: 360, step: 1, unit: 'deg' },
                        lockable: true,
                        default: 315,
                        visibleWhen: { shading_model: ['lambert', 'phong', 'blinn-phong', 'anisotropic'] },
                    },
                    {
                        id: 'light_elevation',
                        label: 'Light Elevation',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.lightElevation',
                        options: { min: 0, max: 90, step: 1, unit: 'deg' },
                        lockable: true,
                        default: 45,
                        visibleWhen: { shading_model: ['lambert', 'phong', 'blinn-phong', 'anisotropic'] },
                    },
                    {
                        id: 'opacity',
                        label: 'Opacity',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.opacity',
                        options: { min: 0, max: 1, step: 0.01, unit: '%' },
                        lockable: true,
                        default: 1.0,
                    },
                    // --- Elevation (global, split surface/depth) ---
                    ...Dataset.elevationEntries(),
                    // --- Appearance ---
                    {
                        id: 'color_ramp',
                        label: 'Gradient Editor',
                        type: 'colorRamp',
                        group: 'Appearance',
                        valueKey: 'tileMetadata.gradientStops',
                        options: {},
                        lockable: true,
                        default: [],
                    },
                ];

            case DataSpec.TRACKING_DATA:
                return [
                    ...Dataset.elevationEntries(),
                    // --- Rendering ---
                    {
                        id: 'render_mode',
                        label: 'Render Mode',
                        type: 'dropdown',
                        group: 'Rendering',
                        valueKey: 'visualization.renderMode',
                        options: { choices: apt.renderModes },
                        lockable: false,
                        default: 'lines',
                    },
                    {
                        id: 'opacity',
                        label: 'Opacity',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.opacity',
                        options: { min: 0, max: 1, step: 0.01, unit: '%' },
                        lockable: true,
                        default: 1.0,
                    },
                    // --- Timeline ---
                    {
                        id: 'time_range',
                        label: 'Time Range',
                        type: 'dateRange',
                        group: 'Timeline',
                        valueKey: 'trackingMetadata.timeRange.min,trackingMetadata.timeRange.max',
                        options: {
                            min: this.trackingMetadata.timeRange?.min || 0,
                            max: this.trackingMetadata.timeRange?.max || Date.now(),
                        },
                        lockable: false,
                        default: [
                            this.trackingMetadata.timeRange?.min || 0,
                            this.trackingMetadata.timeRange?.max || Date.now(),
                        ],
                    },
                ];

            case DataSpec.S111_CURRENT:
                return [
                    ...Dataset.elevationEntries(),
                    {
                        id: 'color_ramp',
                        label: 'Gradient Editor',
                        type: 'colorRamp',
                        group: 'Appearance',
                        valueKey: 's111Metadata.gradientStops',
                        options: {},
                        lockable: true,
                        default: [],
                    },
                    {
                        id: 'opacity',
                        label: 'Opacity',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.opacity',
                        options: { min: 0, max: 1, step: 0.01, unit: '%' },
                        lockable: true,
                        default: 1.0,
                    },
                ];

            case DataSpec.S102_BATHYMETRY:
                return [
                    ...Dataset.elevationEntries(),
                    {
                        id: 'color_ramp',
                        label: 'Gradient Editor',
                        type: 'colorRamp',
                        group: 'Appearance',
                        valueKey: 's102Metadata.gradientStops',
                        options: {},
                        lockable: true,
                        default: [],
                    },
                ];

            case DataSpec.S104_WATER_LEVEL:
                return [
                    ...Dataset.elevationEntries(),
                    {
                        id: 'color_ramp',
                        label: 'Gradient Editor',
                        type: 'colorRamp',
                        group: 'Appearance',
                        valueKey: 's104Metadata.gradientStops',
                        options: {},
                        lockable: true,
                        default: [],
                    },
                ];

            case DataSpec.TS_WATER_COLUMN:
                return [
                    ...Dataset.elevationEntries(),
                    {
                        id: 'ts_render_mode',
                        label: 'Interpolation',
                        type: 'dropdown',
                        group: 'Rendering',
                        valueKey: 'visualization.renderMode',
                        options: {
                            choices: [
                                { value: 'nearest', label: 'Nearest' },
                                { value: 'linear', label: 'Linear' },
                            ],
                        },
                        lockable: true,
                        default: 'linear',
                    },
                    {
                        id: 'ts_opacity',
                        label: 'Opacity',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.opacity',
                        options: { min: 0, max: 1, step: 0.01, unit: '%' },
                        lockable: true,
                        default: 1.0,
                    },
                    {
                        id: 'ts_height_exag',
                        label: 'Height Exaggeration',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.heightExag',
                        options: { min: 1, max: 2000, step: 1, unit: '×' },
                        lockable: true,
                        default: 100,
                    },
                ];

            case DataSpec.COASTLINES:
                return [
                    ...Dataset.elevationEntries(),
                    {
                        id: 'opacity',
                        label: 'Opacity',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.opacity',
                        options: { min: 0, max: 1, step: 0.01, unit: '%' },
                        lockable: true,
                        default: 1.0,
                    },
                ];

            case DataSpec.WFS_VECTOR:
                return [
                    ...Dataset.elevationEntries(),
                    {
                        id: 'opacity',
                        label: 'Opacity',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.opacity',
                        options: { min: 0, max: 1, step: 0.01, unit: '%' },
                        lockable: true,
                        default: 1.0,
                    },
                    {
                        id: 'wfs_color',
                        label: 'Color',
                        type: 'color',
                        group: 'Rendering',
                        valueKey: 'wfsMetadata.color',
                        options: {},
                        lockable: true,
                        default: 0xffd95a,
                    },
                    {
                        id: 'wfs_point_size',
                        label: 'Point Size',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'wfsMetadata.pointSize',
                        options: { min: 1, max: 30, step: 1, unit: 'px' },
                        lockable: true,
                        default: 6,
                    },
                ];

            case DataSpec.WCS_COVERAGE:
                return [
                    ...Dataset.elevationEntries(),
                    {
                        id: 'opacity',
                        label: 'Opacity',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.opacity',
                        options: { min: 0, max: 1, step: 0.01, unit: '%' },
                        lockable: true,
                        default: 0.95,
                    },
                    {
                        id: 'wcs_elevation_exaggeration',
                        label: 'Elevation Exaggeration',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'wcsMetadata.elevationExaggeration',
                        options: { min: 0.1, max: 20, step: 0.1, unit: '×' },
                        lockable: true,
                        default: 1.0,
                    },
                ];

            case DataSpec.SOS_STATIONS:
                return [
                    ...Dataset.elevationEntries(),
                    {
                        id: 'opacity',
                        label: 'Opacity',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.opacity',
                        options: { min: 0, max: 1, step: 0.01, unit: '%' },
                        lockable: true,
                        default: 0.92,
                    },
                    {
                        id: 'sos_point_size',
                        label: 'Point Size',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'sosMetadata.pointSize',
                        options: { min: 2, max: 40, step: 1, unit: 'px' },
                        lockable: true,
                        default: 10,
                    },
                ];

            case DataSpec.WMS_OVERLAY: {
                const wm = this.wmsMetadata || {};
                const styleChoices = (wm.styles || []).map((s) => ({
                    value: s.name,
                    label: s.title || s.name,
                }));
                const timeVals = wm.dimensions?.time?.values || [];
                const elevVals = wm.dimensions?.elevation?.values || [];
                const isDraped = !!wm.drapeOnTerrain;
                const schema = [
                    ...Dataset.elevationEntries(),
                    {
                        id: 'opacity',
                        label: 'Opacity',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.opacity',
                        options: { min: 0, max: 1, step: 0.01, unit: '%' },
                        lockable: true,
                        default: 1.0,
                    },
                ];
                // Draped WMS overlays reuse the DEM mesh so the user can
                // control shading on the host surface.
                if (isDraped) {
                    schema.push(
                        {
                            id: 'shading_model',
                            label: 'Shading',
                            type: 'dropdown',
                            group: 'Rendering',
                            valueKey: 'wmsMetadata.shadingModel',
                            options: {
                                choices: [
                                    { value: 'unlit', label: 'Unlit' },
                                    { value: 'lambert', label: 'Lambert' },
                                    { value: 'blinn-phong', label: 'Blinn-Phong' },
                                ],
                            },
                            lockable: false,
                            default: 'blinn-phong',
                        },
                        {
                            id: 'diffuse_intensity',
                            label: 'Diffuse',
                            type: 'slider',
                            group: 'Rendering',
                            valueKey: 'wmsMetadata.diffuseIntensity',
                            options: { min: 0, max: 1.5, step: 0.01 },
                            lockable: true,
                            default: 1.0,
                        },
                        {
                            id: 'ambient',
                            label: 'Ambient',
                            type: 'slider',
                            group: 'Rendering',
                            valueKey: 'wmsMetadata.ambient',
                            options: { min: 0, max: 1, step: 0.01 },
                            lockable: true,
                            default: 0.25,
                        }
                    );
                }
                if (styleChoices.length > 0) {
                    schema.push({
                        id: 'wms_style',
                        label: 'Style',
                        type: 'dropdown',
                        group: 'Rendering',
                        valueKey: 'wmsMetadata.activeStyle',
                        options: { choices: styleChoices },
                        lockable: false,
                        default: styleChoices[0].value,
                    });
                }
                if (timeVals.length > 0) {
                    schema.push({
                        id: 'wms_time',
                        label: 'Time',
                        type: 'dropdown',
                        group: 'Rendering',
                        valueKey: 'wmsMetadata.activeTime',
                        options: { choices: timeVals.map((v) => ({ value: v, label: v })) },
                        lockable: false,
                        default: wm.dimensions?.time?.default || timeVals[0],
                    });
                }
                if (elevVals.length > 0) {
                    schema.push({
                        id: 'wms_elevation',
                        label: 'Elevation',
                        type: 'dropdown',
                        group: 'Rendering',
                        valueKey: 'wmsMetadata.activeElevation',
                        options: {
                            choices: elevVals.map((v) => ({
                                value: v,
                                label: wm.dimensions?.elevation?.units ? `${v} ${wm.dimensions.elevation.units}` : v,
                            })),
                        },
                        lockable: false,
                        default: wm.dimensions?.elevation?.default || elevVals[0],
                    });
                }
                return schema;
            }

            case DataSpec.GEO_TECTONIC:
                // Color-quantified layers (seismicity) use per-vertex
                // coloring — a single color picker doesn't apply.
                if (meta.colorQuantified) return [];
                return [
                    {
                        id: 'layer_color',
                        label: 'Color',
                        type: 'color',
                        group: 'Visualization',
                        valueKey: 'visualization.layerColor',
                        options: {},
                        lockable: false,
                        default: meta.layerColor || '#888888',
                    },
                ];

            case DataSpec.METAGENOME:
                return [
                    {
                        id: 'reactions_opacity',
                        label: 'Reactions opacity',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.reactionsOpacity',
                        options: { min: 0, max: 1, step: 0.01, unit: '%' },
                        lockable: false,
                        default: 1.0,
                    },
                    {
                        id: 'links_opacity',
                        label: 'Links opacity',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.linksOpacity',
                        options: { min: 0, max: 1, step: 0.01, unit: '%' },
                        lockable: false,
                        default: 0.07,
                    },
                    {
                        id: 'pathways_opacity',
                        label: 'Pathways opacity',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.pathwaysOpacity',
                        options: { min: 0, max: 1, step: 0.01, unit: '%' },
                        lockable: false,
                        default: 1.0,
                    },
                    {
                        id: 'grid_opacity',
                        label: 'Grid opacity',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.gridOpacity',
                        options: { min: 0, max: 1, step: 0.01, unit: '%' },
                        lockable: false,
                        default: 0.08,
                    },
                    {
                        id: 'labels',
                        label: 'Labels',
                        type: 'checkbox',
                        group: 'Rendering',
                        valueKey: 'visualization.labels',
                        lockable: false,
                        default: true,
                    },
                    {
                        id: 'scale_x',
                        label: 'Scale X',
                        type: 'slider',
                        group: 'Layout',
                        valueKey: 'visualization.scaleX',
                        options: { min: 0.01, max: 20, step: 0.01 },
                        lockable: false,
                        default: 1.0,
                    },
                    {
                        id: 'scale_y',
                        label: 'Scale Y',
                        type: 'slider',
                        group: 'Layout',
                        valueKey: 'visualization.scaleY',
                        options: { min: 0.01, max: 20, step: 0.01 },
                        lockable: false,
                        default: 1.0,
                    },
                    {
                        id: 'scale_z',
                        label: 'Scale Z',
                        type: 'slider',
                        group: 'Layout',
                        valueKey: 'visualization.scaleZ',
                        options: { min: 0.01, max: 20, step: 0.01 },
                        lockable: false,
                        default: 1.0,
                    },
                    {
                        id: 'sort_reactions',
                        label: 'Sort reactions by',
                        type: 'dropdown',
                        group: 'Sort',
                        panel: 'analysis',
                        valueKey: 'visualization.sortReactions',
                        options: {
                            choices: [
                                { value: 'reaction', label: 'Reaction Name' },
                                { value: 'pathway', label: 'Pathway Name' },
                                { value: 'occurrence', label: 'Occurrences' },
                                { value: 'primaryPathway', label: 'Primary Pathway' },
                                { value: 'medianPathway', label: 'Median Pathway' },
                            ],
                        },
                        lockable: false,
                        default: 'reaction',
                    },
                    {
                        id: 'sort_pathways',
                        label: 'Sort pathways by',
                        type: 'dropdown',
                        group: 'Sort',
                        panel: 'analysis',
                        valueKey: 'visualization.sortPathways',
                        options: {
                            choices: [
                                { value: 'reaction', label: 'Reaction Name' },
                                { value: 'pathway', label: 'Pathway Name' },
                                { value: 'occurrence', label: 'Occurrences' },
                                { value: 'topEnzyme', label: 'Top Enzyme' },
                                { value: 'medianReaction', label: 'Median Reaction' },
                            ],
                        },
                        lockable: false,
                        default: 'pathway',
                    },
                ];

            case DataSpec.KEGG_NETWORK:
                return [
                    {
                        id: 'compound_opacity',
                        label: 'Node opacity',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.opacity',
                        options: { min: 0, max: 1, step: 0.01, unit: '%' },
                        lockable: false,
                        default: 1.0,
                    },
                    {
                        id: 'pipe_opacity',
                        label: 'Link opacity',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.pipeOpacity',
                        options: { min: 0, max: 1, step: 0.01, unit: '%' },
                        lockable: false,
                        default: 0.5,
                    },
                    {
                        id: 'grid_opacity',
                        label: 'Grid opacity',
                        type: 'slider',
                        group: 'Rendering',
                        valueKey: 'visualization.gridOpacity',
                        options: { min: 0, max: 1, step: 0.01, unit: '%' },
                        lockable: false,
                        default: 0.08,
                    },
                    {
                        id: 'scale_x',
                        label: 'Scale X',
                        type: 'slider',
                        group: 'Layout',
                        valueKey: 'visualization.scaleX',
                        options: { min: 0.01, max: 20, step: 0.01 },
                        lockable: false,
                        default: 1.0,
                    },
                    {
                        id: 'scale_y',
                        label: 'Scale Y',
                        type: 'slider',
                        group: 'Layout',
                        valueKey: 'visualization.scaleY',
                        options: { min: 0.01, max: 20, step: 0.01 },
                        lockable: false,
                        default: 1.0,
                    },
                    {
                        id: 'scale_z',
                        label: 'Scale Z',
                        type: 'slider',
                        group: 'Layout',
                        valueKey: 'visualization.scaleZ',
                        options: { min: 0.01, max: 20, step: 0.01 },
                        lockable: false,
                        default: 1.0,
                    },
                ];

            default:
                return [];
        }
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
     * Set volume data + planar viewport texture (runtime, not serialized).
     * Spherical texture is set separately via setSphericalVolumeTexture().
     * @param {Float32Array} data - Volume data array
     * @param {THREE.Data3DTexture} texture - Planar GPU texture
     */
    setVolumeData(data, texture) {
        this._volumeData = data;
        this._volumeTexture = texture;
        this._isLoaded = true;
        log.info(`Volume data set for dataset: ${this.name}`);
        eventBus.emit(DatasetEvents.DATA_LOADED, { datasetId: this.id });
    }

    /**
     * Set the planar viewport volume texture without touching _volumeData.
     * @param {THREE.Data3DTexture} texture
     */
    setPlanarVolumeTexture(texture) {
        this._volumeTexture = texture;
    }

    /**
     * Set the spherical (full-world) volume texture. Owned per-dataset so
     * switching active datasets restores each one's spherical data without
     * clobbering the previous one in VolumeRenderer's single slot.
     * @param {THREE.Data3DTexture} texture
     */
    setSphericalVolumeTexture(texture) {
        this._sphericalVolumeTexture = texture;
    }

    /**
     * Get volume data
     * @returns {Float32Array|null}
     */
    getVolumeData() {
        return this._volumeData;
    }

    /**
     * Get volume texture (alias: planar viewport subset).
     * @returns {THREE.Data3DTexture|null}
     */
    getVolumeTexture() {
        return this._volumeTexture;
    }

    /**
     * Get the planar viewport volume texture.
     * @returns {THREE.Data3DTexture|null}
     */
    getPlanarVolumeTexture() {
        return this._volumeTexture;
    }

    /**
     * Get the spherical full-world volume texture.
     * @returns {THREE.Data3DTexture|null}
     */
    getSphericalVolumeTexture() {
        return this._sphericalVolumeTexture;
    }

    /**
     * Attach the per-dataset gradient DataTexture (Session 10).
     * Owned per-dataset so switching active datasets restores each one's
     * editor curve without clobbering a shared slot.
     * @param {THREE.DataTexture} texture
     */
    setGradientTexture(texture) {
        this._gradientTexture = texture;
    }

    /** @returns {THREE.DataTexture|null} */
    getGradientTexture() {
        return this._gradientTexture;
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
     * Attach a list of streamed time frames + their playback adapter.
     * Called by RemoteDataPanel._finalizeStream when a streamed dataset
     * carries more than one timestamp. The adapter mirrors the shape used
     * by S-104 / TS / S-111: `setProgress(0..1)` swaps the active frame's
     * texture into VolumeRenderer without rebuilding the renderer.
     *
     * @param {Array<{planarTexture: any, planarArray: Float32Array, timeMs: number}>} frames
     * @param {{min: number, max: number}} timeRange — epoch ms
     * @param {{setProgress: (p: number) => void}|null} adapter
     */
    setStreamedFrames(frames, timeRange, adapter) {
        this._streamedFrames = frames || null;
        this._streamedTimeRange = timeRange || null;
        this._streamedTimelineAdapter = adapter || null;
    }

    /** @returns {Array|null} */
    getStreamedFrames() {
        return this._streamedFrames;
    }

    /** @returns {{min: number, max: number}|null} */
    getStreamedTimeRange() {
        return this._streamedTimeRange;
    }

    /** @returns {{setProgress: (p: number) => void}|null} */
    getStreamedTimelineAdapter() {
        return this._streamedTimelineAdapter;
    }

    /**
     * Check if data is loaded
     * @returns {boolean}
     */
    isLoaded() {
        return this._isLoaded;
    }

    /**
     * Serialize dataset for project file.
     * @param {Object} [options]
     * @param {boolean} [options.embedRemoteData=false] - When true and this is
     *   a remote-origin dataset with loaded volume data, base64-encode the
     *   Float32Array payload into `embeddedData` so the file is self-contained.
     * @returns {Object} Serialized dataset
     */
    serialize(options = {}) {
        const out = {
            id: this.id,
            name: this.name,
            dataSpec: this.dataSpec,
            dataSource: { ...this.dataSource },
            dataMetadata: { ...this.dataMetadata },
            visualization: { ...this.visualization },
            gradientCss: this._gradientStopsCss || null,
            clipping: {
                geo: { ...this.clipping.geo },
                depth: { ...this.clipping.depth },
                allSync: this.clipping.allSync !== false,
            },
            lassoClipping: this.lassoClipping ? { ...this.lassoClipping } : null,
            tileMetadata: { ...this.tileMetadata },
            trackingMetadata: { ...this.trackingMetadata },
            s111Metadata: { ...this.s111Metadata },
            s102Metadata: { ...this.s102Metadata },
            s104Metadata: { ...this.s104Metadata },
            tsMetadata: { ...this.tsMetadata },
            wmsMetadata: { ...this.wmsMetadata },
            wfsMetadata: { ...this.wfsMetadata },
            wcsMetadata: { ...this.wcsMetadata },
            sosMetadata: { ...this.sosMetadata },
            comparison: { ...this.comparison },
            history: this.historyManager ? this.historyManager.serialize() : null,
        };

        // Embed binary payload for remote-origin volumetric datasets
        if (options.embedRemoteData && this.dataMetadata?.remoteQuery) {
            const frames = this._streamedFrames;
            if (frames && frames.length > 0) {
                // Multi-frame streamed dataset: encode each frame
                out.embeddedData = {
                    type: 'streamedFrames',
                    frames: frames.map((f) => ({
                        base64: Dataset._float32ToBase64(f.planarArray),
                        timeMs: f.timeMs,
                    })),
                    timeRange: this._streamedTimeRange
                        ? { min: this._streamedTimeRange.min, max: this._streamedTimeRange.max }
                        : null,
                };
            } else if (this._volumeData) {
                // Single-frame volume
                out.embeddedData = {
                    type: 'volumeData',
                    base64: Dataset._float32ToBase64(this._volumeData),
                };
            }
        }

        return out;
    }

    /**
     * Encode a Float32Array as a base64 string.
     * @param {Float32Array} f32
     * @returns {string}
     */
    static _float32ToBase64(f32) {
        const bytes = new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength);
        let binary = '';
        for (let i = 0; i < bytes.length; i++) {
            binary += String.fromCharCode(bytes[i]);
        }
        return btoa(binary);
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
    static elevationEntries() {
        return [
            {
                id: 'exaggeration_surface',
                label: 'Exaggeration (surface)',
                type: 'slider',
                group: 'Elevation',
                valueKey: null,
                options: { min: 0.1, max: 1000, step: 0.1, unit: 'x' },
                lockable: true,
                default: 1.0,
            },
            {
                id: 'exaggeration_depth',
                label: 'Exaggeration (depth)',
                type: 'slider',
                group: 'Elevation',
                valueKey: null,
                options: { min: 0.1, max: 1000, step: 0.1, unit: 'x' },
                lockable: true,
                default: 1.0,
            },
        ];
    }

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
            lassoClipping: data.lassoClipping,
            tileMetadata: data.tileMetadata,
            trackingMetadata: data.trackingMetadata,
            s111Metadata: data.s111Metadata,
            s102Metadata: data.s102Metadata,
            s104Metadata: data.s104Metadata,
            tsMetadata: data.tsMetadata,
            wmsMetadata: data.wmsMetadata,
            wfsMetadata: data.wfsMetadata,
            wcsMetadata: data.wcsMetadata,
            sosMetadata: data.sosMetadata,
            comparison: data.comparison,
        });

        // Restore gradient CSS stops (persisted since prism-project/v1)
        if (data.gradientCss) {
            dataset._gradientStopsCss = data.gradientCss;
        }

        // Restore embedded binary data (when user chose "embed" on save)
        if (data.embeddedData) {
            const ed = data.embeddedData;
            if (ed.type === 'volumeData' && ed.base64) {
                dataset._volumeData = Dataset._base64ToFloat32(ed.base64);
                dataset._isLoaded = true;
            } else if (ed.type === 'streamedFrames' && Array.isArray(ed.frames)) {
                dataset._streamedFrames = ed.frames.map((f) => ({
                    planarArray: Dataset._base64ToFloat32(f.base64),
                    planarTexture: null, // GPU texture rebuilt by renderer on activation
                    timeMs: f.timeMs,
                }));
                dataset._streamedTimeRange = ed.timeRange || null;
                dataset._isLoaded = true;
            }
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
        });

        // Copy runtime data reference (not cloned)
        cloned._volumeData = this._volumeData;
        cloned._volumeTexture = this._volumeTexture;
        cloned._sphericalVolumeTexture = this._sphericalVolumeTexture;
        cloned._gradientTexture = this._gradientTexture;
        cloned._gradientStopsCss = this._gradientStopsCss;
        cloned._isLoaded = this._isLoaded;

        return cloned;
    }

    /**
     * Dispose of runtime resources
     */
    dispose() {
        if (this._volumeTexture) {
            this._volumeTexture.dispose();
            this._volumeTexture = null;
        }
        if (this._sphericalVolumeTexture) {
            this._sphericalVolumeTexture.dispose();
            this._sphericalVolumeTexture = null;
        }
        if (this._streamedFrames) {
            for (const frame of this._streamedFrames) {
                if (frame?.planarTexture && frame.planarTexture !== this._volumeTexture) {
                    try {
                        frame.planarTexture.dispose();
                    } catch (_) {
                        /* swallow */
                    }
                }
            }
            this._streamedFrames = null;
            this._streamedTimeRange = null;
            this._streamedTimelineAdapter = null;
        }
        if (this._gradientTexture) {
            try {
                this._gradientTexture.dispose();
            } catch (_) {
                /* swallow */
            }
            this._gradientTexture = null;
        }
        this._gradientStopsCss = null;
        this._volumeData = null;
        this._isLoaded = false;
        log.info(`Dataset disposed: ${this.name}`);
    }
}
