/**
 * MEDSEALoader.js — Lazy-loading manager for CMEMS MEDSEA binary tiles.
 *
 * Loads the metadata JSON produced by tools/medsea_convert.py, fetches
 * year .bin files ON DEMAND (not all 1.4 GB upfront), normalises frames
 * to [0,1], and caches them in a sparse array.
 *
 * The timeline adapter calls `getFrame(idx)` which returns immediately
 * if cached or triggers a background fetch for the year file.
 *
 * @license MIT
 */

import { createLogger } from '../../utils/Logger.js';
import { NETWORK } from '../../utils/EngineConfig.js';

const log = createLogger('MEDSEALoader');

/** Max concurrent Range requests to avoid ERR_INSUFFICIENT_RESOURCES. */
const MAX_CONCURRENT = NETWORK.medseaRanges.concurrency;

/**
 * Load the MEDSEA metadata JSON.
 * @param {string} jsonPath
 * @returns {Promise<Object>}
 */
export async function loadMEDSEAMetadata(jsonPath) {
    const res = await fetch(jsonPath);
    if (!res.ok) throw new Error(`MEDSEALoader: ${jsonPath} HTTP ${res.status}`);
    return res.json();
}

/**
 * Manages lazy frame loading + normalisation + caching.
 */
export class MEDSEAFrameCache {
    constructor(basePath, meta) {
        this.basePath = basePath;
        this.meta = meta;
        this.totalFrames = meta.totalFrames;

        const { valueRange, fillValue, bytesPerFrame, grid } = meta;
        this._vMin = valueRange.min;
        this._vRange = valueRange.max - valueRange.min;
        this._fill = fillValue ?? -999;
        this._cellsPerFrame = bytesPerFrame / 4;
        this._nx = grid.nx;
        this._ny = grid.ny;
        this._nz = grid.nz;

        // Sparse frame cache: index → normalised Float32Array
        this._frames = new Array(this.totalFrames);
        // Year file fetch promises (dedup concurrent requests)
        this._yearLoading = new Map();
        // Track which year files are fully loaded
        this._yearLoaded = new Set();
        // Single-frame fetch dedup: index → Promise
        this._frameLoading = new Map();
        // Failed frame indices (don't retry endlessly)
        this._frameFailed = new Set();
        // Concurrency semaphore for Range requests
        this._inflight = 0;
        this._queue = [];
    }

    /** True when frame idx is ready in cache. */
    has(idx) {
        return idx >= 0 && idx < this.totalFrames && this._frames[idx] != null;
    }

    /** Get a cached frame (null if not loaded yet). */
    getFrame(idx) {
        return this._frames[idx] || null;
    }

    /**
     * Ensure frame idx is loaded. Returns immediately if cached.
     * For the first request, uses an HTTP Range fetch for just that
     * single frame (~3 MB) instead of the full year file (which can
     * be >1 GB for daily data). Subsequent frames from the same year
     * trigger a full year-file fetch in the background.
     * @returns {Promise<Float32Array>}
     */
    async ensureFrame(idx) {
        if (this._frames[idx]) return this._frames[idx];
        if (this._frameFailed.has(idx)) return null;
        const frameMeta = this.meta.frames[idx];
        if (!frameMeta) throw new Error(`MEDSEAFrameCache: invalid frame index ${idx}`);

        // If the year file is already loaded, frame should be cached
        if (this._yearLoaded.has(frameMeta.binFile)) return this._frames[idx];

        // If the year file is small enough (≤ 16 frames ≈ 48 MB), load
        // the whole file. Otherwise Range-fetch just this one frame.
        const yf = this.meta.yearFiles.find((y) => y.file === frameMeta.binFile);
        if (yf && yf.frameCount <= 16) {
            await this._loadYearFile(frameMeta.binFile);
        } else {
            await this._loadSingleFrame(idx);
        }
        return this._frames[idx];
    }

    /**
     * Fetch a single frame via HTTP Range request (~3 MB).
     * Deduplicates concurrent requests for the same frame and
     * respects the MAX_CONCURRENT concurrency limit.
     * @private
     */
    async _loadSingleFrame(idx) {
        if (this._frames[idx]) return;
        if (this._frameFailed.has(idx)) return;
        // Dedup: return existing promise if already in flight
        if (this._frameLoading.has(idx)) return this._frameLoading.get(idx);

        const promise = this._enqueue(async () => {
            if (this._frames[idx]) return; // check again after waiting in queue
            const frameMeta = this.meta.frames[idx];
            const url = this.basePath + '/' + frameMeta.binFile;
            const byteStart = frameMeta.frameInFile * this.meta.bytesPerFrame;
            const byteEnd = byteStart + this.meta.bytesPerFrame - 1;

            const res = await fetch(url, {
                headers: { Range: `bytes=${byteStart}-${byteEnd}` },
            });
            if (!res.ok && res.status !== 206) {
                throw new Error(`MEDSEALoader: ${url} Range fetch HTTP ${res.status}`);
            }
            const buf = await res.arrayBuffer();
            this._frames[idx] = this._normalise(new Float32Array(buf));
        });

        this._frameLoading.set(idx, promise);
        try {
            await promise;
        } catch (err) {
            this._frameFailed.add(idx);
            log.warn(`Frame ${idx} failed:`, err.message);
        } finally {
            this._frameLoading.delete(idx);
        }
    }

    /**
     * Concurrency-limited task runner. Queues the task if MAX_CONCURRENT
     * requests are already in flight.
     * @private
     */
    _enqueue(task) {
        return new Promise((resolve, reject) => {
            const run = async () => {
                this._inflight++;
                try {
                    await task();
                    resolve();
                } catch (err) {
                    reject(err);
                } finally {
                    this._inflight--;
                    this._drain();
                }
            };
            if (this._inflight < MAX_CONCURRENT) {
                run();
            } else {
                this._queue.push(run);
            }
        });
    }

    /** @private */
    _drain() {
        while (this._queue.length > 0 && this._inflight < MAX_CONCURRENT) {
            const next = this._queue.shift();
            next();
        }
    }

    /**
     * Load a single year's .bin file, normalise its frames, cache them.
     * Deduplicates concurrent requests for the same file.
     */
    async _loadYearFile(binFile) {
        if (this._yearLoaded.has(binFile)) return;
        if (this._yearLoading.has(binFile)) return this._yearLoading.get(binFile);

        const promise = (async () => {
            const url = this.basePath + '/' + binFile;
            log.info(`Fetching ${binFile}...`);
            const res = await fetch(url);
            if (!res.ok) throw new Error(`MEDSEALoader: ${url} HTTP ${res.status}`);
            const buf = await res.arrayBuffer();
            const raw = new Float32Array(buf);

            // Find which frames belong to this file
            const yf = this.meta.yearFiles.find((y) => y.file === binFile);
            if (!yf) return;

            for (let f = 0; f < yf.frameCount; f++) {
                const offset = f * this._cellsPerFrame;
                const frameRaw = raw.subarray(offset, offset + this._cellsPerFrame);
                this._frames[yf.startIndex + f] = this._normalise(frameRaw);
            }

            this._yearLoaded.add(binFile);
            this._yearLoading.delete(binFile);
            log.info(`${binFile} cached (${yf.frameCount} frames)`);
        })();

        this._yearLoading.set(binFile, promise);
        return promise;
    }

    /**
     * Prefetch frames around a frame index (current ± window).
     * For small year files (≤ 16 frames), loads the whole file.
     * For large year files (daily data), Range-fetches individual frames.
     * Non-blocking — fires fetches and returns immediately.
     * Respects concurrency limit via _enqueue.
     */
    prefetch(idx, windowFrames = 24) {
        for (let d = -windowFrames; d <= windowFrames; d++) {
            const fi = idx + d;
            if (fi < 0 || fi >= this.totalFrames || this._frames[fi]) continue;
            if (this._frameFailed.has(fi) || this._frameLoading.has(fi)) continue;
            const fm = this.meta.frames[fi];
            if (!fm) continue;

            const yf = this.meta.yearFiles.find((y) => y.file === fm.binFile);
            if (yf && yf.frameCount <= 16 && !this._yearLoaded.has(yf.file)) {
                // Small file — load whole year
                this._loadYearFile(yf.file).catch(() => {});
            } else if (!this._frames[fi]) {
                // Large file — Range-fetch single frame (concurrency-limited)
                this._loadSingleFrame(fi).catch(() => {});
            }
        }
    }

    /** @private */
    _normalise(raw) {
        const n = raw.length;
        const norm = new Float32Array(n);
        const fill = this._fill;
        const vMin = this._vMin;
        const vRange = this._vRange;
        // Map valid data to [EPSILON, 1.0], fill to 0.0.
        // The gap lets the shader's rangeMin threshold (0.01) cleanly
        // separate no-data from the coldest valid temperature.
        const EPS = 0.02;
        for (let i = 0; i < n; i++) {
            const v = raw[i];
            norm[i] = v <= fill + 1 ? 0.0 : EPS + (1.0 - EPS) * (vRange > 0 ? (v - vMin) / vRange : 0.5);
        }
        // Flip Y axis: xarray outputs south→north, renderer expects north→south
        const nx = this._nx, ny = this._ny, nz = this._nz;
        const halfY = ny >> 1;
        for (let z = 0; z < nz; z++) {
            for (let y = 0; y < halfY; y++) {
                const y2 = ny - 1 - y;
                const r1 = z * ny * nx + y * nx;
                const r2 = z * ny * nx + y2 * nx;
                for (let x = 0; x < nx; x++) {
                    const tmp = norm[r1 + x];
                    norm[r1 + x] = norm[r2 + x];
                    norm[r2 + x] = tmp;
                }
            }
        }
        return norm;
    }
}
