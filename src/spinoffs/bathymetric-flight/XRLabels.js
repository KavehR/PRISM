/**
 * XRLabels.js — Name labels inside the headset (WebXR).
 *
 * The DOM labels (FeatureLabels) cannot be seen in VR, so the same layers
 * are drawn here as 3D billboards.  Placement is FeatureLabels.place():
 * same anchors (terrain yaw-pivot frame, x = dLon·k, z = −dLat·k,
 * y = elev·exag / metresPerSceneUnit), same rank order, same screen-space
 * collision and hysteresis — run against a virtual screen spanning the
 * head camera's combined frustum at VR_PX_DEG degrees per label pixel, so
 * a label keeps the same angular size as it would in pixels on the monitor
 * (scaled up for headset legibility).
 *
 * GPU cost: ONE draw call.  Each shown label owns a slot of a single RGBA
 * atlas (a render-target texture: no CPU copy kept); a slot is drawn on a
 * 2D canvas in Play (text, halo, stem, dot) and uploaded with one
 * texSubImage2D only when it changes feature, at most UPLOADS_PER_FRAME
 * per frame.  The quads are an InstancedBufferGeometry, child of the
 * terrain yaw pivot so heading and translation apply at render time; the
 * vertex shader billboards each quad toward the eye (world-up aligned) and
 * sizes it by distance for a constant angular size.  No depth test, like
 * the DOM labels over the canvas.
 *
 * Picking: a CPU ray test against each label's text box on its billboard
 * plane (right controller), highlighting the hovered and selected labels.
 *
 * @license MIT
 */

import * as THREE from 'three';

const MAX_SLOTS         = 48;
const VR_PX_DEG         = 0.09;   // angular size of one label pixel
const RS                = 2;      // canvas pixels per label pixel
const SLOT_W            = 768;    // canvas px
const SLOT_H            = 96;
const ATLAS_COLS        = 2;
const ATLAS_ROWS        = MAX_SLOTS / ATLAS_COLS;
const ATLAS_W           = SLOT_W * ATLAS_COLS;
const ATLAS_H           = SLOT_H * ATLAS_ROWS;
const ANCHOR_PIN        = SLOT_H - 8;   // canvas y of a pinned anchor (dot)
const ANCHOR_MID        = SLOT_H / 2;   // canvas y of a centred anchor (countries)
const STEM_PX           = 14;           // label px, as the DOM stem
const UPLOADS_PER_FRAME = 6;
const HILITE_SCALE      = 0.2;          // hovered / selected grow by this
const PICK_PAD          = 4;            // label px around the text box
const RENDER_ORDER      = 9000;

const PX_RAD = THREE.MathUtils.degToRad(VR_PX_DEG);
const PX_TAN = Math.tan(PX_RAD);

const _pm = new THREE.Matrix4();
const _aw = new THREE.Vector3();
const _to = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3();
const _rel = new THREE.Vector3();
const _Y = new THREE.Vector3(0, 1, 0);

const VERT = /* glsl */`
uniform vec2 uSlotPx;
uniform vec2 uAtlasInv;
uniform float uPxTan;
attribute vec3 aAnchor;
attribute vec3 aSlot;     // atlas col, row, anchor y (canvas px)
attribute vec2 aFx;       // alpha, highlight
varying vec2 vUv;
varying vec2 vFx;
void main() {
    vec3 aw = (modelMatrix * vec4(aAnchor, 1.0)).xyz;
    vec3 toCam = cameraPosition - aw;
    float dist = length(toCam);
    toCam /= dist;
    vec3 right = cross(vec3(0.0, 1.0, 0.0), toCam);
    float rl = length(right);
    right = rl > 1e-3 ? right / rl
                      : vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 up = cross(toCam, right);
    // Canvas px → world at this distance: constant angular size.
    float k = dist * uPxTan * (1.0 + ${HILITE_SCALE.toFixed(2)} * aFx.y) / ${RS.toFixed(1)};
    float dx = (position.x - 0.5) * uSlotPx.x;
    float dy = aSlot.z - position.y * uSlotPx.y;
    vec3 wp = aw + (right * dx + up * dy) * k;
    vUv = (aSlot.xy + position.xy) * uSlotPx * uAtlasInv;
    vFx = aFx;
    gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`;

// Canvas colours are display-encoded and the terrain shaders write display
// values too, so no colour-space conversion here.
const FRAG = /* glsl */`
uniform sampler2D uAtlas;
varying vec2 vUv;
varying vec2 vFx;
void main() {
    vec4 t = texture2D(uAtlas, vUv);
    float a = t.a * vFx.x;
    if (a < 0.01) discard;
    gl_FragColor = vec4(mix(t.rgb, vec3(1.0), 0.35 * vFx.y), a);
}`;

export class XRLabels {
    /**
     * @param {object} opts
     * @param {THREE.WebGLRenderer} opts.renderer
     * @param {FeatureLabels[]} opts.layers  in placement priority order
     * @param {THREE.Object3D} opts.pivot    terrain yaw pivot (anchor frame)
     * @param {LabelCollider} opts.collider  private to VR (virtual screen)
     */
    constructor({ renderer, layers, pivot, collider }) {
        this.renderer = renderer;
        this.layers = layers;
        this.pivot = pivot;
        this.collider = collider;
        this.active = false;
        this.hover = null;          // { layer, fi } under the right ray

        this.atlas = new THREE.WebGLRenderTarget(ATLAS_W, ATLAS_H, {
            depthBuffer: false,
            generateMipmaps: false,
            minFilter: THREE.LinearFilter,
            magFilter: THREE.LinearFilter,
        });
        this._atlasReady = false;

        this._canvas = document.createElement('canvas');
        this._canvas.width = SLOT_W;
        this._canvas.height = SLOT_H;
        this._ctx = this._canvas.getContext('2d');
        // Upload source only: never rendered, so copyTextureToTexture takes
        // the texSubImage2D path straight from the canvas.
        this._src = new THREE.CanvasTexture(this._canvas);
        this._srcPos = new THREE.Vector2();

        // Slot pool.  slotOf: per layer, feature → slot (−1 none).
        this._slots = [];
        for (let s = 0; s < MAX_SLOTS; s++) {
            this._slots.push({ layer: null, fi: -1, keep: false,
                               col: s % ATLAS_COLS, row: Math.floor(s / ATLAS_COLS) });
        }
        this._slotOf = new Map();

        // Instances, rebuilt per frame (≤ MAX_SLOTS).
        this._n = 0;
        this._instLayer = new Array(MAX_SLOTS).fill(null);
        this._instFi = new Int32Array(MAX_SLOTS);
        const geo = new THREE.InstancedBufferGeometry();
        // Unit quad, x → right, y → down the canvas (0 top, 1 bottom).
        geo.setAttribute('position', new THREE.Float32BufferAttribute(
            [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], 3));
        geo.setIndex([0, 2, 1, 0, 3, 2]);
        this._aAnchor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_SLOTS * 3), 3);
        this._aSlot = new THREE.InstancedBufferAttribute(new Float32Array(MAX_SLOTS * 3), 3);
        this._aFx = new THREE.InstancedBufferAttribute(new Float32Array(MAX_SLOTS * 2), 2);
        for (const a of [this._aAnchor, this._aSlot, this._aFx]) a.setUsage(THREE.DynamicDrawUsage);
        geo.setAttribute('aAnchor', this._aAnchor);
        geo.setAttribute('aSlot', this._aSlot);
        geo.setAttribute('aFx', this._aFx);
        geo.instanceCount = 0;

        this.material = new THREE.ShaderMaterial({
            uniforms: {
                uAtlas: { value: this.atlas.texture },
                uSlotPx: { value: new THREE.Vector2(SLOT_W, SLOT_H) },
                uAtlasInv: { value: new THREE.Vector2(1 / ATLAS_W, 1 / ATLAS_H) },
                uPxTan: { value: PX_TAN },
            },
            vertexShader: VERT,
            fragmentShader: FRAG,
            transparent: true,
            depthTest: false,
            depthWrite: false,
            side: THREE.DoubleSide,
        });
        this.mesh = new THREE.Mesh(geo, this.material);
        this.mesh.name = 'xr-labels';
        this.mesh.frustumCulled = false;
        this.mesh.renderOrder = RENDER_ORDER;
        this.mesh.visible = false;
        pivot.add(this.mesh);
    }

    /** VR session on/off: the DOM layers and this one hand over placement. */
    setActive(on) {
        if (on === this.active) return;
        this.active = on;
        for (const layer of this.layers) layer.resetPlacement();
        for (const slot of this._slots) this._release(slot);
        this._n = 0;
        this.mesh.geometry.instanceCount = 0;
        this.mesh.visible = on;
        this.hover = null;
    }

    // ── Per frame (before the headset render) ────────────────────────

    /**
     * @param {THREE.Camera} camera  head camera (last frame's pose — fine
     *        for culling / declutter; billboards use the live eye)
     * @param {object} s             FeatureLabels.update state
     */
    update(camera, s) {
        if (!this.active) return;
        if (!this._atlasReady) {
            this.renderer.initRenderTarget(this.atlas);
            this._atlasReady = true;
        }
        // Virtual screen over the combined frustum, VR_PX_DEG per pixel.
        const pe = camera.projectionMatrix.elements;
        if (!(pe[0] > 0 && pe[5] > 0)) return;
        const W = 2 / pe[0] / PX_TAN, H = 2 / pe[5] / PX_TAN;

        s.pivot.updateWorldMatrix(true, false);
        this.collider.reset();
        for (const slot of this._slots) slot.keep = false;

        // Place every layer first, then assign slots, so a layer placed
        // later cannot steal a slot the earlier one keeps.
        let budget = MAX_SLOTS;
        const lists = [];
        for (const layer of this.layers) {
            layer.place(camera, s, W, H, this.collider);
            const n = Math.min(layer._placedN, budget);
            budget -= n;
            lists.push(n);
            const slotOf = this._slotOfLayer(layer);
            if (!slotOf) continue;
            for (let p = 0; p < n; p++) {
                const si = slotOf[layer._placed[p]];
                if (si >= 0) this._slots[si].keep = true;
            }
        }
        for (const slot of this._slots) if (!slot.keep) this._release(slot);

        let uploads = 0, n = 0;
        const anc = this._aAnchor.array, sl = this._aSlot.array, fx = this._aFx.array;
        for (let li = 0; li < this.layers.length; li++) {
            const layer = this.layers[li];
            const slotOf = this._slotOfLayer(layer);
            if (!slotOf) continue;
            for (let p = 0; p < lists[li]; p++) {
                const i = layer._placed[p], c = layer._placedC[p];
                let si = slotOf[i];
                if (si < 0) {
                    if (uploads >= UPLOADS_PER_FRAME) continue;
                    si = this._slots.findIndex((x) => x.fi < 0);
                    if (si < 0) break;
                    this._assign(si, layer, i);
                    uploads++;
                }
                const slot = this._slots[si];
                anc[n * 3] = layer._candPX[c];
                anc[n * 3 + 1] = layer._candPY[c];
                anc[n * 3 + 2] = layer._candPZ[c];
                sl[n * 3] = slot.col;
                sl[n * 3 + 1] = slot.row;
                sl[n * 3 + 2] = layer.stem[i] ? ANCHOR_PIN : ANCHOR_MID;
                const hi = (layer.selected === i || (this.hover?.layer === layer && this.hover.fi === i)) ? 1 : 0;
                fx[n * 2] = hi ? 1 : layer._candA[c];
                fx[n * 2 + 1] = hi;
                this._instLayer[n] = layer;
                this._instFi[n] = i;
                n++;
            }
        }
        // Hysteresis for next frame: shown = has a slot.
        for (const layer of this.layers) {
            if (!layer._shown) continue;
            layer._shown.fill(0);
            layer.shownCount = 0;
        }
        for (let k = 0; k < n; k++) {
            this._instLayer[k]._shown[this._instFi[k]] = 1;
            this._instLayer[k].shownCount++;
        }
        for (let k = n; k < MAX_SLOTS; k++) this._instLayer[k] = null;

        this._n = n;
        this.mesh.geometry.instanceCount = n;
        this._aAnchor.needsUpdate = true;
        this._aSlot.needsUpdate = true;
        this._aFx.needsUpdate = true;
    }

    _slotOfLayer(layer) {
        if (!layer.count) return null;
        let a = this._slotOf.get(layer);
        if (!a || a.length !== layer.count) {
            a = new Int16Array(layer.count).fill(-1);
            this._slotOf.set(layer, a);
        }
        return a;
    }

    _release(slot) {
        if (slot.fi < 0) return;
        const a = this._slotOf.get(slot.layer);
        if (a) a[slot.fi] = -1;
        slot.layer = null;
        slot.fi = -1;
    }

    _assign(si, layer, i) {
        const slot = this._slots[si];
        slot.layer = layer;
        slot.fi = i;
        this._slotOf.get(layer)[i] = si;
        this._draw(layer, i);
        this._srcPos.set(slot.col * SLOT_W, slot.row * SLOT_H);
        this.renderer.copyTextureToTexture(this._src, this.atlas.texture, null, this._srcPos);
    }

    /** One label into the slot canvas, laid out like the DOM label. */
    _draw(layer, i) {
        const ctx = this._ctx;
        ctx.clearRect(0, 0, SLOT_W, SLOT_H);
        const color = layer.color[i];
        const size = layer.fsize[i] * RS;
        const cx = SLOT_W / 2;
        const cls = layer.cls[i];
        ctx.font = `${layer.fweight[i]} ${size}px Play`;
        ctx.letterSpacing = `${(layer.tracking[i] || 0.3) * RS}px`;
        ctx.textAlign = 'center';
        ctx.lineJoin = 'round';

        let ty;
        if (layer.stem[i]) {
            const ay = ANCHOR_PIN;
            // Stem, then dot (capital: dark centre, coloured ring).
            ctx.globalAlpha = cls ? 0.35 : 0.55;
            ctx.fillStyle = color;
            ctx.fillRect(cx - RS / 2, ay - STEM_PX * RS, RS, STEM_PX * RS);
            ctx.globalAlpha = 1;
            const r = (cls === 'uf-city' ? 2 : 2.5) * RS;
            ctx.beginPath();
            ctx.arc(cx, ay, r + RS, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(0,0,0,0.7)';
            ctx.fill();
            ctx.beginPath();
            ctx.arc(cx, ay, r, 0, Math.PI * 2);
            ctx.fillStyle = color;
            ctx.fill();
            if (cls === 'uf-capital') {
                ctx.beginPath();
                ctx.arc(cx, ay, r - RS, 0, Math.PI * 2);
                ctx.fillStyle = '#060612';
                ctx.fill();
            }
            ctx.textBaseline = 'bottom';
            ty = ay - (STEM_PX + 2) * RS;
        } else {
            ctx.textBaseline = 'middle';
            ty = ANCHOR_MID;
            ctx.globalAlpha = 0.8;          // countries, as .uf-country
        }
        const text = layer.text[i];
        ctx.strokeStyle = 'rgba(0,0,0,0.85)';
        ctx.lineWidth = 3 * RS;
        ctx.strokeText(text, cx, ty);
        ctx.fillStyle = color;
        ctx.fillText(text, cx, ty);
        ctx.globalAlpha = 1;
    }

    // ── Picking ──────────────────────────────────────────────────────

    /**
     * Nearest label whose text box the ray crosses.
     * @param {THREE.Vector3} origin  world
     * @param {THREE.Vector3} dir     world, normalised
     * @param {THREE.Vector3} eye     world head position (billboard facing)
     * @returns {{layer, fi, t}|null} t: world distance along the ray
     */
    pick(origin, dir, eye) {
        if (!this.active || !this._n) return null;
        const pm = this.pivot.matrixWorld;
        const anc = this._aAnchor.array, sl = this._aSlot.array, fx = this._aFx.array;
        let best = null;
        for (let k = 0; k < this._n; k++) {
            _aw.set(anc[k * 3], anc[k * 3 + 1], anc[k * 3 + 2]).applyMatrix4(pm);
            _to.subVectors(eye, _aw);
            const dist = _to.length();
            if (dist < 1e-6) continue;
            _to.divideScalar(dist);
            _right.crossVectors(_Y, _to);
            if (_right.lengthSq() < 1e-6) continue;
            _right.normalize();
            _up.crossVectors(_to, _right);

            const denom = dir.dot(_to);
            if (Math.abs(denom) < 1e-6) continue;
            const t = _rel.subVectors(_aw, origin).dot(_to) / denom;
            if (t <= 0 || (best && t >= best.t)) continue;
            _rel.copy(dir).multiplyScalar(t).add(origin).sub(_aw);
            // World → label px on the billboard plane.
            const kpx = dist * PX_TAN * (1 + HILITE_SCALE * fx[k * 2 + 1]);
            const lx = _rel.dot(_right) / kpx, ly = _rel.dot(_up) / kpx;

            const layer = this._instLayer[k], i = this._instFi[k];
            const hw = (layer.width[i] || 40) / 2 + PICK_PAD;
            const size = layer.fsize[i];
            let y0, y1;
            if (sl[k * 3 + 2] === ANCHOR_PIN) { y0 = -PICK_PAD; y1 = STEM_PX + 2 + size + PICK_PAD; }
            else { y0 = -size / 2 - PICK_PAD; y1 = size / 2 + PICK_PAD; }
            if (lx < -hw || lx > hw || ly < y0 || ly > y1) continue;
            best = { layer, fi: i, t };
        }
        return best;
    }

    dispose() {
        this.pivot?.remove(this.mesh);
        this.mesh.geometry.dispose();
        this.material.dispose();
        this.atlas.dispose();
        this._src.dispose();
    }
}
