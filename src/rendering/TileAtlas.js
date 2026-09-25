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
    constructor(renderer, tileSize = 256, maxLayers = 2048) {
        this.renderer = renderer;
        this.tileSize = tileSize;
        this._glReady = false;

        const gl = renderer.getContext();
        const hwMax = gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS);
        this.maxLayers = Math.min(maxLayers, hwMax);

        // Three.js DataArrayTexture — null data allocates GPU memory without
        // a JS buffer (avoids 128MB heap allocation for 512 layers).
        this.texture = new THREE.DataArrayTexture(null, tileSize, tileSize, this.maxLayers);
        this.texture.format = THREE.RedFormat;
        this.texture.type = THREE.FloatType;
        this.texture.internalFormat = 'R32F';
        this.texture.minFilter = THREE.LinearFilter;
        this.texture.magFilter = THREE.LinearFilter;
        this.texture.wrapS = THREE.ClampToEdgeWrapping;
        this.texture.wrapT = THREE.ClampToEdgeWrapping;
        this.texture.generateMipmaps = false;
        this.texture.needsUpdate = true; // Triggers GPU allocation on next render

        // Bookkeeping
        this.tileToLayer = new Map();
        this.layerToTile = new Array(this.maxLayers).fill(null);
        this.layerAge = new Uint32Array(this.maxLayers);
        this.freeLayers = [];
        for (let i = this.maxLayers - 1; i >= 0; i--) this.freeLayers.push(i);
        this._ageCounter = 0;

        log.info(`TileAtlas: ${this.maxLayers} layers (hw max ${hwMax}), ${tileSize}×${tileSize} R32F`);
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
            this._uploadToLayer(layer, data);
            this.layerAge[layer] = ++this._ageCounter;
            return layer;
        }

        // Allocate a layer
        let layer;
        if (this.freeLayers.length > 0) {
            layer = this.freeLayers.pop();
        } else {
            layer = this._evictLRU();
        }

        this._uploadToLayer(layer, data);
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

    /** @private */
    _uploadToLayer(layer, data) {
        const gl = this.renderer.getContext();
        const props = this.renderer.properties.get(this.texture);
        const glTex = props.__webglTexture;
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, glTex);
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, this.tileSize, this.tileSize, 1, gl.RED, gl.FLOAT, data);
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
        for (let i = 0; i < this.maxLayers; i++) {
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
        for (let i = this.maxLayers - 1; i >= 0; i--) this.freeLayers.push(i);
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
