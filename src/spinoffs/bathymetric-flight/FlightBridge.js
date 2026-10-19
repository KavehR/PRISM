/**
 * FlightBridge.js — Headset → monitor state sync ("embedded" VR).
 *
 * The Quest renders the flight itself (WebXR in its own browser); the PC
 * renders the same scene for the audience from the same state.  No video:
 * only this state packet crosses the link, through the relay
 * (tools/flight-bridge/relay.mjs) — ws://localhost:8765 on both ends, the
 * Quest reaching the PC through `adb reverse` (USB or wireless adb).
 *
 *   ?bridge=pilot     publish (the headset page)
 *   ?bridge=spectate  follow  (the monitor page)
 *   ?relay=host:port  relay address (default localhost:8765)
 *
 * Packet: one Float64Array(PACKET_LEN), binary frame, one per rendered
 * frame up to 120 Hz — so the relay's packet rate reads as the headset FPS.
 *   0 protocol   1 seq        2 pilot time (ms)
 *   3 geoLat     4 geoLon     5 heading    6 viewScale   7 speed (km/s)
 *   8..10 head position (world)   11..14 head quaternion (world)
 *   15 surface exag  16 depth exag  17 surface mode (0 DEM ramp, 1 imagery, 2 wire)
 *   18 VR world scale  19 paused (0/1)  20 in VR (0/1)
 *   21 selected layer (0 none, 1 undersea, 2 places)  22 feature index
 *   23 spy view full screen (0/1)
 *
 * The spectator applies the geographic state as-is (the terrain must match
 * exactly) and eases the head pose over SMOOTH_TAU_S so network jitter does
 * not reach the big screen.  The selection (fields 21–23) lets the
 * monitor open the same info card and spy view as the headset.
 *
 * @license MIT
 */

import * as THREE from 'three';

const PROTOCOL = 2;
const PACKET_LEN = 24;
const PACKET_LEN_V1 = 21;        // protocol 1: no selection fields (21–23)
const SEND_INTERVAL_MS = 1000 / 125;   // cap ~120 Hz with frame-time slack
const RECONNECT_MS = 1500;
const SMOOTH_TAU_S = 0.06;
const STALE_MS = 2000;           // no packet for this long → "waiting"
const SURFACE_MODES = ['ramp', 'imagery', 'wireframe'];

const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scl = new THREE.Vector3();

export class FlightBridge {
    /**
     * @param {object} opts
     * @param {'pilot'|'spectate'} opts.role
     * @param {string} [opts.relay='localhost:8765']
     * @param {number} [opts.fov=70] spectator camera FOV (degrees)
     */
    constructor({ role, relay = 'localhost:8765', fov = 70 }) {
        this.role = role;
        this.url = `ws://${relay}/?role=${role}`;
        this.ws = null;
        this.connected = false;
        this._disposed = false;
        this._seq = 0;
        this._lastSend = 0;
        this._out = new Float64Array(PACKET_LEN);

        // Spectator state
        this.state = null;               // last received packet (Float64Array copy)
        this._lastRecv = 0;
        this.packets = 0;
        this.camera = new THREE.PerspectiveCamera(fov, 1, 0.02, 200);
        this._poseInit = false;

        /** (status: string) => void — HUD line. */
        this.onStatus = null;
        this._connect();
    }

    get isPilot() { return this.role === 'pilot'; }
    get isSpectator() { return this.role === 'spectate'; }

    /** Spectator: a recent packet is available. */
    get live() {
        return !!this.state && performance.now() - this._lastRecv < STALE_MS;
    }

    _connect() {
        if (this._disposed) return;
        const ws = new WebSocket(this.url);
        ws.binaryType = 'arraybuffer';
        this.ws = ws;
        this._status('connecting…');
        ws.onopen = () => {
            this.connected = true;
            this._status(this.isPilot ? 'publishing' : 'waiting for the headset');
        };
        ws.onmessage = (e) => {
            if (!this.isSpectator || !(e.data instanceof ArrayBuffer)) return;
            const n = e.data.byteLength / 8;
            const v = n >= 1 ? new Float64Array(e.data, 0, 1)[0] : 0;
            let p;
            if (v === PROTOCOL && n === PACKET_LEN) {
                p = new Float64Array(e.data);
            } else if (v === 1 && n === PACKET_LEN_V1) {
                // Older pilot page (cached): flight state only, no selection.
                p = new Float64Array(PACKET_LEN);
                p.set(new Float64Array(e.data));
                p[22] = -1;
            } else {
                this._mismatch = `pilot sends v${v} (${n} values), this page expects v${PROTOCOL}` +
                    ' — reload both pages';
                return;
            }
            this._mismatch = null;
            this._pilotVersion = v;
            this.state = p;
            this._lastRecv = performance.now();
            this.packets++;
        };
        ws.onclose = () => {
            this.connected = false;
            this.ws = null;
            if (this._disposed) return;
            this._status('relay offline — retrying');
            setTimeout(() => this._connect(), RECONNECT_MS);
        };
        ws.onerror = () => { /* onclose follows */ };
    }

    _status(s) {
        if (s !== this._lastStatus) {
            this._lastStatus = s;
            this.onStatus?.(s);
        }
    }

    // ── Pilot ────────────────────────────────────────────────────────

    /**
     * Publish this frame's state (rate-limited).  Call after rendering, so
     * the head camera's matrixWorld is this frame's pose.
     */
    publish({ nav, headCamera, exag, surfaceMode, worldScale, inXR, selection }) {
        if (!this.isPilot || !this.connected || this.ws.bufferedAmount > 4096) return;
        const now = performance.now();
        if (now - this._lastSend < SEND_INTERVAL_MS) return;
        this._lastSend = now;
        headCamera.matrixWorld.decompose(_pos, _quat, _scl);
        const p = this._out;
        p[0] = PROTOCOL; p[1] = ++this._seq; p[2] = now;
        p[3] = nav.geoLat; p[4] = nav.geoLon; p[5] = nav.heading;
        p[6] = nav.viewScale; p[7] = nav.forwardSpeed;
        p[8] = _pos.x; p[9] = _pos.y; p[10] = _pos.z;
        p[11] = _quat.x; p[12] = _quat.y; p[13] = _quat.z; p[14] = _quat.w;
        p[15] = exag.surface; p[16] = exag.depth;
        p[17] = Math.max(0, SURFACE_MODES.indexOf(surfaceMode));
        p[18] = worldScale ?? 1; p[19] = nav.paused ? 1 : 0; p[20] = inXR ? 1 : 0;
        p[21] = selection?.layer ?? 0; p[22] = selection?.fi ?? -1;
        p[23] = selection?.spyFull ? 1 : 0;
        this.ws.send(p.buffer);
    }

    // ── Spectator ────────────────────────────────────────────────────

    /**
     * Apply the latest packet: geographic state onto nav (exact), display
     * settings onto the terrain, head pose onto this.camera (eased).
     * @returns {boolean} true when a live state was applied
     */
    apply({ nav, terrain, dt, aspect }) {
        if (!this.isSpectator) return false;
        const live = this.live;
        this._status(live
            ? `following the headset${this.state[20] ? ' (VR)' : ''}` +
              (this._pilotVersion !== PROTOCOL ? ' — old headset page, reload it for card sync' : '')
            : this._mismatch
                ? this._mismatch
                : (this.connected ? 'waiting for the headset' : 'relay offline — retrying'));
        if (!live) return false;
        const p = this.state;

        nav.geoLat = p[3]; nav.geoLon = p[4]; nav.heading = p[5];
        nav.viewScale = p[6]; nav.forwardSpeed = p[7];
        terrain.setExaggeration(p[15], p[16]);
        const mode = SURFACE_MODES[p[17]] ?? 'ramp';
        if (terrain.surfaceMode !== mode) terrain.setSurfaceMode(mode);

        const cam = this.camera;
        _pos.set(p[8], p[9], p[10]);
        _quat.set(p[11], p[12], p[13], p[14]).normalize();
        if (!this._poseInit) {
            cam.position.copy(_pos);
            cam.quaternion.copy(_quat);
            this._poseInit = true;
        } else {
            const k = 1 - Math.exp(-dt / SMOOTH_TAU_S);
            cam.position.lerp(_pos, k);
            cam.quaternion.slerp(_quat, k);
        }
        // near/far are fitted by main.js (fitCameraFar), like any view camera.
        if (cam.aspect !== aspect) {
            cam.aspect = aspect;
            cam.updateProjectionMatrix();
        }
        cam.updateMatrixWorld();
        return true;
    }

    /**
     * Spectator: the pilot's selection, or null when not live.
     * @returns {{layer:number, fi:number, spyFull:boolean}|null}
     */
    get remoteSelection() {
        if (!this.isSpectator || !this.live) return null;
        const p = this.state;
        return { layer: p[21], fi: p[22], spyFull: p[23] === 1 };
    }

    /** Remote pilot's forward speed, for the HUD. */
    get remoteSpeed() { return this.state ? this.state[7] : 0; }

    dispose() {
        this._disposed = true;
        this.ws?.close();
        this.ws = null;
    }
}
