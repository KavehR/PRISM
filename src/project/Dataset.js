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
    VOLUMETRIC_3D: '3D Volumetric',  // ISO-Surface and MIP rendering
    DEM_3D: '3D DEM',                 // Surface/terrain visualization (legacy)
    DEM_TILED: 'Tiled DEM',          // Tiled DEM with streaming
    TRACKING_DATA: 'Tracking Data',   // GPS/tracking trajectory data
    COASTLINES: 'Coastlines',         // 2D overlay coastline data
    OVERLAY_2D: '2D Overlay'          // Generic 2D overlay (future)
};

/**
 * Dataset Events
 */
export const DatasetEvents = {
    DATA_LOADED: 'dataset:data:loaded',
    VISUALIZATION_CHANGED: 'dataset:visualization:changed',
    VISIBILITY_CHANGED: 'dataset:visibility:changed',
    NAME_CHANGED: 'dataset:name:changed'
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
            type: 'file',      // 'file', 'url', 'embedded'
            path: null,        // File path or URL
            format: 'binary'   // 'binary', 'netcdf', 'nrrd'
        };

        // Metadata from import (NRRD/NetCDF headers, etc.)
        this.dataMetadata = {
            dimensions: null,      // { x, y, z }
            bounds: null,          // { lon: [min, max], lat: [min, max], depth: [min, max] }
            valueRange: null,      // { min, max }
            unit: '',              // Physical unit (K, m, etc.)
            description: '',       // Dataset description
            ...options.dataMetadata
        };

        // Visualization settings (current state)
        this.visualization = {
            visible: true,
            projection: 'planar',      // 'planar' or 'spherical'
            renderMode: 'iso',         // 'iso' or 'mip'
            interpolation: 'bilinear', // 'nearest', 'bilinear', 'trilinear'
            thresholdMin: 0.1,
            thresholdMax: 0.9,
            thresholdToMaterial: false,
            opacity: 0.8,
            lighting: 1.0,
            raySteps: 300,
            trilinear: false,
            gradientStops: [],         // Color gradient configuration
            ...options.visualization
        };

        // Geographic clipping state
        this.clipping = {
            geo: {
                west: -180,
                east: 180,
                south: -90,
                north: 90
            },
            depth: {
                top: 0,
                bottom: 2815
            },
            ...options.clipping
        };

        // Lasso clipping data (if any)
        this.lassoClipping = options.lassoClipping || null;

        // Tiled DEM metadata (for DEM_TILED type)
        this.tileMetadata = {
            folder: '',
            metadataUrl: '',
            maxZoom: 9,
            tileSize: 256,
            bounds: null,      // { minX, maxX, minY, maxY }
            statistics: null,  // { mean, stdDev, min, max }
            gradientStops: [], // Color gradient stops
            rescaleY: 1.0,     // Vertical exaggeration
            ...options.tileMetadata
        };

        // Tracking data metadata (for TRACKING_DATA type)
        this.trackingMetadata = {
            csvUrl: '',
            columnMapping: {}, // { lat: 'Latitude', lon: 'Longitude', ... }
            hierarchy: {},     // { country: [individuals] }
            timeRange: { min: 0, max: 0 },
            artifactFilter: null,
            individualColors: {},
            ...options.trackingMetadata
        };

        // Comparison settings for curtain comparison
        this.comparison = {
            enabled: false,
            compareWith: null,    // Dataset ID to compare with
            clipSide: 0,          // +1 right, -1 left
            clipValue: 0.5,       // 0-1 slider position
            ...options.comparison
        };

        // Per-dataset history manager (will be set by ProjectManager)
        this.historyManager = null;

        // Runtime data (not serialized to project file)
        this._volumeData = null;      // Float32Array
        this._volumeTexture = null;   // THREE.Data3DTexture
        this._isLoaded = false;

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
                        { value: 'mip', label: 'MIP' }
                    ],
                    projections: [
                        { value: 'planar', label: 'Planar' },
                        { value: 'spherical', label: 'Spherical' }
                    ],
                    supportsClipping: true,
                    supportsLasso: true,
                    supportsTrilinear: true,
                    supportsLighting: true
                };
            case DataSpec.DEM_3D:
                return {
                    renderModes: [
                        { value: 'surface', label: 'Surface' }
                    ],
                    projections: [
                        { value: 'planar', label: 'Planar' }
                    ],
                    supportsClipping: false,
                    supportsLasso: false,
                    supportsTrilinear: false,
                    supportsLighting: true
                };
            case DataSpec.DEM_TILED:
                return {
                    renderModes: [
                        { value: 'surface', label: 'Surface' },
                        { value: 'wireframe', label: 'Wireframe' }
                    ],
                    projections: [
                        { value: 'planar', label: 'Planar' },
                        { value: 'spherical', label: 'Spherical' }
                    ],
                    supportsClipping: true,
                    supportsLasso: false,
                    supportsTrilinear: false,
                    supportsLighting: true,
                    supportsGradient: true,
                    supportsComparison: true,
                    supportsTileStreaming: true
                };
            case DataSpec.TRACKING_DATA:
                return {
                    renderModes: [
                        { value: 'lines', label: 'Trajectory Lines' },
                        { value: 'points', label: 'Points Only' },
                        { value: 'fatlines', label: 'Fat Lines' }
                    ],
                    projections: [
                        { value: 'planar', label: 'Planar' }
                    ],
                    supportsClipping: false,
                    supportsLasso: false,
                    supportsTrilinear: false,
                    supportsLighting: false,
                    supportsAnimation: true,
                    supportsTimeline: true,
                    supportsHierarchy: true
                };
            case DataSpec.COASTLINES:
                return {
                    renderModes: [
                        { value: 'lines', label: 'Lines' }
                    ],
                    projections: [
                        { value: 'planar', label: 'Planar' },
                        { value: 'spherical', label: 'Spherical' }
                    ],
                    supportsClipping: false,
                    supportsLasso: false,
                    supportsTrilinear: false,
                    supportsLighting: false,
                    supportsOpacity: true,
                    supportsColor: true
                };
            case DataSpec.OVERLAY_2D:
                return {
                    renderModes: [],
                    projections: [
                        { value: 'planar', label: 'Planar' },
                        { value: 'spherical', label: 'Spherical' }
                    ],
                    supportsClipping: false,
                    supportsLasso: false,
                    supportsTrilinear: false,
                    supportsLighting: false
                };
            default:
                log.warn(`Unknown dataSpec: ${this.dataSpec}`);
                return {
                    renderModes: [],
                    projections: [],
                    supportsClipping: false,
                    supportsLasso: false,
                    supportsTrilinear: false,
                    supportsLighting: false
                };
        }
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
            newName: name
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
            visible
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
            settings
        });
    }

    /**
     * Set volume data (runtime, not serialized)
     * @param {Float32Array} data - Volume data array
     * @param {THREE.Data3DTexture} texture - GPU texture
     */
    setVolumeData(data, texture) {
        this._volumeData = data;
        this._volumeTexture = texture;
        this._isLoaded = true;
        log.info(`Volume data set for dataset: ${this.name}`);
        eventBus.emit(DatasetEvents.DATA_LOADED, { datasetId: this.id });
    }

    /**
     * Get volume data
     * @returns {Float32Array|null}
     */
    getVolumeData() {
        return this._volumeData;
    }

    /**
     * Get volume texture
     * @returns {THREE.Data3DTexture|null}
     */
    getVolumeTexture() {
        return this._volumeTexture;
    }

    /**
     * Check if data is loaded
     * @returns {boolean}
     */
    isLoaded() {
        return this._isLoaded;
    }

    /**
     * Serialize dataset for project file (excludes runtime data)
     * @returns {Object} Serialized dataset
     */
    serialize() {
        return {
            id: this.id,
            name: this.name,
            dataSpec: this.dataSpec,
            dataSource: { ...this.dataSource },
            dataMetadata: { ...this.dataMetadata },
            visualization: { ...this.visualization },
            clipping: {
                geo: { ...this.clipping.geo },
                depth: { ...this.clipping.depth }
            },
            lassoClipping: this.lassoClipping ? { ...this.lassoClipping } : null,
            tileMetadata: { ...this.tileMetadata },
            trackingMetadata: { ...this.trackingMetadata },
            comparison: { ...this.comparison },
            history: this.historyManager ? this.historyManager.serialize() : null
        };
    }

    /**
     * Create a Dataset from serialized data
     * @param {Object} data - Serialized dataset data
     * @returns {Dataset}
     */
    static deserialize(data) {
        const dataset = new Dataset({
            id: data.id,
            name: data.name,
            dataSpec: data.dataSpec,
            dataSource: data.dataSource,
            dataMetadata: data.dataMetadata,
            visualization: data.visualization,
            clipping: data.clipping,
            lassoClipping: data.lassoClipping,
            tileMetadata: data.tileMetadata,
            trackingMetadata: data.trackingMetadata,
            comparison: data.comparison
        });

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
                depth: { ...this.clipping.depth }
            }
        });

        // Copy runtime data reference (not cloned)
        cloned._volumeData = this._volumeData;
        cloned._volumeTexture = this._volumeTexture;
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
        this._volumeData = null;
        this._isLoaded = false;
        log.info(`Dataset disposed: ${this.name}`);
    }
}
