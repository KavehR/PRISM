/**
 * @module DataLoader
 * @description Abstract base class for all data loaders in PRISM
 *
 * Provides common interface and utilities for loading data from various sources:
 * - ERDDAP servers (NOAA, EMODNET)
 * - KEGG REST API
 * - NCBI E-utilities
 * - Local files (NetCDF, CSV, JSON)
 * - Tile servers (DEM streaming)
 *
 * @maintainer AI-optimized - Key concepts:
 *   - Abstract class: Subclasses must implement load() method
 *   - Event integration: Emits loading progress/completion events
 *   - Caching: Optional client-side caching support
 *   - Error handling: Consistent error reporting pattern
 *
 * @example
 * // Extend DataLoader for a specific data source
 * import { DataLoader } from './DataLoader.js';
 *
 * class CSVLoader extends DataLoader {
 *     constructor(options) {
 *         super('csv', options);
 *     }
 *
 *     async load(url, params) {
 *         this.emitProgress(0, 'Starting CSV load...');
 *         const response = await fetch(url);
 *         const text = await response.text();
 *         this.emitProgress(50, 'Parsing CSV...');
 *         const data = this.parseCSV(text);
 *         this.emitProgress(100, 'Complete');
 *         return data;
 *     }
 * }
 *
 * @license MIT
 */

import { eventBus } from '../../utils/EventBus.js';

// ============================================================================
// LOADER STATES
// ============================================================================

/**
 * Loader state constants
 * @enum {string}
 */
export const LoaderState = {
    IDLE: 'idle',
    LOADING: 'loading',
    PROCESSING: 'processing',
    COMPLETE: 'complete',
    ERROR: 'error',
    CANCELLED: 'cancelled'
};

// ============================================================================
// LOADER EVENTS
// ============================================================================

/**
 * Standard loader event names
 * @enum {string}
 */
export const LoaderEvents = {
    PROGRESS: 'loader:progress',
    COMPLETE: 'loader:complete',
    ERROR: 'loader:error',
    CANCELLED: 'loader:cancelled',
    STATE_CHANGE: 'loader:stateChange'
};

// ============================================================================
// DATA LOADER BASE CLASS
// ============================================================================

/**
 * Abstract base class for data loaders
 * @abstract
 */
export class DataLoader {
    /**
     * Create a DataLoader instance
     * @param {string} type - Loader type identifier (e.g., 'csv', 'netcdf', 'erddap')
     * @param {Object} [options={}] - Configuration options
     * @param {boolean} [options.useCache=true] - Enable client-side caching
     * @param {number} [options.timeout=30000] - Request timeout in ms
     * @param {number} [options.retries=3] - Number of retry attempts
     * @param {number} [options.retryDelay=1000] - Delay between retries in ms
     * @param {Object} [options.headers={}] - Default HTTP headers
     */
    constructor(type, options = {}) {
        if (new.target === DataLoader) {
            throw new Error('DataLoader is abstract and cannot be instantiated directly');
        }

        /**
         * Loader type identifier
         * @type {string}
         */
        this.type = type;

        /**
         * Unique loader instance ID
         * @type {string}
         */
        this.id = `${type}-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

        /**
         * Current loader state
         * @type {LoaderState}
         */
        this.state = LoaderState.IDLE;

        /**
         * Configuration options
         * @type {Object}
         */
        this.options = {
            useCache: true,
            timeout: 30000,
            retries: 3,
            retryDelay: 1000,
            headers: {},
            ...options
        };

        /**
         * Current loading progress (0-100)
         * @type {number}
         */
        this.progress = 0;

        /**
         * Current status message
         * @type {string}
         */
        this.statusMessage = '';

        /**
         * AbortController for cancellation
         * @type {AbortController|null}
         * @private
         */
        this._abortController = null;

        /**
         * Cache storage reference
         * @type {Map}
         * @private
         */
        this._cache = new Map();
    }

    // ========================================================================
    // ABSTRACT METHODS (must be implemented by subclasses)
    // ========================================================================

    /**
     * Load data from source - MUST be implemented by subclasses
     * @abstract
     * @param {string} source - Data source URL or path
     * @param {Object} [params={}] - Loading parameters
     * @returns {Promise<any>} Loaded data
     * @throws {Error} If not implemented by subclass
     */
    async load(source, params = {}) {
        throw new Error(`load() must be implemented by ${this.constructor.name}`);
    }

    /**
     * Validate loaded data - Override in subclasses for specific validation
     * @param {any} data - Data to validate
     * @returns {boolean} True if valid
     */
    validate(data) {
        return data !== null && data !== undefined;
    }

    /**
     * Transform loaded data - Override for post-processing
     * @param {any} data - Raw loaded data
     * @param {Object} [options={}] - Transform options
     * @returns {any} Transformed data
     */
    transform(data, options = {}) {
        return data;
    }

    // ========================================================================
    // PROTECTED METHODS (for use by subclasses)
    // ========================================================================

    /**
     * Emit progress update event
     * @protected
     * @param {number} percent - Progress percentage (0-100)
     * @param {string} [message=''] - Status message
     */
    emitProgress(percent, message = '') {
        this.progress = Math.max(0, Math.min(100, percent));
        this.statusMessage = message;

        eventBus.emit(LoaderEvents.PROGRESS, {
            loaderId: this.id,
            loaderType: this.type,
            progress: this.progress,
            message: this.statusMessage
        });
    }

    /**
     * Set loader state and emit state change event
     * @protected
     * @param {LoaderState} newState - New state
     */
    setState(newState) {
        const oldState = this.state;
        this.state = newState;

        eventBus.emit(LoaderEvents.STATE_CHANGE, {
            loaderId: this.id,
            loaderType: this.type,
            oldState,
            newState
        });
    }

    /**
     * Emit completion event
     * @protected
     * @param {any} data - Loaded data
     * @param {Object} [metadata={}] - Additional metadata
     */
    emitComplete(data, metadata = {}) {
        this.setState(LoaderState.COMPLETE);
        this.emitProgress(100, 'Complete');

        eventBus.emit(LoaderEvents.COMPLETE, {
            loaderId: this.id,
            loaderType: this.type,
            data,
            metadata
        });
    }

    /**
     * Emit error event
     * @protected
     * @param {Error} error - Error object
     * @param {Object} [context={}] - Error context
     */
    emitError(error, context = {}) {
        this.setState(LoaderState.ERROR);

        eventBus.emit(LoaderEvents.ERROR, {
            loaderId: this.id,
            loaderType: this.type,
            error: error.message,
            stack: error.stack,
            context
        });
    }

    /**
     * Fetch with timeout and retry support
     * @protected
     * @param {string} url - URL to fetch
     * @param {Object} [fetchOptions={}] - Fetch options
     * @returns {Promise<Response>} Fetch response
     */
    async fetchWithRetry(url, fetchOptions = {}) {
        const { timeout, retries, retryDelay, headers } = this.options;

        // Create abort controller for this request
        this._abortController = new AbortController();

        const options = {
            ...fetchOptions,
            headers: { ...headers, ...fetchOptions.headers },
            signal: this._abortController.signal
        };

        let lastError;

        for (let attempt = 0; attempt <= retries; attempt++) {
            try {
                // Create timeout promise
                const timeoutPromise = new Promise((_, reject) => {
                    setTimeout(() => reject(new Error(`Request timeout after ${timeout}ms`)), timeout);
                });

                // Race fetch against timeout
                const response = await Promise.race([
                    fetch(url, options),
                    timeoutPromise
                ]);

                if (!response.ok) {
                    throw new Error(`HTTP ${response.status}: ${response.statusText}`);
                }

                return response;

            } catch (error) {
                lastError = error;

                // Don't retry if cancelled
                if (error.name === 'AbortError') {
                    throw error;
                }

                // Retry with delay
                if (attempt < retries) {
                    this.emitProgress(this.progress, `Retry ${attempt + 1}/${retries}...`);
                    await this.delay(retryDelay * (attempt + 1)); // Exponential backoff
                }
            }
        }

        throw lastError;
    }

    /**
     * Delay helper for async operations
     * @protected
     * @param {number} ms - Milliseconds to delay
     * @returns {Promise<void>}
     */
    delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    // ========================================================================
    // PUBLIC METHODS
    // ========================================================================

    /**
     * Cancel current loading operation
     */
    cancel() {
        if (this._abortController) {
            this._abortController.abort();
            this._abortController = null;
        }

        this.setState(LoaderState.CANCELLED);

        eventBus.emit(LoaderEvents.CANCELLED, {
            loaderId: this.id,
            loaderType: this.type
        });
    }

    /**
     * Check if loader is currently loading
     * @returns {boolean}
     */
    isLoading() {
        return this.state === LoaderState.LOADING || this.state === LoaderState.PROCESSING;
    }

    /**
     * Get cached data for a key
     * @param {string} key - Cache key
     * @returns {any|null} Cached data or null
     */
    getCached(key) {
        if (!this.options.useCache) return null;
        return this._cache.get(key) || null;
    }

    /**
     * Store data in cache
     * @param {string} key - Cache key
     * @param {any} data - Data to cache
     */
    setCache(key, data) {
        if (this.options.useCache) {
            this._cache.set(key, data);
        }
    }

    /**
     * Clear the cache
     */
    clearCache() {
        this._cache.clear();
    }

    /**
     * Get loader info
     * @returns {Object} Loader information
     */
    getInfo() {
        return {
            id: this.id,
            type: this.type,
            state: this.state,
            progress: this.progress,
            message: this.statusMessage,
            cacheSize: this._cache.size
        };
    }

    /**
     * Dispose of loader resources
     */
    dispose() {
        this.cancel();
        this.clearCache();
        this._abortController = null;
    }
}

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

/**
 * Create a cache key from URL and params
 * @param {string} url - Source URL
 * @param {Object} params - Request parameters
 * @returns {string} Cache key
 */
export function createCacheKey(url, params = {}) {
    const paramString = Object.keys(params)
        .sort()
        .map(key => `${key}=${JSON.stringify(params[key])}`)
        .join('&');
    return `${url}?${paramString}`;
}

/**
 * Parse content type from response headers
 * @param {Response} response - Fetch response
 * @returns {string} Content type
 */
export function getContentType(response) {
    const contentType = response.headers.get('content-type') || '';
    return contentType.split(';')[0].trim().toLowerCase();
}

export default DataLoader;
