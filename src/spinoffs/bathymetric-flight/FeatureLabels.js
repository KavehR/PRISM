/**
 * FeatureLabels.js — Undersea feature names over the flight terrain.
 *
 * Data: data/UnderseaFeatures/features.json (tools/undersea_features_build.mjs),
 * GEBCO Gazetteer + EMODnet mud volcanoes, pre-sorted by rank, each with a
 * GEBCO-sampled anchor elevation.  details.json is fetched on first click.
 *
 * Mechanism: a fixed pool of absolutely-positioned DOM labels, projected
 * here rather than through CSS2DObjects.  One pass over the anchors per
 * frame (typed arrays, no allocation) rejects everything outside the
 * terrain's support disk or the view, then places candidates in rank order
 * against a screen-space collision list — labels shown last frame first,
 * which keeps the set stable while flying.  Per frame the DOM sees only
 * transform / opacity writes; text is written when a slot changes feature.
 *
 * Anchors live in the terrain's heading-pivot frame, using the same mapping
 * as the mesh (TerrainScene.sceneExtent / metresPerSceneUnit), so labels
 * track heading, zoom and both exaggerations.  Nothing is shown outside the
 * clip disk.
 *
 * @license MIT
 */

import * as THREE from 'three';
import { TerrainScene } from './TerrainScene.js';

const MAX_LABELS   = 80;
const STEM_PX      = 14;      // anchor dot → text baseline
const BOX_PAD_X    = 6;       // collision padding around the text
const BOX_PAD_Y    = 3;
const EDGE_FADE    = 0.12;    // fraction of the support radius faded at the rim
const RADIUS_INSET = 0.98;    // stay inside the clip circle
const SCREEN_MARGIN = 40;     // px beyond the viewport before a label is culled

// Category → colour.  First match wins; order matters (e.g. "Seamount
// Chain" is a mount before it is a ridge-class province).
const CATEGORIES = [
    { key: 'fluid',  color: '#ff9a5c', re: /mud volcano|pockmark|seep|emission|mound|pingo|salt dome|gas|fluid/i },
    { key: 'canyon', color: '#5fd6ff', re: /canyon|valley|channel|gap|passage|fan|levee|apron|re-entrant|finger|lobe/i },
    { key: 'mount',  color: '#ffd166', re: /seamount|guyot|tablemount|knoll|hill|bank|peak|caldera|cone|reef|shoal|cap|spur|bar|ground/i },
    { key: 'deep',   color: '#b49cff', re: /trench|deep|basin|plain|hole|trough|seabight/i },
    { key: 'ridge',  color: '#8fe39a', re: /ridge|rise|fracture|escarpment|scarp|plateau|terrace|rift|shelf|slope|province|borderland|saddle|sill|promontory|discordance/i },
];
const DEFAULT_COLOR = '#cfd8e3';

// Rank → text tier (size / weight).  Ranks are log10(size km) + boost.
const TIERS = [
    { min: 2.4,       size: 14, weight: 700 },
    { min: 1.4,       size: 12, weight: 700 },
    { min: -Infinity, size: 11, weight: 400 },
];

const _pm = new THREE.Matrix4();

export class FeatureLabels {
    /**
     * @param {object} opts
     * @param {HTMLElement} [opts.parent=document.body]
     * @param {string} opts.dataUrl
     * @param {string} opts.detailsUrl
     */
    constructor({ parent = document.body, dataUrl, detailsUrl }) {
        this._dataUrl = dataUrl;
        this._detailsUrl = detailsUrl;
        this._visible = true;
        this._loaded = false;
        this._disposed = false;
        this._details = null;
        this._detailsPromise = null;
        this._selected = -1;
        this.shownCount = 0;

        this.layer = document.createElement('div');
        this.layer.id = 'uf-layer';
        parent.appendChild(this.layer);

        this._slots = [];
        for (let s = 0; s < MAX_LABELS; s++) {
            const el = document.createElement('div');
            el.className = 'uf-label';
            el.dataset.slot = String(s);
            el.style.display = 'none';
            const text = document.createElement('span');
            text.className = 'uf-text';
            const stem = document.createElement('i');
            stem.className = 'uf-stem';
            const dot = document.createElement('i');
            dot.className = 'uf-dot';
            el.append(text, stem, dot);
            this.layer.appendChild(el);
            this._slots.push({ el, text, fi: -1, tx: NaN, ty: NaN, op: -1 });
        }

        this.card = this._buildCard(parent);

        this._onLayerClick = (e) => {
            const el = e.target.closest?.('.uf-label');
            if (!el) return;
            const slot = this._slots[+el.dataset.slot];
            if (slot && slot.fi >= 0) this.select(slot.fi);
        };
        this.layer.addEventListener('click', this._onLayerClick);

        this._measureCtx = document.createElement('canvas').getContext('2d');
    }

    // ── Loading ──────────────────────────────────────────────────────

    async load() {
        // Widths are measured with canvas measureText, which silently uses
        // a fallback face until Play is loaded.
        if (document.fonts?.load) {
            await Promise.all([
                document.fonts.load('400 12px Play'),
                document.fonts.load('700 12px Play'),
            ]).catch(() => {});
        }
        const res = await fetch(this._dataUrl);
        if (!res.ok) throw new Error(`Feature labels: HTTP ${res.status} for ${this._dataUrl}`);
        const d = await res.json();
        if (this._disposed) return;

        const n = d.count;
        this.count = n;
        this.names = d.name;
        this.terms = d.terms;
        this.termIdx = Uint16Array.from(d.term);
        this.src = Uint8Array.from(d.src);
        this.sources = d.sources;
        this.lat = Float64Array.from(d.lat);
        this.lon = Float64Array.from(d.lon);
        this.elev = Float32Array.from(d.elev);

        const termColor = d.terms.map((t) => CATEGORIES.find((c) => c.re.test(t))?.color ?? DEFAULT_COLOR);
        this.color = d.name.map((_, i) => termColor[this.termIdx[i]]);
        this.tier = new Uint8Array(n);
        for (let i = 0; i < n; i++) this.tier[i] = TIERS.findIndex((t) => d.rank[i] >= t.min);

        this.width = new Float32Array(n);          // lazily measured, px
        this._slotOf = new Int16Array(n).fill(-1);
        this._shown = new Uint8Array(n);           // placed last frame
        this._cand = new Int32Array(n);
        this._candX = new Float32Array(n);
        this._candY = new Float32Array(n);
        this._candA = new Float32Array(n);
        this._boxes = new Float32Array(MAX_LABELS * 4);
        this._placed = new Int32Array(MAX_LABELS);
        this._placedN = 0;
        this._loaded = true;
    }

    // ── Visibility / selection ───────────────────────────────────────

    setVisible(v) {
        this._visible = !!v;
        this.layer.style.display = this._visible ? '' : 'none';
        if (!this._visible) this.select(-1);
    }

    get visible() { return this._visible; }

    /** Open the info card for feature fi (−1 closes it). */
    async select(fi) {
        const prev = this._selected;
        this._selected = fi;
        if (prev >= 0 && this._slotOf?.[prev] >= 0) {
            this._slots[this._slotOf[prev]].el.classList.remove('selected');
        }
        if (fi < 0) { this.card.root.classList.remove('visible'); return; }
        if (this._slotOf[fi] >= 0) this._slots[this._slotOf[fi]].el.classList.add('selected');
        this._renderCard(fi, null);
        try {
            const det = await this._loadDetails();
            if (this._selected === fi) this._renderCard(fi, det.items[fi]);
        } catch (err) {
            console.error('Feature details failed:', err);
        }
    }

    _loadDetails() {
        if (!this._detailsPromise) {
            this._detailsPromise = fetch(this._detailsUrl).then((r) => {
                if (!r.ok) throw new Error(`HTTP ${r.status} for ${this._detailsUrl}`);
                return r.json();
            });
            this._detailsPromise.catch(() => { this._detailsPromise = null; });
        }
        return this._detailsPromise;
    }

    // ── Per-frame placement ──────────────────────────────────────────

    /**
     * Call after renderer.render() so pivot and camera matrices are current.
     * @param {THREE.Camera} camera       rendering camera
     * @param {object} s
     * @param {THREE.Object3D} s.pivot    terrain heading pivot
     * @param {number} s.lat, s.lon       geographic centre (same as terrain.update)
     * @param {number} s.viewScale        degrees longitude per SCENE_EXTENT
     * @param {number} s.radius           live support radius (scene units)
     * @param {number} s.surfExag, s.depthExag
     */
    update(camera, s) {
        if (!this._loaded || !this._visible || this._disposed) return;

        const W = window.innerWidth, H = window.innerHeight;
        const k = TerrainScene.sceneExtent / s.viewScale;
        const R = s.radius * RADIUS_INSET;
        const R2 = R * R;
        const kSurf = s.surfExag / TerrainScene.metresPerSceneUnit;
        const kDepth = s.depthExag / TerrainScene.metresPerSceneUnit;
        // Degree window that can reach the disk — cheap pre-reject.
        const degR = R / k;

        const pe = s.pivot.matrixWorld.elements;
        _pm.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
        const m = _pm.elements;
        const near = camera.near;

        const lat = this.lat, lon = this.lon, elev = this.elev;
        const cand = this._cand, cx = this._candX, cy = this._candY, ca = this._candA;
        let nc = 0;

        for (let i = 0, n = this.count; i < n; i++) {
            let dLat = lat[i] - s.lat;
            dLat -= 180 * Math.round(dLat / 180);           // DEM wraps latitude
            if (dLat > degR || dLat < -degR) continue;
            let dLon = lon[i] - s.lon;
            dLon -= 360 * Math.round(dLon / 360);
            if (dLon > degR || dLon < -degR) continue;

            const x = dLon * k, z = -dLat * k;
            const d2 = x * x + z * z;
            if (d2 > R2) continue;
            const e = elev[i];
            const y = e * (e >= 0 ? kSurf : kDepth);

            // Pivot frame → world (rotation about Y, plus translation).
            const wx = pe[0] * x + pe[4] * y + pe[8] * z + pe[12];
            const wy = pe[1] * x + pe[5] * y + pe[9] * z + pe[13];
            const wz = pe[2] * x + pe[6] * y + pe[10] * z + pe[14];

            const cw = m[3] * wx + m[7] * wy + m[11] * wz + m[15];
            if (cw <= near) continue;                        // behind the camera
            const sx = ((m[0] * wx + m[4] * wy + m[8] * wz + m[12]) / cw * 0.5 + 0.5) * W;
            const sy = (0.5 - (m[1] * wx + m[5] * wy + m[9] * wz + m[13]) / cw * 0.5) * H;
            if (sx < -SCREEN_MARGIN || sx > W + SCREEN_MARGIN ||
                sy < -SCREEN_MARGIN || sy > H + SCREEN_MARGIN) continue;

            cand[nc] = i;
            cx[nc] = sx;
            cy[nc] = sy;
            // Fade over the outer rim of the disk.
            const rim = (1 - Math.sqrt(d2) / R) / EDGE_FADE;
            ca[nc] = rim >= 1 ? 1 : rim;
            nc++;
        }

        // Two passes in rank order: keep last frame's labels, then fill.
        const shown = this._shown;
        this._placedN = 0;
        for (let pass = 0; pass < 2 && this._placedN < MAX_LABELS; pass++) {
            const want = pass === 0 ? 1 : 0;
            for (let c = 0; c < nc && this._placedN < MAX_LABELS; c++) {
                const i = cand[c];
                if (shown[i] !== want) continue;
                this._tryPlace(i, cx[c], cy[c]);
            }
        }

        this._commit(cand, cx, cy, ca, nc);
    }

    _tryPlace(i, sx, sy) {
        let w = this.width[i];
        if (w === 0) w = this.width[i] = this._measure(i);
        const t = TIERS[this.tier[i]];
        const x0 = sx - w / 2 - BOX_PAD_X, x1 = sx + w / 2 + BOX_PAD_X;
        const y1 = sy + 4;                                   // include the dot
        const y0 = sy - STEM_PX - t.size - 2 * BOX_PAD_Y;
        const b = this._boxes;
        for (let p = 0, n = this._placedN * 4; p < n; p += 4) {
            if (x0 < b[p + 2] && x1 > b[p] && y0 < b[p + 3] && y1 > b[p + 1]) return false;
        }
        const o = this._placedN * 4;
        b[o] = x0; b[o + 1] = y0; b[o + 2] = x1; b[o + 3] = y1;
        this._placed[this._placedN++] = i;
        return true;
    }

    _measure(i) {
        const t = TIERS[this.tier[i]];
        this._measureCtx.font = `${t.weight} ${t.size}px Play`;
        return Math.ceil(this._measureCtx.measureText(this.names[i]).width);
    }

    /** Map placed features onto pooled slots; DOM writes happen here only. */
    _commit(cand, cx, cy, ca, nc) {
        const shown = this._shown, slotOf = this._slotOf, slots = this._slots;
        const placed = this._placed, np = this._placedN;

        // Candidate lookup for placed features (placed ⊂ candidates).
        // Reuse _shown as scratch: 2 = placed this frame.
        for (let p = 0; p < np; p++) shown[placed[p]] = 2;

        // Free slots whose feature was not placed this frame.
        for (const slot of slots) {
            if (slot.fi >= 0 && shown[slot.fi] !== 2) {
                shown[slot.fi] = 0;
                slotOf[slot.fi] = -1;
                slot.fi = -1;
                slot.el.style.display = 'none';
                slot.el.classList.remove('selected');
                slot.op = -1;
            }
        }

        let free = 0;
        for (let c = 0; c < nc; c++) {
            const i = cand[c];
            if (shown[i] !== 2) continue;
            let s = slotOf[i];
            if (s < 0) {
                while (slots[free].fi >= 0) free++;
                s = free;
                const slot = slots[s];
                slot.fi = i;
                slotOf[i] = s;
                const t = TIERS[this.tier[i]];
                slot.text.textContent = this.names[i];
                slot.el.style.setProperty('--uf-color', this.color[i]);
                slot.el.style.fontSize = `${t.size}px`;
                slot.el.style.fontWeight = String(t.weight);
                slot.el.classList.toggle('selected', i === this._selected);
                slot.el.style.display = '';
                slot.tx = NaN;
            }
            const slot = slots[s];
            const tx = Math.round(cx[c] * 2) / 2, ty = Math.round(cy[c] * 2) / 2;
            if (tx !== slot.tx || ty !== slot.ty) {
                slot.el.style.transform = `translate3d(${tx}px,${ty}px,0)`;
                slot.tx = tx; slot.ty = ty;
            }
            const op = Math.round(ca[c] * 20) / 20;
            if (op !== slot.op) { slot.el.style.opacity = String(op); slot.op = op; }
            shown[i] = 1;
        }
        this.shownCount = np;
    }

    // ── Info card ────────────────────────────────────────────────────

    _buildCard(parent) {
        const root = document.createElement('div');
        root.id = 'uf-info';
        const close = document.createElement('button');
        close.className = 'uf-close';
        close.title = 'Close';
        close.textContent = '×';
        close.addEventListener('click', () => this.select(-1));
        const title = document.createElement('h3');
        const sub = document.createElement('div');
        sub.className = 'uf-sub';
        const body = document.createElement('div');
        body.className = 'uf-body';
        root.append(close, title, sub, body);
        // Keys typed while the card has focus must not steer the flight.
        root.addEventListener('keydown', (e) => e.stopPropagation());
        parent.appendChild(root);
        return { root, title, sub, body, close };
    }

    _renderCard(fi, det) {
        const { root, title, sub, body } = this.card;
        title.textContent = this.names[fi];
        title.style.color = this.color[fi];
        const la = this.lat[fi], lo = this.lon[fi];
        sub.textContent = `${this.terms[this.termIdx[fi]]} · ` +
            `${Math.abs(la).toFixed(3)}°${la >= 0 ? 'N' : 'S'} ` +
            `${Math.abs(lo).toFixed(3)}°${lo >= 0 ? 'E' : 'W'}`;

        body.replaceChildren();
        const row = (k, v) => {
            if (v == null || v === '') return;
            const r = document.createElement('div');
            r.className = 'uf-row';
            const kk = document.createElement('span');
            kk.className = 'uf-k';
            kk.textContent = k;
            const vv = document.createElement('span');
            vv.textContent = v;
            r.append(kk, vv);
            body.appendChild(r);
        };
        const para = (k, v) => {
            if (!v) return;
            const p = document.createElement('p');
            const b = document.createElement('b');
            b.textContent = `${k} `;
            p.append(b, v);
            body.appendChild(p);
        };
        const m = (v) => `${Math.round(v).toLocaleString('en-US')} m`;

        const e = this.elev[fi];
        row(e < 0 ? 'Seafloor (GEBCO)' : 'Elevation (GEBCO)', m(Math.abs(e)));
        if (!det) {
            row('Details', 'loading…');
        } else {
            if (det.minDepth != null && det.maxDepth != null) {
                row('Depth range', `${m(det.minDepth)} – ${m(det.maxDepth)}`);
            } else if (det.minDepth != null) {
                row('Least depth', m(det.minDepth));
            } else if (det.maxDepth != null) {
                row('Max depth', m(det.maxDepth));
            }
            if (det.relief != null) row('Relief', m(det.relief));
            row('Dimension', det.dimension);
            row('Discovered', det.discoveryYear);
            row('Proposed', [det.proposalYear, det.meetings].filter(Boolean).join(' · ') || null);
            para('History', det.history);
            para('Notes', det.comments);
            para('Reference', det.ref);
        }
        const src = document.createElement('div');
        src.className = 'uf-src';
        src.textContent = this.sources[this.src[fi]]?.name ?? '';
        body.appendChild(src);
        root.classList.add('visible');
    }

    // ── Lifecycle ────────────────────────────────────────────────────

    dispose() {
        if (this._disposed) return;
        this._disposed = true;
        this.layer.removeEventListener('click', this._onLayerClick);
        this.layer.remove();
        this.card.root.remove();
        this._slots.length = 0;
    }
}
