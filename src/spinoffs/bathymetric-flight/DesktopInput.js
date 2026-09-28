/**
 * DesktopInput.js — Keyboard + mouse input for bathymetric streaming flight.
 *
 * Binds to a canvas element and drives a FlightNavigation instance.
 * Supports QWERTY and AZERTY layouts via physical key codes.
 * R/F and +/-/=/NumpadAdd/NumpadSubtract control geographic zoom.
 * All listeners are local to the canvas; they do not intercept text fields
 * or other PRISM handlers.
 *
 * @license MIT
 */

// Zoom key groups (multiple physical keys per direction)
const ZOOM_OUT_CODES = new Set(['KeyR', 'Minus', 'NumpadSubtract']);
const ZOOM_IN_CODES  = new Set(['KeyF', 'Equal', 'NumpadAdd']);

/**
 * @param {HTMLCanvasElement} canvas
 * @param {import('./FlightNavigation.js').FlightNavigation} nav
 * @param {Object} callbacks
 * @param {Function} [callbacks.onPauseChange] - (paused: boolean) => void
 * @param {Function} [callbacks.onSpeedChange] - (speed: number) => void
 * @param {Function} [callbacks.onHome]        - () => void
 */
export class DesktopInput {
    constructor(canvas, nav, callbacks = {}) {
        this.canvas = canvas;
        this.nav = nav;
        this.cb = callbacks;

        this._pressed  = new Set();
        this._consumed = new Set();

        this._dragging = false;
        this._lastX = 0;
        this._lastY = 0;

        // Debug mode hands canvas pointer/wheel ownership to OrbitControls.
        this._suspended = false;
        this._pointerAttached = false;

        // Bind handlers
        this._onKeyDown    = this._handleKeyDown.bind(this);
        this._onKeyUp      = this._handleKeyUp.bind(this);
        this._onMouseDown  = this._handleMouseDown.bind(this);
        this._onMouseMove  = this._handleMouseMove.bind(this);
        this._onMouseUp    = this._handleMouseUp.bind(this);
        this._onWheel      = this._handleWheel.bind(this);
        this._onBlur       = this._handleBlur.bind(this);
        this._onVisChange  = this._handleVisibilityChange.bind(this);
        this._onContextMenu = (e) => e.preventDefault();

        // Attach listeners
        document.addEventListener('keydown', this._onKeyDown);
        document.addEventListener('keyup', this._onKeyUp);
        window.addEventListener('blur', this._onBlur);
        document.addEventListener('visibilitychange', this._onVisChange);
        this._attachPointerListeners();
    }

    // ── Pointer listener ownership ────────────────────────────────────

    /** @private */
    _attachPointerListeners() {
        if (this._pointerAttached) return;
        this._pointerAttached = true;
        this.canvas.addEventListener('mousedown', this._onMouseDown);
        document.addEventListener('mousemove', this._onMouseMove);
        document.addEventListener('mouseup', this._onMouseUp);
        this.canvas.addEventListener('wheel', this._onWheel, { passive: false });
        this.canvas.addEventListener('contextmenu', this._onContextMenu);
    }

    /** @private */
    _detachPointerListeners() {
        if (!this._pointerAttached) return;
        this._pointerAttached = false;
        this.canvas.removeEventListener('mousedown', this._onMouseDown);
        document.removeEventListener('mousemove', this._onMouseMove);
        document.removeEventListener('mouseup', this._onMouseUp);
        this.canvas.removeEventListener('wheel', this._onWheel);
        this.canvas.removeEventListener('contextmenu', this._onContextMenu);
    }

    // ── Debug mode suspension ─────────────────────────────────────────

    /**
     * Suspend the flight controls that would fight the Debug-mode
     * observer.  Canvas pointer, wheel and context-menu ownership is
     * released entirely, so the OrbitControls instance is the only
     * consumer of those gestures.  Keyboard stays bound but only F/R
     * (and their +/-/numpad aliases) act: geographic zoom is a
     * diagnostic control that must remain usable while inspecting.
     *
     * Stored speed and pause state are never changed here.
     * @param {boolean} suspended
     */
    setFlightSuspended(suspended) {
        const next = !!suspended;
        if (next === this._suspended) return;
        this._suspended = next;
        if (next) this._detachPointerListeners();
        else this._attachPointerListeners();
    }

    /** True while flight motion input is suspended for Debug mode. */
    get flightSuspended() { return this._suspended; }

    /** Actions that stay live while suspended. @private */
    static _allowedWhileSuspended(action) {
        return action === 'zoomIn' || action === 'zoomOut';
    }

    // ── Key classification ────────────────────────────────────────────

    static _actionFor(code) {
        switch (code) {
            case 'KeyW': return 'speedUp';
            case 'KeyS': return 'speedDown';
            case 'KeyA': return 'left';
            case 'KeyD': return 'right';
            case 'KeyQ': return 'rollLeft';
            case 'KeyE': return 'rollRight';
            case 'ArrowLeft':  return 'yawLeft';
            case 'ArrowRight': return 'yawRight';
            case 'KeyR':           // fall through
            case 'Minus':          // fall through
            case 'NumpadSubtract': return 'zoomOut';
            case 'KeyF':           // fall through
            case 'Equal':          // fall through
            case 'NumpadAdd':      return 'zoomIn';
            case 'Space':  return 'stop';
            case 'Escape': return 'pause';
            case 'Home':   return 'home';
            default: return null;
        }
    }

    // ── Keyboard ──────────────────────────────────────────────────────

    _handleKeyDown(e) {
        const tag = e.target?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

        // Let Ctrl+Shift+R through to browser (hard reload)
        if (e.code === 'KeyR' && e.ctrlKey && e.shiftKey) return;

        const action = DesktopInput._actionFor(e.code);
        if (!action) return;
        e.preventDefault();

        // Debug mode: only geographic zoom passes.  Every other flight
        // action is suspended so it cannot fight the inspection camera
        // or move the geographic reference while inspecting.
        if (this._suspended && !DesktopInput._allowedWhileSuspended(action)) return;

        // Consumed keys are blocked until released (keyup) and re-pressed.
        // After blur, _interruptFlight clears _pressed, so we cannot use
        // _pressed to distinguish a held repeat from a fresh press.
        // Use e.repeat: auto-repeat from a key physically held through
        // blur has repeat=true; a genuine new press has repeat=false.
        if (this._consumed.has(e.code)) {
            if (e.repeat) return;
            this._consumed.delete(e.code);
        }

        // Stale native repeat: key not tracked as pressed.  Block to
        // prevent phantom tap + hold-start after blur or pause/resume
        // cleared _pressed while physical key remained held.
        if (e.repeat && !this._pressed.has(e.code)) return;

        if (action !== 'stop' && action !== 'pause' && action !== 'home') {
            this.nav.unfreeze();
        }

        if (this._pressed.has(e.code)) return; // repeat
        this._pressed.add(e.code);

        switch (action) {
            case 'speedUp':
                this.nav.increaseSpeed();
                this._updateSpeedHold();
                this._notifySpeed();
                break;
            case 'speedDown':
                this.nav.decreaseSpeed();
                this._updateSpeedHold();
                this._notifySpeed();
                break;
            case 'left':      this.nav.setLateral(-1); break;
            case 'right':     this.nav.setLateral(+1); break;
            case 'rollLeft':  this.nav.setRoll(-1); break;
            case 'rollRight': this.nav.setRoll(+1); break;
            case 'yawLeft':   this.nav.setYaw(-1); break;
            case 'yawRight':  this.nav.setYaw(+1); break;
            case 'zoomOut':   this.nav.setZoom(+1); break;
            case 'zoomIn':    this.nav.setZoom(-1); break;
            case 'stop':
                this.nav.stop();
                this._markAllConsumed();
                this._notifySpeed();
                break;
            case 'pause':
                this.nav.togglePause();
                if (this.nav.paused) {
                    // Entering pause: mark all held keys consumed so held
                    // axis inputs don't fire if keys are still down on resume.
                    this._markAllConsumed();
                } else {
                    // Resume: consume ALL keys in _pressed — both held-
                    // through-pause and pressed-during-pause require genuine
                    // release+repress.  Also clears stale _consumed entries
                    // from blur (where _interruptFlight cleared _pressed).
                    this._consumed.clear();
                    for (const code of this._pressed) this._consumed.add(code);
                    this._consumed.add(e.code);  // Escape itself still held
                }
                this.cb.onPauseChange?.(this.nav.paused);
                break;
            case 'home':
                this.nav.goHome();
                this._markAllConsumed();
                this.cb.onHome?.();
                this._notifySpeed();
                break;
        }
    }

    _handleKeyUp(e) {
        const action = DesktopInput._actionFor(e.code);
        if (!action) return;

        // Ignored Ctrl+Shift+R never entered _pressed.  Cleanup must still
        // run (_consumed may hold a stale entry after blur), but the axis
        // recomputation must be skipped to avoid disturbing other held zoom keys.
        const ownedR = e.code !== 'KeyR' || this._pressed.has('KeyR');

        this._pressed.delete(e.code);
        this._consumed.delete(e.code);

        if (!ownedR) return;

        // Suspended: the release bookkeeping above still runs, but only
        // the zoom axis may be recomputed — the other axes are not ours
        // to drive while the Debug-mode observer owns the view.
        if (this._suspended && !DesktopInput._allowedWhileSuspended(action)) return;

        switch (action) {
            case 'speedUp':
            case 'speedDown':
                this._updateSpeedHold();
                break;
            case 'left':
            case 'right':
                this.nav.setLateral(this._liveAxis('KeyA', -1, 'KeyD', +1));
                break;
            case 'rollLeft':
            case 'rollRight':
                this.nav.setRoll(this._liveAxis('KeyQ', -1, 'KeyE', +1));
                break;
            case 'yawLeft':
            case 'yawRight':
                this.nav.setYaw(this._liveAxis('ArrowLeft', -1, 'ArrowRight', +1));
                break;
            case 'zoomOut':
            case 'zoomIn':
                this.nav.setZoom(this._liveZoomAxis());
                break;
        }
    }

    _liveAxis(negCode, negVal, posCode, posVal) {
        const neg = this._pressed.has(negCode) && !this._consumed.has(negCode);
        const pos = this._pressed.has(posCode) && !this._consumed.has(posCode);
        if (neg && !pos) return negVal;
        if (pos && !neg) return posVal;
        return 0;
    }

    /** Compute live speed hold direction from W/S state. */
    _liveSpeedDir() {
        return this._liveAxis('KeyW', +1, 'KeyS', -1);
    }

    /** Start or stop held-speed ramp based on live W/S state. */
    _updateSpeedHold() {
        const dir = this._liveSpeedDir();
        if (dir !== 0) this.nav.startSpeedHold(dir);
        else this.nav.stopSpeedHold();
    }

    /** Compute zoom axis from all live zoom keys. */
    _liveZoomAxis() {
        let out = false, zIn = false;
        for (const c of ZOOM_OUT_CODES) {
            if (this._pressed.has(c) && !this._consumed.has(c)) { out = true; break; }
        }
        for (const c of ZOOM_IN_CODES) {
            if (this._pressed.has(c) && !this._consumed.has(c)) { zIn = true; break; }
        }
        if (out && !zIn) return +1;
        if (zIn && !out) return -1;
        return 0;
    }

    // ── Mouse drag (yaw + pitch) ──────────────────────────────────────

    _handleMouseDown(e) {
        if (e.button !== 0) return;
        this._dragging = true;
        this._lastX = e.clientX;
        this._lastY = e.clientY;
        this.canvas.style.cursor = 'grabbing';
    }

    _handleMouseMove(e) {
        if (!this._dragging) return;
        const dx = e.clientX - this._lastX;
        const dy = e.clientY - this._lastY;
        this._lastX = e.clientX;
        this._lastY = e.clientY;
        this.nav.applyMouseDelta(dx, dy);
    }

    _handleMouseUp(e) {
        if (e.button !== 0) return;
        this._dragging = false;
        this.canvas.style.cursor = 'grab';
    }

    // ── Wheel (speed adjust) ──────────────────────────────────────────

    _handleWheel(e) {
        e.preventDefault();
        this.nav.unfreeze();
        this.nav.adjustSpeedWheel(e.deltaY);
        this._notifySpeed();
    }

    // ── Focus / visibility loss ───────────────────────────────────────

    _handleBlur() {
        // While suspended the flight reference must survive focus loss:
        // dropping transient gesture state is correct, zeroing the stored
        // speed or toggling pause is not — Debug mode restores both on exit.
        if (this._suspended) { this.clearTransientState(); return; }
        this._interruptFlight();
    }

    _handleVisibilityChange() {
        if (!document.hidden) return;
        if (this._suspended) { this.clearTransientState(); return; }
        this._interruptFlight();
    }

    // ── Helpers ───────────────────────────────────────────────────────

    /**
     * Drop transient gesture state — held keys, drag, the speed ramp and
     * the held-axis inputs — without touching the stored signed speed or
     * the pause state.  Keys still physically down are marked consumed,
     * so they need a genuine release + re-press to act after the
     * transition; this is what keeps a key held across a Debug-mode
     * toggle from resurrecting on the other side.
     */
    clearTransientState() {
        for (const code of this._pressed) this._consumed.add(code);
        this._pressed.clear();
        this._dragging = false;
        this.canvas.style.cursor = 'grab';
        this.nav.stopSpeedHold();
        this.nav.setLateral(0);
        this.nav.setZoom(0);
        this.nav.setRoll(0);
        this.nav.setYaw(0);
    }

    _markAllConsumed() {
        for (const code of this._pressed) this._consumed.add(code);
        this._dragging = false;
        this.canvas.style.cursor = 'grab';
    }

    _clearAll() {
        this._pressed.clear();
        this._consumed.clear();
        this._dragging = false;
    }

    _interruptFlight() {
        this.nav.stop();
        this._notifySpeed();
        if (!this.nav.paused) {
            this.nav.togglePause();
            this.cb.onPauseChange?.(true);
        }
        this.nav.setLateral(0);
        this.nav.setZoom(0);
        this.nav.setRoll(0);
        this.nav.setYaw(0);
        this._dragging = false;
        this.canvas.style.cursor = 'grab';
        // Mark all currently-pressed keys as consumed, then clear _pressed.
        // Consumed keys are ignored on the next keydown — this prevents:
        //  (a) Escape held through blur from toggling pause on refocus
        //  (b) Any held key auto-repeat from taking effect after refocus
        // Keys released outside the window never deliver keyup, so _consumed
        // retains stale entries.  A genuine NEW keydown sequence (keyup +
        // keydown) clears consumed in _handleKeyUp, then the new keydown
        // passes through normally.
        for (const code of this._pressed) this._consumed.add(code);
        this._pressed.clear();
    }

    _notifySpeed() {
        this.cb.onSpeedChange?.(this.nav.forwardSpeed);
    }

    // ── Lifecycle ─────────────────────────────────────────────────────

    dispose() {
        document.removeEventListener('keydown', this._onKeyDown);
        document.removeEventListener('keyup', this._onKeyUp);
        window.removeEventListener('blur', this._onBlur);
        document.removeEventListener('visibilitychange', this._onVisChange);
        this._detachPointerListeners();
        this.nav.stopSpeedHold();
        this._clearAll();
    }
}
