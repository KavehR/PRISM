/**
 * ERDDAPResponseCache.js — IndexedDB-backed LRU cache for griddap responses.
 *
 * Keyed by the canonical (post-bracket-encoded) URL a griddap fetch emits.
 * Values are raw ArrayBuffers of the JSON response body — small enough to
 * stash (~100 KB per typical NCOM Cyprus frame) and cheap to rehydrate via
 * `new Response(buf)` when the cache hits.
 *
 * Eviction: LRU-on-write, capped at `MAX_CACHE_BYTES` (200 MB default).
 * Each `put()` checks total size and evicts oldest-by-`fetchedAt` until the
 * new payload fits. On a cache miss the caller hits the network; on a hit
 * we replay the stored body — no round-trip.
 *
 * Replaces the S8.1 hand-recorded fixture infrastructure for development:
 * stream once over live NCEI, the cache survives page reloads, and every
 * subsequent identical stream is instant.
 *
 * Module-level singleton — shared across all ERDDAPStreamLoader instances
 * so parallel frame requests in `runWithConcurrency` benefit from one
 * another's writes.
 *
 * @license MIT
 */

import { createLogger } from '../../utils/Logger.js';
import { CACHE_CAPS } from '../../utils/EngineConfig.js';

const log = createLogger('ERDDAPResponseCache');

const DB_NAME = 'prism-erddap-cache';
const DB_VERSION = 1;
const STORE_NAME = 'responses';
const MAX_CACHE_BYTES = CACHE_CAPS.erddapResponseBytes;

/**
 * Singleton cache. Opens the IndexedDB on first use; silently degrades to a
 * no-op if IndexedDB is unavailable (e.g. private-mode Firefox).
 */
class ERDDAPResponseCache {
    constructor() {
        this._db = null;
        this._openPromise = null;
        this._unavailable = false;
    }

    /**
     * Open (or reuse) the IndexedDB connection. Returns null if the browser
     * doesn't support IndexedDB or the handshake failed — callers treat that
     * as "cache disabled, hit the network".
     * @private
     */
    _open() {
        if (this._db) return Promise.resolve(this._db);
        if (this._unavailable) return Promise.resolve(null);
        if (this._openPromise) return this._openPromise;

        if (typeof indexedDB === 'undefined') {
            log.warn('IndexedDB unavailable — cache disabled');
            this._unavailable = true;
            return Promise.resolve(null);
        }

        this._openPromise = new Promise((resolve) => {
            const req = indexedDB.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(STORE_NAME)) {
                    const store = db.createObjectStore(STORE_NAME, { keyPath: 'url' });
                    store.createIndex('fetchedAt', 'fetchedAt');
                }
            };
            req.onsuccess = () => {
                this._db = req.result;
                resolve(this._db);
            };
            req.onerror = () => {
                log.warn('IndexedDB open failed — cache disabled', req.error);
                this._unavailable = true;
                resolve(null);
            };
            req.onblocked = () => {
                log.warn('IndexedDB open blocked — cache disabled');
                this._unavailable = true;
                resolve(null);
            };
        });
        return this._openPromise;
    }

    /**
     * Fetch a cached body by URL. Returns `null` on miss.
     * @param {string} url
     * @returns {Promise<ArrayBuffer | null>}
     */
    async get(url) {
        const db = await this._open();
        if (!db) return null;
        return new Promise((resolve) => {
            const tx = db.transaction(STORE_NAME, 'readonly');
            const req = tx.objectStore(STORE_NAME).get(url);
            req.onsuccess = () => {
                const row = req.result;
                if (!row) return resolve(null);
                // Touch fetchedAt so the LRU sees this as recently-used. Best-effort.
                this._touch(url).catch(() => {});
                resolve(row.body || null);
            };
            req.onerror = () => resolve(null);
        });
    }

    /**
     * Store a body by URL. Oldest entries are evicted until the total stored
     * byte-count is ≤ MAX_CACHE_BYTES. Best-effort — failures are swallowed
     * (the caller already has the body in memory, so a cache miss is merely
     * a lost opportunity, not a correctness issue).
     * @param {string} url
     * @param {ArrayBuffer} body
     * @returns {Promise<void>}
     */
    async put(url, body) {
        const db = await this._open();
        if (!db || !(body instanceof ArrayBuffer)) return;
        const byteLength = body.byteLength;
        if (byteLength <= 0) return;

        try {
            await this._evictUntilFits(byteLength);
            await new Promise((resolve, reject) => {
                const tx = db.transaction(STORE_NAME, 'readwrite');
                const row = { url, body, byteLength, fetchedAt: Date.now() };
                const req = tx.objectStore(STORE_NAME).put(row);
                req.onsuccess = () => resolve();
                req.onerror = () => reject(req.error);
            });
        } catch (err) {
            log.warn('Cache put failed — continuing without caching', err);
        }
    }

    /**
     * Refresh the fetchedAt timestamp on an existing entry so LRU eviction
     * tracks actual usage, not just write recency.
     * @private
     */
    async _touch(url) {
        const db = await this._open();
        if (!db) return;
        return new Promise((resolve) => {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            const store = tx.objectStore(STORE_NAME);
            const getReq = store.get(url);
            getReq.onsuccess = () => {
                const row = getReq.result;
                if (!row) return resolve();
                row.fetchedAt = Date.now();
                const putReq = store.put(row);
                putReq.onsuccess = () => resolve();
                putReq.onerror = () => resolve();
            };
            getReq.onerror = () => resolve();
        });
    }

    /**
     * Evict oldest entries until the total stored bytes plus `incoming`
     * fit under MAX_CACHE_BYTES.
     * @private
     */
    async _evictUntilFits(incoming) {
        const db = await this._open();
        if (!db) return;
        const rows = await this._listAllOldestFirst();
        let total = rows.reduce((sum, r) => sum + (r.byteLength || 0), 0);
        if (total + incoming <= MAX_CACHE_BYTES) return;

        for (const row of rows) {
            if (total + incoming <= MAX_CACHE_BYTES) break;
            await new Promise((resolve) => {
                const tx = db.transaction(STORE_NAME, 'readwrite');
                const req = tx.objectStore(STORE_NAME).delete(row.url);
                req.onsuccess = () => resolve();
                req.onerror = () => resolve();
            });
            total -= row.byteLength || 0;
        }
    }

    /**
     * Snapshot of all cache metadata (url + byteLength + fetchedAt), ordered
     * oldest-first. Used by the LRU eviction path.
     * @private
     */
    _listAllOldestFirst() {
        return this._open().then(
            (db) =>
                new Promise((resolve) => {
                    if (!db) return resolve([]);
                    const tx = db.transaction(STORE_NAME, 'readonly');
                    const idx = tx.objectStore(STORE_NAME).index('fetchedAt');
                    const rows = [];
                    const req = idx.openCursor(null, 'next');
                    req.onsuccess = (ev) => {
                        const cur = ev.target.result;
                        if (cur) {
                            rows.push({
                                url: cur.value.url,
                                byteLength: cur.value.byteLength,
                                fetchedAt: cur.value.fetchedAt,
                            });
                            cur.continue();
                        } else {
                            resolve(rows);
                        }
                    };
                    req.onerror = () => resolve([]);
                }),
        );
    }

    /**
     * Drop every cached response — exposed so the Examples menu can add a
     * "Clear remote data cache" entry if we ever want one.
     * @returns {Promise<void>}
     */
    async clear() {
        const db = await this._open();
        if (!db) return;
        return new Promise((resolve) => {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            const req = tx.objectStore(STORE_NAME).clear();
            req.onsuccess = () => resolve();
            req.onerror = () => resolve();
        });
    }
}

export const erddapResponseCache = new ERDDAPResponseCache();
export { MAX_CACHE_BYTES };
