/**
 * SpyView.js — Orbiting 3D preview of the selected undersea feature.
 *
 * Rendering: the spy scene is drawn into a scissored rectangle of the SAME
 * WebGL canvas, lined up under a transparent window in the details card
 * (FeatureLabels card.spy).  No second context, no render-target readback:
 * one extra scissored draw per frame.  Fullscreen is the same draw with the
 * rectangle animated out to the whole canvas; the card moves to a side
 * panel above it and stays readable.
 *
 * Terrain: a dedicated TerrainScene (own DEMTileRenderer, 2048 mosaic, own
 * THREE.Scene) centred on the feature, so the flight's streaming is never
 * disturbed.  It flies the flight's DEM and imagery drape and follows its
 * surface mode and exaggerations.
 *
 * Framing: the feature's framing circle (details.json `spy`: centre, radius
 * km, relief range — tools/undersea_features_build.mjs) is mapped to
 * FRAME_SCENE_R scene units, i.e. view scale S = SCENE_EXTENT · r° /
 * FRAME_SCENE_R.  Vertical gain S_ref / S keeps the relief proportion the
 * flight shows at its reference scale.  The camera orbits at 45° down and
 * is pulled back until the bounding sphere of framing circle + displaced
 * relief fits the narrower field of view.
 *
 * Modes: closed → small ⇄ (entering → full → leaving).  The flight is
 * frozen and not rendered only in `full` (flightFrozen).
 *
 * VR: the headset cannot see the monitor canvas, so renderToTarget() draws
 * the same orbit into a WebGLRenderTarget shown on the hand panel
 * (XRPanel).  Only `small` is used there; XRPanel owns VR fullscreen.
 *
 * @license MIT
 */

import * as THREE from 'three';
import { TerrainScene } from './TerrainScene.js';

const SPY_MOSAIC     = 2048;
const SPY_RADIUS     = 26;           // clip disk, scene units
const FRAME_SCENE_R  = 8;            // framing radius, scene units (disk shows ~3× context)
const KM_PER_DEG     = 111.32;
const FOV_DEG        = 40;
const PITCH          = Math.PI / 4;  // 45° down onto the feature centre
const ORBIT_PERIOD_S = 40;
const FIT_MARGIN     = 1.04;
const TRANSITION_MS  = 550;
const BACKGROUND     = 0x060612;

const _size = new THREE.Vector2();
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export class SpyView {
    /**
     * @param {object} opts
     * @param {THREE.WebGLRenderer} opts.renderer
     * @param {TerrainScene} opts.flightTerrain  source of DEM, drape, surface mode, exaggeration
     * @param {object} opts.card                 FeatureLabels card (needs .root, .spy)
     * @param {number} opts.refViewScale         flight reference scale (terrain.supportRefViewScale)
     */
    constructor({ renderer, flightTerrain, card, refViewScale }) {
        this.renderer = renderer;
        this.flight = flightTerrain;
        this.card = card;
        this.hole = card.spy;
        this.statusEl = this.hole.querySelector('.uf-spy-status');
        this.refViewScale = refViewScale;

        this.scene = new THREE.Scene();
        this.scene.background = new THREE.Color(BACKGROUND);
        this.camera = new THREE.PerspectiveCamera(FOV_DEG, 16 / 9, 0.01, 1000);
        this._blank = new THREE.Scene();
        this._blank.background = this.scene.background;

        this.terrain = null;
        this._initPromise = null;
        this._target = null;
        this._ready = false;
        this._angle = 0;
        this._mode = 'closed';
        this._rect = null;           // current draw rect, CSS px, top-left origin
        this._holeRect = null;       // measured window rect, clipped to the card
        this._from = null;
        this._to = null;
        this._t0 = 0;
        this._disposed = false;
        /** Refuses open() while set. */
        this.disabled = false;

        /** (mode) => void — main.js suspends / resumes flight input. */
        this.onModeChange = null;

        this.closeBtn = document.createElement('button');
        this.closeBtn.id = 'spy-close';
        this.closeBtn.title = 'Back to the flight (Esc)';
        this.closeBtn.textContent = '×';
        document.body.appendChild(this.closeBtn);

        this._onHoleClick = () => { if (this._mode === 'small' && this._ready) this.enterFullscreen(); };
        this._onCloseClick = () => this.exitFullscreen();
        this._onKey = (e) => {
            if (e.code !== 'Escape') return;
            if (this._mode === 'full' || this._mode === 'entering') {
                e.stopPropagation();
                this.exitFullscreen();
            }
        };
        this.hole.addEventListener('click', this._onHoleClick);
        this.closeBtn.addEventListener('click', this._onCloseClick);
        // Capture phase: runs before DesktopInput's document listener.
        document.addEventListener('keydown', this._onKey, true);
    }

    get mode() { return this._mode; }
    get active() { return this._mode !== 'closed'; }
    /** Terrain around the target is committed and drawable. */
    get ready() { return this._ready; }
    /** True while the spy owns the whole canvas — skip the flight entirely. */
    get flightFrozen() { return this._mode === 'full'; }
    /** True from the start of entering to the end of leaving. */
    get inputHeld() { return this._mode === 'entering' || this._mode === 'full' || this._mode === 'leaving'; }

    // ── Feature selection ────────────────────────────────────────────

    /**
     * Frame a feature.  `spy` is the details.json framing record.
     * @param {{lat:number, lon:number, r:number, zMin:number, zMax:number}} spy
     */
    open(spy) {
        if (this._disposed || this.disabled || !spy) return;
        const rDeg = spy.r / KM_PER_DEG;
        const S = TerrainScene.sceneExtent * rDeg / FRAME_SCENE_R;
        const same = this._target && this._target.lat === spy.lat && this._target.lon === spy.lon;
        this._target = {
            lat: spy.lat, lon: spy.lon, S,
            gain: this.refViewScale / S,
            zMin: spy.zMin, zMax: spy.zMax,
        };
        if (!same) {
            this._ready = false;
            this._angle = 0;
        }
        if (this._mode === 'closed') this._setMode('small');
        this._setStatus(this._ready ? '' : 'Loading terrain…');
        this._ensureTerrain().then((t) => {
            if (t && this._target) t.setVerticalGain(this._target.gain);
        });
    }

    /** Card closed: drop straight back to the flight, no animation. */
    close() {
        if (this._mode === 'closed') return;
        document.body.classList.remove('spy-full');
        this._target = null;
        this._ready = false;
        this._rect = null;
        this._setMode('closed');
    }

    _ensureTerrain() {
        if (this._initPromise) return this._initPromise;
        const t = new TerrainScene(this.scene, this.renderer, {
            camera: null,
            dem: this.flight.demSource,
            imagery: this.flight.imagerySource,
            surfaceMode: this.flight.surfaceMode === 'imagery' ? 'imagery' : 'ramp',
            mosaicSize: SPY_MOSAIC,
            supportRefViewScale: this.refViewScale,
            fixedSupportRadius: SPY_RADIUS,
            verticalGain: this._target?.gain ?? 1,
        });
        this._initPromise = t.init().then(() => {
            if (this._disposed) { t.dispose(); return null; }
            this.terrain = t;
            t.onTilesRendered = () => this._checkReady();
            return t;
        }).catch((err) => {
            console.error('Spy view terrain failed:', err);
            this._setStatus('Terrain unavailable');
            this._initPromise = null;
            return null;
        });
        return this._initPromise;
    }

    /** Ready once the committed mosaic contains the target. */
    _checkReady() {
        if (this._ready || !this.terrain || !this._target) return;
        const b = this.terrain.getCommittedBounds();
        if (!b) return;
        const { lat, lon } = this._target;
        let dLon = lon - (b.west + b.east) / 2;
        dLon -= 360 * Math.round(dLon / 360);
        if (Math.abs(dLon) <= (b.east - b.west) / 2 && lat >= b.south && lat <= b.north) {
            this._ready = true;
            this._setStatus('');
        }
    }

    _setStatus(text) {
        if (this.statusEl.textContent !== text) this.statusEl.textContent = text;
        this.hole.classList.toggle('loading', !!text);
    }

    // ── Fullscreen ───────────────────────────────────────────────────

    enterFullscreen() {
        if (this._mode !== 'small' || !this._rect) return;
        this._from = { ...this._rect };
        this._to = 'full';
        this._t0 = performance.now();
        document.body.classList.add('spy-full');
        this._setMode('entering');
    }

    exitFullscreen() {
        if (this._mode !== 'full' && this._mode !== 'entering') return;
        this._from = { ...this._rect };
        this._to = null;             // the card window; measured next frame
        this._t0 = performance.now();
        document.body.classList.remove('spy-full');
        this._setMode('leaving');
    }

    _setMode(m) {
        if (m === this._mode) return;
        this._mode = m;
        this.onModeChange?.(m);
    }

    // ── Per frame ────────────────────────────────────────────────────

    /**
     * Read the card window's position.  Call at the START of the frame,
     * before any DOM writes, so the read hits a clean layout.
     */
    measure() {
        if (this._mode !== 'small' && this._mode !== 'leaving') return;
        const h = this.hole.getBoundingClientRect();
        const c = this.card.root.getBoundingClientRect();
        // The card scrolls: clip the window to the card's visible box.
        const x0 = Math.max(h.left, c.left), x1 = Math.min(h.right, c.right);
        const y0 = Math.max(h.top, c.top), y1 = Math.min(h.bottom, c.bottom);
        this._holeRect = x1 - x0 >= 2 && y1 - y0 >= 2
            ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
            : null;
        if (this._mode === 'leaving' && !this._to && this._holeRect) this._to = { ...this._holeRect };
    }

    /**
     * Advance the orbit and stream terrain.  Call before render().
     * @param {number} dt seconds
     */
    update(dt) {
        if (this._mode === 'closed' || !this._target) return;
        this._angle = (this._angle + dt * 2 * Math.PI / ORBIT_PERIOD_S) % (2 * Math.PI);
        const t = this.terrain;
        if (!t) return;
        if (t.surfaceMode !== this.flight.surfaceMode) t.setSurfaceMode(this.flight.surfaceMode);
        const ex = this.flight.getExaggeration();
        t.setExaggeration(ex.surface, ex.depth);
        t.update(this._target.lat, this._target.lon, this._target.S, 0);
        this._checkReady();
    }

    /** Draw into the current rectangle.  Leaves the renderer full-canvas. */
    render() {
        if (this._mode === 'closed') return;
        this.renderer.getSize(_size);
        const W = _size.x, H = _size.y;
        const full = { x: 0, y: 0, w: W, h: H };

        let rect;
        if (this._mode === 'small') {
            rect = this._holeRect;
        } else if (this._mode === 'full') {
            rect = full;
        } else {
            const k = Math.min(1, (performance.now() - this._t0) / TRANSITION_MS);
            const e = easeInOut(k);
            const a = this._from;
            const b = this._to === 'full' ? full : (this._to ?? a);
            rect = {
                x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e,
                w: a.w + (b.w - a.w) * e, h: a.h + (b.h - a.h) * e,
            };
            // Leaving completes even if the window was never measured (card
            // scrolled away): small mode then simply draws nothing.
            if (k >= 1) this._setMode(this._to === 'full' ? 'full' : 'small');
        }
        this._rect = rect;
        if (!rect) return;

        const r = this.renderer;
        const x = Math.round(rect.x), y = Math.round(H - rect.y - rect.h);
        const w = Math.max(1, Math.round(rect.w)), h = Math.max(1, Math.round(rect.h));
        r.setScissorTest(true);
        r.setScissor(x, y, w, h);
        r.setViewport(x, y, w, h);
        if (this._ready && this.terrain) {
            this._fitCamera(w / h);
            r.render(this.scene, this.camera);
        } else {
            r.render(this._blank, this.camera);   // background only, while loading
        }
        r.setScissorTest(false);
        r.setViewport(0, 0, W, H);
    }

    /**
     * VR: draw the orbit into a render target (full target, its aspect).
     * Call inside the XR frame before the headset render.
     * @param {THREE.WebGLRenderTarget} rt
     */
    renderToTarget(rt) {
        if (this._mode === 'closed' || !rt) return;
        const r = this.renderer;
        const prev = r.getRenderTarget();
        const xrOn = r.xr.enabled;
        r.xr.enabled = false;
        r.setRenderTarget(rt);
        if (this._ready && this.terrain) {
            this._fitCamera(rt.width / rt.height);
            r.render(this.scene, this.camera);
        } else {
            r.render(this._blank, this.camera);
        }
        r.setRenderTarget(prev);
        r.xr.enabled = xrOn;
    }

    /** Orbit pose: 45° down, pulled back to fit framing circle + relief. */
    _fitCamera(aspect) {
        const tg = this._target;
        const ex = this.terrain.getExaggeration();
        const k = tg.gain / TerrainScene.metresPerSceneUnit;
        const toY = (m) => m * (m >= 0 ? ex.surface : ex.depth) * k;
        const y0 = toY(tg.zMin), y1 = toY(tg.zMax);
        const yc = (y0 + y1) / 2;
        const rFit = Math.hypot(FRAME_SCENE_R, (y1 - y0) / 2);

        const halfV = THREE.MathUtils.degToRad(FOV_DEG) / 2;
        const halfH = Math.atan(Math.tan(halfV) * aspect);
        const d = FIT_MARGIN * rFit / Math.sin(Math.min(halfV, halfH));

        const cam = this.camera;
        const horiz = d * Math.cos(PITCH);
        cam.position.set(
            horiz * Math.sin(this._angle),
            yc + d * Math.sin(PITCH),
            horiz * Math.cos(this._angle));
        cam.lookAt(0, yc, 0);
        cam.aspect = aspect;
        cam.near = Math.max(0.005, d * 0.01);
        cam.far = d + 2 * (SPY_RADIUS + rFit);
        cam.updateProjectionMatrix();
    }

    // ── Lifecycle ────────────────────────────────────────────────────

    dispose() {
        if (this._disposed) return;
        this._disposed = true;
        this.close();
        this.hole.removeEventListener('click', this._onHoleClick);
        this.closeBtn.removeEventListener('click', this._onCloseClick);
        document.removeEventListener('keydown', this._onKey, true);
        this.closeBtn.remove();
        this.terrain?.dispose();
        this.terrain = null;
    }
}
