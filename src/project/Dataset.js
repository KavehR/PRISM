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
import '../types/coreTypes.js';

const log = createLogger('Dataset');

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
    S102_BATHYMETRY: 's102',
    S104_WATER_LEVEL: 's104',
    TS_WATER_COLUMN: 'ts-water-column', // module: tropical-signals
    WMS_OVERLAY: 'wms',
    WCS_COVERAGE: 'wcs',
    SOS_STATIONS: 'sos',
    OVERLAY_2D: '2d-field',
    GEO_TECTONIC: 'vector-features',
    KEGG_NETWORK: 'kegg-network', // module: metacube
    METAGENOME: 'metagenome', // module: metacube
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
        // Data of a local import, read by the dataset's layer and embedded by
        // its type when the project is saved (DatasetEntries.js).
        this._localData = options.localData ?? null;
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
     * Visualization aptitudes from the type registration: render modes,
     * projections, and clipping / lasso / timeline support.
     * @returns {{renderModes: Object[], projections: Object[], supportsClipping: boolean,
     *   supportsLasso: boolean, supportsTimeline: boolean}}
     */
    getVisualizationAptitudes() {
        const type = typeRegistry.get(this.dataSpec);
        if (!type) log.warn(`Unknown dataSpec: ${this.dataSpec}`);
        const timeline = type?.supportsTimeline;
        return {
            renderModes: [...(type?.renderModes || [])],
            projections: [...(type?.projections || [])],
            supportsClipping: !!type?.supportsClipping,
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
            fieldMetadata: { ...this.fieldMetadata },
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
            fieldMetadata: data.fieldMetadata,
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
