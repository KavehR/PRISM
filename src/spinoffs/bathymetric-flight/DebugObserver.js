/**
 * DebugObserver.js — Reversible "Debug mode" inspection camera.
 *
 * An observation tool, not a visual correction: it lets the scene be
 * looked at from anywhere, including from outside the finite circular
 * sheet, without altering how the scene is built.
 *
 * Ownership model — the flight camera is never handed to OrbitControls.
 * A dedicated observer PerspectiveCamera is driven by the stock
 * three/addons OrbitControls addon; the flight camera keeps its pose and
 * stays the logical geographic reference that TerrainScene uses for the
 * frustum footprint and DEM level selection.  Inspection therefore
 * cannot become geographic travel, a signed-speed change, an F/R zoom or
 * streaming centred on the observer.
 *
 * Enter:  capture the flight return state (before any controls exist) →
 *         suspend conflicting flight input → hold flight integration
 *         (F/R geographic zoom stays live) → place the observer at the
 *         viewpoint the last inspection ended on, or at the currently
 *         rendered flight viewpoint on the first activation →
 *         construct OrbitControls on the observer only.
 * Exit:   release control ownership → restore the captured flight
 *         reference and camera pose → resume the preserved signed speed
 *         with no elapsed-time catch-up.
 *
 * Deliberate changes made while inspecting — geographic F/R zoom and the
 * independent topographic/bathymetric exaggerations — are retained.
 *
 * The inspection viewpoint itself is likewise retained across toggles,
 * held separately from the flight camera so the two never contaminate
 * each other.  It is session-scoped: a reload starts from the flight
 * viewpoint again, and resetView() forces that on demand.
 *
 * While inspecting, a stock THREE.CameraHelper draws the flight camera's
 * vision cone — exact fov, aspect, near and world pose, truncated in
 * drawn depth only (see gizmoRange) so it stays readable against the
 * finite sheet.  It is bound to a proxy camera, never to the flight
 * camera, so the helper can never write to it.
 *
 * The terrain is never translated or recentred to follow the observer,
 * and the terrain yaw pivot is left to TerrainScene: it is re-derived
 * from nav.heading on the next update(), which runs before any render.
 *
 * @license MIT
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// Orbit target guards (scene units).  The target is a point on the Y=0
// datum plane — the plane the flight is anchored to — not a query of the
// GPU-displaced surface.  No terrain picking or height query is implied.
const MIN_TARGET_DIST = 0.5;
const DEFAULT_SUPPORT_RADIUS = 36;

// Flight-camera gizmo palette.  The visually dominant lines are the four
// near→far side edges and the far rectangle, which stock CameraHelper
// draws in its `frustum` colour — so that is the bright one.  `cone` and
// `up` sit on the near plane and are sub-pixel at near = 0.02.
const GIZMO_COLORS = {
    frustum: new THREE.Color(0x44ddff),   // cone body + far rectangle
    cone:    new THREE.Color(0x44ddff),   // apex → near corners
    up:      new THREE.Color(0xffbb44),   // up/roll indicator
    target:  new THREE.Color(0xff5577),   // centre ray — where it is aimed
    cross:   new THREE.Color(0x557799),   // near/far crosshairs
};

// Reusable temporaries (avoid allocation on each activation)
const _dir       = new THREE.Vector3();
const _seedPos   = new THREE.Vector3();
const _seedTarget = new THREE.Vector3();

export class DebugObserver {
    /**
     * @param {Object} deps
     * @param {THREE.PerspectiveCamera} deps.flightCamera - normal-flight camera (never orbited)
     * @param {HTMLCanvasElement} deps.domElement - renderer canvas
     * @param {import('./FlightNavigation.js').FlightNavigation} deps.nav
     * @param {import('./DesktopInput.js').DesktopInput} deps.input
     * @param {import('./TerrainScene.js').TerrainScene} deps.terrain
     * @param {THREE.Scene} deps.scene - scene the flight-camera gizmo is added to
     * @param {number} [deps.supportRadius] - finite sheet radius in scene units
     * @param {number} [deps.gizmoRange] - drawn depth of the vision cone
     */
    constructor({ flightCamera, domElement, nav, input, terrain, scene,
                  supportRadius, gizmoRange }) {
        this.flightCamera = flightCamera;
        this.domElement   = domElement;
        this.nav          = nav;
        this.input        = input;
        this.terrain      = terrain;
        this.scene        = scene ?? null;
        this.supportRadius = Number.isFinite(supportRadius) && supportRadius > 0
            ? supportRadius
            : DEFAULT_SUPPORT_RADIUS;

        // Depth the vision cone is DRAWN to.  Not the flight camera's real
        // far distance — that is left untouched at its normal-flight value
        // and is far beyond the finite sheet, which would put the far
        // rectangle several times the sheet's size off-screen and make the
        // gizmo unreadable.  fov, aspect, near and pose are always exact;
        // only the drawn depth is truncated.  Change with setGizmoRange().
        this.gizmoRange = Number.isFinite(gizmoRange) && gizmoRange > 0
            ? gizmoRange
            : this.supportRadius;

        this._active   = false;
        this._observer = null;   // lazily created once, reused across toggles
        this._controls = null;   // one instance per activation, disposed on exit
        this._saved    = null;   // flight return state captured at activation
        this._gizmo    = null;   // THREE.CameraHelper for the flight camera
        this._gizmoCam = null;   // proxy carrying the truncated far distance

        // Last inspection viewpoint {pos, quat, target}, kept so that
        // re-checking Debug mode resumes where it left off rather than
        // snapping back to the flight camera.  Independent of the flight
        // camera, session-scoped, never persisted across a reload.
        this._lastView = null;

        /** Optional callback: (active: boolean) => void */
        this.onChange = null;
    }

    // ── Query ─────────────────────────────────────────────────────────

    /** True while inspection is active. */
    get active() { return this._active; }

    /**
     * The camera the scene must be rendered with, or null when normal
     * flight owns the view.
     * @returns {THREE.PerspectiveCamera|null}
     */
    get camera() { return this._active ? this._observer : null; }

    /**
     * The flight camera's vision-cone gizmo, or null before first use.
     * Exposed so it can be hidden from the console without leaving
     * inspection: `_flightApp.debugObserver.cameraGizmo.visible = false`.
     * @returns {THREE.CameraHelper|null}
     */
    get cameraGizmo() { return this._gizmo; }

    /**
     * Change the depth the vision cone is drawn to (scene units).  Pass
     * the flight camera's real far distance to see the true frustum.
     * @param {number} range
     */
    setGizmoRange(range) {
        if (!Number.isFinite(range) || range <= 0) return;
        this.gizmoRange = range;
        this._syncGizmo();
    }

    /** True once an inspection viewpoint has been remembered. */
    get hasStoredView() { return this._lastView !== null; }

    /**
     * Forget the remembered inspection viewpoint, so inspection starts
     * from the flight camera again.  Applied immediately when inspection
     * is already active — the escape hatch after orbiting somewhere
     * useless.  Does not touch the flight state.
     */
    resetView() {
        this._lastView = null;
        if (!this._active) return;
        this._seedFromFlightCamera(_seedTarget);
        this._controls.target.copy(_seedTarget);
        this._controls.update();
    }

    // ── Enter ─────────────────────────────────────────────────────────

    /** Enter inspection.  Idempotent. */
    enable() {
        if (this._active) return;

        // 1 — Capture the return state first.  Nothing below may run
        //     before this: OrbitControls' constructor calls update(),
        //     and the observer seeding reads the live flight pose.
        this._saved = this.nav.captureReturnState();

        // 2 — Hand over input ownership and hold flight integration.
        //     Transient held-key / drag state is dropped at the
        //     transition; stored signed speed and pause state are not.
        this.input.clearTransientState();
        this.input.setFlightSuspended(true);
        this.nav.setInspecting(true);

        // 3 — Observer projection always tracks the flight camera,
        //     including the normal-flight far distance.  The VIEWPOINT
        //     does not — see step 4.
        const obs = this._ensureObserver();
        const src = this.flightCamera;
        src.updateMatrixWorld();
        obs.fov    = src.fov;
        obs.aspect = src.aspect;
        obs.near   = src.near;
        // Starting far only.  The render loop fits the far plane of
        // whichever camera is rendering to the whole displaced support,
        // so the observer is not sliced when it orbits outside the sheet.
        obs.far    = src.far;
        obs.updateProjectionMatrix();

        // 4 — Viewpoint and orbit target, decided before any controls
        //     exist: OrbitControls' constructor runs its own update()
        //     against the default (0,0,0) target, which lookAt()s the
        //     observer and would otherwise corrupt what is read here.
        //
        //     Re-entering resumes the viewpoint the last inspection ended
        //     on, independently of the flight camera.  That is meaningful
        //     because the world frame is stable: the flight camera never
        //     leaves (0, cameraY, 0) and the sheet stays centred on the
        //     origin — geographic travel moves the terrain, not the camera
        //     — so a stored world pose means the same thing every time.
        if (this._lastView) {
            obs.position.copy(this._lastView.pos);
            obs.quaternion.copy(this._lastView.quat);
            _seedTarget.copy(this._lastView.target);
            obs.updateMatrixWorld();
        } else {
            // First activation of the session: start from the currently
            // rendered flight viewpoint.
            this._seedFromFlightCamera(_seedTarget);
        }
        _seedPos.copy(obs.position);

        // 5 — Stock OrbitControls, default mouse mappings, observer only.
        //     Re-seat the position the constructor's default-target update()
        //     nudged, install the real target, then re-aim once.
        this._controls = new OrbitControls(obs, this.domElement);
        obs.position.copy(_seedPos);
        this._controls.target.copy(_seedTarget);
        this._controls.update();

        // 6 — Render-time camera for the scene (the footprint/LOD
        //     reference inside TerrainScene stays the flight camera).
        this.terrain.setViewCamera(obs);

        // 7 — Show where the flight camera is and what it sees.  The
        //     gizmo lives in world space like the flight camera itself:
        //     heading is on the terrain yaw pivot, so the cone holds a
        //     fixed world direction while the sheet rotates beneath it.
        this._ensureGizmo();
        this._syncGizmo();
        if (this._gizmo) this._gizmo.visible = true;

        this.domElement.style.cursor = 'default';
        this._active = true;
        this.onChange?.(true);
    }

    // ── Exit ──────────────────────────────────────────────────────────

    /** Leave inspection and return to flight.  Idempotent. */
    disable() {
        if (!this._active) return;
        this._active = false;

        // 1 — Remember where inspection was left, so re-checking resumes
        //     this viewpoint instead of snapping back to the flight
        //     camera.  Read before the controls are torn down: the orbit
        //     target lives on the controls, and without it OrbitControls'
        //     lookAt() would re-aim the restored position elsewhere.
        //     Session-scoped only — cleared by dispose() and by reload.
        if (this._controls && this._observer) {
            if (!this._lastView) {
                this._lastView = {
                    pos:    new THREE.Vector3(),
                    quat:   new THREE.Quaternion(),
                    target: new THREE.Vector3(),
                };
            }
            this._lastView.pos.copy(this._observer.position);
            this._lastView.quat.copy(this._observer.quaternion);
            this._lastView.target.copy(this._controls.target);
        }

        // 2 — Release control ownership.  dispose() → disconnect()
        //     removes every listener the addon added and restores the
        //     canvas touch-action it set on connect.
        if (this._controls) {
            this._controls.enabled = false;
            this._controls.dispose();
            this._controls = null;
        }
        this.terrain.setViewCamera(null);
        if (this._gizmo) this._gizmo.visible = false;

        // 3 — Discard the observer pose; restore the flight reference,
        //     heading, camera pose and stored signed speed.  Geographic
        //     zoom and exaggeration changed while inspecting are kept.
        this.nav.setInspecting(false);
        this.nav.restoreReturnState(this._saved);
        this._saved = null;

        // 4 — Give input ownership back, then drop transient state again
        //     so keys or gestures held during inspection do not resurrect.
        this.input.setFlightSuspended(false);
        this.input.clearTransientState();

        this.domElement.style.cursor = 'grab';
        this.onChange?.(false);
    }

    /** @param {boolean} on */
    setActive(on) { if (on) this.enable(); else this.disable(); }

    // ── Per-frame ─────────────────────────────────────────────────────

    /**
     * Called from the existing single RAF loop.  No-op unless active.
     * The observer mirrors the flight camera's aspect, which the shared
     * resize handler keeps current — so a resize during inspection can
     * never leave either camera on a stale viewport aspect.
     */
    update() {
        if (!this._active) return;
        const obs = this._observer;
        const src = this.flightCamera;
        if (obs.aspect !== src.aspect) {
            obs.aspect = src.aspect;
            obs.updateProjectionMatrix();
        }
        this._controls.update();
        this._syncGizmo();
    }

    // ── Lifecycle ─────────────────────────────────────────────────────

    /** Idempotent teardown through the existing app lifecycle. */
    dispose() {
        this.disable();
        if (this._gizmo) {
            this._gizmo.removeFromParent();
            this._gizmo.dispose();      // own geometry + material only
            this._gizmo = null;
        }
        this._gizmoCam = null;
        this._observer = null;   // plain camera — holds no GPU resources
        this._saved = null;
        this._lastView = null;
        this.onChange = null;
    }

    // ── Internals ─────────────────────────────────────────────────────

    /** @returns {THREE.PerspectiveCamera} @private */
    _ensureObserver() {
        if (!this._observer) {
            const src = this.flightCamera;
            this._observer = new THREE.PerspectiveCamera(
                src.fov, src.aspect, src.near, src.far);
            this._observer.name = 'debug-observer';
            // World up for stock OrbitControls.  Set once: the addon reads
            // object.up but never writes it, so any flight roll is simply
            // flattened by its lookAt() — the addon's own behaviour, left
            // alone.  The original roll is in _saved and returns on exit.
            this._observer.up.set(0, 1, 0);
        }
        return this._observer;
    }

    /**
     * Point the observer at the currently rendered flight viewpoint and
     * pick a matching orbit target.  Heading lives on the terrain yaw
     * pivot and pitch/roll on the flight camera, so the flight camera's
     * world pose IS the rendered viewpoint — copying it applies the
     * heading exactly once and rotates nothing in the scene.
     *
     * Used on the first activation and by resetView(); a later activation
     * resumes the stored viewpoint instead.
     * @param {THREE.Vector3} outTarget - receives the orbit target
     * @private
     */
    _seedFromFlightCamera(outTarget) {
        const obs = this._observer;
        const src = this.flightCamera;
        src.updateMatrixWorld();
        src.getWorldPosition(obs.position);
        src.getWorldQuaternion(obs.quaternion);
        obs.updateMatrixWorld();
        this._computeOrbitTarget(outTarget);
    }

    /**
     * Create the flight-camera vision cone once and add it to the scene.
     *
     * Stock THREE.CameraHelper, bound to a proxy PerspectiveCamera rather
     * than to the flight camera itself: the proxy carries the same fov,
     * aspect, near and world pose but a truncated far (see gizmoRange), so
     * the cone stays readable at the scale of the finite sheet.  Binding a
     * proxy also means the helper can never write to the flight camera.
     * @private
     */
    _ensureGizmo() {
        if (this._gizmo || !this.scene) return;

        const src = this.flightCamera;
        this._gizmoCam = new THREE.PerspectiveCamera(
            src.fov, src.aspect, src.near, this.gizmoRange);
        this._gizmoCam.name = 'flight-camera-gizmo-proxy';
        this._gizmoCam.updateProjectionMatrix();
        this._gizmoCam.updateMatrixWorld(true);

        const g = new THREE.CameraHelper(this._gizmoCam);
        g.name = 'flight-camera-gizmo';
        g.setColors(GIZMO_COLORS.frustum, GIZMO_COLORS.cone,
                    GIZMO_COLORS.up, GIZMO_COLORS.target, GIZMO_COLORS.cross);
        // Same convention as the factory's debug marker: always visible,
        // drawn after the depth-clear sentinel so terrain cannot hide it.
        g.material.depthTest = false;
        g.material.transparent = true;
        g.renderOrder = 9997;
        g.frustumCulled = false;
        g.visible = false;
        this.scene.add(g);
        this._gizmo = g;
    }

    /**
     * Track the flight camera's live fov/aspect/near and world pose.
     * CameraHelper holds `camera.matrixWorld` by reference, so refreshing
     * the proxy's world matrix moves the gizmo; the line geometry itself
     * only needs rebuilding when the projection actually changes.
     * @private
     */
    _syncGizmo() {
        const g = this._gizmo;
        if (!g) return;

        const cam = this._gizmoCam;
        const src = this.flightCamera;
        src.updateMatrixWorld();

        let projDirty = false;
        if (cam.fov    !== src.fov)         { cam.fov    = src.fov;         projDirty = true; }
        if (cam.aspect !== src.aspect)      { cam.aspect = src.aspect;      projDirty = true; }
        if (cam.near   !== src.near)        { cam.near   = src.near;        projDirty = true; }
        if (cam.far    !== this.gizmoRange) { cam.far    = this.gizmoRange; projDirty = true; }

        src.getWorldPosition(cam.position);
        src.getWorldQuaternion(cam.quaternion);
        cam.updateMatrixWorld(true);
        g.matrixWorldNeedsUpdate = true;

        if (projDirty) {
            cam.updateProjectionMatrix();
            g.update();
        }
    }

    /**
     * Finite orbit target from existing scene information: where the
     * current view direction crosses the Y=0 datum plane, clamped into
     * the finite circular support and to a minimum distance.  Falls back
     * to the sheet centre when the view is at or above the horizon.
     *
     * This is a datum-plane aim point, deliberately not an intersection
     * with the GPU-displaced surface — no terrain picking, no height
     * query, and no raycast against the undisplaced CPU plane.
     *
     * @param {THREE.Vector3} out
     * @private
     */
    _computeOrbitTarget(out) {
        const cam = this._observer;
        const R = this.supportRadius;

        _dir.set(0, 0, -1).applyQuaternion(cam.quaternion).normalize();

        let t = R;
        if (_dir.y < -1e-4 && cam.position.y > 0) {
            t = Math.min(-cam.position.y / _dir.y, R);
        }
        t = Math.max(t, MIN_TARGET_DIST);

        out.copy(cam.position).addScaledVector(_dir, t);
        out.y = 0;   // datum plane

        // Keep the pivot inside the finite sheet
        const horiz = Math.hypot(out.x, out.z);
        if (horiz > R) {
            const k = R / horiz;
            out.x *= k;
            out.z *= k;
        }
        return out;
    }
}
