/**
 * DEMEngine.js - What the DEM renderers of one host share: one decode worker
 * pool, one tile cache and one GPU tile atlas. Tile keys carry the pyramid's
 * folder (folder/z/x/y), so several pyramids live in the same cache and
 * atlas. A DEMTileRenderer created with `engine` uses these instead of its
 * own; the engine frees them when its last renderer is disposed.
 */
import { WorkerPool } from '../../workers/WorkerPool.js';
import { LRUCache } from '../../data/cache/LRUCache.js';
import { TileAtlas, supportsAtlas } from '../TileAtlas.js';
import { MEMORY_CAPS, workerCount } from '../../utils/EngineConfig.js';
import { createLogger } from '../../utils/Logger.js';

const log = createLogger('DEMEngine');

const ATLAS_LAYERS = 2048; // one DEM's atlas until now; TileAtlas caps it by hardware and resource size
// Tiles the shared atlas holds at least (Kaveh 2026-11-19, "Double the atlas", then "Bigger caches"): 16,384-px
// windows on the globe ((16384 / 256 + 3)² = 4,489 with the patch's edges, a third more for the coarser levels shown
// while they load: DEMTileRenderer.getMaxPlaneSize), L7 over the 143° the switch's view sees; packed four a layer
// (TileAtlas.plan: 512-px layers in two textures of 832), 1.63 GB of heights; a GPU granting less keeps what its probe
// gives, and its windows what that holds
const ATLAS_SLOTS = 6656;
const AUTOSCALE_MS = 30000;

/** Tiles the cache holds: a share of device memory, clamped (EngineConfig). */
function initialCacheSize(tileSize) {
    const budget = MEMORY_CAPS.demTileCache;
    const deviceMemGB = navigator.deviceMemory || budget.defaultDeviceMemoryGB;
    const maxTiles = Math.floor((deviceMemGB * budget.deviceMemoryShare * 1024 ** 3) / (tileSize * tileSize * 4));
    return Math.max(budget.minTiles, Math.min(budget.maxTiles, maxTiles));
}

export class DEMEngine {
    /**
     * @param {{renderer?: THREE.WebGLRenderer, tileSize?: number, slots?: number, chooseEveryMs?: number}} [options] -
     *   The renderer the atlas lives in (none: renderers assemble on the CPU); the tiles its atlas holds, when the page
     *   sets them (a page drawing little: the website's globe, programs/web-globe; its quadtree draws within them),
     *   else at least ATLAS_SLOTS and what its renderers' windows need; how often (ms) its quadtrees may choose their
     *   nodes while their view keeps moving (0: at each move; the website's globe, which never rests, 250)
     */
    constructor({ renderer = null, tileSize = 256, slots = null, chooseEveryMs = 0 } = {}) {
        this.webgl = renderer;
        this.tileSize = tileSize;
        this.slots = slots;
        this.chooseEveryMs = chooseEveryMs > 0 ? chooseEveryMs : 0;
        this._maxTiles = initialCacheSize(tileSize);
        this.tileCache = new LRUCache(this._maxTiles, {
            onEvict: (key, tile) => {
                if (tile) tile.floatData = null;
            },
        });
        this.workerPool = null;
        this.atlas = null;
        this._users = new Set();
        this._timer = null;
        /**
         * The share of their samples a pixel the host's frames allow the quadtrees (TerrainDetail.js; Kaveh 2026-11-23,
         * "Adapt to the GPU"): 1 all, less while the frames run slow
         */
        this.detail = 1;
        /**
         * The host's camera flies (an animated move): the quadtrees ask for no tiles meanwhile (Kaveh 2026-11-23, "No
         * tiles while flying")
         */
        this.flying = false;
    }

    /**
     * The share of the quadtrees' samples a pixel the frames allow (TerrainDetail.js): each renderer told
     * @param {number} share - 0 to 1
     */
    setDetail(share) {
        const next = Math.min(1, share);
        if (!(next > 0) || next === this.detail) return;
        this.detail = next;
        for (const user of this._users) user.detailChanged?.();
    }

    /**
     * The host's camera flies, or has landed: then each renderer asks for what its view needs
     * @param {boolean} flying
     */
    setFlying(flying) {
        flying = !!flying;
        if (flying === this.flying) return;
        this.flying = flying;
        if (!flying) for (const user of this._users) user.flightEnded?.();
    }

    /** @returns {boolean} Whether one of its renderers draws its quadtree now (the frames then tell its detail) */
    drawsQuadtree() {
        for (const user of this._users) if (user.quadtreeShown?.()) return true;
        return false;
    }

    /** Renderers using the engine. */
    get users() {
        return this._users.size;
    }

    /** Count a renderer in; the first one starts the workers. */
    acquire(user) {
        this._users.add(user);
        if (!this.workerPool) {
            const url = new URL('../../../lz4Worker.js', import.meta.url).href;
            this.workerPool = new WorkerPool(url, workerCount());
        }
        if (!this._timer) this._timer = setInterval(() => this._autoscale(), AUTOSCALE_MS);
    }

    /**
     * The atlas the renderers draw from, made by the first WebGL2 renderer
     * that asks, sized for `requiredSlots` visible tiles of one DEM.
     * @param {THREE.WebGLRenderer} renderer
     * @param {number} requiredSlots
     * @returns {TileAtlas|null} null without WebGL2 or when allocation fails
     */
    atlasFor(renderer, requiredSlots) {
        if (this.atlas || !renderer || !supportsAtlas(renderer)) return this.atlas;
        try {
            // A page's own budget: that many tiles, one a layer; else the app's
            this.atlas = this.slots
                ? new TileAtlas(renderer, this.tileSize, this.slots, this.slots)
                : new TileAtlas(renderer, this.tileSize, ATLAS_LAYERS, Math.max(requiredSlots, ATLAS_SLOTS));
            this.atlas.initGL();
            // Made again, empty, after a WebGL context loss: every renderer draws again
            this.atlas.onRestored = () => {
                for (const user of this._users) user.gpuRestored?.();
            };
        } catch (err) {
            log.warn('GPU tile atlas init failed:', err.message);
            this.atlas = null;
        }
        return this.atlas;
    }

    /** Count a renderer out; the last one frees the workers, the cached tiles and the atlas. */
    release(user) {
        this.atlas?.unpin(user);
        this._users.delete(user);
        if (this._users.size > 0) return;
        clearInterval(this._timer);
        this._timer = null;
        this.workerPool?.dispose();
        this.workerPool = null;
        this.tileCache.clear();
        this.atlas?.dispose();
        this.atlas = null;
    }

    /** Shrink the cache under JS heap pressure, grow it back when the heap is free. */
    _autoscale() {
        if (!performance.memory) return;
        const usage = performance.memory.usedJSHeapSize / performance.memory.jsHeapSizeLimit;
        const current = this.tileCache.maxSize;
        let next = current;
        if (usage > 0.8) next = Math.max(MEMORY_CAPS.demTileCache.minTiles, Math.floor(current * 0.8));
        else if (usage < 0.5) next = Math.min(this._maxTiles, Math.floor(current * 1.1));
        if (next !== current) {
            this.tileCache.setMaxSize(next);
            log.info(`Tile cache ${current} -> ${next} tiles (heap ${(usage * 100).toFixed(0)}%)`);
        }
    }
}
