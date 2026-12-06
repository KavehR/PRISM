/**
 * GlobeQuadtree.js - The globe's terrain as a quadtree of the pyramid's own tiles (Kaveh 2026-11-20, "Full quadtree":
 * Visualization Controls › Projection › Acceleration Structure "Quadtree"; design "Globe Quadtree"). A node is one of
 * the pyramid's tiles (z, x, y), keyed in the shared tile cache and atlas as folder/z/x/y; the tiles of level 3 are the
 * roots, fetched first and held. A node splits into its four children while one screen pixel, at the node's point
 * nearest the camera, covers fewer than 8 of its samples (distance only: no incidence), so the mesh is finer under the
 * camera and coarser towards the horizon; past the pyramid's last level it splits on, up to three levels more (12 for
 * GEBCO), reading that last level's tile. Nodes off screen, behind the horizon (the highest relief over the lowest) or
 * outside the globe's data viewport box are not drawn. When the tiles wanted pass three quarters of the atlas (or the
 * nodes MAX_NODES), the samples a pixel go down until they fit.
 *
 * Each node draws one 33 × 33 grid, all nodes in one instanced mesh (batches of 2,048). Where the node across an edge
 * is coarser, the edge's points are placed as that node draws its edge (on its level; between its points, on its
 * straight edge), a corner as the coarsest node meeting there draws it: no cracks. A point's height is read at a whole
 * mosaic pixel of its data level, columns round the world, so both sides of 180° place it alike; a pole is one point
 * (its height at longitude 0, level 3). Heights come from the shared tile atlas through a page table: per data level a
 * band of its tiles, each its atlas slot, else its nearest parent's and the levels up to it. The loader asks for the
 * nodes' tiles from the middle of the screen out, each node's ancestors four and two levels up before it, six at a
 * time, a tile no longer wanted not asked for. Shading is the atlas material's own (terrainShading.js).
 *
 * Phase 2, "Use" (Kaveh 2026-11-20): fragments past the globe's data viewport box and past the clipping box are dropped
 * by the node's own longitude and latitude (west past east across 180°); the CPU readers (hover, the probe, layers
 * placed on the ground) read the level drawn at each point (levelAt: its node's, as the page table shows it); a level
 * picked in Data Resolution is the last level drawn (the mesh splits on up to three levels past it, reading it) and is
 * held round the middle of the screen: a box of its tiles, as many as the atlas has room for, which the nodes coarser
 * than it read inside the box. A point's data level depends on its own place and mesh level alone, so the two nodes
 * sharing it read it alike: no crack where the box ends.
 *
 * Phase 3, "Drape" (Kaveh 2026-11-21): the draped layers (src/layers/DrapeTiles.js, its quadtree mode) are read at each
 * point two levels coarser than the level it is drawn at (its node's mesh level; inside a held pick's box the pick:
 * "Drawn level − 2"), within each layer's own levels, their tiles found from the point's own longitude and latitude (the
 * place its height is drawn at: no drift), mipmapped from the node's longitude as it runs (no seam at 180°); a draped
 * picture (not in tiles) is placed by the same longitude and latitude.
 *
 * Phase 4, "Speed, limits" (Kaveh 2026-11-21): the heights stay read in the vertex shader (0.02 to 1 ms a frame at
 * his views on his GPU, under the 2 ms a per-node bake was for); a camera move costs one selection (the samples a
 * pixel kept from the last move; no logarithm a node, trigonometry only off its longitudes; the neighbours' walk
 * stopped at the first node split); past the atlas's share or MAX_NODES the samples a pixel go down by as little as
 * fits and up again where they fit; a commit of its nodes alone (the camera moving) tells its layer so (onCommit's
 * `heights` false): the drape follows, the layers placed on the ground wait for the camera to rest.
 *
 * Phase 5, "The plane" (Kaveh 2026-11-20, "Quadtree on the plane too"): the same nodes laid flat in the plane's frame
 * (setFrame('plane')): a point's longitude and latitude to the data viewport's square, then the mesh's scale (east +X,
 * north −Z, world units per degree alike both ways), its height on the shared vertical rule (metres ×
 * WORLD_Y_PER_METER × exaggeration: the Depth-Glue invariant), each data level's pixels counted from the view's
 * centre in whole numbers (a thousandth of a screen pixel with the camera at its closest); chosen from the plane's
 * camera by the distance to each node's nearest point on the flat ground (no horizon, the frustum against its relief's
 * box), never coarser than the plane's Auto floor, nothing outside the data viewport; no one-point pole there (a row
 * like any other). A pan keeps the last splits, a zoom or a jump chooses afresh. On either frame, once the view has
 * rested REST_MS the nodes are chosen afresh: the hysteresis damps flicker while it moves, never at rest.
 *
 * Its cost for each visitor (Kaveh 2026-11-23, "how much the Quadtree may fetch and draw for online visitors ?"): the
 * samples a pixel count page pixels (the canvas's rows over its pixel ratio, GlobeCamera: a high-density screen asks
 * for what a normal one does); its engine's frames lower them while they run slow (DEMEngine.detail, from
 * src/app/TerrainDetail.js: "Adapt to the GPU"); while the camera flies (an animated move) no tile but the roots is
 * asked for, the view it lands on asking its own ("No tiles while flying").
 *
 * @license MIT
 */
import * as THREE from 'three';
import { calculateValidTileBounds } from '../../utils/CoordinateTransforms.js';
import { createLogger } from '../../utils/Logger.js';
import { FADE_NONE, TILE_FADE_GLSL, TileFades, packBefore } from '../tileFade.js';
import { pictureScaleUniforms } from '../pictureScale.js';
import {
    ATLAS_SAMPLE_GLSL,
    ATLAS_UNIFORMS_GLSL,
    TERRAIN_FRAGMENT_HEAD_GLSL,
    terrainColourGlsl,
} from './terrainShading.js';

const log = createLogger('GlobeQuadtree');

/** The roots' level: its 32 tiles of GEBCO's pyramid */
export const ROOT_LEVEL = 3;
/**
 * The finest mesh level: one segment of a node at 12 is one sample of GEBCO's level 9; a mosaic's finer sources
 * (Kaveh 2026-11-24, "One surface, finest wins") mesh three levels past theirs, to 20: La Baule's 1 m LiDAR (data L17)
 * a vertex a data pixel (Kaveh 2026-11-27, "make the E2 and E3 changes permanent": 18 put one every 4, 3.2 x 4.8 m;
 * a mesh pixel's number 256 x 2^20 still an int, the data pixels the shader places from as before)
 */
export const MESH_MAX = 20;
/** Mesh levels past the pyramid's last (each a level of points between its samples, at most 8 a segment) */
const PAST_DATA = 3;
/** Segments of a node a side (33 × 33 points) */
export const SEGMENTS = 32;
/** The tiles' size the quadtree draws (each of its node's segments 8 pixels) */
const TILE = 256;
/** Samples of a node's level a screen pixel covers at its nearest point, at most, before it splits */
export const SAMPLES_PER_PIXEL = 8;
/** A node splits at the rule; split, it merges back only this many levels under it (no flicker at the edge) */
const HYSTERESIS = 0.15;
/**
 * How much the ground's slant to the line of sight coarsens a node (its samples seen edge on cover fewer pixels): 0, the
 * distance alone (Kaveh 2026-11-20: at 6 samples a pixel, incidence made picture (2)'s middle L7, and the 10 it would
 * then need made picture (1) L8); kept for a later choice
 */
export const INCIDENCE = 0;
/** Nodes a draw: under Firefox's 30 million vertex ids a draw (2,048 × 6,144 indices) */
export const BATCH = 2048;
/** Of the atlas the wanted tiles may take before the samples a pixel go down (and a held pick's box with them) */
export const ATLAS_SHARE = 0.75;
/**
 * Nodes drawn at most, the samples a pixel lowered as for the atlas past it (Kaveh 2026-11-21, phase 4): past the
 * pyramid's last level the mesh splits on without a new tile, so on a 4K screen (six times his pixels) a view straight
 * down at 1,350 km drew 16,175 nodes (33 M triangles); his heaviest view draws 10,939. Six batches.
 */
export const MAX_NODES = 6 * BATCH;
/** Lowered by the atlas's share or the nodes' limit, the samples a pixel aim at this much of it (room to move a little) */
const BUDGET_AIM = 0.95;
/** The atlas's slots when the renderer has none yet (DEMEngine's ATLAS_SLOTS): a held pick's box is never unbounded */
const DEFAULT_CAPACITY = 6656;
/** A held pick's box moves once the middle of the screen leaves its middle part (this share of its side from its centre) */
const HELD_KEEP = 0.2;
/** A held pick's box grows once one this much wider fits */
const HELD_GROW = 1.25;
/** A new held box fills this share of the room left: the rest lets it stay while the view moves a little */
const HELD_FILL = 0.9;
/**
 * Each tile a held box adds brings its ancestors two and four levels up (fetchOrder), one of each for 16 and 256 of
 * them; the box is checked against the loader's whole list after (update)
 */
const HELD_COST = 1 + 1 / 16 + 1 / 256;
/** Tiles asked for at once (the renderer's in-flight budget) */
const FETCH_SLOTS = 6;
/** Arrived tiles shown at most this often while they stream */
const COMMIT_MS = 150;
/**
 * Once the camera (or the plane's view) has rested this long, the nodes are chosen afresh: the hysteresis only damps
 * flicker while it moves, and kept the splits of the closer poses a move passed through (Kaveh 2026-11-22: the
 * switch's flight to the Front pose left 656 L7 nodes where its pose draws 208)
 */
export const REST_MS = 300;
/** Tiles uploaded to the atlas a commit, at most (each a 256 KB copy) */
const UPLOADS_PER_COMMIT = 128;
/** Page table texels a row */
const PAGES_WIDTH = 256;
/**
 * Tiles to this level bound their nodes' relief as soon as they come (the nodes chosen again at once); a finer node
 * reads its own data tile's heights once it is held (Kaveh 2026-11-27, "make the E2 and E3 changes permanent": from a
 * level-7 ancestor La Baule's nodes reached -2,375 m into the Bay of Biscay, the frustum let through every node within
 * 1.6 km, 24 of 346 on screen), else its nearest ancestor's
 */
const BOUNDS_LEVEL = 7;
/** Finer tiles' bounds choose the nodes again at most this often while they stream in */
const FINE_BOUNDS_MS = 300;
/** Uniform arrays' length: levels 0..MESH_MAX */
const LEVELS = MESH_MAX + 1;
/**
 * The drape's map (DrapeTiles' quadtree mode): its texels a row; a head texel per layer and level 0..12 before the bands
 * (a draped layer is read at level 12 at most: its heads' first column + first row × 4096)
 */
export const DRAPE_MAP_WIDTH = 256;
export const DRAPE_LEVELS = 13;

const DEG = Math.PI / 180;

/** Columns or rows a level may hold for a node's or a tile's number: 2^24 (levels to 24) */
const SPAN = 16777216;

/** @returns {number} A node's number: level, row and column in one integer (exact to 2^53: levels to 24) */
export function nodeKey(z, x, y) {
    return (z * SPAN + y) * SPAN + x;
}

/** A longitude in [-180, 180) */
function wrapLon(lon) {
    return ((((lon + 180) % 360) + 360) % 360) - 180;
}

/** @returns {boolean} Whether a column of a level of n columns lies among a box's columns (from x0 east, w of them) */
function inColumns(x, x0, w, n) {
    return (((x - x0) % n) + n) % n < w;
}

/** @returns {number} How many of the columns a0..a1 (within the level) lie among a box's columns (from x0 east, w) */
function columnsIn(a0, a1, x0, w, n) {
    const end = x0 + w - 1;
    let k = Math.max(0, Math.min(a1, end) - Math.max(a0, x0) + 1);
    if (end >= n) k += Math.max(0, Math.min(a1, end - n) - a0 + 1);
    return k;
}

/**
 * The longitude and latitude of a mosaic pixel's corner at a level, as the atlas shader reads its heights
 * (DEMTileRenderer's setGeoAffine): lon = x + p·y, lat = z + p·w, the alignment shift and the square mosaic's centred
 * rows folded in.
 * @param {Object} md - The pyramid's metadata (minX, maxY, resX, resY, width, height)
 * @param {number} zoom
 * @param {{x: number, y: number}} [alignment] - Source pixels the tiles are shifted by
 * @returns {number[]} [x, y, z, w]
 */
export function levelAffine(md, zoom, alignment = { x: 0, y: 0 }) {
    const mosaic = TILE * 2 ** zoom;
    const ms = mosaic / md.width;
    const offY = (mosaic - md.height * ms) / 2;
    const ax = Math.round((alignment?.x ?? 0) * ms);
    const ay = Math.round((alignment?.y ?? 0) * ms);
    return [md.minX - (ax / ms) * md.resX, md.resX / ms, md.maxY - ((ay + offY) / ms) * md.resY, md.resY / ms];
}

/**
 * The pyramid's grid as the quadtree walks it: per level its tiles (the valid ones; past its last level its last
 * level's, subdivided), the ideal grid's affine (the nodes' boxes, no alignment), the data's affine (the shader's),
 * its first and past-last data row in mesh pixels; whether it reaches each pole and wraps round the world. A mosaic's
 * sources (Kaveh 2026-11-24, "One surface, finest wins": demMosaic.js) carry its data levels past the base's last
 * (`baseMax`) where they have tiles: `maxZoom` the finest of them, the levels' tiles the base's subdivided.
 * @param {Object} md - Metadata
 * @param {{maxZoom: number, baseMax?: number, alignment?: {x: number, y: number}, folder?: string,
 *   sources?: Object[]}} options - sources: MosaicSource, finest first
 * @returns {Object}
 */
export function pyramidGrid(
    md,
    { maxZoom, baseMax = maxZoom, alignment = { x: 0, y: 0 }, folder = 'dem', sources = [] }
) {
    baseMax = Math.min(baseMax, maxZoom);
    const root = Math.min(ROOT_LEVEL, maxZoom);
    const meshMax = Math.min(MESH_MAX, maxZoom + PAST_DATA);
    const levels = [];
    for (let z = 0; z <= meshMax; z++) {
        const D = Math.min(z, maxZoom);
        const B = Math.min(z, baseMax);
        const s = z - B;
        const b = calculateValidTileBounds(md, B, baseMax, TILE);
        const n = 2 ** z;
        const level = {
            z,
            data: D,
            exists: b.dataExists,
            tx0: b.validTxMin << s,
            tx1: ((b.validTxMax + 1) << s) - 1,
            ty0: b.validTyMin << s,
            ty1: ((b.validTyMax + 1) << s) - 1,
            n,
            ideal: levelAffine(md, z),
            affine: levelAffine(md, D, alignment),
        };
        level.top = level.ty0 * TILE;
        level.bottom = (level.ty1 + 1) * TILE;
        level.wraps = level.tx0 === 0 && level.tx1 === n - 1 && md.maxX - md.minX >= 360 - 1e-9;
        levels.push(level);
    }
    return {
        root,
        maxZoom,
        baseMax,
        // The base's last mesh level: past it a node splits only over a source's data (meshesOn)
        baseMesh: Math.min(MESH_MAX, baseMax + PAST_DATA),
        sources,
        meshMax,
        folder,
        levels,
        poleNorth: md.maxY >= 90 - 1e-9,
        poleSouth: md.minY <= -90 + 1e-9,
    };
}

/**
 * A terrain mosaic's source (Kaveh 2026-11-24, "One surface, finest wins"; demMosaic.js): a sparse pyramid on the
 * base's grid, its levels and the tiles it has
 * @typedef {{id: string, name?: string, folder: string, minZoom: number, maxZoom: number,
 *   has: (z: number, x: number, y: number) => boolean, weighted?: (z: number, x: number, y: number) => boolean}}
 *   MosaicSource
 */

/** @returns {boolean} Whether data tile (z, x, y) exists: the base's to its last level, past it a source's own */
export function hasData(grid, z, x, y) {
    if (z <= grid.baseMax) return true;
    for (const s of grid.sources) if (z >= s.minZoom && z <= s.maxZoom && s.has(z, x, y)) return true;
    return false;
}

/**
 * @returns {Object[]} The sources drawn over data tile (z, x, y), finest first: those with its tile, or past their last
 *   level its ancestor there (none: the base's tile alone)
 */
export function covering(grid, z, x, y) {
    const out = [];
    for (const s of grid.sources) {
        if (z < s.minZoom) continue;
        const d = z - Math.min(z, s.maxZoom);
        if (s.has(z - d, x >> d, y >> d)) out.push(s);
    }
    return out;
}

/**
 * Whether a node past the base's last mesh level splits on: a source's data under it reaches three levels past it (no
 * finer node where only the base's coarser tiles lie)
 */
function meshesOn(grid, z, x, y) {
    for (const s of grid.sources) {
        if (z < s.minZoom || z >= s.maxZoom + PAST_DATA) continue;
        const d = z - Math.min(z, s.maxZoom);
        if (s.has(z - d, x >> d, y >> d)) return true;
    }
    return false;
}

/** @returns {{w: number, e: number, s: number, n: number}} A node's box in degrees, west to east unwrapped */
export function nodeBox(grid, z, x, y) {
    const a = grid.levels[z].ideal;
    const north = a[2] + y * TILE * a[3];
    const south = a[2] + (y + 1) * TILE * a[3];
    return {
        w: a[0] + x * TILE * a[1],
        e: a[0] + (x + 1) * TILE * a[1],
        n: Math.min(90, Math.max(north, south)),
        s: Math.max(-90, Math.min(north, south)),
    };
}

/** @returns {boolean} Whether a node's box meets the data viewport box (west past east across 180°) */
function meetsBox(nb, box) {
    if (!(Math.min(nb.n, box.north) > Math.max(nb.s, box.south))) return false;
    if (box.west <= -180 && box.east >= 180) return true;
    let width = box.east - box.west;
    if (width <= 0) width += 360;
    if (width >= 360) return true;
    for (const turn of [-360, 0, 360]) {
        const w = box.west + turn;
        if (Math.min(nb.e, w + width) > Math.max(nb.w, w)) return true;
    }
    return false;
}

const _frustum = new THREE.Frustum();
const _m4 = new THREE.Matrix4();
const _back = new THREE.Vector3();
/** Node shapes a grid keeps before it starts again */
const SHAPES_MAX = 200000;

/**
 * A node's fixed geometry, made once per grid and node: its box in degrees, its middle's direction (cx, cy, cz) and
 * its angular radius (rho; the farthest point of a longitude-latitude box from its middle is a corner); its middle
 * longitude and half width, the sines and cosines of its south and north latitudes (nearestCos without trigonometry)
 * @returns {{nb: Object, cx: number, cy: number, cz: number, rho: number, cosRho: number, mid: number, half: number,
 *   sinS: number, cosS: number, sinN: number, cosN: number}}
 */
function nodeShape(grid, z, x, y) {
    const shapes = (grid.shapes ??= new Map());
    const key = nodeKey(z, x, y);
    let shape = shapes.get(key);
    if (shape) return shape;
    const nb = nodeBox(grid, z, x, y);
    const midLon = (nb.w + nb.e) / 2;
    const midLat = (nb.s + nb.n) / 2;
    const cl = Math.cos(midLat * DEG);
    const cx = cl * Math.sin(midLon * DEG);
    const cy = Math.sin(midLat * DEG);
    const cz = cl * Math.cos(midLon * DEG);
    let cosRho = 1;
    for (const lon of [nb.w, nb.e]) {
        for (const lat of [nb.s, nb.n]) {
            const c = Math.cos(lat * DEG);
            const d = cx * c * Math.sin(lon * DEG) + cy * Math.sin(lat * DEG) + cz * c * Math.cos(lon * DEG);
            if (d < cosRho) cosRho = d;
        }
    }
    cosRho = Math.max(-1, Math.min(1, cosRho));
    shape = {
        nb,
        cx,
        cy,
        cz,
        rho: Math.acos(cosRho),
        cosRho,
        mid: midLon,
        half: (nb.e - nb.w) / 2,
        sinS: Math.sin(nb.s * DEG),
        cosS: Math.cos(nb.s * DEG),
        sinN: Math.sin(nb.n * DEG),
        cosN: Math.cos(nb.n * DEG),
        // The sphere round its relief and its reach past the horizon, kept for the relief they were made for
        // (nodeVisible)
        rMin: NaN,
        rMax: NaN,
        t: 0,
        radius: 0,
        occluder: NaN,
        lift: 0,
        cosLift: 1,
        sinLift: 0,
    };
    if (shapes.size >= SHAPES_MAX) shapes.clear();
    shapes.set(key, shape);
    return shape;
}

/**
 * The camera as the selection reads it, in the globe's frame (the unit sphere at the origin, the growth already in).
 * @param {THREE.Camera} camera - Its matrices current
 * @param {number} rows - The canvas's pixel rows
 * @returns {Object}
 */
export function cameraView(camera, rows) {
    const persp = !!camera.isPerspectiveCamera;
    const zoom = camera.zoom || 1;
    const position = camera.getWorldPosition(new THREE.Vector3());
    const distance = position.length();
    // A pixel's size: at distance d, d × pixel (perspective); everywhere, pixel (orthographic)
    const pixel = persp
        ? (2 * Math.tan((camera.fov * DEG) / 2)) / (zoom * rows)
        : (camera.top - camera.bottom) / (zoom * rows);
    _frustum.setFromProjectionMatrix(_m4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const frustum = _frustum.planes.map((p) => p.clone());
    // From the globe towards the camera (orthographic: its view reversed)
    const back = persp ? position.clone().normalize() : camera.getWorldDirection(_back).clone().negate();
    // The point under the camera, degrees
    const lat = Math.asin(Math.max(-1, Math.min(1, distance > 0 ? position.y / distance : 0)));
    return {
        persp,
        position,
        distance,
        pixel,
        frustum,
        back,
        camera,
        lon: Math.atan2(position.x, position.z) / DEG,
        lat: lat / DEG,
        sinLat: Math.sin(lat),
        cosLat: Math.cos(lat),
    };
}

/**
 * The sea-level ground at the middle of the screen, else (the middle off the globe, or the camera under sea level:
 * Kaveh 2026-11-26, down to a seabed drawn below it, where the ray meets it on the far side) the point under the camera
 * @param {Object} view - cameraView
 * @param {number} [sea] - Sea level's radius (the terrain draws it at its globeRadius; default the unit sphere)
 * @returns {{x: number, y: number, z: number, hit: boolean}} A unit direction
 */
export function middleOf(view, sea = 1) {
    const dir = view.camera.getWorldDirection(new THREE.Vector3());
    const ray = new THREE.Ray(view.position.clone(), dir);
    const hit =
        view.distance > sea && ray.intersectSphere(new THREE.Sphere(new THREE.Vector3(), sea), new THREE.Vector3());
    const p = hit ? hit.normalize() : view.back.clone();
    return { x: p.x, y: p.y, z: p.z, hit: !!hit };
}

/** @returns {number} The level whose samples a pixel at distance d covers `spp` of (perspective; d ignored otherwise) */
export function wantedLevel(view, d, spp = SAMPLES_PER_PIXEL) {
    const p = view.persp ? d * view.pixel : view.pixel;
    return Math.log2(((view.circle ?? 2 * Math.PI) * spp) / (TILE * p));
}

/**
 * The plane's frame (Kaveh 2026-11-20, "Quadtree on the plane too"): the data viewport's centre, world units per
 * degree (the same east and north: the view keeps its aspect in a square of the grid's size), sea level's world Y.
 * @param {{lonMin: number, lonMax: number, latMin: number, latMax: number, scaleX: number}} view - The data viewport
 *   (the layers' view: ViewportManager.getSubRectDims)
 * @param {number} y0 - Sea level's world Y (the DEM's stack offset, STACK_OFFSET_M)
 * @returns {{lon: number, lat: number, s: number, y0: number}}
 */
export function planePlace(view, y0 = 0) {
    return {
        lon: (view.lonMin + view.lonMax) / 2,
        lat: (view.latMin + view.latMax) / 2,
        s: view.scaleX / (view.lonMax - view.lonMin),
        y0,
    };
}

/**
 * Where the data viewport's centre falls among each data level's pixels, as whole pixels and fractions (the plane's
 * shader places a pixel by its whole-number offset from it: small numbers in single precision): per level
 * [x, y, fx, fy], the centre at pixel corner (x + fx, y + fy) of that level's data affine
 * @param {Object} grid - pyramidGrid
 * @param {{lon: number, lat: number}} place - planePlace
 * @returns {number[][]} Per data level 0..maxZoom
 */
export function planeOrigins(grid, place) {
    const out = [];
    for (let D = 0; D <= grid.maxZoom; D++) {
        const a = grid.levels[D].affine;
        const u = (place.lon - a[0]) / a[1];
        const v = (place.lat - a[2]) / a[3];
        const x = Math.floor(u);
        const y = Math.floor(v);
        out.push([x, y, u - x, v - y]);
    }
    return out;
}

/**
 * A data pixel's centre in the plane's frame, as the shader places it (its twin): east and north of the data
 * viewport's centre in world units (the mesh's local x and y; world X = x, world Z = −y)
 * @param {Object} grid
 * @param {{s: number}} place - planePlace
 * @param {number[][]} origins - planeOrigins
 * @param {number} D - Data level
 * @param {number} qx - Its column (unwrapped)
 * @param {number} qy - Its row
 * @returns {{x: number, y: number}}
 */
export function planePixel(grid, place, origins, D, qx, qy) {
    const a = grid.levels[D].affine;
    const o = origins[D];
    return { x: (qx - o[0] + 0.5 - o[2]) * a[1] * place.s, y: (qy - o[1] + 0.5 - o[3]) * a[3] * place.s };
}

/**
 * The camera as the plane's selection reads it (cameraView's, in the world's frame) with the plane's frame: a node's
 * samples measured against its world units (the world's 360° are 360 s of them)
 * @param {THREE.Camera} camera
 * @param {number} rows
 * @param {{lon: number, lat: number, s: number, y0: number}} place - planePlace
 * @returns {Object}
 */
export function planeView(camera, rows, place) {
    const view = cameraView(camera, rows);
    view.plane = place;
    view.circle = 360 * place.s;
    return view;
}

/** @returns {{x: number, y: number, z: number, hit: boolean}} A place's direction on the unit sphere (as middleOf's) */
function groundDirection({ lon, lat }) {
    const c = Math.cos(lat * DEG);
    return { x: c * Math.sin(lon * DEG), y: Math.sin(lat * DEG), z: c * Math.cos(lon * DEG), hit: true };
}

/** @returns {{lon: number, lat: number}} A place moved into a box (the plane's: no wrap) */
function clampToBox({ lon, lat }, box) {
    return {
        lon: Math.max(box.west, Math.min(box.east, lon)),
        lat: Math.max(box.south, Math.min(box.north, lat)),
    };
}

/**
 * The ground in the middle of the screen on the plane: the view's ray at sea level, else (looking up) the point under
 * the camera; within the box when given. As the globe's middleOf: a direction on the unit sphere (the loader's order
 * by the angle from it)
 * @param {Object} view - planeView
 * @param {{west: number, east: number, south: number, north: number}|null} [box]
 * @returns {{x: number, y: number, z: number, hit: boolean, lon: number, lat: number}}
 */
export function planeMiddleOf(view, box = null) {
    const p = view.plane;
    const o = view.position;
    const dir = view.camera.getWorldDirection(new THREE.Vector3());
    let x = o.x;
    let z = o.z;
    let hit = false;
    if (Math.abs(dir.y) > 1e-9) {
        const t = (p.y0 - o.y) / dir.y;
        if (t > 0) {
            x += t * dir.x;
            z += t * dir.z;
            hit = true;
        }
    }
    let lon = p.lon + x / p.s;
    let lat = p.lat - z / p.s;
    if (box) {
        lon = Math.max(box.west, Math.min(box.east, lon));
        lat = Math.max(box.south, Math.min(box.north, lat));
    }
    lat = Math.max(-90, Math.min(90, lat));
    const c = Math.cos(lat * DEG);
    return { x: c * Math.sin(lon * DEG), y: Math.sin(lat * DEG), z: c * Math.cos(lon * DEG), hit, lon, lat };
}

/**
 * A node on the plane (its box in world X and Z, Z growing south; its relief from yMin to yMax): -1 when that box lies
 * outside the camera's frustum, else the distance from the camera to its nearest point within that box (its relief:
 * Kaveh 2026-11-26, "To the drawn relief"; from sea level a camera near a deep seabed stayed its depth away). No object
 * made: a pan chooses the nodes every frame
 */
function planeReach(shape, view, yMin, yMax) {
    const p = view.plane;
    const nb = shape.nb;
    const x0 = (nb.w - p.lon) * p.s;
    const x1 = (nb.e - p.lon) * p.s;
    const z0 = (p.lat - nb.n) * p.s;
    const z1 = (p.lat - nb.s) * p.s;
    const planes = view.frustum;
    for (let i = 0; i < planes.length; i++) {
        const n = planes[i].normal;
        // The box's corner farthest along the plane's normal: none inside, the box is outside
        const x = n.x >= 0 ? x1 : x0;
        const y = n.y >= 0 ? yMax : yMin;
        const z = n.z >= 0 ? z1 : z0;
        if (n.x * x + n.y * y + n.z * z + planes[i].constant < 0) return -1;
    }
    const c = view.position;
    const dx = c.x < x0 ? x0 - c.x : c.x > x1 ? c.x - x1 : 0;
    const dz = c.z < z0 ? z0 - c.z : c.z > z1 ? c.z - z1 : 0;
    const dy = c.y > yMax ? c.y - yMax : c.y < yMin ? yMin - c.y : 0;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/**
 * The cosine of the angle from the point under the camera to a node's nearest point on the sea-level sphere: the
 * camera's longitude and latitude clamped into its box (off its longitudes, along the nearer meridian edge to the point
 * nearest the camera). Trigonometry only off its longitudes, one cosine (Kaveh 2026-11-21, phase 4: the selection a
 * camera move costs): on that meridian the latitude nearest the camera is atan2(a, b), whose cosine there is |(a, b)|;
 * past its latitudes, its nearer edge's (their sines and cosines kept by nodeShape).
 */
function nearestCos(shape, view) {
    const half = shape.half;
    const dl = wrapLon(view.lon - shape.mid);
    if (Math.abs(dl) <= half) {
        if (view.lat < shape.nb.s) return shape.sinS * view.sinLat + shape.cosS * view.cosLat;
        if (view.lat > shape.nb.n) return shape.sinN * view.sinLat + shape.cosN * view.cosLat;
        return 1;
    }
    // From the nearer edge to the camera's longitude
    const cosLon = Math.cos((dl > 0 ? dl - half : dl + half) * DEG);
    const a = view.sinLat;
    const b = view.cosLat * cosLon;
    // North of its north (or over the pole, past 90°), south of its south (or past -90°), else within its latitudes
    if (b < 0 ? a >= 0 : b * shape.sinN - a * shape.cosN < 0) return shape.sinN * a + shape.cosN * b;
    if (b < 0 || a * shape.cosS - b * shape.sinS < 0) return shape.sinS * a + shape.cosS * b;
    return Math.sqrt(a * a + b * b);
}

/**
 * The distance from the camera to a node's nearest point (nearestCos's direction) within its relief, from its lowest
 * radius to its highest (Kaveh 2026-11-26, "To the drawn relief": on the unit sphere, 32 km under the drawn sea level,
 * every node stayed ~32 km away close up, La Baule's survey held at L15); with an incidence factor, lengthened as the
 * ground there slants away from the line of sight.
 * @param {number} [rMin] - The node's lowest radius (default the unit sphere)
 * @param {number} [rMax] - Its highest
 */
function nearestDistance(shape, view, incidence = INCIDENCE, rMin = 1, rMax = 1) {
    const cos = nearestCos(shape, view);
    const dc = view.distance;
    // The radius nearest the camera along that direction: its foot there, within the relief
    const r = Math.min(Math.max(dc * cos, rMin), rMax);
    const d = Math.sqrt(Math.max(0, dc * dc + r * r - 2 * dc * r * cos));
    if (!incidence || !(d > 0)) return d;
    // The angle between the ground's normal there and the line of sight
    const facing = Math.max(0.1, (dc * cos - r) / d);
    return d * (1 + incidence * (1 / facing - 1));
}

/**
 * Whether a node may show: in front of the horizon (its relief's highest over the globe's lowest terrain), in the
 * camera's frustum (a sphere round its relief). What depends on the relief alone is kept on its shape.
 * @param {Object} shape - nodeShape
 * @param {Object} view - cameraView, with `horizon`: the angle from the point under the camera to the tangent of the
 *   globe's lowest terrain (Infinity: none), and its cosine and sine
 * @param {number} rMin - The node's lowest radius
 * @param {number} rMax - Its highest
 * @param {number} occluder - The globe's lowest radius: no line of sight passes under it
 */
function nodeVisible(shape, view, rMin, rMax, occluder) {
    if (shape.rMin !== rMin || shape.rMax !== rMax || shape.occluder !== occluder) {
        // What its highest relief adds past the horizon; a sphere round its relief: from its middle at the lowest,
        // round its rim at the highest
        const lift = (rMax > occluder ? Math.acos(occluder / rMax) : 0) + shape.rho;
        const cosRho = Math.max(0, shape.cosRho);
        const t = (rMin * cosRho + rMax) / 2;
        shape.radius =
            1.0001 *
            Math.max(
                Math.abs(rMax - t),
                Math.abs(rMin - t),
                Math.sqrt(Math.max(0, rMax * rMax + t * t - 2 * rMax * t * cosRho)),
                Math.sqrt(Math.max(0, rMin * rMin + t * t - 2 * rMin * t * cosRho))
            );
        shape.t = t;
        shape.lift = lift;
        shape.cosLift = Math.cos(lift);
        shape.sinLift = Math.sin(lift);
        shape.rMin = rMin;
        shape.rMax = rMax;
        shape.occluder = occluder;
    }
    // Behind the horizon: past the tangent from the camera to the lowest terrain, by what its highest relief adds
    if (view.horizon + shape.lift < Math.PI) {
        const b = view.back;
        const cosReach = view.cosHorizon * shape.cosLift - view.sinHorizon * shape.sinLift;
        if (shape.cx * b.x + shape.cy * b.y + shape.cz * b.z < cosReach) return false;
    }
    const t = shape.t;
    const px = shape.cx * t;
    const py = shape.cy * t;
    const pz = shape.cz * t;
    const radius = shape.radius;
    for (const plane of view.frustum) {
        const n = plane.normal;
        if (n.x * px + n.y * py + n.z * pz + plane.constant < -radius) return false;
    }
    return true;
}

/**
 * The nodes drawn for a view: from the roots, each split while a screen pixel at its nearest point covers fewer than
 * `spp` of its samples (with a hysteresis against the last selection's splits), up to the grid's last mesh level;
 * nodes off screen, behind the horizon or outside the box skipped.
 * @param {Object} grid - pyramidGrid
 * @param {Object} view - cameraView
 * On the plane (a planeView) the distance is to the node's nearest point on the flat ground, its relief's box tested
 * against the frustum (no horizon), and its relief is in world Y.
 * @param {{box?: Object|null, relief?: {rMin: number, rMax: number}, reliefOf?: Function, spp?: number,
 *   split?: Set<number>|null, hysteresis?: number, incidence?: number, meshMax?: number, floor?: number}} [options] -
 *   relief: the globe's lowest and highest radius (default the sea-level sphere; on the plane its lowest and highest
 *   world Y); reliefOf(z, x, y): a node's own, when known (default the globe's); incidence: INCIDENCE (the globe's);
 *   meshMax: the last mesh level (default the grid's; a picked Data Resolution level: three past it, meshLevels);
 *   floor: a node coarser than this level splits whatever its distance (the plane's Auto floor)
 * @returns {{leaves: {z: number, x: number, y: number}[], split: Set<number>}}
 */
export function selectNodes(grid, view, options = {}) {
    const { box = null, relief = { rMin: 1, rMax: 1 }, spp = SAMPLES_PER_PIXEL, hysteresis = HYSTERESIS } = options;
    const incidence = options.incidence ?? INCIDENCE;
    const reliefOf = options.reliefOf ?? null;
    const was = options.split ?? null;
    const meshMax = Math.min(options.meshMax ?? grid.meshMax, grid.meshMax);
    const floor = options.floor ?? 0;
    const plane = !!view.plane;
    const leaves = [];
    const split = new Set();
    // The tangent from the camera to the globe's lowest terrain: its angle from the point under the camera
    const occluder = relief.rMin;
    if (plane) view.horizon = Infinity;
    else if (view.persp) view.horizon = view.distance > occluder ? Math.acos(occluder / view.distance) : Infinity;
    else view.horizon = Math.PI / 2;
    view.cosHorizon = Math.cos(view.horizon);
    view.sinHorizon = Math.sin(view.horizon);
    // A node splits while the level its nearest point wants (wantedLevel: log2(k / d), perspective) passes its own
    // (by the hysteresis less when it was split): while d < k / 2^z, no logarithm a node; orthographic, one level for all.
    // A level's sample spans 1 / (TILE 2^z) of the world's circle: 2π globe radii, 360 s world units on the plane
    const k = ((view.circle ?? 2 * Math.PI) * spp) / (TILE * view.pixel);
    const reach = new Float64Array(grid.levels.length);
    const reachWas = new Float64Array(grid.levels.length);
    for (let z = 0; z < reach.length; z++) {
        reach[z] = k / 2 ** z;
        reachWas[z] = k / 2 ** (z - hysteresis);
    }
    const flat = view.persp ? 0 : Math.log2(k);
    const visit = (z, x, y) => {
        const shape = nodeShape(grid, z, x, y);
        if (box && !meetsBox(shape.nb, box)) return;
        const own = reliefOf?.(z, x, y) ?? relief;
        // On the plane its frustum test and its distance in one pass (-1: not in view)
        const d = plane ? planeReach(shape, view, own.rMin, own.rMax) : 0;
        if (plane ? d < 0 : !nodeVisible(shape, view, own.rMin, own.rMax, occluder)) return;
        const key = nodeKey(z, x, y);
        const next = grid.levels[z + 1];
        let splits = z < meshMax && !!next?.exists && (z < grid.baseMesh || meshesOn(grid, z, x, y));
        if (splits && z >= floor) {
            const wasSplit = !!was?.has(key);
            const reachZ = wasSplit ? reachWas[z] : reach[z];
            splits = !view.persp
                ? flat > z - (wasSplit ? hysteresis : 0)
                : (plane ? d : nearestDistance(shape, view, incidence, own.rMin, own.rMax)) < reachZ;
        }
        if (splits) {
            split.add(key);
            for (let dy = 0; dy < 2; dy++) {
                for (let dx = 0; dx < 2; dx++) {
                    const cx = 2 * x + dx;
                    const cy = 2 * y + dy;
                    if (cx >= next.tx0 && cx <= next.tx1 && cy >= next.ty0 && cy <= next.ty1) visit(z + 1, cx, cy);
                }
            }
            return;
        }
        leaves.push({ z, x, y });
    };
    const r = grid.levels[grid.root];
    if (r.exists) for (let y = r.ty0; y <= r.ty1; y++) for (let x = r.tx0; x <= r.tx1; x++) visit(grid.root, x, y);
    return { leaves, split };
}

/**
 * How many levels coarser the leaf across each edge and at each corner of every leaf is (none, a finer one or one not
 * drawn: 0): edges west, east, north, south; corners north-west, north-east, south-west, south-east, the coarsest of
 * the leaves meeting there. Columns round the world where the pyramid wraps; past a pole, none.
 * @param {Object} grid
 * @param {{z: number, x: number, y: number}[]} leaves
 * @param {Set<number>|null} [split] - The nodes split (selectNodes): the walk up from a cell stops at the first (its
 *   leaves finer, or the part holding it not drawn: none), every ancestor of a split node being split
 * @param {Set<number>|null} [set] - The leaves' nodeKeys, when already made
 * @returns {Float32Array} 8 a leaf
 */
export function neighbourLevels(grid, leaves, split = null, set = null) {
    set ??= new Set(leaves.map((l) => nodeKey(l.z, l.x, l.y)));
    const out = new Float32Array(leaves.length * 8);
    // Levels coarser of the leaf holding cell (z, x, y), -1 when none holds it at this level or coarser
    const coarser = (z, x, y) => {
        const level = grid.levels[z];
        if (y < level.ty0 || y > level.ty1) return -1;
        if (x < level.tx0 || x > level.tx1) {
            if (!level.wraps) return -1;
            x = ((x % level.n) + level.n) % level.n;
        }
        for (let up = 0; z - up >= grid.root; up++) {
            const key = nodeKey(z - up, x >> up, y >> up);
            if (set.has(key)) return up;
            if (split?.has(key)) return -1;
        }
        return -1;
    };
    leaves.forEach(({ z, x, y }, i) => {
        const w = Math.max(0, coarser(z, x - 1, y));
        const e = Math.max(0, coarser(z, x + 1, y));
        const n = Math.max(0, coarser(z, x, y - 1));
        const s = Math.max(0, coarser(z, x, y + 1));
        const o = i * 8;
        out[o] = w;
        out[o + 1] = e;
        out[o + 2] = n;
        out[o + 3] = s;
        out[o + 4] = Math.max(w, n, coarser(z, x - 1, y - 1));
        out[o + 5] = Math.max(e, n, coarser(z, x + 1, y - 1));
        out[o + 6] = Math.max(w, s, coarser(z, x - 1, y + 1));
        out[o + 7] = Math.max(e, s, coarser(z, x + 1, y + 1));
    });
    return out;
}

/**
 * A leaf's data tile: its own, or past the last level drawn (the pyramid's, or a picked Data Resolution level) the
 * tile under it; past the base's last level, the finest a mosaic's source has there (else the base's)
 * @param {Object} grid
 * @param {{z: number, x: number, y: number}} leaf
 * @param {number} [cap] - The last level drawn (default the pyramid's)
 * @returns {{D: number, x: number, y: number}}
 */
export function dataTile(grid, leaf, cap = grid.maxZoom) {
    let D = Math.min(leaf.z, cap, grid.maxZoom);
    let s = leaf.z - D;
    while (D > grid.baseMax && !hasData(grid, D, leaf.x >> s, leaf.y >> s)) {
        D--;
        s++;
    }
    return { D, x: leaf.x >> s, y: leaf.y >> s };
}

/**
 * The mesh levels for a picked Data Resolution level (Kaveh 2026-11-20, design "A picked level"): the last level
 * drawn is the pick (the pyramid's without one), the mesh splitting on up to three levels past it, reading it, as past
 * the pyramid's last level
 * @param {Object} grid
 * @param {number|null} pick
 * @returns {{cap: number, meshMax: number}}
 */
export function meshLevels(grid, pick) {
    const cap = pick == null ? grid.maxZoom : Math.max(0, Math.min(grid.maxZoom, Math.round(pick)));
    return { cap, meshMax: Math.max(grid.root, Math.min(grid.meshMax, cap + PAST_DATA)) };
}

/** @returns {{x: number, y: number}} The tile of a level holding a point (degrees), on the ideal grid the nodes follow */
export function tileAt(grid, z, lon, lat) {
    const level = grid.levels[z];
    const a = level.ideal;
    const x = Math.floor((wrapLon(lon) - a[0]) / a[1] / TILE);
    const y = Math.floor((lat - a[2]) / a[3] / TILE);
    return {
        x: Math.max(0, Math.min(level.n - 1, x)),
        y: Math.max(level.ty0, Math.min(level.ty1, y)),
    };
}

/** @returns {boolean} Whether a held box holds a tile of its level */
function holds(held, n, x, y) {
    return y >= held.y0 && y < held.y0 + held.h && inColumns(x, held.x0, held.w, n);
}

/**
 * The tiles of a held pick's level a leaf coarser than it reads: its own at that level (2^(level − z) a side) that the
 * box holds; none for a leaf at the level or finer (it reads the pick anyway)
 * @param {Object} grid
 * @param {{z: number, x: number, y: number}} leaf
 * @param {Object|null} held - {level, x0, y0, w, h}: tiles of `level`, columns from x0 east (round the world)
 * @param {(x: number, y: number) => void} visit
 */
export function heldTilesOf(grid, leaf, held, visit) {
    if (!held || leaf.z >= held.level) return;
    const k = held.level - leaf.z;
    const n = grid.levels[held.level].n;
    const y0 = Math.max(leaf.y << k, held.y0);
    const y1 = Math.min(((leaf.y + 1) << k) - 1, held.y0 + held.h - 1);
    const x0 = leaf.x << k;
    const x1 = ((leaf.x + 1) << k) - 1;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (inColumns(x, held.x0, held.w, n)) visit(x, y);
}

/** @returns {number} How many tiles of a held box a leaf reads (heldTilesOf, counted) */
function heldCountOf(grid, leaf, held) {
    if (!held || leaf.z >= held.level) return 0;
    const k = held.level - leaf.z;
    const rows = Math.min(((leaf.y + 1) << k) - 1, held.y0 + held.h - 1) - Math.max(leaf.y << k, held.y0) + 1;
    if (rows <= 0) return 0;
    return rows * columnsIn(leaf.x << k, ((leaf.x + 1) << k) - 1, held.x0, held.w, grid.levels[held.level].n);
}

/**
 * Whether every point of a leaf reads the held level (none reads the leaf's own tile): the box holds its tiles of that
 * level and the column east and row south of them (its last points, on its east and south edges, lie there)
 */
function fullyHeld(grid, leaf, held) {
    if (!held || leaf.z >= held.level) return false;
    const k = held.level - leaf.z;
    const level = grid.levels[held.level];
    // Its rows and the one south of them; none past the level's last (its south edge is the pole's point there)
    const ya = leaf.y << k;
    const yb = Math.min((leaf.y + 1) << k, level.ty1);
    if (ya < held.y0 || yb > held.y0 + held.h - 1) return false;
    // Its columns and the one east of them, round the world
    const xa = leaf.x << k;
    const xb = (leaf.x + 1) << k;
    let cols = columnsIn(xa, Math.min(xb, level.n - 1), held.x0, held.w, level.n);
    if (xb >= level.n && inColumns(xb, held.x0, held.w, level.n)) cols++;
    return cols === xb - xa + 1;
}

/**
 * The box of a picked level held round the middle of the screen (Kaveh 2026-11-20, design "A picked level": "held
 * around the middle of the screen, over as many nodes as the atlas holds, nearest first"): a square of its tiles
 * round the middle's, as wide as `room` tiles allow (the tiles of it the nodes coarser than the pick read, with their
 * ancestors two and four levels up), within the level's rows; null when no node is coarser than the pick (each reads
 * it anyway) or no room is left.
 * @param {Object} grid
 * @param {{z: number, x: number, y: number}[]} leaves
 * @param {number} level - The pick
 * @param {{x: number, y: number}} centre - The middle's tile at that level (tileAt)
 * @param {number} room - Tiles the box may add
 * @returns {{level: number, x0: number, y0: number, w: number, h: number, cx: number, cy: number, r: number}|null}
 */
export function heldBox(grid, leaves, level, centre, room) {
    const L = grid.levels[level];
    const coarse = leaves.filter((leaf) => leaf.z < level);
    if (!coarse.length || !(room >= HELD_COST)) return null;
    const boxOf = (r) => {
        const y0 = Math.max(L.ty0, centre.y - r);
        const y1 = Math.min(L.ty1, centre.y + r);
        const w = Math.min(L.n, 2 * r + 1);
        const x0 = w >= L.n ? 0 : (((centre.x - r) % L.n) + L.n) % L.n;
        return { level, x0, y0, w, h: y1 - y0 + 1, cx: centre.x, cy: centre.y, r };
    };
    const cost = (box) => {
        let n = 0;
        for (const leaf of coarse) n += heldCountOf(grid, leaf, box);
        return n * HELD_COST;
    };
    // The widest that fits: from the middle's tile alone to the whole level
    let lo = -1;
    let hi = Math.max(L.n, L.ty1 - L.ty0 + 1);
    while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (cost(boxOf(mid)) <= room) lo = mid;
        else hi = mid;
    }
    if (lo < 0) return null;
    const box = boxOf(lo);
    return cost(box) > 0 ? box : null;
}

/** @returns {number} The tiles a held box adds, with their ancestors (heldBox's estimate) */
export function heldCost(grid, leaves, held) {
    let n = 0;
    for (const leaf of leaves) n += heldCountOf(grid, leaf, held);
    return n * HELD_COST;
}

/** @returns {boolean} Whether two data plans draw alike: the same last level, the same held box */
function samePlan(a, b) {
    if (a.cap !== b.cap) return false;
    const p = a.held;
    const q = b.held;
    if (!p || !q) return !p && !q;
    return p.level === q.level && p.x0 === q.x0 && p.y0 === q.y0 && p.w === q.w && p.h === q.h;
}

/**
 * The data level a point reads (degrees, in a leaf): the leaf's level, never past the last level drawn; a picked level
 * inside its held box for a leaf coarser than it. The shader's qtDataLevel, at the point's own tile.
 * @param {Object} grid
 * @param {{z: number}} leaf
 * @param {number} lon
 * @param {number} lat
 * @param {{cap?: number, held?: Object|null}} [plan]
 * @returns {number}
 */
export function pointData(grid, leaf, lon, lat, plan = {}) {
    const held = plan.held ?? null;
    if (held && leaf.z < held.level) {
        const t = tileAt(grid, held.level, lon, lat);
        if (holds(held, grid.levels[held.level].n, t.x, t.y)) return held.level;
    }
    return Math.min(leaf.z, plan.cap ?? grid.maxZoom, grid.maxZoom);
}

/**
 * Where the ground is drawn at each level, for the drape (Kaveh 2026-11-21, "Drawn level − 2"): per leaf its box at its
 * mesh level, and inside a held pick's box the part a coarser leaf draws at the pick (the box of its held tiles). Each
 * box is grown by the few pixels its points lie past it: at their data pixels' centres, shifted by the pyramid's
 * alignment, and along an edge toward a coarser node on that node's points (degrees, west under east unwrapped).
 * @param {Object} grid
 * @param {{z: number, x: number, y: number}[]} leaves
 * @param {{cap?: number, held?: Object|null}} [plan] - The last level drawn; a picked level's held box
 * @returns {{level: number, w: number, e: number, s: number, n: number}[]}
 */
export function drawnParts(grid, leaves, plan = {}) {
    const cap = plan.cap ?? grid.maxZoom;
    const held = plan.held ?? null;
    const pixel = (z) => {
        const a = grid.levels[z].ideal;
        return Math.max(Math.abs(a[1]), Math.abs(a[3]));
    };
    const parts = [];
    for (const leaf of leaves) {
        const nb = nodeBox(grid, leaf.z, leaf.x, leaf.y);
        // Four of its own pixels (a coarser neighbour's half pixel along an edge), three of its data level's (the
        // centre and the alignment past its last level or under a pick)
        const m = Math.max(4 * pixel(leaf.z), 3 * pixel(Math.min(leaf.z, cap, grid.maxZoom)));
        parts.push({ level: leaf.z, w: nb.w - m, e: nb.e + m, s: nb.s - m, n: nb.n + m });
        if (!held || leaf.z >= held.level) continue;
        let x0 = Infinity;
        let x1 = -Infinity;
        let y0 = Infinity;
        let y1 = -Infinity;
        heldTilesOf(grid, leaf, held, (x, y) => {
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
        });
        if (x1 < x0) continue;
        const a = nodeBox(grid, held.level, x0, y0);
        const b = nodeBox(grid, held.level, x1, y1);
        parts.push({ level: held.level, w: a.w - m, e: b.e + m, s: b.s - m, n: a.n + m });
    }
    return parts;
}

/**
 * The tiles the page table names, by data level: each leaf's data tile and the eight around it (its points' normals
 * read a pixel past its edges), a held pick's tiles under it and the ones around them, the roots' level whole; and per
 * level its band, the box of columns and rows holding them (columns round the world by the shortest way where the
 * pyramid wraps).
 * @param {Object} grid
 * @param {{z: number, x: number, y: number}[]} leaves
 * @param {{cap?: number, held?: Object|null}} [plan] - The last level drawn; a picked level's held box
 * @returns {{tiles: Map<number, Set<number>>, bands: Map<number, {x0: number, y0: number, w: number, h: number}>}}
 *   tiles: per level, y × 2^24 + x
 */
export function pageBands(grid, leaves, plan = {}) {
    const cap = plan.cap ?? grid.maxZoom;
    const held = plan.held ?? null;
    const tiles = new Map();
    const add = (D, x, y) => {
        const level = grid.levels[D];
        if (y < level.ty0 || y > level.ty1) return;
        if (x < level.tx0 || x > level.tx1) {
            if (!level.wraps) return;
            x = ((x % level.n) + level.n) % level.n;
        }
        let set = tiles.get(D);
        if (!set) tiles.set(D, (set = new Set()));
        set.add(y * SPAN + x);
    };
    const r = grid.levels[grid.root];
    for (let y = r.ty0; y <= r.ty1; y++) for (let x = r.tx0; x <= r.tx1; x++) add(grid.root, x, y);
    // A data tile and the ring round it (the points at its edges read past it); past the base's last level only the
    // tiles a source has (Kaveh 2026-11-26, "Fix before deploying": a place without one reads its own finest level,
    // qtPlaceLevel)
    const around = (D, x, y) => {
        const n = grid.levels[D].n;
        for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
                if ((dx || dy) && D > grid.baseMax && !hasData(grid, D, (((x + dx) % n) + n) % n, y + dy)) continue;
                add(D, x + dx, y + dy);
            }
        }
    };
    // A held pick's tiles, once each (their rings overlap)
    const heldTiles = new Set();
    for (const leaf of leaves) {
        const t = dataTile(grid, leaf, cap);
        around(t.D, t.x, t.y);
        heldTilesOf(grid, leaf, held, (x, y) => heldTiles.add(y * SPAN + x));
    }
    for (const k of heldTiles) around(held.level, k % SPAN, Math.floor(k / SPAN));
    const bands = new Map();
    for (const [D, set] of tiles) {
        const level = grid.levels[D];
        let y0 = Infinity;
        let y1 = -Infinity;
        const columns = new Set();
        for (const k of set) {
            const y = Math.floor(k / SPAN);
            y0 = Math.min(y0, y);
            y1 = Math.max(y1, y);
            columns.add(k % SPAN);
        }
        const cols = [...columns].sort((a, b) => a - b);
        let x0 = cols[0];
        let w = cols[cols.length - 1] - cols[0] + 1;
        if (level.wraps && cols.length > 1) {
            // The widest gap between columns, round the world: the band starts past it
            let gap = cols[0] + level.n - cols[cols.length - 1];
            let start = cols[0];
            for (let i = 1; i < cols.length; i++) {
                if (cols[i] - cols[i - 1] > gap) {
                    gap = cols[i] - cols[i - 1];
                    start = cols[i];
                }
            }
            x0 = start;
            w = level.n - gap + 1;
        }
        bands.set(D, { x0, y0, w, h: y1 - y0 + 1 });
    }
    return { tiles, bands };
}

/**
 * The page table for a set of leaves: per data level its band (pageBands), laid out one after the other, row-major
 * (`starts`: each band's first texel); each named tile's texel (r, g, b, a): its atlas slot (r), else its nearest
 * ancestor's (g) and the levels up to it (b); -1 where none; the band's other texels -1 (the shader walks up a level);
 * a its fade's start, with the tile it read before while it fades (Kaveh 2026-11-23, "a cheap fade": tileFade.js).
 * @param {Object} grid
 * @param {{z: number, x: number, y: number}[]} leaves
 * @param {(z: number, x: number, y: number) => number} slotFor - A tile's atlas slot, -1 when it holds none
 * @param {{cap?: number, held?: Object|null}} [plan] - As pageBands
 * @param {(D: number, x: number, y: number, read: {slot: number, up: number}) => ({start: number, slot: number, up:
 *   number}|null)} [fades] - A named tile's fade from the tile it reads (its own, up 0, or its ancestor's): since when,
 *   from which tile and how many levels up from the entry's (slot -1: none); none: no fades
 * @returns {{bands: Map, starts: Map, total: number, data: Float32Array, missing: number}} missing: named tiles shown
 *   by an ancestor
 */
export function pageTable(grid, leaves, slotFor, plan = {}, fades = null) {
    const { tiles, bands } = pageBands(grid, leaves, plan);
    const starts = new Map();
    let total = 0;
    for (const D of [...bands.keys()].sort((a, b) => a - b)) {
        starts.set(D, total);
        const b = bands.get(D);
        total += b.w * b.h;
    }
    const data = new Float32Array(total * 4).fill(-1);
    const known = new Map();
    const slot = (z, x, y) => {
        const key = nodeKey(z, x, y);
        let s = known.get(key);
        if (s === undefined) {
            s = slotFor(z, x, y);
            known.set(key, s);
        }
        return s;
    };
    let missing = 0;
    for (const [D, set] of tiles) {
        const b = bands.get(D);
        const n = grid.levels[D].n;
        const start = starts.get(D);
        for (const k of set) {
            const y = Math.floor(k / SPAN);
            const x = k % SPAN;
            const at = (start + (y - b.y0) * b.w + ((((x - b.x0) % n) + n) % n)) * 4;
            data[at + 2] = 0;
            data[at + 3] = FADE_NONE;
            // The nearest tile the atlas holds `from` levels up and more (down to level 0: a pick under the roots'
            // level reads its own levels)
            const ancestor = (from) => {
                for (let up = from; D - up >= 0; up++) {
                    const s = slot(D - up, x >> up, y >> up);
                    if (s >= 0) return { slot: s, up };
                }
                return null;
            };
            const own = slot(D, x, y);
            let read = null;
            if (own >= 0) {
                data[at] = own;
                read = { slot: own, up: 0 };
            } else {
                missing++;
                read = ancestor(1);
                if (read) {
                    data[at + 1] = read.slot;
                    data[at + 2] = read.up;
                }
            }
            const fade = read && fades ? fades(D, x, y, read) : null;
            if (!fade) continue;
            data[at + 3] = fade.start;
            if (fade.slot < 0) continue;
            if (own >= 0) {
                data[at + 1] = fade.slot;
                data[at + 2] = fade.up;
            } else {
                data[at] = packBefore(fade.slot, fade.up);
            }
        }
    }
    return { bands, starts, total, data, missing };
}

/**
 * A data tile's slot as the shader finds it in a page table (qtSlot): its own, else its nearest ancestor's the table
 * names, walking up a level wherever its band names none.
 * @param {Object} grid
 * @param {Object} table - pageTable
 * @param {number} D - Data level
 * @param {number} tx
 * @param {number} ty
 * @returns {{slot: number, up: number}} slot -1: none
 */
export function pageSlot(grid, table, D, tx, ty) {
    const up = pageUp(table, D, tx, ty);
    return up < 0 ? { slot: -1, up: 0 } : { slot: _slot, up };
}

/** The slot pageUp found */
let _slot = -1;

/**
 * The levels up from data tile (D, tx, ty) to the tile the page table draws it from (pageSlot without an object: the
 * CPU readers ask about a million a second); its slot left in _slot
 * @returns {number} -1: none
 */
function pageUp(table, D, tx, ty) {
    for (let up = 0; D - up >= 0; up++) {
        const l = D - up;
        const b = table.bands.get(l);
        if (!b) continue;
        const n = 2 ** l;
        const cx = ((((tx >> up) - b.x0) % n) + n) % n;
        const cy = (ty >> up) - b.y0;
        if (cx >= b.w || cy < 0 || cy >= b.h) continue;
        const at = (table.starts.get(l) + cy * b.w + cx) * 4;
        if (table.data[at] >= 0) {
            _slot = table.data[at];
            return up;
        }
        if (table.data[at + 1] >= 0) {
            _slot = table.data[at + 1];
            return up + table.data[at + 2];
        }
    }
    return -1;
}

/**
 * The level drawn at a point (Kaveh 2026-11-20, design "Hover and the probe": its values "read at the level drawn at
 * that point"): the leaf holding it, walked down from its root through the nodes split; its data level there
 * (pointData); as the page table shows that tile (one not in yet: its nearest ancestor's level).
 * @param {Object} grid
 * @param {{split: Set<number>, leaves: Set<number>, cap: number, held: Object|null, table: Object}} drawn - What is
 *   drawn: the nodes split and the leaves (nodeKey), the last level drawn, a held pick's box, the page table
 * @param {number} lon - Degrees
 * @param {number} lat
 * @returns {{level: number, data: number, z: number}|null} The level drawn, the data level wanted, the leaf's mesh
 *   level; null where no node is drawn (outside the box, off screen) or none of its tiles is held
 */
export function drawnLevelAt(grid, drawn, lon, lat) {
    // The point's tile at the last mesh level: every coarser level's by halving (the nodes' grid doubles a level)
    const top = grid.levels[grid.meshMax];
    const a = top.ideal;
    const X = Math.max(0, Math.min(top.n - 1, Math.floor((wrapLon(lon) - a[0]) / a[1] / TILE)));
    const Y = Math.max(top.ty0, Math.min(top.ty1, Math.floor((lat - a[2]) / a[3] / TILE)));
    let z = -1;
    for (let l = grid.root; l <= grid.meshMax; l++) {
        const s = grid.meshMax - l;
        const key = nodeKey(l, X >> s, Y >> s);
        if (drawn.split.has(key)) continue;
        if (drawn.leaves.has(key)) z = l;
        break;
    }
    if (z < 0) return null;
    let D = Math.min(z, drawn.cap, grid.maxZoom);
    const held = drawn.held;
    if (held && z < held.level) {
        const s = grid.meshMax - held.level;
        if (holds(held, grid.levels[held.level].n, X >> s, Y >> s)) D = held.level;
    }
    const s = grid.meshMax - D;
    const up = drawn.table ? pageUp(drawn.table, D, X >> s, Y >> s) : 0;
    if (up < 0) return null;
    return { level: D - up, data: D, z };
}

/**
 * The order the loader asks for the tiles in: the roots, then the leaves' ancestors four levels up, then two levels up,
 * then the leaves' own data tiles, each pass from the leaf nearest the middle of the screen out; every tile once. A
 * held pick's tiles count as their leaf's (its own then only when some of its points read it).
 * @param {Object} grid
 * @param {{z: number, x: number, y: number}[]} leaves
 * @param {number[]} [priority] - Per leaf, its distance from the middle of the screen (smaller first)
 * @param {{cap?: number, held?: Object|null}} [plan] - As pageBands
 * @returns {{z: number, x: number, y: number}[]} Data tiles
 */
export function fetchOrder(grid, leaves, priority = null, plan = {}) {
    const cap = plan.cap ?? grid.maxZoom;
    const held = plan.held ?? null;
    const out = [];
    const seen = new Set();
    const add = (z, x, y) => {
        const key = nodeKey(z, x, y);
        if (seen.has(key)) return;
        seen.add(key);
        // Past the base's last level only a source's own tiles exist
        if (z > grid.baseMax && !hasData(grid, z, x, y)) return;
        out.push({ z, x, y });
    };
    const r = grid.levels[grid.root];
    if (r.exists) for (let y = r.ty0; y <= r.ty1; y++) for (let x = r.tx0; x <= r.tx1; x++) add(grid.root, x, y);
    const order = leaves.map((_, i) => i);
    if (priority) order.sort((a, b) => priority[a] - priority[b]);
    // A held pick's tiles listed per leaf; without one, each leaf's data tile found as the passes go (no list a leaf)
    const tiles = held
        ? leaves.map((leaf) => {
              const list = fullyHeld(grid, leaf, held) ? [] : [dataTile(grid, leaf, cap)];
              heldTilesOf(grid, leaf, held, (x, y) => list.push({ D: held.level, x, y }));
              return list;
          })
        : null;
    const own = tiles ? null : leaves.map((leaf) => dataTile(grid, leaf, cap));
    for (const up of [4, 2, 0]) {
        for (const i of order) {
            if (!tiles) {
                const t = own[i];
                if (t.D - up >= Math.min(grid.root, t.D)) add(t.D - up, t.x >> up, t.y >> up);
                continue;
            }
            for (const t of tiles[i]) {
                // Never under the roots' level (held anyway), but a pick under it reads its own
                if (t.D - up >= Math.min(grid.root, t.D)) add(t.D - up, t.x >> up, t.y >> up);
            }
        }
    }
    return out;
}

/**
 * The leaf holding a point (degrees), walked down from its root through the nodes split, as drawnLevelAt walks (no
 * scan of every leaf: each update asks for the middle of the screen's)
 * @param {Object} grid
 * @param {Set<number>|null} split - The nodes split (nodeKey)
 * @param {Set<number>} leaves - The leaves (nodeKey)
 * @param {number} lon
 * @param {number} lat
 * @returns {{z: number, x: number, y: number}|null}
 */
export function leafUnder(grid, split, leaves, lon, lat) {
    const top = grid.levels[grid.meshMax];
    const a = top.ideal;
    const X = Math.max(0, Math.min(top.n - 1, Math.floor((wrapLon(lon) - a[0]) / a[1] / TILE)));
    const Y = Math.max(top.ty0, Math.min(top.ty1, Math.floor((lat - a[2]) / a[3] / TILE)));
    for (let l = grid.root; l <= grid.meshMax; l++) {
        const s = grid.meshMax - l;
        const key = nodeKey(l, X >> s, Y >> s);
        if (split?.has(key)) continue;
        return leaves.has(key) ? { z: l, x: X >> s, y: Y >> s } : null;
    }
    return null;
}

/** @returns {{z: number, x: number, y: number}|null} The leaf holding a point (degrees) */
export function leafAt(grid, leaves, lon, lat) {
    for (const leaf of leaves) {
        const nb = nodeBox(grid, leaf.z, leaf.x, leaf.y);
        if (lat < nb.s || lat > nb.n) continue;
        const l = nb.w + ((((lon - nb.w) % 360) + 360) % 360);
        if (l <= nb.e) return leaf;
    }
    return null;
}

/** The node's grid, shared by every node: points (i, j) east and south, 0..SEGMENTS; two triangles a cell */
function nodeGrid() {
    const side = SEGMENTS + 1;
    const position = new Float32Array(side * side * 3);
    for (let j = 0; j < side; j++) {
        for (let i = 0; i < side; i++) {
            const o = (j * side + i) * 3;
            position[o] = i;
            position[o + 1] = j;
        }
    }
    const index = new Uint16Array(SEGMENTS * SEGMENTS * 6);
    let k = 0;
    for (let j = 0; j < SEGMENTS; j++) {
        for (let i = 0; i < SEGMENTS; i++) {
            const a = j * side + i;
            const c = a + side;
            index.set([a, c, a + 1, a + 1, c, c + 1], k);
            k += 6;
        }
    }
    return { position: new THREE.BufferAttribute(position, 3), index: new THREE.BufferAttribute(index, 1) };
}

/** The quadtree's vertex shader: a node's point placed on the sphere from the page table's heights, edges stitched */
const QUADTREE_VERTEX_GLSL = `
${ATLAS_UNIFORMS_GLSL}
            uniform float mean;
            uniform float stdDev;
            uniform float stdDev_mult;
            uniform float normMin;
            uniform float normMax;
            // The globe's sea level and relief as it is grown (applySphereRelief)
            uniform float globeRadius;
            uniform float globeRescaleSurface;
            uniform float globeRescaleDepth;

            // The quadtree (GlobeQuadtree.js): the page table, row-major, per data level a band of its tiles (its
            // first column and row, its columns and rows; its first texel): each tile's atlas slot (r), else its
            // nearest parent's (g) and the levels up to it (b); per data level a mosaic pixel's longitude (x + p y) and
            // latitude (z + p w); per mesh level the data's first and past-last pixel row; the poles
            uniform highp sampler2D qtPages;
            uniform float qtPagesWidth;
            uniform vec4 qtBand[${LEVELS}];
            uniform float qtBandStart[${LEVELS}];
            uniform vec4 qtAffine[${LEVELS}];
            uniform vec2 qtRows[${LEVELS}];
            uniform vec4 qtPole;      // the north pole, the south pole (1: the pyramid reaches it), their heights
            uniform int qtDataMax;    // the last level drawn: the pyramid's, or a picked Data Resolution level
            // A picked level held round the middle of the screen (qtHeldOn 1): its level and its box of tiles (first
            // column and row, columns and rows; columns round the world)
            uniform float qtHeldOn;
            uniform int qtHeldLevel;
            uniform vec4 qtHeld;
            // On the plane (qtPlane 1, phase 5): per data level where the data viewport's centre falls among its
            // pixels (whole column and row, their fractions); world units per degree; the plane's vertical rule
            // (rescaleYSurface / rescaleYDepth: metres × WORLD_Y_PER_METER × exaggeration); the mesh's model matrix
            // lays its east, north, up in the world (east +X, north −Z, up +Y, sea level at its Y)
            uniform float qtPlane;
            uniform vec4 qtPlaneAt[${LEVELS}];
            uniform float qtPlaneScale;
            uniform float rescaleYSurface;
            uniform float rescaleYDepth;

            // Per node: its mesh level, column and row (its data level); how many levels coarser the node across its
            // west, east, north and south edges is; at its north-west, north-east, south-west and south-east corners
            in vec4 qtNode;
            in vec4 qtEdge;
            in vec4 qtCorner;

            out vec2 vUv;
            out float vElevation;
            out float vRawElevation;
            out float vElevGrad;
            out vec3 vNormal;
            out vec3 vWorldPosition;
            out vec3 vViewPosition;
            out float vAO;
            out float vSlopeFactor;
            // Where the point is drawn: its longitude (the node's own, unwrapped: past 180° at its east edge) and latitude
            out vec2 vGeo;
            // The node's mesh level (the drape's level, phase 3)
            flat out float vQtLevel;

${ATLAS_SAMPLE_GLSL}
${TILE_FADE_GLSL}

            float globeLift(float e) {
                return e * (e >= 0.0 ? globeRescaleSurface : globeRescaleDepth);
            }

            // The plane's lift of a height (its shared vertical rule)
            float planeLift(float e) {
                return e * (e >= 0.0 ? rescaleYSurface : rescaleYDepth);
            }

            // The atlas slot of data tile (D, tx, ty), else of its nearest ancestor the page table names, and the
            // levels up to it; slot -1: none. Its entry's fade (tileFade.js): its start, and the tile it read before
            // with its levels up from D (x -1: none)
            ivec2 qtSlot(int D, int tx, int ty, out float fadeStart, out ivec2 before) {
                fadeStart = ${FADE_NONE.toFixed(1)};
                before = ivec2(-1, 0);
                int width = int(qtPagesWidth);
                for (int up = 0; up < ${LEVELS}; up++) {
                    int l = D - up;
                    if (l < 0) break;
                    vec4 band = qtBand[l];
                    int cx = ((tx >> up) - int(band.x)) & ((1 << l) - 1);
                    int cy = (ty >> up) - int(band.y);
                    if (cx < int(band.z) && cy >= 0 && cy < int(band.w)) {
                        int at = int(qtBandStart[l]) + cy * int(band.z) + cx;
                        vec4 entry = texelFetch(qtPages, ivec2(at - (at / width) * width, at / width), 0);
                        if (entry.r < 0.0 && entry.g < 0.0) continue;
                        fadeStart = entry.a;
                        before = tileFadeBefore(entry);
                        before.y += up;
                        if (entry.r >= 0.0) return ivec2(int(entry.r), up);
                        return ivec2(int(entry.g), up + int(entry.b));
                    }
                }
                return ivec2(-1, 0);
            }

            // Data pixel q of level D read from a tile up levels above it (its texel exactly at 0; between its texels
            // above)
            float qtSampleUp(int slot, int up, int tx, int ty, ivec2 q) {
                int k = 1 << up;
                vec2 local = vec2(q & 255) + 0.5;
                vec2 uv = (vec2(ivec2(tx, ty) & (k - 1)) * 256.0 + local) / (256.0 * float(k));
                return sampleAtlasSlot(slot, uv);
            }

            // The finest level from D down whose page table names data pixel q's tile (Kaveh 2026-11-26, "Fix before
            // deploying"): past the base's last level a mosaic's levels are sparse, a place without D's tile is drawn
            // from its finest level's own pixels, as the pyramid's past its last level; read between a parent's texels
            // there (clamped to its tile), every tile edge showed as a dark line. Its tile while it loads: D (its
            // parent read eased in). From the point's own place: every node sharing the point reads it alike
            int qtPlaceLevel(int D, ivec2 q) {
                int tx = q.x >> 8;
                int ty = q.y >> 8;
                int width = int(qtPagesWidth);
                for (int up = 0; up < ${LEVELS}; up++) {
                    int l = D - up;
                    if (l < 0) break;
                    vec4 band = qtBand[l];
                    int cx = ((tx >> up) - int(band.x)) & ((1 << l) - 1);
                    int cy = (ty >> up) - int(band.y);
                    if (cx < int(band.z) && cy >= 0 && cy < int(band.w)) {
                        int at = int(qtBandStart[l]) + cy * int(band.z) + cx;
                        vec4 entry = texelFetch(qtPages, ivec2(at - (at / width) * width, at / width), 0);
                        if (entry.r >= 0.0 || entry.g >= 0.0) return l;
                    }
                }
                return D;
            }

            // The height at data pixel q of level D (its texel exactly; a parent's read between its texels); a tile
            // just come eased in from the one it replaced (Kaveh 2026-11-23, "a cheap fade"), the mean where none
            float qtHeight(int D, ivec2 q) {
                int tx = q.x >> 8;
                int ty = q.y >> 8;
                float fadeStart;
                ivec2 before;
                ivec2 slot = qtSlot(D, tx, ty, fadeStart, before);
                if (slot.x < 0) return mean;
                float h = qtSampleUp(slot.x, slot.y, tx, ty, q);
                float t = tileFadeAt(fadeStart);
                if (t >= 1.0) return h;
                float was = before.x < 0 ? mean : qtSampleUp(before.x, before.y, tx, ty, q);
                return mix(was, h, t);
            }

            struct QtPoint {
                vec3 position;
                vec3 normal;
                float raw;
                float grad;
                float ao;
                // Its longitude (unwrapped) and latitude, degrees
                vec2 geo;
            };

            // The data level a point of mesh level c at its mesh pixel P reads: its own, never past the last level
            // drawn; inside the held box, for a level coarser than the pick, the pick. From the point's own place and
            // level alone: every node sharing the point reads it alike
            int qtDataLevel(int c, ivec2 P) {
                int D = min(c, qtDataMax);
                if (qtHeldOn > 0.5 && c < qtHeldLevel) {
                    ivec2 t = (P << (qtHeldLevel - c)) >> 8;
                    int cx = (t.x - int(qtHeld.x)) & ((1 << qtHeldLevel) - 1);
                    int cy = t.y - int(qtHeld.y);
                    if (cx < int(qtHeld.z) && cy >= 0 && cy < int(qtHeld.w)) D = qtHeldLevel;
                }
                return D;
            }

            // The data pixel of level D a point of mesh level c at mesh pixel P reads (columns unwrapped): past the
            // data, the one under it; a finer level (a held pick), the one in the middle of its footprint
            ivec2 qtPixel(int c, int D, ivec2 P) {
                if (D <= c) return P >> (c - D);
                int k = D - c;
                return (P << k) + ivec2(1 << (k - 1));
            }

            // A point of mesh level c at its mesh pixel P (columns round the world), as a node of that level draws it:
            // its data pixel's height, placed on the sphere as globePlace places the patch's (its normal from the
            // pixels around it, one-sided past a pole); a pole one point, its height at longitude 0. On the plane:
            // east and north of the data viewport's centre in the mesh's own axes, its height on the plane's rule
            QtPoint qtEval(int c, ivec2 P, float minZ, float maxZ) {
                QtPoint pt;
                int D = qtDataLevel(c, P);
                D = qtPlaceLevel(D, qtPixel(c, D, P));
                int world = 256 << D;
                ivec2 q = qtPixel(c, D, P);
                vec4 a = qtAffine[D];
                // Its data pixel's centre, the columns as the node runs (no jump at 180°)
                pt.geo = vec2(a.x + (float(q.x) + 0.5) * a.y, a.z + (float(q.y) + 0.5) * a.w);
                // Its column as the node runs (the plane's place), then within the world (its heights)
                int column = q.x;
                q.x = q.x & (world - 1);
                vec2 rows = qtRows[c];
                bool sphere = qtPlane < 0.5;
                bool northPole = sphere && qtPole.x > 0.5 && P.y <= int(rows.x);
                bool southPole = sphere && qtPole.y > 0.5 && P.y >= int(rows.y);
                float h;
                float l;
                float r;
                float u;
                float d;
                if (northPole || southPole) {
                    h = northPole ? qtPole.z : qtPole.w;
                    l = h;
                    r = h;
                    u = h;
                    d = h;
                } else {
                    h = qtHeight(D, q);
                    l = qtHeight(D, ivec2((q.x - 1) & (world - 1), q.y));
                    r = qtHeight(D, ivec2((q.x + 1) & (world - 1), q.y));
                    u = qtHeight(D, ivec2(q.x, q.y - 1));
                    d = qtHeight(D, ivec2(q.x, q.y + 1));
                }
                float hc = clamp(h, minZ, maxZ);
                if (!sphere) {
                    // On the plane: its pixel's whole-number offset from the data viewport's centre's (small numbers,
                    // precise), in world units; its height on the plane's rule; its normal from the pixels around it
                    // in the plane's east, north, up (one-sided past 90°)
                    vec4 at = qtPlaneAt[D];
                    float latDeg = pt.geo.y;
                    float stepEast = abs(a.y) * qtPlaneScale;
                    float stepNorth = abs(a.w) * qtPlaneScale;
                    float north1 = latDeg + abs(a.w);
                    float south1 = latDeg - abs(a.w);
                    float hu = north1 > 90.0 ? hc : clamp(u, minZ, maxZ);
                    float hd = south1 < -90.0 ? hc : clamp(d, minZ, maxZ);
                    float spanNorth = (north1 > 90.0 || south1 < -90.0) ? 1.0 : 2.0;
                    float slopeEast = (planeLift(clamp(r, minZ, maxZ)) - planeLift(clamp(l, minZ, maxZ))) / (2.0 * stepEast);
                    float slopeNorth = (planeLift(hu) - planeLift(hd)) / (spanNorth * stepNorth);
                    pt.normal = normalize(vec3(-slopeEast, -slopeNorth, 1.0));
                    pt.position = vec3(
                        (float(column - int(at.x)) + 0.5 - at.z) * a.y * qtPlaneScale,
                        (float(q.y - int(at.y)) + 0.5 - at.w) * a.w * qtPlaneScale,
                        planeLift(hc)
                    );
                } else {
                    float radius = globeRadius + globeLift(hc);
                    if (northPole || southPole) {
                        pt.normal = vec3(0.0, northPole ? 1.0 : -1.0, 0.0);
                        pt.position = pt.normal * radius;
                    } else {
                        float latDeg = a.z + (float(q.y) + 0.5) * a.w;
                        float lon = radians(a.x + (float(q.x) + 0.5) * a.y);
                        float lat = radians(clamp(latDeg, -90.0, 90.0));
                        vec3 up = vec3(cos(lat) * sin(lon), sin(lat), cos(lat) * cos(lon));
                        vec3 east = vec3(cos(lon), 0.0, -sin(lon));
                        vec3 north = cross(up, east);
                        float stepNorth = radians(abs(a.w)) * radius;
                        float stepEast = max(radians(abs(a.y)) * radius * cos(lat), 0.02 * stepNorth);
                        float north1 = latDeg + abs(a.w);
                        float south1 = latDeg - abs(a.w);
                        float hu = north1 > 90.0 ? hc : clamp(u, minZ, maxZ);
                        float hd = south1 < -90.0 ? hc : clamp(d, minZ, maxZ);
                        float spanNorth = (north1 > 90.0 || south1 < -90.0) ? 1.0 : 2.0;
                        float slopeEast = (globeLift(clamp(r, minZ, maxZ)) - globeLift(clamp(l, minZ, maxZ))) / (2.0 * stepEast);
                        float slopeNorth = (globeLift(hu) - globeLift(hd)) / (spanNorth * stepNorth);
                        pt.normal = normalize(up - slopeEast * east - slopeNorth * north);
                        pt.position = up * radius;
                    }
                }
                pt.raw = h;
                pt.grad = abs(r - l) + abs(d - u);
                float neighborAvg = (l + r + u + d) * 0.25;
                pt.ao = clamp((neighborAvg - h) / (stdDev * 0.1 + 1.0), 0.0, 1.0);
                return pt;
            }

            void main() {
                float minZ = (normMin != 0.0 || normMax != 0.0) ? normMin : mean - (stdDev_mult * stdDev);
                float maxZ = (normMin != 0.0 || normMax != 0.0) ? normMax : mean + (stdDev_mult * stdDev);
                int i = int(position.x + 0.5);
                int j = int(position.y + 0.5);
                int z = int(qtNode.x + 0.5);
                int nx = int(qtNode.y + 0.5);
                int ny = int(qtNode.z + 0.5);
                vUv = vec2(float(i), float(${SEGMENTS} - j)) / ${SEGMENTS}.0;

                // Levels coarser at this point: a corner's, else its edge's, else none
                int k = 0;
                if (i == 0 && j == 0) k = int(qtCorner.x + 0.5);
                else if (i == ${SEGMENTS} && j == 0) k = int(qtCorner.y + 0.5);
                else if (i == 0 && j == ${SEGMENTS}) k = int(qtCorner.z + 0.5);
                else if (i == ${SEGMENTS} && j == ${SEGMENTS}) k = int(qtCorner.w + 0.5);
                else if (i == 0) k = int(qtEdge.x + 0.5);
                else if (i == ${SEGMENTS}) k = int(qtEdge.y + 0.5);
                else if (j == 0) k = int(qtEdge.z + 0.5);
                else if (j == ${SEGMENTS}) k = int(qtEdge.w + 0.5);

                // Its mesh pixel (8 a segment)
                ivec2 P = ivec2(nx * 256 + i * 8, ny * 256 + j * 8);
                QtPoint pt;
                if (k == 0) {
                    pt = qtEval(z, P, minZ, maxZ);
                } else {
                    // As the coarser node draws its edge: on its points (8 of its pixels apart), between two of them on
                    // the straight line joining them
                    int c = z - k;
                    int shift = 3 + k;
                    ivec2 v0 = P >> shift;
                    ivec2 rem = P - (v0 << shift);
                    QtPoint a = qtEval(c, v0 * 8, minZ, maxZ);
                    if (rem.x != 0 || rem.y != 0) {
                        ivec2 step = rem.x != 0 ? ivec2(8, 0) : ivec2(0, 8);
                        float f = float(rem.x != 0 ? rem.x : rem.y) / float(1 << shift);
                        QtPoint b = qtEval(c, v0 * 8 + step, minZ, maxZ);
                        pt.position = mix(a.position, b.position, f);
                        pt.normal = normalize(mix(a.normal, b.normal, f));
                        pt.raw = mix(a.raw, b.raw, f);
                        pt.grad = mix(a.grad, b.grad, f);
                        pt.ao = mix(a.ao, b.ao, f);
                        // Where it is drawn: on the coarser node's edge, its longitude and latitude between theirs (the
                        // two nodes then read the drape alike along it)
                        pt.geo = mix(a.geo, b.geo, f);
                    } else {
                        pt = a;
                    }
                }

                // Its longitude and latitude (varyings: the node's own longitudes, no jump at 180°)
                vGeo = pt.geo;
                vQtLevel = float(z);

                vRawElevation = pt.raw;
                float clampedElevation = clamp(pt.raw, minZ, maxZ);
                vElevation = (clampedElevation - minZ) / (maxZ - minZ);
                vElevGrad = pt.grad;
                vAO = pt.ao;
                if (qtPlane > 0.5) {
                    // On the plane: its east, north and up through the mesh's model matrix (the plane's axes, sea level)
                    vWorldPosition = (modelMatrix * vec4(pt.position, 1.0)).xyz;
                    vec4 planeView = modelViewMatrix * vec4(pt.position, 1.0);
                    vViewPosition = planeView.xyz;
                    vNormal = normalMatrix * pt.normal;
                    vSlopeFactor = max(pt.normal.z, 0.0);
                    gl_Position = projectionMatrix * planeView;
                } else {
                    vWorldPosition = pt.position;
                    vec4 viewPos = viewMatrix * vec4(pt.position, 1.0);
                    vViewPosition = viewPos.xyz;
                    vNormal = mat3(viewMatrix) * pt.normal;
                    vSlopeFactor = max(dot(pt.normal, normalize(pt.position)), 0.0);
                    gl_Position = projectionMatrix * viewPos;
                }
            }
`;

/**
 * The quadtree's fragment shader: the atlas fragment's shading (terrainShading.js), cut at the data viewport box and
 * at the clipping box by the point's own longitude and latitude; the draped tiles at each point's own level and the
 * globe's picture placed by the same longitude and latitude (phase 3)
 */
const QUADTREE_FRAGMENT_GLSL = `${TERRAIN_FRAGMENT_HEAD_GLSL}
            in vec2 vGeo;
            flat in float vQtLevel;

            // The globe's data viewport box and the clipping box (the sliders): west, east, south, north in degrees,
            // west past east across 180°, every longitude from -180 to 180; on: 1
            uniform vec4 qtBox;
            uniform float qtBoxOn;
            uniform vec4 qtClip;
            uniform float qtClipOn;

            // A picked level held round the middle of the screen (the vertex shader's) and that level's grid as the
            // nodes follow it (no alignment: a mesh pixel's longitude x + p y, latitude z + p w)
            uniform float qtHeldOn;
            uniform int qtHeldLevel;
            uniform vec4 qtHeld;
            uniform vec4 qtHeldIdeal;

            // The draped layers (DrapeTiles.js, its quadtree mode): per layer its coarsest and finest level, its opacity
            // and whether it is drawn on land only (w: 1); the levels every point's drape is lowered by to fit the atlas; drapeMap's texels a row. drapeMap: per layer a head texel for each level 0..${DRAPE_LEVELS - 1} (its band's
            // first column + first row × 4096, columns, rows, first texel; no columns: no band), then the bands,
            // row-major, each texel its tile's slot (r), else its nearest parent's (g) and the levels up to it (b)
            uniform vec4 qtDrapeLayer[4];
            uniform float qtDrapeShift;
            uniform float qtDrapeWidth;
${TILE_FADE_GLSL}

            // Whether a point (its longitude unwrapped, its latitude) lies outside a box
            bool qtOutside(vec4 box, vec2 g) {
                if (g.y < box.z || g.y > box.w) return true;
                if (box.x <= -180.0 && box.y >= 180.0) return false;
                float lon = mod(g.x + 180.0, 360.0) - 180.0;
                return box.x <= box.y ? (lon < box.x || lon > box.y) : (lon < box.x && lon > box.y);
            }

            // The level a point is drawn at (Kaveh 2026-11-21, "Drawn level − 2"): its node's mesh level; for a node
            // coarser than a held pick, the pick inside its box (the vertex shader's qtDataLevel, from the point's own
            // place: its tile of the pick's level)
            int qtDrawnLevel(int z, vec2 g) {
                if (qtHeldOn < 0.5 || z >= qtHeldLevel) return z;
                ivec2 t = ivec2(floor((g - qtHeldIdeal.xz) / (256.0 * qtHeldIdeal.yw)));
                int cx = (t.x - int(qtHeld.x)) & ((1 << qtHeldLevel) - 1);
                int cy = t.y - int(qtHeld.y);
                return cx < int(qtHeld.z) && cy >= 0 && cy < int(qtHeld.w) ? qtHeldLevel : z;
            }

            vec4 qtDrapeTexel(int at) {
                int width = int(qtDrapeWidth);
                return texelFetch(drapeMap, ivec2(at - (at / width) * width, at / width), 0);
            }

            // A layer's colour over a cell of level l (inCell: the point in it) from its tile up levels above: the
            // quarter the cell covers (power-of-two AND: columns past 180 deg too), mipmapped from the gradients of the
            // node's own longitude
            vec4 qtDrapeRead(float slot, int up, ivec2 cell, vec2 inCell, float k, vec2 gdx, vec2 gdy) {
                int s = 1 << up;
                vec2 uv = (inCell + vec2(float(cell.x & (s - 1)), float(cell.y & (s - 1)))) / float(s);
                vec2 kk = vec2(k, -k) / float(s);
                return textureGrad(drapeAtlas, vec3(uv, slot), gdx * kk, gdy * kk);
            }

            // The draped layers over base, bottom to top: each layer at this point's drape level (two coarser than
            // the level drawn here, a pick held there included; lowered by the shift; within its levels),
            // its tile found from the point's longitude and latitude in its band of that level (a coarser band's
            // where that one does not reach), else its nearest parent's quarter; mipmapped from the gradients of the
            // node's own longitude (no seam at 180°), its colours premultiplied, at its opacity. cover: how much
            // they covered
            vec3 qtDrapeTiles(vec3 base, int drawn, vec2 g, vec2 gdx, vec2 gdy, out float cover) {
                vec3 color = base;
                cover = 0.0;
                for (int i = 0; i < 4; i++) {
                    if (i >= drapeCount) break;
                    vec4 info = qtDrapeLayer[i];
                    int lo = int(info.x);
                    for (int l = clamp(drawn - 2 - int(qtDrapeShift), lo, min(int(info.y), ${DRAPE_LEVELS - 1})); l >= lo; l--) {
                        vec4 head = qtDrapeTexel(i * ${DRAPE_LEVELS} + l);
                        if (head.y < 0.5) continue;
                        // The overlay grid at level l: x from 180°W, y from 90°N, square cells
                        float k = exp2(float(l)) / 360.0;
                        vec2 p = vec2((g.x + 180.0) * k, (90.0 - g.y) * k);
                        int n = 1 << l;
                        ivec2 cell = ivec2(int(floor(p.x)), clamp(int(floor(p.y)), 0, (n >> 1) - 1));
                        int corner = int(head.x);
                        int cx = (cell.x - (corner & 4095)) & (n - 1);
                        int cy = cell.y - (corner >> 12);
                        if (cx >= int(head.y) || cy < 0 || cy >= int(head.z)) continue;
                        vec4 entry = qtDrapeTexel(int(head.w) + cy * int(head.y) + cx);
                        // None: nothing of this layer here (outside its box, a gap in its pyramid, nothing in yet)
                        if (entry.r < 0.0 && entry.g < 0.0) break;
                        vec2 inCell = clamp(p - vec2(cell), 0.0, 1.0);
                        // Its own tile, else its nearest parent's quarter
                        vec4 c = entry.r >= 0.0
                            ? qtDrapeRead(entry.r, 0, cell, inCell, k, gdx, gdy)
                            : qtDrapeRead(entry.g, int(entry.b), cell, inCell, k, gdx, gdy);
                        // Just come: eased in from the tile it replaced, else from nothing (Kaveh 2026-11-23, "a cheap
                        // fade"; premultiplied colours blend as they are)
                        float t = tileFadeAt(entry.a);
                        if (t < 1.0) {
                            ivec2 before = tileFadeBefore(entry);
                            vec4 was = before.x < 0
                                ? vec4(0.0)
                                : qtDrapeRead(float(before.x), before.y, cell, inCell, k, gdx, gdy);
                            c = mix(was, c, t);
                        }
                        // Its colours, or recoloured on another ramp (Kaveh 2026-11-28, "Server Bitmap")
                        c = pictureRecolourPremultiplied(c, drapeRecolour[i]);
                        // Its opacity; a layer on land only (Kaveh 2026-11-24, "On land only"), none under sea level
                        float a = info.z * (info.w > 0.5 ? drapeLand : 1.0);
                        color = color * (1.0 - c.a * a) + c.rgb * a;
                        cover = max(cover, c.a * a);
                        break;
                    }
                }
                return color;
            }

            void main() {
                // The draped tiles' gradients: of the node's own longitude (no jump at 180°) and latitude, before any
                // discard (their mipmap level stays defined)
                vec2 geoDx = dFdx(vGeo);
                vec2 geoDy = dFdy(vGeo);
                // Nothing past the data viewport box (Kaveh 2026-11-16, "Inside the box only") or the clipping box
                if (qtBoxOn > 0.5 && qtOutside(qtBox, vGeo)) discard;
                if (qtClipOn > 0.5 && qtOutside(qtClip, vGeo)) discard;
                int drawnLevel = qtDrawnLevel(int(vQtLevel + 0.5), vGeo);
                float fragElev = vElevation;
                float fragRawElev = vRawElevation;
                float fragElevGrad = vElevGrad;
                // The globe's picture (a draped image, not tiles): its image over its box, placed by the point's
                // longitude and latitude, as on the patch
                vec4 overlayColor = vec4(0.0);
                if (overlayOpacity > 0.0) {
                    float lon = mod(vGeo.x + 180.0, 360.0) - 180.0;
                    if (lon < overlayBounds.x) lon += 360.0; // a box past 180°E
                    vec2 olUv = (vec2(lon, vGeo.y) - overlayBounds.xy) / (overlayBounds.zw - overlayBounds.xy);
                    if (olUv.x >= 0.0 && olUv.x <= 1.0 && olUv.y >= 0.0 && olUv.y <= 1.0) {
                        overlayColor = texture(overlayTexture, olUv);
                    }
                }
${terrainColourGlsl('qtDrapeTiles(color.rgb, drawnLevel, vGeo, geoDx, geoDy, drapeCover)')}
            }
`;

/** The uniform values of the atlas material the quadtree's starts from: a copy (its own objects) */
function copyUniforms(from) {
    const out = {};
    for (const [name, u] of Object.entries(from ?? {})) {
        const v = u.value;
        let value = v;
        if (v?.isVector2 || v?.isVector3 || v?.isVector4 || v?.isColor || v?.isMatrix3 || v?.isMatrix4)
            value = v.clone();
        else if (Array.isArray(v)) value = v.map((e) => (e?.clone ? e.clone() : e));
        else if (ArrayBuffer.isView(v)) value = v.slice();
        out[name] = { value };
    }
    return out;
}

/**
 * The globe's quadtree for one DEMTileRenderer: its nodes, page table, loader and instanced mesh, drawn while the
 * renderer draws the globe so (DEMTileRenderer._setQuadtree).
 */
export class GlobeQuadtree {
    /**
     * @param {Object} dem - DEMTileRenderer: metadata, maxZoom, alignmentOffset, options.folder, tileCache,
     *   _tileAtlas, _failedTiles, _fetchIntoCache, _tileUrl, _atlasMaterial, settings, _globeOverlayOn (its picture),
     *   _engine (the detail its frames allow, its camera's flights)
     */
    constructor(dem) {
        this.dem = dem;
        this.grid = null;
        this.group = new THREE.Group();
        this.group.name = 'dem-quadtree';
        this.group.visible = false;
        this.meshes = [];
        this.material = null;
        this.leaves = [];
        /**
         * What is drawn: nodes by mesh level; the middle of the screen's leaf (its mesh level z, its data level there);
         * the data levels drawn (min, max); a picked level and its held box; samples a pixel; tiles wanted, shown by
         * an ancestor
         */
        this.stats = {
            nodes: 0,
            levels: {},
            middle: null,
            data: null,
            pick: null,
            held: null,
            spp: SAMPLES_PER_PIXEL,
            wanted: 0,
            missing: 0,
        };
        /**
         * Called after each commit that changed what it shows (a redraw, the layer's terrain readers): (quadtree,
         * heights) — heights: tiles newly drawn or the terrain shown; false: its nodes alone (the camera moved)
         */
        this.onCommit = null;
        this._uploaded = 0; // tiles the last commit uploaded
        // Its page table's fades across commits (Kaveh 2026-11-23, "a cheap fade": tileFade.js)
        this._fades = new TileFades();
        this._active = false;
        this._shown = false;
        this._ready = false; // the roots are in: drawn from then
        this._camera = null;
        this._rows = 0;
        /** The ground in the middle of the screen (degrees), else under the camera: the loaders start there */
        this.middle = null;
        this._box = null;
        this._clip = null; // the clipping box (the sliders), degrees
        this._split = null;
        this._leafSet = new Set(); // the leaves' nodeKeys
        // The data plan wanted (the last level drawn, a held pick's box) and what the last page table drew (levelAt)
        this._plan = { cap: Infinity, held: null };
        this._drawn = null;
        this._signature = '';
        this._edges = new Float32Array(0);
        this._wanted = [];
        this._cursor = 0;
        this._asked = new Set();
        this._inFlight = 0;
        this._commitTimer = null;
        this._instancesDirty = false;
        this._pagesDirty = true;
        this._pages = null;
        this._pagesData = null;
        this._poles = null;
        // Each tile's lowest and highest height, read once it is held: the nodes' relief for the culling
        this._bounds = new Map();
        this._freshBounds = 0; // tiles to BOUNDS_LEVEL arrived since the last selection
        this._freshFineBounds = 0; // finer tiles arrived since the last selection
        this._boundsChosenAt = 0; // when the last selection read the bounds
        this._spp = SAMPLES_PER_PIXEL; // the samples a pixel the last selection took (update: the atlas's share)
        this._restTimer = null; // the choice afresh once the view rests (REST_MS)
        this._keptSplits = false; // the last selection started from the one before's splits (the hysteresis)
        this._keys = new Map(); // each tile's cache key, by its number
        this._disposed = false;
        /**
         * Where it draws (Kaveh 2026-11-20, phase 5): 'globe' (on the sphere, the globe's frame) or 'plane' (laid flat
         * in the plane's: setPlane)
         */
        this.frame = 'globe';
        this._place = null; // the plane's frame (planePlace): the data viewport's centre, its scale, sea level's Y
        this._floor = 0; // on the plane: no node coarser than this (its Auto floor)
    }

    /** @returns {{lon: number, lat: number, s: number, y0: number}|null} The plane's frame drawn in (null on the globe) */
    get place() {
        return this.frame === 'plane' ? this._place : null;
    }

    /**
     * @returns {{west: number, east: number, south: number, north: number}|null} The box it draws inside: the globe's
     *   data viewport box, or the plane's data viewport (degrees)
     */
    get box() {
        return this._box;
    }

    /**
     * Drawn on the globe or laid flat on the plane (its renderer's projection): another frame starts afresh (no node,
     * camera, box or split of the other's), the mesh's axes and the light's frame set for it
     * @param {'globe'|'plane'} frame
     */
    setFrame(frame) {
        frame = frame === 'plane' ? 'plane' : 'globe';
        if (frame === this.frame) return;
        this.frame = frame;
        this._camera = null;
        this._box = null;
        this._place = null;
        this._split = null;
        clearTimeout(this._restTimer);
        this._restTimer = null;
        this._signature = '';
        this._spp = SAMPLES_PER_PIXEL;
        this.middle = null;
        this.leaves = [];
        this._leafSet = new Set();
        this._edges = new Float32Array(0);
        this._instancesDirty = true;
        this._pagesDirty = true;
        this._drawn = null;
        this._wanted = [];
        this._cursor = 0;
        this._placeGroup();
        const u = this.material?.uniforms;
        if (u) {
            this._frameUniforms(u);
            this._cutAt(u.qtBox, u.qtBoxOn, null);
        }
        if (this._active) this._writeInstances();
    }

    /** The uniforms that tell the frame: the plane's placement or the sphere's; the light's frame (uGlobe) */
    _frameUniforms(u) {
        const plane = this.frame === 'plane';
        u.qtPlane.value = plane ? 1 : 0;
        u.uGlobe.value = plane ? 0 : 1;
        // Its picture: the plane's on the plane, the globe's on the globe
        this.dem._quadtreeOverlayOn?.(this.material);
    }

    /** The mesh's axes: on the plane its east, north, up laid as the plane's (east +X, north −Z, up +Y at sea level) */
    _placeGroup() {
        const g = this.group;
        if (this.frame === 'plane') {
            g.rotation.set(-Math.PI / 2, 0, 0);
            g.position.set(0, this._place?.y0 ?? 0, 0);
        } else {
            g.rotation.set(0, 0, 0);
            g.position.set(0, 0, 0);
        }
        g.updateMatrixWorld(true);
    }

    /**
     * The plane's frame and data viewport (Kaveh 2026-11-20, phase 5): its nodes placed from the view's centre and
     * scale, none outside its box. A pan keeps the last splits (its hysteresis); a zoom (another scale) or a jump (the
     * centre past the box's own size) chooses them afresh, as another box does on the globe
     * @param {{lon: number, lat: number, s: number, y0: number}} place - planePlace
     * @param {{west: number, east: number, south: number, north: number}} box - The data viewport, degrees
     * @param {{floor?: number}} [options] - floor: no node coarser than this level (the plane's Auto floor)
     */
    setPlane(place, box, { floor = 0 } = {}) {
        if (this.frame !== 'plane' || !place || !(place.s > 0)) return;
        const was = this._place;
        const next = { lon: place.lon, lat: place.lat, s: place.s, y0: place.y0 ?? 0 };
        const width = box ? box.east - box.west : 360;
        const height = box ? box.north - box.south : 180;
        const jumped =
            !was ||
            Math.abs(next.s / was.s - 1) > 0.01 ||
            Math.abs(next.lon - was.lon) > width ||
            Math.abs(next.lat - was.lat) > height;
        if (jumped) this._split = null;
        this._place = next;
        this._floor = floor;
        this._box = box ? { west: box.west, east: box.east, south: box.south, north: box.north } : null;
        if (this.group.position.y !== next.y0) this._placeGroup();
        const u = this.material?.uniforms;
        if (u) {
            this._cutAt(u.qtBox, u.qtBoxOn, this._box);
            this._planeUniforms(u);
        }
        this.update();
    }

    /** Where the data viewport's centre falls among each data level's pixels, and its scale (the plane's placement) */
    _planeUniforms(u) {
        const place = this._place;
        if (!place || !this.grid) return;
        const origins = planeOrigins(this.grid, place);
        origins.forEach((o, D) => u.qtPlaneAt.value[D].set(...o));
        u.qtPlaneScale.value = place.s;
    }

    /**
     * The grid from its renderer's pyramid, with its mosaic's shown sources past the base's last level (Kaveh
     * 2026-11-24, "One surface, finest wins": DEMTileRenderer.mosaicSources)
     */
    _makeGrid() {
        const dem = this.dem;
        const sources = dem.mosaicSources ?? [];
        return pyramidGrid(dem.metadata, {
            maxZoom: Math.max(dem.maxZoom, ...sources.map((s) => s.maxZoom)),
            baseMax: dem.maxZoom,
            alignment: dem.alignmentOffset,
            folder: dem.options?.folder || 'dem',
            sources,
        });
    }

    /** The grid's per level rows and data affine, its poles, its last data level */
    _gridUniforms(u) {
        for (const level of this.grid.levels) {
            u.qtRows.value[level.z].set(level.top, level.bottom);
            if (level.z <= this.grid.maxZoom) u.qtAffine.value[level.z].set(...level.affine);
        }
        u.qtPole.value.x = this.grid.poleNorth ? 1 : 0;
        u.qtPole.value.y = this.grid.poleSouth ? 1 : 0;
        u.qtDataMax.value = this.grid.maxZoom;
    }

    /**
     * Its mosaic's shown sources changed (DEMTileRenderer.setMosaicSources): the grid with their levels, each tile's key
     * afresh (a tile under a source is the mosaic's, composed from them: demMosaic.js), the nodes chosen again; what
     * it showed eases into what it shows (tileFade.js)
     */
    mosaicChanged() {
        if (!this.grid || this._disposed) return;
        this.grid = this._makeGrid();
        this._keys.clear();
        const u = this.material?.uniforms;
        if (u) {
            this._gridUniforms(u);
            this._planeUniforms(u);
        }
        this._plan = { cap: Infinity, held: null };
        this._pagesDirty = true;
        this._instancesDirty = true;
        this.update(true);
    }

    /** Built once the pyramid is read: the grid, the mesh and its material */
    _build() {
        if (this.grid || !this.dem.metadata) return !!this.grid;
        const dem = this.dem;
        this.grid = this._makeGrid();
        const uniforms = copyUniforms(dem._atlasMaterial?.uniforms);
        Object.assign(uniforms, {
            // The light's frame: the globe's, or the plane's on the plane (_frameUniforms); no picture, draped tiles,
            // clip or bake of the plane's engine
            uGlobe: { value: 1.0 },
            // Laid flat on the plane (phase 5): per data level the view's centre among its pixels, the scale, the plane's
            // vertical rule (its renderer's, kept by setElevationExaggeration)
            qtPlane: { value: 0 },
            qtPlaneAt: { value: Array.from({ length: LEVELS }, () => new THREE.Vector4()) },
            qtPlaneScale: { value: 1 },
            rescaleYSurface: { value: uniforms.rescaleYSurface?.value ?? dem.settings?.rescaleY ?? 1 },
            rescaleYDepth: { value: uniforms.rescaleYDepth?.value ?? dem.settings?.rescaleY ?? 1 },
            overlayTexture: { value: null },
            overlayOpacity: { value: 0.0 },
            drapeCount: { value: 0 },
            useBake: { value: 0.0 },
            viewportClipEnabled: { value: 0 },
            circularClipEnabled: { value: 0 },
            qtPages: { value: null },
            qtPagesWidth: { value: PAGES_WIDTH },
            // The tiles' fades (tileFade.js): now, seconds of performance.now(), each frame before it draws
            qtNow: { value: performance.now() / 1000 },
            qtBand: { value: Array.from({ length: LEVELS }, () => new THREE.Vector4(0, 0, 0, 0)) },
            qtBandStart: { value: new Float32Array(LEVELS) },
            qtAffine: { value: Array.from({ length: LEVELS }, () => new THREE.Vector4(0, 1, 0, -1)) },
            qtRows: { value: Array.from({ length: LEVELS }, () => new THREE.Vector2()) },
            qtPole: { value: new THREE.Vector4() },
            qtDataMax: { value: this.grid.maxZoom },
            qtHeldOn: { value: 0 },
            qtHeldLevel: { value: this.grid.maxZoom },
            qtHeld: { value: new THREE.Vector4() },
            qtHeldIdeal: { value: new THREE.Vector4() },
            // The draped layers (setDrape): per layer its levels and opacity; the shift; the map's width
            qtDrapeLayer: { value: Array.from({ length: 4 }, () => new THREE.Vector4(1, 1, 0, 0)) },
            qtDrapeShift: { value: 0 },
            qtDrapeWidth: { value: DRAPE_MAP_WIDTH },
            // Pictures recoloured on another ramp (pictureScale.js): the shared textures (the same uniform objects,
            // their textures made on first use), the draped layers' and the picture's (setOverlayRecolour)
            ...pictureScaleUniforms(),
            drapeRecolour: { value: Array.from({ length: 4 }, () => new THREE.Vector2()) },
            overlayRecolour: { value: new THREE.Vector2(...(dem._overlayRecolour ?? [0, 0])) },
            qtBox: { value: new THREE.Vector4(-180, 180, -90, 90) },
            qtBoxOn: { value: 0 },
            qtClip: { value: new THREE.Vector4(-180, 180, -90, 90) },
            qtClipOn: { value: 0 },
        });
        // The values' normalisation and opacity from its renderer's settings, as _updateMaterialUniforms sets them: the
        // atlas material holds them only once the plane's engine has committed, and a quadtree made at the start (the
        // plane's default from 2026-11-22) would copy its defaults (normMin = normMax = 0: the ramp over mean ± 3σ,
        // heights clamped there)
        const st = dem.settings ?? {};
        const set = (name, value) => {
            if (uniforms[name]) uniforms[name].value = value;
        };
        set('mean', st.mean || 0);
        set('stdDev', st.stdDev || 1);
        if (st.stdDevMult != null) set('stdDev_mult', st.stdDevMult);
        set('normMin', st.normMin || 0);
        set('normMax', st.normMax || 0);
        if (st.opacity != null) set('opacity', st.opacity);
        this._gridUniforms(uniforms);
        uniforms.rampTexture = { value: dem.gradientTexture ?? uniforms.rampTexture?.value ?? null };
        this.material = new THREE.ShaderMaterial({
            glslVersion: THREE.GLSL3,
            uniforms,
            vertexShader: QUADTREE_VERTEX_GLSL,
            fragmentShader: QUADTREE_FRAGMENT_GLSL,
            side: THREE.DoubleSide,
            transparent: true,
            depthWrite: true,
            wireframe: !!dem.settings?.wireframe,
        });
        this.material.name = 'dem-quadtree';
        this._base = nodeGrid();
        // The boxes handed over before; its frame (the plane's placement, the light's frame, its picture)
        this._cutAt(uniforms.qtBox, uniforms.qtBoxOn, this._box);
        this._cutAt(uniforms.qtClip, uniforms.qtClipOn, this._clip);
        this._frameUniforms(uniforms);
        this._planeUniforms(uniforms);
        this._placeGroup();
        return true;
    }

    /** A box's uniforms: its degrees, on unless none or the whole globe */
    _cutAt(value, on, box) {
        const whole = !box || (box.west <= -180 && box.east >= 180 && box.south <= -90 && box.north >= 90);
        on.value = whole ? 0 : 1;
        if (box) value.value.set(box.west, box.east, box.south, box.north);
    }

    /** One batch's mesh: the shared grid, BATCH nodes' attributes */
    _batch(i) {
        if (this.meshes[i]) return this.meshes[i];
        const geometry = new THREE.InstancedBufferGeometry();
        geometry.setIndex(this._base.index);
        geometry.setAttribute('position', this._base.position);
        geometry.setAttribute('qtNode', new THREE.InstancedBufferAttribute(new Float32Array(BATCH * 4), 4));
        geometry.setAttribute('qtEdge', new THREE.InstancedBufferAttribute(new Float32Array(BATCH * 4), 4));
        geometry.setAttribute('qtCorner', new THREE.InstancedBufferAttribute(new Float32Array(BATCH * 4), 4));
        geometry.instanceCount = 0;
        // Never culled or picked as a mesh: hover reads the analytic globe
        geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 2);
        const mesh = new THREE.Mesh(geometry, this.material);
        mesh.name = `dem-quadtree-${i}`;
        mesh.frustumCulled = false;
        mesh.renderOrder = 1;
        mesh.raycast = () => {};
        // The tiles' fades read the time it draws at (their material's, shared by every batch)
        mesh.onBeforeRender = (renderer, scene, camera, geo, material) => {
            material.uniforms.qtNow.value = performance.now() / 1000;
        };
        this.group.add(mesh);
        this.meshes[i] = mesh;
        return mesh;
    }

    /**
     * Drawn by its renderer now (the globe, Quadtree, the atlas) or not: off, its tiles unpinned and nothing asked
     * @param {boolean} on
     */
    setActive(on) {
        on = !!on;
        if (on === this._active) return;
        this._active = on;
        if (!on) {
            clearTimeout(this._commitTimer);
            this._commitTimer = null;
            clearTimeout(this._restTimer);
            this._restTimer = null;
            this.dem._tileAtlas?.unpin(this);
            this._showGroup();
            return;
        }
        if (!this._build()) return;
        this._signature = '';
        // Its slots were let go while off: the page table written again
        this._pagesDirty = true;
        this.update();
    }

    /** The dataset's eye: hidden, nothing asked */
    setShown(shown) {
        this._shown = !!shown;
        this._showGroup();
        if (this._shown && this._active) {
            this.update();
            this._pump();
        }
    }

    _showGroup() {
        this.group.visible = this._active && this._shown && this._ready;
    }

    /**
     * The camera the globe is drawn with (GlobeCamera: the globe's frame, its growth in) and the canvas's rows in page
     * pixels (its pixel ratio out: Kaveh 2026-11-23, "Count page pixels"); the drawn ground in the middle of the screen
     * when the host knows it (Kaveh 2026-11-26, "To the drawn relief": the loader starts there, the status bar reads
     * its level there; else the view's ray at sea level)
     * @param {THREE.Camera|null} camera
     * @param {number} rows
     * @param {{lon: number, lat: number}|null} [middle] - Degrees
     */
    setView(camera, rows, middle = null) {
        this._camera = camera ?? null;
        this._rows = rows > 0 ? rows : this._rows;
        this._middleAt = Number.isFinite(middle?.lon) && Number.isFinite(middle?.lat) ? { ...middle } : null;
        this.update();
    }

    /**
     * The globe's data viewport box: nodes outside it not drawn, fragments past it dropped. Another box (+ / −, the
     * world, a file) grows the globe otherwise, a jump of the camera it is drawn with: its nodes chosen afresh, no
     * split kept by the hysteresis from before (Kaveh 2026-11-21, phase 4: the switch's plane box then the world kept
     * 436 L7 nodes where a fresh choice draws 208)
     */
    setBox(box) {
        // The plane's box comes with its frame (setPlane)
        if (this.frame !== 'globe') return;
        const next = box ? { west: box.west, east: box.east, south: box.south, north: box.north } : null;
        const was = this._box;
        const same =
            was === next ||
            (!!was &&
                !!next &&
                was.west === next.west &&
                was.east === next.east &&
                was.south === next.south &&
                was.north === next.north);
        if (!same) this._split = null;
        this._box = next;
        const u = this.material?.uniforms;
        if (u) this._cutAt(u.qtBox, u.qtBoxOn, this._box);
        this.update();
    }

    /**
     * The clipping box (Visualization Controls' sliders, degrees: west past east across 180°): fragments past it
     * dropped, as the patch's (DemLayer._applyClip)
     */
    setClip(box) {
        this._clip = box ? { west: box.west, east: box.east, south: box.south, north: box.north } : null;
        const u = this.material?.uniforms;
        if (u) this._cutAt(u.qtClip, u.qtClipOn, this._clip);
    }

    /**
     * The draped layers read tile by tile (DrapeTiles' quadtree mode, DEMTileRenderer.setDrapeTiles), bottom to top;
     * null: none
     * @param {{atlas: THREE.Texture, map: THREE.Texture, width: number, shift: number, keepsGround: boolean,
     *   layers: {min: number, max: number, opacity: number, landOnly?: boolean, recolour?: number[]}[]}|null} state -
     *   The tiles' array texture; the map (a head texel per layer and level, then the bands) and its texels a row; the
     *   levels every point is lowered by; per layer its coarsest and finest level, its opacity, whether it shows on
     *   land only and its recolouring (pictureScale.js rc)
     */
    setDrape(state) {
        const u = this.material?.uniforms;
        if (!u) return;
        const layers = state?.layers ?? [];
        const count = Math.min(layers.length, u.qtDrapeLayer.value.length);
        u.drapeCount.value = count;
        if (!count) return;
        u.drapeAtlas.value = state.atlas;
        u.drapeMap.value = state.map;
        u.qtDrapeWidth.value = state.width;
        u.qtDrapeShift.value = state.shift;
        for (let i = 0; i < count; i++) {
            const l = layers[i];
            u.qtDrapeLayer.value[i].set(l.min, l.max, l.opacity, l.landOnly ? 1 : 0);
            u.drapeRecolour.value[i].set(l.recolour?.[0] ?? 0, l.recolour?.[1] ?? 0);
        }
        u.drapeKeepsGround.value = state.keepsGround ? 1.0 : 0.0;
    }

    /**
     * What the drape reads by (DrapeTiles' quadtree mode): the grid, the leaves drawn, the last level drawn and a held
     * pick's box, the ground in the middle of the screen; null before anything is drawn
     * @returns {{grid: Object, leaves: Object[], plan: {cap: number, held: Object|null}, middle: Object|null}|null}
     */
    drapeNodes() {
        if (!this._active || !this._ready || !this._drawn || !this.grid) return null;
        return { grid: this.grid, leaves: this.leaves, plan: this._plan, middle: this.middle };
    }

    /** The relief's bounds changed (exaggeration, growth): chosen again */
    reliefChanged() {
        this._signature = '';
        this.update();
    }

    /**
     * The globe's relief as drawn: its lowest and highest radius (heights clamped to the ramp's range, lifted as the
     * shader lifts them over the sea level), and the radius of a height. On the plane the same in world Y: sea level's
     * Y and its vertical rule
     */
    _relief() {
        const u = this.material?.uniforms;
        const plane = this.frame === 'plane';
        if (!u) return { rMin: plane ? 0 : 1, rMax: plane ? 0 : 1, sea: plane ? 0 : 1, radius: () => (plane ? 0 : 1) };
        const ranged = u.normMin.value !== 0 || u.normMax.value !== 0;
        const minZ = ranged ? u.normMin.value : u.mean.value - u.stdDev_mult.value * u.stdDev.value;
        const maxZ = ranged ? u.normMax.value : u.mean.value + u.stdDev_mult.value * u.stdDev.value;
        const up = plane ? u.rescaleYSurface.value : u.globeRescaleSurface.value;
        const down = plane ? u.rescaleYDepth.value : u.globeRescaleDepth.value;
        const sea = plane ? (this._place?.y0 ?? 0) : u.globeRadius.value;
        const radius = (e) => {
            const c = Math.max(minZ, Math.min(maxZ, e));
            return sea + c * (c >= 0 ? up : down);
        };
        const a = radius(minZ);
        const b = radius(maxZ);
        return {
            rMin: Math.min(a, b, sea),
            rMax: Math.max(a, b, sea),
            sea,
            radius,
            stamp: `${minZ} ${maxZ} ${up} ${down} ${sea}`,
        };
    }

    /** @returns {number[]|null} A tile's lowest and highest height, from its heights once the cache holds them */
    _tileBounds(z, x, y) {
        const key = nodeKey(z, x, y);
        const known = this._bounds.get(key);
        if (known) return known;
        const cache = this.dem.tileCache;
        const id = this._keyOf(z, x, y);
        const data = (cache?.peek ? cache.peek(id) : cache?.cache?.get(id))?.floatData;
        if (!data) return null;
        let min = Infinity;
        let max = -Infinity;
        for (let i = 0; i < data.length; i++) {
            const v = data[i];
            if (v < min) min = v;
            if (v > max) max = v;
        }
        // No data at all (NaN): nothing drawn there, no relief
        const bounds = min <= max ? [min, max] : [0, 0];
        this._bounds.set(key, bounds);
        return bounds;
    }

    /**
     * A node's lowest and highest radius: its own data tile's heights once held (Kaveh 2026-11-27: close up a coarse
     * ancestor's let the frustum keep nodes far off screen), else its nearest ancestor's whose heights are known; null:
     * none known (the globe's)
     */
    _reliefOf(relief, z, x, y) {
        const grid = this.grid;
        let l = Math.min(z, grid.maxZoom);
        let tx = x >> (z - l);
        let ty = y >> (z - l);
        for (; l >= grid.root; l--, tx >>= 1, ty >>= 1) {
            const b = this._tileBounds(l, tx, ty);
            if (!b) continue;
            // Its radii kept with it while the relief stays the same
            if (b.stamp !== relief.stamp) {
                b.rMin = relief.radius(b[0]);
                b.rMax = relief.radius(b[1]);
                b.stamp = relief.stamp;
            }
            return b;
        }
        return null;
    }

    /**
     * The nodes for the view now (when it changed), their neighbours' levels, the page table and the loader's queue;
     * a commit shows them
     * @param {boolean} [force]
     */
    update(force = false) {
        if (!this._active || this._disposed || !this._build()) return;
        // A page whose globe never rests (the website's, programs/web-globe) has its nodes chosen at most every
        // engine.chooseEveryMs: each frame's choice took a third of its thread; the last move's comes at the end
        const every = this.dem._engine?.chooseEveryMs ?? 0;
        if (!force && every > 0) {
            const wait = (this._chosenAt ?? -Infinity) + every - performance.now();
            if (wait > 0) {
                this._chooseTimer ??= setTimeout(() => {
                    this._chooseTimer = null;
                    this.update();
                }, wait);
                return;
            }
        }
        const camera = this._camera;
        if (!camera || !(this._rows > 0)) return;
        // On the plane: nothing before its frame (the data viewport's centre and scale)
        const place = this.place;
        if (this.frame === 'plane' && !place) return;
        const grid = this.grid;
        const relief = this._relief();
        const box = this._box;
        // A level picked in Data Resolution (Kaveh 2026-11-20, design "A picked level"): the last level drawn, the
        // mesh three past it, held round the middle of the screen
        const pick = this._pick();
        const { cap, meshMax } = meshLevels(grid, pick);
        // The plane's Auto floor, never past the last level drawn
        const floor = place ? Math.min(this._floor, cap) : 0;
        const signature = [
            ...camera.matrixWorld.elements,
            ...camera.projectionMatrix.elements,
            this._rows,
            box ? [box.west, box.east, box.south, box.north].join(',') : '-',
            place ? [place.lon, place.lat, place.s, place.y0, floor].join(',') : '-',
            relief.rMin,
            relief.rMax,
            pick ?? 'auto',
        ].join(' ');
        if (!force && signature === this._signature) return;
        // A choice made (the interval above counts from it)
        this._chosenAt = performance.now();
        // The view moved: once it rests, the nodes chosen afresh (no split kept by the hysteresis)
        if (signature !== this._signature) this._restLater();
        this._signature = signature;
        this._keptSplits = !!this._split;
        const view = place ? planeView(camera, this._rows, place) : cameraView(camera, this._rows);
        // The ground at the middle of the screen (else under the camera): the loader starts there, the drape's too. The
        // drawn ground the host found there (Kaveh 2026-11-26), else the view's ray at sea level
        const at = this._middleAt;
        const middle = at
            ? groundDirection(place && box ? clampToBox(at, box) : at)
            : place
              ? planeMiddleOf(view, box)
              : middleOf(view, relief.sea);
        this.middle = {
            lon: Math.atan2(middle.x, middle.z) / DEG,
            lat: Math.asin(Math.max(-1, Math.min(1, middle.y))) / DEG,
        };
        // Samples a pixel: 8, fewer while the tiles wanted pass the atlas's share (Kaveh 2026-11-20, design "Limits") or
        // the nodes MAX_NODES. From the last move's, so one selection a move while it still fits (Kaveh 2026-11-21,
        // phase 4: two cost the tilted Alps 5 ms); tiles and nodes grow as the square of the samples a pixel, so a
        // load over the room scales them down by as little as it must (no jump of every node at once), and one under
        // it lets them up again where it predicts they fit
        const capacity = this.dem._tileAtlas?.capacity ?? Infinity;
        const limit = ATLAS_SHARE * capacity;
        const reliefOf = (z, x, y) => this._reliefOf(relief, z, x, y);
        this._freshBounds = 0;
        this._freshFineBounds = 0;
        this._boundsChosenAt = performance.now();
        // At most the share of them the frames allow (DEMEngine.detail: TerrainDetail.js)
        const most = SAMPLES_PER_PIXEL * this._detail();
        let spp = Math.min(most, this._spp);
        let chosen;
        let order;
        let priority;
        // The load of a selection: its tiles over the atlas's room, its nodes over their limit; over 1: too much
        const choose = (s) => {
            chosen = selectNodes(grid, view, { box, relief, reliefOf, spp: s, split: this._split, meshMax, floor });
            // From the middle of the screen out: by the angle from the ground there
            priority = chosen.leaves.map((leaf) => {
                const shape = nodeShape(grid, leaf.z, leaf.x, leaf.y);
                return 1 - (shape.cx * middle.x + shape.cy * middle.y + shape.cz * middle.z);
            });
            order = fetchOrder(grid, chosen.leaves, priority, { cap });
            return Math.max(order.length / limit, chosen.leaves.length / MAX_NODES);
        };
        let load = choose(spp);
        for (let tries = 0; tries < 6 && load > 1 && spp >= 1; tries++) {
            spp *= Math.min(0.97, Math.sqrt(BUDGET_AIM / load));
            load = choose(spp);
        }
        const up = Math.min(most, spp * Math.sqrt(BUDGET_AIM / Math.max(1e-6, load)));
        if (load <= 1 && up > spp * 1.03) {
            const kept = { chosen, order, priority, spp, load };
            spp = up;
            load = choose(spp);
            if (load > 1) ({ chosen, order, priority, spp, load } = kept);
        }
        this._spp = spp;
        // The pick held round the middle of the screen, over the room the atlas has left (a narrower box while the
        // ancestors it brings overrun the estimate)
        let held = null;
        if (pick != null) {
            const heldLimit = ATLAS_SHARE * (Number.isFinite(capacity) ? capacity : DEFAULT_CAPACITY);
            let room = heldLimit - order.length;
            held = this._holdPick(chosen.leaves, middle, pick, room);
            for (let tries = 0; held && tries < 6; tries++) {
                const withHeld = fetchOrder(grid, chosen.leaves, priority, { cap, held });
                if (withHeld.length <= heldLimit) {
                    order = withHeld;
                    break;
                }
                room *= 0.8;
                held = heldBox(grid, chosen.leaves, pick, { x: held.cx, y: held.cy }, room);
                if (tries === 5) held = null;
            }
        }
        const plan = { cap, held };
        if (!samePlan(plan, this._plan)) {
            this._plan = plan;
            this._pagesDirty = true;
        }
        this._split = chosen.split;
        // The same nodes (a small move): their neighbours, attributes and page table stand
        const old = this.leaves;
        const next = chosen.leaves;
        const same =
            old.length === next.length &&
            next.every((l, i) => l.z === old[i].z && l.x === old[i].x && l.y === old[i].y);
        if (!same) {
            this.leaves = next;
            this._leafSet = new Set(next.map((l) => nodeKey(l.z, l.x, l.y)));
            this._edges = neighbourLevels(grid, this.leaves, chosen.split, this._leafSet);
            this._instancesDirty = true;
            this._pagesDirty = true;
        }
        this._wanted = order;
        this._cursor = 0;
        this._stats(middle, spp);
        this._commit();
        this._pump();
    }

    /**
     * Its atlas made again, empty, after a WebGL context loss (DEMTileRenderer.gpuRestored): the page table written
     * again, its tiles uploaded from the cache (a commit's share at a time) and fetched where only the GPU held them
     */
    restored() {
        if (this._disposed) return;
        // What it uploads from now is new to the GPU (its tiles ease in again)
        this._fades.clear();
        this._pagesDirty = true;
        this._instancesDirty = true;
        this._signature = '';
        if (!this._active) return;
        this.update(true);
        this._scheduleCommit();
    }

    /**
     * How long its tiles still ease in (Kaveh 2026-11-23, "a cheap fade"): its layer keeps the frames coming that long
     * @returns {number} ms (0: none)
     */
    fadeLeft() {
        return this._fades.left();
    }

    /**
     * The share of the samples a pixel its engine's frames allow (DEMEngine.detail; Kaveh 2026-11-23, "Adapt to the
     * GPU"): 1 without an engine
     */
    _detail() {
        const share = this.dem._engine?.detail;
        return share > 0 ? Math.min(1, share) : 1;
    }

    /** That share changed (DEMEngine.setDetail): the nodes chosen afresh at the new rule */
    detailChanged() {
        if (!this._active || this._disposed) return;
        this._split = null;
        this.update(true);
    }

    /**
     * Its engine's camera landed (DEMEngine.setFlying): the nodes chosen afresh for the pose it landed on (none of the
     * splits its flight passed through), their tiles asked for
     */
    flightEnded() {
        if (!this._active || this._disposed) return;
        this._split = null;
        this.update(true);
        this._pump();
    }

    /** The nodes chosen afresh once the view has rested REST_MS (each move starts the wait again) */
    _restLater() {
        clearTimeout(this._restTimer);
        this._restTimer = setTimeout(() => {
            this._restTimer = null;
            this._rest();
        }, REST_MS);
    }

    /**
     * The view at rest: its nodes as the rule chooses them for it, whatever the path to it (no split the hysteresis
     * kept from the poses before; nodes only merge, their ancestors held already)
     */
    _rest() {
        if (!this._active || this._disposed || !this._keptSplits) return;
        this._split = null;
        this.update(true);
    }

    /** @returns {number|null} The level picked in Data Resolution (its renderer's), null on Auto */
    _pick() {
        const z = this.dem._userZoom;
        return Number.isFinite(z) ? Math.max(0, Math.min(this.grid.maxZoom, Math.round(z))) : null;
    }

    /**
     * The held box for a pick (heldBox round the middle of the screen's tile, HELD_FILL of the room); the one held
     * before kept while the middle stays in its middle part (HELD_KEEP), it still fits the whole room and no box much
     * wider would (HELD_GROW): a held box moving with every nudge would ask for a new row of tiles each time
     */
    _holdPick(leaves, middle, pick, room) {
        const grid = this.grid;
        const lon = Math.atan2(middle.x, middle.z) / DEG;
        const lat = Math.asin(Math.max(-1, Math.min(1, middle.y))) / DEG;
        const centre = tileAt(grid, pick, lon, lat);
        const fresh = heldBox(grid, leaves, pick, centre, room * HELD_FILL);
        const was = this._plan.held;
        if (!fresh || !was || was.level !== pick) return fresh;
        const n = grid.levels[pick].n;
        const dx = Math.abs(((((centre.x - was.cx) % n) + n + n / 2) % n) - n / 2);
        const dy = Math.abs(centre.y - was.cy);
        const keep = Math.max(1, HELD_KEEP * (2 * was.r + 1));
        if (dx > keep || dy > keep || fresh.r > HELD_GROW * was.r + 1) return fresh;
        return heldCost(grid, leaves, was) <= room ? was : fresh;
    }

    /**
     * What is drawn: nodes by mesh level; the leaf at the middle of the screen (else under the camera) and the data
     * level there; the data levels drawn; a pick and its held box; the tiles wanted
     */
    _stats(middle, spp) {
        const grid = this.grid;
        const plan = this._plan;
        const levels = {};
        let lo = Infinity;
        let hi = -Infinity;
        for (const leaf of this.leaves) {
            levels[leaf.z] = (levels[leaf.z] ?? 0) + 1;
            const d = dataTile(grid, leaf, plan.cap).D;
            if (d < lo) lo = d;
            if (d > hi) hi = d;
        }
        if (plan.held) hi = Math.max(hi, plan.held.level);
        const lon = Math.atan2(middle.x, middle.z) / DEG;
        const lat = Math.asin(Math.max(-1, Math.min(1, middle.y))) / DEG;
        const leaf = leafUnder(grid, this._split, this._leafSet, lon, lat);
        const held = plan.held;
        Object.assign(this.stats, {
            nodes: this.leaves.length,
            levels,
            middle: leaf ? { z: leaf.z, data: pointData(grid, leaf, lon, lat, plan) } : null,
            data: this.leaves.length ? { min: lo, max: hi } : null,
            pick: this._pick(),
            held: held ? { level: held.level, x0: held.x0, y0: held.y0, w: held.w, h: held.h } : null,
            spp,
            wanted: this._wanted.length,
        });
    }

    /**
     * The level drawn at a point (drawnLevelAt) with its pixels' place (its data affine, its first and past-last data
     * row, its columns round the world): the CPU readers read it as the shader places it (DemSample.demValueAt)
     * @param {number} lon - Degrees
     * @param {number} lat
     * @param {Object} [out] - Receives {level, data, z, affine, top, bottom, width}
     * @returns {Object|null} null: nothing drawn there (outside the box, off screen) or nothing drawn yet
     */
    levelAt(lon, lat, out = {}) {
        if (!this._active || !this._ready || !this._drawn || !this.grid) return null;
        const at = drawnLevelAt(this.grid, this._drawn, lon, lat);
        if (!at) return null;
        const g = this.grid.levels[at.level];
        out.level = at.level;
        out.data = at.data;
        out.z = at.z;
        out.affine = g.affine;
        out.top = g.top;
        out.bottom = g.bottom;
        out.width = g.n * TILE;
        return out;
    }

    /**
     * @returns {string} A data tile's key in the cache and the atlas (kept: no string built twice): the base's tile, or
     *   under a mosaic's shown sources the tile composed from them, named by them (another set shown: another tile)
     */
    _keyOf(z, x, y) {
        const n = nodeKey(z, x, y);
        let key = this._keys.get(n);
        if (key === undefined) {
            if (this._keys.size >= SHAPES_MAX) this._keys.clear();
            const grid = this.grid;
            const over = grid.sources.length ? covering(grid, z, x, y) : null;
            key = over?.length
                ? `${grid.folder}~${over.map((s) => s.id).join('+')}/${z}/${x}/${y}`
                : `${grid.folder}/${z}/${x}/${y}`;
            this._keys.set(n, key);
        }
        return key;
    }

    /** @returns {string} A data tile's key ({z, x, y}) */
    _key(t) {
        return this._keyOf(t.z, t.x, t.y);
    }

    /** @returns {boolean} Whether a tile is drawn from or ready for the atlas */
    _present(key) {
        if (this.dem._tileAtlas?.tileToLayer?.has(key)) return true;
        const cache = this.dem.tileCache;
        const entry = cache?.peek ? cache.peek(key) : cache?.cache?.get(key);
        return !!entry?.floatData;
    }

    /**
     * Ask for the next wanted tiles, at most FETCH_SLOTS at once; a tile no longer wanted is not asked for. While its
     * engine's camera flies none but the roots (first in the list): the poses a flight passes through want tiles their
     * landing drops (Kaveh 2026-11-23, "No tiles while flying": the switch's flight asked 459, 37 MB online)
     */
    _pump() {
        const dem = this.dem;
        if (!this._active || !this._shown || this._disposed || dem._disposed || !this.grid) return;
        const failed = dem._failedTiles;
        const flying = dem._engine?.flying === true;
        while (this._inFlight < FETCH_SLOTS && this._cursor < this._wanted.length) {
            if (flying && this._wanted[this._cursor].z !== this.grid.root) break;
            const t = this._wanted[this._cursor++];
            const key = this._key(t);
            if (this._asked.has(key) || failed?.has(key) || this._present(key)) continue;
            this._asked.add(key);
            this._inFlight++;
            // Under a mosaic's shown sources the tile is composed from theirs and the base's (demMosaic.js)
            const over = this.grid.sources.length ? covering(this.grid, t.z, t.x, t.y) : null;
            Promise.resolve()
                .then(() =>
                    over?.length
                        ? dem._composeIntoCache(key, t.z, t.x, t.y, over)
                        : dem._fetchIntoCache([{ key, url: dem._tileUrl(t.z, t.x, t.y) }], t.z)
                )
                .catch((err) => log.warn(`Tile ${key} not read: ${err?.message || err}`))
                .finally(() => {
                    this._inFlight--;
                    this._asked.delete(key);
                    if (this._disposed) return;
                    // A tile's heights bound its nodes' relief: chosen again at the commit (a finer tile's at most
                    // every FINE_BOUNDS_MS)
                    if (t.z <= BOUNDS_LEVEL) this._freshBounds++;
                    else this._freshFineBounds++;
                    this._pagesDirty = true;
                    this._scheduleCommit();
                    this._pump();
                });
        }
    }

    /** Arrived tiles shown at most every COMMIT_MS */
    _scheduleCommit() {
        if (this._commitTimer || !this._active) return;
        this._commitTimer = setTimeout(() => {
            this._commitTimer = null;
            this._commit();
        }, COMMIT_MS);
    }

    /**
     * Show what is held: the cached tiles the page table names uploaded to the atlas, the page table, the nodes'
     * attributes when they changed; nothing until the roots are in (a node over nothing would draw flat)
     */
    _commit() {
        const dem = this.dem;
        const atlas = dem._tileAtlas;
        if (!this._active || this._disposed || !atlas || !this.material || !this.grid) return;
        // Coarse tiles arrived (finer ones, at most every FINE_BOUNDS_MS): their relief known, the nodes chosen again
        // (the selection commits)
        const fine = this._freshFineBounds > 0 && performance.now() - this._boundsChosenAt >= FINE_BOUNDS_MS;
        if ((this._freshBounds > 0 || fine) && this._camera && this._rows > 0) {
            this.update(true);
            return;
        }
        if (!this._ready) {
            const r = this.grid.levels[this.grid.root];
            for (let y = r.ty0; y <= r.ty1; y++) {
                for (let x = r.tx0; x <= r.tx1; x++) {
                    const key = this._key({ z: this.grid.root, x, y });
                    if (!this._present(key) && !dem._failedTiles?.has(key)) return;
                }
            }
            this._ready = true;
            this._pagesDirty = true;
        }
        const shown = this.group.visible;
        const pages = this._pagesDirty;
        const instances = this._instancesDirty;
        let more = false;
        this._uploaded = 0;
        if (pages) {
            this._pagesDirty = false;
            more = this._writePages(atlas);
            // More tiles were waiting for an upload than a commit takes: the rest at the next one
            if (more) this._pagesDirty = true;
        }
        if (instances) this._writeInstances();
        this._poleHeights();
        const u = this.material.uniforms;
        u.atlasPackSide.value = atlas.packSide ?? 1;
        u.atlasLayersPerTex.value = atlas.layersPerTexture ?? 1;
        u.tileSize.value = TILE;
        const texs = atlas.textures ?? [];
        for (let i = 0; i < 6; i++) if (u['tileAtlas' + i]) u['tileAtlas' + i].value = texs[i] ?? texs[0] ?? null;
        this._showGroup();
        if (more) this._scheduleCommit();
        // What it shows changed: a redraw follows, and its layer's readers. New heights (tiles newly drawn, the terrain
        // shown): every reader; its nodes alone (the camera moved): the drape at once, the layers placed on the ground
        // once the camera rests (Kaveh 2026-11-21, phase 4: each move re-placed C6's outlines, 0.9 s)
        const appeared = this.group.visible !== shown;
        if (pages || instances || appeared) this.onCommit?.(this, this._uploaded > 0 || appeared);
    }

    /** The page table: each named tile's slot (uploaded from the cache if held there), else its nearest parent's */
    _writePages(atlas) {
        const cache = this.dem.tileCache;
        const slots = [];
        let uploads = 0;
        let more = false;
        // A tile's slot: in the atlas, else uploaded from the cache (a commit's share)
        const slotFor = (z, x, y) => {
            const key = this._keyOf(z, x, y);
            let slot = atlas.tileToLayer.get(key);
            if (slot === undefined) {
                slot = -1;
                const entry = cache?.peek ? cache.peek(key) : cache?.cache?.get(key);
                if (entry?.floatData) {
                    if (uploads < UPLOADS_PER_COMMIT) {
                        uploads++;
                        slot = atlas.upload(key, entry.floatData);
                    } else {
                        more = true;
                    }
                }
            }
            if (slot >= 0) slots.push(slot);
            return slot;
        };
        const plan = this._plan;
        // Each named tile's fade (Kaveh 2026-11-23, "a cheap fade": tileFade.js): its read against what the last commit
        // drew there (its own entry, else the nearest above it; the first commit's from nothing, the mean), the tile
        // before it held against other uploads while it fades
        const fades = this._fades;
        fades.begin();
        const first = fades.first;
        const fade = (D, x, y, read) => {
            // The entries above it, nearest first: what was drawn there before it was named
            const ancestors = function* () {
                for (let up = 1; D - up >= 0; up++) yield nodeKey(D - up, x >> up, y >> up);
            };
            const f = fades.read(nodeKey(D, x, y), D - read.up, read.slot, ancestors, first);
            if (!f) return null;
            if (f.slot >= 0) slots.push(f.slot);
            return { start: f.start, slot: f.slot, up: f.slot >= 0 ? D - f.level : 0 };
        };
        const table = pageTable(this.grid, this.leaves, slotFor, plan, fade);
        fades.end();
        const rows = Math.max(1, Math.ceil(table.total / PAGES_WIDTH));
        if (!this._pages || this._pages.image.height < rows) {
            this._pages?.dispose();
            const height = Math.ceil((rows * 1.5) / 16) * 16;
            this._pagesData = new Float32Array(PAGES_WIDTH * height * 4);
            this._pages = new THREE.DataTexture(
                this._pagesData,
                PAGES_WIDTH,
                height,
                THREE.RGBAFormat,
                THREE.FloatType
            );
            this._pages.minFilter = THREE.NearestFilter;
            this._pages.magFilter = THREE.NearestFilter;
            this._pages.generateMipmaps = false;
        }
        this._pagesData.set(table.data);
        const { bands, starts, missing } = table;
        this._pages.needsUpdate = true;
        // The slots shown held against other uploads
        atlas.pin(this, [Int32Array.from(slots)], slots.length);
        const u = this.material.uniforms;
        u.qtPages.value = this._pages;
        u.qtPagesWidth.value = PAGES_WIDTH;
        for (let D = 0; D < LEVELS; D++) {
            const b = bands.get(D);
            if (b) {
                u.qtBand.value[D].set(b.x0, b.y0, b.w, b.h);
                u.qtBandStart.value[D] = starts.get(D);
            } else {
                u.qtBand.value[D].set(0, 0, 0, 0);
            }
        }
        // The last level drawn and a held pick's box: the shader's data levels, with the page table naming their tiles
        const cap = Math.min(plan.cap, this.grid.maxZoom);
        const held = plan.held;
        u.qtDataMax.value = cap;
        u.qtHeldOn.value = held ? 1 : 0;
        if (held) {
            u.qtHeldLevel.value = held.level;
            u.qtHeld.value.set(held.x0, held.y0, held.w, held.h);
            // Its grid as the nodes follow it: the fragments find their tile of it from their longitude and latitude
            u.qtHeldIdeal.value.set(...this.grid.levels[held.level].ideal);
        }
        // What levelAt reads: the nodes, levels and tiles drawn from now
        this._drawn = { split: this._split ?? new Set(), leaves: this._leafSet, cap, held, table };
        this.stats.missing = missing;
        this._uploaded = uploads;
        return more;
    }

    /** The nodes' attributes, BATCH a mesh */
    _writeInstances() {
        this._instancesDirty = false;
        const leaves = this.leaves;
        const edges = this._edges;
        const batches = Math.ceil(leaves.length / BATCH);
        for (let b = 0; b < Math.max(batches, this.meshes.length); b++) {
            const mesh = b < batches ? this._batch(b) : this.meshes[b];
            const geometry = mesh.geometry;
            const from = b * BATCH;
            const count = Math.max(0, Math.min(BATCH, leaves.length - from));
            const node = geometry.getAttribute('qtNode');
            const edge = geometry.getAttribute('qtEdge');
            const corner = geometry.getAttribute('qtCorner');
            const n = node.array;
            const ed = edge.array;
            const co = corner.array;
            for (let i = 0; i < count; i++) {
                const leaf = leaves[from + i];
                const o = i * 4;
                const e = (from + i) * 8;
                n[o] = leaf.z;
                n[o + 1] = leaf.x;
                n[o + 2] = leaf.y;
                n[o + 3] = dataTile(this.grid, leaf, this._plan.cap).D;
                for (let k = 0; k < 4; k++) {
                    ed[o + k] = edges[e + k];
                    co[o + k] = edges[e + 4 + k];
                }
            }
            node.needsUpdate = edge.needsUpdate = corner.needsUpdate = true;
            geometry.instanceCount = count;
            mesh.visible = count > 0;
        }
    }

    /** Each pole's one height: at longitude 0, in the roots' level, its first (last) data row */
    _poleHeights() {
        if (this._poles) return;
        const grid = this.grid;
        if (!grid.poleNorth && !grid.poleSouth) {
            this._poles = [0, 0];
            return;
        }
        const level = grid.levels[grid.root];
        const a = level.affine;
        const column = Math.max(0, Math.min(level.n * TILE - 1, Math.floor((0 - a[0]) / a[1])));
        const read = (row) => {
            const tile = this.dem.tileCache?.get?.(`${grid.folder}/${grid.root}/${column >> 8}/${row >> 8}`);
            const v = tile?.floatData?.[(row & 255) * TILE + (column & 255)];
            return Number.isFinite(v) ? v : null;
        };
        const north = read(level.top);
        const south = read(level.bottom - 1);
        if (north == null || south == null) return;
        this._poles = [north, south];
        this.material.uniforms.qtPole.value.z = north;
        this.material.uniforms.qtPole.value.w = south;
    }

    /**
     * Whether every drawn node has its own data tiles in the atlas (none showing a parent's: its tile, a held pick's
     * under it), and how many do
     * @returns {{nodes: number, withData: number, inFlight: number, queued: number}}
     */
    coverage() {
        const tileToLayer = this.dem._tileAtlas?.tileToLayer;
        const failed = this.dem._failedTiles;
        const { cap, held } = this._plan;
        const has = (z, x, y) => {
            const key = this._keyOf(z, x, y);
            return !!tileToLayer?.has(key) || !!failed?.has(key);
        };
        let withData = 0;
        for (const leaf of this.leaves) {
            const t = dataTile(this.grid, leaf, cap);
            let all = fullyHeld(this.grid, leaf, held) || has(t.D, t.x, t.y);
            heldTilesOf(this.grid, leaf, held, (x, y) => {
                if (all && !has(held.level, x, y)) all = false;
            });
            if (all) withData++;
        }
        let queued = 0;
        for (let i = this._cursor; i < this._wanted.length; i++) {
            const key = this._key(this._wanted[i]);
            if (!this._present(key) && !this.dem._failedTiles?.has(key)) queued++;
        }
        return { nodes: this.leaves.length, withData, inFlight: this._inFlight, queued };
    }

    dispose() {
        this._disposed = true;
        clearTimeout(this._commitTimer);
        clearTimeout(this._restTimer);
        clearTimeout(this._chooseTimer);
        this.dem._tileAtlas?.unpin(this);
        for (const mesh of this.meshes) mesh.geometry.dispose();
        this.group.parent?.remove(this.group);
        this.material?.dispose();
        this._pages?.dispose();
        this.meshes = [];
    }
}

export default GlobeQuadtree;
