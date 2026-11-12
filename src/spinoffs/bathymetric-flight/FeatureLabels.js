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
 *
 * The file, the presentation, the declutter and the DOM pool are the shared
 * LabelBoard's (src/ui/labels/LabelBoard.js). Here: the flight's projection
 * and the info card. One pass over the anchors per frame (typed arrays, no
 * allocation) rejects everything outside the terrain's support disk or the
 * view; the board places the rest.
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
import { LabelBoard, LabelCollider } from '../../ui/labels/LabelBoard.js';

export { LabelCollider };

const MAX_LABELS = 80;
const EDGE_FADE = 0.12; // fraction of the support radius faded at the rim
const RADIUS_INSET = 0.98; // stay inside the clip circle
const SCREEN_MARGIN = 40; // px beyond the viewport before a label is culled

const _pm = new THREE.Matrix4();

export class FeatureLabels extends LabelBoard {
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
        super({ parent, kind, dataUrl, collider, maxLabels: MAX_LABELS });
        this.onSelect = null; // (fi) => void, fired when a label is opened
        // Card lifecycle for the spy view (undersea only):
        this.onCardDetails = null; // (fi, details) => void, once details are loaded
        this.onCardClose = null; // () => void, card closed or switched away
        this._detailsUrl = detailsUrl;
        this._details = null;
        this._detailsPromise = null;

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
    }

    // ── Visibility / selection ───────────────────────────────────────

    setVisible(v) {
        super.setVisible(v);
        if (!this._visible) this.select(-1);
    }

    get selected() {
        return this._selected;
    }

    /** Details record for fi (undersea); null for places or on failure. */
    async details(fi) {
        if (this.kind === 'places') return this.info[fi];
        try {
            return (await this._loadDetails()).items[fi];
        } catch {
            return null;
        }
    }

    /** Open the info card for feature fi (−1 closes it). */
    async select(fi) {
        const prev = this._selected;
        this._selected = fi;
        if (prev >= 0 && this._slotOf?.[prev] >= 0) {
            this._slots[this._slotOf[prev]].el.classList.remove('selected');
        }
        if (prev >= 0 && prev !== fi) this.onCardClose?.();
        if (fi < 0) {
            this.card.root.classList.remove('visible');
            return;
        }
        if (this._slotOf[fi] >= 0) this._slots[this._slotOf[fi]].el.classList.add('selected');
        if (this.kind === 'places') {
            this._renderCard(fi, this.info[fi]);
            return;
        }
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
            this._detailsPromise.catch(() => {
                this._detailsPromise = null;
            });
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
        if (!this._loaded || !this._visible || this._disposed) {
            this._placedN = 0;
            return 0;
        }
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

        const lat = this.lat,
            lon = this.lon,
            elev = this.elev;
        const cand = this._cand,
            cx = this._candX,
            cy = this._candY,
            ca = this._candA;
        const px = this._candPX,
            py = this._candPY,
            pz = this._candPZ;
        let nc = 0;

        for (let i = 0, n = this.count; i < n; i++) {
            let dLat = lat[i] - s.lat;
            dLat -= 180 * Math.round(dLat / 180); // DEM wraps latitude
            if (dLat > degR || dLat < -degR) continue;
            let dLon = lon[i] - s.lon;
            dLon -= 360 * Math.round(dLon / 360);
            if (dLon > degR || dLon < -degR) continue;

            const x = dLon * k,
                z = -dLat * k;
            const d2 = x * x + z * z;
            if (d2 > R2) continue;
            const e = elev[i];
            const y = e * (e >= 0 ? kSurf : kDepth);

            // Pivot frame → world (rotation about Y, plus translation).
            const wx = pe[0] * x + pe[4] * y + pe[8] * z + pe[12];
            const wy = pe[1] * x + pe[5] * y + pe[9] * z + pe[13];
            const wz = pe[2] * x + pe[6] * y + pe[10] * z + pe[14];

            const cw = m[3] * wx + m[7] * wy + m[11] * wz + m[15];
            if (cw <= near) continue; // behind the camera
            const sx = (((m[0] * wx + m[4] * wy + m[8] * wz + m[12]) / cw) * 0.5 + 0.5) * W;
            const sy = (0.5 - ((m[1] * wx + m[5] * wy + m[9] * wz + m[13]) / cw) * 0.5) * H;
            if (sx < -SCREEN_MARGIN || sx > W + SCREEN_MARGIN || sy < -SCREEN_MARGIN || sy > H + SCREEN_MARGIN)
                continue;

            cand[nc] = i;
            cx[nc] = sx;
            cy[nc] = sy;
            px[nc] = x;
            py[nc] = y;
            pz[nc] = z;
            // Fade over the outer rim of the disk.
            const rim = (1 - Math.sqrt(d2) / R) / EDGE_FADE;
            ca[nc] = rim >= 1 ? 1 : rim;
            nc++;
        }

        // Two passes in rank order: keep last frame's labels, then fill.
        this.placeCandidates(nc, collider);
        return nc;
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
        const la = this.lat[fi],
            lo = this.lon[fi];
        const what =
            this.kind === 'places'
                ? { country: 'Country', capital: 'Capital', city: 'City' }[this.kinds[this.kindIdx[fi]]]
                : this.terms[this.termIdx[fi]];
        const rows = [],
            paras = [];
        const row = (k, v) => {
            if (v != null && v !== '') rows.push([k, String(v)]);
        };
        const para = (k, v) => {
            if (v) paras.push([k, String(v)]);
        };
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
            sub:
                `${what} · ` +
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
        this.layer.removeEventListener('click', this._onLayerClick);
        this.card.root.remove();
        super.dispose();
    }
}
