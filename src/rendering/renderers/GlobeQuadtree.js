/**
 * GlobeQuadtree.js - The globe's terrain as a quadtree of the pyramid's own tiles (Kaveh 2026-11-20, "Full quadtree":
 * Visualization Controls › Projection › Acceleration Structure "Quadtree"; design "Globe Quadtree"). A node is one of
 * the pyramid's tiles (z, x, y), keyed in the shared tile cache and atlas as folder/z/x/y; the tiles of level 3 are the
 * roots, fetched first and held. A node splits into its four children while one screen pixel, at the node's point
 * nearest the camera, covers fewer than 8 of its samples (distance only: no incidence), so the mesh is finer under the
 * camera and coarser towards the horizon; past the pyramid's last level it splits on, up to three levels more (12 for
 * GEBCO), reading that last level's tile. Nodes off screen, behind the horizon (the highest relief over the lowest) or
 * outside the globe's data viewport box are not drawn. When the tiles wanted pass three quarters of the atlas, the
 * samples a pixel go down until they fit.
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
 * @license MIT
 */
import * as THREE from 'three';
import { calculateValidTileBounds } from '../../utils/CoordinateTransforms.js';
import { createLogger } from '../../utils/Logger.js';
import {
    ATLAS_SAMPLE_GLSL,
    ATLAS_UNIFORMS_GLSL,
    TERRAIN_COLOUR_GLSL,
    TERRAIN_FRAGMENT_HEAD_GLSL,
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
/** Of the atlas the wanted tiles may take before the samples a pixel go down */
const ATLAS_SHARE = 0.75;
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

const DEG = Math.PI / 180;

/** @returns {number} A node's number: level, row and column in one integer */
export function nodeKey(z, x, y) {
    return z * 16777216 + y * 4096 + x;
}

/** A longitude in [-180, 180) */
function wrapLon(lon) {
    return ((((lon + 180) % 360) + 360) % 360) - 180;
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
 * its angular radius (rho; the farthest point of a longitude-latitude box from its middle is a corner)
 * @returns {{nb: Object, cx: number, cy: number, cz: number, rho: number, cosRho: number}}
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
    shape = { nb, cx, cy, cz, rho: Math.acos(cosRho), cosRho };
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
 * The distance from the camera to a node's nearest point on the sea-level sphere: the camera's longitude and
 * latitude clamped into its box (off its longitudes, along the nearer meridian edge to the point nearest the camera);
 * with an incidence factor, lengthened as the ground there slants away from the line of sight.
 */
function nearestDistance(nb, view, incidence = INCIDENCE) {
    const half = (nb.e - nb.w) / 2;
    const dl = wrapLon(view.lon - (nb.w + half));
    let cos;
    if (Math.abs(dl) <= half) {
        const lat = Math.max(nb.s, Math.min(nb.n, view.lat)) * DEG;
        cos = Math.sin(lat) * view.sinLat + Math.cos(lat) * view.cosLat;
    } else {
        // From the nearer edge to the camera's longitude; on that meridian the latitude nearest the camera
        const cosLon = Math.cos((dl > 0 ? dl - half : dl + half) * DEG);
        const star = Math.atan2(view.sinLat, view.cosLat * cosLon) / DEG;
        const lat = Math.max(nb.s, Math.min(nb.n, star)) * DEG;
        cos = Math.sin(lat) * view.sinLat + Math.cos(lat) * view.cosLat * cosLon;
    }
    const dc = view.distance;
    const d = Math.sqrt(Math.max(0, dc * dc + 1 - 2 * dc * cos));
    if (!incidence || !(d > 0)) return d;
    // The angle between the ground's normal there and the line of sight
    const facing = Math.max(0.1, (dc * cos - 1) / d);
    return d * (1 + incidence * (1 / facing - 1));
}

/**
 * Whether a node may show: in front of the horizon (its relief's highest over the globe's lowest terrain), in the
 * camera's frustum (a sphere round its relief).
 * @param {Object} shape - nodeShape
 * @param {Object} view - cameraView, with `horizon`: the angle from the point under the camera to the tangent of the
 *   globe's lowest terrain (Infinity: none)
 * @param {number} rMin - The node's lowest radius
 * @param {number} rMax - Its highest
 * @param {number} occluder - The globe's lowest radius: no line of sight passes under it
 */
function nodeVisible(shape, view, rMin, rMax, occluder) {
    // Behind the horizon: past the tangent from the camera to the lowest terrain, by what its highest relief adds
    const reach = view.horizon + (rMax > occluder ? Math.acos(occluder / rMax) : 0) + shape.rho;
    if (reach < Math.PI) {
        const b = view.back;
        if (shape.cx * b.x + shape.cy * b.y + shape.cz * b.z < Math.cos(reach)) return false;
    }
    // A sphere round its relief: from its middle at the lowest, round its rim at the highest
    const cosRho = Math.max(0, shape.cosRho);
    const t = (rMin * cosRho + rMax) / 2;
    const radius =
        1.0001 *
        Math.max(
            Math.abs(rMax - t),
            Math.abs(rMin - t),
            Math.sqrt(Math.max(0, rMax * rMax + t * t - 2 * rMax * t * cosRho)),
            Math.sqrt(Math.max(0, rMin * rMin + t * t - 2 * rMin * t * cosRho))
        );
    const px = shape.cx * t;
    const py = shape.cy * t;
    const pz = shape.cz * t;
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
 *   split?: Set<number>|null, hysteresis?: number, incidence?: number}} [options] - relief: the globe's lowest and
 *   highest radius (default the sea-level sphere); reliefOf(z, x, y): a node's own, when known (default the globe's);
 *   incidence: INCIDENCE
 * @returns {{leaves: {z: number, x: number, y: number}[], split: Set<number>}}
 */
export function selectNodes(grid, view, options = {}) {
    const { box = null, relief = { rMin: 1, rMax: 1 }, spp = SAMPLES_PER_PIXEL, hysteresis = HYSTERESIS } = options;
    const incidence = options.incidence ?? INCIDENCE;
    const reliefOf = options.reliefOf ?? null;
    const was = options.split ?? null;
    const leaves = [];
    const split = new Set();
    // The tangent from the camera to the globe's lowest terrain: its angle from the point under the camera
    const occluder = relief.rMin;
    if (view.persp) view.horizon = view.distance > occluder ? Math.acos(occluder / view.distance) : Infinity;
    else view.horizon = Math.PI / 2;
    const visit = (z, x, y) => {
        const shape = nodeShape(grid, z, x, y);
        const nb = shape.nb;
        if (box && !meetsBox(nb, box)) return;
        const own = reliefOf?.(z, x, y) ?? relief;
        if (!nodeVisible(shape, view, own.rMin, own.rMax, occluder)) return;
        const key = nodeKey(z, x, y);
        const level = wantedLevel(view, view.persp ? nearestDistance(nb, view, incidence) : 0, spp);
        const next = grid.levels[z + 1];
        const margin = was?.has(key) ? -hysteresis : 0;
        if (next?.exists && level > z + margin) {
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
 * @returns {Float32Array} 8 a leaf
 */
export function neighbourLevels(grid, leaves) {
    const set = new Set(leaves.map((l) => nodeKey(l.z, l.x, l.y)));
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
            if (set.has(nodeKey(z - up, x >> up, y >> up))) return up;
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

/** @returns {{D: number, x: number, y: number}} A leaf's data tile: its own, or past the pyramid's last level the tile under it */
export function dataTile(grid, leaf) {
    const D = Math.min(leaf.z, grid.maxZoom);
    const s = leaf.z - D;
    return { D, x: leaf.x >> s, y: leaf.y >> s };
}

/**
 * The tiles the page table names, by data level: each leaf's data tile and the eight around it (its points' normals
 * read a pixel past its edges), the roots' level whole; and per level its band, the box of columns and rows holding
 * them (columns round the world by the shortest way where the pyramid wraps).
 * @param {Object} grid
 * @param {{z: number, x: number, y: number}[]} leaves
 * @returns {{tiles: Map<number, Set<number>>, bands: Map<number, {x0: number, y0: number, w: number, h: number}>}}
 *   tiles: per level, y × 4096 + x
 */
export function pageBands(grid, leaves) {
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
    for (const leaf of leaves) {
        const t = dataTile(grid, leaf);
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) add(t.D, t.x + dx, t.y + dy);
    }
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
 * @returns {{bands: Map, starts: Map, total: number, data: Float32Array, missing: number}} missing: named tiles shown
 *   by an ancestor
 */
export function pageTable(grid, leaves, slotFor) {
    const { tiles, bands } = pageBands(grid, leaves);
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
            for (let up = 1; D - up >= grid.root; up++) {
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
    for (let up = 0; D - up >= grid.root; up++) {
        const l = D - up;
        const b = table.bands.get(l);
        if (!b) continue;
        const n = 2 ** l;
        const cx = ((((tx >> up) - b.x0) % n) + n) % n;
        const cy = (ty >> up) - b.y0;
        if (cx >= b.w || cy < 0 || cy >= b.h) continue;
        const at = (table.starts.get(l) + cy * b.w + cx) * 4;
        if (table.data[at] >= 0) return { slot: table.data[at], up };
        if (table.data[at + 1] >= 0) return { slot: table.data[at + 1], up: up + table.data[at + 2] };
    }
    return { slot: -1, up: 0 };
}

/**
 * The order the loader asks for the tiles in: the roots, then the leaves' ancestors four levels up, then two levels up,
 * then the leaves' own data tiles, each pass from the leaf nearest the middle of the screen out; every tile once.
 * @param {Object} grid
 * @param {{z: number, x: number, y: number}[]} leaves
 * @param {number[]} [priority] - Per leaf, its distance from the middle of the screen (smaller first)
 * @returns {{z: number, x: number, y: number}[]} Data tiles
 */
export function fetchOrder(grid, leaves, priority = null) {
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
    const tiles = leaves.map((leaf) => dataTile(grid, leaf));
    for (const up of [4, 2, 0]) {
        for (const i of order) {
            const t = tiles[i];
            if (t.D - up >= grid.root) add(t.D - up, t.x >> up, t.y >> up);
        }
    }
    return out;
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
            uniform int qtDataMax;    // the pyramid's last level
            uniform int qtRoot;       // the roots' level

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
            // The node's own longitude (unwrapped: past 180° at its east edge) and latitude
            out vec2 vGeo;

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
                    if (l < qtRoot) break;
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
            };

            // A point of mesh level c at its mesh pixel P (columns round the world), as a node of that level draws it:
            // its data pixel's height, placed on the sphere as globePlace places the patch's (its normal from the
            // pixels around it, one-sided past a pole); a pole one point, its height at longitude 0
            QtPoint qtEval(int c, ivec2 P, float minZ, float maxZ) {
                QtPoint pt;
                int D = min(c, qtDataMax);
                int s = c - D;
                int world = 256 << D;
                ivec2 q = ivec2((P.x >> s) & (world - 1), P.y >> s);
                vec2 rows = qtRows[c];
                bool northPole = qtPole.x > 0.5 && P.y <= int(rows.x);
                bool southPole = qtPole.y > 0.5 && P.y >= int(rows.y);
                vec4 a = qtAffine[D];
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
                    } else {
                        pt = a;
                    }
                }

                // The node's own longitude and latitude (its varyings: no jump at 180°)
                int D = min(z, qtDataMax);
                vec4 g = qtAffine[D];
                vGeo = vec2(g.x + (float(P.x >> (z - D)) + 0.5) * g.y, g.z + (float(P.y >> (z - D)) + 0.5) * g.w);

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

/** The quadtree's fragment shader: the atlas fragment's shading (terrainShading.js); no drape, picture or clip yet */
const QUADTREE_FRAGMENT_GLSL = `${TERRAIN_FRAGMENT_HEAD_GLSL}
            in vec2 vGeo;

            void main() {
                // Draped tiles and the globe's picture come with phase 3, the clip box with phase 2
                vec2 drapeG = vec2(0.0);
                vec2 drapeGdx = vec2(0.0);
                vec2 drapeGdy = vec2(0.0);
                float fragElev = vElevation;
                float fragRawElev = vRawElevation;
                float fragElevGrad = vElevGrad;
                vec4 overlayColor = vec4(0.0);
${TERRAIN_COLOUR_GLSL}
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
     *   _tileAtlas, _failedTiles, _fetchIntoCache, _tileUrl, _atlasMaterial, settings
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
        this.stats = { nodes: 0, levels: {}, middle: null, spp: SAMPLES_PER_PIXEL, wanted: 0, missing: 0 };
        /** Called after each commit (the layer's terrain readers, a redraw) */
        this.onCommit = null;
        this._active = false;
        this._shown = false;
        this._ready = false; // the roots are in: drawn from then
        this._camera = null;
        this._rows = 0;
        this._box = null;
        this._split = null;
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
            qtRoot: { value: this.grid.root },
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
        return true;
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

    /** The globe's data viewport box: nodes outside it not drawn */
    setBox(box) {
        this._box = box ? { west: box.west, east: box.east, south: box.south, north: box.north } : null;
        this.update();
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
        const relief = this._relief();
        const box = this._box;
        const signature = [
            ...camera.matrixWorld.elements,
            ...camera.projectionMatrix.elements,
            this._rows,
            box ? [box.west, box.east, box.south, box.north].join(',') : '-',
            relief.rMin,
            relief.rMax,
        ].join(' ');
        if (!force && signature === this._signature) return;
        this._signature = signature;
        const view = cameraView(camera, this._rows);
        // The ground at the middle of the screen (else under the camera): the loader starts there
        const middle = middleOf(view);
        // Samples a pixel: 8, fewer while the tiles wanted pass the atlas's share
        const capacity = this.dem._tileAtlas?.capacity ?? Infinity;
        const reliefOf = (z, x, y) => this._reliefOf(relief, z, x, y);
        this._freshBounds = 0;
        let spp = SAMPLES_PER_PIXEL;
        let chosen;
        let order;
        for (let tries = 0; tries < 8; tries++) {
            chosen = selectNodes(this.grid, view, { box, relief, reliefOf, spp, split: this._split });
            // From the middle of the screen out: by the angle from the ground there
            const priority = chosen.leaves.map((leaf) => {
                const s = nodeShape(this.grid, leaf.z, leaf.x, leaf.y);
                return 1 - (s.cx * middle.x + s.cy * middle.y + s.cz * middle.z);
            });
            order = fetchOrder(this.grid, chosen.leaves, priority);
            if (order.length <= ATLAS_SHARE * capacity || spp < 1) break;
            spp *= 0.7;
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
            this._edges = neighbourLevels(this.grid, this.leaves);
            this._instancesDirty = true;
            this._pagesDirty = true;
        }
        this._wanted = order;
        this._cursor = 0;
        this._stats(middle, spp);
        this._commit();
        this._pump();
    }

    /** What is drawn: nodes by level, the leaf at the middle of the screen, the tiles wanted */
    _stats(middle, spp) {
        const levels = {};
        for (const leaf of this.leaves) levels[leaf.z] = (levels[leaf.z] ?? 0) + 1;
        let at = null;
        if (middle.hit) {
            const lon = Math.atan2(middle.x, middle.z) / DEG;
            const lat = Math.asin(Math.max(-1, Math.min(1, middle.y))) / DEG;
            const leaf = leafAt(this.grid, this.leaves, lon, lat);
            if (leaf) at = { z: leaf.z, data: Math.min(leaf.z, this.grid.maxZoom) };
        }
        Object.assign(this.stats, { nodes: this.leaves.length, levels, middle: at, spp, wanted: this._wanted.length });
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
        // What it shows changed: its layer's readers and a redraw follow
        if (pages || instances || this.group.visible !== shown) this.onCommit?.(this);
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
        const table = pageTable(this.grid, this.leaves, slotFor);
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
        this.stats.missing = missing;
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
                n[o + 3] = Math.min(leaf.z, this.grid.maxZoom);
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
     * Whether every drawn node has its own data tile in the atlas (none showing a parent's), and how many do
     * @returns {{nodes: number, withData: number, inFlight: number, queued: number}}
     */
    coverage() {
        const tileToLayer = this.dem._tileAtlas?.tileToLayer;
        let withData = 0;
        for (const leaf of this.leaves) {
            const t = dataTile(this.grid, leaf);
            if (tileToLayer?.has(this._key({ z: t.D, x: t.x, y: t.y }))) withData++;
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
