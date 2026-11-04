/**
 * GeotracesLayer.js - Layer of a GEOTRACES station: its water column from
 * sea level down to its deepest sample (metres × WORLD_Y_PER_METER × depth
 * exaggeration), its footprint one size on screen (Size on screen, px), ray-
 * marched through the chosen parameter's values down its levels (its bottles
 * resampled, 0..1 over the parameter's range, linear or logarithmic; no
 * colour where no sample reaches). On the timeline the column fills with
 * colour from the surface down while the station was sampled; before, it
 * stands faint and grey. Every station of the
 * page shows one parameter, scale, interpolation and size (the bridges set
 * them all; a station added later takes theirs). Planar only.
 */
import * as THREE from 'three';
import { WORLD_Y_PER_METER } from '../../utils/CoordinateTransforms.js';
import { createLogger } from '../../utils/Logger.js';
import {
    DEFAULT_VOLUME_GRADIENT,
    gradientPixels,
    gradientTexture,
    parseGradientCss,
} from '../../utils/gradientRamp.js';
import { datasetOpacity, shownDate } from '../../layers/common.js';
import {
    COLUMN_HIT_BOX,
    COLUMN_VERTEX_SHADER,
    columnMesh,
    planarSpot,
    worldPerPx,
} from '../../layers/stationColumn.js';
import {
    CASTS,
    COLUMN_LEVELS,
    DEFAULT_PARAMETER,
    castTimes,
    columnValues,
    describeStation,
    normalized,
    parameterOf,
    readParameter,
    readSection,
    sampled,
} from './stations.js';

const log = createLogger('GeotracesLayer');

export const SCREEN_SIZE_PX = 10; // a column's footprint on screen
const FALLBACK_WIDTH = 0.008; // world units at SCREEN_SIZE_PX, without a camera to measure by
const STATION_DEG = 0.02; // a station's point as a box, for the bounds
const GHOST_ALPHA = 0.15; // a station not yet sampled at the shown date
const FILL_SHARE = 0.015; // a column fills over at least this share of the timeline
/** The settings every station shares: visualization key → default. */
export const SHARED = Object.freeze({
    parameter: DEFAULT_PARAMETER,
    scale: 'auto',
    renderMode: 'linear',
    screenSize: SCREEN_SIZE_PX,
});
/** The values a shared setting can take, where they are few. */
const CHOICES = Object.freeze({ scale: ['auto', 'linear', 'log'], renderMode: ['linear', 'nearest'] });

// The stations in the page: one added later takes their settings
const live = new Set();

/** @param {Object} host - LayerList host */
export function createGeotracesLayer(dataset, host) {
    return new GeotracesLayer(dataset, host);
}

/** @returns {Object|null} The station layer of that dataset */
export function geotracesLayerOf(app, datasetId) {
    const layer = app?.layers?.get(datasetId);
    return layer instanceof GeotracesLayer ? layer : null;
}

const FRAGMENT_SHADER = `
    precision highp float;
    precision highp sampler3D;
    uniform sampler3D volumeTex; // r: value × coverage, g: coverage
    uniform sampler2D rampTexture;
    uniform float opacity;
    uniform float raySteps;
    uniform float revealed; // the top share of the column sampled by the shown date
    uniform float ghost; // opacity of the rest
    varying vec3 vOrigin;
    varying vec3 vDirection;
    ${COLUMN_HIT_BOX}
    void main() {
        vec3 rayDir = normalize(vDirection);
        vec2 bounds = hitBox(vOrigin, rayDir);
        if (bounds.x > bounds.y) discard;
        bounds.x = max(bounds.x, 0.0);
        float dt = (bounds.y - bounds.x) / raySteps;
        vec4 accum = vec4(0.0);
        for (float i = 0.0; i < 128.0; i++) {
            if (i >= raySteps) break;
            vec3 uvw = vOrigin + rayDir * (bounds.x + dt * (i + 0.5)) + 0.5;
            vec4 color;
            if (uvw.z <= revealed) {
                vec2 s = texture(volumeTex, uvw).rg;
                if (s.g < 0.5) continue;
                color = texture(rampTexture, vec2(s.r / s.g, 0.5));
                color.a *= opacity * dt * 10.0;
            } else {
                color = vec4(vec3(0.62), ghost * opacity * dt * 10.0);
            }
            accum.rgb += (1.0 - accum.a) * color.rgb * color.a;
            accum.a += (1.0 - accum.a) * color.a;
            if (accum.a > 0.95) break;
        }
        if (accum.a <= 0.0) discard;
        gl_FragColor = accum;
    }
`;

const esc = (s) =>
    String(s ?? '').replace(
        /[&<>"']/g,
        (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    );

const metres = (m) => `${Math.round(m).toLocaleString('en-US')} m`;

/** A value as the tooltip shows it: 3 significant digits, never in exponent form. */
function shown(v) {
    const a = Math.abs(v);
    if (a >= 100) return v.toFixed(1);
    if (a >= 1) return v.toFixed(2);
    return v.toPrecision(3);
}

class GeotracesLayer {
    constructor(dataset, host) {
        this.dataset = dataset;
        this.host = host;
        this.root = new THREE.Group(); // carries the render order
        this.root.name = `geotraces-layer:${dataset.id}`;
        // Drawn after the terrain (1) and its depth clear (2) until the Outliner orders it
        this.root.renderOrder = 100;
        host.scene.add(this.root);
        this._visible = true;
        this._mode = host.projection();
        this._view = null;
        this._exag = { surface: 1, depth: 1 };
        this._inView = true;
        this._revealed = 1;
        // The shared settings: its own, else the other stations', else the defaults
        // (a dataset's own render mode starts as another type's, 'iso')
        const other = live.values().next().value?.dataset.visualization;
        const vis = (dataset.visualization ??= {});
        for (const [key, value] of Object.entries(SHARED)) {
            const ok = (v) => v != null && (!CHOICES[key] || CHOICES[key].includes(v));
            if (!ok(vis[key])) vis[key] = ok(other?.[key]) ? other[key] : value;
        }
        live.add(this);
        this.section = null;
        this.station = null;
        this.parameter = null;
        this.bottles = null; // the shown parameter's bottles at this station
        this._linear = null; // the shown values 0..1 over the parameter's range, linear (probe)
        this.mesh = null;
        this.texture = null;
        this.gradientTexture = gradientTexture(gradientPixels(parseGradientCss(DEFAULT_VOLUME_GRADIENT), null));
        /** Resolves true once the column is drawn, false when the station could not load. */
        this.ready = this._read();
    }

    /** Read the section and the shown parameter; a failed read is tried again when shown again. */
    _read() {
        return this._load().catch((err) => {
            if (this._disposed) return false;
            log.warn(`${this.dataset.name} did not load: ${err?.message || err}`);
            this._failed = true;
            return false;
        });
    }

    async _load() {
        const path = this.dataset.dataSource?.path;
        if (!path) throw new Error('no section file');
        const section = await readSection(path);
        if (this._disposed) return false;
        const station = describeStation(this.dataset, section);
        if (!station) throw new Error(`no station ${this.dataset.dataSource?.station} in ${path}`);
        this.section = section;
        this.station = station;
        this._build();
        await this._showParameter(this.dataset.visualization.parameter);
        if (this._disposed) return false;
        this.setProgress(this.host.timeline?.progress?.() ?? 1);
        this.host.timeline?.register(this);
        return true;
    }

    /** The column: a 1 × 1 × levels texture (value × coverage, coverage) in a box. */
    _build() {
        const tex = new THREE.Data3DTexture(new Float32Array(COLUMN_LEVELS * 2), 1, 1, COLUMN_LEVELS);
        tex.format = THREE.RGFormat;
        tex.type = THREE.FloatType;
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.wrapS = tex.wrapT = tex.wrapR = THREE.ClampToEdgeWrapping;
        tex.needsUpdate = true;
        this.texture = tex;
        const material = new THREE.ShaderMaterial({
            transparent: true,
            depthWrite: false,
            side: THREE.DoubleSide,
            uniforms: {
                volumeTex: { value: tex },
                rampTexture: { value: this.gradientTexture },
                opacity: { value: datasetOpacity(this.dataset, 1) },
                raySteps: { value: 64 },
                revealed: { value: this._revealed },
                ghost: { value: GHOST_ALPHA },
            },
            vertexShader: COLUMN_VERTEX_SHADER,
            fragmentShader: FRAGMENT_SHADER,
        });
        this.mesh = columnMesh(material, 'geotraces-water-column');
        this.mesh.renderOrder = this.root.renderOrder;
        this.root.add(this.mesh);
        this._applyPlacement();
        this._applyShown();
    }

    // ── Parameter ───────────────────────────────────────────────────────

    /** Show a parameter of the section (its id; an unknown one: the section's first). */
    async _showParameter(id) {
        const parameter = parameterOf(this.section, id);
        if (!parameter) return;
        const byStation = await readParameter(this.dataset.dataSource.path, parameter);
        if (this._disposed) return;
        // A later choice won meanwhile
        if (parameterOf(this.section, this.dataset.visualization.parameter) !== parameter) return;
        // One the section lacks: the one shown (its first)
        this.dataset.visualization.parameter = parameter.id;
        this.parameter = parameter;
        this.bottles = byStation.get(this.section.stations.indexOf(this.station)) ?? null;
        // The probe and the gradient's labels read the dataset's range and unit
        Object.assign(this.dataset.dataMetadata, { valueRange: { ...parameter.range }, unit: parameter.unit });
        this._fill();
    }

    /** The column's levels from the shown parameter's bottles, as the scale and interpolation say. */
    _fill() {
        if (!this.texture || !this.parameter) return;
        const vis = this.dataset.visualization;
        const values = columnValues(this.bottles, this.station.maxDepth, vis.renderMode);
        this._linear = normalized(values, this.parameter.range, 'linear');
        // Auto: the parameter's own (logarithmic over more than two decades)
        const scale = vis.scale === 'auto' ? this.parameter.scale || 'linear' : vis.scale;
        const shownValues = scale === 'log' ? normalized(values, this.parameter.range, 'log') : this._linear;
        const data = this.texture.image.data;
        for (let k = 0; k < COLUMN_LEVELS; k++) {
            const v = shownValues[k];
            const has = !Number.isNaN(v);
            data[2 * k] = has ? v : 0;
            data[2 * k + 1] = has ? 1 : 0;
        }
        this.texture.needsUpdate = true;
        this.host.requestRender?.();
    }

    /** Show a parameter (its id); every station shows the same (the bridges set them all). */
    setParameter(id) {
        this.dataset.visualization.parameter = id;
        if (this.section) return this._showParameter(id);
        return Promise.resolve();
    }

    /** Colour scale over the parameter's range: 'auto' (the parameter's), 'linear' or 'log'. */
    setScale(scale) {
        this.dataset.visualization.scale = scale;
        this._fill();
    }

    /** Between bottles: 'linear' (blended) or 'nearest' (each bottle's band). */
    setInterpolation(mode) {
        this.dataset.visualization.renderMode = mode;
        this._fill();
    }

    // ── Time ────────────────────────────────────────────────────────────

    /** The section's span (epoch ms). */
    timeSpan() {
        const tr = this.section?.timeRange || this.dataset.dataMetadata?.timeRange;
        return { min: tr?.min ?? 0, max: tr?.max ?? 0 };
    }

    /**
     * Timeline: how much of the column was sampled by the shown date. It
     * fills while it was sampled (stations.js sampled; at least 1.5 % of the
     * timeline, to be seen playing), done by the timeline's end.
     */
    setProgress(progress) {
        this._progress = progress;
        if (!this.station) return;
        const shownRange = this.host.timeline?.range?.();
        const own = this.timeSpan();
        const t = shownDate(shownRange, progress, own);
        const range = shownRange?.max > shownRange?.min ? shownRange : own;
        const [start, end] = sampled(this.station);
        let fill = Math.max(end - start, FILL_SHARE * (range.max - range.min));
        if (range.max > start) fill = Math.min(fill, range.max - start);
        this._shownTime = t;
        this._setRevealed(fill > 0 ? Math.min(1, Math.max(0, (t - start) / fill)) : t >= start ? 1 : 0);
    }

    _setRevealed(share) {
        if (share === this._revealed) return;
        this._revealed = share;
        if (this.mesh) this.mesh.material.uniforms.revealed.value = share;
        this.host.requestRender?.();
    }

    // ── Placement ───────────────────────────────────────────────────────

    /** At the station in the view, from sea level down to its deepest sample (shared depth rule). */
    _applyPlacement() {
        const st = this.station;
        const v = this._view;
        if (!st || !v) return;
        const spot = planarSpot(st, v);
        if (!spot) return;
        this._inView = spot.inView;
        if (!this.mesh) return;
        const depthM = st.maxDepth || 1;
        const yPerM = WORLD_Y_PER_METER * this._exag.depth;
        this.mesh.scale.z = depthM * yPerM;
        this.mesh.position.set(spot.x, (-depthM / 2) * yPerM, spot.z);
        this._applyScreenSize();
    }

    /** Its footprint: Size on screen across, at its distance from the camera. */
    _applyScreenSize() {
        const width =
            this.dataset.visualization.screenSize * worldPerPx(this.host, this.mesh, FALLBACK_WIDTH / SCREEN_SIZE_PX);
        this.mesh.scale.x = width;
        this.mesh.scale.y = width;
    }

    _shown() {
        return !!this.mesh && !!this._view && this._visible && this._mode === 'planar' && this._inView;
    }

    _applyShown() {
        if (this.mesh) this.mesh.visible = this._shown();
    }

    // ── Contract ────────────────────────────────────────────────────────

    /** Per frame: the footprint keeps its size on screen as the camera moves. */
    tick() {
        if (this.mesh?.visible) this._applyScreenSize();
    }

    /** Size on screen of its footprint, px (one for every station: the bridges set them all). */
    setScreenSize(px) {
        this.dataset.visualization.screenSize = px;
        if (this.mesh) this._applyScreenSize();
        this.host.requestRender?.();
    }

    setVisible(visible) {
        this._visible = !!visible;
        // Its files could not be read: read them again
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
        this.dataset.visualization.opacity = opacity;
        if (this.mesh) this.mesh.material.uniforms.opacity.value = opacity;
    }

    setRenderOrder(order) {
        this.root.renderOrder = order;
        if (this.mesh) this.mesh.renderOrder = order;
    }

    /** The station's point (as a box STATION_DEG wide), sea level down to its deepest sample. */
    getBounds() {
        const st = this.station || this.dataset.geotracesMetadata?.station;
        if (!st) return { west: -180, east: 180, south: -90, north: 90 };
        const d = STATION_DEG / 2;
        return {
            west: st.lon - d,
            east: st.lon + d,
            south: st.lat - d,
            north: st.lat + d,
            topM: 0,
            bottomM: -(st.maxDepth || 0),
        };
    }

    // ── Hover ───────────────────────────────────────────────────────────

    hoverTargets() {
        return this.mesh?.visible ? [this.mesh] : [];
    }

    /** The station, when it was sampled, and the shown parameter at the depth pointed at. */
    hoverInfo(hit) {
        const st = this.station;
        if (!st) return null;
        const leg = this.section?.legs?.find((l) => l.id === st.leg);
        const lines = [
            `<b>${esc(this.dataset.name)}</b>`,
            esc(leg?.label ?? st.leg),
            `${esc(castTimes(st.span ?? st.casts))} · ${Math.abs(st.lat).toFixed(3)}°${st.lat >= 0 ? 'N' : 'S'} ${Math.abs(st.lon).toFixed(3)}°${st.lon >= 0 ? 'E' : 'W'}`,
        ];
        const p = this.parameter;
        if (p && this._shownTime < sampled(st)[0]) {
            lines.push('<i>Not sampled yet at the date shown</i>');
        } else if (p) {
            const depth = Math.min(st.maxDepth, Math.max(0, -hit.point.y / (WORLD_Y_PER_METER * this._exag.depth)));
            const b = this._nearestBottle(depth);
            if (b) {
                const cast = b.cast > 0 ? ` (${CASTS[b.cast] ?? 'cast'})` : '';
                lines.push(
                    `${esc(p.label)}: <b>${shown(b.value)}${p.unit ? ' ' + esc(p.unit) : ''}</b> at ${metres(b.depth)}${esc(cast)}`
                );
            } else {
                lines.push(`${esc(p.label)}: not measured here`);
            }
        }
        lines.push(`Deepest sample ${metres(st.maxDepth)}`);
        return lines.join('<br>');
    }

    /** The shown parameter's bottle nearest to a depth (m). */
    _nearestBottle(depth) {
        const b = this.bottles;
        if (!b?.depth.length) return null;
        let best = 0;
        for (let i = 1; i < b.depth.length; i++) {
            if (Math.abs(b.depth[i] - depth) < Math.abs(b.depth[best] - depth)) best = i;
        }
        return { depth: b.depth[best], value: b.value[best], cast: b.cast[best] };
    }

    // ── Probe ───────────────────────────────────────────────────────────

    /**
     * Data Analysis probe: the shown parameter along the ray through the
     * column (0..1 over its range, linear, top down). Columns are tested
     * before volumes (priority 0).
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
            dataType: 'GEOTRACES Station',
            entry,
            exit,
            samples: this.samplesBetween(entry, exit),
            depthRange: this.depthRange(),
        };
    }

    /** Values sampled from `entry` to `exit` (world points), as sampleAt; none where no sample reaches. */
    samplesBetween(entry, exit) {
        const data = this._linear;
        if (!data || !this.mesh) return [];
        const D = data.length;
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
            const norm = data[Math.min(Math.floor(w * D), D - 1)];
            if (!Number.isNaN(norm)) samples.push({ depth: t, norm, u, v, w });
        }
        return samples;
    }

    /** Sea level to the deepest sample (metres, negative down), for the probe graph. */
    depthRange() {
        const st = this.station;
        return st ? { surfaceDepth: 0, bottomDepth: -st.maxDepth, unit: 'm' } : null;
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
        this.host.timeline?.unregister(this);
        this.host.scene.remove(this.root);
        if (this.mesh) {
            this.mesh.geometry.dispose();
            this.mesh.material.dispose();
        }
        this.texture?.dispose();
        this.gradientTexture.dispose();
        this.mesh = null;
    }
}
