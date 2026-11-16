/**
 * GlobeCamera.js - The camera the globe is drawn with (Kaveh 2026-11-15, "V: a render camera"). On the globe the keys
 * turn and grow the globe under the user's camera (GlobeViewport.matrix, W: the globe's frame → the user's) while the
 * globe's layers keep the globe's own frame (the unit sphere at the origin, as lonLatToSphere places them): each frame
 * the camera they are drawn and picked with is the user's camera carried into the globe's frame, W⁻¹ × the user's
 * camera, rigid, its near and far planes and its orthographic frustum divided by the growth k. To the layers it is a
 * camera that turns and closes in, as the arrows and + moved the camera before. What stays in the user's frame (the
 * grid, a reference; the orbit target's marker) hangs under app.userRoot, W⁻¹ there. On the plane the camera drawn
 * with is the user's own.
 *
 * app.userCamera: the camera the user moves (the orbit's, CameraMotion's, the one files keep); app.camera: the camera
 * the scene is drawn and picked with (the user's on the plane, its twin on the globe).
 *
 * @license MIT
 */
import * as THREE from 'three';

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
    // The growth the layers were last given, whether the user's frame hangs turned; the box they were last given
    // (none since the globe was left: given again on the way back)
    let grownTo = 1;
    let rootTurned = false;
    let boxGiven = null;

    const onGlobe = () => app.currentProjection === 'spherical' && !!globe;

    /** The camera the scene is drawn and picked with; the lasso picks with it too */
    function use(camera) {
        if (app.camera === camera) return;
        app.camera = camera;
        if (app.lassoTool) app.lassoTool.camera = camera;
    }

    /**
     * The camera drawn with, from the user's camera and the globe's turn and growth now; the user's frame (W⁻¹ on the
     * globe); the layers' growth when it changed (their relief and lifts keep the plane's scale: decision 6). Every
     * frame after the input, and whenever the user's camera or the projection changes.
     */
    function sync() {
        const user = app.userCamera;
        if (!user) return;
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
            use(user);
            return;
        }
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
        // The data viewport's box to the layers that draw it alone (the terrain's patch), when it changed
        const box = globe.box();
        if (!boxGiven || ['west', 'east', 'south', 'north'].some((side) => box[side] !== boxGiven[side])) {
            boxGiven = box;
            app.layers?.setGlobeBox?.(box);
            app.requestRender?.(2);
        }
    }

    return {
        sync,
        /** An orbit's moves are followed at once (pointer and wheel move it between frames) */
        bindControls(controls) {
            controls?.addEventListener?.('change', sync);
        },
        /** @returns {number} How many times the globe is grown (1 on the plane) */
        growth: () => (onGlobe() ? globe.growth() : 1),
        /** A point of the globe's frame in the user's (in place); as it is on the plane */
        toUser: (v) => (onGlobe() ? v.applyMatrix4(globe.matrix(W)) : v),
        /** A point of the user's frame in the globe's (in place); as it is on the plane */
        toGlobe: (v) => (onGlobe() ? v.applyMatrix4(inverse.copy(globe.matrix(W)).invert()) : v),
    };
}
