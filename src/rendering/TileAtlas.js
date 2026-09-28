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

const log = createLogger('TileAtlas');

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
        let layers = plan.layers;

        // Drivers also cap the size of a SINGLE resource, well below total
        // VRAM — measured ~1.1 GB on ANGLE/D3D11, between 512×512×1057 (OK)
        // and 512×512×1321 (INVALID_OPERATION).  texStorage3D fails
        // silently as far as Three.js is concerned: the texture stays
        // incomplete, every sample reads zero, and the terrain renders
        // flat.  Probe for a size the driver will actually accept.
        this.layerSize = tileSize * packSide;
        layers = TileAtlas._probeMaxLayers(gl, this.layerSize, layers);

        this.maxLayers = layers;
        this.capacity = layers * this.slotsPerLayer;

        // Three.js DataArrayTexture — null data allocates GPU memory without
        // a JS buffer (avoids 128MB heap allocation for 512 layers).
        this.texture = new THREE.DataArrayTexture(null, this.layerSize, this.layerSize, this.maxLayers);
        this.texture.format = THREE.RedFormat;
        this.texture.type = THREE.FloatType;
        this.texture.internalFormat = 'R32F';
        this.texture.minFilter = THREE.LinearFilter;
        this.texture.magFilter = THREE.LinearFilter;
        this.texture.wrapS = THREE.ClampToEdgeWrapping;
        this.texture.wrapT = THREE.ClampToEdgeWrapping;
        this.texture.generateMipmaps = false;
        this.texture.needsUpdate = true; // Triggers GPU allocation on next render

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

        log.info(`TileAtlas: ${this.capacity} slots = ${this.maxLayers} layers × ` +
                 `${this.slotsPerLayer} (hw max ${hwMax} layers), ` +
                 `${this.layerSize}×${this.layerSize} R32F, packSide ${packSide}`);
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
        let packSide = 1;
        while (packSide < 4 && requiredSlots > hwMaxLayers * packSide * packSide) {
            packSide *= 2;
        }
        const slotsPerLayer = packSide * packSide;
        const layers = packSide === 1
            ? hwMaxLayers
            : Math.min(hwMaxLayers, Math.ceil(requiredSlots / slotsPerLayer));
        const layerSize = tileSize * packSide;
        return {
            packSide, slotsPerLayer, layers,
            capacity: layers * slotsPerLayer,
            layerSize,
            bytes: layers * layerSize * layerSize * 4,
        };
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
        const props = this.renderer.properties.get(this.texture);
        if (props && props.__webglTexture) {
            this._glReady = true;
            return true;
        }
        return false;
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
        this.texture.source.dataReady = false;
        this.renderer.initTexture(this.texture);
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
        this.texture.minFilter = filter;
        this.texture.magFilter = filter;
        if (this._glReady) {
            const gl = this.renderer.getContext();
            const props = this.renderer.properties.get(this.texture);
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
        const props = this.renderer.properties.get(this.texture);
        const glTex = props.__webglTexture;
        const layer = (slot / this.slotsPerLayer) | 0;
        const q = slot - layer * this.slotsPerLayer;
        const ox = (q % this.packSide) * this.tileSize;
        const oy = ((q / this.packSide) | 0) * this.tileSize;
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, glTex);
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, ox, oy, layer, this.tileSize, this.tileSize, 1, gl.RED, gl.FLOAT, data);
        // Unbind AND reset Three.js's internal texture-unit state so it doesn't
        // skip rebinding the atlas on the next render pass.  Raw gl.bindTexture
        // desynchronises Three.js's cached bound-texture tracker.
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
        this.renderer.state.unbindTexture();
    }

    /** @private */
    _evictLRU() {
        let minAge = Infinity,
            victim = 0;
        for (let i = 0; i < this.capacity; i++) {
            if (this.layerAge[i] < minAge) {
                minAge = this.layerAge[i];
                victim = i;
            }
        }
        const oldKey = this.layerToTile[victim];
        if (oldKey) this.tileToLayer.delete(oldKey);
        this.layerToTile[victim] = null;
        this.layerAge[victim] = 0;
        return victim;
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
    }

    dispose() {
        this.texture.dispose();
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
