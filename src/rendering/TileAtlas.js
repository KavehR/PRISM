/**
 * TileAtlas.js — GPU-side tile cache using WebGL2 TEXTURE_2D_ARRAY.
 *
 * Each layer holds one 256×256 Float32 DEM tile. Tiles are uploaded once
 * via texSubImage3D and stay on the GPU until evicted by LRU. The shader
 * samples directly from the array using an indirection uniform, eliminating
 * CPU assembly and full-texture re-upload.
 *
 * Uses THREE.DataArrayTexture for uniform binding with raw GL per-layer
 * uploads for efficiency (no 128MB JS allocation).
 *
 * @license MIT
 */

import * as THREE from 'three';
import { createLogger } from '../utils/Logger.js';
import { MEMORY_CAPS } from '../utils/EngineConfig.js';

const log = createLogger('TileAtlas');

// Largest single GL resource the driver will allocate (EngineConfig).
const MAX_RESOURCE_BYTES = MEMORY_CAPS.atlasResourceBytes;

// Atlas array textures the shader branch chain can address.
const MAX_ATLAS_TEXTURES = 6;

export class TileAtlas {
    /**
     * @param {THREE.WebGLRenderer} renderer
     * @param {number} tileSize — tile dimension in pixels (default 256)
     * @param {number} maxLayers — max tiles in atlas (default 512)
     */
    constructor(renderer, tileSize = 256, maxLayers = 2048, requiredSlots = 0) {
        this.renderer = renderer;
        this.tileSize = tileSize;
        this._glReady = false;

        const gl = renderer.getContext();
        const hwMax = gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS);
        const baseLayers = Math.min(maxLayers, hwMax);

        // ── Tile packing ─────────────────────────────────────────────
        // GL_MAX_ARRAY_TEXTURE_LAYERS is a hard hardware cap (2048 on
        // D3D11/ANGLE), and one tile per layer means that is also the cap
        // on simultaneously-resident tiles.  A 16384 mosaic needs 65×65 =
        // 4225 and cannot fit.  Packing packSide² tiles into each layer
        // (each layer becomes tileSize·packSide square) multiplies
        // capacity by packSide² without needing more layers.
        //
        // packSide stays 1 unless `requiredSlots` demands otherwise, so
        // every existing caller keeps byte-identical behaviour.
        const plan = TileAtlas.plan(baseLayers, requiredSlots, tileSize);
        const packSide = plan.packSide;
        this.packSide = packSide;
        this.slotsPerLayer = plan.slotsPerLayer;

        // Each packed layer is packSide² larger, so allocating the full
        // hardware layer count would multiply VRAM by the same factor
        // (512×512 R32F × 2048 = 2.1 GB).  When packing, size the layer
        // count to demand instead.
        //
        // Note packing does NOT reduce total memory: holding N tiles costs
        // N × tileSize² × 4 bytes whatever packSide is.  It only trades
        // layer count for layer area, which is what gets us under
        // GL_MAX_ARRAY_TEXTURE_LAYERS.
        this.layerSize = plan.layerSize;

        // Probe what the driver will actually grant PER texture: it caps a
        // single resource well below total VRAM and fails SILENTLY — the
        // texture stays incomplete, every sample reads zero, and terrain
        // renders flat with no error anywhere.
        const perTex = TileAtlas._probeMaxLayers(gl, this.layerSize, plan.layersPerTexture);
        this.layersPerTexture = perTex;
        this.textureCount = plan.textures;
        this.maxLayers = perTex * this.textureCount;
        this.capacity = this.maxLayers * this.slotsPerLayer;

        // One array texture per resource slice.  Splitting across several is
        // what lets total atlas capacity exceed a single resource's ceiling;
        // the shader addresses them with a small branch chain.
        this.textures = [];
        for (let i = 0; i < this.textureCount; i++) {
            const t = new THREE.DataArrayTexture(null, this.layerSize, this.layerSize, perTex);
            t.format = THREE.RedFormat;
            t.type = THREE.FloatType;
            t.internalFormat = 'R32F';
            t.minFilter = THREE.LinearFilter;
            t.magFilter = THREE.LinearFilter;
            t.wrapS = THREE.ClampToEdgeWrapping;
            t.wrapT = THREE.ClampToEdgeWrapping;
            t.generateMipmaps = false;
            t.needsUpdate = true;
            this.textures.push(t);
        }
        // Primary handle, for callers that bind one atlas sampler.
        this.texture = this.textures[0];

        // Bookkeeping is per SLOT, not per layer.  A slot index encodes
        // both: layer = slot / slotsPerLayer, quadrant = slot % slotsPerLayer.
        // With packSide = 1 the two are identical, so callers that treat the
        // returned value as a layer index remain correct.
        this.tileToLayer = new Map();
        this.layerToTile = new Array(this.capacity).fill(null);
        this.layerAge = new Uint32Array(this.capacity);
        this.freeLayers = [];
        for (let i = this.capacity - 1; i >= 0; i--) this.freeLayers.push(i);
        this._ageCounter = 0;

        // Slots each owner's committed tile map shows (see pin()).
        this._pins = new Map();
        this._pinCount = new Uint16Array(this.capacity);

        // A WebGL context loss takes the GPU copy with it: restored, the atlas is made again, empty (restore)
        this.generation = 0; // counts those losses
        /** Called once the atlas is made again after a loss, its tiles gone: its owner's renderers draw again */
        this.onRestored = null;
        this._canvas = renderer.domElement ?? null;
        this._onContextRestored = () => this.restore();
        this._canvas?.addEventListener?.('webglcontextrestored', this._onContextRestored);

        log.info(`TileAtlas: ${this.capacity} slots = ${this.textureCount} tex × ` +
                 `${perTex} layers × ${this.slotsPerLayer} (hw max ${hwMax}/tex), ` +
                 `${this.layerSize}×${this.layerSize} R32F, packSide ${packSide}, ` +
                 `${Math.round(this.maxLayers * this.layerSize * this.layerSize * 4 / 1048576)} MB`);
    }

    /**
     * Plan the packing for a given demand, without allocating anything.
     *
     * Single source of truth for the layout: the constructor uses it, and
     * UI can use it to say in advance whether a configuration will fit the
     * atlas or fall back to CPU assembly.
     *
     * @param {number} hwMaxLayers - GL_MAX_ARRAY_TEXTURE_LAYERS
     * @param {number} requiredSlots - tiles that must be simultaneously resident
     * @param {number} [tileSize]
     * @returns {{packSide:number, slotsPerLayer:number, layers:number,
     *            capacity:number, layerSize:number, bytes:number}}
     */
    static plan(hwMaxLayers, requiredSlots, tileSize = 256) {
        const build = (packSide) => {
            const slotsPerLayer = packSide * packSide;
            const layerSize = tileSize * packSide;
            const bytesPerLayer = layerSize * layerSize * 4;
            // Per-TEXTURE ceiling: the hardware layer cap and the driver's
            // single-resource byte cap both apply per array texture, so N
            // textures multiply the usable total.
            const perTexCap = Math.max(1, Math.min(
                hwMaxLayers, Math.floor(MAX_RESOURCE_BYTES / bytesPerLayer)));

            let layersPerTexture, textures;
            if (packSide === 1) {
                // Unpacked: keep the historic full-size single atlas so LRU
                // headroom for parents and prefetch is unchanged.
                layersPerTexture = perTexCap;
                textures = 1;
            } else {
                const needed = Math.max(1, Math.ceil(requiredSlots / slotsPerLayer));
                textures = Math.min(MAX_ATLAS_TEXTURES,
                    Math.max(1, Math.ceil(needed / perTexCap)));
                layersPerTexture = Math.min(perTexCap, Math.ceil(needed / textures));
            }
            const layers = layersPerTexture * textures;
            return {
                packSide, slotsPerLayer, layersPerTexture, textures,
                layers, capacity: layers * slotsPerLayer, layerSize,
                bytes: layers * bytesPerLayer,
            };
        };

        // Smallest packSide that fits; largest attempted if none does.
        let best = build(1);
        for (const ps of [1, 2, 4]) {
            best = build(ps);
            if (best.capacity >= requiredSlots) break;
        }
        return best;
    }

    /**
     * Largest layer count the driver will actually allocate at this layer
     * size, at or below `desired`.
     *
     * Drivers cap a single resource well below total VRAM, and the failure
     * is silent from Three.js's point of view — texStorage3D sets
     * INVALID_OPERATION, the texture stays incomplete, and every sample
     * reads zero (flat terrain) with no exception and no console error.
     * Probe with a throwaway texture and step down until it takes.
     *
     * @param {WebGL2RenderingContext} gl
     * @param {number} layerSize - texels per side of one layer
     * @param {number} desired - layer count to try first
     * @returns {number} a layer count the driver accepted
     * @private
     */
    static _probeMaxLayers(gl, layerSize, desired) {
        const drain = () => { let g = 0; while (gl.getError() !== gl.NO_ERROR && ++g < 32) {} };
        let layers = Math.max(1, desired);
        for (let attempt = 0; attempt < 24 && layers > 1; attempt++) {
            drain();
            const probe = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, probe);
            gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.R32F, layerSize, layerSize, layers);
            const err = gl.getError();
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
            gl.deleteTexture(probe);
            drain();
            if (err === gl.NO_ERROR) return layers;
            log.warn(`TileAtlas: driver refused ${layerSize}²×${layers} ` +
                     `(${Math.round(layerSize * layerSize * layers * 4 / 1048576)} MB, ` +
                     `GL 0x${err.toString(16)}) — backing off`);
            layers = Math.floor(layers * 0.85);
        }
        return Math.max(1, layers);
    }

    /**
     * Ensure the GL texture exists (created by Three.js on first render).
     * Must be called after at least one render pass.
     * @returns {boolean}
     */
    _ensureGL() {
        if (this._glReady) return true;
        for (const t of this.textures) {
            const props = this.renderer.properties.get(t);
            if (!props || !props.__webglTexture) return false;
        }
        this._glReady = true;
        return true;
    }

    /**
     * Upload a tile to the atlas. Returns the assigned layer index.
     * Evicts least-recently-used tile if full.
     *
     * @param {string} cacheKey
     * @param {Float32Array} data — tile data (tileSize × tileSize)
     * @returns {number} layer index, or -1 if GL not ready
     */
    upload(cacheKey, data) {
        if (!this._ensureGL()) return -1;

        // Already in atlas? Update in place.
        if (this.tileToLayer.has(cacheKey)) {
            const layer = this.tileToLayer.get(cacheKey);
            this._uploadToSlot(layer, data);
            this.layerAge[layer] = ++this._ageCounter;
            return layer;
        }

        // Allocate a slot
        let layer;
        if (this.freeLayers.length > 0) {
            layer = this.freeLayers.pop();
        } else {
            layer = this._evictLRU();
            if (layer < 0) return -1; // every slot is on screen somewhere
        }

        this._uploadToSlot(layer, data);
        this.tileToLayer.set(cacheKey, layer);
        this.layerToTile[layer] = cacheKey;
        this.layerAge[layer] = ++this._ageCounter;
        return layer;
    }

    /** @returns {boolean} */
    has(cacheKey) {
        return this.tileToLayer.has(cacheKey);
    }

    /**
     * Get layer index for a tile (-1 if absent). Updates LRU age.
     * @param {string} cacheKey
     * @returns {number}
     */
    getLayer(cacheKey) {
        const layer = this.tileToLayer.get(cacheKey);
        if (layer === undefined) return -1;
        this.layerAge[layer] = ++this._ageCounter;
        return layer;
    }

    /** Touch a tile to keep it alive in LRU. */
    touch(cacheKey) {
        const layer = this.tileToLayer.get(cacheKey);
        if (layer !== undefined) this.layerAge[layer] = ++this._ageCounter;
    }

    /**
     * Mark the slots `owner`'s committed tile map shows: the tile and parent
     * slots of the first `count` entries of `maps`. In an atlas shared by
     * several DEMs, eviction skips pinned slots, so one DEM's uploads never
     * overwrite tiles another DEM is drawing. Replaces the owner's previous pins.
     * @param {Object} owner
     * @param {Int32Array[]} maps - Slot per visible tile, -1 for none
     * @param {number} count
     */
    pin(owner, maps, count) {
        this.unpin(owner);
        const slots = new Set();
        for (const map of maps) {
            for (let k = 0; k < count; k++) if (map[k] >= 0) slots.add(map[k]);
        }
        for (const slot of slots) this._pinCount[slot]++;
        this._pins.set(owner, slots);
    }

    /** Release every slot `owner` pinned. */
    unpin(owner) {
        const slots = this._pins.get(owner);
        if (!slots) return;
        for (const slot of slots) this._pinCount[slot]--;
        this._pins.delete(owner);
    }

    /**
     * Force-initialize the GL texture for immediate use.
     * Call after the renderer is ready but before the first upload.
     *
     * Uses Three.js's dataReady=false path: texStorage3D allocates
     * immutable GPU storage without texSubImage3D (which would fail
     * with null data when no PIXEL_UNPACK_BUFFER is bound).
     *
     * dataReady stays false permanently — the atlas owns all data
     * uploads via texSubImage3D.  Three.js retains ownership for
     * context accounting and disposal but never re-uploads the
     * (null) source data.
     * @returns {boolean}
     */
    initGL() {
        if (this._glReady) return true;
        for (const t of this.textures) {
            t.source.dataReady = false;
            this.renderer.initTexture(t);
        }
        // dataReady stays false: atlas manages tile uploads directly.
        return this._ensureGL();
    }

    /**
     * Set filtering mode via direct GL calls.
     * Avoids Three.js needsUpdate which would re-initialize the texture
     * with null data, destroying resident tile layers.
     */
    setFilter(linear) {
        const filter = linear ? THREE.LinearFilter : THREE.NearestFilter;
        for (const tex of this.textures) {
            tex.minFilter = filter;
            tex.magFilter = filter;
            if (!this._glReady) continue;
            const gl = this.renderer.getContext();
            const props = this.renderer.properties.get(tex);
            const glTex = props?.__webglTexture;
            if (glTex) {
                const glFilter = linear ? gl.LINEAR : gl.NEAREST;
                gl.bindTexture(gl.TEXTURE_2D_ARRAY, glTex);
                gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, glFilter);
                gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, glFilter);
                gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
                this.renderer.state.unbindTexture();
            }
        }
    }

    /** @returns {number} */
    get size() {
        return this.tileToLayer.size;
    }

    /**
     * Upload one tile into its slot: layer `slot / slotsPerLayer`, at the
     * quadrant offset `slot % slotsPerLayer` within that layer.
     * @private
     */
    _uploadToSlot(slot, data) {
        const gl = this.renderer.getContext();
        const layerGlobal = (slot / this.slotsPerLayer) | 0;
        const q = slot - layerGlobal * this.slotsPerLayer;
        const texIdx = (layerGlobal / this.layersPerTexture) | 0;
        const layer = layerGlobal - texIdx * this.layersPerTexture;
        const tex = this.textures[texIdx];
        if (!tex) return;
        const props = this.renderer.properties.get(tex);
        const glTex = props?.__webglTexture;
        if (!glTex) return;
        const ox = (q % this.packSide) * this.tileSize;
        const oy = ((q / this.packSide) | 0) * this.tileSize;
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, glTex);
        // Three.js leaves the unpack state of its last upload (e.g. FLIP_Y
        // from any canvas texture); both are INVALID_OPERATION for 3D uploads.
        // Three sets them again before each of its own uploads.
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, ox, oy, layer,
            this.tileSize, this.tileSize, 1, gl.RED, gl.FLOAT, data);
        // Unbind AND reset Three.js's internal texture-unit state so it does
        // not skip rebinding the atlas on the next render pass.
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
        this.renderer.state.unbindTexture();
    }

    /**
     * Least recently used slot nobody pinned, freed for a new tile.
     * @returns {number} The slot, or -1 when every slot is pinned
     * @private
     */
    _evictLRU() {
        let minAge = Infinity,
            victim = -1;
        for (let i = 0; i < this.capacity; i++) {
            if (this.layerAge[i] < minAge && this._pinCount[i] === 0) {
                minAge = this.layerAge[i];
                victim = i;
            }
        }
        if (victim < 0) return -1;
        const oldKey = this.layerToTile[victim];
        if (oldKey) this.tileToLayer.delete(oldKey);
        this.layerToTile[victim] = null;
        this.layerAge[victim] = 0;
        return victim;
    }

    /**
     * The WebGL context came back after a loss (Kaveh 2026-11-22, "Fix the four new issues"): Three's records of the
     * textures are new and the tiles on the GPU are gone, while the atlas still named them (the terrain drew flat,
     * for good). Its storage made again, no tile in it, then its owner told (onRestored): its renderers upload again
     * from the tile cache and fetch what only the GPU held. Three's own restore handler runs first (registered with
     * the renderer).
     */
    restore() {
        this._glReady = false;
        this.clear();
        this.generation++;
        this.initGL();
        log.info(`TileAtlas: made again after a WebGL context loss (${this.capacity} slots, empty)`);
        this.onRestored?.();
    }

    /**
     * Reset bookkeeping without destroying the GPU texture.
     * Tiles must be re-uploaded but the texture array stays allocated.
     */
    clear() {
        this.tileToLayer.clear();
        this.layerToTile.fill(null);
        this.layerAge.fill(0);
        this.freeLayers.length = 0;
        for (let i = this.capacity - 1; i >= 0; i--) this.freeLayers.push(i);
        this._ageCounter = 0;
        this._pins.clear();
        this._pinCount.fill(0);
    }

    dispose() {
        this._canvas?.removeEventListener?.('webglcontextrestored', this._onContextRestored);
        this.onRestored = null;
        for (const t of this.textures) t.dispose();
        this.tileToLayer.clear();
        this.layerToTile.fill(null);
        this.freeLayers.length = 0;
        log.info('TileAtlas disposed');
    }
}

/**
 * Check if the current WebGL context supports TEXTURE_2D_ARRAY (WebGL2).
 * @param {THREE.WebGLRenderer} renderer
 * @returns {boolean}
 */
export function supportsAtlas(renderer) {
    const gl = renderer.getContext();
    return typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
}

export default TileAtlas;
