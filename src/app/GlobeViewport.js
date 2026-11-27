/**
 * GlobeViewport.js - The data viewport on the globe (Kaveh 2026-11-14, his third globe inconsistency: the globe
 * was "not yet a genuine Data Viewport"). One data viewport for both projections: on the plane it is the view
 * (ViewportManager), on the globe a centre that turns and a box around it, the shared clipping box
 * (ClippingManager.setGlobeClippingToViewport).
 *
 * The arrows move the data (Kaveh 2026-11-15, "Globe turns, camera stays"): they turn the globe under the camera, its
 * centre always facing the front (+Z, its north +Y: Kaveh 2026-11-16, "like a Front one"); left and right about the
 * polar axis, the centre along its parallel, up and down about the centre's east, over a pole like anywhere else ("Goes
 * over the top": north then at the bottom, sideways reversed as Blender does). + and − zoom the camera, as the wheel
 * (Kaveh 2026-11-23, "Zoom like the wheel": GlobeCamera.keyZoom), never the box: "I don't want to associate zoom keys
 * '-' and '+' to clipping planes in spherical projection" (2026-11-18). The globe stays whole (Kaveh 2026-11-23, "Frame
 * it, globe stays whole"): a switch from the plane and Go to layer turn it to face their area (`framed`, which the
 * camera then frames: GlobeCamera.framePose), and only the Geographic Clipping cuts it. Its box is the whole globe but
 * in a state saved before (Kaveh 2026-11-15, "One data viewport for both": as wide and high as the plane's view, past
 * 180° west past east, past a pole a polar cap), the globe then grown behind its centre, a sphere k times bigger
 * touching it there ("Globe grows, camera stays", "Box stays in front"). matrix() is that turn and growth (W: the
 * globe's frame → the user's); GlobeCamera.js draws the globe through it. The Sun lights the centre ("Everything lit
 * follows it": sun, the lights' azimuth and elevation measured from the centre's horizon).
 *
 * The centre is a frame (a quaternion): the centre on the unit globe (its local +Z; 0°E towards +Z, 90°E towards
 * +X, north +Y, as lonLatToSphere), its east (+X) and its up (+Y: north until a pole is passed) as the arrows turn
 * them. It starts north up at 0°E 0°N, the whole globe.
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

/** The narrowest box, a side (degrees): the plane's narrowest view */
export const MIN_SPAN = MIN_VIEWPORT_CELLS * CELL_DEG;

/** The whole globe, as a box */
const WHOLE = Object.freeze({ west: -180, east: 180, south: -90, north: 90 });

/** The plane's width in the scene (its view's longer side: the grid, getSubRectDims) */
export const PLANE_WIDTH = 2;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** @returns {number} A longitude in [−180, 180) */
function wrapLon(lon) {
    return ((((lon + 180) % 360) + 360) % 360) - 180;
}

/** @returns {number} A value with 4 decimals (about 10 m), as a file keeps it (never −0) */
function round4(v) {
    return Math.round(v * 1e4) / 1e4 + 0;
}

/** @returns {boolean} Whether two boxes have the same sides */
function sameBox(a, b) {
    return ['west', 'east', 'south', 'north'].every((side) => Math.abs(a[side] - b[side]) < 1e-9);
}

/**
 * The part of the plane's view (never across 180°) a clipping box keeps, the clipping box across 180° too.
 * @returns {{west: number, east: number, south: number, north: number}|null} Its west past its east when it keeps
 *   both sides of 180°; null when they do not meet
 */
function overlap(view, clip) {
    const south = Math.max(view.south, clip.south);
    const north = Math.min(view.north, clip.north);
    if (!(north > south)) return null;
    const sides =
        clip.west <= clip.east
            ? [[clip.west, clip.east]]
            : [
                  [clip.west, 180],
                  [-180, clip.east],
              ];
    const kept = sides
        .map(([west, east]) => [Math.max(view.west, west), Math.min(view.east, east)])
        .filter(([west, east]) => east > west);
    if (!kept.length) return null;
    // Both sides kept (a view of every longitude): across 180°
    const [west, east] = kept.length === 1 ? kept[0] : [kept[0][0], kept[1][1]];
    return { west, east, south, north };
}

/**
 * A box as the plane takes it: its view cannot cross 180°, so a box across it is shifted east or west to fit, on the
 * side of its middle.
 * @param {{west: number, east: number, south: number, north: number}} box - Degrees, west past east across 180°
 * @returns {{west: number, east: number, south: number, north: number}}
 */
export function planeFit(box) {
    if (box.west <= box.east) return box;
    const width = box.east + 360 - box.west;
    return wrapLon(box.west + width / 2) >= 0
        ? { ...box, west: 180 - width, east: 180 }
        : { ...box, west: -180, east: -180 + width };
}

export class GlobeViewport {
    constructor() {
        /** The centre's frame: the centre (local +Z), its east (+X) and north (+Y) as the arrows move them */
        this.frame = new THREE.Quaternion();
        /** The box's width (degrees of longitude, 360: every longitude) and height (degrees of latitude, at most 180):
         *  the whole globe, but in a state saved before 2026-11-23 (setState: the plane's view then) */
        this.width = 360;
        this.height = 180;
        /** The area the globe last turned to face (degrees of longitude and latitude): the plane's view at a switch,
         *  a layer with its margin (goTo); the camera frames it (GlobeCamera.framePose; Kaveh 2026-11-23, "Frame it,
         *  globe stays whole") */
        this.framed = { width: 360, height: 180 };
        /** Bumped at every turn of the frame (the Sun and the labels follow) */
        this.version = 0;
        // Moved on the globe since the plane handed it over (the arrows, the camera, Go to layer): back on the plane,
        // its view takes what the globe shows in the middle of the screen
        this._moved = false;
        // The plane's view as last handed over (handed): the globe keeps its own centre while it stands; the clipping
        // box the plane took from the globe
        this._handed = null;
        this._handedClip = null;
        this._q = new THREE.Quaternion();
        this._c = new THREE.Vector3();
        this._e = new THREE.Vector3();
        this._t = new THREE.Vector3();
        this._s = new THREE.Vector3();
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
     * Turn the centre (the arrow keys) as Blender's keyboard orbit turns its view, the globe turning under the camera
     * (Kaveh 2026-11-15, "Like the mouse", then "Globe turns, camera stays"): `dRight` degrees about the polar axis,
     * the centre along its parallel (the other way once a pole is passed, its up then southward, as Blender reverses
     * its sideways turn upside down), `dUp` about the centre's east, the centre towards its up: over a pole and down
     * the other side. Its east stays level (square to the polar axis): its up north or, past a pole, south.
     * @param {number} dRight - Degrees
     * @param {number} dUp - Degrees
     * @returns {THREE.Quaternion} The turn (the globe's frame)
     */
    turn(dRight, dUp) {
        const up = Y.clone().applyQuaternion(this.frame);
        const right = X.clone().applyQuaternion(this.frame);
        const q = new THREE.Quaternion();
        // About the polar axis by +a the centre moves east while its up is north, west once it is south
        if (dRight) q.setFromAxisAngle(Y, (up.y < 0 ? -1 : 1) * dRight * DEG);
        // About its east as the first turn left it (still level), by −a: the centre towards its up
        if (dUp) q.premultiply(this._q.setFromAxisAngle(right.applyQuaternion(q), -dUp * DEG));
        this.frame.premultiply(q).normalize();
        this.version++;
        this._moved = true;
        return q;
    }

    /**
     * The box around the centre (degrees): `width` wide in longitude, `height` high in latitude, its west past its east
     * when it crosses 180°; a box past a pole, or every longitude wide, is a band of every longitude (past a pole a
     * polar cap); the whole globe at 360 by 180.
     * @returns {{west: number, east: number, south: number, north: number}}
     */
    box() {
        const everyLon = this.width >= 360;
        if (everyLon && this.height >= 180) return { west: -180, east: 180, south: -90, north: 90 };
        const { lon, lat } = this.centre();
        const half = Math.min(this.height, 180) / 2;
        const south = lat - half;
        const north = lat + half;
        if (everyLon || south < -90 || north > 90) {
            return { west: -180, east: 180, south: Math.max(-90, south), north: Math.min(90, north) };
        }
        const west = wrapLon(lon - this.width / 2);
        const east = wrapLon(lon + this.width / 2);
        return { west, east: east === -180 ? 180 : east, south, north };
    }

    /** @returns {{west: number, east: number, south: number, north: number}} The box as the plane takes it (planeFit) */
    planeBox() {
        return planeFit(this.box());
    }

    /**
     * The held arrows' move this frame: they turn the centre `moveSpeed` cells of the plane's grid a frame as
     * Blender's turntable does (turn); + and − are the camera's (GlobeCamera.keyZoom).
     * @param {Object} keys - Held keys (ViewportManager.keys)
     * @param {number} moveSpeed - Cells a frame (GlobeCamera.turnScale: fewer close to the ground)
     * @returns {{turn: THREE.Quaternion, boxChanged: boolean}|null} null when no arrow is held
     */
    navigate(keys, moveSpeed) {
        const step = moveSpeed * CELL_DEG;
        const dRight = (keys.ArrowRight ? step : 0) - (keys.ArrowLeft ? step : 0);
        const dUp = (keys.ArrowUp ? step : 0) - (keys.ArrowDown ? step : 0);
        if (!dRight && !dUp) return null;
        const boxBefore = this.box();
        const turn = this.turn(dRight, dUp);
        const box = this.box();
        const boxChanged = ['west', 'east', 'south', 'north'].some((side) => box[side] !== boxBefore[side]);
        return { turn, boxChanged };
    }

    /**
     * The centre to (lon, lat), its heading kept (Kaveh 2026-11-27, the status bar's Position: typed or stepped): the
     * globe turns under the camera as the arrows turn it.
     * @param {number} lon - Degrees
     * @param {number} lat - Degrees, at most 90 from the equator
     * @returns {{boxChanged: boolean}|null} null for a place that is not one
     */
    moveTo(lon, lat) {
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
        const boxBefore = this.box();
        this.setCentre(wrapLon(lon), clamp(lat, -90, 90), this.heading());
        this._moved = true;
        const box = this.box();
        return { boxChanged: !sameBox(box, boxBefore) };
    }

    /** The camera moved on the globe (+ and −, the wheel, a drag): back on the plane, its view takes what it shows */
    cameraMoved() {
        this._moved = true;
    }

    /**
     * The centre's frame as given (Kaveh 2026-11-27, Data Centre: a row's view flown back to, its centre and heading
     * eased along the way: DataCentre.js)
     * @param {THREE.Quaternion} q
     */
    setFrame(q) {
        this.frame.copy(q).normalize();
        this.version++;
        this._moved = true;
    }

    /**
     * Go to a layer (Kaveh 2026-11-14, "Moves the viewport"; 2026-11-23, "Frame it, globe stays whole"): the centre
     * north up on the box's middle, the globe whole; `framed` its area with the plane's margin (navigateToGeoBounds:
     * half again each way, at least 10° by 6°), which the camera then frames.
     * @param {{west: number, east: number, south: number, north: number}} b - Degrees
     */
    goTo(b) {
        const lonSpan = Math.max(b.east - b.west, 0);
        const latSpan = Math.max(b.north - b.south, 0);
        const halfLon = Math.max(lonSpan * 0.75, 5);
        const halfLat = Math.max(latSpan * 0.75, 3);
        this.setCentre((b.west + b.east) / 2, (b.south + b.north) / 2);
        this.width = 360;
        this.height = 180;
        this.framed = { width: clamp(2 * halfLon, MIN_SPAN, 360), height: clamp(2 * halfLat, MIN_SPAN, 180) };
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
     * How many times the globe grows (Kaveh 2026-11-15, "Globe grows, camera stays"): k, so that a box whose longer
     * side is under 2 radians (about 115°) spans at sea level what the plane draws its view's longer side on
     * (PLANE_WIDTH, getSubRectDims), the deepest view landing on the plane's scale; the globe as it is for a wider box.
     * @returns {number} At least 1
     */
    growth() {
        return Math.max(1, PLANE_WIDTH / (Math.min(Math.max(this.width, this.height), 360) * DEG));
    }

    /**
     * The globe's turn: its frame → the user's, the centre facing the front (+Z), its east +X, its up (north) +Y, as
     * lonLatToSphere has 0°E 0°N (Kaveh 2026-11-15, "Globe turns, camera stays"; 2026-11-16, "like a Front one")
     * @returns {THREE.Quaternion}
     */
    rotation(out = new THREE.Quaternion()) {
        return out.copy(this.frame).invert();
    }

    /**
     * The globe's turn and growth (W: its frame → the user's). The whole globe centred on the grid's centre, its data
     * viewport centre facing the front on the Z axis at the grid's level (Kaveh 2026-11-16, "the planet at the center
     * of the grid", "like a Front one"); grown k times (growth) about the centre's sea-level point, which stays where
     * it is in front of the globe ("Box stays in front"): a sphere k times bigger touching the globe there, growing
     * behind it. W(p) = (0, 0, 1) + k · rotation(p − centre) = rotation(k · p) + (0, 0, 1 − k).
     * @returns {THREE.Matrix4}
     */
    matrix(out = new THREE.Matrix4()) {
        const k = this.growth();
        return out.compose(this._t.set(0, 0, 1 - k), this.rotation(this._q), this._s.set(k, k, k));
    }

    /**
     * Switched to the globe (Kaveh 2026-11-23, "Frame it, globe stays whole"): the globe whole, turned to face what the
     * plane shows (fromPlane), its view `framed` for the camera; the clipping cuts the globe only where it cuts the
     * plane's view (an example's narrowed area kept). The globe keeps its own centre and turn while the plane's view is
     * the one it handed over and the clipping the one the plane took (a round trip that moved nothing on the plane
     * loses nothing: the plane cannot hold a centre past 180°, over a pole or on a whole-world view).
     * @param {{lon: number, lat: number, width: number, height: number, edges: Object, key: string}} plane -
     *   ViewportManager.planeView
     * @param {{west: number, east: number, south: number, north: number}} [clip] - The clipping box now
     * @returns {{west: number, east: number, south: number, north: number}|null} The box the clipping takes: the
     *   whole globe; null where the clipping cuts the plane's view (it stays as it is)
     */
    enter(plane, clip = null) {
        const kept = this._handedClip;
        const own =
            plane.key === this._handed &&
            !!kept &&
            !!clip &&
            ['west', 'east', 'south', 'north'].every((s) => clip[s] === kept[s]);
        // Its own: its centre and turn kept; else (handed by the plane or a view restored there, or the clipping changed
        // since) what the plane shows now
        if (own) this.frameWhole(plane);
        else this.fromPlane(plane);
        if (!clip || !plane.edges) return { ...WHOLE };
        const shown = overlap(plane.edges, clip);
        return shown && sameBox(shown, plane.edges) ? { ...WHOLE } : null;
    }

    /**
     * What the plane shows (Kaveh 2026-11-16, "What the plane shows"; 2026-11-23, "Frame it, globe stays whole"): the
     * centre north up on the plane's view centre, the globe whole, its view `framed` as the plane draws it (its width
     * and height, between whole cells while + and − move it). It stands while the plane's view does.
     * @param {{lon: number, lat: number, width: number, height: number, key: string}} plane - ViewportManager.planeView
     */
    fromPlane(plane) {
        this.setCentre(plane.lon, plane.lat);
        this.frameWhole(plane);
        this.handed(plane.key);
    }

    /**
     * The globe whole, its centre as it is, the plane's view `framed`; nothing moved since
     * @param {{width: number, height: number}} plane - ViewportManager.planeView
     */
    frameWhole(plane) {
        this.width = 360;
        this.height = 180;
        this.framed = { width: clamp(plane.width, MIN_SPAN, 360), height: clamp(plane.height, MIN_SPAN, 180) };
        this._moved = false;
    }

    /** @returns {boolean} Whether it moved on the globe since the plane handed it over (the plane then takes what the
     *   globe shows in the middle of the screen: ViewportManager.fromGlobe) */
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

    /** Back on the plane, which took what the globe showed or kept its own view: nothing moved since */
    handedBack(key) {
        this._moved = false;
        this.handed(key);
    }

    /** @returns {{lon: number, lat: number, width: number, height: number, heading: number}} What a project file keeps
     *   (Kaveh 2026-11-14, "Save it"): the centre, its box's width and height, its up's heading from the north */
    state() {
        const { lon, lat } = this.centre();
        return {
            lon: round4(lon),
            lat: round4(lat),
            width: round4(this.width),
            height: round4(this.height),
            heading: round4(this.heading()),
        };
    }

    /**
     * A saved state (state, a file saved on the globe) back: back on the plane, the plane takes its box; anything not
     * a number leaves it as it is (a heading missing: north up, or at the bottom where `northUp` is false; an older
     * state's square `span`: as wide, as high up to 180°)
     */
    setState(s) {
        if (!Number.isFinite(s?.lon) || !Number.isFinite(s?.lat)) return;
        const heading = Number.isFinite(s.heading) ? s.heading : s.northUp === false ? 180 : 0;
        this.setCentre(s.lon, s.lat, heading);
        const width = Number.isFinite(s.width) ? s.width : s.span;
        const height = Number.isFinite(s.height) ? s.height : s.span;
        if (Number.isFinite(width)) this.width = clamp(width, MIN_SPAN, 360);
        if (Number.isFinite(height)) this.height = clamp(height, MIN_SPAN, 180);
        this._moved = true;
    }
}
