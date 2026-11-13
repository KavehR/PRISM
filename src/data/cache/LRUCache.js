/**
 * LRUCache.js - Least Recently Used cache implementation
 *
 * Provides efficient caching with automatic eviction of least recently used items
 * when capacity is exceeded.
 */

import { createLogger } from '../../utils/Logger.js';

const log = createLogger('LRUCache');

/**
 * LRUCache class - Least Recently Used cache with configurable capacity
 */
export class LRUCache {
    /**
     * Create a new LRUCache
     * @param {number} [maxSize=1000] - Maximum number of items to cache
     * @param {Object} [options] - Configuration options
     * @param {Function} [options.onEvict] - Callback when item is evicted (key, value)
     * @param {Function} [options.sizeOf] - Function to calculate item size (default: 1 per item)
     */
    constructor(maxSize = 1000, options = {}) {
        this.maxSize = maxSize;
        this.onEvict = options.onEvict || null;
        this.sizeOf = options.sizeOf || (() => 1);

        // Use Map for O(1) insertion order tracking (ES6+ maintains insertion order)
        this.cache = new Map();
        this.currentSize = 0;

        // Changes whenever an entry is added, replaced or removed: readers
        // that remember entries (DEMTileRenderer's height reads) start over
        this.version = 0;

        // Statistics
        this.hits = 0;
        this.misses = 0;
        this.evictions = 0;

        log.info(`LRUCache created with max size: ${maxSize}`);
    }

    /**
     * Get an item from the cache
     * @param {string} key - Cache key
     * @returns {any|undefined} Cached value or undefined
     */
    get(key) {
        if (!this.cache.has(key)) {
            this.misses++;
            return undefined;
        }

        // Move to end (most recently used)
        const value = this.cache.get(key);
        this.cache.delete(key);
        this.cache.set(key, value);
        this.hits++;

        return value;
    }

    /**
     * An item without marking it recently used (nor counting a hit or miss)
     * @param {string} key - Cache key
     * @returns {any|undefined} Cached value or undefined
     */
    peek(key) {
        return this.cache.get(key);
    }

    /**
     * Set an item in the cache
     * @param {string} key - Cache key
     * @param {any} value - Value to cache
     * @returns {LRUCache} Returns this for chaining
     */
    set(key, value) {
        const itemSize = this.sizeOf(value);

        // If item already exists, update it
        if (this.cache.has(key)) {
            const oldValue = this.cache.get(key);
            const oldSize = this.sizeOf(oldValue);
            this.currentSize -= oldSize;
            this.cache.delete(key);
        }

        // Evict items if necessary
        while (this.currentSize + itemSize > this.maxSize && this.cache.size > 0) {
            this._evictOldest();
        }

        // Add new item
        this.cache.set(key, value);
        this.currentSize += itemSize;
        this.version++;

        return this;
    }

    /**
     * Check if key exists in cache
     * @param {string} key - Cache key
     * @returns {boolean}
     */
    has(key) {
        return this.cache.has(key);
    }

    /**
     * Delete an item from the cache
     * @param {string} key - Cache key
     * @returns {boolean} True if item was deleted
     */
    delete(key) {
        if (!this.cache.has(key)) {
            return false;
        }

        const value = this.cache.get(key);
        const itemSize = this.sizeOf(value);
        this.currentSize -= itemSize;
        this.cache.delete(key);
        this.version++;

        return true;
    }

    /**
     * Clear all items from the cache
     */
    clear() {
        if (this.onEvict) {
            for (const [key, value] of this.cache) {
                this.onEvict(key, value);
            }
        }
        this.cache.clear();
        this.currentSize = 0;
        this.version++;
        log.info('LRUCache cleared');
    }

    /**
     * Get cache size (number of items)
     * @returns {number}
     */
    get size() {
        return this.cache.size;
    }

    /**
     * Get all keys in the cache (most recent last)
     * @returns {string[]}
     */
    keys() {
        return Array.from(this.cache.keys());
    }

    /**
     * Get all values in the cache (most recent last)
     * @returns {any[]}
     */
    values() {
        return Array.from(this.cache.values());
    }

    /**
     * Get all entries in the cache (most recent last)
     * @returns {Array<[string, any]>}
     */
    entries() {
        return Array.from(this.cache.entries());
    }

    /**
     * Execute callback for each item
     * @param {Function} callback - (value, key, cache) => void
     */
    forEach(callback) {
        this.cache.forEach((value, key) => callback(value, key, this));
    }

    /**
     * Get cache statistics
     * @returns {Object}
     */
    getStats() {
        const total = this.hits + this.misses;
        return {
            size: this.cache.size,
            currentSize: this.currentSize,
            maxSize: this.maxSize,
            hits: this.hits,
            misses: this.misses,
            hitRate: total > 0 ? (this.hits / total) : 0,
            evictions: this.evictions
        };
    }

    /**
     * Reset statistics
     */
    resetStats() {
        this.hits = 0;
        this.misses = 0;
        this.evictions = 0;
    }

    /**
     * Evict the oldest (least recently used) item
     * @private
     */
    _evictOldest() {
        // First item in Map is the oldest (least recently used)
        const oldestKey = this.cache.keys().next().value;

        if (oldestKey !== undefined) {
            const value = this.cache.get(oldestKey);
            const itemSize = this.sizeOf(value);

            this.cache.delete(oldestKey);
            this.currentSize -= itemSize;
            this.evictions++;
            this.version++;

            if (this.onEvict) {
                this.onEvict(oldestKey, value);
            }
        }
    }

    /**
     * Peek at a value without updating its position
     * @param {string} key - Cache key
     * @returns {any|undefined}
     */
    peek(key) {
        return this.cache.get(key);
    }

    /**
     * Update max size and evict if necessary
     * @param {number} newMaxSize - New maximum size
     */
    setMaxSize(newMaxSize) {
        this.maxSize = newMaxSize;
        while (this.currentSize > this.maxSize && this.cache.size > 0) {
            this._evictOldest();
        }
    }
}

/**
 * Create a tile cache with appropriate size calculations
 * @param {number} [maxTiles=1000] - Maximum number of tiles
 * @param {Function} [onEvict] - Eviction callback
 * @returns {LRUCache}
 */
export function createTileCache(maxTiles = 1000, onEvict = null) {
    return new LRUCache(maxTiles, {
        onEvict: onEvict || ((key, value) => {
            // Dispose of GPU resources if present
            if (value && typeof value.dispose === 'function') {
                value.dispose();
            }
        })
    });
}

export default LRUCache;
