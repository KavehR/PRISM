/**
 * DrapeAtlas.js — The draped layers' colour tiles on the graphics card, read
 * tile by tile in the terrain's shader (Kaveh 2026-11-14, "per-tile drape";
 * src/layers/DrapeTiles.js places them). One RGBA8 array texture, a 256-px
 * tile per layer with its smaller copies (mipmaps: far views stay smooth,
 * "Mipmaps, world at level 5"), at most 512 MB ("Cap at 512 MB"): 1536 tiles.
 * Colours are kept premultiplied by their alpha, so a transparent pyramid's
 * edges (the tsunami Depth colours) average without dark fringes.
 *
 * Tiles are uploaded once and stay until room is needed: the least recently
 * used tile no committed map shows (pin) goes first. One atlas per WebGL
 * canvas (drapeAtlasFor), made the first time a tiled layer is draped.
 *
 * @license MIT
 */

import * as THREE from 'three';
import { createLogger } from '../utils/Logger.js';

const log = createLogger('DrapeAtlas');

/** A draped tile's side, in pixels: the overlay grid's (WMSOverlayRenderer). */
export const DRAPE_TILE_PX = 256;

/** Mip levels of a tile: 256 down to 1. */
const MIP_LEVELS = Math.log2(DRAPE_TILE_PX) + 1;

/** Bytes a tile takes with its mipmaps (RGBA8). */
const TILE_BYTES = (() => {
    let bytes = 0;
    for (let k = 0; k < MIP_LEVELS; k++) bytes += (DRAPE_TILE_PX >> k) ** 2 * 4;
    return bytes;
})();

/** The memory Kaveh gave the draped tiles (2026-11-14, "Cap at 512 MB"), mipmaps included. */
export const DRAPE_ATLAS_BYTES = 512 * 1024 * 1024;

/** Tiles that fit in it: 1536. */
export const DRAPE_ATLAS_TILES = Math.floor(DRAPE_ATLAS_BYTES / TILE_BYTES);

export class DrapeAtlas {
    /**
     * @param {THREE.WebGLRenderer} renderer
     * @param {number} [capacity=DRAPE_ATLAS_TILES] - Tiles wanted; fewer when the card refuses that many
     */
    constructor(renderer, capacity = DRAPE_ATLAS_TILES) {
        this.renderer = renderer;
        const gl = renderer.getContext();
        const wanted = Math.max(1, Math.min(capacity, gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS)));
        this.capacity = DrapeAtlas._probe(gl, wanted);

        const t = new THREE.DataArrayTexture(null, DRAPE_TILE_PX, DRAPE_TILE_PX, this.capacity);
        t.format = THREE.RGBAFormat;
        t.type = THREE.UnsignedByteType;
        t.internalFormat = 'RGBA8';
        t.minFilter = THREE.LinearMipmapLinearFilter;
        t.magFilter = THREE.LinearFilter;
        t.wrapS = THREE.ClampToEdgeWrapping;
        t.wrapT = THREE.ClampToEdgeWrapping;
        t.generateMipmaps = false;
        // Storage for every level (Three counts them): the atlas uploads each tile's own
        t.mipmaps = Array.from({ length: MIP_LEVELS }, (_, k) => ({
            data: null,
            width: DRAPE_TILE_PX >> k,
            height: DRAPE_TILE_PX >> k,
        }));
        // The terrain's shader takes the bytes as drawn, as the single picture's
        t.colorSpace = THREE.NoColorSpace;
        // Storage only: the atlas uploads the tiles (TileAtlas.initGL's way)
        t.needsUpdate = true;
        t.source.dataReady = false;
        renderer.initTexture(t);
        this.texture = t;

        this._keyToSlot = new Map();
        this._slotToKey = new Array(this.capacity).fill(null);
        this._age = new Uint32Array(this.capacity);
        this._clock = 0;
        this._free = [];
        for (let i = this.capacity - 1; i >= 0; i--) this._free.push(i);
        this._pins = new Map();
        this._pinCount = new Uint16Array(this.capacity);
        // Scratch canvases for the smaller copies (128 down to 1) and a tile of another size
        this._mips = null;
        this._base = null;
        this._disposed = false;
        // A WebGL context loss takes the tiles with it: restored, the atlas is made again, empty (restore); its users
        // (DrapeTiles) plan and ask for their tiles again when they see the count change
        this.generation = 0;
        this._canvas = renderer.domElement ?? null;
        this._onContextRestored = () => this.restore();
        this._canvas?.addEventListener?.('webglcontextrestored', this._onContextRestored);

        log.info(
            `DrapeAtlas: ${this.capacity} tiles of ${DRAPE_TILE_PX} px with mipmaps, ` +
                `${Math.round((this.capacity * TILE_BYTES) / 1048576)} MB`
        );
    }

    /**
     * Largest tile count the driver allocates at or below `desired` (it may cap one resource below the memory
     * asked, silently: TileAtlas._probeMaxLayers).
     * @param {WebGL2RenderingContext} gl
     * @param {number} desired
     * @returns {number}
     * @private
     */
    static _probe(gl, desired) {
        const drain = () => {
            let guard = 0;
            while (gl.getError() !== gl.NO_ERROR && ++guard < 32) {}
        };
        let layers = Math.max(1, desired);
        for (let attempt = 0; attempt < 24 && layers > 1; attempt++) {
            drain();
            const probe = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, probe);
            gl.texStorage3D(gl.TEXTURE_2D_ARRAY, MIP_LEVELS, gl.RGBA8, DRAPE_TILE_PX, DRAPE_TILE_PX, layers);
            const err = gl.getError();
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
            gl.deleteTexture(probe);
            drain();
            if (err === gl.NO_ERROR) return layers;
            log.warn(`DrapeAtlas: driver refused ${layers} tiles (GL 0x${err.toString(16)}): backing off`);
            layers = Math.floor(layers * 0.85);
        }
        return Math.max(1, layers);
    }

    /** @returns {number} Tiles held */
    get size() {
        return this._keyToSlot.size;
    }

    /** @returns {boolean} Whether the tile is held */
    has(key) {
        return this._keyToSlot.has(key);
    }

    /**
     * The tile's slot, its use recorded (it goes last), or -1.
     * @param {string} key
     * @returns {number}
     */
    slot(key) {
        const slot = this._keyToSlot.get(key);
        if (slot === undefined) return -1;
        this._age[slot] = ++this._clock;
        return slot;
    }

    /**
     * Upload a tile and its smaller copies; one held under the key is replaced in place.
     * @param {string} key
     * @param {HTMLImageElement|HTMLCanvasElement|ImageBitmap} image - A tile, 256 px a side (another size is
     *   scaled to it)
     * @returns {number} Its slot, or -1 when every slot shows on a committed map (pinned)
     */
    upload(key, image) {
        if (this._disposed) return -1;
        let slot = this._keyToSlot.get(key);
        if (slot === undefined) {
            slot = this._free.length ? this._free.pop() : this._evict();
            if (slot < 0) return -1;
            this._keyToSlot.set(key, slot);
            this._slotToKey[slot] = key;
        }
        this._age[slot] = ++this._clock;
        this._write(slot, image);
        return slot;
    }

    /**
     * Mark the slots an owner's committed maps show (tiles and parents): room is never made from them.
     * Replaces the owner's previous pins.
     * @param {Object} owner
     * @param {Iterable<number>} slots
     */
    pin(owner, slots) {
        this.unpin(owner);
        const held = new Set();
        for (const slot of slots) if (slot >= 0 && slot < this.capacity) held.add(slot);
        for (const slot of held) this._pinCount[slot]++;
        this._pins.set(owner, held);
    }

    /** Release the slots an owner pinned. */
    unpin(owner) {
        const held = this._pins.get(owner);
        if (!held) return;
        for (const slot of held) this._pinCount[slot]--;
        this._pins.delete(owner);
    }

    /**
     * The WebGL context came back after a loss (Kaveh 2026-11-22, "Fix the four new issues"): the tiles on the GPU
     * are gone. Its storage made again (Three's records of it are new; its own restore handler ran first), no tile
     * in it; its users see `generation` change and plan again (DrapeTiles._ownAtlas).
     */
    restore() {
        if (this._disposed) return;
        this._keyToSlot.clear();
        this._slotToKey.fill(null);
        this._age.fill(0);
        this._clock = 0;
        this._free.length = 0;
        for (let i = this.capacity - 1; i >= 0; i--) this._free.push(i);
        this._pins.clear();
        this._pinCount.fill(0);
        this.generation++;
        this.renderer.initTexture(this.texture);
        log.info(`DrapeAtlas: made again after a WebGL context loss (${this.capacity} tiles, empty)`);
    }

    /**
     * The least recently used slot no map shows, freed for a new tile.
     * @returns {number} The slot, or -1 when every one is pinned
     * @private
     */
    _evict() {
        let oldest = Infinity;
        let victim = -1;
        for (let i = 0; i < this.capacity; i++) {
            if (this._pinCount[i] === 0 && this._age[i] < oldest) {
                oldest = this._age[i];
                victim = i;
            }
        }
        if (victim < 0) return -1;
        const key = this._slotToKey[victim];
        if (key !== null) this._keyToSlot.delete(key);
        this._slotToKey[victim] = null;
        this._age[victim] = 0;
        return victim;
    }

    /**
     * Write a tile and its smaller copies into its slot: each copy half the last, drawn on a canvas (averaged
     * there with premultiplied alpha), all uploaded premultiplied.
     * @private
     */
    _write(slot, image) {
        const renderer = this.renderer;
        const glTex = renderer.properties.get(this.texture)?.__webglTexture;
        if (!glTex) return;
        const gl = renderer.getContext();
        let source = image;
        const w = image.naturalWidth || image.width;
        const h = image.naturalHeight || image.height;
        if (w !== DRAPE_TILE_PX || h !== DRAPE_TILE_PX) {
            this._base ??= scratch(DRAPE_TILE_PX);
            const ctx = this._base.getContext('2d');
            ctx.clearRect(0, 0, DRAPE_TILE_PX, DRAPE_TILE_PX);
            ctx.drawImage(image, 0, 0, DRAPE_TILE_PX, DRAPE_TILE_PX);
            source = this._base;
        }
        this._mips ??= Array.from({ length: MIP_LEVELS - 1 }, (_, k) => scratch(DRAPE_TILE_PX >> (k + 1)));
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, glTex);
        // Three leaves the unpack state of its last upload; set what these need (it sets its own again)
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
        gl.texSubImage3D(
            gl.TEXTURE_2D_ARRAY,
            0,
            0,
            0,
            slot,
            DRAPE_TILE_PX,
            DRAPE_TILE_PX,
            1,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            source
        );
        let previous = source;
        for (let k = 1; k < MIP_LEVELS; k++) {
            const canvas = this._mips[k - 1];
            const side = canvas.width;
            const ctx = canvas.getContext('2d');
            ctx.clearRect(0, 0, side, side);
            ctx.drawImage(previous, 0, 0, side, side);
            gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, k, 0, 0, slot, side, side, 1, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
            previous = canvas;
        }
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
        // Three's own record of the bound texture must not skip binding the atlas next frame
        renderer.state.unbindTexture();
    }

    dispose() {
        this._disposed = true;
        this._canvas?.removeEventListener?.('webglcontextrestored', this._onContextRestored);
        this.texture.dispose();
        this._keyToSlot.clear();
        this._slotToKey.fill(null);
        this._pins.clear();
        this._free.length = 0;
        this._mips = null;
        this._base = null;
    }
}

/** A canvas `side` pixels square, smoothing on (its halvings average 2 × 2). */
function scratch(side) {
    const canvas = document.createElement('canvas');
    canvas.width = side;
    canvas.height = side;
    const ctx = canvas.getContext('2d', { willReadFrequently: false });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'low';
    return canvas;
}

/** The draped-tile atlas of each WebGL canvas. */
const atlases = new WeakMap();

/**
 * The draped-tile atlas of a WebGL canvas, made on first use; null without WebGL 2 or when it cannot be made.
 * @param {THREE.WebGLRenderer} renderer
 * @param {number} [capacity=DRAPE_ATLAS_TILES] - Its tiles, when this call makes it (tests make small ones)
 * @returns {DrapeAtlas|null}
 */
export function drapeAtlasFor(renderer, capacity = DRAPE_ATLAS_TILES) {
    if (!renderer) return null;
    let atlas = atlases.get(renderer);
    if (atlas !== undefined) return atlas;
    atlas = null;
    const gl = renderer.getContext?.();
    if (typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext) {
        try {
            atlas = new DrapeAtlas(renderer, capacity);
        } catch (err) {
            log.warn(`Draped tiles: no atlas (${err?.message || err})`);
            atlas = null;
        }
    }
    atlases.set(renderer, atlas);
    return atlas;
}
