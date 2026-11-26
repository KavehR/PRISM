/**
 * GlobeVisible.js - What the camera sees of the globe (Kaveh 2026-11-18, "Globe Detail by Distance": "based on the
 * distance between the camera and the sphere ... just the part visible to the camera"; strategy A, "Visible patch",
 * with "Margin around the box"). visibleBox: the box in degrees around the part of the sea-level globe on screen,
 * its horizon cut by the screen's edges, from the camera the globe is drawn with (the globe's frame: the unit sphere
 * at the origin, north +Y, 0°E towards +Z, 90°E towards +X). The terrain's patch draws that box inside the data
 * viewport box, with a margin (DemLayer), so its level and mesh follow the camera's distance.
 *
 * Boxes as GlobeViewport.box: {west, east, south, north} in degrees, west past east across 180°, every longitude
 * from −180 to 180.
 *
 * @license MIT
 */
import * as THREE from 'three';

const DEG = 180 / Math.PI;
const NORTH = Object.freeze(new THREE.Vector3(0, 1, 0));
const SOUTH = Object.freeze(new THREE.Vector3(0, -1, 0));
const SIDES = ['west', 'east', 'south', 'north'];

/** @returns {number} A longitude in [−180, 180) */
function wrapLon(lon) {
    return ((((lon + 180) % 360) + 360) % 360) - 180;
}

/** @returns {number} A box's width in degrees of longitude: 360 for every longitude, west past east across 180° */
export function lonWidth(box) {
    if (box.west <= -180 && box.east >= 180) return 360;
    const w = box.east - box.west;
    return w > 0 ? Math.min(w, 360) : w + 360;
}

/** @returns {number} A box's longer side in degrees: its longitudes or its latitudes */
export function boxSpan(box) {
    return Math.max(lonWidth(box), box.north - box.south);
}

/** @returns {boolean} Whether two boxes have the same sides (two nulls too) */
export function sameBox(a, b) {
    if (!a || !b) return a === b;
    return SIDES.every((side) => Math.abs(a[side] - b[side]) < 1e-9);
}

/** A box from longitudes west to east, unwrapped (east above west), and latitudes */
function fromLongitudes(west, east, south, north) {
    if (east - west >= 360 - 1e-9) return { west: -180, east: 180, south, north };
    const e = wrapLon(east);
    return { west: wrapLon(west), east: e === -180 ? 180 : e, south, north };
}

/**
 * @returns {{west, east, south, north}} A box `span` degrees wide and high around a point, its latitudes within the
 *   poles, across 180° as it falls
 */
export function boxAround(lon, lat, span) {
    const half = span / 2;
    return fromLongitudes(lon - half, lon + half, Math.max(-90, lat - half), Math.min(90, lat + half));
}

/** @returns {{lon: number, lat: number}} A box's middle (across 180° too) */
export function boxMiddle(box) {
    return {
        lon: wrapLon(box.west + lonWidth(box) / 2),
        lat: (box.south + box.north) / 2,
    };
}

/**
 * The part of box a inside box b; their longitudes meeting twice (round the back of the globe), the span holding
 * both parts.
 * @returns {{west, east, south, north}|null} null when they do not meet
 */
export function cutBox(a, b) {
    const south = Math.max(a.south, b.south);
    const north = Math.min(a.north, b.north);
    if (!(north > south)) return null;
    const wa = lonWidth(a);
    const wb = lonWidth(b);
    if (wa >= 360)
        return wb >= 360 ? { west: -180, east: 180, south, north } : { west: b.west, east: b.east, south, north };
    if (wb >= 360) return { west: a.west, east: a.east, south, north };
    const parts = [];
    for (const turn of [-360, 0, 360]) {
        const west = Math.max(a.west, b.west + turn);
        const east = Math.min(a.west + wa, b.west + turn + wb);
        if (east > west + 1e-9) parts.push([west, east]);
    }
    if (!parts.length) return null;
    return fromLongitudes(Math.min(...parts.map((p) => p[0])), Math.max(...parts.map((p) => p[1])), south, north);
}

/**
 * A box grown on every side by `margin` of its size, at least `minPad` degrees, never past `maxSpan` degrees wide
 * or high (a box already past it not grown that way), its latitudes within the poles.
 * @param {{west, east, south, north}} box
 * @param {number} margin - Of its width (longitudes) and height (latitudes), each side
 * @param {number} [minPad] - Degrees
 * @param {number} [maxSpan] - Degrees
 */
export function growBox(box, margin, minPad = 0, maxSpan = Infinity) {
    const width = lonWidth(box);
    const height = box.north - box.south;
    const padLon = Math.max(0, Math.min(Math.max(width * margin, minPad), (maxSpan - width) / 2));
    const padLat = Math.max(0, Math.min(Math.max(height * margin, minPad), (maxSpan - height) / 2));
    const south = Math.max(-90, box.south - padLat);
    const north = Math.min(90, box.north + padLat);
    if (width >= 360) return { west: -180, east: 180, south, north };
    return fromLongitudes(box.west - padLon, box.west + width + padLon, south, north);
}

/** @returns {boolean} Whether box `inner` lies inside box `outer` */
export function holdsBox(outer, inner) {
    const eps = 1e-6;
    if (inner.south < outer.south - eps || inner.north > outer.north + eps) return false;
    const wo = lonWidth(outer);
    if (wo >= 360) return true;
    const wi = lonWidth(inner);
    if (wi >= 360) return false;
    // Inner's west from outer's west, eastwards (a hair west of it: negative)
    let from = (((inner.west - outer.west) % 360) + 360) % 360;
    if (from > 360 - eps) from -= 360;
    return from >= -eps && from + wi <= wo + eps;
}

const _ray = new THREE.Raycaster();
const _globe = new THREE.Sphere(new THREE.Vector3(), 1);
const _ndc = new THREE.Vector2();
const _point = new THREE.Vector3();
const _up = new THREE.Vector3();
const _east = new THREE.Vector3();
const _north = new THREE.Vector3();
const _projected = new THREE.Vector3();

/** @returns {boolean} Whether a point of the globe's frame is on screen: in front of the camera, inside its frustum */
function onScreen(camera, point) {
    _projected.copy(point).project(camera);
    return _projected.z >= -1 && _projected.z <= 1 && Math.abs(_projected.x) <= 1 && Math.abs(_projected.y) <= 1;
}

/**
 * @param {THREE.Camera} camera - As visibleBox's
 * @returns {{lon: number, lat: number}|null} The sea-level ground point at the middle of the screen, degrees; null
 *   when the middle misses the globe
 */
export function groundAtMiddle(camera) {
    _ray.setFromCamera(_ndc.set(0, 0), camera);
    _globe.radius = 1;
    if (!_ray.ray.intersectSphere(_globe, _point)) return null;
    return { lon: Math.atan2(_point.x, _point.z) * DEG, lat: Math.asin(Math.max(-1, Math.min(1, _point.y))) * DEG };
}

/**
 * The box in degrees around what the camera sees of the sea-level globe: the screen's edges where they meet it,
 * its horizon where it is on screen (an orthographic camera's: the half facing it); a pole on screen on the near
 * side, every longitude to that pole.
 * @param {THREE.Camera} camera - The camera the globe is drawn with, its matrices current (GlobeCamera.sync)
 * @param {{edge?: number, horizon?: number, radius?: number}} [samples] - Points along each screen edge, along the
 *   horizon; the sphere's radius (default the unit sphere; the lowest ground drawn for a camera under it: Kaveh
 *   2026-11-26, down to the seabed)
 * @returns {{west: number, east: number, south: number, north: number}|null} null when the camera is not above the
 *   sphere or sees none of it
 */
export function visibleBox(camera, { edge = 12, horizon = 96, radius = 1 } = {}) {
    _globe.radius = radius;
    // The point under the camera (its direction from the centre) and the horizon's angle from it
    let cosHorizon;
    if (camera.isOrthographicCamera) {
        _up.set(0, 0, 1).applyQuaternion(camera.quaternion);
        cosHorizon = 0;
    } else {
        const d = camera.position.length();
        if (!(d > radius * (1 + 1e-7))) return null;
        _up.copy(camera.position).divideScalar(d);
        cosHorizon = radius / d;
    }
    const sinHorizon = Math.sqrt(1 - cosHorizon * cosHorizon);
    const underLon = Math.atan2(_up.x, _up.z) * DEG;
    let west = Infinity;
    let east = -Infinity;
    let south = Infinity;
    let north = -Infinity;
    let seen = 0;
    // Longitudes from the one under the camera (none of what it sees is half the globe round from it, a pole aside)
    const add = (p) => {
        const lon = wrapLon(Math.atan2(p.x, p.z) * DEG - underLon);
        const lat = Math.asin(Math.max(-1, Math.min(1, p.y / p.length()))) * DEG;
        west = Math.min(west, lon);
        east = Math.max(east, lon);
        south = Math.min(south, lat);
        north = Math.max(north, lat);
        seen++;
    };
    // The screen's edges where they meet the globe
    for (let i = 0; i <= edge; i++) {
        const t = -1 + (2 * i) / edge;
        for (const [x, y] of [
            [t, -1],
            [t, 1],
            [-1, t],
            [1, t],
        ]) {
            _ray.setFromCamera(_ndc.set(x, y), camera);
            if (_ray.ray.intersectSphere(_globe, _point)) add(_point);
        }
    }
    // The horizon where it is on screen
    _east.set(0, 1, 0);
    if (Math.abs(_up.y) > 0.9) _east.set(1, 0, 0);
    _east.cross(_up).normalize();
    _north.crossVectors(_up, _east);
    for (let i = 0; i < horizon; i++) {
        const a = (2 * Math.PI * i) / horizon;
        _point
            .copy(_up)
            .multiplyScalar(cosHorizon)
            .addScaledVector(_east, sinHorizon * Math.cos(a))
            .addScaledVector(_north, sinHorizon * Math.sin(a))
            .multiplyScalar(radius);
        if (onScreen(camera, _point)) add(_point);
    }
    if (!seen) return null;
    // A pole on the near side and on screen: every longitude, to that pole
    const northPole = NORTH.dot(_up) >= cosHorizon && onScreen(camera, _point.copy(NORTH).multiplyScalar(radius));
    const southPole = SOUTH.dot(_up) >= cosHorizon && onScreen(camera, _point.copy(SOUTH).multiplyScalar(radius));
    if (northPole || southPole) {
        return { west: -180, east: 180, south: southPole ? -90 : south, north: northPole ? 90 : north };
    }
    return fromLongitudes(underLon + west, underLon + east, south, north);
}
