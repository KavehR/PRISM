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
 * On the globe (Kaveh 2026-11-14, "Globe too, after the plane") the same: each
 * layer's whole box at the globe's level plus one (the whole world at level 5),
 * the tiles facing the camera asked for first, found in the globe's shader from
 * the fragment's longitude and latitude. One atlas and the same keys: tiles
 * carry over between the plane and the globe. A globe drawn as the plane's
 * engine over its box (the terrain's patch, globePatch) reads them as the plane.
 *
 * On the globe's Quadtree (Kaveh 2026-11-21, "Globe Quadtree" phase 3, "Drawn
 * level − 2") each point reads each layer two levels coarser than the level it
 * is drawn at (its node's mesh level; inside a held pick's box the pick),
 * within its levels (a Data Resolution pick acts through the level drawn, not
 * the layers' copy of it: Kaveh 2026-11-21, "Through the level drawn"): the nodes' tiles
 * per layer and level, a band of the map each (as the terrain's page table),
 * lowered together by one shift until they fit the atlas, asked for from the
 * middle of the screen out (a coarse level whole first when there are many),
 * found in the quadtree's shader from the point's own longitude and latitude.
 * The same on the plane's Quadtree (Kaveh 2026-11-20, phase 5: its nodes laid
 * flat, their points found alike).
 *
 * @license MIT
 */
import * as THREE from 'three';
import { drapeAtlasFor } from '../rendering/DrapeAtlas.js';
import { FADE_NONE, TileFades, packBefore } from '../rendering/tileFade.js';
import { DRAPE_LEVELS, DRAPE_MAP_WIDTH, drawnParts } from '../rendering/renderers/GlobeQuadtree.js';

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

/**
 * The globe's Quadtree's nodes followed at most this often (its last nodes always): moving, it commits a frame, and
 * a plan cost 6 ms a frame at Alps 3,000 km (Kaveh 2026-11-21, phase 4). Meanwhile new nodes read a coarser band.
 */
const QUADTREE_REPLAN_MS = 100;

/** Rounding allowed on a cell line, in cells (the grid's affine is not exact in binary). */
const GRID_EPS = 1e-7;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/**
 * Whether the terrain keeps its colours under the bottom layer: a transparent one, or one drawn on land only (Kaveh
 * 2026-11-24, "On land only": the sea in the terrain's depth colours); else black under it, as its picture's ground
 * @param {Object} layer - The bottom draped layer (WmsLayer)
 * @returns {boolean}
 */
function keepsGround(layer) {
    return !!layer.renderer.transparent || layer.landOnly === true;
}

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
 * The overlay grid at `level` as an affine of the globe's longitude and latitude (degrees):
 * x = cx + lon × sx, y = cy + lat × sy.
 * @param {number} level
 * @returns {{cx: number, sx: number, cy: number, sy: number}}
 */
export function globeAffine(level) {
    const k = 2 ** level / 360;
    return { cx: 180 * k, sx: k, cy: 90 * k, sy: -k };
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
            drapeCell(data, ((row0 + r) * width + c) * 4, level, (((win.x0 + c) % n) + n) % n, y, slotOf, has, used);
        }
    }
}

/**
 * One cell of a map at `o` in `data`: its tile's slot; else its nearest parent held (never above MIN_LEVEL) and the
 * levels up to it; else none (-1, -1); none where the layer has no tile. The quadtree's map (`fade` given, null for
 * none) also its fade (Kaveh 2026-11-23, "a cheap fade": tileFade.js): its start, and while it fades the tile it read
 * before (an own read's in g and b, a borrowed read's packed in r)
 * @param {Function|null} [fade] - (level, x, y, read: {slot, up}) => ({start, slot, up}|null)
 */
function drapeCell(data, o, level, x, y, slotOf, has, used, fade = undefined) {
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
    data[o] = slot;
    data[o + 1] = parent;
    data[o + 2] = up;
    data[o + 3] = fade === undefined ? 0 : FADE_NONE;
    if (used) {
        if (slot >= 0) used.add(slot);
        if (parent >= 0) used.add(parent);
    }
    if (!fade || (slot < 0 && parent < 0)) return;
    const f = fade(level, x, y, slot >= 0 ? { slot, up: 0 } : { slot: parent, up });
    if (!f) return;
    data[o + 3] = f.start;
    if (f.slot < 0) return;
    if (slot >= 0) {
        data[o + 1] = f.slot;
        data[o + 2] = f.up;
    } else {
        data[o] = packBefore(f.slot, f.up);
    }
    used?.add(f.slot);
}

/**
 * A layer's drape level at a point of the globe's Quadtree (Kaveh 2026-11-21, "Drawn level − 2"): two coarser than
 * the level the point is drawn at, lowered by the shift, within its levels. A Data Resolution pick acts through the
 * level drawn (held round the middle, the mesh three past it elsewhere), never the layers' copy of it ("Through the
 * level drawn"). The quadtree's shader (qtDrapeTiles) finds the same.
 * @param {number} drawn - The level the point is drawn at (its node's mesh level, a held pick inside its box)
 * @param {{min: number, max: number}} layer
 * @param {number} [shift] - Levels every point is lowered by (the fit)
 * @returns {number}
 */
export function quadtreeDrapeLevel(drawn, layer, shift = 0) {
    return clamp(drawn - 2 - shift, layer.min, layer.max);
}

/**
 * The tiles each layer is read at over the ground the quadtree draws (drawnParts: per part its drawn level and its box
 * in degrees), at a shift: per layer, per level, the tiles it has there (y × 2^level + x, columns within the world)
 * @param {{level: number, w: number, e: number, s: number, n: number}[]} parts
 * @param {{min: number, max: number, has: (level: number, x: number, y: number) => boolean}[]} layers
 * @param {number} [shift]
 * @returns {Map<number, Set<number>>[]} Per layer
 */
export function quadtreeDrapeTiles(parts, layers, shift = 0) {
    return layers.map((layer) => {
        const byLevel = new Map();
        const none = new Set(); // cells it has no tile at, asked once
        for (const part of parts) {
            const level = quadtreeDrapeLevel(part.level, layer, shift);
            const win = gridWindow(
                level,
                ...boxAt(level, { west: part.w, east: part.e, south: part.s, north: part.n })
            );
            if (!win) continue;
            const n = 2 ** level;
            let keys = byLevel.get(level);
            for (let r = 0; r < win.rows; r++) {
                const y = win.y0 + r;
                for (let c = 0; c < Math.min(win.cols, n); c++) {
                    const x = (((win.x0 + c) % n) + n) % n;
                    const key = y * n + x;
                    if (keys?.has(key)) continue;
                    const id = level * 2 ** 24 + key;
                    if (none.has(id)) continue;
                    if (!layer.has(level, x, y)) {
                        none.add(id);
                        continue;
                    }
                    if (!keys) byLevel.set(level, (keys = new Set()));
                    keys.add(key);
                }
            }
        }
        return byLevel;
    });
}

/**
 * The shift that fits every layer's quadtree tiles in the atlas, lowered together as drapeLevels: every point's level
 * lowered by one level at a time until their count fits the room or none can go lower; the layers' own finest levels
 * hold until the lowered level passes under them, so the finest go first
 * @param {Object[]} parts - drawnParts
 * @param {Object[]} layers - As quadtreeDrapeTiles
 * @param {number} room - Tiles the atlas may hold for them
 * @returns {{shift: number, tiles: Map<number, Set<number>>[], total: number}}
 */
export function quadtreeDrapeFit(parts, layers, room) {
    for (let shift = 0; ; shift++) {
        const tiles = quadtreeDrapeTiles(parts, layers, shift);
        let total = 0;
        let top = MIN_LEVEL;
        for (const byLevel of tiles) {
            for (const [level, keys] of byLevel) {
                total += keys.size;
                if (keys.size && level > top) top = level;
            }
        }
        if (total <= room || top <= MIN_LEVEL) return { shift, tiles, total };
    }
}

/**
 * A level's band of a layer's tiles (y × 2^level + x): its first column and row, its columns and rows; columns round
 * the world by the shortest way (past the widest gap between them)
 * @param {number} level
 * @param {Iterable<number>} keys
 * @returns {{x0: number, y0: number, w: number, h: number}}
 */
export function drapeBand(level, keys) {
    const n = 2 ** level;
    let y0 = Infinity;
    let y1 = -Infinity;
    const columns = new Set();
    for (const k of keys) {
        const y = Math.floor(k / n);
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
        columns.add(k % n);
    }
    const cols = [...columns].sort((a, b) => a - b);
    let gap = cols[0] + n - cols[cols.length - 1];
    let x0 = cols[0];
    for (let i = 1; i < cols.length; i++) {
        if (cols[i] - cols[i - 1] > gap) {
            gap = cols[i] - cols[i - 1];
            x0 = cols[i];
        }
    }
    return { x0, y0, w: n - gap + 1, h: y1 - y0 + 1 };
}

/**
 * The quadtree's map laid out: a head texel per layer and level (DRAPE_MAX_LAYERS × DRAPE_LEVELS), then each layer's
 * bands one after the other
 * @param {Map<number, {w: number, h: number}>[]} bands - Per layer, by level
 * @returns {{starts: Map<number, number>[], total: number}} Each band's first texel; the texels in all
 */
export function quadtreeDrapeLayout(bands) {
    let total = DRAPE_MAX_LAYERS * DRAPE_LEVELS;
    const starts = bands.map((byLevel) => {
        const s = new Map();
        for (const [level, b] of byLevel) {
            s.set(level, total);
            total += b.w * b.h;
        }
        return s;
    });
    return { starts, total };
}

/**
 * The quadtree's map (GlobeQuadtree's qtDrapeTiles reads it): per layer i and level l the head texel i ×
 * DRAPE_LEVELS + l (its band's first column + first row × 4096, columns, rows, first texel; none: zeros), then each
 * band's texels row-major, a cell each (its tile's slot, else its nearest parent's and the levels up, none where the
 * layer has no tile; its fade: drapeCell)
 * @param {Float32Array} data
 * @param {Map<number, {x0: number, y0: number, w: number, h: number}>[]} bands - Per layer, by level
 * @param {Map<number, number>[]} starts - quadtreeDrapeLayout's
 * @param {(i: number, level: number, x: number, y: number) => number} slotOf - Layer i's tile slot, -1 when not held
 * @param {(i: number, level: number, x: number, y: number) => boolean} has - Whether layer i has that tile
 * @param {Set<number>} [used] - Receives the slots the map shows
 * @param {Function} [fades] - (i, level, x, y, read) => fade, as drapeCell's with the layer first; none: no fades
 */
export function fillQuadtreeDrapeMap(data, bands, starts, slotOf, has, used, fades = null) {
    data.fill(0, 0, DRAPE_MAX_LAYERS * DRAPE_LEVELS * 4);
    bands.forEach((byLevel, i) => {
        const slotOfI = (level, x, y) => slotOf(i, level, x, y);
        const hasI = (level, x, y) => has(i, level, x, y);
        const fadeI = fades ? (level, x, y, read) => fades(i, level, x, y, read) : null;
        for (const [level, b] of byLevel) {
            const start = starts[i].get(level);
            const head = (i * DRAPE_LEVELS + level) * 4;
            data[head] = b.x0 + b.y0 * 4096;
            data[head + 1] = b.w;
            data[head + 2] = b.h;
            data[head + 3] = start;
            const n = 2 ** level;
            for (let r = 0; r < b.h; r++) {
                for (let c = 0; c < b.w; c++) {
                    const o = (start + r * b.w + c) * 4;
                    drapeCell(data, o, level, (b.x0 + c) % n, b.y0 + r, slotOfI, hasI, used, fadeI);
                }
            }
        }
    });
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

/** Tiles nearest a point first (degrees; columns round the world); as they are without one */
function nearestFirst(tiles, centre) {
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
}

/** A layer's box on the globe: within the world, as its globe picture's (WMSOverlayRenderer.refreshGlobe). */
function globeBox(bbox) {
    return {
        west: Math.max(-180, bbox?.west ?? -180),
        east: Math.min(180, bbox?.east ?? 180),
        south: Math.max(-90, bbox?.south ?? -90),
        north: Math.min(90, bbox?.north ?? 90),
    };
}

/**
 * The draped tiles of one terrain renderer (DEMTileRenderer): its layers (WmsLayer, bottom to top), its
 * atlas, its maps. WmsLayer makes one while a terrain's shown draped layers are all tiled and it reads them
 * in the projection shown: its plane drawn from its GPU atlas, or its globe.
 */
export class DrapeTiles {
    /**
     * @param {Object} dem - The terrain renderer
     * @param {{atlasFor?: (dem: Object) => Object|null, reads?: (dem: Object) => boolean, onLost?: () => void}} [options]
     *   atlasFor: its tile atlas (default: the WebGL canvas's DrapeAtlas); reads: whether it still reads draped
     *   tiles in the projection shown; onLost: called when it does not (a render on the CPU) or has no atlas
     */
    constructor(dem, { atlasFor = (d) => drapeAtlasFor(d._webgl), reads = () => true, onLost = null } = {}) {
        this.dem = dem;
        this._atlasFor = atlasFor;
        this._reads = reads;
        this.onLost = onLost;
        this.layers = [];
        this.atlas = null;
        // The last commit's: its mode ('plane', 'globe', 'quadtree'); globe or frame, level of reference, per layer its
        // level and window; on the quadtree the nodes it was made for, the shift, per layer its tiles and bands by level
        this._plan = null;
        this._mapData = null;
        this._mapTex = null;
        this._qtData = null; // the quadtree's map: head texels, then bands
        this._qtTex = null;
        this._uploads = []; // tiles to upload: {layer, key, image}
        this._queued = new Set(); // their keys
        // The quadtree's map's fades (Kaveh 2026-11-23, "a cheap fade": tileFade.js) and the layers its last map drew
        this._fades = new TileFades();
        this._fadeLayers = new Set();
        this._uploadTimer = null;
        this._remapTimer = null;
        this._commitQueued = false;
        this._forced = false; // a commit asked other than by the terrain's notice
        // The quadtree's last plan made when, and the plan for its last nodes waiting (QUADTREE_REPLAN_MS)
        this._replannedAt = -Infinity;
        this._replanTimer = null;
        this._generation = -1; // its atlas's (DrapeAtlas.generation): another, the tiles it held are gone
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

    /**
     * The terrain committed, or a layer changed: planned again at the end of this task (one plan for several asks).
     * @param {boolean} [fromTerrain] - The terrain's notice of new tiles: the quadtree's plan kept while its nodes are
     *   (it commits on every height tile it shows); anything else plans again (a layer's level, its index read, a retry)
     */
    commit(fromTerrain = false) {
        if (this._disposed) return;
        if (!fromTerrain) this._forced = true;
        if (this._commitQueued) return;
        this._commitQueued = true;
        queueMicrotask(() => {
            this._commitQueued = false;
            this._commitNow();
        });
    }

    /** A layer's opacity or recolouring changed, or tiles were uploaded: the maps and the terrain's uniforms again. */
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

    /**
     * How its terrain draws what it reads now: 'quadtree' (its Quadtree, globe or plane, per point levels), 'globe' (the
     * whole sphere), else 'plane' (the plane's engine: the plane, or the globe's patch, globePatch)
     */
    _mode() {
        const dem = this.dem;
        // The quadtree on either projection (laid flat on the plane from phase 5): each point at its own level
        if (dem._quadtree) return 'quadtree';
        if (dem.projection !== 'spherical') return 'plane';
        return dem._patch ? 'plane' : 'globe';
    }

    _commitNow() {
        if (this._disposed || !this.layers.length) return;
        const forced = this._forced;
        this._forced = false;
        const dem = this.dem;
        if (!this._reads(dem)) {
            this.onLost?.();
            return;
        }
        const mode = this._mode();
        // The globe's quadtree: each point at its own level (Kaveh 2026-11-21, "Drawn level − 2")
        if (mode === 'quadtree') {
            const atlas = this._ownAtlas();
            if (atlas) this._commitQuadtree(atlas, forced);
            return;
        }
        // The whole sphere reads its own; the globe's patch is the plane's engine (globePatch)
        if (mode === 'globe') {
            const atlas = this._ownAtlas();
            if (atlas) this._commitGlobe(atlas);
            return;
        }
        const frame = dem.drapeFrame?.();
        if (!frame) return; // before the terrain's first commit
        const atlas = this._ownAtlas();
        if (!atlas) return;
        // The plane's window (the maps) and the view's, one cell around it (what is counted and fetched)
        const planeAt = (level) => {
            const a = drapeAffine(dem, frame.zoom, level);
            const x1 = frame.x + frame.size;
            const y1 = frame.y + frame.size;
            return gridWindow(level, a.cx + frame.x * a.sx, a.cy + frame.y * a.sy, a.cx + x1 * a.sx, a.cy + y1 * a.sy);
        };
        // The view: the plane's, on the globe's patch the globe's box (east past 180° across it)
        const view = dem._patch ? (dem._patchView ?? null) : this.layers[0]._view;
        const viewBox = view ? { west: view.lonMin, east: view.lonMax, south: view.latMin, north: view.latMax } : null;
        const viewAt = (level) => (viewBox ? gridWindow(level, ...boxAt(level, viewBox, 1)) : planeAt(level));
        const counted = new Map();
        const countAt = (layer, level) => {
            const key = `${layer.dataset.id}/${level}`;
            if (!counted.has(key)) counted.set(key, this._count(layer, level, viewAt(level)));
            return counted.get(key);
        };
        const levels = drapeLevels(
            frame.zoom,
            this.layers.map((layer) => ({
                maxZoom: layer.renderer.maxZoom,
                pick: layer.renderer._userZoom,
                count: (level) => countAt(layer, level),
            })),
            atlas.capacity - HEADROOM
        );
        this._plan = {
            mode: 'plane',
            frame,
            reference: Math.max(...levels),
            layers: this.layers.map((layer, i) => ({ layer, level: levels[i], win: planeAt(levels[i]) })),
        };
        const centre = view ? { lon: (view.lonMin + view.lonMax) / 2, lat: (view.latMin + view.latMax) / 2 } : null;
        this.layers.forEach((layer, i) =>
            this._request(layer, levels[i], viewAt, centre, (lv) => countAt(layer, lv), viewBox)
        );
        this._remapNow();
    }

    /**
     * The globe: each layer's whole box at the globe's level plus one (Data Resolution's pick instead), lowered
     * together until they fit (the whole world at level 5); the tiles nearest the point facing the camera first.
     * @param {Object} atlas
     */
    _commitGlobe(atlas) {
        const zoom = this.dem.globeLevel?.();
        if (!Number.isFinite(zoom)) return;
        const windows = new Map();
        const windowAt = (layer, level) => {
            const key = `${layer.dataset.id}/${level}`;
            if (!windows.has(key)) windows.set(key, gridWindow(level, ...boxAt(level, globeBox(layer.renderer.bbox))));
            return windows.get(key);
        };
        const counted = new Map();
        const countAt = (layer, level) => {
            const key = `${layer.dataset.id}/${level}`;
            if (!counted.has(key)) counted.set(key, this._count(layer, level, windowAt(layer, level)));
            return counted.get(key);
        };
        const levels = drapeLevels(
            zoom,
            this.layers.map((layer) => ({
                maxZoom: layer.renderer.maxZoom,
                pick: layer.renderer._userZoom,
                count: (level) => countAt(layer, level),
            })),
            atlas.capacity - HEADROOM
        );
        this._plan = {
            mode: 'globe',
            globe: true,
            reference: Math.max(...levels),
            layers: this.layers.map((layer, i) => ({ layer, level: levels[i], win: windowAt(layer, levels[i]) })),
        };
        const centre = this._facing();
        this.layers.forEach((layer, i) =>
            this._request(
                layer,
                levels[i],
                (lv) => windowAt(layer, lv),
                centre,
                (lv) => countAt(layer, lv),
                globeBox(layer.renderer.bbox)
            )
        );
        this._remapNow();
    }

    /**
     * The globe's Quadtree (Kaveh 2026-11-21, "Drawn level − 2"): over the ground its nodes draw, each layer's tiles at
     * each point's drape level (quadtreeDrapeLevel), lowered together until they fit the atlas; asked for from the
     * middle of the screen out. Kept while the quadtree draws the same nodes (it commits on every height tile).
     * @param {Object} atlas
     * @param {boolean} forced - Planned again even for the same nodes
     */
    _commitQuadtree(atlas, forced) {
        const nodes = this.dem._globeQuadtree?.drapeNodes?.();
        // Nothing drawn yet: its first commit plans
        if (!nodes) {
            this._plan = null;
            return;
        }
        const specs = this.layers.map((layer) => this._spec(layer));
        const was = this._plan;
        const sameLayers =
            was?.mode === 'quadtree' &&
            was.layers.length === specs.length &&
            was.layers.every((p, i) => p.layer === this.layers[i] && p.spec.max === specs[i].max);
        const same = sameLayers && was.leaves === nodes.leaves && was.nodePlan === nodes.plan;
        if (same && !forced) return;
        // Its nodes alone changed: planned again at most every QUADTREE_REPLAN_MS, the last change always
        if (sameLayers && !forced) {
            const wait = this._replannedAt + QUADTREE_REPLAN_MS - performance.now();
            if (wait > 0) {
                this._replanTimer ??= setTimeout(() => {
                    this._replanTimer = null;
                    this.commit(true);
                }, wait);
                return;
            }
        }
        this._replannedAt = performance.now();
        const parts = drawnParts(nodes.grid, nodes.leaves, nodes.plan);
        const { shift, tiles } = quadtreeDrapeFit(parts, specs, atlas.capacity - HEADROOM);
        this._plan = {
            mode: 'quadtree',
            leaves: nodes.leaves,
            nodePlan: nodes.plan,
            shift,
            layers: this.layers.map((layer, i) => ({
                layer,
                spec: specs[i],
                tiles: tiles[i],
                bands: new Map([...tiles[i]].map(([level, keys]) => [level, drapeBand(level, keys)])),
            })),
        };
        this.layers.forEach((layer, i) =>
            this._requestQuadtree(layer, tiles[i], nodes.middle, globeBox(layer.renderer.bbox))
        );
        this._remapNow();
    }

    /**
     * A layer as the quadtree's drape reads it: its levels (to the map's last), the tiles it has; not its copy of the
     * Data Resolution pick (Kaveh 2026-11-21, "Through the level drawn": the pick acts through the level drawn)
     */
    _spec(layer) {
        const r = layer.renderer;
        const top = Number.isFinite(r.maxZoom) ? r.maxZoom : DRAPE_LEVELS - 1;
        return {
            min: MIN_LEVEL,
            max: Math.max(MIN_LEVEL, Math.min(top, DRAPE_LEVELS - 1)),
            has: (level, x, y) => this._has(layer, level, x, y),
        };
    }

    /**
     * Ask a layer for its quadtree tiles (by level): held ones nothing, ones its renderer keeps uploaded, the rest
     * fetched from the middle of the screen out; more than COARSE_FIRST_TILES to fetch, a coarse level's whole first
     * (the finest under the coarsest asked whose tiles over all those asked are at most COARSE_FIRST_TILES)
     * @param {Object} layer
     * @param {Map<number, Set<number>>} byLevel - Its tiles by level (y × 2^level + x)
     * @param {{lon: number, lat: number}|null} middle
     * @param {Object|null} bounds - Where it looks (degrees: retries, priorities)
     */
    _requestQuadtree(layer, byLevel, middle, bounds) {
        const atlas = this.atlas;
        const r = layer.renderer;
        const missing = (level, keys) => {
            const n = 2 ** level;
            const out = [];
            for (const k of keys) {
                const x = k % n;
                const y = Math.floor(k / n);
                const key = this._key(layer, level, x, y);
                if (atlas.has(key) || this._queued.has(key)) continue;
                const image = r.cachedTile(level, x, y);
                if (image) this._queue(layer, key, image);
                else out.push(gridTile(level, x, y));
            }
            return out;
        };
        let order = [];
        for (const [level, keys] of byLevel) order.push(...missing(level, keys));
        order = nearestFirst(order, middle);
        if (order.length > COARSE_FIRST_TILES && byLevel.size) {
            const coarsest = Math.min(...byLevel.keys());
            for (let lv = coarsest - 1; lv >= MIN_LEVEL; lv--) {
                const above = new Set();
                const m = 2 ** lv;
                for (const [level, keys] of byLevel) {
                    const n = 2 ** level;
                    const d = level - lv;
                    for (const k of keys) {
                        const x = (k % n) >> d;
                        const y = Math.floor(k / n) >> d;
                        if (this._has(layer, lv, x, y)) above.add(y * m + x);
                    }
                }
                if (above.size <= COARSE_FIRST_TILES) {
                    order = [...nearestFirst(missing(lv, above), middle), ...order];
                    break;
                }
            }
        }
        r.requestTiles(order, bounds);
    }

    /** Its atlas, made the first time; none: the terrain back to its pictures (onLost). */
    _ownAtlas() {
        const atlas = (this.atlas ??= this._atlasFor(this.dem));
        if (!atlas) this.onLost?.();
        // Its atlas made again, empty (a WebGL context loss: DrapeAtlas.restore): planned and asked for again
        else if (atlas.generation !== this._generation) {
            this._generation = atlas.generation;
            // What it uploads from now is new to the GPU (its cells ease in again)
            this._fades.clear();
            this._fadeLayers.clear();
            this._plan = null;
            this._uploads.length = 0;
            this._queued.clear();
        }
        return atlas;
    }

    /** The point of the globe facing the camera (degrees; the globe at the origin, 0°E towards +Z), else null. */
    _facing() {
        const p = this.layers[0]?._camera?.()?.position;
        const r = p ? Math.hypot(p.x, p.y, p.z) : 0;
        if (!(r > 0)) return null;
        return { lon: (Math.atan2(p.x, p.z) * 180) / Math.PI, lat: (Math.asin(p.y / r) * 180) / Math.PI };
    }

    /**
     * Ask a layer for its tiles in a window at its level: held ones nothing, ones its renderer keeps uploaded,
     * the rest fetched, from the centre out; more than COARSE_FIRST_TILES to fetch, a coarse level's whole first.
     * @param {Object} layer
     * @param {number} level
     * @param {(level: number) => Object|null} windowAt - The cells wanted at a level (gridWindow)
     * @param {{lon: number, lat: number}|null} centre
     * @param {(level: number) => number} countAt - The layer's tiles in that window
     * @param {Object|null} bounds - Where it looks (degrees: retries, priorities)
     */
    _request(layer, level, windowAt, centre, countAt, bounds) {
        const atlas = this.atlas;
        const r = layer.renderer;
        const missing = (lv) => {
            const win = windowAt(lv);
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
        let order = nearestFirst(missing(level), centre);
        if (order.length > COARSE_FIRST_TILES) {
            // The finest coarser level of at most COARSE_FIRST_TILES in the window, whole first
            for (let lv = level - 1; lv >= MIN_LEVEL; lv--) {
                if (countAt(lv) <= COARSE_FIRST_TILES) {
                    order = [...nearestFirst(missing(lv), centre), ...order];
                    break;
                }
            }
        }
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
        // A plan for the other projection or structure: the commit for this one follows (the globe's patch reads as
        // the plane)
        if (plan.mode !== this._mode()) return;
        if (plan.mode === 'quadtree') {
            this._remapQuadtree(plan);
            return;
        }
        const atlas = this.atlas;
        const parts = plan.layers.filter((p) => p.win && this.layers.includes(p.layer));
        const width = Math.max(1, ...parts.map((p) => p.win.cols));
        const height = Math.max(
            1,
            parts.reduce((n, p) => n + p.win.rows, 0)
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
            const { layer, level, win } = p;
            fillDrapeMap(
                this._mapData,
                width,
                row,
                win,
                level,
                (lv, x, y) => atlas.slot(this._key(layer, lv, x, y)),
                (lv, x, y) => this._has(layer, lv, x, y),
                used
            );
            layers.push({
                x0: win.x0,
                y0: win.y0,
                cols: win.cols,
                rows: win.rows,
                row,
                scale: 2 ** (level - plan.reference),
                opacity: layer._drapeOpacity(),
                landOnly: layer.landOnly === true,
                // Its colours, or recoloured on another ramp (Kaveh 2026-11-28, "Server Bitmap")
                recolour: layer.colours?.recolour() ?? null,
            });
            row += win.rows;
        }
        atlas.pin(this, used);
        this._mapTex.needsUpdate = true;
        // The grid from the plane's mosaic pixel, or from the globe's longitude and latitude
        const a = plan.globe ? globeAffine(plan.reference) : drapeAffine(this.dem, plan.frame.zoom, plan.reference);
        this.dem.setDrapeTiles({
            globe: !!plan.globe,
            atlas: atlas.texture,
            map: this._mapTex,
            affine: [a.cx, a.sx, a.cy, a.sy],
            layers,
            keepsGround: keepsGround(this.layers[0]),
        });
        this.layers[0].renderer.onDrawn?.();
    }

    /**
     * The quadtree's map from the atlas as it holds the tiles now (fillQuadtreeDrapeMap), handed to its terrain with
     * the shift and each layer's levels and opacity
     * @param {Object} plan
     */
    _remapQuadtree(plan) {
        const atlas = this.atlas;
        const parts = plan.layers.filter((p) => this.layers.includes(p.layer));
        const bands = parts.map((p) => p.bands);
        const { starts, total } = quadtreeDrapeLayout(bands);
        const rows = Math.max(1, Math.ceil(total / DRAPE_MAP_WIDTH));
        if (!this._qtTex || this._qtTex.image.height < rows) {
            this._qtTex?.dispose();
            const height = Math.ceil((rows * 1.5) / 16) * 16;
            this._qtData = new Float32Array(DRAPE_MAP_WIDTH * height * 4);
            this._qtTex = new THREE.DataTexture(
                this._qtData,
                DRAPE_MAP_WIDTH,
                height,
                THREE.RGBAFormat,
                THREE.FloatType
            );
            this._qtTex.minFilter = THREE.NearestFilter;
            this._qtTex.magFilter = THREE.NearestFilter;
            this._qtTex.generateMipmaps = false;
            this._qtTex.flipY = false;
        }
        const used = new Set();
        // Each cell's fade (Kaveh 2026-11-23, "a cheap fade": tileFade.js): its read against what the last map drew
        // there (its own cell, else the nearest above it; its key its layer's tile), a layer new to the map from
        // nothing
        const fades = this._fades;
        const before = this._fadeLayers;
        this._fadeLayers = new Set(parts.map((p) => p.layer));
        fades.begin();
        const keyOf = (layer, lv, x, y) => this._key(layer, lv, x, y);
        const fade = (i, lv, x, y, read) => {
            const layer = parts[i].layer;
            const ancestors = function* () {
                for (let d = 1; lv - d >= MIN_LEVEL; d++) yield keyOf(layer, lv - d, x >> d, y >> d);
            };
            const f = fades.read(keyOf(layer, lv, x, y), lv - read.up, read.slot, ancestors, !before.has(layer));
            return f ? { start: f.start, slot: f.slot, up: f.slot >= 0 ? lv - f.level : 0 } : null;
        };
        fillQuadtreeDrapeMap(
            this._qtData,
            bands,
            starts,
            (i, lv, x, y) => atlas.slot(this._key(parts[i].layer, lv, x, y)),
            (i, lv, x, y) => this._has(parts[i].layer, lv, x, y),
            used,
            fade
        );
        fades.end();
        atlas.pin(this, used);
        this._qtTex.needsUpdate = true;
        this.dem.setDrapeTiles({
            quadtree: true,
            atlas: atlas.texture,
            map: this._qtTex,
            width: DRAPE_MAP_WIDTH,
            shift: plan.shift,
            layers: parts.map((p) => ({
                min: p.spec.min,
                max: p.spec.max,
                opacity: p.layer._drapeOpacity(),
                landOnly: p.layer.landOnly === true,
                recolour: p.layer.colours?.recolour() ?? null,
            })),
            keepsGround: keepsGround(this.layers[0]),
        });
        // Drawn: frames for as long as its cells still ease in
        this.layers[0].renderer.onDrawn?.(fades.left());
    }

    /**
     * The levels it drapes now, per layer (Data Info, tests): on the quadtree each layer's finest (its points read
     * several, quadtreeDrapeLevel)
     */
    get levels() {
        const plan = this._plan;
        if (plan?.mode === 'quadtree') return plan.layers.map((p) => Math.max(MIN_LEVEL, ...p.tiles.keys()));
        return plan?.layers.map((p) => p.level) ?? [];
    }

    /** Nothing draped any more: the terrain's shader back to its single picture, the atlas's slots free. */
    _release() {
        clearTimeout(this._uploadTimer);
        clearTimeout(this._remapTimer);
        clearTimeout(this._replanTimer);
        this._uploadTimer = this._remapTimer = this._replanTimer = null;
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
        this._qtTex?.dispose();
        this._qtTex = null;
        this._qtData = null;
    }
}
