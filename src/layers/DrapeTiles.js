/**
 * DrapeTiles.js - The tiled layers draped on one terrain, read tile by tile in
 * its shader (Kaveh 2026-11-14, "per-tile drape": NASA's Blue Marble, the
 * tsunami Depth colours, tiled WMS servers; up to four stacked, bottom to top
 * in the Outliner's order, each at its opacity). At each commit of the
 * terrain (its 'tiles' notice, in the same task) it picks each layer's level,
 * one finer than the terrain's ("GEBCO's plus 1") or Data Resolution's pick,
 * never past the layer's deepest, lowered together until their tiles fit the
 * atlas (DrapeAtlas.js, 512 MB: the whole world at level 5); asks each layer
 * for the tiles under the view (a coarse level whole first when there are
 * many, then the view's from its centre out), uploads them as they arrive,
 * and hands the terrain one map per layer: each tile's slot, else its nearest
 * parent's and the levels up to it. The shader finds a tile from the same
 * mosaic coordinate as the heights, so the drape cannot drift off the relief.
 *
 * The plane only: the globe keeps its single picture until its own step.
 *
 * @license MIT
 */
import * as THREE from 'three';
import { drapeAtlasFor } from '../rendering/DrapeAtlas.js';

/** Layers the terrain's shader blends. */
export const DRAPE_MAX_LAYERS = 4;

/** The coarsest level read per tile: level 0's single tile is 360° × 180°, not square. */
const MIN_LEVEL = 1;

/** Atlas slots the maps leave free, so an arrival always finds room. */
const HEADROOM = 16;

/** More tiles than this to fetch: a coarse level whole first (as the terrain's start, COARSE_FIRST_TILES). */
const COARSE_FIRST_TILES = 64;

/** Uploads made per slice of the main thread (each tile with its mipmaps, about half a millisecond). */
const UPLOAD_SLICE_MS = 6;

/** Arrivals shown at most this often: one map for several tiles. */
const REMAP_MS = 100;

/** Rounding allowed on a cell line, in cells (the grid's affine is not exact in binary). */
const GRID_EPS = 1e-7;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/**
 * The overlay grid at `level` (tile units: x from 180°W, y from 90°N, square tiles 360° / 2^level a side:
 * WMSOverlayRenderer._tilesForBounds) as an affine of a terrain's mosaic pixels at its committed zoom:
 * x = cx + mosaic.x × sx, y = cy + mosaic.y × sy. The terrain's own rule for a mosaic pixel's place
 * (commitMeshGeo): its alignment shift, its square mosaic's rows centred.
 * @param {{metadata: Object, tileSize: number, alignmentOffset?: {x: number, y: number}}} dem
 * @param {number} zoom - The terrain's committed zoom
 * @param {number} level - The overlay grid's level
 * @returns {{cx: number, sx: number, cy: number, sy: number}}
 */
export function drapeAffine(dem, zoom, level) {
    const md = dem.metadata;
    const mosaic = dem.tileSize * 2 ** zoom;
    const ms = mosaic / md.width; // mosaic pixels per source column
    const ax = Math.round((dem.alignmentOffset?.x || 0) * ms);
    const ay = Math.round((dem.alignmentOffset?.y || 0) * ms);
    const offY = (mosaic - md.height * ms) / 2;
    const k = 2 ** level / 360;
    const sx = (md.resX * k) / ms;
    const sy = (-md.resY * k) / ms;
    return { cx: (md.minX + 180) * k - ax * sx, sx, cy: (90 - md.maxY) * k - (ay + offY) * sy, sy };
}

/**
 * The cells of the overlay grid at `level` under a box of its coordinates: columns as they run (past ±180°
 * a column repeats: its tile is column mod 2^level), rows within the world.
 * @returns {{x0: number, y0: number, cols: number, rows: number}|null}
 */
export function gridWindow(level, gx0, gy0, gx1, gy1) {
    const rows = 2 ** (level - 1);
    // An edge on a cell line, give or take the grid's rounding (its divisions by 86400 columns), takes no
    // cell beyond it
    const x0 = Math.floor(gx0 + GRID_EPS);
    const x1 = Math.ceil(gx1 - GRID_EPS) - 1;
    const y0 = Math.max(0, Math.floor(gy0 + GRID_EPS));
    const y1 = Math.min(rows - 1, Math.ceil(gy1 - GRID_EPS) - 1);
    if (!(x1 >= x0 && y1 >= y0)) return null;
    return { x0, y0, cols: x1 - x0 + 1, rows: y1 - y0 + 1 };
}

/**
 * Each layer's level for a view: Data Resolution's pick, else one finer than the terrain's committed zoom
 * (Kaveh 2026-11-13, "GEBCO's plus 1"), within the layer's levels; then lowered together, the finest first,
 * until their tiles fit the room (Kaveh 2026-11-14: 512 MB with mipmaps, the whole world at level 5).
 * @param {number} zoom - The terrain's committed zoom
 * @param {{maxZoom: number, pick?: number|null, count: (level: number) => number}[]} layers
 * @param {number} room - Tiles the atlas may hold for them
 * @returns {number[]} A level per layer
 */
export function drapeLevels(zoom, layers, room) {
    const levels = layers.map((l) => clamp(l.pick ?? zoom + 1, MIN_LEVEL, Math.max(MIN_LEVEL, l.maxZoom)));
    for (;;) {
        let total = 0;
        layers.forEach((l, i) => (total += l.count(levels[i])));
        const top = Math.max(...levels);
        if (total <= room || top <= MIN_LEVEL) return levels;
        for (let i = 0; i < levels.length; i++) if (levels[i] === top) levels[i]--;
    }
}

/**
 * One layer's map over a window at its level, `row0` rows down in `data` (`width` texels a row, 4 floats
 * each): its tile's slot; else its nearest parent held (never above MIN_LEVEL) and the levels up to it; else
 * none (-1, -1). None where the layer has no tile (outside its box, a gap in its pyramid): nothing drawn
 * there, never a parent's colours.
 * @param {Float32Array} data
 * @param {number} width - Texels a row of the map
 * @param {number} row0 - The layer's first row
 * @param {{x0: number, y0: number, cols: number, rows: number}} win
 * @param {number} level
 * @param {(level: number, x: number, y: number) => number} slotOf - A tile's slot (x within the world), -1 when not held
 * @param {(level: number, x: number, y: number) => boolean} has - Whether the layer has that tile
 * @param {Set<number>} [used] - Receives the slots the map shows
 */
export function fillDrapeMap(data, width, row0, win, level, slotOf, has, used) {
    const n = 2 ** level;
    for (let r = 0; r < win.rows; r++) {
        const y = win.y0 + r;
        for (let c = 0; c < win.cols; c++) {
            const x = (((win.x0 + c) % n) + n) % n;
            let slot = -1;
            let parent = -1;
            let up = 0;
            if (has(level, x, y)) {
                slot = slotOf(level, x, y);
                for (let p = level - 1; slot < 0 && p >= MIN_LEVEL; p--) {
                    const d = level - p;
                    const s = slotOf(p, x >> d, y >> d);
                    if (s >= 0) {
                        parent = s;
                        up = d;
                        break;
                    }
                }
            }
            const o = ((row0 + r) * width + c) * 4;
            data[o] = slot;
            data[o + 1] = parent;
            data[o + 2] = up;
            data[o + 3] = 0;
            if (used) {
                if (slot >= 0) used.add(slot);
                if (parent >= 0) used.add(parent);
            }
        }
    }
}

/** An overlay grid tile as the layers' renderers take it: level, column, row and its box (degrees). */
function gridTile(z, x, y) {
    const span = 360 / 2 ** z;
    const west = -180 + x * span;
    const north = 90 - y * span;
    return { z, x, y, bbox: { west, east: west + span, south: north - span, north } };
}

/** The grid coordinates of a box in degrees at a level (x from 180°W, y from 90°N). */
function boxAt(level, box, margin = 0) {
    const k = 2 ** level / 360;
    return [
        (box.west + 180) * k - margin,
        (90 - box.north) * k - margin,
        (box.east + 180) * k + margin,
        (90 - box.south) * k + margin,
    ];
}

/**
 * The draped tiles of one terrain renderer (DEMTileRenderer): its layers (WmsLayer, bottom to top), its
 * atlas, its maps. WmsLayer makes one while a terrain's shown draped layers are all tiled and its plane is
 * drawn from its GPU atlas.
 */
export class DrapeTiles {
    /**
     * @param {Object} dem - The terrain renderer
     * @param {{atlasFor?: (dem: Object) => Object|null, reads?: (dem: Object) => boolean, onLost?: () => void}} [options]
     *   atlasFor: its tile atlas (default: the WebGL canvas's DrapeAtlas); reads: whether its plane still reads
     *   draped tiles; onLost: called when it does not (a render on the CPU) or has no atlas
     */
    constructor(dem, { atlasFor = (d) => drapeAtlasFor(d._webgl), reads = () => true, onLost = null } = {}) {
        this.dem = dem;
        this._atlasFor = atlasFor;
        this._reads = reads;
        this.onLost = onLost;
        this.layers = [];
        this.atlas = null;
        this._plan = null; // the last commit's: frame, level of reference, per layer its level and windows
        this._mapData = null;
        this._mapTex = null;
        this._uploads = []; // tiles to upload: {layer, key, image}
        this._queued = new Set(); // their keys
        this._uploadTimer = null;
        this._remapTimer = null;
        this._commitQueued = false;
        this._disposed = false;
    }

    /** The layers it draws, bottom to top; none hands the terrain back to its single picture. */
    show(layers) {
        this.layers = layers.slice(0, DRAPE_MAX_LAYERS);
        if (!this.layers.length) {
            this._release();
            return;
        }
        this.commit();
    }

    /** The terrain committed, or a layer changed: planned again at the end of this task (one plan for several asks). */
    commit() {
        if (this._commitQueued || this._disposed) return;
        this._commitQueued = true;
        queueMicrotask(() => {
            this._commitQueued = false;
            this._commitNow();
        });
    }

    /** A layer's opacity changed, or tiles were uploaded: the maps and the terrain's uniforms again. */
    remap() {
        if (this._remapTimer || this._disposed) return;
        this._remapTimer = setTimeout(() => {
            this._remapTimer = null;
            this._remapNow();
        }, 0);
    }

    /**
     * A tile one of its layers asked for arrived: uploaded in the next slice.
     * @param {Object} layer - The WmsLayer
     * @param {{z: number, x: number, y: number}} tile
     * @param {HTMLImageElement|HTMLCanvasElement} image
     */
    arrived(layer, tile, image) {
        if (this._disposed || !this.layers.includes(layer)) return;
        this._queue(layer, this._key(layer, tile.z, tile.x, tile.y), image);
    }

    /** The atlas key of a layer's tile: its dataset and its renderer's own key (style, time, elevation in it). */
    _key(layer, z, x, y) {
        return `${layer.dataset.id}|${layer.renderer._tileKey(z, x, y)}`;
    }

    /** Whether a layer has a tile: within its box, not a gap its pyramid's index knows. */
    _has(layer, z, x, y) {
        const r = layer.renderer;
        const t = gridTile(z, x, y);
        const b = r.bbox;
        if (b && (t.bbox.east <= b.west || t.bbox.west >= b.east || t.bbox.north <= b.south || t.bbox.south >= b.north))
            return false;
        return !r._knownEmpty(t);
    }

    /** The tiles a layer has in a window, as many as there are (counted once per level for the fit). */
    _count(layer, level, win) {
        if (!win) return 0;
        const n = 2 ** level;
        let count = 0;
        for (let r = 0; r < win.rows; r++) {
            for (let c = 0; c < Math.min(win.cols, n); c++) {
                if (this._has(layer, level, (((win.x0 + c) % n) + n) % n, win.y0 + r)) count++;
            }
        }
        return count;
    }

    _commitNow() {
        if (this._disposed || !this.layers.length) return;
        const dem = this.dem;
        // On the globe the terrain draws its globe's picture; the plane's maps wait
        if (dem.projection === 'spherical') return;
        if (!this._reads(dem)) {
            this.onLost?.();
            return;
        }
        const frame = dem.drapeFrame?.();
        if (!frame) return; // before the terrain's first commit
        const atlas = (this.atlas ??= this._atlasFor(dem));
        if (!atlas) {
            this.onLost?.();
            return;
        }
        // The plane's window (the maps) and the view's, one cell around it (what is counted and fetched)
        const planeAt = (level) => {
            const a = drapeAffine(dem, frame.zoom, level);
            const x1 = frame.x + frame.size;
            const y1 = frame.y + frame.size;
            return gridWindow(level, a.cx + frame.x * a.sx, a.cy + frame.y * a.sy, a.cx + x1 * a.sx, a.cy + y1 * a.sy);
        };
        const view = this.layers[0]._view;
        const viewAt = (level) =>
            view
                ? gridWindow(
                      level,
                      ...boxAt(
                          level,
                          { west: view.lonMin, east: view.lonMax, south: view.latMin, north: view.latMax },
                          1
                      )
                  )
                : planeAt(level);
        const counted = new Map();
        const levels = drapeLevels(
            frame.zoom,
            this.layers.map((layer) => ({
                maxZoom: layer.renderer.maxZoom,
                pick: layer.renderer._userZoom,
                count: (level) => {
                    const key = `${layer.dataset.id}/${level}`;
                    if (!counted.has(key)) counted.set(key, this._count(layer, level, viewAt(level)));
                    return counted.get(key);
                },
            })),
            atlas.capacity - HEADROOM
        );
        const reference = Math.max(...levels);
        this._plan = {
            frame,
            reference,
            layers: this.layers.map((layer, i) => ({ layer, level: levels[i], plane: planeAt(levels[i]) })),
        };
        const centre = view ? { lon: (view.lonMin + view.lonMax) / 2, lat: (view.latMin + view.latMax) / 2 } : null;
        this.layers.forEach((layer, i) =>
            this._request(layer, levels[i], viewAt, centre, (lv) => counted.get(`${layer.dataset.id}/${lv}`))
        );
        this._remapNow();
    }

    /**
     * Ask a layer for the tiles under the view at its level: held ones nothing, ones its renderer keeps
     * uploaded, the rest fetched; more than COARSE_FIRST_TILES to fetch, a coarse level's whole first.
     */
    _request(layer, level, viewAt, centre, countAt) {
        const atlas = this.atlas;
        const r = layer.renderer;
        const missing = (lv) => {
            const win = viewAt(lv);
            if (!win) return [];
            const n = 2 ** lv;
            const out = [];
            for (let row = 0; row < win.rows; row++) {
                for (let c = 0; c < Math.min(win.cols, n); c++) {
                    const x = (((win.x0 + c) % n) + n) % n;
                    const y = win.y0 + row;
                    if (!this._has(layer, lv, x, y)) continue;
                    const key = this._key(layer, lv, x, y);
                    if (atlas.has(key) || this._queued.has(key)) continue;
                    const image = r.cachedTile(lv, x, y);
                    if (image) this._queue(layer, key, image);
                    else out.push(gridTile(lv, x, y));
                }
            }
            return out;
        };
        const nearFirst = (tiles) => {
            if (!centre) return tiles;
            const d = (t) => {
                let dx = (t.bbox.west + t.bbox.east) / 2 - centre.lon;
                if (dx > 180) dx -= 360;
                else if (dx < -180) dx += 360;
                const dy = (t.bbox.south + t.bbox.north) / 2 - centre.lat;
                return dx * dx + dy * dy;
            };
            return tiles
                .map((t) => [d(t), t])
                .sort((a, b) => a[0] - b[0])
                .map((e) => e[1]);
        };
        let order = nearFirst(missing(level));
        if (order.length > COARSE_FIRST_TILES) {
            // The finest coarser level of at most COARSE_FIRST_TILES under the view, whole first
            for (let lv = level - 1; lv >= MIN_LEVEL; lv--) {
                const count = countAt(lv) ?? this._count(layer, lv, viewAt(lv));
                if (count <= COARSE_FIRST_TILES) {
                    order = [...nearFirst(missing(lv)), ...order];
                    break;
                }
            }
        }
        const view = layer._view;
        const bounds = view ? { west: view.lonMin, east: view.lonMax, south: view.latMin, north: view.latMax } : null;
        r.requestTiles(order, bounds);
    }

    /** Queue a tile's upload; uploads run in slices of the main thread. */
    _queue(layer, key, image) {
        if (this._queued.has(key)) return;
        this._queued.add(key);
        this._uploads.push({ layer, key, image });
        this._uploadTimer ??= setTimeout(() => this._pump(), 0);
    }

    /** Upload queued tiles for a slice of the main thread, then show them (the maps again). */
    _pump() {
        this._uploadTimer = null;
        if (this._disposed || !this.atlas) return;
        const start = performance.now();
        let uploaded = 0;
        while (this._uploads.length && performance.now() - start < UPLOAD_SLICE_MS) {
            const { layer, key, image } = this._uploads.shift();
            this._queued.delete(key);
            if (!this.layers.includes(layer)) continue;
            if (this.atlas.upload(key, image) >= 0) uploaded++;
        }
        if (this._uploads.length) this._uploadTimer = setTimeout(() => this._pump(), 0);
        if (uploaded && !this._remapTimer) {
            this._remapTimer = setTimeout(
                () => {
                    this._remapTimer = null;
                    this._remapNow();
                },
                this._uploads.length ? REMAP_MS : 0
            );
        }
    }

    /** The maps from the atlas as it holds the tiles now, handed to the terrain with the layers' opacities. */
    _remapNow() {
        const plan = this._plan;
        if (this._disposed || !plan || !this.atlas || !this.layers.length) return;
        if (this.dem.projection === 'spherical') return;
        const atlas = this.atlas;
        const parts = plan.layers.filter((p) => p.plane && this.layers.includes(p.layer));
        const width = Math.max(1, ...parts.map((p) => p.plane.cols));
        const height = Math.max(
            1,
            parts.reduce((n, p) => n + p.plane.rows, 0)
        );
        if (!this._mapTex || this._mapTex.image.width !== width || this._mapTex.image.height !== height) {
            this._mapTex?.dispose();
            this._mapData = new Float32Array(width * height * 4);
            this._mapTex = new THREE.DataTexture(this._mapData, width, height, THREE.RGBAFormat, THREE.FloatType);
            this._mapTex.minFilter = THREE.NearestFilter;
            this._mapTex.magFilter = THREE.NearestFilter;
            this._mapTex.generateMipmaps = false;
            this._mapTex.flipY = false;
        }
        const used = new Set();
        const layers = [];
        let row = 0;
        for (const p of parts) {
            const { layer, level, plane } = p;
            fillDrapeMap(
                this._mapData,
                width,
                row,
                plane,
                level,
                (lv, x, y) => atlas.slot(this._key(layer, lv, x, y)),
                (lv, x, y) => this._has(layer, lv, x, y),
                used
            );
            layers.push({
                x0: plane.x0,
                y0: plane.y0,
                cols: plane.cols,
                rows: plane.rows,
                row,
                scale: 2 ** (level - plan.reference),
                opacity: layer._drapeOpacity(),
            });
            row += plane.rows;
        }
        atlas.pin(this, used);
        this._mapTex.needsUpdate = true;
        const a = drapeAffine(this.dem, plan.frame.zoom, plan.reference);
        this.dem.setDrapeTiles({
            atlas: atlas.texture,
            map: this._mapTex,
            affine: [a.cx, a.sx, a.cy, a.sy],
            layers,
            keepsGround: !!this.layers[0].renderer.transparent,
        });
        this.layers[0].renderer.onDrawn?.();
    }

    /** The levels it drapes now, per layer (Data Info, tests). */
    get levels() {
        return this._plan?.layers.map((p) => p.level) ?? [];
    }

    /** Nothing draped any more: the terrain's shader back to its single picture, the atlas's slots free. */
    _release() {
        clearTimeout(this._uploadTimer);
        clearTimeout(this._remapTimer);
        this._uploadTimer = this._remapTimer = null;
        this._uploads.length = 0;
        this._queued.clear();
        this._plan = null;
        this.atlas?.unpin(this);
        this.dem.setDrapeTiles?.(null);
    }

    dispose() {
        this._release();
        this._disposed = true;
        this.layers = [];
        this._mapTex?.dispose();
        this._mapTex = null;
        this._mapData = null;
    }
}
