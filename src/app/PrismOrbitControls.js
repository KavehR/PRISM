/**
 * PrismOrbitControls.js — Quaternion-native turntable orbit controller.
 *
 * Written from scratch for PRISM. Camera offset is stored as a Vector3
 * and rotated via quaternions each frame — no spherical coordinate
 * accumulation, no gimbal lock. Near the equator the rotation axes
 * match stock OrbitControls exactly (turntable feel); near the poles
 * they smoothly tilt so horizontal drag always produces real movement.
 *
 * stableLookAt (persistent right vector) replaces Three.js lookAt to
 * prevent orientation flicker at the poles.
 *
 * Drop-in replacement for Three.js OrbitControls — same public API
 * surface (target, enabled, enableRotate, enableDamping, update, etc.)
 *
 * Data Centre (focusMode 'data-centre', Kaveh 2026-11-27, "Pivot locked,
 * gaze free"): the orbit turns the camera and its gaze (`target`) together
 * about `pivot`, set by the host (DataCentre.js), wherever the camera looks;
 * a pan drag over nothing turns the camera's head where it stands ("Turn the
 * head", the scene following the mouse).
 *
 * @license MIT
 */

import { EventDispatcher, Matrix4, MOUSE, Quaternion, Raycaster, TOUCH, Vector2, Vector3, MathUtils } from 'three';

// ── Shared event objects (same pattern as Three.js) ──────────────
const _changeEvent = { type: 'change' };
const _startEvent = { type: 'start' };
const _endEvent = { type: 'end' };

const _STATE = {
    NONE: -1,
    ROTATE: 0,
    DOLLY: 1,
    PAN: 2,
    TOUCH_ROTATE: 3,
    TOUCH_PAN: 4,
    TOUCH_DOLLY_PAN: 5,
    TOUCH_DOLLY_ROTATE: 6,
    // Data Centre: a pan drag pressed over nothing turns the camera's head (Kaveh 2026-11-27)
    LOOK: 7,
};

// ── Zoom tuning ──────────────────────────────────────────────
// 1.2× per scroll notch matches Blender/Maya feel (old was 1.05×).
const _ZOOM_PER_NOTCH = 1.2;

// The head turn's gaze stops this short of straight up or straight down (radians)
const _LOOK_MARGIN = 1e-3;
// The head turn's lens where the camera has none (an orthographic one): degrees of view a canvas height
const _LOOK_FOV = 50;

// ── Reusable temporaries (module-scoped, zero per-frame alloc) ───
const _raycaster = new Raycaster();
const _ndcCenter = new Vector2(0, 0);
const _ndcMouse = new Vector2();
const _hitPt = new Vector3();
const _v = new Vector3();
const _quatH = new Quaternion();
const _quatV = new Quaternion();
const _gaze = new Vector3();
const _up = new Vector3();
// stableLookAt temporaries
const _lookZ = new Vector3();
const _lookX = new Vector3();
const _lookY = new Vector3();
const _lookMat = new Matrix4();

class PrismOrbitControls extends EventDispatcher {
    constructor(object, domElement) {
        super();

        // ── Public state ─────────────────────────────────────────
        this.object = object;
        this.domElement = domElement;
        this.domElement.style.touchAction = 'none';

        this.target = new Vector3();
        this.enabled = true;

        this.enableRotate = true;
        this.enableZoom = true;
        this.enablePan = true;

        this.enableDamping = false;
        this.dampingFactor = 0.05;

        this.rotateSpeed = 0.5;
        this.zoomSpeed = 1.0;
        // A perspective wheel's move for `notches` (units along the view, negative forward) from the host, undefined
        // for the constant step: a share of the camera's distance to the ground ahead (GlobeCamera.bindControls; Kaveh
        // 2026-11-26, "By ground distance"; on the globe its height before, 2026-11-18)
        this.wheelDistance = null;
        // The host's own wheel (Kaveh 2026-11-27, by what the pointer is over): (notches, the wheel's event) => true when
        // it moved the camera or the view itself; else the orbit's move above
        this.wheelAt = null;
        // The host's own pan (Kaveh 2026-11-27, by what the pointer is over): (the press) => a drag of the data it takes
        // ({move(event), end()}: the camera still), or null: the orbit pans the camera
        this.panAt = null;
        this._dataPan = null;
        // The perspective camera's near plane a thousandth of the orbit's radius; false: the host places it (GlobeCamera
        // placeNear: by the ground's distance, Kaveh 2026-11-26)
        this.autoNear = true;
        this.panSpeed = 1.0;
        this.keyPanSpeed = 7.0;

        this.screenSpacePanning = true;

        this.minDistance = 0;
        this.maxDistance = Infinity;

        this.minPolarAngle = 0;
        this.maxPolarAngle = Math.PI;

        this.minAzimuthAngle = -Infinity;
        this.maxAzimuthAngle = Infinity;

        this.minZoom = 0;
        this.maxZoom = Infinity;

        this.autoRotate = false;
        this.autoRotateSpeed = 2.0;

        // Ground-plane pivot: on rotation/zoom start, raycast screen center
        // against scene meshes and move the orbit target there.
        // Keeps orbit feeling anchored to whatever the user is looking at.
        this.pivotOnGroundPlane = false;

        // Sideways drags turn the other way while the view is upside down (_startRotate)
        this._reverse = 1;
        this.groundPlaneY = 0;

        // Callback returning current raycast targets: () => THREE.Object3D[]
        // If null or returns empty, falls back to y = groundPlaneY infinite plane.
        this.getRaycastTargets = null;

        // Optional override: (camera) => Vector3 | null
        // When set, called instead of _raycastScreenCenter during pivot.
        // Allows the host to march through volume textures for sub-mesh pivoting.
        this.findPivot = null;

        this.mouseButtons = { LEFT: MOUSE.ROTATE, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.PAN };
        this.touches = { ONE: TOUCH.ROTATE, TWO: TOUCH.DOLLY_PAN };
        this.keys = { LEFT: 'ArrowLeft', UP: 'ArrowUp', RIGHT: 'ArrowRight', BOTTOM: 'ArrowDown' };

        // for reset
        this.target0 = this.target.clone();
        this.position0 = this.object.position.clone();
        this.zoom0 = this.object.zoom;

        // ── Internal state ───────────────────────────────────────
        // Canonical state: offset vector (camera − target) in world space.
        // Rotated via quaternions each frame — no spherical accumulation.
        this._offset = new Vector3(0, 0, 1);
        this._inited = false;

        // Persistent "right" direction — survives pole passage where
        // cross(Y, offsetDir) is degenerate.
        this._persistentRight = new Vector3(1, 0, 0);

        // Damped deltas (accumulated by input handlers, consumed by update)
        this._thetaDelta = 0;
        this._phiDelta = 0;
        this._scale = 1;
        this._panOffset = new Vector3();
        this._arcballRadius = 0; // screen-px distance from target to grab point

        // Rotation-driven pivot convergence: target slides from its
        // current position toward the picked voxel, but only advances
        // as the user drags. Full convergence at ~0.5 rad (~30°).
        this._convStart = new Vector3();
        this._convEnd = new Vector3();
        this._convActive = false;
        this._convProgress = 0;
        this._convAngle = 0.5; // radians of rotation for full convergence
        this._convCamVoxelDist = 0; // locked camera-to-voxel distance

        // Focus mode: 'auto-center' (XYZ), 'auto-center-xz' (lock camera Y), 'free' or 'data-centre' (about `pivot`)
        this.focusMode = 'auto-center';
        this._lockedCamY = null; // saved camera Y for drag-scope lock
        this._lockedTgtY = null; // saved target Y for drag-scope lock

        // Data Centre (Kaveh 2026-11-27): the point the orbit turns camera and gaze about, apart from where the camera
        // looks (`target`); the host keeps it (DataCentre.js). Null: about the target, as in the other modes
        this.pivot = null;
        // The head turn's gaze turns waiting for update (Data Centre: a pan drag pressed over nothing)
        this._lookTheta = 0;
        this._lookPhi = 0;

        // Change detection
        this._lastPosition = new Vector3();
        this._lastQuaternion = new Quaternion();
        this._lastTarget = new Vector3();

        // Pointer bookkeeping
        this._state = _STATE.NONE;
        this._pointers = [];
        this._pointerPositions = {};

        this._rotateStart = new Vector2();
        this._rotateEnd = new Vector2();
        this._rotateDelta = new Vector2();

        this._panStart = new Vector2();
        this._panEnd = new Vector2();
        this._panDelta = new Vector2();

        this._dollyStart = new Vector2();
        this._dollyEnd = new Vector2();
        this._dollyDelta = new Vector2();

        this._controlActive = false;

        // ── Bind & attach events ─────────────────────────────────
        this._onContextMenu = this._onContextMenu.bind(this);
        this._onPointerDown = this._onPointerDown.bind(this);
        this._onPointerMove = this._onPointerMove.bind(this);
        this._onPointerUp = this._onPointerUp.bind(this);
        this._onLostCapture = this._onLostCapture.bind(this);
        this._onFocusLost = this._onFocusLost.bind(this);
        this._onMouseWheel = this._onMouseWheel.bind(this);
        this._onKeyDown = this._onKeyDown.bind(this);
        this._interceptCtrlDown = this._interceptCtrlDown.bind(this);
        this._interceptCtrlUp = this._interceptCtrlUp.bind(this);

        this.domElement.addEventListener('contextmenu', this._onContextMenu);
        this.domElement.addEventListener('pointerdown', this._onPointerDown);
        this.domElement.addEventListener('pointercancel', this._onPointerUp);
        this.domElement.addEventListener('lostpointercapture', this._onLostCapture);
        this.domElement.addEventListener('wheel', this._onMouseWheel, { passive: false });
        // A drag whose release goes elsewhere (the window loses the focus: Windows' capture tool, Alt+Tab) ends here
        window.addEventListener('blur', this._onFocusLost);
        document.addEventListener('visibilitychange', this._onFocusLost);

        const doc = this.domElement.getRootNode();
        doc.addEventListener('keydown', this._interceptCtrlDown, { passive: true, capture: true });

        // Key events are attached to domElement directly (no separate listenToKeyEvents needed)
        this.domElement.addEventListener('keydown', this._onKeyDown);

        // Force initial sync
        this.update();
    }

    // ─────────────────────────────────────────────────────────────
    // Public API
    // ─────────────────────────────────────────────────────────────

    getPolarAngle() {
        const r = this._offset.length();
        return r > 0 ? Math.acos(MathUtils.clamp(this._offset.y / r, -1, 1)) : 0;
    }

    getAzimuthalAngle() {
        return Math.atan2(this._offset.x, this._offset.z);
    }

    getDistance() {
        return this.object.position.distanceTo(this.target);
    }

    /** Re-read the camera's place and orientation (its right from its up), as after an outside move */
    syncFromCamera() {
        this._syncFromCamera();
        this._stableLookAt();
    }

    /**
     * The camera to a pose (Kaveh 2026-11-27, Data Centre's views kept per Outliner row: DataCentre.js): its place, the
     * point it looks at and its horizon, level (its right square to the world's vertical, on the side of `right`;
     * looking straight up or down, `right` itself), the orbit idle there
     * @param {Vector3} position
     * @param {Vector3} target
     * @param {Vector3} [right] - Its right as wanted (default: the one it has)
     */
    setPose(position, target, right = this._persistentRight) {
        this.object.position.copy(position);
        this.target.copy(target);
        this._offset.subVectors(position, target);
        if (!(this._offset.lengthSq() > 1e-60)) this._offset.set(0, 0, 1);
        _v.set(0, 1, 0).cross(this._offset);
        if (_v.lengthSq() > 1e-12 * this._offset.lengthSq()) {
            _v.normalize();
            if (_v.dot(right) < 0) _v.negate();
            this._persistentRight.copy(_v);
        } else if (right !== this._persistentRight) {
            this._persistentRight.copy(right).normalize();
        }
        this._thetaDelta = 0;
        this._phiDelta = 0;
        this._lookTheta = 0;
        this._lookPhi = 0;
        this._scale = 1;
        this._panOffset.set(0, 0, 0);
        this._stableLookAt();
    }

    saveState() {
        this.target0.copy(this.target);
        this.position0.copy(this.object.position);
        this.zoom0 = this.object.zoom;
    }

    reset() {
        this.target.copy(this.target0);
        this.object.position.copy(this.position0);
        this.object.zoom = this.zoom0;
        this.object.updateProjectionMatrix();
        this._inited = false;
        this.dispatchEvent(_changeEvent);
        this.update();
        this._state = _STATE.NONE;
    }

    dispose() {
        this.domElement.removeEventListener('contextmenu', this._onContextMenu);
        this.domElement.removeEventListener('pointerdown', this._onPointerDown);
        this.domElement.removeEventListener('pointercancel', this._onPointerUp);
        this.domElement.removeEventListener('lostpointercapture', this._onLostCapture);
        window.removeEventListener('blur', this._onFocusLost);
        document.removeEventListener('visibilitychange', this._onFocusLost);
        this.domElement.removeEventListener('wheel', this._onMouseWheel);
        this.domElement.removeEventListener('pointermove', this._onPointerMove);
        this.domElement.removeEventListener('pointerup', this._onPointerUp);
        this.domElement.removeEventListener('keydown', this._onKeyDown);

        const doc = this.domElement.getRootNode();
        doc.removeEventListener('keydown', this._interceptCtrlDown, { passive: true, capture: true });
    }

    // ─────────────────────────────────────────────────────────────
    // update() — call once per frame
    // ─────────────────────────────────────────────────────────────

    update(deltaTime = null) {
        const EPS = 0.000001;

        // ── Sync from camera if needed ───────────────────────────
        if (!this._inited) {
            this._syncFromCamera();
            this._inited = true;
        } else {
            // Detect external camera/target moves (animation, view
            // switch, project load, ortho toggle): a millionth of the
            // orbit's radius (it may be a metre of ground: Kaveh
            // 2026-11-26), far above rounding.
            _v.copy(this.target).add(this._offset);
            if (_v.distanceToSquared(this.object.position) > Math.max(1e-30, 1e-12 * this._offset.lengthSq())) {
                this._syncFromCamera();
            }
        }

        // ── Auto-rotate ──────────────────────────────────────────
        if (this.autoRotate && this._state === _STATE.NONE) {
            const autoAngle =
                deltaTime !== null
                    ? ((2 * Math.PI) / 60) * this.autoRotateSpeed * deltaTime
                    : ((2 * Math.PI) / 60 / 60) * this.autoRotateSpeed;
            this._thetaDelta -= autoAngle;
        }

        // ── Apply damped deltas ──────────────────────────────────
        const damp = this.enableDamping ? this.dampingFactor : 1;
        const dTheta = this._thetaDelta * damp;
        const dPhi = this._phiDelta * damp;

        if (Math.abs(dTheta) > EPS || Math.abs(dPhi) > EPS) {
            const radius = this._offset.length();
            // Data Centre: the gaze turns with the camera about the pivot (Kaveh 2026-11-27, "Pivot locked, gaze
            // free"): the whole camera turned rigidly, the pivot keeping its place on screen
            const aboutPivot = this._aboutPivot();
            if (aboutPivot) _gaze.subVectors(this.target, this.pivot);

            // ── Horizontal: turntable around world Y ─────────────
            // Also rotate the persistent right vector so it tracks
            // the horizontal orbit position.
            if (Math.abs(dTheta) > EPS) {
                _quatH.setFromAxisAngle(_v.set(0, 1, 0), dTheta);
                this._offset.applyQuaternion(_quatH);
                this._persistentRight.applyQuaternion(_quatH);
                if (aboutPivot) _gaze.applyQuaternion(_quatH);
            }

            // ── Vertical: rotate around persistent right ─────────
            // Dive-loop: the right axis stays FIXED during the loop
            // (no recomputation from offset, no flip at the pole).
            // The camera orbits freely through the zenith/nadir.
            if (Math.abs(dPhi) > EPS) {
                _quatV.setFromAxisAngle(this._persistentRight, dPhi);
                this._offset.applyQuaternion(_quatV);
                if (aboutPivot) _gaze.applyQuaternion(_quatV);
            }

            // Preserve radius exactly
            this._offset.normalize().multiplyScalar(radius);
            if (aboutPivot) this.target.addVectors(this.pivot, _gaze);
        }

        // ── Head turn (Data Centre: a pan drag over nothing) ─────
        const dLookTheta = this._lookTheta * damp;
        const dLookPhi = this._lookPhi * damp;
        if (Math.abs(dLookTheta) > EPS || Math.abs(dLookPhi) > EPS) this._turnHead(dLookTheta, dLookPhi);

        // ── Pan ──────────────────────────────────────────────────
        if (this.enableDamping) {
            this.target.addScaledVector(this._panOffset, this.dampingFactor);
        } else {
            this.target.add(this._panOffset);
        }

        // ── Rotation-driven pivot convergence ─────────────────────
        // Advance only while the user is actively rotating. Both target
        // and camera shift by the same delta so the offset (direction +
        // length) is untouched — orbit radius cannot drift.
        if (this._convActive) {
            const rotAmt = Math.abs(dTheta) + Math.abs(dPhi);
            if (rotAmt > EPS) {
                this._convProgress = Math.min(1, this._convProgress + rotAmt / this._convAngle);
            }
            const t = this._convProgress;
            const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
            // Only move the target. The offset is untouched so
            // camera = target + offset carries the camera along
            // at constant distance and direction.
            this.target.lerpVectors(this._convStart, this._convEnd, ease);
            if (t >= 1) this._convActive = false;
        }

        // ── Zoom (dolly) ─────────────────────────────────────────
        if (this._scale !== 1) {
            this._offset.multiplyScalar(this._scale);
            const r = this._offset.length();
            const cr = Math.max(this.minDistance, Math.min(this.maxDistance, r));
            if (Math.abs(cr - r) > EPS) {
                this._offset.normalize().multiplyScalar(cr);
            }
            // Ortho camera zoom
            if (this.object.isOrthographicCamera) {
                this.object.zoom = Math.max(this.minZoom, Math.min(this.maxZoom, this.object.zoom / this._scale));
                this.object.updateProjectionMatrix();
            }
        }

        // ── Set camera position ──────────────────────────────────
        this.object.position.copy(this.target).add(this._offset);

        // ── Lock camera-voxel distance during convergence ────────
        // Scale the camera position so its distance to the voxel
        // stays constant. The offset adjusts accordingly — orbit
        // radius shrinks as the target approaches the voxel.
        if (this._convActive && this._convCamVoxelDist > 0) {
            _v.subVectors(this.object.position, this._convEnd);
            const curDist = _v.length();
            if (curDist > 1e-8) {
                _v.multiplyScalar(this._convCamVoxelDist / curDist);
                this.object.position.copy(this._convEnd).add(_v);
                this._offset.subVectors(this.object.position, this.target);
            }
        }

        // Auto-Center XZ: lock camera + target Y for the full drag
        if (this._lockedCamY !== null) {
            this.object.position.y = this._lockedCamY;
            this.target.y = this._lockedTgtY;
            this._offset.subVectors(this.object.position, this.target);
        }

        // ── Dynamic near plane — scale with orbit distance so the
        // camera can zoom arbitrarily close without clipping.
        // far stays fixed; near shrinks proportionally. (Unless the
        // host places it: autoNear false.)
        if (this.autoNear && this.object.isPerspectiveCamera) {
            const dist = this._offset.length();
            const nearVal = Math.max(1e-7, dist * 0.001);
            if (this.object.near > nearVal * 1.5 || this.object.near < nearVal * 0.5) {
                this.object.near = nearVal;
                this.object.updateProjectionMatrix();
            }
        }

        // ── Orient camera — stableLookAt for pole safety ─────────
        this._stableLookAt();

        // ── Decay deltas ─────────────────────────────────────────
        if (this.enableDamping) {
            this._thetaDelta *= 1 - this.dampingFactor;
            this._phiDelta *= 1 - this.dampingFactor;
            this._lookTheta *= 1 - this.dampingFactor;
            this._lookPhi *= 1 - this.dampingFactor;
            this._panOffset.multiplyScalar(1 - this.dampingFactor);
        } else {
            this._thetaDelta = 0;
            this._phiDelta = 0;
            this._lookTheta = 0;
            this._lookPhi = 0;
            this._panOffset.set(0, 0, 0);
        }
        this._scale = 1;

        // ── Change detection ─────────────────────────────────────
        if (
            this._lastPosition.distanceToSquared(this.object.position) > EPS ||
            8 * (1 - this._lastQuaternion.dot(this.object.quaternion)) > EPS ||
            this._lastTarget.distanceToSquared(this.target) > 0
        ) {
            this.dispatchEvent(_changeEvent);
            this._lastPosition.copy(this.object.position);
            this._lastQuaternion.copy(this.object.quaternion);
            this._lastTarget.copy(this.target);
            return true;
        }

        return false;
    }

    // ─────────────────────────────────────────────────────────────
    // stableLookAt — persistent right vector prevents pole flicker
    // ─────────────────────────────────────────────────────────────

    _stableLookAt() {
        // lookZ = camera backward direction (position − target)
        _lookZ.subVectors(this.object.position, this.target);
        if (_lookZ.lengthSq() === 0) _lookZ.z = 1;
        _lookZ.normalize();

        // Right = persistent right, re-orthogonalized against lookZ.
        // No cross(worldY, lookZ) — that flips 180° at the pole.
        // _persistentRight is maintained by the rotation code:
        // horizontal drag rotates it, vertical drag leaves it fixed.
        _lookX.copy(this._persistentRight);
        const d = _lookX.dot(_lookZ);
        _lookX.addScaledVector(_lookZ, -d).normalize();

        _lookY.crossVectors(_lookZ, _lookX);

        const te = _lookMat.elements;
        te[0] = _lookX.x;
        te[4] = _lookY.x;
        te[8] = _lookZ.x;
        te[1] = _lookX.y;
        te[5] = _lookY.y;
        te[9] = _lookZ.y;
        te[2] = _lookX.z;
        te[6] = _lookY.z;
        te[10] = _lookZ.z;
        te[3] = 0;
        te[7] = 0;
        te[11] = 0;
        te[12] = 0;
        te[13] = 0;
        te[14] = 0;
        te[15] = 1;

        this.object.quaternion.setFromRotationMatrix(_lookMat);
    }

    // ─────────────────────────────────────────────────────────────
    // Sync internal offset from current camera position.
    // Called on first update() and whenever the camera is moved
    // externally (animation, project load, view switch).
    // ─────────────────────────────────────────────────────────────

    _syncFromCamera() {
        this._offset.subVectors(this.object.position, this.target);

        // The camera on its target (or nowhere): a unit back. Only then: a metre of ground ahead is 4.5e-6 units at
        // the plane's smallest view, 1.6e-7 on the globe (Kaveh 2026-11-26, the camera down to 1 m of the ground)
        if (!(this._offset.lengthSq() > 1e-60)) {
            this._offset.set(0, 0, 1);
        }

        // Update persistent right from current offset: the camera's up × its backward direction, as lookAt orients
        // it (up is world Y but in a named view from above or below, or a file saved with another up)
        _v.crossVectors(this.object.up, this._offset);
        const sinPhi = _v.length() / (this._offset.length() * this.object.up.length());
        if (sinPhi > 0.01) this._persistentRight.copy(_v).normalize();

        // Reset deltas
        this._thetaDelta = 0;
        this._phiDelta = 0;
        this._lookTheta = 0;
        this._lookPhi = 0;
        this._scale = 1;
        this._panOffset.set(0, 0, 0);

        // Snapshot for change detection
        this._lastPosition.copy(this.object.position);
        this._lastQuaternion.copy(this.object.quaternion);
        this._lastTarget.copy(this.target);
    }

    // ─────────────────────────────────────────────────────────────
    // Surface pivot — raycast screen center against scene meshes,
    // fall back to y = groundPlaneY plane. Moves orbit target to
    // hit point; camera position unchanged.
    // ─────────────────────────────────────────────────────────────

    _pivotToSurface(event) {
        if (!this.pivotOnGroundPlane) return false;

        // Pivot at the mouse-hovered voxel barycenter (not screen center)
        // so the orbit rotates around the exact feature the user clicked.
        let ndc = _ndcCenter;
        if (event && this.domElement) {
            const rect = this.domElement.getBoundingClientRect();
            _ndcMouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
            _ndcMouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
            ndc = _ndcMouse;
        }

        const hit = this.findPivot ? this.findPivot(this.object, ndc) : this._raycastScreenCenter(ndc);

        if (!hit) {
            // findPivot returned null — it may have set the target
            // directly (e.g. empty-space click → origin pivot). If
            // the offset changed, trust it; otherwise fall back to a
            // close pivot in front of the camera.
            _v.copy(this.target).add(this._offset);
            if (_v.distanceToSquared(this.object.position) > 1e-6) {
                // findPivot already repositioned — accept it.
            } else if (!this.findPivot) {
                this.object.getWorldDirection(_hitPt);
                this.target.copy(this.object.position).addScaledVector(_hitPt, 0.05);
                this._syncFromCamera();
            }
            // _convActive already set by findPivot (true for voxel, false for empty-space)
            this._arcballRadius = 0;
            return true;
        }

        // Start rotation-driven convergence: target stays put now,
        // slides toward the hit as the user drags.
        this._convStart.copy(this.target);
        this._convEnd.copy(hit);
        this._convProgress = 0;
        this._convCamVoxelDist = this.object.position.distanceTo(hit);
        this._convActive = true;

        // Auto-Center XZ: lock camera + target Y for the entire drag
        if (this.focusMode === 'auto-center-xz') {
            this._lockedCamY = this.object.position.y;
            this._lockedTgtY = this.target.y;
        } else {
            this._lockedCamY = null;
            this._lockedTgtY = null;
        }

        // Arcball radius = screen distance from hit to screen center.
        // Clicking near center → small radius → fast rotation (near axis);
        // clicking near edge → large radius → finer control.
        const rect = this.domElement.getBoundingClientRect();
        const halfW = rect.width / 2,
            halfH = rect.height / 2;
        _v.copy(hit).project(this.object);
        const hsx = (1 + _v.x) * halfW,
            hsy = (1 - _v.y) * halfH;
        this._arcballRadius = Math.sqrt((hsx - halfW) ** 2 + (hsy - halfH) ** 2);
        return true;
    }

    // Shared helper: raycast from NDC position against scene meshes,
    // then fall back to y = groundPlaneY infinite plane.
    // Returns hit point (in _hitPt) or null.
    _raycastScreenCenter(ndc = _ndcCenter) {
        const cam = this.object;

        // 1. Try scene meshes
        const targets = this.getRaycastTargets ? this.getRaycastTargets() : null;
        if (targets && targets.length > 0) {
            _raycaster.setFromCamera(ndc, cam);
            const hits = _raycaster.intersectObjects(targets, false);
            if (hits.length > 0) {
                _hitPt.copy(hits[0].point);
                return _hitPt;
            }
        }

        // 2. Fallback: infinite y = groundPlaneY plane
        _v.set(0, 0, -1).applyQuaternion(cam.quaternion);
        const dy = _v.y;
        if (Math.abs(dy) < 1e-8) return null; // parallel — skip

        const t = (this.groundPlaneY - cam.position.y) / dy;
        if (t <= 0) return null; // behind camera — skip

        _hitPt.set(cam.position.x + _v.x * t, this.groundPlaneY, cam.position.z + _v.z * t);
        return _hitPt;
    }

    // ─────────────────────────────────────────────────────────────
    // Input helpers (rotation, pan, dolly)
    // ─────────────────────────────────────────────────────────────

    /**
     * A rotate drag starts. As Blender's turntable (view3d_navigate.cc, `reverse`): with the view upside down, the
     * world's up pointing down the screen, sideways drags turn the other way for the whole drag, so the scene keeps
     * following the mouse over a pole (Kaveh 2026-11-15, "Blender has no rotation problems at poles").
     */
    _startRotate() {
        _v.set(0, 1, 0).applyQuaternion(this.object.quaternion);
        this._reverse = _v.y < 0 ? -1 : 1;
    }

    /** @returns {boolean} Whether the orbit turns camera and gaze about the pivot (Data Centre) */
    _aboutPivot() {
        return this.focusMode === 'data-centre' && !!this.pivot;
    }

    /**
     * A pan drag starts (the right button, or Ctrl / Shift with the left): pressed over the data, the host drags the
     * data, the camera still (Kaveh 2026-11-27: panAt); pressed over nothing, the orbit pans the camera, or in Data
     * Centre turns the camera's head where it stands (Kaveh 2026-11-27, "Turn the head")
     */
    _startPan(event) {
        this._panStart.set(event.clientX, event.clientY);
        this._dataPan = this.panAt?.(event) ?? null;
        if (!this._dataPan && this.focusMode === 'data-centre') {
            // Upside down, sideways drags turn the other way, as the orbit's
            this._startRotate();
            this._state = _STATE.LOOK;
        } else {
            this._state = _STATE.PAN;
        }
    }

    /**
     * @returns {number} The head turn's radians a pixel: the camera's view at the middle of the screen (the scene
     *   follows the mouse there, as in Street View)
     */
    _lookPerPixel() {
        const fov = this.object.isPerspectiveCamera ? this.object.fov : _LOOK_FOV;
        const half = Math.atan(Math.tan(((fov / 2) * Math.PI) / 180) / (this.object.zoom || 1));
        return (2 * half) / Math.max(1, this.domElement.clientHeight);
    }

    /**
     * The camera's head turned where it stands (Kaveh 2026-11-27, Data Centre: a pan drag pressed over nothing, "Turn
     * the head"): its gaze `dTheta` about the world's vertical, then `dPhi` about its right, towards its up (the
     * horizon kept level), never past straight up or straight down; the camera and the pivot stay
     */
    _turnHead(dTheta, dPhi) {
        _v.copy(this.target).add(this._offset);
        if (Math.abs(dTheta) > 0) {
            _quatH.setFromAxisAngle(_up.set(0, 1, 0), dTheta);
            this._offset.applyQuaternion(_quatH);
            this._persistentRight.applyQuaternion(_quatH);
        }
        if (Math.abs(dPhi) > 0) {
            // The gaze's height above the horizon (radians); a turn tips it towards the camera's up: up the screen while
            // the camera is upright, down the world's vertical once it is upside down
            const r = this._offset.length();
            const elevation = Math.asin(MathUtils.clamp(-this._offset.y / r, -1, 1));
            _up.copy(this._offset).cross(this._persistentRight);
            const sign = _up.y < 0 ? -1 : 1;
            const limit = Math.PI / 2 - _LOOK_MARGIN;
            const to = MathUtils.clamp(elevation + sign * dPhi, -limit, limit);
            const turn = sign * (to - elevation);
            if (Math.abs(turn) > 0) {
                _quatV.setFromAxisAngle(this._persistentRight, turn);
                this._offset.applyQuaternion(_quatV);
            }
        }
        this.target.copy(_v).sub(this._offset);
    }

    _rotateLeft(angle) {
        this._thetaDelta -= angle * this._reverse;
    }

    _rotateUp(angle) {
        this._phiDelta -= angle;
    }

    _panLeft(distance, objectMatrix) {
        _v.setFromMatrixColumn(objectMatrix, 0);
        _v.multiplyScalar(-distance);
        this._panOffset.add(_v);
    }

    _panUp(distance, objectMatrix) {
        if (this.screenSpacePanning) {
            _v.setFromMatrixColumn(objectMatrix, 1);
        } else {
            _v.setFromMatrixColumn(objectMatrix, 0);
            _v.crossVectors(this.object.up, _v);
        }
        _v.multiplyScalar(distance);
        this._panOffset.add(_v);
    }

    _pan(deltaX, deltaY) {
        const el = this.domElement;
        if (this.object.isPerspectiveCamera) {
            _v.copy(this.object.position).sub(this.target);
            let dist = _v.length();
            dist *= Math.tan(((this.object.fov / 2) * Math.PI) / 180);
            this._panLeft((2 * deltaX * dist) / el.clientHeight, this.object.matrix);
            this._panUp((2 * deltaY * dist) / el.clientHeight, this.object.matrix);
        } else if (this.object.isOrthographicCamera) {
            this._panLeft(
                (deltaX * (this.object.right - this.object.left)) / this.object.zoom / el.clientWidth,
                this.object.matrix
            );
            this._panUp(
                (deltaY * (this.object.top - this.object.bottom)) / this.object.zoom / el.clientHeight,
                this.object.matrix
            );
        }
    }

    _dollyIn(scale) {
        this._scale *= scale;
    }

    _dollyOut(scale) {
        this._scale /= scale;
    }

    _getZoomScale(delta) {
        // Normalize: 100 px ≈ 1 scroll notch.
        // Returns factor < 1 so dollyIn shrinks offset, dollyOut grows it.
        const steps = Math.abs(delta) / 100;
        return 1 / Math.pow(_ZOOM_PER_NOTCH, this.zoomSpeed * steps);
    }

    // ─────────────────────────────────────────────────────────────
    // Pointer event handlers
    // ─────────────────────────────────────────────────────────────

    _onPointerDown(event) {
        if (!this.enabled) return;

        // A press while a drag still holds a pointer whose release never came (a mouse has one pointer: its other
        // buttons come as moves; a finger the same id again): that drag ends first
        if (this._pointers.length > 0 && (event.pointerType !== 'touch' || this._pointers.includes(event.pointerId))) {
            this._endDrag();
        }

        if (this._pointers.length === 0) {
            this.domElement.setPointerCapture(event.pointerId);
            this.domElement.addEventListener('pointermove', this._onPointerMove);
            this.domElement.addEventListener('pointerup', this._onPointerUp);
        }

        this._addPointer(event);

        if (event.pointerType === 'touch') {
            this._onTouchStart(event);
        } else {
            this._onMouseDown(event);
        }
    }

    _onPointerMove(event) {
        if (!this.enabled) return;
        // A mouse moving with no button held: its release went elsewhere, the drag is over
        if (event.pointerType === 'mouse' && event.buttons === 0) {
            this._endDrag();
            return;
        }
        if (event.pointerType === 'touch') {
            this._onTouchMove(event);
        } else {
            this._onMouseMove(event);
        }
    }

    _onPointerUp(event) {
        this._removePointer(event);
        const id = this._pointers[0];
        const pos = this._pointerPositions[id];
        // A finger still down after another lifted: the touch goes on with it; anything else ends the drag (a pointer
        // left over from a release that never came included: Kaveh 2026-11-27, "keep the mouse captive")
        if (this._pointers.length === 1 && event.pointerType === 'touch' && pos) {
            this._onTouchStart({ pointerId: id, pageX: pos.x, pageY: pos.y });
            return;
        }
        this._endDrag(event.pointerId);
    }

    /** The pointer's capture went elsewhere mid-drag (a mouse's: a finger lifting off while another stays is a release) */
    _onLostCapture(event) {
        if (event.pointerType === 'mouse' && this._pointers.length > 0) this._endDrag();
    }

    /** The window lost the focus or the page was hidden: a release would go elsewhere, the drag ends now */
    _onFocusLost(event) {
        if (event?.type === 'visibilitychange' && document.visibilityState !== 'hidden') return;
        if (this._pointers.length > 0 || this._state !== _STATE.NONE || this._dataPan) this._endDrag();
    }

    /**
     * The drag over, whatever held it (Kaveh 2026-11-27: "the rotation and the panning behavior on the data viewport
     * may in certain UI interaction situation, keep the mouse captive of this state ... when I interrupted the panning
     * with a print scren push"): every pointer let go, the captures released, the move and release listeners off, the
     * host's data drag ended, the orbit idle
     * @param {number} [pointerId] - The one released now (its capture already let go by the browser)
     */
    _endDrag(pointerId = null) {
        const held = this._pointers.length > 0 || this._state !== _STATE.NONE || !!this._dataPan;
        for (const id of new Set([...this._pointers, pointerId])) {
            if (id == null) continue;
            try {
                if (this.domElement.hasPointerCapture?.(id)) this.domElement.releasePointerCapture(id);
            } catch {
                // Released already
            }
        }
        this._pointers.length = 0;
        this._pointerPositions = {};
        this.domElement.removeEventListener('pointermove', this._onPointerMove);
        this.domElement.removeEventListener('pointerup', this._onPointerUp);
        this._dataPan?.end();
        this._dataPan = null;
        this._state = _STATE.NONE;
        this._convActive = false;
        this._lockedCamY = null;
        this._lockedTgtY = null;
        if (held) this.dispatchEvent(_endEvent);
    }

    // ── Mouse ────────────────────────────────────────────────────

    _onMouseDown(event) {
        let action;
        switch (event.button) {
            case 0:
                action = this.mouseButtons.LEFT;
                break;
            case 1:
                action = this.mouseButtons.MIDDLE;
                break;
            case 2:
                action = this.mouseButtons.RIGHT;
                break;
            default:
                action = -1;
        }

        switch (action) {
            case MOUSE.DOLLY:
                if (!this.enableZoom) return;
                this._dollyStart.set(event.clientX, event.clientY);
                this._state = _STATE.DOLLY;
                break;

            case MOUSE.ROTATE:
                if (event.ctrlKey || event.metaKey || event.shiftKey) {
                    if (!this.enablePan) return;
                    this._startPan(event);
                } else {
                    if (!this.enableRotate) return;
                    // Data Centre turns about its pivot: nothing picked, the orbit's own pace
                    if (this.focusMode === 'data-centre') this._arcballRadius = 0;
                    else this._pivotToSurface(event);
                    this._startRotate();
                    this._rotateStart.set(event.clientX, event.clientY);
                    this._state = _STATE.ROTATE;
                }
                break;

            case MOUSE.PAN:
                if (event.ctrlKey || event.metaKey || event.shiftKey) {
                    if (!this.enableRotate) return;
                    if (this.focusMode === 'data-centre') this._arcballRadius = 0;
                    this._startRotate();
                    this._rotateStart.set(event.clientX, event.clientY);
                    this._state = _STATE.ROTATE;
                } else {
                    if (!this.enablePan) return;
                    // Pressed over the data: the host drags the data, the camera still (Kaveh 2026-11-27)
                    this._startPan(event);
                }
                break;

            default:
                this._state = _STATE.NONE;
        }

        if (this._state !== _STATE.NONE) {
            this.dispatchEvent(_startEvent);
        }
    }

    _onMouseMove(event) {
        const el = this.domElement;

        switch (this._state) {
            case _STATE.ROTATE:
                if (!this.enableRotate) return;
                this._rotateEnd.set(event.clientX, event.clientY);
                this._rotateDelta.subVectors(this._rotateEnd, this._rotateStart).multiplyScalar(this.rotateSpeed);
                if (this._arcballRadius > 20) {
                    // Arcball: rotation speed derived from grab point's apparent
                    // screen radius — the grabbed point tracks the cursor.
                    this._rotateLeft(this._rotateDelta.x / this._arcballRadius);
                    this._rotateUp(this._rotateDelta.y / this._arcballRadius);
                } else {
                    // Fallback: standard orbit speed (grab near rotation axis)
                    this._rotateLeft((2 * Math.PI * this._rotateDelta.x) / el.clientHeight);
                    this._rotateUp((2 * Math.PI * this._rotateDelta.y) / el.clientHeight);
                }
                this._rotateStart.copy(this._rotateEnd);
                this.update();
                break;

            case _STATE.DOLLY:
                if (!this.enableZoom) return;
                this._dollyEnd.set(event.clientX, event.clientY);
                this._dollyDelta.subVectors(this._dollyEnd, this._dollyStart);
                if (this._dollyDelta.y > 0) this._dollyOut(this._getZoomScale(this._dollyDelta.y));
                else if (this._dollyDelta.y < 0) this._dollyIn(this._getZoomScale(this._dollyDelta.y));
                this._dollyStart.copy(this._dollyEnd);
                this.update();
                break;

            case _STATE.PAN:
                if (!this.enablePan) return;
                if (this._dataPan) {
                    this._dataPan.move(event);
                    break;
                }
                this._panEnd.set(event.clientX, event.clientY);
                this._panDelta.subVectors(this._panEnd, this._panStart).multiplyScalar(this.panSpeed);
                this._pan(this._panDelta.x, this._panDelta.y);
                this._panStart.copy(this._panEnd);
                this.update();
                break;

            case _STATE.LOOK: {
                if (!this.enablePan) return;
                // The scene follows the mouse (Kaveh 2026-11-27, "Scene follows mouse"): right, the gaze turns left;
                // down, it tips up
                this._panEnd.set(event.clientX, event.clientY);
                this._panDelta.subVectors(this._panEnd, this._panStart);
                const perPixel = this._lookPerPixel();
                this._lookTheta += this._panDelta.x * perPixel * this._reverse;
                this._lookPhi += this._panDelta.y * perPixel;
                this._panStart.copy(this._panEnd);
                this.update();
                break;
            }
        }
    }

    _onMouseWheel(event) {
        if (!this.enabled || !this.enableZoom) return;
        // Allow wheel zoom during rotation (combined orbit + zoom),
        // but block during dolly or pan drag to avoid conflicts.
        if (this._state !== _STATE.NONE && this._state !== _STATE.ROTATE) return;
        event.preventDefault();

        // Normalize deltaY across deltaMode (pixel / line / page); Shift turns a mouse wheel sideways in browsers (its
        // turn then in deltaX): Shift + wheel is the camera alone (Kaveh 2026-11-27)
        let dy = event.deltaY || (event.shiftKey ? event.deltaX : 0);
        if (event.deltaMode === 1) dy *= 16;
        else if (event.deltaMode === 2) dy *= 100;

        // Pinch-to-zoom detection
        if (event.ctrlKey && !this._controlActive) dy *= 10;

        this.dispatchEvent(_startEvent);

        // The host's wheel by what the pointer is over (Kaveh 2026-11-27): it moves the camera or the plane's view itself
        if (this.wheelAt?.(dy / 100, event)) {
            this.update();
            this.dispatchEvent(_endEvent);
            return;
        }

        if (this.object.isOrthographicCamera) {
            // Ortho: scale camera.zoom (translation has no visual effect)
            if (dy < 0) this._dollyIn(this._getZoomScale(dy));
            else if (dy > 0) this._dollyOut(this._getZoomScale(dy));
        } else {
            // Perspective: translate camera + target along view direction
            // at constant speed (FlyControls style — no asymptotic slowdown),
            // or as far as the host says (the globe: by the camera's height).
            // Both must move together so _offset stays unchanged and
            // _syncFromCamera doesn't undo the translation.
            const notches = dy / 100;
            const dist = this.wheelDistance?.(notches) ?? notches * this.zoomSpeed * 0.3;
            _v.set(0, 0, 1).applyQuaternion(this.object.quaternion).multiplyScalar(dist);
            this.target.add(_v);
            this.object.position.add(_v);
        }

        this.update();
        this.dispatchEvent(_endEvent);
    }

    // ── Keyboard ─────────────────────────────────────────────────

    _onKeyDown(event) {
        if (!this.enabled || !this.enablePan) return;

        let needsUpdate = false;
        const el = this.domElement;

        switch (event.code) {
            case this.keys.UP:
                if (event.ctrlKey || event.metaKey || event.shiftKey) {
                    this._rotateUp((2 * Math.PI * this.rotateSpeed) / el.clientHeight);
                } else {
                    this._pan(0, this.keyPanSpeed);
                }
                needsUpdate = true;
                break;

            case this.keys.BOTTOM:
                if (event.ctrlKey || event.metaKey || event.shiftKey) {
                    this._rotateUp((-2 * Math.PI * this.rotateSpeed) / el.clientHeight);
                } else {
                    this._pan(0, -this.keyPanSpeed);
                }
                needsUpdate = true;
                break;

            case this.keys.LEFT:
                if (event.ctrlKey || event.metaKey || event.shiftKey) {
                    this._rotateLeft((2 * Math.PI * this.rotateSpeed) / el.clientHeight);
                } else {
                    this._pan(this.keyPanSpeed, 0);
                }
                needsUpdate = true;
                break;

            case this.keys.RIGHT:
                if (event.ctrlKey || event.metaKey || event.shiftKey) {
                    this._rotateLeft((-2 * Math.PI * this.rotateSpeed) / el.clientHeight);
                } else {
                    this._pan(-this.keyPanSpeed, 0);
                }
                needsUpdate = true;
                break;
        }

        if (needsUpdate) {
            event.preventDefault();
            this.update();
        }
    }

    // ── Touch ────────────────────────────────────────────────────

    _onTouchStart(event) {
        this._trackPointer(event);

        switch (this._pointers.length) {
            case 1:
                switch (this.touches.ONE) {
                    case TOUCH.ROTATE:
                        if (!this.enableRotate) return;
                        if (this.focusMode === 'data-centre') this._arcballRadius = 0;
                        else this._pivotToSurface(event);
                        this._startRotate();
                        this._rotateStart.set(event.pageX, event.pageY);
                        this._state = _STATE.TOUCH_ROTATE;
                        break;
                    case TOUCH.PAN:
                        if (!this.enablePan) return;
                        this._panStart.set(event.pageX, event.pageY);
                        this._state = _STATE.TOUCH_PAN;
                        break;
                    default:
                        this._state = _STATE.NONE;
                }
                break;

            case 2: {
                switch (this.touches.TWO) {
                    case TOUCH.DOLLY_PAN:
                        if (!this.enableZoom && !this.enablePan) return;
                        this._handleTouchStartDollyPan(event);
                        this._state = _STATE.TOUCH_DOLLY_PAN;
                        break;
                    case TOUCH.DOLLY_ROTATE:
                        if (!this.enableZoom && !this.enableRotate) return;
                        this._handleTouchStartDollyRotate(event);
                        this._state = _STATE.TOUCH_DOLLY_ROTATE;
                        break;
                    default:
                        this._state = _STATE.NONE;
                }
                break;
            }

            default:
                this._state = _STATE.NONE;
        }

        if (this._state !== _STATE.NONE) {
            this.dispatchEvent(_startEvent);
        }
    }

    _onTouchMove(event) {
        this._trackPointer(event);
        const el = this.domElement;

        switch (this._state) {
            case _STATE.TOUCH_ROTATE:
                if (!this.enableRotate) return;
                this._rotateEnd.set(event.pageX, event.pageY);
                this._rotateDelta.subVectors(this._rotateEnd, this._rotateStart).multiplyScalar(this.rotateSpeed);
                this._rotateLeft((2 * Math.PI * this._rotateDelta.x) / el.clientHeight);
                this._rotateUp((2 * Math.PI * this._rotateDelta.y) / el.clientHeight);
                this._rotateStart.copy(this._rotateEnd);
                this.update();
                break;

            case _STATE.TOUCH_PAN:
                if (!this.enablePan) return;
                this._panEnd.set(event.pageX, event.pageY);
                this._panDelta.subVectors(this._panEnd, this._panStart).multiplyScalar(this.panSpeed);
                this._pan(this._panDelta.x, this._panDelta.y);
                this._panStart.copy(this._panEnd);
                this.update();
                break;

            case _STATE.TOUCH_DOLLY_PAN:
                if (this.enableZoom) this._handleTouchMoveDolly(event);
                if (this.enablePan) this._handleTouchMovePan(event);
                this.update();
                break;

            case _STATE.TOUCH_DOLLY_ROTATE:
                if (this.enableZoom) this._handleTouchMoveDolly(event);
                if (this.enableRotate) this._handleTouchMoveRotate(event);
                this.update();
                break;

            default:
                this._state = _STATE.NONE;
        }
    }

    // ── Touch helpers ────────────────────────────────────────────

    _handleTouchStartDollyPan(event) {
        if (this.enableZoom) this._handleTouchStartDolly(event);
        if (this.enablePan) {
            const pos = this._getSecondPointerPosition(event);
            if (pos) {
                this._panStart.set(0.5 * (event.pageX + pos.x), 0.5 * (event.pageY + pos.y));
            }
        }
    }

    _handleTouchStartDollyRotate(event) {
        if (this.enableZoom) this._handleTouchStartDolly(event);
        if (this.enableRotate) {
            const pos = this._getSecondPointerPosition(event);
            if (pos) {
                this._startRotate();
                this._rotateStart.set(0.5 * (event.pageX + pos.x), 0.5 * (event.pageY + pos.y));
            }
        }
    }

    _handleTouchStartDolly(event) {
        const pos = this._getSecondPointerPosition(event);
        if (!pos) return;
        const dx = event.pageX - pos.x;
        const dy = event.pageY - pos.y;
        this._dollyStart.set(0, Math.sqrt(dx * dx + dy * dy));
    }

    _handleTouchMoveDolly(event) {
        const pos = this._getSecondPointerPosition(event);
        if (!pos) return;
        const dx = event.pageX - pos.x;
        const dy = event.pageY - pos.y;
        this._dollyEnd.set(0, Math.sqrt(dx * dx + dy * dy));
        this._dollyDelta.set(0, Math.pow(this._dollyEnd.y / this._dollyStart.y, this.zoomSpeed));
        this._dollyOut(this._dollyDelta.y);
        this._dollyStart.copy(this._dollyEnd);
    }

    _handleTouchMovePan(event) {
        const pos = this._getSecondPointerPosition(event);
        if (!pos) return;
        this._panEnd.set(0.5 * (event.pageX + pos.x), 0.5 * (event.pageY + pos.y));
        this._panDelta.subVectors(this._panEnd, this._panStart).multiplyScalar(this.panSpeed);
        this._pan(this._panDelta.x, this._panDelta.y);
        this._panStart.copy(this._panEnd);
    }

    _handleTouchMoveRotate(event) {
        const pos = this._getSecondPointerPosition(event);
        if (!pos) return;
        this._rotateEnd.set(0.5 * (event.pageX + pos.x), 0.5 * (event.pageY + pos.y));
        this._rotateDelta.subVectors(this._rotateEnd, this._rotateStart).multiplyScalar(this.rotateSpeed);
        const el = this.domElement;
        if (this._arcballRadius > 20) {
            this._rotateLeft(this._rotateDelta.x / this._arcballRadius);
            this._rotateUp(this._rotateDelta.y / this._arcballRadius);
        } else {
            this._rotateLeft((2 * Math.PI * this._rotateDelta.x) / el.clientHeight);
            this._rotateUp((2 * Math.PI * this._rotateDelta.y) / el.clientHeight);
        }
        this._rotateStart.copy(this._rotateEnd);
    }

    // ── Ctrl key tracking (pinch-to-zoom detection) ──────────────

    _interceptCtrlDown(event) {
        if (event.key === 'Control') {
            this._controlActive = true;
            const doc = this.domElement.getRootNode();
            doc.addEventListener('keyup', this._interceptCtrlUp, { passive: true, capture: true });
        }
    }

    _interceptCtrlUp(event) {
        if (event.key === 'Control') {
            this._controlActive = false;
            const doc = this.domElement.getRootNode();
            doc.removeEventListener('keyup', this._interceptCtrlUp, { passive: true, capture: true });
        }
    }

    // ── Pointer bookkeeping ──────────────────────────────────────

    _addPointer(event) {
        this._pointers.push(event.pointerId);
    }

    _removePointer(event) {
        delete this._pointerPositions[event.pointerId];
        const idx = this._pointers.indexOf(event.pointerId);
        if (idx !== -1) this._pointers.splice(idx, 1);
    }

    _trackPointer(event) {
        let pos = this._pointerPositions[event.pointerId];
        if (!pos) {
            pos = new Vector2();
            this._pointerPositions[event.pointerId] = pos;
        }
        pos.set(event.pageX, event.pageY);
    }

    _getSecondPointerPosition(event) {
        const id = event.pointerId === this._pointers[0] ? this._pointers[1] : this._pointers[0];
        return this._pointerPositions[id];
    }

    _onContextMenu(event) {
        if (this.enabled) event.preventDefault();
    }
}

export { PrismOrbitControls };
