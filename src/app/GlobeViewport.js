/**
 * GlobeViewport.js - The data viewport on the globe (Kaveh 2026-11-14, his third globe inconsistency: the globe
 * was "not yet a genuine Data Viewport"). One data viewport for both projections: on the plane it is the view
 * (ViewportManager), on the globe a centre that turns and a box around it, the shared clipping box
 * (ClippingManager.setGlobeClippingToViewport).
 *
 * The arrow keys turn the centre as Blender's turntable turns its view (Kaveh 2026-11-15, "Like the mouse": the
 * camera's base always parallel to the grid): left and right about the polar axis, the centre along its parallel,
 * up and down about the camera's level right axis, over a pole like anywhere else ("Goes over the top": north then
 * at the bottom, sideways reversed as Blender does). + and − shrink and grow the box around it ("Camera closes in
 * too": the camera's distance to the surface goes with it, closeIn), − back to the whole globe; a box past a pole
 * is a polar cap, every longitude. The camera turns with the centre ("State + camera follows":
 * PrismOrbitControls.turn), the Sun lights it ("Everything lit follows it": sun, the lights' azimuth and elevation
 * measured from the centre's horizon as the screen shows it).
 *
 * The centre is a frame (a quaternion): the centre on the unit globe (its local +Z; 0°E towards +Z, 90°E towards
 * +X, north +Y, as lonLatToSphere), and the screen's right (+X) and up (+Y) there as the arrows turn them. It starts
 * north up at 0°E 0°N, the whole globe.
 *
 * @license MIT
 */
import * as THREE from 'three';
import { DATA_EXTENTS, MIN_VIEWPORT_CELLS, WORLD_SIZE } from '../utils/CoordinateTransforms.js';

const DEG = Math.PI / 180;
const X = Object.freeze(new THREE.Vector3(1, 0, 0));
const Y = Object.freeze(new THREE.Vector3(0, 1, 0));
const Z = Object.freeze(new THREE.Vector3(0, 0, 1));

/** One cell of the plane's viewport grid (degrees): the arrows move the centre `moveSpeed` cells a frame, as there */
export const CELL_DEG = (DATA_EXTENTS.lonMax - DATA_EXTENTS.lonMin) / WORLD_SIZE.x;

/** The narrowest box (degrees of longitude): the plane's narrowest view */
export const MIN_SPAN = MIN_VIEWPORT_CELLS * CELL_DEG;

/** The plane's + and − a frame (ViewportManager: ZOOM_RATE over one frame at 60 a second) */
const ZOOM_IN = 0.97;
const ZOOM_OUT = 1 / 0.97;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** @returns {number} A longitude in [−180, 180) */
function wrapLon(lon) {
    return ((((lon + 180) % 360) + 360) % 360) - 180;
}

/** @returns {number} A value with 4 decimals (about 10 m), as a file keeps it (never −0) */
function round4(v) {
    return Math.round(v * 1e4) / 1e4 + 0;
}

/** @returns {number} A box's width in degrees of longitude: 360 for every longitude, west past east across 180° */
function lonWidth(box) {
    if (box.west <= -180 && box.east >= 180) return 360;
    const w = box.east - box.west;
    return w > 0 ? Math.min(w, 360) : w + 360;
}

export class GlobeViewport {
    constructor() {
        /** The centre's frame: the centre (local +Z), its east (+X) and north (+Y) as the arrows move them */
        this.frame = new THREE.Quaternion();
        /** The box's width, degrees of longitude (360: the whole globe); its height the same, at most 180 */
        this.span = 360;
        /** Bumped at every turn of the frame (the Sun and the labels follow) */
        this.version = 0;
        // Moved on the globe since the plane handed it over: back on the plane, its view takes the globe's box
        this._moved = false;
        // The plane's view as last handed over (handed): the globe keeps its own centre while it stands; the clipping
        // box the plane took from the globe
        this._handed = null;
        this._handedClip = null;
        this._q = new THREE.Quaternion();
        this._c = new THREE.Vector3();
        this._e = new THREE.Vector3();
    }

    /** @returns {THREE.Vector3} The centre on the unit globe (world frame) */
    centreVector(out = new THREE.Vector3()) {
        return out.copy(Z).applyQuaternion(this.frame);
    }

    /**
     * @returns {{lon: number, lat: number}} The centre in degrees; at a pole, the longitude whose meridian the
     *   arrows' north follows there
     */
    centre() {
        const c = this.centreVector(this._c);
        const lat = Math.asin(clamp(c.y, -1, 1)) / DEG;
        if (Math.hypot(c.x, c.z) > 1e-9) return { lon: Math.atan2(c.x, c.z) / DEG, lat };
        const e = this._e.copy(X).applyQuaternion(this.frame);
        return { lon: Math.atan2(-e.z, e.x) / DEG, lat };
    }

    /**
     * @returns {number} Degrees from the geographic north to the frame's up, towards the east (0: north up, 180: north
     *   at the bottom of the screen); 0 at a pole, whose longitude is the one the frame's up follows (centre)
     */
    heading() {
        const c = this.centreVector(this._c);
        if (Math.hypot(c.x, c.z) <= 1e-9) return 0;
        const up = this._e.copy(Y).applyQuaternion(this.frame);
        const east = new THREE.Vector3(c.z, 0, -c.x).normalize(); // the polar axis × the centre
        const north = new THREE.Vector3().crossVectors(c, east);
        const h = Math.atan2(up.dot(east), up.dot(north)) / DEG;
        // North at the bottom reads 180, never −180
        return h < -179.9999 ? 180 : h;
    }

    /** @returns {boolean} Whether north is up (within a quarter turn) */
    northUp() {
        return Math.abs(this.heading()) <= 90;
    }

    /**
     * The centre at (lon, lat), its up `heading` degrees from the north towards the east (180: north at the bottom).
     * @param {number} lon - Degrees
     * @param {number} lat - Degrees
     * @param {number} [heading=0] - Degrees
     */
    setCentre(lon, lat, heading = 0) {
        // About the polar axis by the longitude, then about the east axis by the latitude: north up; then about the
        // centre (a turn about the outward axis carries the up westward)
        this.frame.setFromAxisAngle(Y, lon * DEG).multiply(this._q.setFromAxisAngle(X, -clamp(lat, -90, 90) * DEG));
        if (heading) this.frame.premultiply(this._q.setFromAxisAngle(this.centreVector(this._c), -heading * DEG));
        this.frame.normalize();
        this.version++;
    }

    /**
     * Turn the centre (the arrow keys) as Blender's keyboard orbit turns its view (Kaveh 2026-11-15, "Like the
     * mouse"): `dRight` degrees about the polar axis, the centre along its parallel (sideways reversed while the camera
     * is upside down, as Blender does), `dUp` towards the top of the screen about the camera's level right axis, over
     * a pole and down the other side. The camera's base stays parallel to the equator ("The camera cone base should
     * always stay parallel to the base grid").
     * Without a camera, the frame's own up and right (a camera facing the centre with the frame's up on top).
     * @param {number} dRight - Degrees
     * @param {number} dUp - Degrees
     * @param {{up: THREE.Vector3, right: THREE.Vector3}} [screen] - The camera's up and right (world frame, unit)
     * @returns {THREE.Quaternion} The turn (world frame): the camera and the Sun turn by it
     */
    turn(dRight, dUp, screen = null) {
        const up = screen?.up ?? Y.clone().applyQuaternion(this.frame);
        const right = (screen?.right ?? X.clone().applyQuaternion(this.frame)).clone();
        const q = new THREE.Quaternion();
        // About the polar axis by +a the camera moves towards its right while upright, towards its left upside down
        if (dRight) q.setFromAxisAngle(Y, (up.y < 0 ? -1 : 1) * dRight * DEG);
        // About the camera's right as the first turn left it (still level), by −a: towards the top of the screen
        if (dUp) q.premultiply(this._q.setFromAxisAngle(right.applyQuaternion(q), -dUp * DEG));
        this.frame.premultiply(q).normalize();
        this.version++;
        this._moved = true;
        return q;
    }

    /**
     * Shrink or grow the box (+ and −) by `factor`, from the narrowest view to the whole globe.
     * @param {number} factor - < 1 narrower
     * @returns {number} The width's ratio, new over old (1 at either end)
     */
    zoom(factor) {
        const span = clamp(this.span * factor, MIN_SPAN, 360);
        const ratio = span / this.span;
        if (ratio !== 1) this._moved = true;
        this.span = span;
        return ratio;
    }

    /**
     * The box around the centre (degrees): `span` wide in longitude and as high in latitude (at most 180), its west
     * past its east when it crosses 180°; a box past a pole is a polar cap, every longitude; 360 wide, the whole globe.
     * @returns {{west: number, east: number, south: number, north: number}}
     */
    box() {
        if (this.span >= 360) return { west: -180, east: 180, south: -90, north: 90 };
        const { lon, lat } = this.centre();
        const half = Math.min(this.span, 180) / 2;
        const south = lat - half;
        const north = lat + half;
        if (south < -90 || north > 90) {
            return { west: -180, east: 180, south: Math.max(-90, south), north: Math.min(90, north) };
        }
        const west = wrapLon(lon - this.span / 2);
        const east = wrapLon(lon + this.span / 2);
        return { west, east: east === -180 ? 180 : east, south, north };
    }

    /** @returns {{west: number, east: number, south: number, north: number}} The box the plane takes (its view
     *   cannot cross 180°: shifted east or west to fit) */
    planeBox() {
        const box = this.box();
        if (box.west <= box.east) return box;
        const width = box.east + 360 - box.west;
        return this.centre().lon >= 0
            ? { ...box, west: 180 - width, east: 180 }
            : { ...box, west: -180, east: -180 + width };
    }

    /**
     * The held keys' move this frame: the arrows turn the centre `moveSpeed` cells of the plane's grid a frame as
     * Blender's turntable does (turn), + and − narrow and widen the box at the plane's rate (one frame at 60 a
     * second, as there).
     * @param {Object} keys - Held keys (ViewportManager.keys)
     * @param {number} moveSpeed - Cells a frame
     * @param {{up: THREE.Vector3, right: THREE.Vector3}} [screen] - The camera's up and right (world frame, unit)
     * @returns {{turn: THREE.Quaternion|null, before: number, after: number, boxChanged: boolean}|null} null when
     *   no key moves it
     */
    navigate(keys, moveSpeed, screen = null) {
        const step = moveSpeed * CELL_DEG;
        const dRight = (keys.ArrowRight ? step : 0) - (keys.ArrowLeft ? step : 0);
        const dUp = (keys.ArrowUp ? step : 0) - (keys.ArrowDown ? step : 0);
        let factor = 1;
        if (keys['+'] || keys['='] || keys.NumpadAdd) factor *= ZOOM_IN;
        if (keys['-'] || keys['_'] || keys.NumpadSubtract) factor *= ZOOM_OUT;
        if (!dRight && !dUp && factor === 1) return null;
        const boxBefore = this.box();
        const before = this.span;
        const turn = dRight || dUp ? this.turn(dRight, dUp, screen) : null;
        if (factor !== 1) this.zoom(factor);
        if (!turn && this.span === before) return null;
        const box = this.box();
        const boxChanged = ['west', 'east', 'south', 'north'].some((side) => box[side] !== boxBefore[side]);
        return { turn, before, after: this.span, boxChanged };
    }

    /**
     * Go to a layer (Kaveh 2026-11-14, "Moves the viewport"): the centre north up on the box's middle, the box its
     * area with the plane's margin (navigateToGeoBounds: half again each way, at least 10° by 6°), square as the
     * plane makes it.
     * @param {{west: number, east: number, south: number, north: number}} b - Degrees
     */
    goTo(b) {
        const lonSpan = Math.max(b.east - b.west, 0);
        const latSpan = Math.max(b.north - b.south, 0);
        const halfLon = Math.max(lonSpan * 0.75, 5);
        const halfLat = Math.max(latSpan * 0.75, 3);
        this.setCentre((b.west + b.east) / 2, (b.south + b.north) / 2);
        this.span = clamp(2 * Math.max(halfLon, halfLat), MIN_SPAN, 360);
        this._moved = true;
    }

    /**
     * The Sun's direction on the globe (Kaveh 2026-11-14, "Everything lit follows it"): at azimuth `az` from the
     * centre's north towards its east and `el` above its horizon, as a DEM's Light Azimuth and Elevation on the plane.
     * @param {number} az - Degrees
     * @param {number} el - Degrees
     * @returns {THREE.Vector3} World frame, unit length
     */
    sun(az, el, out = new THREE.Vector3()) {
        const a = az * DEG;
        const e = el * DEG;
        return out.set(Math.sin(a) * Math.cos(e), Math.cos(a) * Math.cos(e), Math.sin(e)).applyQuaternion(this.frame);
    }

    /**
     * The camera's distance to the surface once the box went from `before` to `after` degrees wide: the box keeps its
     * size on screen (Kaveh 2026-11-14, "Camera closes in too"). Seen from D from the globe's centre, a box of
     * half-height r has its rim at atan(R sin r / (D − R cos r)) from the middle; a box wider than the cap the camera
     * sees (acos(R / D)) shows as the globe's disc, asin(R / D): the camera stays until the box is narrower than
     * that, then closes in (for a small box, by the box's own factor), and backs off the same way.
     * @param {number} h - The camera's distance to the surface along its line of sight
     * @param {number} before - Degrees
     * @param {number} after - Degrees
     * @param {number} radius - The globe's
     * @returns {number}
     */
    static closeIn(h, before, after, radius) {
        const half = (span) => (Math.min(span, 180) / 2) * DEG;
        const r0 = half(before);
        const r1 = half(after);
        if (r0 === r1) return h;
        const D0 = h + radius;
        const seen = (D) => Math.acos(Math.min(1, radius / D)); // the cap the camera sees
        const disc = Math.asin(Math.min(1, radius / D0));
        const angle = r0 >= seen(D0) ? disc : Math.atan2(radius * Math.sin(r0), D0 - radius * Math.cos(r0));
        let D1 = radius * Math.cos(r1) + (radius * Math.sin(r1)) / Math.tan(angle);
        if (r1 > seen(D1)) D1 = radius / Math.sin(angle);
        return Math.max(1e-5, D1 - radius);
    }

    /**
     * Switched to the globe: the centre north up on the plane's view centre, the box the clipping box's width (Kaveh's
     * spec, item 6: "box = the clipping box"); the globe keeps its own centre and turn while the plane's view is the
     * one it handed over (a round trip that moved nothing on the plane loses nothing: the plane cannot hold a centre
     * past 180°, over a pole or on a whole-world view), its own box too while the clipping is the box the plane took.
     * @param {{lon: number, lat: number, span: number, key: string}} plane - ViewportManager.planeView
     * @param {{west: number, east: number, south: number, north: number}} [clip] - The clipping box now
     * @returns {{west: number, east: number, south: number, north: number}|null} The box the clipping takes back
     *   (the globe's own), else null: the clipping stays as it is
     */
    enter(plane, clip = null) {
        if (plane.key !== this._handed) {
            this.fromPlane(plane, clip);
            return null;
        }
        const kept = this._handedClip;
        if (!kept || !clip || !['west', 'east', 'south', 'north'].every((s) => clip[s] === kept[s])) return null;
        // Its own box again: back on the plane, the plane takes it again
        this._moved = true;
        return this.box();
    }

    /**
     * The centre north up on the plane's view centre, the box as wide as the clipping box (the plane's view's width
     * without one); it stands while the plane's view does.
     * @param {{lon: number, lat: number, span: number, key: string}} plane - ViewportManager.planeView
     * @param {{west: number, east: number, south: number, north: number}} [clip]
     */
    fromPlane(plane, clip = null) {
        this.setCentre(plane.lon, plane.lat);
        this.span = clamp(clip ? lonWidth(clip) : plane.span, MIN_SPAN, 360);
        this._moved = false;
        this.handed(plane.key);
    }

    /** @returns {boolean} Whether it moved on the globe since the plane handed it over (the plane then takes its box) */
    get moved() {
        return this._moved;
    }

    /**
     * The plane's view now stands as the globe's own (its key: ViewportManager.planeView), with the clipping box the
     * plane took from the globe (none: the clipping was not handed over).
     * @param {string|null} key
     * @param {{west: number, east: number, south: number, north: number}|null} [clip]
     */
    handed(key, clip = null) {
        this._handed = key;
        this._handedClip = clip ? { west: clip.west, east: clip.east, south: clip.south, north: clip.north } : null;
    }

    /** Back on the plane, which took the globe's box or kept its own view: nothing moved since */
    handedBack(key) {
        this._moved = false;
        this.handed(key);
    }

    /** @returns {{lon: number, lat: number, span: number, heading: number}} What a project file keeps (Kaveh
     *   2026-11-14, "Save it"): the centre, its box's width, its up's heading from the north */
    state() {
        const { lon, lat } = this.centre();
        return { lon: round4(lon), lat: round4(lat), span: round4(this.span), heading: round4(this.heading()) };
    }

    /**
     * A saved state (state, a file saved on the globe) back: back on the plane, the plane takes its box; anything not
     * a number leaves it as it is (a heading missing: north up, or at the bottom where `northUp` is false)
     */
    setState(s) {
        if (!Number.isFinite(s?.lon) || !Number.isFinite(s?.lat)) return;
        const heading = Number.isFinite(s.heading) ? s.heading : s.northUp === false ? 180 : 0;
        this.setCentre(s.lon, s.lat, heading);
        if (Number.isFinite(s.span)) this.span = clamp(s.span, MIN_SPAN, 360);
        this._moved = true;
    }
}
