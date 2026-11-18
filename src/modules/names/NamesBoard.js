/**
 * NamesBoard.js — The boards behind PRISM's Names layers (index.js).
 *
 * One stage per 3-D view (keyed by its scene): a label layer over the view's
 * canvas, one board per names file (places first, then the seafloor) and the
 * collision list they share, so names never overlap. Each Names dataset shows
 * one row of a file (families.js); per frame the stage projects the names of
 * the rows shown, in the file's rank order, on the plane (inside the data
 * viewport only) or on the globe (its near side only), and each board places
 * and draws them (src/ui/labels/LabelBoard.js). Names stand at the GEBCO
 * height their file gives, under the shared exaggeration (placement.js).
 */
import * as THREE from 'three';
import { LabelBoard, LabelCollider } from '../../ui/labels/LabelBoard.js';
import { lonLatToSphere } from '../../utils/CoordinateTransforms.js';
import { placedR, placedY } from '../../utils/placement.js';
import { grownRadius, inGlobeBox, wholeGlobe } from '../../layers/grownGlobe.js';
import { dataUrl } from '../../utils/appUrls.js';
import { PLACES_FILE, PLACE_KINDS, SEAFLOOR_FAMILIES, SEAFLOOR_FILE, familyOfTerm } from './families.js';

const MAX_LABELS = 80;
const SCREEN_MARGIN = 40; // px beyond the view before a name is culled
const FILES = [PLACES_FILE, SEAFLOOR_FILE]; // placing order: places win a contested spot
const KIND_LABEL = { country: 'Country', capital: 'Capital', city: 'City' };

const _clip = new THREE.Matrix4();
const _view = new THREE.Matrix4();
const _local = new THREE.Matrix4();
const _cam = new THREE.Vector3();
const _p = [0, 0, 0];

function esc(s) {
    return String(s).replace(
        /[&<>"']/g,
        (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    );
}

const metres = (v) => `${Math.round(v).toLocaleString('en-US')} m`;

/** One names file: its rows, which of them are shown, and their labels. */
class NamesBoard extends LabelBoard {
    constructor(parent, file, collider) {
        super({
            parent,
            kind: file === PLACES_FILE ? 'places' : 'undersea',
            dataUrl: dataUrl(file),
            collider,
            className: 'names-board',
            id: '',
            maxLabels: MAX_LABELS,
        });
        this.file = file;
        this.rows = file === PLACES_FILE ? PLACE_KINDS : SEAFLOOR_FAMILIES;
        this._showing = this.rows.map(() => new Set()); // the layers showing each row
        this.rowAlpha = new Float32Array(this.rows.length).fill(1);
        this.rowScale = new Float32Array(this.rows.length).fill(1);
        this._reading = null;
    }

    /** @returns {number} The row's index on this board, -1 if none */
    rowIndex(show) {
        return this.rows.findIndex((r) => r.id === show);
    }

    /** Read the file once: each name gets its row, and on the seafloor its row's colour. */
    read() {
        this._reading ??= this.load()
            .then(() => {
                if (this._disposed) return;
                const n = this.count;
                const rowOfKey = (key) => this.rows.findIndex((r) => r.id === key);
                this.row = new Int8Array(n);
                if (this.kind === 'places') {
                    const byKind = this.kinds.map(rowOfKey);
                    for (let i = 0; i < n; i++) this.row[i] = byKind[this.kindIdx[i]];
                } else {
                    const byTerm = this.terms.map((t) => rowOfKey(familyOfTerm(t)));
                    for (let i = 0; i < n; i++) {
                        const r = (this.row[i] = byTerm[this.termIdx[i]]);
                        if (r >= 0) this.color[i] = this.rows[r].color;
                    }
                }
                this._baseSize = Uint8Array.from(this.fsize);
                this.rowScale.forEach((s, r) => s !== 1 && this._applyScale(r));
            })
            .catch((err) => {
                this._reading = null; // a later layer reads it again
                throw err;
            });
        return this._reading;
    }

    /** A layer shows its row, or stops. */
    show(r, layer, on) {
        if (r < 0) return;
        if (on) this._showing[r].add(layer);
        else this._showing[r].delete(layer);
    }

    setRowAlpha(r, alpha) {
        if (r >= 0) this.rowAlpha[r] = alpha;
    }

    /** The row's text size, × its own. */
    setRowScale(r, scale) {
        if (r < 0 || this.rowScale[r] === scale) return;
        this.rowScale[r] = scale;
        if (this._loaded && this.row) {
            this._applyScale(r);
            this.resetPlacement(); // every label restyled at the next frame
        }
    }

    _applyScale(r) {
        const s = this.rowScale[r];
        for (let i = 0; i < this.count; i++) {
            if (this.row[i] !== r) continue;
            this.fsize[i] = Math.max(6, Math.round(this._baseSize[i] * s));
            this.width[i] = 0;
        }
    }

    /**
     * Project the names of the rows shown, place and draw them.
     * @param {Object} f - The frame (NamesStage._frame)
     * @param {number} W - View width, px
     * @param {number} H - View height, px
     * @param {LabelCollider} collider
     */
    frame(f, W, H, collider) {
        if (!this._loaded || !this.row || this._disposed) return;
        const on = this._showing.map((s) => s.size > 0);
        const alpha = this.rowAlpha;
        const lat = this.lat,
            lon = this.lon,
            elev = this.elev,
            row = this.row;
        const me = f.scene,
            m = f.clip,
            exag = f.exaggeration;
        const cand = this._cand,
            cx = this._candX,
            cy = this._candY,
            ca = this._candA;
        let nc = 0;
        if (on.some(Boolean)) {
            for (let i = 0, n = this.count; i < n; i++) {
                const r = row[i];
                if (r < 0 || !on[r] || alpha[r] <= 0) continue;
                const lo = lon[i],
                    la = lat[i],
                    e = elev[i];
                let x, y, z;
                if (f.planar) {
                    // Nothing outside the data viewport
                    if (lo < f.lonMin || lo > f.lonMax || la < f.latMin || la > f.latMax) continue;
                    x = (lo - f.lonC) * f.kx;
                    z = (f.latC - la) * f.kz;
                    y = placedY(e, exag);
                } else {
                    // Nothing outside the globe's data viewport box; heights over its growth
                    if (f.box && !inGlobeBox(f.box, lo, la)) continue;
                    lonLatToSphere(lo, la, grownRadius(placedR(e, exag), f.growth), _p);
                    x = _p[0];
                    y = _p[1];
                    z = _p[2];
                    // The near side only: the tangent plane there faces the camera
                    if (x * f.camX + y * f.camY + z * f.camZ <= x * x + y * y + z * z) continue;
                }
                const wx = me[0] * x + me[4] * y + me[8] * z + me[12];
                const wy = me[1] * x + me[5] * y + me[9] * z + me[13];
                const wz = me[2] * x + me[6] * y + me[10] * z + me[14];
                const cw = m[3] * wx + m[7] * wy + m[11] * wz + m[15];
                if (cw <= 0) continue; // behind the camera
                const cz = m[2] * wx + m[6] * wy + m[10] * wz + m[14];
                if (cz < -cw || cz > cw) continue; // nearer than the near plane, or beyond the far one
                const sx = (((m[0] * wx + m[4] * wy + m[8] * wz + m[12]) / cw) * 0.5 + 0.5) * W;
                const sy = (0.5 - ((m[1] * wx + m[5] * wy + m[9] * wz + m[13]) / cw) * 0.5) * H;
                if (sx < -SCREEN_MARGIN || sx > W + SCREEN_MARGIN || sy < -SCREEN_MARGIN || sy > H + SCREEN_MARGIN) {
                    continue;
                }
                cand[nc] = i;
                cx[nc] = sx;
                cy[nc] = sy;
                ca[nc] = alpha[r];
                nc++;
            }
        }
        this.placeCandidates(nc, collider);
        this._commit(cand, cx, cy, ca, nc);
    }

    /** @returns {number} The name of row r under the view point (x, y) px, else -1 */
    pick(x, y, r) {
        const box = this._placedBox,
            placed = this._placed;
        for (let p = 0; p < this._placedN; p++) {
            const i = placed[p];
            if (this.row[i] !== r) continue;
            const o = p * 4;
            if (x >= box[o] && x <= box[o + 2] && y >= box[o + 1] && y <= box[o + 3]) return i;
        }
        return -1;
    }

    /** Underline name fi while its tooltip shows (−1: none). */
    highlight(fi) {
        if (fi === this._selected || !this._loaded) return;
        const prev = this._selected;
        this._selected = fi;
        if (prev >= 0 && this._slotOf[prev] >= 0) this._slots[this._slotOf[prev]].el.classList.remove('selected');
        if (fi >= 0 && this._slotOf[fi] >= 0) this._slots[this._slotOf[fi]].el.classList.add('selected');
    }

    /**
     * @param {number} i
     * @param {[string, string][]} [extra] - More lines, before the source
     * @returns {string} Tooltip HTML of name i (`info` is the places' details, LabelBoard)
     */
    tooltip(i, extra = []) {
        const la = this.lat[i],
            lo = this.lon[i],
            e = this.elev[i];
        const what = this.kind === 'places' ? KIND_LABEL[this.rows[this.row[i]].id] : this.terms[this.termIdx[i]];
        const where = `${Math.abs(la).toFixed(3)}°${la >= 0 ? 'N' : 'S'} ${Math.abs(lo).toFixed(3)}°${lo >= 0 ? 'E' : 'W'}`;
        const line = (label, value) =>
            `<div style="color:#aaa;font-size:11px;">${esc(label)}: <span style="color:#ddd;">${esc(value)}</span></div>`;
        let html = '<div style="font-size:12px;max-width:280px;">';
        html += `<div style="font-weight:bold;color:${this.color[i]};margin-bottom:3px;">${esc(this.names[i])}</div>`;
        html += `<div style="color:#aaa;font-size:11px;">${esc(what)} · ${where}</div>`;
        if (this.kind === 'places') {
            const info = this.info?.[i];
            if (info?.country && this.rows[this.row[i]].id !== 'country') html += line('Country', info.country);
            if (this.pop[i] > 0) html += line('Population', Math.round(this.pop[i]).toLocaleString('en-US'));
            html += line('Elevation (GEBCO)', metres(e));
        } else {
            html += line(e < 0 ? 'Seafloor (GEBCO)' : 'Elevation (GEBCO)', metres(Math.abs(e)));
        }
        for (const [label, value] of extra) html += line(label, value);
        const src = this.sources?.[this.src ? this.src[i] : 0]?.name;
        if (src) html += `<div style="color:#778;font-size:10px;margin-top:3px;">${esc(src)}</div>`;
        return `${html}</div>`;
    }

    /** @returns {number} How many names row r has */
    countOf(r) {
        let n = 0;
        for (let i = 0; i < this.count; i++) if (this.row[i] === r) n++;
        return n;
    }

    /** @returns {{text: string, url: string}[]} Where row r's names come from */
    sourcesOf(r) {
        const used = new Set();
        for (let i = 0; i < this.count; i++) if (this.row[i] === r) used.add(this.src ? this.src[i] : 0);
        return [...used]
            .sort((a, b) => a - b)
            .map((s) => this.sources?.[s])
            .filter(Boolean)
            .map((s) => ({ text: s.name, url: s.url }));
    }

    /** @returns {{west: number, east: number, south: number, north: number}|null} Row r's extent */
    boundsOf(r) {
        let west = Infinity,
            east = -Infinity,
            south = Infinity,
            north = -Infinity;
        for (let i = 0; i < this.count; i++) {
            if (this.row[i] !== r) continue;
            west = Math.min(west, this.lon[i]);
            east = Math.max(east, this.lon[i]);
            south = Math.min(south, this.lat[i]);
            north = Math.max(north, this.lat[i]);
        }
        return west <= east ? { west, east, south, north } : null;
    }
}

const STAGES = new WeakMap(); // scene → stage

/** The Names stage of a host's view, made on first use. */
export function namesStage(host) {
    let stage = STAGES.get(host.scene);
    if (!stage) {
        stage = new NamesStage(host);
        STAGES.set(host.scene, stage);
    }
    return stage;
}

/** A view's names: its label layer, its boards, the layers that show their rows. */
class NamesStage {
    constructor(host) {
        this.host = host;
        // The globe's growth and data viewport box, from the member layers (setGrowth, setGlobeBox)
        this.growth = 1;
        this.globeBox = null;
        this.collider = new LabelCollider(512);
        this.layer = document.createElement('div');
        this.layer.className = 'names-layer';
        this.boards = new Map(); // file → board
        this.members = [];
        this._size = '';
    }

    /** @returns {NamesBoard} The board of a names file */
    board(file) {
        let board = this.boards.get(file);
        if (!board) {
            board = new NamesBoard(this.layer, file, this.collider);
            this.boards.set(file, board);
        }
        return board;
    }

    attach(layer) {
        if (!this.members.includes(layer)) this.members.push(layer);
    }

    /** The last layer gone, the stage goes too. */
    detach(layer) {
        this.members = this.members.filter((m) => m !== layer);
        if (this.members.length) return;
        for (const board of this.boards.values()) board.dispose();
        this.boards.clear();
        this.layer.remove();
        STAGES.delete(this.host.scene);
    }

    /** Each member ticks every frame; the first one places every name. */
    tick(layer) {
        if (layer === this.members[0]) this._frame();
    }

    _frame() {
        const canvas = this.host.canvas?.();
        const camera = this.host.camera?.();
        const parent = canvas?.parentElement;
        if (!parent || !camera) return;
        if (this.layer.parentElement !== parent) parent.appendChild(this.layer);
        const W = canvas.clientWidth,
            H = canvas.clientHeight;
        const size = `${canvas.offsetLeft},${canvas.offsetTop},${W},${H}`;
        if (size !== this._size) {
            this._size = size;
            Object.assign(this.layer.style, {
                left: `${canvas.offsetLeft}px`,
                top: `${canvas.offsetTop}px`,
                width: `${W}px`,
                height: `${H}px`,
            });
        }
        // Before the render: the camera's pose of this frame
        camera.updateMatrixWorld();
        _view.copy(camera.matrixWorld).invert();
        _clip.multiplyMatrices(camera.projectionMatrix, _view);
        const scene = this.host.scene;
        scene.updateWorldMatrix?.(true, false);
        _cam.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(_local.copy(scene.matrixWorld).invert());
        const v = this.host.view();
        const lonRange = v.lonMax - v.lonMin,
            latRange = v.latMax - v.latMin;
        const planar = this.host.projection() !== 'spherical';
        const f = {
            planar,
            growth: planar ? 1 : this.growth,
            box: planar || wholeGlobe(this.globeBox) ? null : this.globeBox,
            lonMin: v.lonMin,
            lonMax: v.lonMax,
            latMin: v.latMin,
            latMax: v.latMax,
            lonC: v.lonMin + lonRange / 2,
            latC: v.latMax - latRange / 2,
            kx: v.scaleX / lonRange,
            kz: v.scaleZ / latRange,
            exaggeration: this.host.exaggeration(),
            scene: scene.matrixWorld.elements,
            clip: _clip.elements,
            camX: _cam.x,
            camY: _cam.y,
            camZ: _cam.z,
        };
        this.collider.reset();
        for (const file of FILES) this.boards.get(file)?.frame(f, W, H, this.collider);
    }
}
