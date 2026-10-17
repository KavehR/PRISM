/**
 * CameraMotion.js - The camera's animated moves: to a pose (position, orbit
 * target, up: Go to layer, framing, recipes) and to the named views (persp,
 * top, bottom, front, rear, left, right) around the orbit target at the same
 * distance. The user's orbit is off while the camera moves.
 */
import * as THREE from 'three';
import { createLogger } from '../utils/Logger.js';

const log = createLogger('CameraMotion');

/** From the orbit target toward the camera, per named view. */
const VIEW_DIRECTIONS = Object.freeze({
    persp: new THREE.Vector3(1, 0.75, 1).normalize(),
    top: new THREE.Vector3(0, 1, 0),
    bottom: new THREE.Vector3(0, -1, 0),
    front: new THREE.Vector3(0, 0, 1),
    rear: new THREE.Vector3(0, 0, -1),
    left: new THREE.Vector3(-1, 0, 0),
    right: new THREE.Vector3(1, 0, 0),
});
const VIEW_UPS = Object.freeze({
    persp: new THREE.Vector3(0, 1, 0),
    top: new THREE.Vector3(0, 0, -1),
    bottom: new THREE.Vector3(0, 0, 1),
    front: new THREE.Vector3(0, 1, 0),
    rear: new THREE.Vector3(0, 1, 0),
    left: new THREE.Vector3(0, 1, 0),
    right: new THREE.Vector3(0, 1, 0),
});

/** The named views, the View folder's Camera choices. */
export const VIEWS = Object.freeze(Object.keys(VIEW_DIRECTIONS));

/**
 * @param {Object} app - camera, controls; isOrthographic, perspCamera and
 *   updateOrthoCameraFrustum(size) when the page has an orthographic camera
 * @param {{viewChanged?: (view: string) => void}} [hooks] - a view switch ended
 * @returns {{animateTo: Function, switchView: Function, tick: Function, busy: boolean}}
 */
export function createCameraMotion(app, hooks = {}) {
    let move = null; // the move under way

    /**
     * Move the camera smoothly to a pose; a new move replaces the one under way.
     * @param {Object} opts
     * @param {THREE.Vector3} [opts.position] - end camera position (left out: kept)
     * @param {THREE.Vector3} [opts.target] - end orbit target (left out: kept)
     * @param {THREE.Vector3} [opts.up] - end up vector (left out: kept)
     * @param {number} [opts.duration] - ms (default 300)
     * @param {boolean} [opts.enableRotate] - set controls.enableRotate when it ends
     * @param {Function} [opts.onComplete] - called when it ends
     */
    function animateTo(opts) {
        const cam = app.camera;
        const ctrl = app.controls;
        move = {
            startPos: cam.position.clone(),
            endPos: (opts.position ?? cam.position).clone(),
            startTarget: ctrl.target.clone(),
            endTarget: (opts.target ?? ctrl.target).clone(),
            startUp: cam.up.clone(),
            endUp: (opts.up ?? cam.up).clone(),
            startTime: performance.now(),
            duration: opts.duration ?? 300,
            enableRotate: opts.enableRotate,
            onComplete: opts.onComplete,
        };
        ctrl.enabled = false;
    }

    /** Per frame: the camera along its move (ease-in-out); the orbit back once it ends. */
    function tick() {
        if (!move) return;
        const a = move;
        const cam = app.camera;
        const ctrl = app.controls;
        const t = Math.min(1, (performance.now() - a.startTime) / a.duration);
        const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;

        cam.position.lerpVectors(a.startPos, a.endPos, ease);
        ctrl.target.lerpVectors(a.startTarget, a.endTarget, ease);
        cam.up.lerpVectors(a.startUp, a.endUp, ease).normalize();
        cam.lookAt(ctrl.target);
        if (t < 1) return;

        // The end pose exactly
        cam.position.copy(a.endPos);
        ctrl.target.copy(a.endTarget);
        cam.up.copy(a.endUp).normalize();
        cam.lookAt(ctrl.target);
        ctrl.enabled = true;
        if (a.enableRotate !== undefined) ctrl.enableRotate = a.enableRotate;
        ctrl.update();
        move = null;
        a.onComplete?.();
    }

    /**
     * To a named view around the orbit target, at the same distance; only
     * the perspective view orbits.
     * @param {string} view - One of VIEWS (else persp)
     */
    function switchView(view) {
        log.info(`Switching camera view to: ${view}`);
        app.currentView = view;
        const target = app.controls.target.clone();
        const dist = app.camera.position.distanceTo(target);
        // An orthographic camera keeps its apparent size
        if (app.isOrthographic && app.perspCamera && app.updateOrthoCameraFrustum) {
            const fovRad = (app.perspCamera.fov * Math.PI) / 180;
            app.updateOrthoCameraFrustum(2 * dist * Math.tan(fovRad / 2));
        }
        animateTo({
            position: target.clone().addScaledVector(VIEW_DIRECTIONS[view] || VIEW_DIRECTIONS.persp, dist),
            target,
            up: (VIEW_UPS[view] || VIEW_UPS.persp).clone(),
            duration: 400,
            enableRotate: view === 'persp',
            onComplete: () => hooks.viewChanged?.(view),
        });
    }

    return {
        animateTo,
        switchView,
        tick,
        /** Whether a move is under way (the render loop draws its frames) */
        get busy() {
            return !!move;
        },
    };
}
