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
 * @license MIT
 */
import * as THREE from 'three';
import { calculateValidTileBounds } from '../../utils/CoordinateTransforms.js';
import { createLogger } from '../../utils/Logger.js';
import {
    ATLAS_SAMPLE_GLSL,
    ATLAS_UNIFORMS_GLSL,
    TERRAIN_FRAGMENT_HEAD_GLSL,
    terrainColourGlsl,
} from './terrainShading.js';

const log = createLogger('GlobeQuadtree');

/** The roots' level: its 32 tiles of GEBCO's pyramid */
export const ROOT_LEVEL = 3;
/** The finest mesh level: one segment of a node at 12 is one sample of GEBCO's level 9 */
export const MESH_MAX = 12;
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
/** Tiles uploaded to the atlas a commit, at most (each a 256 KB copy) */
const UPLOADS_PER_COMMIT = 128;
/** Page table texels a row */
const PAGES_WIDTH = 256;
/** A tile's relief bounds are kept down to this level; a finer node reads its ancestor's there */
const BOUNDS_LEVEL = 7;
/** Uniform arrays' length: levels 0..12 */
const LEVELS = MESH_MAX + 1;
/** The drape's map (DrapeTiles' quadtree mode): its texels a row; a head texel per layer and level 0..12 before the bands */
export const DRAPE_MAP_WIDTH = 256;
export const DRAPE_LEVELS = LEVELS;

const DEG = Math.PI / 180;

/** @returns {number} A node's number: level, row and column in one integer */
export function nodeKey(z, x, y) {
    return z * 16777216 + y * 4096 + x;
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
 * its first and past-last data row in mesh pixels; whether it reaches each pole and wraps round the world.
 * @param {Object} md - Metadata
 * @param {{maxZoom: number, alignment?: {x: number, y: number}, folder?: string}} options
 * @returns {Object}
 */
export function pyramidGrid(md, { maxZoom, alignment = { x: 0, y: 0 }, folder = 'dem' }) {
    const root = Math.min(ROOT_LEVEL, maxZoom);
    const meshMax = Math.min(MESH_MAX, maxZoom + PAST_DATA);
    const levels = [];
    for (let z = 0; z <= meshMax; z++) {
        const D = Math.min(z, maxZoom);
        const s = z - D;
        const b = calculateValidTileBounds(md, D, maxZoom, TILE);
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
        meshMax,
        folder,
        levels,
        poleNorth: md.maxY >= 90 - 1e-9,
        poleSouth: md.minY <= -90 + 1e-9,
    };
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
 * The sea-level ground at the middle of the screen, else (the middle off the globe) the point under the camera
 * @returns {{x: number, y: number, z: number, hit: boolean}} A unit direction
 */
export function middleOf(view) {
    const dir = view.camera.getWorldDirection(new THREE.Vector3());
    const ray = new THREE.Ray(view.position.clone(), dir);
    const hit = ray.intersectSphere(new THREE.Sphere(new THREE.Vector3(), 1), new THREE.Vector3());
    const p = hit ? hit.normalize() : view.back.clone();
    return { x: p.x, y: p.y, z: p.z, hit: !!hit };
}

/** @returns {number} The level whose samples a pixel at distance d covers `spp` of (perspective; d ignored otherwise) */
export function wantedLevel(view, d, spp = SAMPLES_PER_PIXEL) {
    const p = view.persp ? d * view.pixel : view.pixel;
    return Math.log2((2 * Math.PI * spp) / (TILE * p));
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
 * The distance from the camera to a node's nearest point on the sea-level sphere (nearestCos); with an incidence
 * factor, lengthened as the ground there slants away from the line of sight.
 */
function nearestDistance(shape, view, incidence = INCIDENCE) {
    const cos = nearestCos(shape, view);
    const dc = view.distance;
    const d = Math.sqrt(Math.max(0, dc * dc + 1 - 2 * dc * cos));
    if (!incidence || !(d > 0)) return d;
    // The angle between the ground's normal there and the line of sight
    const facing = Math.max(0.1, (dc * cos - 1) / d);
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
 * @param {{box?: Object|null, relief?: {rMin: number, rMax: number}, reliefOf?: Function, spp?: number,
 *   split?: Set<number>|null, hysteresis?: number, incidence?: number, meshMax?: number}} [options] - relief: the
 *   globe's lowest and highest radius (default the sea-level sphere); reliefOf(z, x, y): a node's own, when known
 *   (default the globe's); incidence: INCIDENCE; meshMax: the last mesh level (default the grid's; a picked Data
 *   Resolution level: three past it, meshLevels)
 * @returns {{leaves: {z: number, x: number, y: number}[], split: Set<number>}}
 */
export function selectNodes(grid, view, options = {}) {
    const { box = null, relief = { rMin: 1, rMax: 1 }, spp = SAMPLES_PER_PIXEL, hysteresis = HYSTERESIS } = options;
    const incidence = options.incidence ?? INCIDENCE;
    const reliefOf = options.reliefOf ?? null;
    const was = options.split ?? null;
    const meshMax = Math.min(options.meshMax ?? grid.meshMax, grid.meshMax);
    const leaves = [];
    const split = new Set();
    // The tangent from the camera to the globe's lowest terrain: its angle from the point under the camera
    const occluder = relief.rMin;
    if (view.persp) view.horizon = view.distance > occluder ? Math.acos(occluder / view.distance) : Infinity;
    else view.horizon = Math.PI / 2;
    view.cosHorizon = Math.cos(view.horizon);
    view.sinHorizon = Math.sin(view.horizon);
    // A node splits while the level its nearest point wants (wantedLevel: log2(k / d), perspective) passes its own
    // (by the hysteresis less when it was split): while d < k / 2^z, no logarithm a node; orthographic, one level for all
    const k = (2 * Math.PI * spp) / (TILE * view.pixel);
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
        if (!nodeVisible(shape, view, own.rMin, own.rMax, occluder)) return;
        const key = nodeKey(z, x, y);
        const next = grid.levels[z + 1];
        let splits = z < meshMax && !!next?.exists;
        if (splits) {
            const wasSplit = !!was?.has(key);
            splits = view.persp
                ? nearestDistance(shape, view, incidence) < (wasSplit ? reachWas[z] : reach[z])
                : flat > z - (wasSplit ? hysteresis : 0);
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
 * tile under it
 * @param {Object} grid
 * @param {{z: number, x: number, y: number}} leaf
 * @param {number} [cap] - The last level drawn (default the pyramid's)
 * @returns {{D: number, x: number, y: number}}
 */
export function dataTile(grid, leaf, cap = grid.maxZoom) {
    const D = Math.min(leaf.z, cap, grid.maxZoom);
    const s = leaf.z - D;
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
 *   tiles: per level, y × 4096 + x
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
        set.add(y * 4096 + x);
    };
    const r = grid.levels[grid.root];
    for (let y = r.ty0; y <= r.ty1; y++) for (let x = r.tx0; x <= r.tx1; x++) add(grid.root, x, y);
    const around = (D, x, y) => {
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) add(D, x + dx, y + dy);
    };
    // A held pick's tiles, once each (their rings overlap)
    const heldTiles = new Set();
    for (const leaf of leaves) {
        const t = dataTile(grid, leaf, cap);
        around(t.D, t.x, t.y);
        heldTilesOf(grid, leaf, held, (x, y) => heldTiles.add(y * 4096 + x));
    }
    for (const k of heldTiles) around(held.level, k % 4096, Math.floor(k / 4096));
    const bands = new Map();
    for (const [D, set] of tiles) {
        const level = grid.levels[D];
        let y0 = Infinity;
        let y1 = -Infinity;
        const columns = new Set();
        for (const k of set) {
            const y = Math.floor(k / 4096);
            y0 = Math.min(y0, y);
            y1 = Math.max(y1, y);
            columns.add(k % 4096);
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
 * (`starts`: each band's first texel); each named tile's texel (r, g, b, 0): its atlas slot (r), else its nearest
 * ancestor's (g) and the levels up to it (b); -1 where none; the band's other texels -1 (the shader walks up a level).
 * @param {Object} grid
 * @param {{z: number, x: number, y: number}[]} leaves
 * @param {(z: number, x: number, y: number) => number} slotFor - A tile's atlas slot, -1 when it holds none
 * @param {{cap?: number, held?: Object|null}} [plan] - As pageBands
 * @returns {{bands: Map, starts: Map, total: number, data: Float32Array, missing: number}} missing: named tiles shown
 *   by an ancestor
 */
export function pageTable(grid, leaves, slotFor, plan = {}) {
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
            const y = Math.floor(k / 4096);
            const x = k % 4096;
            const at = (start + (y - b.y0) * b.w + ((((x - b.x0) % n) + n) % n)) * 4;
            data[at + 2] = 0;
            data[at + 3] = 0;
            const own = slot(D, x, y);
            if (own >= 0) {
                data[at] = own;
                continue;
            }
            missing++;
            // Down to level 0: a pick under the roots' level reads its own levels
            for (let up = 1; D - up >= 0; up++) {
                const parent = slot(D - up, x >> up, y >> up);
                if (parent >= 0) {
                    data[at + 1] = parent;
                    data[at + 2] = up;
                    break;
                }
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
    const last = Math.min(cap, grid.maxZoom);
    for (const up of [4, 2, 0]) {
        for (const i of order) {
            if (!tiles) {
                const leaf = leaves[i];
                const D = Math.min(leaf.z, last);
                const s = leaf.z - D + up;
                if (D - up >= Math.min(grid.root, D)) add(D - up, leaf.x >> s, leaf.y >> s);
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

            float globeLift(float e) {
                return e * (e >= 0.0 ? globeRescaleSurface : globeRescaleDepth);
            }

            // The atlas slot of data tile (D, tx, ty), else of its nearest ancestor the page table names, and the
            // levels up to it; slot -1: none
            ivec2 qtSlot(int D, int tx, int ty) {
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
                        if (entry.r >= 0.0) return ivec2(int(entry.r), up);
                        if (entry.g >= 0.0) return ivec2(int(entry.g), up + int(entry.b));
                    }
                }
                return ivec2(-1, 0);
            }

            // The height at data pixel q of level D (its texel exactly; a parent's read between its texels)
            float qtHeight(int D, ivec2 q) {
                int tx = q.x >> 8;
                int ty = q.y >> 8;
                ivec2 slot = qtSlot(D, tx, ty);
                if (slot.x < 0) return mean;
                int k = 1 << slot.y;
                vec2 local = vec2(q & 255) + 0.5;
                vec2 uv = (vec2(ivec2(tx, ty) & (k - 1)) * 256.0 + local) / (256.0 * float(k));
                return sampleAtlasSlot(slot.x, uv);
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
            // pixels around it, one-sided past a pole); a pole one point, its height at longitude 0
            QtPoint qtEval(int c, ivec2 P, float minZ, float maxZ) {
                QtPoint pt;
                int D = qtDataLevel(c, P);
                int world = 256 << D;
                ivec2 q = qtPixel(c, D, P);
                vec4 a = qtAffine[D];
                // Its data pixel's centre, the columns as the node runs (no jump at 180°)
                pt.geo = vec2(a.x + (float(q.x) + 0.5) * a.y, a.z + (float(q.y) + 0.5) * a.w);
                q.x = q.x & (world - 1);
                vec2 rows = qtRows[c];
                bool northPole = qtPole.x > 0.5 && P.y <= int(rows.x);
                bool southPole = qtPole.y > 0.5 && P.y >= int(rows.y);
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
                vWorldPosition = pt.position;
                vec4 viewPos = viewMatrix * vec4(pt.position, 1.0);
                vViewPosition = viewPos.xyz;
                vNormal = mat3(viewMatrix) * pt.normal;
                vSlopeFactor = max(dot(pt.normal, normalize(pt.position)), 0.0);
                gl_Position = projectionMatrix * viewPos;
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

            // The draped layers (DrapeTiles.js, its quadtree mode): per layer its coarsest and finest level and its opacity
            // (w unused); the levels every point's drape is lowered by to fit the atlas; drapeMap's texels a row. drapeMap: per layer a head texel for each level 0..${MESH_MAX} (its band's
            // first column + first row × 4096, columns, rows, first texel; no columns: no band), then the bands,
            // row-major, each texel its tile's slot (r), else its nearest parent's (g) and the levels up to it (b)
            uniform vec4 qtDrapeLayer[4];
            uniform float qtDrapeShift;
            uniform float qtDrapeWidth;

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
                    for (int l = clamp(drawn - 2 - int(qtDrapeShift), lo, min(int(info.y), ${MESH_MAX})); l >= lo; l--) {
                        vec4 head = qtDrapeTexel(i * ${LEVELS} + l);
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
                        float slot = entry.r;
                        vec2 uv = clamp(p - vec2(cell), 0.0, 1.0);
                        vec2 kk = vec2(k, -k);
                        if (slot < 0.0) {
                            // The parent's quarter this cell covers (power-of-two AND: columns past 180 deg too)
                            int s = 1 << int(entry.b);
                            uv = (uv + vec2(float(cell.x & (s - 1)), float(cell.y & (s - 1)))) / float(s);
                            kk /= float(s);
                            slot = entry.g;
                        }
                        vec4 c = textureGrad(drapeAtlas, vec3(uv, slot), gdx * kk, gdy * kk);
                        color = color * (1.0 - c.a * info.z) + c.rgb * info.z;
                        cover = max(cover, c.a * info.z);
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
     *   _tileAtlas, _failedTiles, _fetchIntoCache, _tileUrl, _atlasMaterial, settings, _globeOverlayOn (its picture)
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
        // Each tile's lowest and highest height (levels to BOUNDS_LEVEL): the nodes' relief for the culling
        this._bounds = new Map();
        this._freshBounds = 0; // tiles of those levels arrived since the last selection
        this._spp = SAMPLES_PER_PIXEL; // the samples a pixel the last selection took (update: the atlas's share)
        this._keys = new Map(); // each tile's cache key, by its number
        this._disposed = false;
    }

    /** Built once the pyramid is read: the grid, the mesh and its material */
    _build() {
        if (this.grid || !this.dem.metadata) return !!this.grid;
        const dem = this.dem;
        this.grid = pyramidGrid(dem.metadata, {
            maxZoom: dem.maxZoom,
            alignment: dem.alignmentOffset,
            folder: dem.options?.folder || 'dem',
        });
        const uniforms = copyUniforms(dem._atlasMaterial?.uniforms);
        Object.assign(uniforms, {
            // On the globe always; no picture, draped tiles, clip or bake of the plane's
            uGlobe: { value: 1.0 },
            overlayTexture: { value: null },
            overlayOpacity: { value: 0.0 },
            drapeCount: { value: 0 },
            useBake: { value: 0.0 },
            viewportClipEnabled: { value: 0 },
            circularClipEnabled: { value: 0 },
            qtPages: { value: null },
            qtPagesWidth: { value: PAGES_WIDTH },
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
            qtBox: { value: new THREE.Vector4(-180, 180, -90, 90) },
            qtBoxOn: { value: 0 },
            qtClip: { value: new THREE.Vector4(-180, 180, -90, 90) },
            qtClipOn: { value: 0 },
        });
        for (const level of this.grid.levels) {
            uniforms.qtRows.value[level.z].set(level.top, level.bottom);
            if (level.z <= this.grid.maxZoom) uniforms.qtAffine.value[level.z].set(...level.affine);
        }
        uniforms.qtPole.value.set(this.grid.poleNorth ? 1 : 0, this.grid.poleSouth ? 1 : 0, 0, 0);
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
        // The boxes handed over before, the renderer's globe picture
        this._cutAt(uniforms.qtBox, uniforms.qtBoxOn, this._box);
        this._cutAt(uniforms.qtClip, uniforms.qtClipOn, this._clip);
        dem._globeOverlayOn?.(this.material);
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
     * The camera the globe is drawn with (GlobeCamera: the globe's frame, its growth in) and the canvas's pixel rows
     * @param {THREE.Camera|null} camera
     * @param {number} rows
     */
    setView(camera, rows) {
        this._camera = camera ?? null;
        this._rows = rows > 0 ? rows : this._rows;
        this.update();
    }

    /**
     * The globe's data viewport box: nodes outside it not drawn, fragments past it dropped. Another box (+ / −, the
     * world, a file) grows the globe otherwise, a jump of the camera it is drawn with: its nodes chosen afresh, no
     * split kept by the hysteresis from before (Kaveh 2026-11-21, phase 4: the switch's plane box then the world kept
     * 436 L7 nodes where a fresh choice draws 208)
     */
    setBox(box) {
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
     *   layers: {min: number, max: number, opacity: number}[]}|null} state - The tiles' array
     *   texture; the map (a head texel per layer and level, then the bands) and its texels a row; the levels every
     *   point is lowered by; per layer its coarsest and finest level and its opacity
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
            u.qtDrapeLayer.value[i].set(l.min, l.max, l.opacity, 0);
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
     * shader lifts them over the sea level), and the radius of a height
     */
    _relief() {
        const u = this.material?.uniforms;
        if (!u) return { rMin: 1, rMax: 1, radius: () => 1 };
        const ranged = u.normMin.value !== 0 || u.normMax.value !== 0;
        const minZ = ranged ? u.normMin.value : u.mean.value - u.stdDev_mult.value * u.stdDev.value;
        const maxZ = ranged ? u.normMax.value : u.mean.value + u.stdDev_mult.value * u.stdDev.value;
        const up = u.globeRescaleSurface.value;
        const down = u.globeRescaleDepth.value;
        const sea = u.globeRadius.value;
        const radius = (e) => {
            const c = Math.max(minZ, Math.min(maxZ, e));
            return sea + c * (c >= 0 ? up : down);
        };
        const a = radius(minZ);
        const b = radius(maxZ);
        return {
            rMin: Math.min(a, b, sea),
            rMax: Math.max(a, b, sea),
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
     * A node's lowest and highest radius: its tile's heights (to BOUNDS_LEVEL), else its nearest ancestor's whose
     * heights are known; null: none known (the globe's)
     */
    _reliefOf(relief, z, x, y) {
        const grid = this.grid;
        let l = Math.min(z, grid.maxZoom, BOUNDS_LEVEL);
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
        const camera = this._camera;
        if (!camera || !(this._rows > 0)) return;
        const grid = this.grid;
        const relief = this._relief();
        const box = this._box;
        // A level picked in Data Resolution (Kaveh 2026-11-20, design "A picked level"): the last level drawn, the
        // mesh three past it, held round the middle of the screen
        const pick = this._pick();
        const { cap, meshMax } = meshLevels(grid, pick);
        const signature = [
            ...camera.matrixWorld.elements,
            ...camera.projectionMatrix.elements,
            this._rows,
            box ? [box.west, box.east, box.south, box.north].join(',') : '-',
            relief.rMin,
            relief.rMax,
            pick ?? 'auto',
        ].join(' ');
        if (!force && signature === this._signature) return;
        this._signature = signature;
        const view = cameraView(camera, this._rows);
        // The ground at the middle of the screen (else under the camera): the loader starts there, the drape's too
        const middle = middleOf(view);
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
        let spp = Math.min(SAMPLES_PER_PIXEL, this._spp);
        let chosen;
        let order;
        let priority;
        // The load of a selection: its tiles over the atlas's room, its nodes over their limit; over 1: too much
        const choose = (s) => {
            chosen = selectNodes(grid, view, { box, relief, reliefOf, spp: s, split: this._split, meshMax });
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
        const up = Math.min(SAMPLES_PER_PIXEL, spp * Math.sqrt(BUDGET_AIM / Math.max(1e-6, load)));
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
            const d = Math.min(leaf.z, plan.cap, grid.maxZoom);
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

    /** @returns {string} A data tile's key in the cache and the atlas (kept: no string built twice) */
    _keyOf(z, x, y) {
        const n = nodeKey(z, x, y);
        let key = this._keys.get(n);
        if (key === undefined) {
            if (this._keys.size >= SHAPES_MAX) this._keys.clear();
            key = `${this.grid.folder}/${z}/${x}/${y}`;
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

    /** Ask for the next wanted tiles, at most FETCH_SLOTS at once; a tile no longer wanted is not asked for */
    _pump() {
        const dem = this.dem;
        if (!this._active || !this._shown || this._disposed || dem._disposed || !this.grid) return;
        const failed = dem._failedTiles;
        while (this._inFlight < FETCH_SLOTS && this._cursor < this._wanted.length) {
            const t = this._wanted[this._cursor++];
            const key = this._key(t);
            if (this._asked.has(key) || failed?.has(key) || this._present(key)) continue;
            this._asked.add(key);
            this._inFlight++;
            Promise.resolve()
                .then(() => dem._fetchIntoCache([{ key, url: dem._tileUrl(t.z, t.x, t.y) }], t.z))
                .catch((err) => log.warn(`Tile ${key} not read: ${err?.message || err}`))
                .finally(() => {
                    this._inFlight--;
                    this._asked.delete(key);
                    if (this._disposed) return;
                    // A coarse tile's heights bound its nodes' relief: chosen again at the commit
                    if (t.z <= BOUNDS_LEVEL) this._freshBounds++;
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
        // Coarse tiles arrived: their relief known, the nodes chosen again (the selection commits)
        if (this._freshBounds > 0 && this._camera && this._rows > 0) {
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
        const table = pageTable(this.grid, this.leaves, slotFor, plan);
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
                n[o + 3] = Math.min(leaf.z, this._plan.cap, this.grid.maxZoom);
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
        this.dem._tileAtlas?.unpin(this);
        for (const mesh of this.meshes) mesh.geometry.dispose();
        this.group.parent?.remove(this.group);
        this.material?.dispose();
        this._pages?.dispose();
        this.meshes = [];
    }
}

export default GlobeQuadtree;
