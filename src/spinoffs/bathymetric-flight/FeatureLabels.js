/**
 * FeatureLabels.js — Geographic name labels over the flight terrain.
 *
 * Two datasets, one instance each, sharing a LabelCollider so they never
 * overlap (the layer updated first wins a contested spot):
 *   kind 'undersea' — data/UnderseaFeatures/features.json
 *                     (tools/undersea_features_build.mjs): GEBCO Gazetteer +
 *                     EMODnet mud volcanoes; details.json fetched on first click.
 *   kind 'places'   — data/PlaceLabels/places.json (tools/place_labels_build.mjs):
 *                     Natural Earth countries, capitals, cities >= Toulon;
 *                     info inline.
 * Both are pre-sorted by rank, each anchor with a GEBCO-sampled elevation.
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

// Undersea rank → text tier (size / weight).  Ranks are log10(size km) + boost.
const TIERS = [
    { min: 2.4,       size: 14, weight: 700 },
    { min: 1.4,       size: 12, weight: 700 },
    { min: -Infinity, size: 11, weight: 400 },
];

// Places: style per kind.  Countries sit centred on their label point with
// no pin; capitals and cities are pinned like the undersea features.
const COUNTRY_TRACKING_PX = 1.5;   // must match .uf-country letter-spacing
const PLACE_STYLE = {
    country: (pop) => ({ color: '#eef3f8', size: pop >= 1e8 ? 16 : pop >= 2e7 ? 14 : 12,
                         weight: 700, stem: 0, cls: 'uf-country' }),
    capital: ()    => ({ color: '#ffffff', size: 12, weight: 700, stem: 1, cls: 'uf-capital' }),
    city:    (pop) => ({ color: '#d9dee8', size: pop >= 5e6 ? 12 : 11,
                         weight: pop >= 5e6 ? 700 : 400, stem: 1, cls: 'uf-city' }),
};

const _pm = new THREE.Matrix4();

/** Screen-space boxes shared by label layers for one frame. */
export class LabelCollider {
    constructor(max = 512) {
        this.boxes = new Float32Array(max * 4);
        this.max = max;
        this.n = 0;
    }

    reset() { this.n = 0; }

    /** Reserves a screen area (e.g. an open card) before labels are placed. */
    block(x0, y0, x1, y1) {
        if (this.n >= this.max) return;
        const o = this.n++ * 4;
        const b = this.boxes;
        b[o] = x0; b[o + 1] = y0; b[o + 2] = x1; b[o + 3] = y1;
    }

    /** Adds the box unless it overlaps one already placed or the list is full. */
    tryAdd(x0, y0, x1, y1) {
        if (this.n >= this.max) return false;
        const b = this.boxes;
        for (let p = 0, n = this.n * 4; p < n; p += 4) {
            if (x0 < b[p + 2] && x1 > b[p] && y0 < b[p + 3] && y1 > b[p + 1]) return false;
        }
        const o = this.n++ * 4;
        b[o] = x0; b[o + 1] = y0; b[o + 2] = x1; b[o + 3] = y1;
        return true;
    }
}

export class FeatureLabels {
    /**
     * @param {object} opts
     * @param {HTMLElement} [opts.parent=document.body]
     * @param {'undersea'|'places'} [opts.kind='undersea']
     * @param {string} opts.dataUrl
     * @param {string} [opts.detailsUrl]  undersea only; places carry info inline
     * @param {LabelCollider} [opts.collider]  shared with other layers; the
     *        caller resets it once per frame.  Omitted → private, self-reset.
     */
    constructor({ parent = document.body, kind = 'undersea', dataUrl, detailsUrl, collider }) {
        this.kind = kind;
        this._collider = collider ?? new LabelCollider();
        this._ownsCollider = !collider;
        this.onSelect = null;       // (fi) => void, fired when a label is opened
        // Card lifecycle for the spy view (undersea only):
        this.onCardDetails = null;  // (fi, details) => void, once details are loaded
        this.onCardClose = null;    // () => void, card closed or switched away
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
        this.layer.className = 'uf-layer';
        this.layer.id = `uf-layer-${kind}`;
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
            if (slot && slot.fi >= 0) {
                this.select(slot.fi);
                this.onSelect?.(slot.fi);
            }
        };
        this.layer.addEventListener('click', this._onLayerClick);

        this._measureCtx = document.createElement('canvas').getContext('2d');
    }

    // ── Loading ──────────────────────────────────────────────────────

    async load() {
        // Widths are measured with canvas measureText, which silently uses
        // a fallback face until Play is loaded (the ʻokina of some names is PRISM Symbols').
        if (document.fonts?.load) {
            await Promise.all([
                document.fonts.load('400 12px Play', 'Aʻ'),
                document.fonts.load('700 12px Play', 'Aʻ'),
            ]).catch(() => {});
        }
        const res = await fetch(this._dataUrl);
        if (!res.ok) throw new Error(`Feature labels: HTTP ${res.status} for ${this._dataUrl}`);
        const d = await res.json();
        if (this._disposed) return;

        const n = d.count;
        this.count = n;
        this.names = d.name;
        this.sources = d.sources;
        this.lat = Float64Array.from(d.lat);
        this.lon = Float64Array.from(d.lon);
        this.elev = Float32Array.from(d.elev);

        // Per-feature presentation, resolved once.
        this.text = new Array(n);
        this.color = new Array(n);
        this.cls = new Array(n);
        this.fsize = new Uint8Array(n);
        this.fweight = new Uint16Array(n);
        this.stem = new Uint8Array(n);
        this.tracking = new Float32Array(n);
        if (this.kind === 'places') {
            this.kinds = d.kinds;
            this.kindIdx = Uint8Array.from(d.kind);
            this.info = d.info;
            for (let i = 0; i < n; i++) {
                const k = d.kinds[d.kind[i]];
                const st = PLACE_STYLE[k](d.pop[i]);
                this.text[i] = k === 'country' ? d.name[i].toUpperCase() : d.name[i];
                this.color[i] = st.color;
                this.cls[i] = st.cls;
                this.fsize[i] = st.size;
                this.fweight[i] = st.weight;
                this.stem[i] = st.stem;
                this.tracking[i] = k === 'country' ? COUNTRY_TRACKING_PX : 0;
            }
        } else {
            this.terms = d.terms;
            this.termIdx = Uint16Array.from(d.term);
            this.src = Uint8Array.from(d.src);
            const termColor = d.terms.map((t) => CATEGORIES.find((c) => c.re.test(t))?.color ?? DEFAULT_COLOR);
            for (let i = 0; i < n; i++) {
                const t = TIERS.find((tt) => d.rank[i] >= tt.min);
                this.text[i] = d.name[i];
                this.color[i] = termColor[this.termIdx[i]];
                this.cls[i] = '';
                this.fsize[i] = t.size;
                this.fweight[i] = t.weight;
                this.stem[i] = 1;
            }
        }

        this.width = new Float32Array(n);          // lazily measured, px
        this._slotOf = new Int16Array(n).fill(-1);
        this._shown = new Uint8Array(n);           // placed last frame
        this._cand = new Int32Array(n);
        this._candX = new Float32Array(n);
        this._candY = new Float32Array(n);
        this._candA = new Float32Array(n);
        this._candPX = new Float32Array(n);
        this._candPY = new Float32Array(n);
        this._candPZ = new Float32Array(n);
        this._placed = new Int32Array(MAX_LABELS);
        this._placedC = new Int32Array(MAX_LABELS);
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

    get selected() { return this._selected; }

    /** Details record for fi (undersea); null for places or on failure. */
    async details(fi) {
        if (this.kind === 'places') return this.info[fi];
        try { return (await this._loadDetails()).items[fi]; } catch { return null; }
    }

    /**
     * Forget which labels were shown (hysteresis) and hide the DOM pool —
     * the DOM and VR layers switch ownership of placement.
     */
    resetPlacement() {
        if (!this._loaded) return;
        this._shown.fill(0);
        for (const slot of this._slots) {
            if (slot.fi >= 0) this._slotOf[slot.fi] = -1;
            slot.fi = -1;
            slot.el.style.display = 'none';
            slot.op = -1;
        }
        this._placedN = 0;
        this.shownCount = 0;
    }

    /** Open the info card for feature fi (−1 closes it). */
    async select(fi) {
        const prev = this._selected;
        this._selected = fi;
        if (prev >= 0 && this._slotOf?.[prev] >= 0) {
            this._slots[this._slotOf[prev]].el.classList.remove('selected');
        }
        if (prev >= 0 && prev !== fi) this.onCardClose?.();
        if (fi < 0) { this.card.root.classList.remove('visible'); return; }
        if (this._slotOf[fi] >= 0) this._slots[this._slotOf[fi]].el.classList.add('selected');
        if (this.kind === 'places') { this._renderCard(fi, this.info[fi]); return; }
        this._renderCard(fi, null);
        try {
            const det = await this._loadDetails();
            if (this._selected === fi) {
                this._renderCard(fi, det.items[fi]);
                this.onCardDetails?.(fi, det.items[fi]);
            }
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
        if (this._ownsCollider) this._collider.reset();
        const nc = this.place(camera, s, window.innerWidth, window.innerHeight, this._collider);
        this._commit(this._cand, this._candX, this._candY, this._candA, nc);
    }

    /**
     * Cull, project and declutter without touching the DOM.  Shared by the
     * DOM layer (update) and the VR layer (XRLabels), which passes a virtual
     * W x H screen and its own collider.  Results: _placed[0.._placedN) are
     * feature indices in rank order, _placedC the matching candidate slots;
     * _candPX/PY/PZ hold anchors in the pivot frame, _candA the rim fade.
     * @returns {number} candidate count
     */
    place(camera, s, W, H, collider) {
        if (!this._loaded || !this._visible || this._disposed) { this._placedN = 0; return 0; }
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
        const px = this._candPX, py = this._candPY, pz = this._candPZ;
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
            px[nc] = x; py[nc] = y; pz[nc] = z;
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
                this._tryPlace(i, c, cx[c], cy[c], collider);
            }
        }
        return nc;
    }

    _tryPlace(i, c, sx, sy, collider) {
        let w = this.width[i];
        if (w === 0) w = this.width[i] = this._measure(i);
        const size = this.fsize[i];
        const x0 = sx - w / 2 - BOX_PAD_X, x1 = sx + w / 2 + BOX_PAD_X;
        let y0, y1;
        if (this.stem[i]) {                                  // pinned: text above the dot
            y1 = sy + 4;
            y0 = sy - STEM_PX - size - 2 * BOX_PAD_Y;
        } else {                                             // centred on the anchor
            y0 = sy - size / 2 - BOX_PAD_Y;
            y1 = sy + size / 2 + BOX_PAD_Y;
        }
        if (!collider.tryAdd(x0, y0, x1, y1)) return false;
        this._placedC[this._placedN] = c;
        this._placed[this._placedN++] = i;
        return true;
    }

    _measure(i) {
        this._measureCtx.font = `${this.fweight[i]} ${this.fsize[i]}px Play`;
        const t = this.text[i];
        return Math.ceil(this._measureCtx.measureText(t).width + this.tracking[i] * t.length);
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
                slot.text.textContent = this.text[i];
                slot.el.className = this.cls[i] ? `uf-label ${this.cls[i]}` : 'uf-label';
                slot.el.style.setProperty('--uf-color', this.color[i]);
                slot.el.style.fontSize = `${this.fsize[i]}px`;
                slot.el.style.fontWeight = String(this.fweight[i]);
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

    /**
     * Card layout: the root is transparent; head and body carry the panel
     * background.  Between them, undersea cards have a spy window — an
     * empty, transparent box the spy view renders into from the WebGL
     * canvas underneath (see SpyView), so the card must not paint there.
     */
    _buildCard(parent) {
        const root = document.createElement('div');
        root.className = `uf-info uf-info-${this.kind}`;
        const head = document.createElement('div');
        head.className = 'uf-head';
        const close = document.createElement('button');
        close.className = 'uf-close';
        close.title = 'Close';
        close.textContent = '×';
        close.addEventListener('click', () => this.select(-1));
        const title = document.createElement('h3');
        const sub = document.createElement('div');
        sub.className = 'uf-sub';
        head.append(close, title, sub);
        const body = document.createElement('div');
        body.className = 'uf-body';
        let spy = null;
        if (this.kind === 'undersea') {
            spy = document.createElement('div');
            spy.className = 'uf-spy';
            spy.title = 'Click for full screen';
            const status = document.createElement('span');
            status.className = 'uf-spy-status';
            spy.appendChild(status);
            root.append(head, spy, body);
        } else {
            root.append(head, body);
        }
        // Keys typed while the card has focus must not steer the flight.
        root.addEventListener('keydown', (e) => e.stopPropagation());
        parent.appendChild(root);
        return { root, head, title, sub, spy, body, close };
    }

    /**
     * Card content as data, shared by the DOM card and the VR hand panel.
     * @returns {{title, color, sub, rows: string[][], paras: string[][], src}}
     */
    cardContent(fi, det) {
        const la = this.lat[fi], lo = this.lon[fi];
        const what = this.kind === 'places'
            ? { country: 'Country', capital: 'Capital', city: 'City' }[this.kinds[this.kindIdx[fi]]]
            : this.terms[this.termIdx[fi]];
        const rows = [], paras = [];
        const row = (k, v) => { if (v != null && v !== '') rows.push([k, String(v)]); };
        const para = (k, v) => { if (v) paras.push([k, String(v)]); };
        const m = (v) => `${Math.round(v).toLocaleString('en-US')} m`;

        const e = this.elev[fi];
        if (this.kind === 'places') {
            row('Country', det?.country);
            row(det?.country ? 'Admin region' : 'Region', det?.region);
            row('Status', det?.capital ?? det?.type);
            row('Sovereign', det?.sovereign);
            if (det?.population) row('Population', det.population.toLocaleString('en-US'));
            row('Elevation (GEBCO)', `${Math.round(e).toLocaleString('en-US')} m`);
        } else {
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
        }
        return {
            title: this.names[fi],
            color: this.color[fi],
            sub: `${what} · ` +
                `${Math.abs(la).toFixed(3)}°${la >= 0 ? 'N' : 'S'} ` +
                `${Math.abs(lo).toFixed(3)}°${lo >= 0 ? 'E' : 'W'}`,
            rows,
            paras,
            src: this.sources[this.src ? this.src[fi] : 0]?.name ?? '',
        };
    }

    _renderCard(fi, det) {
        const { root, title, sub, body } = this.card;
        const c = this.cardContent(fi, det);
        title.textContent = c.title;
        title.style.color = c.color;
        sub.textContent = c.sub;

        body.replaceChildren();
        for (const [k, v] of c.rows) {
            const r = document.createElement('div');
            r.className = 'uf-row';
            const kk = document.createElement('span');
            kk.className = 'uf-k';
            kk.textContent = k;
            const vv = document.createElement('span');
            vv.textContent = v;
            r.append(kk, vv);
            body.appendChild(r);
        }
        for (const [k, v] of c.paras) {
            const p = document.createElement('p');
            const b = document.createElement('b');
            b.textContent = `${k} `;
            p.append(b, v);
            body.appendChild(p);
        }
        const src = document.createElement('div');
        src.className = 'uf-src';
        src.textContent = c.src;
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
