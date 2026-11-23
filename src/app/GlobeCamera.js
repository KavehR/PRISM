/**
 * GlobeCamera.js - The camera the globe is drawn with (Kaveh 2026-11-15, "V: a render camera"). On the globe the keys
 * turn and grow the globe under the user's camera (GlobeViewport.matrix, W: the globe's frame → the user's) while the
 * globe's layers keep the globe's own frame (the unit sphere at the origin, as lonLatToSphere places them): each frame
 * the camera they are drawn and picked with is the user's camera carried into the globe's frame, W⁻¹ × the user's
 * camera, rigid, its near and far planes and its orthographic frustum divided by the growth k. To the layers it is a
 * camera that turns and closes in, as the arrows and + moved the camera before. What stays in the user's frame (the
 * grid, a reference; the orbit target's marker) hangs under app.userRoot, W⁻¹ there. On the plane the camera drawn
 * with is the user's own, handed to the layers that choose by it when it moves (the terrain's quadtree laid flat:
 * setPlaneView, Kaveh 2026-11-20, phase 5).
 *
 * app.userCamera: the camera the user moves (the orbit's, CameraMotion's, the one files keep); app.camera: the camera
 * the scene is drawn and picked with (the user's on the plane, its twin on the globe).
 *
 * @license MIT
 */
import * as THREE from 'three';
import { groundAtMiddle, visibleBox } from './GlobeVisible.js';
import { EARTH_RADIUS_KM } from '../utils/CoordinateTransforms.js';

// A wheel notch on the globe (Kaveh 2026-11-18, "Step by height"): the camera's height above sea level kept by a
// notch in (divided by it out), never below WHEEL_FLOOR_KM
const WHEEL_KEEP = 0.8;
const WHEEL_FLOOR_KM = 1;

/**
 * @param {Object} app - userCamera, userRoot (SceneFactory), viewportManager.globe, currentProjection; layers and
 *   lassoTool when the page has them
 * @returns {{sync: Function, bindControls: Function, toUser: Function, toGlobe: Function, growth: Function}}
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

    /** An orbit's moves followed at once (pointer and wheel move it between frames); its wheel on the globe by height */
    function bind(controls) {
        if (!controls || bound.has(controls)) return;
        bound.add(controls);
        controls.addEventListener?.('change', sync);
        controls.wheelDistance = (notches) => (onGlobe() ? wheelStep(notches, controls.zoomSpeed) : undefined);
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
        // places the patch once. Kept while the camera is under sea level or sees none of the globe
        const seen = visibleBox(twin);
        // With the camera's height above sea level (globe radii; none for an orthographic camera): the levels farther
        // out (Kaveh 2026-11-18, "5, 4 and 3"); and a screen pixel's size on the ground under it (radians of arc):
        // the crisp level ("ideally crisped")
        if (seen) {
            // The view's height on the ground under the camera (its frustum there), over the canvas's pixel rows
            const rows = app.renderer?.domElement?.height || 0;
            seen.height = twin.isPerspectiveCamera ? twin.position.length() - 1 : null;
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
            // centre")
            seen.centre = groundAtMiddle(twin);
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
        app.layers.setPlaneView({ camera, rows });
    }

    /**
     * How far a wheel moves the user's camera on the globe (Kaveh 2026-11-18, "Step by height"): along its view by a
     * fifth of its height above sea level a notch in (WHEEL_KEEP), as much more a notch out, never below
     * WHEEL_FLOOR_KM; the user's frame, where the globe is k times its radius.
     * @param {number} notches - Negative: in
     * @param {number} [speed] - The orbit's zoomSpeed
     * @returns {number} Units along the view, negative forward
     */
    function wheelStep(notches, speed = 1) {
        const k = globe.growth();
        centre.set(0, 0, 0).applyMatrix4(globe.matrix(toUserFrame));
        const height = app.userCamera.position.distanceTo(centre) - k;
        const floor = (k * WHEEL_FLOOR_KM) / EARTH_RADIUS_KM;
        const steps = Math.abs(notches) * speed;
        if (notches < 0) return -Math.max(0, height - Math.max(floor, height * WHEEL_KEEP ** steps));
        return Math.max(0, Math.max(height, floor) / WHEEL_KEEP ** steps - height);
    }

    return {
        sync,
        /**
         * An orbit's moves are followed at once (pointer and wheel move it between frames); its wheel on the globe
         * steps by the camera's height (Kaveh 2026-11-18, "Step by height"); sync binds the app's own too
         */
        bindControls: bind,
        /** @returns {number} How many times the globe is grown (1 on the plane) */
        growth: () => (onGlobe() ? globe.growth() : 1),
        /** A point of the globe's frame in the user's (in place); as it is on the plane */
        toUser: (v) => (onGlobe() ? v.applyMatrix4(globe.matrix(W)) : v),
        /** A point of the user's frame in the globe's (in place); as it is on the plane */
        toGlobe: (v) => (onGlobe() ? v.applyMatrix4(inverse.copy(globe.matrix(W)).invert()) : v),
    };
}
