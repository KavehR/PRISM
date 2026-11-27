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
 * distance to the drawn ground, the seabed too, down to a metre of it ("By ground distance"); + past the plane's
 * smallest view moves the camera on as the globe's + does, − back the way it came (planeKeyZoom, "Camera goes on"). The
 * ground: CameraGround.js.
 *
 * The wheel by what the pointer is over (Kaveh 2026-11-27: wheelAt): over the plane's map its data viewport zooms about
 * the place under the pointer first, the camera going on past its smallest view; over the globe, or with Shift, the
 * camera alone towards the place under the pointer; over nothing, the camera alone along the line from the data
 * viewport's centre.
 *
 * app.userCamera: the camera the user moves (the orbit's, CameraMotion's, the one files keep); app.camera: the camera
 * the scene is drawn and picked with (the user's on the plane, its twin on the globe).
 *
 * @license MIT
 */
import * as THREE from 'three';
import {
    drawnGround,
    globeGroundRadius,
    groundAlong,
    heightOver,
    lowestRadius,
    METRES_PER_DEGREE,
    nearestGround,
    placeOf,
    planeGroundY,
} from './CameraGround.js';
import { groundAtMiddle, visibleBox } from './GlobeVisible.js';
import { ZOOM_RATE } from './ViewportManager.js';
import { grownRadius } from '../layers/grownGlobe.js';
import { EARTH_RADIUS_KM, GLOBE_R, lonLatToSphere } from '../utils/CoordinateTransforms.js';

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
 *   keyZoom: Function, turnScale: Function, viewDegrees: Function, framePose: Function, middleArea: Function}}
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
    const viewDir = new THREE.Vector3();
    const viewCentre = new THREE.Vector3();
    const pointerRay = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    const pointerFrom = new THREE.Vector3();
    const pointerDir = new THREE.Vector3();
    const wheelDir = new THREE.Vector3();
    const wheelCentre = new THREE.Vector3();
    const seaSphere = new THREE.Sphere();
    const seaHit = new THREE.Vector3();
    // + or − held on the globe: the time of the frame before (null: neither held)
    let keyZoomAt = null;
    // + or − held past the plane's smallest view: the time of the frame before; the way back + or the wheel made past
    // it (the distance still to go, the orbit's target from the camera before it, the camera's pose after its last
    // step: another move forgets it)
    let planeZoomAt = null;
    let backOut = null;
    // The wheel past the plane's widest view (Kaveh 2026-11-27): the way back it made (the distance, the camera's pose
    // after its last step)
    let awayLeg = null;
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
        controls.wheelAt = (notches, event) => wheelAt(notches, event, controls.zoomSpeed);
        controls.panAt = panAt;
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

    /** @returns {boolean} Whether the user's camera still stands where a leg left it (backOut, awayLeg) */
    function standsAsLeft(cam, leg = backOut) {
        if (!leg) return false;
        const scale = Math.max(1, cam.position.length());
        return (
            cam.position.distanceTo(leg.position) <= 1e-12 * scale &&
            1 - Math.abs(cam.quaternion.dot(leg.quaternion)) <= 1e-12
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
            backOut ??= newLeg(controls);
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
                endLeg(backOut, cam, controls);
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
     * A leg of the camera past the plane's view: the distance it went, where it began, the orbit's target then (and from
     * the camera), the camera's pose after its last step
     */
    function newLeg(controls) {
        const start = app.userCamera.position.clone();
        return {
            left: 0,
            start,
            target: controls.target.clone(),
            offset: controls.target.clone().sub(start),
            position: new THREE.Vector3(),
            quaternion: new THREE.Quaternion(),
        };
    }

    /**
     * A leg taken back to its end: the orbit's target given back, exactly where the camera is back where the leg
     * began (+ and − retrace their own line), else as far from the camera as it was (the wheel came back along other
     * rays: the view turns not)
     */
    function endLeg(leg, cam, controls) {
        if (cam.position.distanceTo(leg.start) <= 1e-9 * Math.max(1, leg.start.length())) {
            cam.position.copy(leg.start);
            controls.target.copy(leg.target);
        } else controls.target.copy(cam.position).add(leg.offset);
    }

    /** A leg's camera pose after its last step: another move forgets the leg (standsAsLeft) */
    function leftAt(leg, cam) {
        leg.position.copy(cam.position);
        leg.quaternion.copy(cam.quaternion);
    }

    /**
     * How far along a ray (its frame: the globe's on the globe) sea level is: the plane's Y 0 inside its data viewport,
     * the globe's terrain sea level as grown
     * @returns {number|null} null where it meets none
     */
    function seaAlong(from, dir, k) {
        if (onGlobe()) {
            seaSphere.center.set(0, 0, 0);
            seaSphere.radius = grownRadius(GLOBE_R.dem, k);
            const hit = pointerRay.ray.set(from, dir).intersectSphere(seaSphere, seaHit);
            return hit ? seaHit.distanceTo(from) : null;
        }
        if (!(Math.abs(dir.y) > 1e-12)) return null;
        const t = -from.y / dir.y;
        const view = app.viewportManager?.getSubRectDims?.();
        if (!(t > 0) || !view) return null;
        const x = from.x + t * dir.x;
        const z = from.z + t * dir.z;
        return Math.abs(x) <= view.scaleX / 2 && Math.abs(z) <= view.scaleZ / 2 ? t : null;
    }

    /** @returns {{lon: number, lat: number}|null} A sea-level point's place (seaAlong's frame) */
    function seaPlace(p) {
        if (onGlobe()) {
            return { lon: Math.atan2(p.x, p.z) / DEG, lat: Math.asin(clamp(p.y / p.length(), -1, 1)) / DEG };
        }
        const view = app.viewportManager?.getSubRectDims?.();
        if (!view) return null;
        const s = view.scaleX / view.lonRange;
        return { lon: (view.lonMin + view.lonMax) / 2 + p.x / s, lat: (view.latMin + view.latMax) / 2 - p.z / s };
    }

    /**
     * The ground under a point of the screen (Kaveh 2026-11-27, the wheel by what the pointer is over): where the user's
     * camera's ray through it meets the drawn ground (CameraGround.groundAlong; the seabed too), else sea level (the
     * plane's inside its data viewport, the globe's sphere). The user's frame.
     * @param {number} x - Client pixels
     * @param {number} y - Client pixels
     * @returns {{point: THREE.Vector3, local: THREE.Vector3, lon: number, lat: number, distance: number}|null} null
     *   over nothing (off the view, past the plane's map, off the globe); `local` the point in its own frame (the globe's
     *   on the globe)
     */
    function groundAt(x, y) {
        const cam = app.userCamera;
        const rect = app.renderer?.domElement?.getBoundingClientRect?.();
        if (!cam || !rect || !(rect.width > 0 && rect.height > 0)) return null;
        pointerNdc.set(((x - rect.left) / rect.width) * 2 - 1, 1 - ((y - rect.top) / rect.height) * 2);
        if (!(Math.abs(pointerNdc.x) <= 1 && Math.abs(pointerNdc.y) <= 1)) return null;
        cam.updateMatrixWorld();
        pointerRay.setFromCamera(pointerNdc, cam);
        const from = pointerFrom.copy(pointerRay.ray.origin);
        const dir = pointerDir.copy(pointerRay.ray.direction);
        const turned = onGlobe();
        const k = turned ? globe.growth() : 1;
        if (turned) {
            globe.matrix(toUserFrame);
            toGlobeFrame.copy(toUserFrame).invert();
            from.applyMatrix4(toGlobeFrame);
            dir.applyQuaternion(globe.rotation(aheadTurn).invert());
        }
        const ground = drawnGround(app);
        let t = null;
        if (ground) {
            // From half the nearest ground round the camera (no crossing nearer), a hair under the floor at the least
            const near = nearestGround(ground, from);
            const floor = (groundMetre() / k) * GROUND_FLOOR_M;
            const start = Math.max(floor / 8, near < Infinity ? near / 2 : 0) || 1e-12;
            t = groundAlong(ground, from, dir, start, from.length() + (ground.plane ? 8 : 4));
        }
        const onGround = t !== null;
        if (!onGround) t = seaAlong(from, dir, k);
        if (t === null) return null;
        const point = from.clone().addScaledVector(dir, t);
        const place = onGround ? placeOf(ground, point.x, point.y, point.z) : seaPlace(point);
        if (!place) return null;
        const local = point.clone();
        if (turned) point.applyMatrix4(toUserFrame);
        return { point, local, lon: place.lon, lat: place.lat, distance: t * k };
    }

    /**
     * The place under a point of the screen on the surface a pan drags (the plane's level `y`, the globe's sphere of
     * radius `r` in its frame), the data as it is drawn now
     * @returns {{lon: number, lat: number}|null} null where the pointer's ray misses it
     */
    function placeOnSurface(x, y, surface) {
        const cam = app.userCamera;
        const rect = app.renderer?.domElement?.getBoundingClientRect?.();
        if (!cam || !rect || !(rect.width > 0 && rect.height > 0)) return null;
        pointerNdc.set(((x - rect.left) / rect.width) * 2 - 1, 1 - ((y - rect.top) / rect.height) * 2);
        cam.updateMatrixWorld();
        pointerRay.setFromCamera(pointerNdc, cam);
        const from = pointerFrom.copy(pointerRay.ray.origin);
        const dir = pointerDir.copy(pointerRay.ray.direction);
        if (surface.globe) {
            globe.matrix(toUserFrame);
            toGlobeFrame.copy(toUserFrame).invert();
            from.applyMatrix4(toGlobeFrame);
            dir.applyQuaternion(globe.rotation(aheadTurn).invert());
            seaSphere.center.set(0, 0, 0);
            seaSphere.radius = surface.r;
            if (!pointerRay.ray.set(from, dir).intersectSphere(seaSphere, seaHit)) return null;
            return {
                lon: Math.atan2(seaHit.x, seaHit.z) / DEG,
                lat: Math.asin(clamp(seaHit.y / seaHit.length(), -1, 1)) / DEG,
            };
        }
        if (!(Math.abs(dir.y) > 1e-12)) return null;
        const t = (surface.y - from.y) / dir.y;
        const view = app.viewportManager?.getSubRectDims?.();
        if (!(t > 0) || !view?.scaleX) return null;
        const s = view.scaleX / view.lonRange;
        return {
            lon: (view.lonMin + view.lonMax) / 2 + (from.x + t * dir.x) / s,
            lat: (view.latMin + view.latMax) / 2 - (from.z + t * dir.z) / s,
        };
    }

    /**
     * A pan drag by what the pointer is over (Kaveh 2026-11-27: "when panning with right mouse button hovering
     * something, we should have the same behavior than for the mouse wheel ! In such case, you pan the data of the
     * hovered data viewport. If right-click is pressed while hovering nothing, then the simple camera pan occur, but the
     * data stays at the same position on the grid"): pressed over the data, its data viewport follows the pointer, the
     * place grabbed staying under it along the surface it was grabbed on (the plane: its view's centre, as near as the
     * world allows, the planar clipping following as the arrows leave it; the globe: turned, its heading kept, a few
     * steps a move as its places do not shift alike), the camera still; pressed over nothing, the orbit pans the camera
     * @param {{clientX: number, clientY: number}} event - The press
     * @returns {{move: Function, end: Function}|null} null over nothing
     */
    function panAt(event) {
        const grabbed = groundAt(event.clientX, event.clientY);
        if (!grabbed) return null;
        const vm = app.viewportManager;
        const onSphere = onGlobe();
        const surface = onSphere ? { globe: true, r: grabbed.local.length() } : { globe: false, y: grabbed.local.y };
        const want = { lon: grabbed.lon, lat: grabbed.lat };
        let moved = false;
        return {
            move(e) {
                // The plane: one step lands it (its view is linear); the globe: a few, each nearer
                for (let i = 0; i < (onSphere ? 3 : 1); i++) {
                    const now = placeOnSurface(e.clientX, e.clientY, surface);
                    if (!now) return;
                    let dLon = want.lon - now.lon;
                    if (onSphere) dLon = wrapLon(dLon);
                    const dLat = want.lat - now.lat;
                    if (!(Math.abs(dLon) > 1e-12 || Math.abs(dLat) > 1e-12)) break;
                    if (onSphere) {
                        const c = globe.centre();
                        const turn = globe.moveTo(c.lon + dLon, clamp(c.lat + dLat, -90, 90));
                        if (turn?.boxChanged) app.clippingManager?.setGlobeClippingToViewport(globe.box());
                    } else {
                        const c = vm.getStableGeoCenter();
                        vm.setCentre(c.lon + dLon, c.lat + dLat);
                        app.clippingManager?.setPlanarClippingToViewport?.();
                    }
                    moved = true;
                }
                if (onSphere) sync();
                app.requestRender?.(2);
            },
            end() {
                // The terrain asked for its tiles at once, as when the arrows are let go
                if (moved && !onSphere) vm.onResetDEMThrottle?.();
                app.requestRender?.(2);
            },
        };
    }

    /**
     * The wheel by what the pointer is over (Kaveh 2026-11-27: "If the mouse pointer is over the data viewport mesh,
     * the mouse wheel should zoom in or out the loaded data levels until the maximum and only then, start to zoom the
     * mesh itself with the camera. When the mouse pointer is hovering nothing in the scene, then we should only zoom out
     * with the camera away from the center of the data viewport's mesh"; his choices "Towards the pointer", "Camera
     * towards the centre", on the globe "Camera towards the pointer", "Shift + wheel: camera only"). Over the plane's
     * map its data viewport zooms about the place under the pointer (ViewportManager.zoomAt: the place stays under
     * it), finer levels loading, the planar clipping following as + and − leave it, down to its smallest view; past it
     * the camera goes on towards that place (a leg the wheel out, as −, takes back first), past the world's view it
     * backs away (a leg the wheel in takes back first). Over the globe, or with Shift, the camera alone towards the
     * place under the pointer or away (cameraAlong). Over nothing, the camera alone along the line from the data
     * viewport's centre (cameraFromCentre). The terrain's quadtree chooses its levels from the camera as always: finer
     * as it nears, coarser as it goes.
     * @param {number} notches - Negative: in
     * @param {{clientX: number, clientY: number, shiftKey?: boolean}} event - The wheel's
     * @param {number} [speed] - The orbit's zoomSpeed
     * @returns {boolean} Whether it moved the camera or the view (false: the orbit's own move, an orthographic camera's
     *   zoom)
     */
    function wheelAt(notches, event, speed = 1) {
        const cam = app.userCamera;
        const controls = app.controls;
        if (!cam || !controls || !event || !(Math.abs(notches) > 0)) return false;
        const keep = WHEEL_KEEP ** (Math.abs(notches) * speed);
        const under = groundAt(event.clientX, event.clientY);
        const vm = app.viewportManager;
        const ortho = !!cam.isOrthographicCamera;
        if (backOut && !standsAsLeft(cam)) backOut = null;
        if (awayLeg && !standsAsLeft(cam, awayLeg)) awayLeg = null;
        if (under && !onGlobe() && !event.shiftKey && vm?.zoomAt) {
            const zoomIn = notches < 0;
            // A leg of the camera past the view's ends taken back first
            if (!ortho && (zoomIn ? awayLeg : backOut)) return cameraAlong(under, notches, keep, true);
            if (zoomIn ? !vm.atZoomMax() : !vm.atZoomMin()) {
                vm.zoomAt(under.lon, under.lat, zoomIn ? keep : 1 / keep);
                app.clippingManager?.setPlanarClippingToViewport?.();
                app.requestRender?.(2);
                return true;
            }
            return ortho ? false : cameraAlong(under, notches, keep, false);
        }
        if (ortho) return false;
        return under ? cameraAlong(under, notches, keep, null) : cameraFromCentre(notches, keep);
    }

    /**
     * The user's camera towards the ground under the pointer (in) or away from it (out), camera and target together
     * along the pointer's ray (the place stays under the pointer, the view turns not): a fifth of the distance a notch
     * in (WHEEL_KEEP), as much out, never nearer than GROUND_FLOOR_M; out on the globe no farther than the whole globe
     * (FRONT_DISTANCE). On the plane past its view's ends a leg: `leg` true takes one back (backOut out, awayLeg in), no
     * farther than it went, the orbit's target from the camera given back at its end; false makes one (backOut in,
     * awayLeg out); null: none (the globe, Shift)
     * @returns {boolean} true (the wheel taken)
     */
    function cameraAlong(under, notches, keep, leg) {
        const cam = app.userCamera;
        const controls = app.controls;
        const zoomIn = notches < 0;
        const d = under.distance;
        const floor = groundMetre() * GROUND_FLOOR_M;
        // Towards the place (positive) or away from it (negative)
        let step = zoomIn ? Math.max(0, d - Math.max(floor, d * keep)) : -(Math.max(d, floor) / keep - d);
        wheelDir.copy(under.point).sub(cam.position);
        const length = wheelDir.length();
        if (!(length > 0)) return true;
        wheelDir.divideScalar(length);
        const taken = leg === true ? (zoomIn ? awayLeg : backOut) : null;
        if (taken) {
            // No farther than it went; a remainder under a twentieth of the step taken with it (the ground under the
            // pointer refined meanwhile: no notch spent on a hair)
            const want = Math.abs(step);
            step = Math.sign(step) * (taken.left - want < 0.05 * want ? taken.left : want);
        }
        if (!zoomIn && onGlobe()) {
            centre.set(0, 0, 0).applyMatrix4(globe.matrix(toUserFrame));
            step = -Math.min(-step, roomBehind(cam.position, wheelDir, centre, FRONT_DISTANCE * globe.growth()));
        }
        if (!(Math.abs(step) > 1e-15)) return true;
        cam.position.addScaledVector(wheelDir, step);
        controls.target.addScaledVector(wheelDir, step);
        if (taken) {
            taken.left -= Math.abs(step);
            if (taken.left <= 1e-12 * Math.max(1, cam.position.length())) {
                if (taken === backOut) {
                    endLeg(backOut, cam, controls);
                    backOut = null;
                } else awayLeg = null;
            }
        } else if (leg === false) {
            const made = zoomIn ? (backOut ??= newLeg(controls)) : (awayLeg ??= newLeg(controls));
            made.left += Math.abs(step);
        }
        controls.syncFromCamera?.();
        if (leg !== null) {
            if (backOut) leftAt(backOut, cam);
            if (awayLeg) leftAt(awayLeg, cam);
        }
        app.requestRender?.(2);
        return true;
    }

    /** @returns {THREE.Vector3} The data viewport's centre on its drawn ground, else at sea level (the user's frame) */
    function viewportCentre(out) {
        const ground = drawnGround(app);
        if (onGlobe()) {
            const { lon, lat } = globe.centre();
            const drawn = ground ? globeGroundRadius(ground, lon, lat) : NaN;
            const r = Number.isFinite(drawn) ? drawn : grownRadius(GLOBE_R.dem, globe.growth());
            return out.set(...lonLatToSphere(lon, lat, r)).applyMatrix4(globe.matrix(toUserFrame));
        }
        const y = ground ? planeGroundY(ground, 0, 0) : NaN;
        return out.set(0, Number.isFinite(y) ? y : 0, 0);
    }

    /**
     * Over nothing (Kaveh 2026-11-27, "only zoom out with the camera away from the center of the data viewport's mesh";
     * in, his "Camera towards the centre"): the user's camera alone along the line from the data viewport's centre on
     * its ground, camera and target together (the view turns not), a fifth of its distance a notch towards it, never
     * nearer than GROUND_FLOOR_M, as much away; on the globe no farther than the whole globe; the data viewport as it is
     * @returns {boolean} true (the wheel taken)
     */
    function cameraFromCentre(notches, keep) {
        const cam = app.userCamera;
        const controls = app.controls;
        wheelDir.copy(viewportCentre(wheelCentre)).sub(cam.position);
        const d = wheelDir.length();
        if (!(d > 0)) return true;
        wheelDir.divideScalar(d);
        const floor = groundMetre() * GROUND_FLOOR_M;
        let step = notches < 0 ? Math.max(0, d - Math.max(floor, d * keep)) : -(Math.max(d, floor) / keep - d);
        if (step < 0 && onGlobe()) {
            centre.set(0, 0, 0).applyMatrix4(globe.matrix(toUserFrame));
            step = -Math.min(-step, roomBehind(cam.position, wheelDir, centre, FRONT_DISTANCE * globe.growth()));
        }
        if (!(Math.abs(step) > 1e-15)) return true;
        cam.position.addScaledVector(wheelDir, step);
        controls.target.addScaledVector(wheelDir, step);
        controls.syncFromCamera?.();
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
     * The ground the 3-D view's width shows at the middle of the screen (Kaveh 2026-11-27, the status bar's Position:
     * its step and the arrows' pace follow the zoom), in degrees: of the plane's map (its longitudes and latitudes
     * drawn alike), no wider than its data viewport (a camera seeing the whole map and the grid round it), of arc on
     * the globe, no more than a turn. From the user's camera's distance to the drawn ground ahead (groundAhead; none
     * drawn: the plane's sea level ahead, else the orbit's radius; the globe's height over sea level), its field of
     * view and the view's shape; an orthographic camera's frustum.
     * @returns {number} 0 when not known (no camera, no canvas)
     */
    function viewDegrees() {
        const cam = app.userCamera;
        const canvas = app.renderer?.domElement;
        const cols = canvas?.clientWidth || 0;
        const rows = canvas?.clientHeight || 0;
        if (!cam || !(cols > 0) || !(rows > 0)) return 0;
        // The view's width where it meets the ground in its middle (the user's frame)
        let wide;
        if (cam.isOrthographicCamera) wide = (cam.right - cam.left) / (cam.zoom || 1);
        else {
            let d = groundAhead()?.distance;
            if (!(d > 0) && onGlobe()) {
                const k = globe.growth();
                viewCentre.set(0, 0, 0).applyMatrix4(globe.matrix(toUserFrame));
                d = Math.max(cam.position.distanceTo(viewCentre) - k, (k * HEIGHT_FLOOR_KM) / EARTH_RADIUS_KM);
            } else if (!(d > 0)) {
                viewDir.set(0, 0, -1).applyQuaternion(cam.quaternion);
                const toSea = -cam.position.y / viewDir.y;
                const target = app.controls?.target;
                d = toSea > 0 ? toSea : target ? cam.position.distanceTo(target) : 0;
            }
            if (!(d > 0)) return 0;
            wide = (2 * d * Math.tan(((cam.fov || 50) * DEG) / 2) * (cols / rows)) / (cam.zoom || 1);
        }
        if (onGlobe()) return Math.min(wide / globe.growth() / DEG, 360);
        const view = app.viewportManager?.getSubRectDims?.();
        return view?.scaleX > 0 ? Math.min((wide * view.lonRange) / view.scaleX, view.lonRange) : 0;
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
        viewDegrees,
        framePose,
        middleArea,
        groundAhead,
        groundAt,
        panAt,
        /** @returns {number} The nearest drawn ground to the user's camera, its frame (Infinity: none drawn near) */
        groundNear: () => (app.userCamera ? groundNear(app.userCamera) : Infinity),
        wheelStep,
        wheelAt,
    };
}
