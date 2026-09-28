/**
 * FlightNavigation.js — Geographic streaming flight with centred camera.
 *
 * The camera stays at a fixed scene position (0, cameraY, 0).  Terrain
 * streams underneath it.  Geographic state (lat, lon, heading, viewScale)
 * drives DEM tile loading and mesh positioning.
 *
 * Coordinate frame: X = east, Y = up, Z = south.
 * Heading: 0 = north, PI/2 = east, PI = south (radians, clockwise from above).
 * Forward/strafe follow the heading in the geographic tangent plane;
 * pitch and roll are visual only — they do not affect movement direction.
 *
 * @license MIT
 */

import * as THREE from 'three';
import { ViewportManager, ZOOM_RATE } from '../../app/ViewportManager.js';

const KM_PER_DEG_LAT = 111.32;

// ── Held-speed ramp configuration ─────────────────────────────────────
// After the initial tap (+/-0.5 km/s), holding W/S ramps speed smoothly.
// Rate starts gentle and increases quadratically to cover 0–1000 in ~7s.
const SPEED_RAMP = {
    delay:    0.30,   // seconds before ramp begins after key-down
    rateMin:  2,      // km/s² at ramp start
    rateMax:  400,    // km/s² at full ramp
    rampTime: 6,      // seconds from rateMin to rateMax (quadratic blend)
};

// Reusable temporaries
const _qDelta = new THREE.Quaternion();
const _axis   = new THREE.Vector3();

export class FlightNavigation {
    /**
     * @param {THREE.PerspectiveCamera} camera
     * @param {Object} [opts]
     * @param {number} [opts.startLat]       - initial latitude (default 42.45)
     * @param {number} [opts.startLon]       - initial longitude (default 6.35)
     * @param {number} [opts.startHeading]   - radians from north (default 0)
     * @param {number} [opts.startViewScale] - longitude degrees visible (default 30)
     * @param {number} [opts.cameraY]        - fixed scene Y (default 2)
     * @param {number} [opts.maxSpeed]       - km/s (default 1000)
     * @param {number} [opts.speedStep]      - km/s per W/S tap (default 0.5)
     * @param {number} [opts.wheelStep]      - km/s per wheel notch (default 0.25)
     * @param {number} [opts.rollSpeed]      - rad/s for Q/E (default 1.0)
     * @param {number} [opts.mouseSensitivity] - rad per pixel (default 0.002)
     * @param {number} [opts.translateSpeed] - km/s for A/D strafe (default 3)
     * @param {number} [opts.zoomRate]       - per-second exponential rate (default 2.0)
     * @param {number} [opts.minViewScale]   - degrees (default 0.5)
     * @param {number} [opts.maxViewScale]   - degrees (default 120)
     * @param {number} [opts.maxDt]          - seconds cap (default 0.1)
     */
    constructor(camera, opts = {}) {
        this.camera = camera;

        // Geographic state
        this.geoLat    = opts.startLat       ?? 42.45;
        this.geoLon    = opts.startLon       ?? 6.35;
        this.heading   = opts.startHeading   ?? 0;
        this.viewScale = opts.startViewScale ?? 30;

        // Fixed camera scene position
        this.cameraY = opts.cameraY ?? 2;
        camera.position.set(0, this.cameraY, 0);

        // Speed state
        this.forwardSpeed  = 0;
        this._lateralInput = 0;   // -1 left / +1 right
        this._zoomInput    = 0;   // -1 in (F) / +1 out (R)
        this._rollInput    = 0;   // -1 left (Q) / +1 right (E)
        this._yawInput     = 0;   // -1 left / +1 right (Arrow keys)

        // Held-speed ramp state: null when idle, {dir, elapsed} when held
        this._speedHold = null;

        // Configuration
        this.maxSpeed         = opts.maxSpeed         ?? 1000;
        this.speedStep        = opts.speedStep        ?? 0.5;
        this.wheelStep        = opts.wheelStep        ?? 0.25;
        this.rollSpeed        = opts.rollSpeed        ?? 1.0;
        this.yawSpeed         = opts.yawSpeed         ?? 1.0;
        this.mouseSensitivity = opts.mouseSensitivity ?? 0.002;
        this.translateSpeed   = opts.translateSpeed   ?? 3;
        this.zoomRate         = opts.zoomRate         ?? 2.0;
        this.minViewScale     = opts.minViewScale     ?? 0.5;
        this.maxViewScale     = opts.maxViewScale     ?? 120;
        this.maxDt            = opts.maxDt            ?? 0.1;

        // Polar latitude limit — GEBCO covers ±90°.  centerOnLatLon
        // clamps row indices at the dataset boundary (no wrap).
        this.latLimit = 90;

        this.paused  = false;
        this._frozen = false;

        // Inspection hold (Debug mode).  Suspends automatic geographic
        // travel and flight-pose integration without zeroing stored
        // speeds or touching `paused` — see setInspecting().
        this._inspecting = false;

        // Explicit camera pitch/roll angles — quaternion reconstructed
        // from these each frame, never accumulated.  No world-Y rotation
        // can enter the camera; heading lives on the terrain pivot only.
        this.pitch = 0;   // radians, negative = look down
        this.roll  = 0;   // radians, negative = bank left

        // Home snapshot
        this._homeLat        = this.geoLat;
        this._homeLon        = this.geoLon;
        this._homeHeading    = this.heading;
        this._homeViewScale  = this.viewScale;
        this._homePitch      = 0;
        this._homeRoll       = 0;
        this._startViewScale = this.viewScale;
    }

    // ── Public API ───────────────────────────────────────────────────

    setHome() {
        this._homeLat       = this.geoLat;
        this._homeLon       = this.geoLon;
        this._homeHeading   = this.heading;
        this._homeViewScale = this.viewScale;
        this._homePitch     = this.pitch;
        this._homeRoll      = this.roll;
    }

    goHome() {
        this.geoLat    = this._homeLat;
        this.geoLon    = this._homeLon;
        this.heading   = this._homeHeading;
        this.viewScale = this._homeViewScale;
        this.pitch     = this._homePitch;
        this.roll      = this._homeRoll;
        this._updateCameraQuaternion();
        this.camera.position.set(0, this.cameraY, 0);
        this.forwardSpeed  = 0;
        this._lateralInput = 0;
        this._zoomInput    = 0;
        this._rollInput    = 0;
        this._yawInput     = 0;
        this._speedHold    = null;
        this._frozen       = false;
        this.paused        = false;
    }

    stop() {
        this.forwardSpeed  = 0;
        this._lateralInput = 0;
        this._zoomInput    = 0;
        this._rollInput    = 0;
        this._yawInput     = 0;
        this._speedHold    = null;
        this._frozen       = true;
    }

    togglePause() {
        this.paused = !this.paused;
        // Zero held-axis inputs and freeze on BOTH pause and resume.
        // On pause: stops all continuous actions.
        // On resume: clears any inputs set while paused (e.g. F held
        // during pause should not start zoom on resume).  Maintained
        // forward speed is preserved — only held-axis inputs are zeroed.
        this._lateralInput = 0;
        this._zoomInput    = 0;
        this._rollInput    = 0;
        this._yawInput     = 0;
        this._speedHold    = null;
        this._frozen       = true;
    }

    unfreeze() { this._frozen = false; }

    // ── Inspection hold (Debug mode) ─────────────────────────────────

    /**
     * Enter or leave the inspection hold.  While held, update() performs
     * no geographic travel and no flight-pose integration, but keeps
     * applying F/R geographic zoom — that is a deliberate diagnostic
     * control and its change is retained when the hold is released.
     *
     * `forwardSpeed`, `paused` and `_frozen` are deliberately untouched
     * so the caller can restore them verbatim; only the transient speed
     * ramp is dropped.
     * @param {boolean} on
     */
    setInspecting(on) {
        this._inspecting = !!on;
        if (this._inspecting) this._speedHold = null;
    }

    /** True while the inspection hold is active. */
    get inspecting() { return this._inspecting; }

    /**
     * Snapshot of everything Debug mode must put back on exit: the
     * geographic reference, heading, camera pose and stored signed speed.
     *
     * `viewScale` is recorded for reference only — restoreReturnState()
     * deliberately does not put it back, because geographic zoom made
     * while inspecting is a deliberate change that must be retained.
     * Terrain exaggeration is owned by TerrainScene and likewise kept.
     * @returns {Object}
     */
    captureReturnState() {
        this.camera.updateMatrixWorld();
        return {
            geoLat:       this.geoLat,
            geoLon:       this.geoLon,
            heading:      this.heading,
            pitch:        this.pitch,
            roll:         this.roll,
            viewScale:    this.viewScale,     // reference only — not restored
            forwardSpeed: this.forwardSpeed,
            paused:       this.paused,
            frozen:       this._frozen,
            camPos:       this.camera.position.clone(),
            camQuat:      this.camera.quaternion.clone(),
            camUp:        this.camera.up.clone(),
        };
    }

    /**
     * Restore a captureReturnState() snapshot.  Held-axis inputs are
     * zeroed and the speed ramp dropped, so flight resumes at the stored
     * signed speed with no accumulated elapsed-time catch-up or jump.
     *
     * The restored quaternion is the pose observed immediately before
     * activation; it equals Rx(pitch)·Rz(roll) for the restored angles,
     * so pitch/roll and the camera quaternion stay consistent.
     * The terrain yaw pivot is not touched here — TerrainScene re-derives
     * it from the restored heading on the next update(), before any render.
     * @param {Object} s - value from captureReturnState()
     */
    restoreReturnState(s) {
        if (!s) return;
        this.geoLat       = s.geoLat;
        this.geoLon       = s.geoLon;
        this.heading      = s.heading;
        this.pitch        = s.pitch;
        this.roll         = s.roll;
        this.forwardSpeed = s.forwardSpeed;
        this.paused       = s.paused;
        this._frozen      = s.frozen;

        this._lateralInput = 0;
        this._zoomInput    = 0;
        this._rollInput    = 0;
        this._yawInput     = 0;
        this._speedHold    = null;

        this.camera.up.copy(s.camUp);
        this.camera.quaternion.copy(s.camQuat);
        this.camera.position.copy(s.camPos);
        this.camera.updateMatrixWorld();
    }

    increaseSpeed() {
        if (this._frozen) return;
        this.forwardSpeed = Math.min(this.maxSpeed,
            this.forwardSpeed + this.speedStep);
    }

    decreaseSpeed() {
        if (this._frozen) return;
        this.forwardSpeed = Math.max(-this.maxSpeed,
            this.forwardSpeed - this.speedStep);
    }

    adjustSpeedWheel(deltaY) {
        if (this._frozen) return;
        const sign = deltaY > 0 ? -1 : 1;
        this.forwardSpeed = Math.max(-this.maxSpeed, Math.min(this.maxSpeed,
            this.forwardSpeed + sign * this.wheelStep));
    }

    /** Start held-speed ramp in direction +1 (up) or -1 (down). */
    startSpeedHold(dir) {
        if (this._frozen || this.paused) return;
        // Same direction already active — keep accumulated elapsed
        if (this._speedHold && this._speedHold.dir === dir) return;
        // Direction change restarts ramp from delay
        this._speedHold = { dir, elapsed: 0 };
    }

    /** Stop held-speed ramp. */
    stopSpeedHold() { this._speedHold = null; }

    /**
     * Analytic integral of the quadratic ramp rate over [a, b] in active
     * time (seconds since delay ended).  Returns total km/s delta.
     *
     * Rate r(t) = R0 + (R1-R0)*(t/T)²  for t < T,  R1  for t >= T.
     * ∫r(t)dt  = R0*(c-a) + (R1-R0)/(3T²)*(c³-a³)  on [a, min(b,T)]
     *          + R1*(b-T)  if b > T.
     */
    _speedRampDelta(a, b) {
        const { rateMin: R0, rateMax: R1, rampTime: T } = SPEED_RAMP;
        if (a >= T) return R1 * (b - a);
        const c  = Math.min(b, T);
        const dR = R1 - R0;
        let total = R0 * (c - a) + dR / (3 * T * T) * (c * c * c - a * a * a);
        if (b > T) total += R1 * (b - T);
        return total;
    }

    setLateral(v) {
        if (this._frozen && v !== 0) return;
        this._lateralInput = v;
    }

    /** Set zoom input: -1 = zoom in (F/+), +1 = zoom out (R/-), 0 = released. */
    setZoom(v) {
        if (this._frozen && v !== 0) return;
        this._zoomInput = v;
    }

    setRoll(v) {
        if (this._frozen && v !== 0) return;
        this._rollInput = v;
    }

    /** Set keyboard yaw: -1 = left, +1 = right, 0 = released. */
    setYaw(v) {
        if (this._frozen && v !== 0) return;
        this._yawInput = v;
    }

    // ── Mouse: heading (geographic), pitch around camera-local X ─────

    applyMouseDelta(dx, dy) {
        if (this.paused) return;
        if (dx !== 0) {
            this.heading += dx * this.mouseSensitivity;
        }
        if (dy !== 0) {
            this.pitch -= dy * this.mouseSensitivity;
            this._updateCameraQuaternion();
        }
    }

    // ── Frame update ─────────────────────────────────────────────────

    /**
     * Apply held F/R zoom input to viewScale using the shared exponential
     * zoom factor — the same ViewportManager.zoomFactor() the main
     * viewport uses, with the flight's own rate and frame-rate-independent
     * dt.  Shared by normal flight and the inspection hold.
     * @param {number} dt - clamped seconds
     * @private
     */
    _applyZoomInput(dt) {
        if (this._zoomInput === 0) return;
        const factor = ViewportManager.zoomFactor(this._zoomInput, this.zoomRate, dt);
        this.viewScale = Math.max(this.minViewScale,
            Math.min(this.maxViewScale, this.viewScale * factor));
    }

    /** @returns {boolean} true if held-speed ramp changed speed this frame. */
    update(dt) {
        dt = Math.min(dt, this.maxDt);

        // Inspection hold (Debug mode): no travel, no pose integration.
        // Geographic zoom still runs through its normal pipeline so F/R
        // keeps its deliberate scale/detail effect while inspecting.
        // Stored signed speed is left exactly as it was.
        if (this._inspecting) {
            this._applyZoomInput(dt);
            return false;
        }

        if (this.paused) return false;

        // Held-speed ramp — analytic integral over active portion of dt
        let speedChanged = false;
        if (this._speedHold) {
            const e0 = this._speedHold.elapsed;
            this._speedHold.elapsed += dt;
            const a = Math.max(0, e0 - SPEED_RAMP.delay);
            const b = Math.max(0, this._speedHold.elapsed - SPEED_RAMP.delay);
            if (b > a) {
                const delta = this._speedHold.dir * this._speedRampDelta(a, b);
                const prev = this.forwardSpeed;
                this.forwardSpeed = Math.max(-this.maxSpeed, Math.min(this.maxSpeed,
                    this.forwardSpeed + delta));
                if (this.forwardSpeed !== prev) speedChanged = true;
            }
        }

        // Keyboard yaw (geographic heading — terrain parent rotates visually)
        if (this._yawInput !== 0) {
            this.heading += this._yawInput * this.yawSpeed * dt;
        }

        // Roll (explicit angle — no quaternion accumulation)
        if (this._rollInput !== 0) {
            this.roll -= this._rollInput * this.rollSpeed * dt;
            this._updateCameraQuaternion();
        }

        // Zoom (shared with the inspection hold — see _applyZoomInput)
        this._applyZoomInput(dt);

        // Geographic translation in heading tangent plane
        // Use canonical latitude for cos-lat metric (periodic, always in [-90,90])
        const cosLat    = Math.cos(this.canonLat * Math.PI / 180);
        const kmPerDLon = KM_PER_DEG_LAT * Math.max(cosLat, 0.01);

        // Forward along heading (maintained speed)
        if (this.forwardSpeed !== 0) {
            const km  = this.forwardSpeed * dt;
            const cosH = Math.cos(this.heading);
            const sinH = Math.sin(this.heading);
            this.geoLat += (km * cosH) / KM_PER_DEG_LAT;
            this.geoLon += (km * sinH) / kmPerDLon;
        }

        // Strafe perpendicular (right = heading + PI/2, held-only)
        if (this._lateralInput !== 0) {
            const km  = this._lateralInput * this.translateSpeed * dt;
            const cosH = Math.cos(this.heading);
            const sinH = Math.sin(this.heading);
            this.geoLat += (-km * sinH) / KM_PER_DEG_LAT;
            this.geoLon += ( km * cosH) / kmPerDLon;
        }

        // Continuous coordinates: no clamping or wrapping.
        // The DEM renderer canonicalizes source addressing per-pixel
        // (shader Y-wrap), preserving lattice phase at all zoom levels.
        // HUD display uses canonLon/canonLat getters below.

        // Camera stays fixed
        this.camera.position.set(0, this.cameraY, 0);
        return speedChanged;
    }

    // ── Quaternion reconstruction ────────────────────────────────────

    /**
     * Reconstruct camera quaternion from explicit pitch and roll.
     * qCamera = Rx(pitch) * Rz(roll).  The product never contains a
     * world-Y rotation, so the camera cannot acquire an independent
     * geographic heading regardless of the order of pitch/roll changes.
     */
    _updateCameraQuaternion() {
        _qDelta.setFromAxisAngle(_axis.set(1, 0, 0), this.pitch);
        this.camera.quaternion.copy(_qDelta);
        _qDelta.setFromAxisAngle(_axis.set(0, 0, 1), this.roll);
        this.camera.quaternion.multiply(_qDelta);
    }

    // ── Canonical coordinate accessors (for HUD / cos-lat metric) ──

    /** Canonical longitude in [-180, 180). */
    get canonLon() {
        return ((this.geoLon % 360) + 540) % 360 - 180;
    }

    /** Canonical latitude in [-90, 90] for cos-lat metric. */
    get canonLat() {
        // 180° periodic repeat: mod into [-90,90]
        const t = ((90 - this.geoLat) % 180 + 180) % 180;
        return 90 - t;
    }

    // ── State query ──────────────────────────────────────────────────

    getState() {
        return {
            lat: this.geoLat,
            lon: this.geoLon,
            heading: this.heading,
            viewScale: this.viewScale,
            speed: this.forwardSpeed,
        };
    }
}
