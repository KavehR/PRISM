/**
 * @module EngineConfig
 * @description Engine budgets: values shared across modules or tied to the
 * device or the deployment — network etiquette per protocol, response and
 * cache caps, memory and texture caps, worker count, playback duration and
 * feature caps. Shader-coupled constants stay next to their shaders; the
 * bathymetric flight and the VR bridge keep their own tuning.
 */

/** Request etiquette per protocol. */
export const NETWORK = Object.freeze({
    // ~1 req/s to be courteous to public ERDDAP servers; exponential
    // backoff 2 s, 4 s, 8 s, 16 s, 32 s.
    erddap: Object.freeze({ requestDelayMs: 1100, maxRetries: 5, backoffBaseMs: 2000 }),
    opendap: Object.freeze({ requestDelayMs: 800, maxRetries: 4, backoffBaseMs: 2000 }),
    // WMS GetMap tiles: parallel fetches, per-tile Image load timeout,
    // retry backoff (base / max) and backoff exponent cap (no permanent
    // exclusion of a tile).
    wmsTiles: Object.freeze({
        concurrency: 4,
        loadTimeoutMs: 15000,
        retryBaseMs: 2000,
        retryMaxMs: 30000,
        maxFailures: 5,
    }),
    // Parallel Range requests of the MEDSEA frame cache, kept low to avoid
    // the browser's ERR_INSUFFICIENT_RESOURCES.
    medseaRanges: Object.freeze({ concurrency: 4 }),
});

/**
 * Single-request size ceiling of the ERDDAP and OPeNDAP stream loaders
 * (estimated binary size). A whole-volume fetch larger than this is refused
 * before the GET; 20 MB balances server compute and HTTP efficiency (NCEI
 * etiquette, 10–50 MB range).
 */
export const MAX_RESPONSE_BYTES = 20 * 1024 * 1024;

/**
 * Time frames of one stream or local import, at most: more time steps are
 * subsampled evenly (keeps the frames' memory and ingest cost manageable).
 */
export const MAX_TIME_FRAMES = 32;

/**
 * A frame of a local import (NetCDF) at most, as Float32 texels: the import
 * reads every Nth value until a frame fits. Starts at the stream ceiling
 * (Kaveh 2026-10-22); raised when it feels tight.
 */
export const IMPORT_FRAME_BYTES = MAX_RESPONSE_BYTES;

/** Cache caps. */
export const CACHE_CAPS = Object.freeze({
    erddapResponseBytes: 200 * 1024 * 1024, // IndexedDB response cache
    wmsTiles: 1024, // WMS tiles, about 4 full zoom levels
});

/** Memory and texture caps. */
export const MEMORY_CAPS = Object.freeze({
    // DEM texture / plane side, and the MAX_TEXTURE_SIZE fallback until the
    // GL context is known. Larger mosaics cascade into out-of-memory.
    demTexturePx: 4096,
    // DEM tile cache: share of navigator.deviceMemory (GB, 4 when unknown),
    // clamped to [minTiles, maxTiles].
    // maxTiles 6500 (Kaveh 2026-11-19, "Bigger caches"): an L7 window of the globe's patch and its coarser levels
    // (~5,800 tiles, 1.6 GB) without fetching them again; smaller devices take their share and smaller windows
    demTileCache: Object.freeze({ deviceMemoryShare: 0.25, defaultDeviceMemoryGB: 4, minTiles: 200, maxTiles: 6500 }),
    // Largest single GL resource of the GPU tile atlas. Measured on
    // ANGLE/D3D11 + RTX 5080: 512x512x1057 (1057 MB) succeeds, 512x512x1321
    // (1321 MB) returns INVALID_OPERATION. Held slightly under that.
    atlasResourceBytes: 1000 * 1024 * 1024,
    // Vector-field arrows (12 vertices per cell): a column with more cells
    // draws arrows on its surface only; particles and smoke keep every depth.
    vectorArrowCells: 1_000_000,
});

/** Decode workers: one per hardware thread (4 when unknown), at most MAX_WORKERS. */
export const MAX_WORKERS = 16;

export function workerCount() {
    return Math.min(MAX_WORKERS, navigator.hardwareConcurrency || 4);
}

/** Default timeline playback duration, seconds. */
export const PLAYBACK_DURATION_S = 45;

/** Feature caps. */
export const FEATURE_CAPS = Object.freeze({
    // Features downloaded and rendered per WFS import: large collections
    // blow the GPU budget and lock the main thread when parsed.
    wfsFeatures: 10000,
    trackPoints: 10000, // GPS fixes per bird trajectory line
});
