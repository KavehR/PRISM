/**
 * LabelBoard.js — Geographic name labels over a 3-D view, shared by the
 * Bathymetric Flight (FeatureLabels.js) and PRISM's Names layers
 * (src/modules/names).
 *
 * A board reads one columnar names file, pre-sorted by rank, each anchor with
 * a GEBCO-sampled elevation:
 *   kind 'undersea' — data/UnderseaFeatures/features.json
 *                     (tools/undersea_features_build.mjs): GEBCO Gazetteer +
 *                     EMODnet mud volcanoes
 *   kind 'places'   — data/PlaceLabels/places.json (tools/place_labels_build.mjs):
 *                     Natural Earth countries, capitals, cities >= Toulon
 *
 * Mechanism: a fixed pool of absolutely-positioned DOM labels. A subclass
 * projects the anchors its own way and fills the candidate arrays (_cand,
 * _candX/Y screen position, _candA opacity); placeCandidates() then keeps them
 * in rank order against a screen-space collision list (LabelCollider, shared
 * between boards so they never overlap), labels shown last frame first, which
 * keeps the set stable while moving; _commit() maps the placed ones onto the
 * pool. Per frame the DOM sees only transform / opacity writes; text is
 * written when a slot changes feature. Styles: src/ui/styles/labels.css.
 *
 * @license MIT
 */

export const STEM_PX = 14; // anchor dot → text baseline
const BOX_PAD_X = 6; // collision padding around the text
const BOX_PAD_Y = 3;

// Category → colour.  First match wins; order matters (e.g. "Seamount
// Chain" is a mount before it is a ridge-class province).
export const CATEGORIES = [
    { key: 'fluid', color: '#ff9a5c', re: /mud volcano|pockmark|seep|emission|mound|pingo|salt dome|gas|fluid/i },
    {
        key: 'canyon',
        color: '#5fd6ff',
        re: /canyon|valley|channel|gap|passage|fan|levee|apron|re-entrant|finger|lobe/i,
    },
    {
        key: 'mount',
        color: '#ffd166',
        re: /seamount|guyot|tablemount|knoll|hill|bank|peak|caldera|cone|reef|shoal|cap|spur|bar|ground/i,
    },
    { key: 'deep', color: '#b49cff', re: /trench|deep|basin|plain|hole|trough|seabight/i },
    {
        key: 'ridge',
        color: '#8fe39a',
        re: /ridge|rise|fracture|escarpment|scarp|plateau|terrace|rift|shelf|slope|province|borderland|saddle|sill|promontory|discordance/i,
    },
];
export const DEFAULT_COLOR = '#cfd8e3';

// Undersea rank → text tier (size / weight).  Ranks are log10(size km) + boost.
export const TIERS = [
    { min: 2.4, size: 14, weight: 700 },
    { min: 1.4, size: 12, weight: 700 },
    { min: -Infinity, size: 11, weight: 400 },
];

// Places: style per kind.  Countries sit centred on their label point with
// no pin; capitals and cities are pinned like the undersea features.
export const COUNTRY_TRACKING_PX = 1.5; // must match .uf-country letter-spacing
export const PLACE_STYLE = {
    country: (pop) => ({
        color: '#eef3f8',
        size: pop >= 1e8 ? 16 : pop >= 2e7 ? 14 : 12,
        weight: 700,
        stem: 0,
        cls: 'uf-country',
    }),
    capital: () => ({ color: '#ffffff', size: 12, weight: 700, stem: 1, cls: 'uf-capital' }),
    city: (pop) => ({
        color: '#d9dee8',
        size: pop >= 5e6 ? 12 : 11,
        weight: pop >= 5e6 ? 700 : 400,
        stem: 1,
        cls: 'uf-city',
    }),
};

/** Screen-space boxes shared by label layers for one frame. */
export class LabelCollider {
    constructor(max = 512) {
        this.boxes = new Float32Array(max * 4);
        this.max = max;
        this.n = 0;
    }

    reset() {
        this.n = 0;
    }

    /** Reserves a screen area (e.g. an open card) before labels are placed. */
    block(x0, y0, x1, y1) {
        if (this.n >= this.max) return;
        const o = this.n++ * 4;
        const b = this.boxes;
        b[o] = x0;
        b[o + 1] = y0;
        b[o + 2] = x1;
        b[o + 3] = y1;
    }

    /** Adds the box unless it overlaps one already placed or the list is full. */
    tryAdd(x0, y0, x1, y1) {
        if (this.n >= this.max) return false;
        const b = this.boxes;
        for (let p = 0, n = this.n * 4; p < n; p += 4) {
            if (x0 < b[p + 2] && x1 > b[p] && y0 < b[p + 3] && y1 > b[p + 1]) return false;
        }
        const o = this.n++ * 4;
        b[o] = x0;
        b[o + 1] = y0;
        b[o + 2] = x1;
        b[o + 3] = y1;
        return true;
    }
}

export class LabelBoard {
    /**
     * @param {object} opts
     * @param {HTMLElement} [opts.parent=document.body] - Where the label layer goes
     * @param {'undersea'|'places'} [opts.kind='undersea']
     * @param {string} opts.dataUrl
     * @param {LabelCollider} [opts.collider] - Shared with other boards; the
     *        caller resets it once per frame. Omitted → private, self-reset.
     * @param {string} [opts.className='uf-layer'] - The label layer's class
     * @param {string} [opts.id] - The label layer's id
     * @param {number} [opts.maxLabels=80] - DOM labels in the pool
     */
    constructor({
        parent = document.body,
        kind = 'undersea',
        dataUrl,
        collider,
        className = 'uf-layer',
        id = `uf-layer-${kind}`,
        maxLabels = 80,
    }) {
        this.kind = kind;
        this.maxLabels = maxLabels;
        this._collider = collider ?? new LabelCollider();
        this._ownsCollider = !collider;
        this._dataUrl = dataUrl;
        this._visible = true;
        this._loaded = false;
        this._disposed = false;
        this._selected = -1;
        this.shownCount = 0;

        this.layer = document.createElement('div');
        this.layer.className = className;
        if (id) this.layer.id = id;
        parent.appendChild(this.layer);

        this._slots = [];
        for (let s = 0; s < maxLabels; s++) {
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
            this.pop = Float64Array.from(d.pop);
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

        this.width = new Float32Array(n); // lazily measured, px
        this._slotOf = new Int16Array(n).fill(-1);
        this._shown = new Uint8Array(n); // placed last frame
        this._cand = new Int32Array(n);
        this._candX = new Float32Array(n);
        this._candY = new Float32Array(n);
        this._candA = new Float32Array(n);
        this._candPX = new Float32Array(n);
        this._candPY = new Float32Array(n);
        this._candPZ = new Float32Array(n);
        this._placed = new Int32Array(this.maxLabels);
        this._placedC = new Int32Array(this.maxLabels);
        this._placedBox = new Float32Array(this.maxLabels * 4); // x0, y0, x1, y1 on screen
        this._placedN = 0;
        this._loaded = true;
    }

    // ── Visibility ───────────────────────────────────────────────────

    setVisible(v) {
        this._visible = !!v;
        this.layer.style.display = this._visible ? '' : 'none';
    }

    get visible() {
        return this._visible;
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

    // ── Placement ────────────────────────────────────────────────────

    /**
     * Declutter the candidates _cand[0..nc) (in rank order): two passes, last
     * frame's labels kept first, then the rest fill. Results: _placed[0.._placedN)
     * are feature indices in rank order, _placedC the matching candidate slots.
     * @param {number} nc - Candidate count
     * @param {LabelCollider} collider
     */
    placeCandidates(nc, collider) {
        const cand = this._cand,
            cx = this._candX,
            cy = this._candY;
        const shown = this._shown;
        const max = this.maxLabels;
        this._placedN = 0;
        for (let pass = 0; pass < 2 && this._placedN < max; pass++) {
            const want = pass === 0 ? 1 : 0;
            for (let c = 0; c < nc && this._placedN < max; c++) {
                const i = cand[c];
                if (shown[i] !== want) continue;
                this._tryPlace(i, c, cx[c], cy[c], collider);
            }
        }
    }

    _tryPlace(i, c, sx, sy, collider) {
        let w = this.width[i];
        if (w === 0) w = this.width[i] = this._measure(i);
        const size = this.fsize[i];
        const x0 = sx - w / 2 - BOX_PAD_X,
            x1 = sx + w / 2 + BOX_PAD_X;
        let y0, y1;
        if (this.stem[i]) {
            // pinned: text above the dot
            y1 = sy + 4;
            y0 = sy - STEM_PX - size - 2 * BOX_PAD_Y;
        } else {
            // centred on the anchor
            y0 = sy - size / 2 - BOX_PAD_Y;
            y1 = sy + size / 2 + BOX_PAD_Y;
        }
        if (!collider.tryAdd(x0, y0, x1, y1)) return false;
        const o = this._placedN * 4;
        const box = this._placedBox;
        box[o] = x0;
        box[o + 1] = y0;
        box[o + 2] = x1;
        box[o + 3] = y1;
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
        const shown = this._shown,
            slotOf = this._slotOf,
            slots = this._slots;
        const placed = this._placed,
            np = this._placedN;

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
            const tx = Math.round(cx[c] * 2) / 2,
                ty = Math.round(cy[c] * 2) / 2;
            if (tx !== slot.tx || ty !== slot.ty) {
                slot.el.style.transform = `translate3d(${tx}px,${ty}px,0)`;
                slot.tx = tx;
                slot.ty = ty;
            }
            const op = Math.round(ca[c] * 20) / 20;
            if (op !== slot.op) {
                slot.el.style.opacity = String(op);
                slot.op = op;
            }
            shown[i] = 1;
        }
        this.shownCount = np;
    }

    // ── Lifecycle ────────────────────────────────────────────────────

    dispose() {
        if (this._disposed) return;
        this._disposed = true;
        this.layer.remove();
        this._slots.length = 0;
    }
}
