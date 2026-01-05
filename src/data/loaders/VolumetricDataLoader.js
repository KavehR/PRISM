/**
 * @module VolumetricDataLoader
 * @description Loader for volumetric data files (.bin, .json)
 *
 * Supports:
 * - Binary format: 4-byte header (count) + Float32Array
 * - JSON format: Array of normalized float values
 * - Automatic dimension detection from filename or metadata
 *
 * @example
 * import { VolumetricDataLoader } from './VolumetricDataLoader.js';
 *
 * const loader = new VolumetricDataLoader();
 * const volume = await loader.load('data/sat_world.bin', {
 *     dimensions: { x: 720, y: 360, z: 29 }
 * });
 *
 * console.log(volume.data);       // Float32Array
 * console.log(volume.dimensions); // { x: 720, y: 360, z: 29 }
 * console.log(volume.bounds);     // { lon: [-180, 180], lat: [-90, 90], depth: [0, 2800] }
 *
 * @license MIT
 */

import { eventBus } from '../../utils/EventBus.js';
import { createLogger } from '../../utils/Logger.js';

const log = createLogger('VolumetricDataLoader');

// ============================================================================
// CONSTANTS
// ============================================================================

/**
 * Known dataset configurations
 */
export const KNOWN_DATASETS = {
    'sat_world': {
        dimensions: { x: 720, y: 360, z: 29 },
        bounds: {
            lon: [-180, 180],
            lat: [-90, 90],
            depth: [0, 2815.5]
        },
        valueRange: { min: -400, max: 400 },
        unit: 'K',
        description: 'Global seismic temperature anomaly (UU-P07)'
    },
    'sat_cyprus': {
        dimensions: { x: 64, y: 64, z: 29 },
        bounds: {
            lon: [29, 37],
            lat: [32, 37],
            depth: [0, 2815.5]
        },
        valueRange: { min: -400, max: 400 },
        unit: 'K',
        description: 'Cyprus region seismic temperature anomaly'
    }
};

/**
 * Loader events
 */
export const VolumetricDataEvents = {
    LOAD_START: 'volumetric:loadStart',
    LOAD_PROGRESS: 'volumetric:loadProgress',
    LOAD_COMPLETE: 'volumetric:loadComplete',
    LOAD_ERROR: 'volumetric:loadError'
};

// ============================================================================
// VOLUMETRIC DATA LOADER
// ============================================================================

export class VolumetricDataLoader {
    constructor() {
        /**
         * Cache for loaded datasets
         * @type {Map<string, Object>}
         */
        this.cache = new Map();

        /**
         * Whether to use caching
         * @type {boolean}
         */
        this.useCache = true;
    }

    /**
     * Load volumetric data from URL
     * @param {string} url - URL to .bin or .json file
     * @param {Object} [options={}] - Loading options
     * @param {Object} [options.dimensions] - Volume dimensions { x, y, z }
     * @param {Object} [options.bounds] - Geographic bounds
     * @param {boolean} [options.useCache=true] - Whether to use cache
     * @returns {Promise<VolumetricData>}
     */
    async load(url, options = {}) {
        const cacheKey = url;

        // Check cache
        if (this.useCache && options.useCache !== false && this.cache.has(cacheKey)) {
            log.debug('Returning cached data for:', url);
            return this.cache.get(cacheKey);
        }

        log.time('load');
        eventBus.emit(VolumetricDataEvents.LOAD_START, { url });

        try {
            // Determine file type
            const isBinary = url.endsWith('.bin');
            const isJson = url.endsWith('.json');

            let data, metadata;

            if (isBinary) {
                const result = await this._loadBinary(url, options);
                data = result.data;
                metadata = result.metadata;
            } else if (isJson) {
                const result = await this._loadJson(url, options);
                data = result.data;
                metadata = result.metadata;
            } else {
                throw new Error(`Unsupported file format: ${url}`);
            }

            // Try to detect dataset from filename
            const detectedConfig = this._detectDataset(url);

            // Merge options with detected config
            const dimensions = options.dimensions || metadata.dimensions || detectedConfig?.dimensions;
            const bounds = options.bounds || metadata.bounds || detectedConfig?.bounds;

            if (!dimensions) {
                throw new Error('Could not determine volume dimensions. Please provide dimensions option.');
            }

            // Validate data size
            const expectedSize = dimensions.x * dimensions.y * dimensions.z;
            if (data.length !== expectedSize) {
                log.warn(`Data size mismatch: got ${data.length}, expected ${expectedSize}`);
            }

            const volumeData = new VolumetricData({
                data,
                dimensions,
                bounds,
                url,
                valueRange: options.valueRange || detectedConfig?.valueRange || { min: 0, max: 1 },
                unit: options.unit || detectedConfig?.unit || '',
                description: options.description || detectedConfig?.description || ''
            });

            // Cache result
            if (this.useCache && options.useCache !== false) {
                this.cache.set(cacheKey, volumeData);
            }

            log.timeEnd('load');
            log.info('Volumetric data loaded:', {
                url,
                dimensions: `${dimensions.x}×${dimensions.y}×${dimensions.z}`,
                size: data.length
            });

            eventBus.emit(VolumetricDataEvents.LOAD_COMPLETE, {
                url,
                dimensions,
                dataLength: data.length
            });

            return volumeData;

        } catch (error) {
            log.error('Failed to load volumetric data:', error);
            eventBus.emit(VolumetricDataEvents.LOAD_ERROR, { url, error: error.message });
            throw error;
        }
    }

    /**
     * Load binary .bin file
     * @private
     */
    async _loadBinary(url, options) {
        log.debug('Loading binary file:', url);

        const response = await fetch(url);
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }

        const arrayBuffer = await response.arrayBuffer();

        // Parse header: first 4 bytes = element count (uint32, little-endian)
        const view = new DataView(arrayBuffer);
        const elementCount = view.getUint32(0, true);

        // Rest is Float32Array data
        const data = new Float32Array(arrayBuffer, 4);

        log.debug('Binary parsed:', { headerCount: elementCount, actualCount: data.length });

        return {
            data,
            metadata: {
                elementCount,
                byteLength: arrayBuffer.byteLength
            }
        };
    }

    /**
     * Load JSON file
     * @private
     */
    async _loadJson(url, options) {
        log.debug('Loading JSON file:', url);

        const response = await fetch(url);
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }

        const json = await response.json();

        // Handle different JSON formats
        let data;
        let metadata = {};

        if (Array.isArray(json)) {
            // Simple array of values
            data = new Float32Array(json);
        } else if (json.data && Array.isArray(json.data)) {
            // Object with data array and metadata
            data = new Float32Array(json.data);
            metadata = {
                dimensions: json.dimensions,
                bounds: json.bounds,
                valueRange: json.valueRange,
                unit: json.unit,
                description: json.description
            };
        } else {
            throw new Error('Unsupported JSON format');
        }

        return { data, metadata };
    }

    /**
     * Detect dataset configuration from filename
     * @private
     */
    _detectDataset(url) {
        const filename = url.split('/').pop().replace(/\.(bin|json)$/, '');

        for (const [key, config] of Object.entries(KNOWN_DATASETS)) {
            if (filename.includes(key)) {
                log.debug('Detected known dataset:', key);
                return config;
            }
        }

        return null;
    }

    /**
     * Load from File object (for file picker)
     * @param {File} file - File object
     * @param {Object} [options={}] - Loading options
     * @returns {Promise<VolumetricData>}
     */
    async loadFromFile(file, options = {}) {
        log.time('loadFromFile');
        eventBus.emit(VolumetricDataEvents.LOAD_START, { filename: file.name });

        try {
            const isBinary = file.name.endsWith('.bin');
            const isJson = file.name.endsWith('.json');

            let data, metadata;

            if (isBinary) {
                const arrayBuffer = await file.arrayBuffer();
                const view = new DataView(arrayBuffer);
                const elementCount = view.getUint32(0, true);
                data = new Float32Array(arrayBuffer, 4);
                metadata = { elementCount };
            } else if (isJson) {
                const text = await file.text();
                const json = JSON.parse(text);

                if (Array.isArray(json)) {
                    data = new Float32Array(json);
                    metadata = {};
                } else if (json.data) {
                    data = new Float32Array(json.data);
                    metadata = json;
                } else {
                    throw new Error('Unsupported JSON format');
                }
            } else {
                throw new Error(`Unsupported file format: ${file.name}`);
            }

            // Detect dataset
            const detectedConfig = this._detectDataset(file.name);
            const dimensions = options.dimensions || metadata.dimensions || detectedConfig?.dimensions;
            const bounds = options.bounds || metadata.bounds || detectedConfig?.bounds;

            if (!dimensions) {
                // Try to infer dimensions from data length
                const inferredDims = this._inferDimensions(data.length);
                if (!inferredDims) {
                    throw new Error('Could not determine volume dimensions. Please provide dimensions option.');
                }
                log.warn('Inferred dimensions:', inferredDims);
            }

            const volumeData = new VolumetricData({
                data,
                dimensions: dimensions || this._inferDimensions(data.length),
                bounds,
                url: file.name,
                valueRange: options.valueRange || detectedConfig?.valueRange || { min: 0, max: 1 },
                unit: options.unit || detectedConfig?.unit || '',
                description: options.description || detectedConfig?.description || file.name
            });

            log.timeEnd('loadFromFile');
            log.info('File loaded:', {
                filename: file.name,
                dimensions: volumeData.dimensions,
                size: data.length
            });

            eventBus.emit(VolumetricDataEvents.LOAD_COMPLETE, {
                filename: file.name,
                dimensions: volumeData.dimensions,
                dataLength: data.length
            });

            return volumeData;

        } catch (error) {
            log.error('Failed to load file:', error);
            eventBus.emit(VolumetricDataEvents.LOAD_ERROR, { filename: file.name, error: error.message });
            throw error;
        }
    }

    /**
     * Try to infer dimensions from data length
     * @private
     */
    _inferDimensions(length) {
        // Check known sizes
        const knownSizes = [
            { size: 720 * 360 * 29, dims: { x: 720, y: 360, z: 29 } },  // sat_world
            { size: 256 * 256 * 256, dims: { x: 256, y: 256, z: 256 } }, // spherical 256
            { size: 128 * 128 * 128, dims: { x: 128, y: 128, z: 128 } }, // spherical 128
            { size: 64 * 64 * 29, dims: { x: 64, y: 64, z: 29 } },       // regional
        ];

        for (const known of knownSizes) {
            if (length === known.size) {
                return known.dims;
            }
        }

        // Try to find cubic root
        const cubeRoot = Math.round(Math.pow(length, 1/3));
        if (cubeRoot * cubeRoot * cubeRoot === length) {
            return { x: cubeRoot, y: cubeRoot, z: cubeRoot };
        }

        return null;
    }

    /**
     * Clear cache
     */
    clearCache() {
        this.cache.clear();
        log.debug('Cache cleared');
    }
}

// ============================================================================
// VOLUMETRIC DATA CLASS
// ============================================================================

/**
 * Container for volumetric data with metadata
 */
export class VolumetricData {
    /**
     * @param {Object} options
     * @param {Float32Array} options.data - Volume data
     * @param {Object} options.dimensions - { x, y, z }
     * @param {Object} [options.bounds] - Geographic bounds
     * @param {string} [options.url] - Source URL
     * @param {Object} [options.valueRange] - { min, max }
     * @param {string} [options.unit] - Value unit
     * @param {string} [options.description] - Description
     */
    constructor(options) {
        this.data = options.data;
        this.dimensions = options.dimensions;
        this.bounds = options.bounds || {
            lon: [-180, 180],
            lat: [-90, 90],
            depth: [0, 1000]
        };
        this.url = options.url || '';
        this.valueRange = options.valueRange || { min: 0, max: 1 };
        this.unit = options.unit || '';
        this.description = options.description || '';
    }

    /**
     * Get voxel value at index
     * @param {number} x
     * @param {number} y
     * @param {number} z
     * @returns {number}
     */
    getValue(x, y, z) {
        const index = x + y * this.dimensions.x + z * this.dimensions.x * this.dimensions.y;
        return this.data[index];
    }

    /**
     * Set voxel value at index
     * @param {number} x
     * @param {number} y
     * @param {number} z
     * @param {number} value
     */
    setValue(x, y, z, value) {
        const index = x + y * this.dimensions.x + z * this.dimensions.x * this.dimensions.y;
        this.data[index] = value;
    }

    /**
     * Get value at normalized coordinates (0-1)
     * @param {number} nx - Normalized x (0-1)
     * @param {number} ny - Normalized y (0-1)
     * @param {number} nz - Normalized z (0-1)
     * @returns {number}
     */
    getValueNormalized(nx, ny, nz) {
        const x = Math.floor(nx * (this.dimensions.x - 1));
        const y = Math.floor(ny * (this.dimensions.y - 1));
        const z = Math.floor(nz * (this.dimensions.z - 1));
        return this.getValue(x, y, z);
    }

    /**
     * Extract a sub-region of the volume
     * @param {Object} region - { x: [min, max], y: [min, max], z: [min, max] }
     * @returns {VolumetricData}
     */
    extractRegion(region) {
        const newDims = {
            x: region.x[1] - region.x[0],
            y: region.y[1] - region.y[0],
            z: region.z[1] - region.z[0]
        };

        const newData = new Float32Array(newDims.x * newDims.y * newDims.z);
        let i = 0;

        for (let z = region.z[0]; z < region.z[1]; z++) {
            for (let y = region.y[0]; y < region.y[1]; y++) {
                for (let x = region.x[0]; x < region.x[1]; x++) {
                    newData[i++] = this.getValue(x, y, z);
                }
            }
        }

        return new VolumetricData({
            data: newData,
            dimensions: newDims,
            bounds: this.bounds, // TODO: Calculate new bounds
            valueRange: this.valueRange,
            unit: this.unit,
            description: `${this.description} (region)`
        });
    }

    /**
     * Get statistics
     * @returns {Object}
     */
    getStatistics() {
        let min = Infinity;
        let max = -Infinity;
        let sum = 0;
        let nonZeroCount = 0;

        for (let i = 0; i < this.data.length; i++) {
            const v = this.data[i];
            if (v < min) min = v;
            if (v > max) max = v;
            sum += v;
            if (v !== 0) nonZeroCount++;
        }

        return {
            min,
            max,
            mean: sum / this.data.length,
            nonZeroCount,
            totalVoxels: this.data.length
        };
    }

    /**
     * Get info object
     * @returns {Object}
     */
    getInfo() {
        return {
            dimensions: { ...this.dimensions },
            bounds: { ...this.bounds },
            valueRange: { ...this.valueRange },
            unit: this.unit,
            description: this.description,
            dataLength: this.data.length,
            bytesPerElement: this.data.BYTES_PER_ELEMENT,
            totalBytes: this.data.byteLength
        };
    }
}

export default VolumetricDataLoader;
