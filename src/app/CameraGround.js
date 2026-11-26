/**
 * CameraGround.js - The drawn ground around the camera (Kaveh 2026-11-26, the camera round): how near it is (the near
 * plane, "Ground distance"), where the view meets it (the wheel, "By ground distance"; + past its max, "Camera goes
 * on"), above it or beneath it, on both projections. The reference terrain's ground as drawn: its values as hover reads
 * them (the level drawn at a point, its mosaic's sources: GEBCO, EMODnet, the surveys), clamped to its colour range and
 * raised by its exaggeration (Hover planeRelief / globeRelief), only inside the data viewport (the globe's box) and
 * what the clipping keeps.
 *
 * Frames: the plane's world (x east, z south, y up; its ground placed by its frame `place`, DemLayer.planeFrame) and
 * the globe's (the unit sphere at the origin, 0°E towards +Z, north +Y; the terrain's sea level at its relief's
 * radius). A ground is read in its own frame; GlobeCamera carries the user's camera there.
 *
 * @license MIT
 */
import { globeRelief, planeRelief } from './Hover.js';
import { inGlobeBox } from '../layers/grownGlobe.js';

const DEG = 180 / Math.PI;

/** Metres in a degree of latitude (the plane draws a degree of longitude as wide) */
export const METRES_PER_DEGREE = 111_320;

/** The rings read round the point under the camera, its height over the ground there times these */
const RINGS = [0.25, 0.5, 1, 2];
const DIRECTIONS = 8;
const COS = Array.from({ length: DIRECTIONS }, (_, i) => Math.cos((2 * Math.PI * i) / DIRECTIONS));
const SIN = Array.from({ length: DIRECTIONS }, (_, i) => Math.sin((2 * Math.PI * i) / DIRECTIONS));

/** A march along a ray: each step this much farther than the last; at most this many */
const MARCH_RATIO = 1.06;
const MARCH_STEPS = 600;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/**
 * The reference terrain's ground as drawn in the projection shown
 * @param {Object} app - layers (their terrain), viewportManager, currentProjection
 * @returns {Object|null} null where no ground is drawn (no elevation DEM, its eye off, not placed yet)
 */
export function drawnGround(app) {
    const layer = app.layers?.terrain?.layer?.();
    const dem = layer?.renderer;
    if (!layer || !dem) return null;
    if (app.currentProjection === 'spherical') {
        if (!dem.globeShown?.() || !dem.sphereMaterial) return null;
        return { plane: false, layer, relief: globeRelief(dem), box: app.viewportManager?.globe?.box?.() ?? null };
    }
    const flat = dem.quadtreePlace?.() ?? null;
    const shown = flat ? dem.quadtreeShown?.() : !!dem.planeMesh?.visible;
    const place = flat ?? layer.planeFrame?.() ?? null;
    const relief = shown && place ? planeRelief(dem, place) : null;
    if (!relief) return null;
    // Its quadtree's box, else the data viewport
    const qbox = dem._quadtree ? dem._globeQuadtree?.box : null;
    const view = qbox ? null : app.viewportManager?.getSubRectDims?.();
    const box =
        qbox ?? (view ? { west: view.lonMin, east: view.lonMax, south: view.latMin, north: view.latMax } : null);
    return { plane: true, layer, relief, place, box };
}

/** @returns {number} A value's height as drawn: clamped to the colour range, raised above or lowered below sea level */
function lift(relief, value, sea) {
    const e = clamp(value, relief.minZ, relief.maxZ);
    return sea + e * (e >= 0 ? relief.up : relief.down);
}

/** @returns {number} The value drawn at a point, NaN where nothing is drawn (outside its box, cut, no data) */
function valueAt(ground, lon, lat) {
    const box = ground.box;
    if (ground.plane) {
        if (box && !(lon >= box.west && lon <= box.east && lat >= box.south && lat <= box.north)) return NaN;
    } else if (!inGlobeBox(box, lon, lat)) {
        return NaN;
    }
    if (ground.layer.clipKeeps && !ground.layer.clipKeeps(lon, lat)) return NaN;
    const v = ground.layer.elevationAt(lon, lat);
    return Number.isFinite(v) ? v : NaN;
}

/** @returns {number} The plane's ground's world Y under a point (x, z), NaN where none is drawn */
export function planeGroundY(ground, x, z) {
    const p = ground.place;
    const v = valueAt(ground, p.lon + x / p.s, p.lat - z / p.s);
    return Number.isNaN(v) ? NaN : lift(ground.relief, v, ground.relief.y0);
}

/** @returns {number} The globe's ground's radius at a place, NaN where none is drawn */
export function globeGroundRadius(ground, lon, lat) {
    const v = valueAt(ground, lon, lat);
    return Number.isNaN(v) ? NaN : lift(ground.relief, v, ground.relief.radius);
}

/** @returns {number} The globe's lowest ground as drawn: its radius (the colour range's floor lowered) */
export function lowestRadius(ground) {
    const r = ground.relief;
    return Math.min(r.radius, lift(r, r.minZ, r.radius));
}

/**
 * How far a point is over its ground, signed (negative beneath it)
 * @returns {number} NaN where no ground is drawn under or over it
 */
export function heightOver(ground, x, y, z) {
    if (ground.plane) return y - planeGroundY(ground, x, z);
    const r = Math.hypot(x, y, z);
    if (!(r > 0)) return NaN;
    return r - globeGroundRadius(ground, Math.atan2(x, z) * DEG, Math.asin(clamp(y / r, -1, 1)) * DEG);
}

/**
 * The nearest drawn ground to a point, above it or beneath it: the ground under (or over) it and on rings round that
 * point, their radii its height there times RINGS (a wall beside it, a ridge ahead; over no ground, its height over
 * sea level)
 * @param {Object} ground - drawnGround
 * @param {{x: number, y: number, z: number}} p - Its frame
 * @returns {number} Its frame's units; Infinity where no ground is read near it
 */
export function nearestGround(ground, p) {
    let best = Infinity;
    if (ground.plane) {
        const under = planeGroundY(ground, p.x, p.z);
        const h = Number.isNaN(under) ? Math.abs(p.y - ground.relief.y0) : Math.abs(p.y - under);
        if (!Number.isNaN(under)) best = h;
        for (const f of RINGS) {
            const r = h * f;
            if (!(r > 0)) continue;
            for (let i = 0; i < DIRECTIONS; i++) {
                const x = p.x + r * COS[i];
                const z = p.z + r * SIN[i];
                const y = planeGroundY(ground, x, z);
                if (!Number.isNaN(y)) best = Math.min(best, Math.hypot(x - p.x, y - p.y, z - p.z));
            }
        }
        return best;
    }
    const d = Math.hypot(p.x, p.y, p.z);
    if (!(d > 0)) return Infinity;
    // Up, east and north at the point under it
    const ux = p.x / d;
    const uy = p.y / d;
    const uz = p.z / d;
    const flat = Math.hypot(ux, uz);
    const ex = flat > 1e-9 ? uz / flat : 1;
    const ez = flat > 1e-9 ? -ux / flat : 0;
    const nx = uy * ez;
    const ny = uz * ex - ux * ez;
    const nz = -uy * ex;
    const under = globeGroundRadius(ground, Math.atan2(ux, uz) * DEG, Math.asin(clamp(uy, -1, 1)) * DEG);
    const radius = Number.isNaN(under) ? ground.relief.radius : under;
    const h = Math.abs(d - radius);
    if (!Number.isNaN(under)) best = h;
    for (const f of RINGS) {
        const a = Math.min(Math.PI / 2, (h * f) / radius);
        if (!(a > 0)) continue;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        for (let i = 0; i < DIRECTIONS; i++) {
            const qx = ux * ca + (ex * COS[i] + nx * SIN[i]) * sa;
            const qy = uy * ca + ny * SIN[i] * sa;
            const qz = uz * ca + (ez * COS[i] + nz * SIN[i]) * sa;
            const R = globeGroundRadius(ground, Math.atan2(qx, qz) * DEG, Math.asin(clamp(qy, -1, 1)) * DEG);
            if (!Number.isNaN(R)) best = Math.min(best, Math.hypot(qx * R - p.x, qy * R - p.y, qz * R - p.z));
        }
    }
    return best;
}

/**
 * Where a ray first meets the drawn ground, from above or from beneath: marched out from `from` (each step
 * MARCH_RATIO farther), the crossing then halved down to a hair. A step can miss a ridge narrower than a sixteenth of
 * its distance.
 * @param {Object} ground - drawnGround
 * @param {{x: number, y: number, z: number}} o - Its frame
 * @param {{x: number, y: number, z: number}} dir - Unit
 * @param {number} from - The nearest it may be (> 0)
 * @param {number} to - The farthest looked at
 * @returns {number|null} The distance along the ray; null where it meets none
 */
export function groundAlong(ground, o, dir, from, to) {
    const at = (t) => heightOver(ground, o.x + t * dir.x, o.y + t * dir.y, o.z + t * dir.z);
    let last = 0;
    let before = at(0);
    let t = Math.max(from, 1e-15);
    for (let i = 0; i < MARCH_STEPS && t <= to; i++, t *= MARCH_RATIO) {
        const h = at(t);
        if (!Number.isNaN(h) && !Number.isNaN(before) && h > 0 !== before > 0) {
            // The crossing between the last two steps: halved down
            let a = last;
            let b = t;
            const side = before > 0;
            for (let j = 0; j < 40 && b - a > 1e-9 * b; j++) {
                const m = (a + b) / 2;
                const hm = at(m);
                if (!Number.isNaN(hm) && hm > 0 === side) a = m;
                else b = m;
            }
            return (a + b) / 2;
        }
        last = t;
        before = h;
    }
    return null;
}

/**
 * A point of the ground's frame as a place
 * @returns {{lon: number, lat: number}}
 */
export function placeOf(ground, x, y, z) {
    if (ground.plane) return { lon: ground.place.lon + x / ground.place.s, lat: ground.place.lat - z / ground.place.s };
    const r = Math.hypot(x, y, z) || 1;
    return { lon: Math.atan2(x, z) * DEG, lat: Math.asin(clamp(y / r, -1, 1)) * DEG };
}
