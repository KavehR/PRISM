/**
 * XRFlight.js — WebXR (immersive-vr) mode for the bathymetric flight.
 *
 * Target: Meta Quest 3 through Quest Link / Air Link, with Chrome on the PC
 * rendering (the page runs on the desktop GPU; the headset only displays).
 * Because it is the same page, the monitor shows a mirror of the headset
 * view with no network sync.
 *
 * Flight model is unchanged: the camera stays at the flight anchor
 * (0, cameraY, 0), geography streams under it and the terrain pivot carries
 * the heading.  In VR the head only looks around — travel, heading and
 * zoom come from the controllers, fed into the same FlightNavigation
 * inputs the keyboard uses.
 *
 * Rig: the XR camera is a child of `rig`, placed at the flight anchor.
 * three.js composes the headset pose with the rig's world matrix, so the
 * rig's uniform scale s is the VR world scale — the world looks 1/s times
 * larger (smaller effective IPD, head motion scaled by s).  Reference space
 * 'local': the head starts at the rig origin, facing flight-forward (−Z).
 *
 * Mirror: after the headset render, one extra render of the scene from the
 * head pose into the page canvas (xr.enabled off for that call).  The
 * canvas drawing buffer is resized to the XR framebuffer by three.js during
 * the session, but its CSS box is not, so the mirror camera uses the CSS
 * aspect and the stretch cancels out.
 *
 * Controllers (xr-standard gamepad):
 *   left stick  Y  throttle (speed up / down, rate grows with speed)
 *   left stick  X  strafe
 *   right stick X  heading (yaw)
 *   right stick Y  descend (push up) / ascend (pull down) — geographic zoom
 *   A              stop
 * Pause stays on the P key only.
 *
 * @license MIT
 */

import * as THREE from 'three';
import { VRButton } from 'three/addons/webxr/VRButton.js';

const DEADZONE = 0.15;
const THROTTLE_BASE = 5;       // km/s² at rest, full stick
const THROTTLE_GAIN = 1.5;     // plus this × |speed| per second, full stick
const MIRROR_FOV = 70;         // monitor mirror, degrees (flight FOV)
export const DEFAULT_WORLD_SCALE = 0.1;

const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scl = new THREE.Vector3();

const dz = (v) => (Math.abs(v) < DEADZONE ? 0 : (v - Math.sign(v) * DEADZONE) / (1 - DEADZONE));

export class XRFlight {
    /** Resolves true when an immersive-vr session can be offered. */
    static async isSupported() {
        try {
            return !!(navigator.xr && await navigator.xr.isSessionSupported('immersive-vr'));
        } catch {
            return false;
        }
    }

    /**
     * @param {object} opts
     * @param {THREE.WebGLRenderer} opts.renderer
     * @param {THREE.Scene} opts.scene
     * @param {THREE.PerspectiveCamera} opts.flightCamera  logical flight camera
     * @param {FlightNavigation} opts.nav
     * @param {number} opts.cameraY                        flight anchor height
     */
    constructor({ renderer, scene, flightCamera, nav, cameraY }) {
        this.renderer = renderer;
        this.scene = scene;
        this.flightCamera = flightCamera;
        this.nav = nav;

        this.rig = new THREE.Group();
        this.rig.name = 'xr-rig';
        this.rig.position.set(0, cameraY, 0);
        this._worldScale = DEFAULT_WORLD_SCALE;
        this.rig.scale.setScalar(this._worldScale);
        scene.add(this.rig);

        this.camera = new THREE.PerspectiveCamera(MIRROR_FOV, 1, flightCamera.near, flightCamera.far);
        this.rig.add(this.camera);

        this.mirrorCamera = new THREE.PerspectiveCamera(MIRROR_FOV, 1, flightCamera.near, flightCamera.far);

        this._savedFlightQuat = new THREE.Quaternion();
        this.button = null;
        /** Monitor mirror render.  Off on the Quest (bridge pilot): nobody
         *  sees that canvas, and the pass would cost headset GPU time. */
        this.mirrorEnabled = true;

        /** (presenting: boolean) => void */
        this.onSessionChange = null;
        /** (speed) => void, when the throttle changed the speed */
        this.onSpeedChange = null;

        renderer.xr.enabled = true;
        renderer.xr.setReferenceSpaceType('local');

        this._onStart = () => {
            this._savedFlightQuat.copy(this.flightCamera.quaternion);
            this.onSessionChange?.(true);
        };
        this._onEnd = () => {
            // Head pose was driving the flight camera's orientation (LOD
            // footprint); give the flight its own pitch/roll back.
            this.flightCamera.quaternion.copy(this._savedFlightQuat);
            this.flightCamera.updateMatrixWorld();
            this.nav.setLateral(0);
            this.nav.setYaw(0);
            this.nav.setZoom(0);
            this.onSessionChange?.(false);
        };
        renderer.xr.addEventListener('sessionstart', this._onStart);
        renderer.xr.addEventListener('sessionend', this._onEnd);
    }

    get presenting() { return this.renderer.xr.isPresenting; }

    get worldScale() { return this._worldScale; }

    /** VR world scale s: the world looks 1/s times larger. */
    setWorldScale(s) {
        if (!Number.isFinite(s) || s <= 0) return;
        this._worldScale = s;
        this.rig.scale.setScalar(s);
    }

    /** Adds three.js' Enter VR button to the page. */
    mountButton() {
        if (this.button) return this.button;
        this.button = VRButton.createButton(this.renderer);
        document.body.appendChild(this.button);
        return this.button;
    }

    // ── Per frame ────────────────────────────────────────────────────

    /**
     * Controllers → flight inputs.  Call before nav.update(dt).
     * @param {number} dt seconds
     */
    pollInput(dt) {
        const session = this.renderer.xr.getSession();
        if (!session) return;
        const nav = this.nav;
        let throttle = 0, strafe = 0, yaw = 0, zoom = 0, stop = false;
        for (const src of session.inputSources) {
            const gp = src.gamepad;
            if (!gp || gp.axes.length < 4) continue;
            const x = dz(gp.axes[2]), y = dz(gp.axes[3]);
            if (src.handedness === 'left') {
                throttle = -y;
                strafe = x;
            } else if (src.handedness === 'right') {
                yaw = x;
                zoom = y;
                if (gp.buttons[4]?.pressed) stop = true;
            }
        }

        if (stop) {
            if (nav.forwardSpeed !== 0) {
                nav.stop();
                this.onSpeedChange?.(nav.forwardSpeed);
            }
            return;
        }
        if (throttle || strafe || yaw || zoom) nav.unfreeze();
        if (throttle && !nav.paused) {
            const rate = (THROTTLE_BASE + THROTTLE_GAIN * Math.abs(nav.forwardSpeed)) * throttle;
            nav.forwardSpeed = Math.max(-nav.maxSpeed,
                Math.min(nav.maxSpeed, nav.forwardSpeed + rate * dt));
            this.onSpeedChange?.(nav.forwardSpeed);
        }
        nav.setLateral(strafe);
        nav.setYaw(yaw);
        nav.setZoom(zoom);
    }

    /**
     * Clip planes for the headset, from the flight camera's fitted
     * near/far.  View space inside the rig is scaled by 1/s.
     */
    syncClip() {
        const s = this._worldScale;
        const near = this.flightCamera.near / s;
        const far = this.flightCamera.far / s;
        // updateRenderState is issued by three.js only when these change.
        if (Math.abs(this.camera.near - near) > near * 0.01) this.camera.near = near;
        if (Math.abs(this.camera.far - far) > far * 0.05) this.camera.far = far;
    }

    /**
     * After the headset render: point the logical flight camera where the
     * head looks (terrain LOD footprint), then draw the monitor mirror.
     * @returns {THREE.PerspectiveCamera|null} the mirror camera (for
     *          overlays), or null when the mirror is disabled
     */
    renderMirror() {
        const r = this.renderer;
        this.camera.matrixWorld.decompose(_pos, _quat, _scl);

        this.flightCamera.quaternion.copy(_quat);
        this.flightCamera.updateMatrixWorld();
        if (!this.mirrorEnabled) return null;

        const m = this.mirrorCamera;
        m.position.copy(_pos);
        m.quaternion.copy(_quat);
        const cssW = r.domElement.clientWidth || window.innerWidth;
        const cssH = r.domElement.clientHeight || window.innerHeight;
        m.aspect = cssW / cssH;
        m.near = this.flightCamera.near;
        m.far = this.flightCamera.far;
        m.updateProjectionMatrix();
        m.updateMatrixWorld();

        const xrTarget = r.getRenderTarget();
        r.xr.enabled = false;
        r.setRenderTarget(null);
        r.render(this.scene, m);
        r.setRenderTarget(xrTarget);
        r.xr.enabled = true;
        return m;
    }

    dispose() {
        this.renderer.xr.getSession()?.end();
        this.renderer.xr.removeEventListener('sessionstart', this._onStart);
        this.renderer.xr.removeEventListener('sessionend', this._onEnd);
        this.button?.remove();
        this.scene.remove(this.rig);
    }
}
