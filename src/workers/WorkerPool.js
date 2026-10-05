/**
 * WorkerPool.js - Thread pool for parallel worker operations
 *
 * Provides Promise-based API for distributing work across multiple Web Workers
 * with round-robin load balancing.
 */

import { createLogger } from '../utils/Logger.js';
import { MAX_WORKERS, workerCount } from '../utils/EngineConfig.js';

const log = createLogger('WorkerPool');

/**
 * WorkerPool class - manages a pool of Web Workers for parallel processing
 */
export class WorkerPool {
    /**
     * Create a new WorkerPool
     * @param {string} scriptURL - URL to the worker script
     * @param {number} [size] - Number of workers (defaults to hardware concurrency, max 16)
     */
    constructor(scriptURL, size = null) {
        this.scriptURL = scriptURL;
        this.size = size || workerCount();
        this.workers = [];
        this.callbacks = new Map();
        this.next = 0;
        this.messageId = 0;
        this.isDisposed = false;

        this._initWorkers();
        log.info(`WorkerPool created with ${this.size} workers for ${scriptURL}`);
    }

    /**
     * Initialize worker pool
     * @private
     */
    _initWorkers() {
        this._workerPending = [];
        this._workerDead = [];
        for (let i = 0; i < this.size; i++) {
            const worker = new Worker(this.scriptURL, { type: 'module' });
            const pending = new Set();
            this._workerPending.push(pending);
            this._workerDead.push(false);

            worker.onmessage = (ev) => {
                const { id, data, error } = ev.data;
                pending.delete(id);
                const handler = this.callbacks.get(id);

                if (handler) {
                    if (error) {
                        handler.reject(new Error(error));
                    } else {
                        handler.resolve(data);
                    }
                    this.callbacks.delete(id);
                }
            };

            worker.onerror = (err) => {
                log.error(`Worker ${i} terminal error: ${err.message}`, err);
                // onerror on a well-guarded worker (outer try/catch + per-tile)
                // signals an unrecoverable failure (script load, WASM init).
                // Mark dead so round-robin skips this worker.
                this._workerDead[i] = true;
                for (const id of pending) {
                    const handler = this.callbacks.get(id);
                    if (handler) {
                        handler.reject(new Error(`Worker ${i} failed: ${err.message}`));
                        this.callbacks.delete(id);
                    }
                }
                pending.clear();
            };

            this.workers.push(worker);
        }
    }

    /**
     * Post a message to the next available worker
     * @param {any} data - Data to send to worker
     * @param {Transferable[]} [transfers=[]] - Transferable objects
     * @returns {Promise<any>} Promise resolving to worker response
     */
    post(data, transfers = []) {
        if (this.isDisposed) {
            return Promise.reject(new Error('WorkerPool has been disposed'));
        }

        return new Promise((resolve, reject) => {
            const id = this.messageId++;

            // Skip dead workers in round-robin
            let workerIdx = -1;
            for (let attempt = 0; attempt < this.size; attempt++) {
                const idx = (this.next + attempt) % this.size;
                if (!this._workerDead[idx]) { workerIdx = idx; break; }
            }
            if (workerIdx < 0) {
                reject(new Error('All workers have failed'));
                return;
            }
            const worker = this.workers[workerIdx];
            this.next = (workerIdx + 1) % this.size;

            this.callbacks.set(id, { resolve, reject });
            this._workerPending[workerIdx].add(id);

            try {
                worker.postMessage({ id, data }, transfers);
            } catch (postError) {
                log.error(`Error posting message ${id}:`, postError);
                this._workerPending[workerIdx].delete(id);
                this.callbacks.delete(id);
                reject(postError);
            }
        });
    }

    /**
     * Post a batch of work items to be distributed across workers
     * @param {Array<{data: any, transfers?: Transferable[]}>} items - Work items
     * @returns {Promise<any[]>} Promise resolving to array of results
     */
    postBatch(items) {
        return Promise.all(items.map(item => this.post(item.data, item.transfers || [])));
    }

    /**
     * Get the number of pending operations
     * @returns {number}
     */
    getPendingCount() {
        return this.callbacks.size;
    }

    /**
     * Get pool status
     * @returns {Object}
     */
    getStatus() {
        return {
            size: this.size,
            pending: this.callbacks.size,
            isDisposed: this.isDisposed
        };
    }

    /**
     * Terminate all workers and clean up
     */
    dispose() {
        if (this.isDisposed) return;

        // Reject all pending callbacks
        for (const [id, handler] of this.callbacks) {
            handler.reject(new Error('WorkerPool disposed'));
        }
        this.callbacks.clear();

        // Terminate all workers
        for (const worker of this.workers) {
            worker.terminate();
        }
        this.workers = [];
        this.isDisposed = true;

        log.info('WorkerPool disposed');
    }
}

/**
 * Create a worker pool with automatic hardware detection
 * @param {string} scriptURL - URL to the worker script
 * @param {Object} [options] - Configuration options
 * @param {number} [options.minWorkers=2] - Minimum number of workers
 * @param {number} [options.maxWorkers=16] - Maximum number of workers
 * @returns {WorkerPool}
 */
export function createWorkerPool(scriptURL, options = {}) {
    const minWorkers = options.minWorkers || 2;
    const maxWorkers = options.maxWorkers || MAX_WORKERS;
    const hardwareCores = navigator.hardwareConcurrency || 4;
    const size = Math.min(maxWorkers, Math.max(minWorkers, hardwareCores));

    return new WorkerPool(scriptURL, size);
}

export default WorkerPool;
