/**
 * GlobeCamera.js - The camera the globe is drawn with (Kaveh 2026-11-15, "V: a render camera"). On the globe the arrows
 * turn the globe under the user's camera (GlobeViewport.matrix, W: the globe's frame → the user's; grown only in a state
 * saved before 2026-11-23) while the globe's layers keep the globe's own frame (the unit sphere at the origin, as
 * lonLatToSphere places them): each frame the camera they are drawn and picked with is the user's camera carried into
 * the globe's frame, W⁻¹ × the user's camera, rigid, its near and far planes and its orthographic frustum divided by
 * the growth k. To the layers it is a camera that turns and closes in. What stays in the user's frame (the grid, a
 * reference; the orbit target's marker) hangs under app.userRoot, W⁻¹ there. + and − move the user's camera on the
 * globe as the wheel does, towards the ground in the middle of the screen (Kaveh 2026-11-23, "Zoom like the wheel":
 * keyZoom; the arrows slower as it closes in: turnScale); a switch from the plane and Go to layer frame their area
 * (framePose; "Frame it, globe stays whole"), and back on the plane its view takes what the globe shows in the middle
 * of the screen (middleArea). On the plane the camera drawn with is the user's own, handed to the layers that choose by
 * it when it moves (the terrain's quadtree laid flat: setPlaneView, Kaveh 2026-11-20, phase 5).
 *
 * Near the ground, both projections (Kaveh 2026-11-26, the camera round): the user's camera's near plane a quarter of
 * its distance to the nearest drawn ground, above it or beneath it (placeNear, "Ground distance"); the wheel by the
 * distance to the drawn ground ahead, the seabed too, down to a metre of it (wheelStep, "By ground distance"); + past
 * the plane's smallest view moves the camera on as the globe's + does, − back the way it came (planeKeyZoom, "Camera
 * goes on"). The ground: CameraGround.js.
 *
 * app.userCamera: the camera the user moves (the orbit's, CameraMotion's, the one files keep); app.camera: the camera
 * the scene is drawn and picked with (the user's on the plane, its twin on the globe).
 *
 * @license MIT
 */
import * as THREE from 'three';
import {
    drawnGround,
    groundAlong,
    heightOver,
    lowestRadius,
    METRES_PER_DEGREE,
    nearestGround,
    placeOf,
} from './CameraGround.js';
import { groundAtMiddle, visibleBox } from './GlobeVisible.js';
import { ZOOM_RATE } from './ViewportManager.js';
import { EARTH_RADIUS_KM } from '../utils/CoordinateTransforms.js';

// A wheel notch (Kaveh 2026-11-26, "By ground distance", both projections; on the globe "Step by height" before,
// 2026-11-18): the camera's distance to the drawn ground ahead kept by a notch in (divided by it out)
const WHEEL_KEEP = 0.8;
// The nearest the wheel and + bring the camera to the ground ahead (Kaveh 2026-11-26: "never nearer than ~1 m of
// ground", the seabed too)
const GROUND_FLOOR_M = 1;
// With no ground drawn, the globe's wheel and + keep the camera's height over sea level (the unit sphere), never below
// this, as before
const HEIGHT_FLOOR_KM = 1;
// framePose frames an area from no nearer its middle than this
const FRAME_FLOOR_KM = 1;
// The near plane (Kaveh 2026-11-26, "Ground distance"): a quarter of the camera's distance to the nearest drawn ground,
// never more than the orbit's rule before (a thousandth of its radius), never under NEAR_MIN; that ground read again
// when the camera moves, else this often (tiles come, the globe turns under it)
const NEAR_SHARE = 0.25;
const NEAR_ORBIT = 0.001;
const NEAR_MIN = 1e-10;
const NEAR_REREAD_MS = 250;

/**
 * The Projection switch's Front pose (Kaveh 2026-11-16, "like a Front one"): the camera on the Z axis as far from the
 * globe's centre as the start camera is from the grid's (ControlFolders FRONT_POSE), the whole globe in view (its
 * diameter 0.57 of the view's height); + and − zoom out no farther (keyZoom)
 */
export const FRONT_DISTANCE = Math.hypot(2, 1.5, 2);

/** The globe's diameter over the view's height at the Front pose (perspective): an orthographic camera's widest */
const FRONT_SIZE = Math.tan(Math.asin(1 / FRONT_DISTANCE)) / Math.tan(Math.PI / 6);

const DEG = Math.PI / 180;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** @returns {number} A longitude in [−180, 180) */
function wrapLon(lon) {
    return ((((lon + 180) % 360) + 360) % 360) - 180;
}

/**
 * How far a point can move along a direction before it comes within `r` of a centre (a sphere's surface ahead)
 * @returns {number} Infinity when it never does; 0 when it is already within
 */
function roomAhead(p, f, c, r) {
    const ox = p.x - c.x;
    const oy = p.y - c.y;
    const oz = p.z - c.z;
    const a = ox * ox + oy * oy + oz * oz;
    if (a <= r * r) return 0;
    const b = ox * f.x + oy * f.y + oz * f.z;
    const disc = b * b - a + r * r;
    if (disc < 0 || b >= 0) return Infinity;
    return -b - Math.sqrt(disc);
}

/**
 * How far a point can move back against a direction before it is `r` from a centre (a sphere's surface behind)
 * @returns {number} 0 when it is already that far or farther
 */
function roomBehind(p, f, c, r) {
    const ox = p.x - c.x;
    const oy = p.y - c.y;
    const oz = p.z - c.z;
    const a = ox * ox + oy * oy + oz * oz;
    if (a >= r * r) return 0;
    const b = ox * f.x + oy * f.y + oz * f.z;
    return b + Math.sqrt(b * b - a + r * r);
}

/**
 * @param {Object} app - userCamera, userRoot (SceneFactory), viewportManager.globe, currentProjection; layers and
 *   lassoTool when the page has them
 * @returns {{sync: Function, bindControls: Function, toUser: Function, toGlobe: Function, growth: Function,
 *   keyZoom: Function, turnScale: Function, framePose: Function, middleArea: Function}}
 */
export function createGlobeCamera(app) {
    const globe = app.viewportManager?.globe ?? null;
    const twins = { persp: new THREE.PerspectiveCamera(), ortho: new THREE.OrthographicCamera() };
    twins.persp.name = twins.ortho.name = 'globe-camera';
    const W = new THREE.Matrix4();
    const inverse = new THREE.Matrix4();
    const unturn = new THREE.Quaternion();
    const toUserFrame = new THREE.Matrix4();
    const centre = new THREE.Vector3();
    const toGlobeFrame = new THREE.Matrix4();
    const aheadTurn = new THREE.Quaternion();
    const aheadFrom = new THREE.Vector3();
    const aheadDir = new THREE.Vector3();
    const nearFrom = new THREE.Vector3();
    const forward = new THREE.Vector3();
    // + or − held on the globe: the time of the frame before (null: neither held)
    let keyZoomAt = null;
    // + or − held past the plane's smallest view: the time of the frame before; the way back + made (the distance
    // still to go, the orbit's target before it, the camera's pose after its last step: another move forgets it)
    let planeZoomAt = null;
    let backOut = null;
    // The user's camera when the ground round it was last read for the near plane (its place, the globe's turn and
    // growth, the projection), and when
    const nearRead = { x: NaN, y: NaN, z: NaN, k: NaN, version: NaN, mode: null, time: 0 };
    // The camera drawn with on the globe when the ground ahead (and under the unit sphere, round it) was last read (its
    // pose), what was read
    const groundRead = { key: '', height: null, centre: null };
    // The growth the layers were last given, whether the user's frame hangs turned; the box they were last given
    // (none since the globe was left: given again on the way back)
    let grownTo = 1;
    let rootTurned = false;
    let boxGiven = null;
    // What the camera saw of the globe as last given (none since the globe was left)
    let seenGiven = null;
    // The plane's camera as last given (its matrices and the canvas's page rows; none since the plane was left)
    const planeGiven = new Float64Array(33);
    let planeKnown = false;
    // The orbits bound (bind): the page's first is made after this camera (prism-app.html: linkViewport, then
    // createScene), so sync binds whichever the app has
    const bound = new WeakSet();

    const onGlobe = () => app.currentProjection === 'spherical' && !!globe;
    /**
     * The canvas's rows in page pixels, its pixel ratio out: the terrain's quadtree counts its samples a pixel in them
     * (Kaveh 2026-11-23, "Count page pixels": on a screen of twice the density it asked 1.5-4x the tiles and drew 4x
     * the triangles of a normal one, a globe session 775 MB online instead of 517)
     */
    const pageRows = () => (app.renderer?.domElement?.height || 0) / (app.renderer?.getPixelRatio?.() || 1);

    /**
     * An orbit's moves followed at once (pointer and wheel move it between frames); its wheel by the distance to the
     * ground ahead, both projections; its near plane placed here (placeNear); a drag or a wheel on the globe moves
     * what the globe shows (back on the plane, its view takes it)
     */
    function bind(controls) {
        if (!controls || bound.has(controls)) return;
        bound.add(controls);
        controls.addEventListener?.('change', sync);
        controls.addEventListener?.('start', () => onGlobe() && globe.cameraMoved());
        controls.wheelDistance = (notches) => wheelStep(notches, controls.zoomSpeed);
        controls.autoNear = false;
    }

    /** The camera the scene is drawn and picked with; the lasso picks with it too */
    function use(camera) {
        if (app.camera === camera) return;
        app.camera = camera;
        if (app.lassoTool) app.lassoTool.camera = camera;
    }

    /**
     * The camera drawn with, from the user's camera and the globe's turn and growth now; the user's frame (W⁻¹ on the
     * globe); the layers' growth when it changed (their relief and lifts keep the plane's scale: decision 6); what the
     * camera sees of the globe and the data viewport's box when they changed. Every frame after the input, and
     * whenever the user's camera or the projection changes.
     */
    function sync() {
        const user = app.userCamera;
        if (!user) return;
        bind(app.controls);
        // Its own matrices too: on the globe no render updates them, and the orbit reads them (its pan's axes, its
        // pivot seen on screen)
        user.updateMatrixWorld();
        placeNear(user);
        const root = app.userRoot;
        if (!onGlobe()) {
            if (root && rootTurned) {
                root.matrix.identity();
                root.matrixWorldNeedsUpdate = true;
                rootTurned = false;
            }
            boxGiven = null;
            seenGiven = null;
            use(user);
            givePlane(user);
            return;
        }
        planeKnown = false;
        globe.matrix(W);
        inverse.copy(W).invert();
        const k = globe.growth();
        globe.rotation(unturn).invert();
        const twin = user.isOrthographicCamera ? twins.ortho : twins.persp;
        twin.position.copy(user.position).applyMatrix4(inverse);
        twin.quaternion.copy(unturn).multiply(user.quaternion);
        twin.up.copy(user.up).applyQuaternion(unturn);
        twin.zoom = user.zoom;
        twin.near = user.near / k;
        twin.far = user.far / k;
        if (twin.isPerspectiveCamera) {
            twin.fov = user.fov;
            twin.aspect = user.aspect;
            twin.filmGauge = user.filmGauge;
            twin.filmOffset = user.filmOffset;
        } else {
            twin.left = user.left / k;
            twin.right = user.right / k;
            twin.top = user.top / k;
            twin.bottom = user.bottom / k;
        }
        twin.updateProjectionMatrix();
        twin.updateMatrixWorld(true);
        if (root) {
            root.matrix.copy(inverse);
            root.matrixWorldNeedsUpdate = true;
            rootTurned = true;
        }
        use(twin);
        if (k !== grownTo) {
            grownTo = k;
            app.layers?.setGrowth?.(k);
            app.requestRender?.(2);
        }
        // What the camera sees of the globe, to the layers that draw only that (the terrain's patch: Kaveh 2026-11-18,
        // "Globe Detail by Distance"), when it changed; before the data viewport's box, so that a return to the globe
        // places the patch once. Kept while the camera sees none of the globe
        let seen = visibleBox(twin);
        // Under the unit sphere (Kaveh 2026-11-26, the camera goes on down to the seabed: one deeper than ~1.5 km at
        // 40× is drawn below it): what it sees of the lowest ground drawn, else every longitude; the quadtree still
        // given its camera
        const under = !seen && twin.isPerspectiveCamera && twin.position.length() <= 1 + 1e-7;
        if (under) {
            const ground = drawnGround(app);
            const lowest = ground && !ground.plane ? lowestRadius(ground) : 0;
            seen = (lowest > 0 && visibleBox(twin, { radius: lowest })) || {
                west: -180,
                east: 180,
                south: -90,
                north: 90,
            };
        }
        // The drawn ground ahead (the middle of the screen: the quadtree's loader starts there, the status bar reads its
        // level there; Kaveh 2026-11-26, "To the drawn relief") and, under the unit sphere, the ground round it: read
        // again only when the camera moved (the frames run while idle)
        if (seen) {
            const p = twin.position;
            const q = twin.quaternion;
            const key = `${p.x} ${p.y} ${p.z} ${q.x} ${q.y} ${q.z} ${q.w} ${k} ${under}`;
            if (key !== groundRead.key) {
                const ahead = groundAhead();
                Object.assign(groundRead, {
                    key,
                    height: under ? groundNear(user) / k : null,
                    centre: ahead ? { lon: ahead.lon, lat: ahead.lat } : groundAtMiddle(twin),
                });
            }
        }
        // With the camera's height above sea level (globe radii; none for an orthographic camera; under the unit sphere
        // its height over the ground round it): the levels farther out (Kaveh 2026-11-18, "5, 4 and 3"); and a screen
        // pixel's size on the ground under it (radians of arc): the crisp level ("ideally crisped")
        if (seen) {
            // The view's height on the ground under the camera (its frustum there), over the canvas's pixel rows
            const rows = app.renderer?.domElement?.height || 0;
            seen.height = twin.isPerspectiveCamera ? (under ? groundRead.height : twin.position.length() - 1) : null;
            const tall = twin.isPerspectiveCamera
                ? seen.height * 2 * Math.tan((twin.fov * Math.PI) / 360)
                : twin.top - twin.bottom;
            seen.pixel = rows > 0 && tall > 0 ? tall / twin.zoom / rows : null;
            // The globe's diameter on screen over the view's height (Kaveh 2026-11-19: L6 "only when the whole earth
            // ... occupy only half of 3D render viewport"): perspective, its silhouette's angular radius asin(1 / d)
            // through the lens; orthographic, its diameter over the frustum's height
            const d = twin.position.length();
            seen.size = twin.isPerspectiveCamera
                ? d > 1
                    ? (Math.tan(Math.asin(1 / d)) * twin.zoom) / Math.tan((twin.fov * Math.PI) / 360)
                    : null
                : (2 * twin.zoom) / (twin.top - twin.bottom);
            // The ground at the middle of the screen: a picked level held there (Kaveh 2026-11-18, "Hold it in the
            // centre"); the drawn ground ahead (else the view's ray at the unit sphere)
            seen.centre = groundRead.centre;
            // The camera itself and the canvas's rows in page pixels: the terrain's quadtree chooses its nodes by
            // their distance (Kaveh 2026-11-20, "Globe Quadtree")
            seen.camera = twin;
            seen.rows = pageRows();
        }
        const moved = (a, b) => (a && b ? a.lon !== b.lon || a.lat !== b.lat : a !== b);
        if (
            seen &&
            (!seenGiven ||
                ['west', 'east', 'south', 'north', 'height', 'pixel', 'size'].some(
                    (side) => seen[side] !== seenGiven[side]
                ) ||
                moved(seen.centre, seenGiven.centre))
        ) {
            seenGiven = seen;
            app.layers?.setGlobeView?.(seen);
        }
        // The data viewport's box to the layers that draw it alone (the terrain's patch), when it changed
        const box = globe.box();
        if (!boxGiven || ['west', 'east', 'south', 'north'].some((side) => box[side] !== boxGiven[side])) {
            boxGiven = box;
            app.layers?.setGlobeBox?.(box);
            app.requestRender?.(2);
        }
    }

    /**
     * The plane's camera to the layers that choose by it (the terrain's quadtree laid flat on the plane: Kaveh
     * 2026-11-20, phase 5), when it moved or the canvas changed: its matrices and the canvas's rows in page pixels
     * @param {THREE.Camera} camera
     */
    function givePlane(camera) {
        if (!app.layers?.setPlaneView) return;
        const rows = pageRows();
        const w = camera.matrixWorld.elements;
        const p = camera.projectionMatrix.elements;
        let same = planeKnown && planeGiven[32] === rows;
        for (let i = 0; same && i < 16; i++) same = planeGiven[i] === w[i] && planeGiven[16 + i] === p[i];
        if (same) return;
        planeGiven.set(w, 0);
        planeGiven.set(p, 16);
        planeGiven[32] = rows;
        planeKnown = true;
        // The drawn ground in the middle of the screen (Kaveh 2026-11-26, "To the drawn relief": the quadtree's loader
        // starts there, the status bar reads its level there)
        const ahead = groundAhead();
        app.layers.setPlaneView({ camera, rows, middle: ahead ? { lon: ahead.lon, lat: ahead.lat } : null });
    }

    /**
     * One metre of ground in the user's frame: on the globe a metre of its radius (k times the Earth's), on the plane a
     * metre north–south at the view's scale (its degrees of latitude and longitude drawn alike)
     * @returns {number} 0 when the plane's view is not known
     */
    function groundMetre() {
        if (onGlobe()) return globe.growth() / (EARTH_RADIUS_KM * 1000);
        const view = app.viewportManager?.getSubRectDims?.();
        return view?.lonRange > 0 ? view.scaleX / view.lonRange / METRES_PER_DEGREE : 0;
    }

    /**
     * The nearest drawn ground to a camera of the user's frame, above it or beneath it (CameraGround.nearestGround)
     * @param {THREE.Camera} cam
     * @returns {number} The user's frame; Infinity where no ground is drawn near it
     */
    function groundNear(cam) {
        const ground = drawnGround(app);
        if (!ground) return Infinity;
        nearFrom.copy(cam.position);
        if (ground.plane) return nearestGround(ground, nearFrom);
        globe.matrix(toUserFrame);
        toGlobeFrame.copy(toUserFrame).invert();
        return nearestGround(ground, nearFrom.applyMatrix4(toGlobeFrame)) * globe.growth();
    }

    /** @returns {boolean} Whether a camera of the user's frame is beneath the drawn ground (false where none is drawn) */
    function beneathGround(cam) {
        const ground = drawnGround(app);
        if (!ground) return false;
        nearFrom.copy(cam.position);
        if (!ground.plane) {
            globe.matrix(toUserFrame);
            toGlobeFrame.copy(toUserFrame).invert();
            nearFrom.applyMatrix4(toGlobeFrame);
        }
        return heightOver(ground, nearFrom.x, nearFrom.y, nearFrom.z) < 0;
    }

    /**
     * The user's camera's near plane (Kaveh 2026-11-26, "Ground distance": "make sure we are never able to near-clip
     * it", above the grid or beneath it): a quarter of its distance to the nearest drawn ground (NEAR_SHARE), never
     * more than the orbit's rule before (NEAR_ORBIT of its radius), never under NEAR_MIN. Set again only when it must
     * come nearer (to half of that: room to close in) or may go eight times farther, so the terrain's quadtree, which
     * reads the camera's projection, chooses again seldom. The ground read when the camera moved, else every
     * NEAR_REREAD_MS (tiles come, the globe turns under it). Perspective only.
     * @param {THREE.Camera} user
     */
    function placeNear(user) {
        if (!user.isPerspectiveCamera) return;
        const now = performance.now();
        const p = user.position;
        const k = onGlobe() ? globe.growth() : 1;
        const version = onGlobe() ? (globe.version ?? 0) : 0;
        const r = nearRead;
        const still =
            p.x === r.x &&
            p.y === r.y &&
            p.z === r.z &&
            k === r.k &&
            version === r.version &&
            app.currentProjection === r.mode;
        if (still && now - r.time < NEAR_REREAD_MS) return;
        Object.assign(r, { x: p.x, y: p.y, z: p.z, k, version, mode: app.currentProjection, time: now });
        const target = app.controls?.target;
        const radius = target ? p.distanceTo(target) : 0;
        let ideal = radius > 0 ? radius * NEAR_ORBIT : user.near;
        const ground = groundNear(user);
        if (ground < Infinity) ideal = Math.min(ideal, NEAR_SHARE * ground);
        ideal = Math.max(NEAR_MIN, ideal);
        if (user.near > ideal || user.near < ideal / 8) {
            user.near = Math.max(NEAR_MIN, ideal / 2);
            user.updateProjectionMatrix();
        }
    }

    /**
     * How far a wheel moves the user's camera (Kaveh 2026-11-26, "By ground distance", both projections; on the globe
     * by its height before, 2026-11-18): along its view by a fifth of its distance to the drawn ground ahead a notch in
     * (WHEEL_KEEP), the seabed too, else to the nearest ground round it, never nearer than GROUND_FLOOR_M; as much back
     * a notch out. With no ground drawn: on the globe a fifth of its height over sea level, never below HEIGHT_FLOOR_KM
     * (as before); on the plane the orbit's own constant step.
     * @param {number} notches - Negative: in
     * @param {number} [speed] - The orbit's zoomSpeed
     * @returns {number|undefined} Units along the view, negative forward (the user's frame); undefined: the orbit's
     */
    function wheelStep(notches, speed = 1) {
        const cam = app.userCamera;
        if (!cam) return undefined;
        const keep = WHEEL_KEEP ** (Math.abs(notches) * speed);
        let d = groundAhead()?.distance;
        if (!(d > 0)) {
            const near = groundNear(cam);
            if (near < Infinity) d = near;
        }
        if (d > 0) {
            const floor = groundMetre() * GROUND_FLOOR_M;
            if (notches < 0) return -Math.max(0, d - Math.max(floor, d * keep));
            return Math.max(0, Math.max(d, floor) / keep - d);
        }
        if (!onGlobe()) return undefined;
        const k = globe.growth();
        centre.set(0, 0, 0).applyMatrix4(globe.matrix(toUserFrame));
        const height = cam.position.distanceTo(centre) - k;
        const floor = (k * HEIGHT_FLOOR_KM) / EARTH_RADIUS_KM;
        if (notches < 0) return -Math.max(0, height - Math.max(floor, height * keep));
        return Math.max(0, Math.max(height, floor) / keep - height);
    }

    /**
     * The drawn ground ahead (Kaveh 2026-11-26: the seabed too, from above it or beneath it): where the user's camera's
     * view meets it in the middle of the screen (CameraGround.groundAlong), both projections. The user's frame.
     * @returns {{point: THREE.Vector3, lon: number, lat: number, distance: number}|null} null when the view meets none
     */
    function groundAhead() {
        const cam = app.userCamera;
        const ground = cam ? drawnGround(app) : null;
        if (!ground) return null;
        const k = ground.plane ? 1 : globe.growth();
        aheadFrom.copy(cam.position);
        aheadDir.set(0, 0, -1).applyQuaternion(cam.quaternion);
        if (!ground.plane) {
            globe.matrix(toUserFrame);
            toGlobeFrame.copy(toUserFrame).invert();
            aheadFrom.applyMatrix4(toGlobeFrame);
            aheadDir.applyQuaternion(globe.rotation(aheadTurn).invert());
        }
        // From half the nearest ground round it (no crossing nearer), a hair under the floor at the least
        const near = nearestGround(ground, aheadFrom);
        const floor = (groundMetre() / k) * GROUND_FLOOR_M;
        const from = Math.max(floor / 8, near < Infinity ? near / 2 : 0) || 1e-12;
        const t = groundAlong(ground, aheadFrom, aheadDir, from, aheadFrom.length() + (ground.plane ? 8 : 4));
        if (t === null) return null;
        const point = aheadFrom.clone().addScaledVector(aheadDir, t);
        const { lon, lat } = placeOf(ground, point.x, point.y, point.z);
        if (!ground.plane) point.applyMatrix4(toUserFrame);
        return { point, lon, lat, distance: t * k };
    }

    /**
     * + and − on the globe (Kaveh 2026-11-23, "Zoom like the wheel"; 2026-11-26, "Camera goes on"): held, the user's
     * camera closes in on the drawn ground in the middle of the screen, the seabed too (groundAhead, the orbit's target
     * set there) at the plane's + and − pace (ZOOM_RATE: its distance × 0.97 a sixtieth of a second, whatever the
     * screen's rate), never nearer than GROUND_FLOOR_M to it; − back, no farther than the whole globe as the
     * Projection switch shows it (FRONT_DISTANCE from its centre). A view meeting no ground moves along by its height
     * over sea level, never below HEIGHT_FLOOR_KM, as before; an orthographic camera's zoom at the same pace. Never
     * the box or the clipping; not while a camera flight runs.
     * @param {Object} keys - Held keys (ViewportManager.keys)
     * @param {number} [now] - performance.now()
     * @returns {boolean} Whether the camera moved
     */
    function keyZoom(keys, now = performance.now()) {
        const zoomIn = !!(keys['+'] || keys['='] || keys.NumpadAdd);
        const zoomOut = !!(keys['-'] || keys['_'] || keys.NumpadSubtract);
        const cam = app.userCamera;
        const controls = app.controls;
        if (!onGlobe() || zoomIn === zoomOut || !cam || !controls || controls.enabled === false) {
            keyZoomAt = null;
            return false;
        }
        const dt = keyZoomAt === null ? 1 / 60 : clamp((now - keyZoomAt) / 1000, 0, 0.1);
        keyZoomAt = now;
        const keep = Math.exp(-ZOOM_RATE * dt);
        const k = globe.growth();
        const floor = groundMetre() * GROUND_FLOOR_M;
        if (cam.isOrthographicCamera) {
            // Its frustum's height on the ground: no wider than the Front pose shows the globe, no narrower than the
            // floor (a camera already past either left there)
            const tall = cam.top - cam.bottom;
            const widest = (FRONT_SIZE * tall) / (2 * k);
            const narrowest = tall / floor;
            const zoom = zoomIn
                ? Math.min(cam.zoom / keep, Math.max(cam.zoom, narrowest))
                : Math.max(cam.zoom * keep, Math.min(cam.zoom, widest));
            if (!(Math.abs(zoom - cam.zoom) > 1e-12)) return false;
            cam.zoom = zoom;
            cam.updateProjectionMatrix();
            globe.cameraMoved();
            return true;
        }
        const ground = groundAhead();
        centre.set(0, 0, 0).applyMatrix4(globe.matrix(toUserFrame));
        forward.set(0, 0, -1).applyQuaternion(cam.quaternion);
        // Units along the view, positive forward
        let step;
        if (ground) {
            // Never past the ground ahead, under sea level too (down to a seabed drawn below the unit sphere)
            const d = ground.distance;
            step = zoomIn ? Math.max(0, d - Math.max(floor, d * keep)) : d - d / keep;
        } else {
            // Beneath the drawn ground looking away from it (a finer tile came over the camera): + stays
            if (zoomIn && beneathGround(cam)) return false;
            const height = cam.position.distanceTo(centre) - k;
            const low = (k * HEIGHT_FLOOR_KM) / EARTH_RADIUS_KM;
            step = zoomIn ? Math.max(0, height - Math.max(low, height * keep)) : height - Math.max(height, low) / keep;
            if (zoomIn) step = Math.min(step, roomAhead(cam.position, forward, centre, k + low));
        }
        if (!zoomIn) step = -Math.min(-step, roomBehind(cam.position, forward, centre, FRONT_DISTANCE * k));
        if (!(Math.abs(step) > 1e-12)) return false;
        cam.position.addScaledVector(forward, step);
        if (ground) controls.target.copy(ground.point);
        else controls.target.addScaledVector(forward, step);
        controls.syncFromCamera?.();
        globe.cameraMoved();
        return true;
    }

    /** @returns {boolean} Whether the user's camera still stands where the plane's + left it (backOut) */
    function standsAsLeft(cam) {
        if (!backOut) return false;
        const scale = Math.max(1, cam.position.length());
        return (
            cam.position.distanceTo(backOut.position) <= 1e-12 * scale &&
            1 - Math.abs(cam.quaternion.dot(backOut.quaternion)) <= 1e-12
        );
    }

    /**
     * + and − past the plane's smallest view (Kaveh 2026-11-26, "Camera goes on": "when the '+' key zoom level is at
     * max, keep zooming on a linearly interpolated version of the area"): held at that view (MIN_VIEWPORT_CELLS a
     * side), + moves the user's camera on towards the drawn ground in the middle of the screen at the view's own pace
     * (ZOOM_RATE), as the globe's +: slower as it nears, never nearer than GROUND_FLOOR_M (past the finest tiles the
     * terrain's mesh draws the last level's samples linearly between them); the orbit's target set there. − then takes
     * it back out the way it came, the target given back at the end, before the view grows again; a camera moved since
     * (the wheel, a drag, a flight) is where − starts the view's own zoom.
     * @param {Object} keys - Held keys (ViewportManager.keys)
     * @param {number} [now] - performance.now()
     * @returns {boolean} Whether it took the zoom keys this frame (the view's zoom then left alone)
     */
    function planeKeyZoom(keys = {}, now = performance.now()) {
        const zoomIn = !!(keys['+'] || keys['='] || keys.NumpadAdd);
        const zoomOut = !!(keys['-'] || keys['_'] || keys.NumpadSubtract);
        const cam = app.userCamera;
        const controls = app.controls;
        const vm = app.viewportManager;
        if (cam && backOut && !standsAsLeft(cam)) backOut = null;
        const takes =
            !onGlobe() &&
            zoomIn !== zoomOut &&
            !!cam?.isPerspectiveCamera &&
            !!controls &&
            controls.enabled !== false &&
            (zoomIn ? !!vm?.atZoomMax?.() : !!backOut);
        if (!takes) {
            planeZoomAt = null;
            return false;
        }
        const dt = planeZoomAt === null ? 1 / 60 : clamp((now - planeZoomAt) / 1000, 0, 0.1);
        planeZoomAt = now;
        const keep = Math.exp(-ZOOM_RATE * dt);
        forward.set(0, 0, -1).applyQuaternion(cam.quaternion);
        let step;
        if (zoomIn) {
            const ground = groundAhead();
            if (!ground) return true;
            const d = ground.distance;
            step = Math.max(0, d - Math.max(groundMetre() * GROUND_FLOOR_M, d * keep));
            if (!(step > 1e-15)) return true;
            backOut ??= {
                left: 0,
                target: controls.target.clone(),
                position: new THREE.Vector3(),
                quaternion: new THREE.Quaternion(),
            };
            backOut.left += step;
            cam.position.addScaledVector(forward, step);
            controls.target.copy(ground.point);
        } else {
            // Back at the pace it came: the distance to the ground it closed in on grown by 1 / keep
            const d = cam.position.distanceTo(controls.target);
            step = Math.min(backOut.left, Math.max(d / keep - d, backOut.left * (1 - keep)));
            backOut.left -= step;
            cam.position.addScaledVector(forward, -step);
            if (backOut.left <= 1e-12 * Math.max(1, cam.position.length())) {
                controls.target.copy(backOut.target);
                backOut = null;
            }
        }
        controls.syncFromCamera?.();
        if (backOut) {
            backOut.position.copy(cam.position);
            backOut.quaternion.copy(cam.quaternion);
        }
        app.requestRender?.(2);
        return true;
    }

    /**
     * The share of their pace the arrows keep on the globe (Kaveh 2026-11-23: the arrows slow as one zooms in, the
     * ground crossing the screen as fast at every height): the camera's distance to the ground ahead (else its height
     * above sea level) over the Front pose's height, at most 1
     * @returns {number}
     */
    function turnScale() {
        const cam = app.userCamera;
        if (!onGlobe() || !cam) return 1;
        const k = globe.growth();
        const front = (FRONT_DISTANCE - 1) * k;
        if (cam.isOrthographicCamera) {
            return clamp((cam.top - cam.bottom) / cam.zoom / (2 * front * Math.tan(Math.PI / 6)), 1e-6, 1);
        }
        const ground = groundAhead();
        centre.set(0, 0, 0).applyMatrix4(globe.matrix(toUserFrame));
        const h = ground ? ground.distance : cam.position.distanceTo(centre) - k;
        return clamp(h / front, 1e-6, 1);
    }

    /**
     * The pose that frames an area around the globe's centre (Kaveh 2026-11-23, "Frame it, globe stays whole": a
     * switch from the plane, Go to layer): the camera on the Z axis straight above it, north up, as near as shows the
     * area edge to edge (its height, or its width at the centre's latitude, whichever needs more); the Front pose (the
     * whole globe) where that would not be nearer, or the area reaches past the horizon from there, and for a globe
     * grown from a state saved before.
     * @param {{width: number, height: number}} [area] - Degrees of longitude and latitude (default: the globe's framed)
     * @returns {{position: THREE.Vector3, target: THREE.Vector3, up: THREE.Vector3}} The user's frame
     */
    function framePose(area = globe?.framed) {
        const cam = app.userCamera;
        const up = new THREE.Vector3(0, 1, 0);
        const whole = { position: new THREE.Vector3(0, 0, FRONT_DISTANCE), target: new THREE.Vector3(), up };
        if (!globe || !area || !cam?.isPerspectiveCamera || globe.growth() !== 1) return whole;
        const tanV = Math.tan((cam.fov * Math.PI) / 360) / (cam.zoom || 1);
        const tanH = tanV * (cam.aspect || 1);
        const halfV = Math.min(Math.PI / 2, (area.height / 2) * DEG);
        const halfH = Math.min(Math.PI / 2, (area.width / 2) * DEG * Math.cos(globe.centre().lat * DEG));
        // A point that far from the middle lies at the view's edge from this distance to the globe's centre (radii)
        const fit = (a, t) => Math.cos(a) + Math.sin(a) / t;
        const d = Math.max(fit(halfV, tanV), fit(halfH, tanH), 1 + FRAME_FLOOR_KM / EARTH_RADIUS_KM);
        if (!(d < FRONT_DISTANCE) || Math.acos(1 / d) < Math.max(halfV, halfH)) return whole;
        return { position: new THREE.Vector3(0, 0, d), target: new THREE.Vector3(0, 0, 1), up };
    }

    /**
     * What the globe shows in the middle of the screen (Kaveh 2026-11-23, "Frame it, globe stays whole": back on
     * Planar, the plane shows it): a box around the ground ahead as high and wide as the view there (framePose's rule
     * turned round, the camera taken straight above it at its distance); the whole globe once the view takes in more
     * than its face.
     * @returns {{west: number, east: number, south: number, north: number}|null} Degrees, west past east across 180°;
     *   null off the globe, or where the view misses it
     */
    function middleArea() {
        const cam = app.userCamera;
        if (!onGlobe() || !cam) return null;
        const ground = groundAhead();
        if (!ground) return null;
        const k = globe.growth();
        const whole = { west: -180, east: 180, south: -90, north: 90 };
        let halfV;
        let halfH;
        if (cam.isPerspectiveCamera) {
            const d = 1 + ground.distance / k;
            const half = (t) => {
                const s = d * Math.sin(Math.atan(t));
                return s < 1 ? Math.asin(s) - Math.atan(t) : null;
            };
            const tanV = Math.tan((cam.fov * Math.PI) / 360) / (cam.zoom || 1);
            halfV = half(tanV);
            halfH = half(tanV * (cam.aspect || 1));
        } else {
            const half = (extent) => (extent < 1 ? Math.asin(extent) : null);
            halfV = half((cam.top - cam.bottom) / (2 * cam.zoom * k));
            halfH = half((cam.right - cam.left) / (2 * cam.zoom * k));
        }
        if (halfV === null || halfH === null || halfV >= 60 * DEG) return whole;
        const halfLat = halfV / DEG;
        const halfLon = Math.min(180, halfH / DEG / Math.max(0.01, Math.cos(ground.lat * DEG)));
        const south = Math.max(-90, ground.lat - halfLat);
        const north = Math.min(90, ground.lat + halfLat);
        if (halfLon >= 180 || ground.lat - halfLat < -90 || ground.lat + halfLat > 90) {
            return { west: -180, east: 180, south, north };
        }
        const west = wrapLon(ground.lon - halfLon);
        const east = wrapLon(ground.lon + halfLon);
        return { west, east: east === -180 ? 180 : east, south, north };
    }

    return {
        sync,
        /**
         * An orbit's moves are followed at once (pointer and wheel move it between frames); its wheel on the globe
         * steps by the distance to the ground ahead (Kaveh 2026-11-26, "By ground distance"), its near plane set by
         * sync; sync binds the app's own too
         */
        bindControls: bind,
        /** @returns {number} How many times the globe is grown (1 on the plane) */
        growth: () => (onGlobe() ? globe.growth() : 1),
        /** A point of the globe's frame in the user's (in place); as it is on the plane */
        toUser: (v) => (onGlobe() ? v.applyMatrix4(globe.matrix(W)) : v),
        /** A point of the user's frame in the globe's (in place); as it is on the plane */
        toGlobe: (v) => (onGlobe() ? v.applyMatrix4(inverse.copy(globe.matrix(W)).invert()) : v),
        keyZoom,
        planeKeyZoom,
        turnScale,
        framePose,
        middleArea,
        groundAhead,
        /** @returns {number} The nearest drawn ground to the user's camera, its frame (Infinity: none drawn near) */
        groundNear: () => (app.userCamera ? groundNear(app.userCamera) : Infinity),
        wheelStep,
    };
}
