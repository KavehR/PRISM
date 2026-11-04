/**
 * TSLayer.js - Layer of a Tropical Signals station: its water column, a
 * 1 × 1 × depth box from sea level down to the seafloor at the station, its
 * footprint one size on screen for every station (Size on screen, px),
 * ray-marched through the temperatures (0..1 over the station's range) of
 * the period and frame of the timeline's shown date: the period started last
 * by then (else the first), the frame for the date (its last one after the
 * period ends). The layer reads the station file (dataSource.jsonFile under
 * basePath) and its period files; a station named by its file alone takes its
 * name and metadata from it. Heights follow the shared vertical rule
 * (metres × WORLD_Y_PER_METER × depth exaggeration); planar only.
 */
import * as THREE from 'three';
import { WORLD_Y_PER_METER } from '../../utils/CoordinateTransforms.js';
import { dataUrl } from '../../utils/appUrls.js';
import { createLogger } from '../../utils/Logger.js';
import {
    DEFAULT_VOLUME_GRADIENT,
    gradientPixels,
    gradientTexture,
    parseGradientCss,
} from '../../utils/gradientRamp.js';
import { datasetOpacity, shownDate, stepAt } from '../../layers/common.js';
import { TS_BASE_PATH, describeStation } from './stations.js';

const log = createLogger('TSLayer');

export const SCREEN_SIZE_PX = 10; // a column's footprint on screen
const FALLBACK_WIDTH = 0.008; // world units at SCREEN_SIZE_PX, without a camera to measure by
const SEAFLOOR_M = 20.9; // a station file without its seafloor depth
const STATION_DEG = 0.02; // a station's point as a box, for the bounds

// Stations reading their files at once: a project reopened holds hundreds,
// and their requests started together run the browser out of connections
const LOADING_MAX = 24;
// The stations in the page: one added later takes their size on screen
const live = new Set();
const _at = new THREE.Vector3();
let loading = 0;
const waiting = [];

/** @returns {Promise<void>} Once a loading slot is free */
function takeSlot() {
    if (loading < LOADING_MAX) {
        loading++;
        return Promise.resolve();
    }
    return new Promise((resolve) => waiting.push(resolve));
}

/** The next station waiting takes the slot. */
function freeSlot() {
    const next = waiting.shift();
    if (next) next();
    else loading--;
}

/** @param {Object} host - LayerList host */
export function createTSLayer(dataset, host) {
    return new TSLayer(dataset, host);
}

/** @returns {Object[]} The station layers among the app's layers */
export function tsLayers(app) {
    return app?.layers ? [...app.layers.values()].filter((l) => l instanceof TSLayer) : [];
}

/** @returns {Object|null} The station layer of that dataset */
export function tsLayerOf(app, datasetId) {
    const layer = app?.layers?.get(datasetId);
    return layer instanceof TSLayer ? layer : null;
}

const VERTEX_SHADER = `
    varying vec3 vOrigin;
    varying vec3 vDirection;
    void main() {
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vOrigin = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz;
        vDirection = position - vOrigin;
        gl_Position = projectionMatrix * mvPos;
    }
`;

const FRAGMENT_SHADER = `
    precision highp float;
    precision highp sampler3D;
    uniform sampler3D volumeTex;
    uniform sampler2D rampTexture;
    uniform float opacity;
    uniform float raySteps;
    varying vec3 vOrigin;
    varying vec3 vDirection;
    vec2 hitBox(vec3 orig, vec3 dir) {
        vec3 invDir = 1.0 / dir;
        vec3 t1 = min((vec3(-0.5) - orig) * invDir, (vec3(0.5) - orig) * invDir);
        vec3 t2 = max((vec3(-0.5) - orig) * invDir, (vec3(0.5) - orig) * invDir);
        return vec2(max(max(t1.x, t1.y), t1.z), min(min(t2.x, t2.y), t2.z));
    }
    void main() {
        vec3 rayDir = normalize(vDirection);
        vec2 bounds = hitBox(vOrigin, rayDir);
        if (bounds.x > bounds.y) discard;
        bounds.x = max(bounds.x, 0.0);
        float dt = (bounds.y - bounds.x) / raySteps;
        vec4 accum = vec4(0.0);
        for (float i = 0.0; i < 128.0; i++) {
            if (i >= raySteps) break;
            vec3 pos = vOrigin + rayDir * (bounds.x + dt * (i + 0.5));
            float val = texture(volumeTex, pos + 0.5).r;
            vec4 color = texture(rampTexture, vec2(val, 0.5));
            color.a *= opacity * dt * 10.0;
            accum.rgb += (1.0 - accum.a) * color.rgb * color.a;
            accum.a += (1.0 - accum.a) * color.a;
            if (accum.a > 0.95) break;
        }
        gl_FragColor = accum;
    }
`;

class TSLayer {
    constructor(dataset, host) {
        this.dataset = dataset;
        this.host = host;
        this.root = new THREE.Group(); // carries the render order
        this.root.name = `ts-layer:${dataset.id}`;
        // Drawn after the terrain (1) and its depth clear (2) until the Outliner orders it
        this.root.renderOrder = 100;
        host.scene.add(this.root);
        this._visible = true;
        this._mode = host.projection();
        this._view = null;
        this._exag = { surface: 1, depth: 1 };
        // One size on screen for every station: one without its own takes theirs
        const own = dataset.visualization?.screenSize;
        this._sizePx = own ?? live.values().next().value?._sizePx ?? SCREEN_SIZE_PX;
        if (own == null && this._sizePx !== SCREEN_SIZE_PX) (dataset.visualization ??= {}).screenSize = this._sizePx;
        live.add(this);
        this._inView = true;
        this._abort = new AbortController();
        /** The station file: {station, depths, numDepths, temperature, periods, …} */
        this.meta = null;
        /** Periods that loaded, in time order: {data, meta, startMs, endMs} */
        this.periods = [];
        this.mesh = null;
        this.texture = null;
        this._shownPeriod = null;
        this._shownFrame = -1;
        // The default volume ramp, the stations' colours since they exist
        this.gradientTexture = gradientTexture(gradientPixels(parseGradientCss(DEFAULT_VOLUME_GRADIENT), null));
        /** Resolves true once the column is drawn, false when the station could not load. */
        this.ready = this._read();
    }

    /** Read the station's files; a failed read is tried again when the station is shown again. */
    _read() {
        return this._load().catch((err) => {
            if (this._disposed) return false;
            log.warn(`${this.dataset.name} did not load: ${err?.message || err}`);
            this._failed = true;
            return false;
        });
    }

    async _load() {
        await takeSlot();
        try {
            return this._disposed ? false : await this._loadFiles();
        } finally {
            freeSlot();
        }
    }

    async _loadFiles() {
        const src = this.dataset.dataSource || {};
        const base = src.basePath || TS_BASE_PATH;
        const signal = this._abort.signal;
        const res = await fetch(dataUrl(base + src.jsonFile), { signal });
        if (!res.ok) throw new Error(`HTTP ${res.status} for ${src.jsonFile}`);
        const meta = await res.json();
        // Named by its file alone (a bundle entry): the rest comes from the file
        if (!this.dataset.tsMetadata?.station) describeStation(this.dataset, meta);
        const periods = await Promise.all(
            meta.periods.map(async (pm) => {
                const r = await fetch(dataUrl(base + pm.binFile), { signal });
                if (!r.ok) {
                    log.warn(`Failed to load ${pm.binFile}`);
                    return null;
                }
                const data = new Float32Array(await r.arrayBuffer());
                return { data, meta: pm, startMs: pm.firstEpoch * 1000, endMs: pm.lastEpoch * 1000 };
            })
        );
        if (this._disposed) return false;
        this.meta = meta;
        this.periods = periods.filter(Boolean).sort((a, b) => a.startMs - b.startMs);
        if (!this.periods.length) return false;
        // Its span from its own periods (a project saved before kept a span cut
        // at the last-listed period's end)
        if (this.dataset.tsMetadata) this.dataset.tsMetadata.timeRange = this.timeSpan();
        this._build(meta);
        this.setProgress(this.host.timeline?.progress?.() ?? 0);
        this.host.timeline?.register(this);
        return true;
    }

    /** The column: a 1 × 1 × depth texture in a box, rotated so its depth axis points down. */
    _build(meta) {
        const nD = meta.numDepths;
        const tex = new THREE.Data3DTexture(new Float32Array(nD), 1, 1, nD);
        tex.format = THREE.RedFormat;
        tex.type = THREE.FloatType;
        tex.wrapS = tex.wrapT = tex.wrapR = THREE.ClampToEdgeWrapping;
        this.texture = tex;
        this._applyInterpolation();
        const material = new THREE.ShaderMaterial({
            transparent: true,
            depthWrite: false,
            side: THREE.DoubleSide,
            uniforms: {
                volumeTex: { value: tex },
                rampTexture: { value: this.gradientTexture },
                opacity: { value: datasetOpacity(this.dataset, 1) },
                // Ribbon stations hold few depths: fewer steps
                raySteps: { value: meta.ribbonStation ? 12 : 64 },
            },
            vertexShader: VERTEX_SHADER,
            fragmentShader: FRAGMENT_SHADER,
        });
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material);
        mesh.name = 'ts-water-column';
        mesh.frustumCulled = false;
        mesh.rotation.x = Math.PI / 2; // texture depth (local z) runs from the top down
        mesh.renderOrder = this.root.renderOrder;
        this.mesh = mesh;
        this.root.add(mesh);
        this._applyPlacement();
        this._applyShown();
    }

    // ── Time ────────────────────────────────────────────────────────────

    /** Timeline: the shown date's period and frame (hidden stations catch up when shown). */
    setProgress(progress) {
        this._progress = progress;
        if (!this.periods.length || !this._shown()) return;
        const t = shownDate(this.host.timeline?.range?.(), progress, this.timeSpan());
        let period = null;
        for (const p of this.periods) if (p.startMs <= t && (!period || p.startMs > period.startMs)) period = p;
        period ??= this.periods[0];
        const frame = stepAt({ steps: period.meta.frameCount, startMs: period.startMs, endMs: period.endMs }, t);
        this._setFrame(period, frame);
    }

    _setFrame(period, frame) {
        if (period === this._shownPeriod && frame === this._shownFrame) return;
        const nD = this.meta.numDepths;
        const off = frame * nD;
        if (off + nD > period.data.length) return;
        this._shownPeriod = period;
        this._shownFrame = frame;
        this.texture.image.data.set(period.data.subarray(off, off + nD));
        this.texture.needsUpdate = true;
        this.host.requestRender?.();
    }

    /** @returns {{min: number, max: number}} Earliest period start → latest period end (epoch ms) */
    timeSpan() {
        const ps = this.periods;
        if (ps.length) return { min: ps[0].startMs, max: Math.max(...ps.map((p) => p.endMs)) };
        const tr = this.dataset.tsMetadata?.timeRange;
        return { min: tr?.min ?? 0, max: tr?.max ?? 0 };
    }

    // ── Placement ───────────────────────────────────────────────────────

    _station() {
        return this.meta?.station || this.dataset.tsMetadata?.station || null;
    }

    /** At the station in the view, from sea level down to the seafloor (shared depth rule). */
    _applyPlacement() {
        const st = this._station();
        const v = this._view;
        if (!st || !v) return;
        const lonRange = v.lonMax - v.lonMin;
        const latRange = v.latMax - v.latMin;
        if (!(lonRange > 0 && latRange > 0)) return;
        this._inView = st.lon >= v.lonMin && st.lon <= v.lonMax && st.lat >= v.latMin && st.lat <= v.latMax;
        if (!this.mesh) return;
        const seafloorM = st.seafloorDepth || SEAFLOOR_M;
        const yPerM = WORLD_Y_PER_METER * this._exag.depth;
        this.mesh.scale.z = seafloorM * yPerM;
        this.mesh.position.set(
            ((st.lon - v.lonMin) / lonRange - 0.5) * v.scaleX,
            (-seafloorM / 2) * yPerM,
            ((v.latMax - st.lat) / latRange - 0.5) * v.scaleZ
        );
        this._applyScreenSize();
    }

    /** Its footprint: _sizePx across on screen, at its distance from the camera (perspective). */
    _applyScreenSize() {
        const cam = this.host.camera?.();
        const canvas = this.host.canvas?.();
        let perPx = FALLBACK_WIDTH / SCREEN_SIZE_PX;
        if (cam?.isOrthographicCamera && canvas?.clientWidth) {
            perPx = (cam.right - cam.left) / (cam.zoom * canvas.clientWidth);
        } else if (cam?.isPerspectiveCamera && canvas?.clientHeight) {
            const dist = cam.position.distanceTo(this.mesh.getWorldPosition(_at));
            perPx = (2 * dist * Math.tan((cam.fov * Math.PI) / 360)) / canvas.clientHeight;
        }
        const width = this._sizePx * perPx;
        this.mesh.scale.x = width;
        this.mesh.scale.y = width;
    }

    _shown() {
        return !!this.mesh && !!this._view && this._visible && this._mode === 'planar' && this._inView;
    }

    _applyShown() {
        if (!this.mesh) return;
        const shown = this._shown();
        this.mesh.visible = shown;
        if (shown && this._progress !== undefined) this.setProgress(this._progress);
    }

    // ── Contract ────────────────────────────────────────────────────────

    /** Per frame: the footprint keeps its size on screen as the camera moves. */
    tick() {
        if (this.mesh?.visible) this._applyScreenSize();
    }

    /** Size on screen of its footprint, px (the stations share one: their bridges set them all). */
    setScreenSize(px) {
        (this.dataset.visualization ??= {}).screenSize = px;
        this._sizePx = px;
        if (this.mesh) this._applyScreenSize();
        this.host.requestRender?.();
    }

    setVisible(visible) {
        this._visible = !!visible;
        // Its files could not be read (a request lost among many): read them again
        if (this._visible && this._failed) {
            this._failed = false;
            this.ready = this._read();
        }
        this._applyShown();
    }

    setProjection(mode) {
        this._mode = mode;
        this._applyShown();
    }

    setViewport(view) {
        this._view = view;
        this._applyPlacement();
        this._applyShown();
    }

    setExaggeration(surface, depth) {
        this._exag = { surface, depth };
        this._applyPlacement();
    }

    setOpacity(opacity) {
        if (this.mesh) this.mesh.material.uniforms.opacity.value = opacity;
    }

    /** Interpolation between depths: 'nearest' or 'linear' (the dataset's visualization.renderMode). */
    setInterpolation(mode) {
        (this.dataset.visualization ??= {}).renderMode = mode;
        this._applyInterpolation();
    }

    _applyInterpolation() {
        if (!this.texture) return;
        const filter = this.dataset.visualization?.renderMode === 'nearest' ? THREE.NearestFilter : THREE.LinearFilter;
        this.texture.minFilter = filter;
        this.texture.magFilter = filter;
        this.texture.needsUpdate = true;
    }

    setRenderOrder(order) {
        this.root.renderOrder = order;
        if (this.mesh) this.mesh.renderOrder = order;
    }

    /** The station's point (as a box STATION_DEG wide), sea level down to its seafloor. */
    getBounds() {
        const st = this._station();
        if (!st) return { west: -180, east: 180, south: -90, north: 90 };
        const d = STATION_DEG / 2;
        return {
            west: st.lon - d,
            east: st.lon + d,
            south: st.lat - d,
            north: st.lat + d,
            topM: 0,
            bottomM: -(st.seafloorDepth || SEAFLOOR_M),
        };
    }

    // ── Probe ───────────────────────────────────────────────────────────

    /**
     * Data Analysis probe: temperatures along the ray through the shown
     * column (0..1, top down). Columns are tested before volumes (priority 0).
     */
    sampleAt(raycaster) {
        if (!this.mesh?.visible) return null;
        const hits = raycaster.intersectObject(this.mesh, false);
        if (hits.length < 2) return null;
        const entry = hits[0].point.clone();
        const exit = hits[hits.length - 1].point.clone();
        return {
            distance: hits[0].distance,
            priority: 0,
            dataType: 'TS Water Column',
            entry,
            exit,
            samples: this.samplesBetween(entry, exit),
            depthRange: this.depthRange(),
        };
    }

    /** Values sampled from `entry` to `exit` (world points), as sampleAt. */
    samplesBetween(entry, exit) {
        const data = this.texture?.image?.data;
        if (!data || !this.mesh) return [];
        const D = this.texture.image.depth;
        const inv = new THREE.Matrix4().copy(this.mesh.matrixWorld).invert();
        const a = entry.clone().applyMatrix4(inv);
        const b = exit.clone().applyMatrix4(inv);
        const n = Math.max(D, 32);
        const samples = [];
        for (let i = 0; i < n; i++) {
            const t = i / (n - 1);
            const u = a.x + 0.5 + (b.x - a.x) * t;
            const v = a.y + 0.5 + (b.y - a.y) * t;
            const w = a.z + 0.5 + (b.z - a.z) * t;
            if (u < 0 || u > 1 || v < 0 || v > 1 || w < 0 || w > 1) continue;
            samples.push({ depth: t, norm: data[Math.min(Math.floor(w * D), D - 1)], u, v, w });
        }
        return samples;
    }

    /** Depths of the first and last levels (metres, negative down), for the probe graph. */
    depthRange() {
        const depths = this.meta?.depths || this.dataset.tsMetadata?.depths;
        if (!depths?.length) return null;
        return { surfaceDepth: -depths[0], bottomDepth: -depths[depths.length - 1], unit: 'm' };
    }

    /** Geographic position and depth (km down) of a world point, in the planar view's frame. */
    geoAt(point) {
        const v = this._view;
        if (!v) return { lon: 0, lat: 0, depthKm: 0 };
        return {
            lon: v.lonMin + (point.x / v.scaleX + 0.5) * (v.lonMax - v.lonMin),
            lat: v.latMax - (point.z / v.scaleZ + 0.5) * (v.latMax - v.latMin),
            depthKm: -point.y / (WORLD_Y_PER_METER * this._exag.depth) / 1000,
        };
    }

    /** World points of the column's top and bottom centre. */
    columnEnds() {
        if (!this.mesh) return null;
        this.mesh.updateWorldMatrix(true, false);
        return {
            top: new THREE.Vector3(0, 0, -0.5).applyMatrix4(this.mesh.matrixWorld),
            bottom: new THREE.Vector3(0, 0, 0.5).applyMatrix4(this.mesh.matrixWorld),
        };
    }

    dispose() {
        this._disposed = true;
        live.delete(this);
        this._abort.abort();
        this.host.timeline?.unregister(this);
        this.host.scene.remove(this.root);
        if (this.mesh) {
            this.mesh.geometry.dispose();
            this.mesh.material.dispose();
        }
        this.texture?.dispose();
        this.gradientTexture.dispose();
        this.mesh = null;
        this.periods = [];
    }
}
