/**
 * XRPanel.js — Left-hand info panel for the headset (WebXR).
 *
 * The VR counterpart of the DOM details card: a floating panel parented to
 * the left controller's grip space, sized in metres (grip space lives in
 * the rig, whose local unit is the reference-space metre whatever the VR
 * world scale).  Top: the spy view, rendered by SpyView.renderToTarget()
 * into `spyTarget` (a WebGLRenderTarget — the desktop scissor path stays
 * for the monitor).  Below: the card text (FeatureLabels.cardContent),
 * drawn in Play on a canvas that is redrawn only when the content changes.
 *
 * Fullscreen (grip): the flight is frozen and hidden; the spy moves to a
 * large world-locked screen in front of the head, the details stay on the
 * hand.  Grip again returns.
 *
 * Both are drawn after everything else with no depth test, so labels and
 * terrain never cut through them.
 *
 * @license MIT
 */

import * as THREE from 'three';

// Panel, metres (grip space: −Z along the controller, +Y up, +Z to the user).
const PANEL_W       = 0.2;
const PANEL_POS     = new THREE.Vector3(0.03, 0.06, -0.02);   // bottom-centre
const PANEL_TILT    = -0.45;                                  // rad about X, top away
const SPY_ASPECT    = 16 / 10;
const TEXT_W        = 1024;                                   // canvas px
const TEXT_H        = 1280;
const PX            = TEXT_W / PANEL_W;                       // canvas px per metre
const SPY_SMALL     = [768, 480];
const SPY_FULL      = [1600, 1000];

// Fullscreen screen, metres from the head, world-locked at grip time.
const SCREEN_DIST   = 2.0;
const SCREEN_W      = 2.4;
const SCREEN_DROP   = 0.1;                                    // below eye level

const RENDER_ORDER  = 10000;

const BG      = 'rgba(8,10,24,0.92)';
const BORDER  = '#334';
const FG      = '#bbc';
const KEY     = '#4dddff';
const PARA_K  = '#88ccff';
const DIM     = '#889';
const SRC     = '#667';

// Display-encoded passthrough for the spy texture (the terrain shaders
// write display values, so the render target holds them as-is).
// Transparent only to be drawn in the render-ordered transparent pass,
// after the terrain (which is in it too).
const passthrough = (map) => new THREE.ShaderMaterial({
    uniforms: { map: { value: map } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'uniform sampler2D map; varying vec2 vUv; void main() { gl_FragColor = vec4(texture2D(map, vUv).rgb, 1.0); }',
    transparent: true,
    depthTest: false,
    depthWrite: false,
});

export class XRPanel {
    /** @param {object} opts  @param {THREE.Object3D} opts.rig  XR rig (screen parent) */
    constructor({ rig }) {
        this.rig = rig;
        this.root = new THREE.Group();
        this.root.name = 'xr-panel';
        this.root.position.copy(PANEL_POS);
        this.root.rotation.x = PANEL_TILT;
        this.root.visible = false;

        this.spyTarget = new THREE.WebGLRenderTarget(SPY_SMALL[0], SPY_SMALL[1], {
            generateMipmaps: false,
            minFilter: THREE.LinearFilter,
            magFilter: THREE.LinearFilter,
        });
        this._spyMat = passthrough(this.spyTarget.texture);

        this._spyH = PANEL_W / SPY_ASPECT;
        this.spyQuad = new THREE.Mesh(new THREE.PlaneGeometry(PANEL_W, this._spyH), this._spyMat);
        this.spyQuad.renderOrder = RENDER_ORDER + 1;

        this._canvas = document.createElement('canvas');
        this._canvas.width = TEXT_W;
        this._canvas.height = TEXT_H;
        this._ctx = this._canvas.getContext('2d');
        this._tex = new THREE.CanvasTexture(this._canvas);
        this._tex.colorSpace = THREE.SRGBColorSpace;
        this._tex.anisotropy = 4;
        // Full-canvas quad, cropped to the drawn height by scale + UVs.
        this.textQuad = new THREE.Mesh(
            new THREE.PlaneGeometry(PANEL_W, PANEL_W * TEXT_H / TEXT_W),
            new THREE.MeshBasicMaterial({
                map: this._tex, transparent: true, depthTest: false, depthWrite: false, toneMapped: false,
            }));
        this.textQuad.renderOrder = RENDER_ORDER;
        this.root.add(this.textQuad, this.spyQuad);

        this.screen = new THREE.Mesh(
            new THREE.PlaneGeometry(SCREEN_W, SCREEN_W / SPY_ASPECT), this._spyMat);
        this.screen.name = 'xr-spy-screen';
        this.screen.renderOrder = RENDER_ORDER;
        this.screen.visible = false;
        rig.add(this.screen);

        this.full = false;
        this._content = null;
        this._hasSpy = false;
        this._spyReady = false;
    }

    get open() { return !!this._content; }

    /** Parent the panel to the left grip (null → detached, hidden). */
    attachTo(grip) {
        if (grip) grip.add(this.root);
        else this.root.parent?.remove(this.root);
    }

    /**
     * Show card content (FeatureLabels.cardContent) or hide with null.
     * @param {object|null} content
     * @param {boolean} hasSpy  undersea feature: the spy view applies
     */
    show(content, hasSpy) {
        this._content = content;
        this._hasSpy = !!(content && hasSpy);
        if (!content) this.setFull(false);
        this.spyQuad.visible = this._hasSpy && !this.full;
        this.root.visible = !!content;
        if (content) this._redraw();
    }

    /** Spy terrain ready state, for the hint line. */
    setSpyReady(ready) {
        if (ready === this._spyReady) return;
        this._spyReady = ready;
        if (this._content) this._redraw();
    }

    get canFull() { return this._hasSpy && this._spyReady; }

    /**
     * @param {boolean} on
     * @param {THREE.Camera} [head]  XR camera (rig-local pose) to face
     */
    setFull(on, head) {
        on = !!on && this.canFull;
        if (on === this.full) return;
        this.full = on;
        const [w, h] = on ? SPY_FULL : SPY_SMALL;
        this.spyTarget.setSize(w, h);
        if (on && head) {
            // World-locked in front of the head, yaw only, level.
            const yaw = new THREE.Euler().setFromQuaternion(head.quaternion, 'YXZ').y;
            this.screen.position.set(
                head.position.x - Math.sin(yaw) * SCREEN_DIST,
                head.position.y - SCREEN_DROP,
                head.position.z - Math.cos(yaw) * SCREEN_DIST);
            this.screen.rotation.set(0, yaw, 0);
        }
        this.screen.visible = on;
        this.spyQuad.visible = this._hasSpy && !on;
        if (this._content) this._redraw();
    }

    // ── Card text ────────────────────────────────────────────────────

    _redraw() {
        const c = this._content;
        const ctx = this._ctx;
        const W = TEXT_W, H = TEXT_H, pad = 40;
        const FOOT = 110;                                   // source + hint
        ctx.clearRect(0, 0, W, H);

        ctx.textBaseline = 'top';
        ctx.textAlign = 'left';
        ctx.letterSpacing = '0px';
        let y = pad;
        ctx.font = '700 52px Play';
        ctx.fillStyle = c.color;
        y = this._wrap(c.title, pad, y, W - 2 * pad, 60);
        ctx.font = '400 30px Play';
        ctx.fillStyle = DIM;
        y = this._wrap(c.sub, pad, y + 4, W - 2 * pad, 38) + 18;

        const keyW = 300;
        for (const [k, v] of c.rows) {
            if (y > H - FOOT - 60) break;
            ctx.font = '400 34px Play';
            ctx.fillStyle = KEY;
            ctx.fillText(k, pad, y);
            ctx.fillStyle = FG;
            y = this._wrap(v, pad + keyW, y, W - 2 * pad - keyW, 44);
        }
        for (const [k, v] of c.paras) {
            if (y > H - FOOT - 60) break;
            y += 12;
            ctx.font = '700 32px Play';
            ctx.fillStyle = PARA_K;
            ctx.fillText(k, pad, y);
            y += 42;
            ctx.font = '400 32px Play';
            ctx.fillStyle = FG;
            y = this._wrap(v, pad, y, W - 2 * pad, 42, H - FOOT);
        }
        y += 16;

        ctx.font = '400 24px Play';
        ctx.fillStyle = SRC;
        if (c.src) ctx.fillText(c.src, pad, y, W - 2 * pad);
        ctx.fillStyle = DIM;
        ctx.font = '400 28px Play';
        const hint = !this._hasSpy ? 'Trigger: select  ·  B: close'
            : !this._spyReady ? 'Spy view loading…  ·  B: close'
            : this.full ? 'Grip: back to the flight  ·  B: close'
            : 'Grip: full-screen spy  ·  B: close';
        ctx.fillText(hint, pad, y + 40, W - 2 * pad);
        const used = Math.min(H, Math.ceil(y + 40 + 28 + pad));

        // Background under the text, then crop the quad to `used` rows.
        ctx.globalCompositeOperation = 'destination-over';
        ctx.fillStyle = BG;
        this._roundRect(1.5, 1.5, W - 3, used - 3, this._hasSpy ? [0, 0, 24, 24] : 24);
        ctx.fill();
        ctx.globalCompositeOperation = 'source-over';
        ctx.strokeStyle = BORDER;
        ctx.lineWidth = 3;
        ctx.stroke();

        const f = used / H;
        this._tex.repeat.set(1, f);
        this._tex.offset.set(0, 1 - f);                     // flipY: v = 1 is the top row
        this.textQuad.scale.y = f;
        const textH = PANEL_W * used / TEXT_W;
        this.textQuad.position.y = textH / 2;
        this.spyQuad.position.y = textH + this._spyH / 2;
        this._tex.needsUpdate = true;
    }

    _roundRect(x, y, w, h, r) {
        const ctx = this._ctx;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
        else ctx.rect(x, y, w, h);
    }

    /** Word-wrapped text; returns the y below it.  Stops (with …) at maxY. */
    _wrap(text, x, y, w, lh, maxY = Infinity) {
        const ctx = this._ctx;
        const words = String(text).split(/\s+/);
        let line = '';
        for (let k = 0; k < words.length; k++) {
            const test = line ? `${line} ${words[k]}` : words[k];
            if (line && ctx.measureText(test).width > w) {
                if (y + 2 * lh > maxY) { ctx.fillText(`${line} …`, x, y, w); return y + lh; }
                ctx.fillText(line, x, y, w);
                y += lh;
                line = words[k];
            } else {
                line = test;
            }
        }
        if (line) { ctx.fillText(line, x, y, w); y += lh; }
        return y;
    }

    dispose() {
        this.attachTo(null);
        this.rig.remove(this.screen);
        this.spyTarget.dispose();
        this._spyMat.dispose();
        this._tex.dispose();
        this.textQuad.geometry.dispose();
        this.textQuad.material.dispose();
        this.spyQuad.geometry.dispose();
        this.screen.geometry.dispose();
    }
}
