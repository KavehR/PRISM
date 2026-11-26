/**
 * SOSStationRenderer.js — OGC SOS station points with per-station timeseries.
 *
 * Stations are rendered as merged THREE.Points (one per sensor) with a
 * fixed screen-space pixel size. When the timeline scrubs, each station's
 * vertex color is updated from the nearest-in-time value of its cached
 * timeseries mapped through viridis (gradientRamp.js). Hover is
 * handled by `SOSTooltipProvider` against the same meshes.
 *
 * Planar mode applies the same (lon, lat) → (normX, normY) → scene
 * convention as CoastlineRenderer / WFSVectorRenderer. Spherical mode
 * bakes absolute sphere coords at `_SPHERE_R`, or where `setPlacement`
 * puts the stations (heights on both projections).
 *
 * The renderer's state lives entirely within this class — no dependency
 * on prism-app.html-scoped helpers. Callers:
 *   - `setStations(stations)`       — { id, lat, lon, name, timeseries[] }
 *   - `setTimeRange(min, max)`      — ms-epoch range
 *   - `setValueRange(min, max)`     — numeric range for colormap normalization
 *   - `setProgress(0..1)`           — timeline binding; updates per-station color
 *   - `setViewport(...)`            — its layer (SosLayer) hands the viewport for planar
 *   - `setOpacity / setPointSize / setProjection / setVisible / dispose`
 *
 * @license MIT
 */

import * as THREE from 'three';
import { createLogger } from '../../utils/Logger.js';
import { GLOBE_R, lonLatToSphere } from '../../utils/CoordinateTransforms.js';
import { VIRIDIS_STOPS, rampColour } from '../../utils/gradientRamp.js';
import { placedR, placedY } from '../../utils/placement.js';
import { grownRadius } from '../../layers/grownGlobe.js';

const log = createLogger('SOSStationRenderer');

// Planar Y — sea level (S8 datum: Y=0), like WMS overlays. Stations keep
// drawing on top (depthTest off).
const DEFAULT_Y_SLOT = 0;

// Sphere radius: the terrain's sea level (stations not placed on its ground); placed ones stand on their ground, as
// on the plane (no lift: drawn on top; Kaveh 2026-11-26, "Floating layers first")
const _SPHERE_R = GLOBE_R.sos;

const DEFAULT_POINT_SIZE = 10;
const IN_VIEW_EPS = 1e-4; // normalized viewport units, as WFS
const DEFAULT_OPACITY = 0.92;
const MISSING_GREY = new THREE.Color(0x666666);

/**
 * Map a normalized value in [0, 1] through viridis (every SOS dataset
 * shares it).
 * @private
 */
function _lutLookup(v, out) {
    if (!Number.isFinite(v)) {
        out.copy(MISSING_GREY);
        return;
    }
    const [r, g, b] = rampColour(VIRIDIS_STOPS, Math.max(0, Math.min(1, v)));
    out.setRGB(r / 255, g / 255, b / 255);
}

/**
 * Binary-search a sorted-by-time timeseries for the entry nearest `t`.
 * Assumes `series` is already time-sorted ascending (caller is responsible
 * — SOS responses typically are, but we don't enforce here).
 * @private
 */
function _nearestIndex(series, t) {
    const n = series.length;
    if (n === 0) return -1;
    if (t <= series[0].time) return 0;
    if (t >= series[n - 1].time) return n - 1;
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (series[mid].time <= t) lo = mid;
        else hi = mid;
    }
    const dLo = Math.abs(series[lo].time - t);
    const dHi = Math.abs(series[hi].time - t);
    return dLo <= dHi ? lo : hi;
}

export class SOSStationRenderer {
    /**
     * @param {THREE.Scene} scene
     * @param {Object} options
     * @param {string} [options.datasetId='']
     * @param {number} [options.opacity=0.92]
     * @param {number} [options.pointSize=10]    — screen-space pixels
     * @param {number} [options.yPosition=0]
     * @param {string} [options.projection='planar']
     * @param {Object} [options.globeClip] — GlobeBoxClip: on the globe only the stations inside its box are drawn
     */
    constructor(scene, options = {}) {
        this.scene = scene;
        this.globeClip = options.globeClip ?? null;
        this._growth = 1; // how many times the globe is grown (setGrowth)
        this.datasetId = options.datasetId || '';
        this.opacity = Number.isFinite(options.opacity) ? options.opacity : DEFAULT_OPACITY;
        this.pointSize = Number.isFinite(options.pointSize) ? options.pointSize : DEFAULT_POINT_SIZE;
        this.yPosition = Number.isFinite(options.yPosition) ? options.yPosition : DEFAULT_Y_SLOT;
        this.projection = options.projection === 'spherical' ? 'spherical' : 'planar';

        this._stations = []; // [{ id, lat, lon, name, timeseries:[{time,value}], uom }]
        this._planarIndex = []; // planar vertex → station index (stations in view)
        this._vp = null; // { scaleX, scaleZ, lonMin, lonMax, latMin, latMax }
        this._datasetVisible = true;
        this._altitudeAt = null; // (lon, lat, i) → metres station i stands at (setPlacement); null: sea level
        this._exag = { surface: 1, depth: 1 };

        this._timeMin = 0;
        this._timeMax = 0;
        this._valueMin = 0;
        this._valueMax = 1;
        this._progress = 0;
        // Per-station colormap scratch — cached RGB (r,g,b) and alpha.
        // Updated on every `setProgress` but also on value-range changes.
        this._stationColors = null; // Float32Array(nStations * 3)
        this._tmpColor = new THREE.Color();

        this._group = new THREE.Group();
        this._group.name = `sos-stations:${this.datasetId}`;
        this._group.renderOrder = 1001; // just above WFS vectors
        this._group.visible = this._datasetVisible;
        this.scene.add(this._group);

        // Screen-space points — `sizeAttenuation:false` keeps size
        // constant in pixels regardless of camera distance. `vertexColors`
        // lets the per-station color attribute drive colour; transparent +
        // depthTest:false so stations always draw on top.
        this._pointMat = new THREE.PointsMaterial({
            size: this.pointSize,
            sizeAttenuation: false,
            vertexColors: true,
            transparent: true,
            opacity: this.opacity,
            depthTest: false,
            depthWrite: false,
        });
        // On the globe only inside its data viewport box (nothing cut on the plane)
        this.globeClip?.patch(this._pointMat);

        this._planarMesh = null;
        this._sphericalMesh = null;

        log.info(`SOSStationRenderer created (${this.datasetId})`);
    }

    /**
     * Replace the station list + rebuild both projection meshes. Station
     * entries are expected to carry `{id, lat, lon, name, timeseries}`.
     * An empty / malformed list clears the meshes.
     */
    setStations(stations) {
        this._stations = Array.isArray(stations) ? stations.slice() : [];
        this._stationColors = new Float32Array(this._stations.length * 3);
        // Default colour: grey (missing value) until setProgress lands.
        for (let i = 0; i < this._stations.length; i++) {
            this._stationColors[i * 3] = MISSING_GREY.r;
            this._stationColors[i * 3 + 1] = MISSING_GREY.g;
            this._stationColors[i * 3 + 2] = MISSING_GREY.b;
        }
        this._rebuild();
    }

    /**
     * Where the stations stand: altitude in metres of station i at (lon, lat),
     * heights under surface / depth exaggeration (K07). Rebuilds both meshes.
     * @param {(lon: number, lat: number, i: number) => number} altitudeAt
     * @param {{surface: number, depth: number}} exaggeration
     */
    setPlacement(altitudeAt, exaggeration) {
        this._altitudeAt = altitudeAt;
        this._exag = exaggeration;
        if (this._stations.length > 0) this._rebuild();
    }

    /**
     * Set the timeline's absolute time bounds (ms-epoch). Progress is
     * interpreted against this window.
     */
    setTimeRange(minMs, maxMs) {
        this._timeMin = Number(minMs) || 0;
        this._timeMax = Number(maxMs) || 0;
    }

    /**
     * Set the numeric value range used for colormap normalization. When
     * both endpoints coincide the station colour collapses to the LUT
     * midpoint (shows stations exist without misleading colour gradient).
     */
    setValueRange(min, max) {
        this._valueMin = Number(min);
        this._valueMax = Number(max);
        this._applyProgress();
    }

    /**
     * Timeline binding. `progress ∈ [0, 1]` maps to the configured time
     * window; each station's vertex colour is set from the nearest-in-time
     * value in its cached timeseries.
     */
    setProgress(progress) {
        const p = Math.max(0, Math.min(1, Number(progress) || 0));
        this._progress = p;
        this._applyProgress();
    }

    _applyProgress() {
        if (!this._stations.length || !this._stationColors) return;
        const span = this._timeMax - this._timeMin;
        const t = this._timeMin + this._progress * (span > 0 ? span : 0);
        const vSpan = this._valueMax - this._valueMin;

        for (let i = 0; i < this._stations.length; i++) {
            const st = this._stations[i];
            const series = st.timeseries || [];
            const idx = _nearestIndex(series, t);
            if (idx < 0) {
                this._stationColors[i * 3] = MISSING_GREY.r;
                this._stationColors[i * 3 + 1] = MISSING_GREY.g;
                this._stationColors[i * 3 + 2] = MISSING_GREY.b;
                continue;
            }
            const v = series[idx].value;
            if (!Number.isFinite(v)) {
                this._stationColors[i * 3] = MISSING_GREY.r;
                this._stationColors[i * 3 + 1] = MISSING_GREY.g;
                this._stationColors[i * 3 + 2] = MISSING_GREY.b;
                continue;
            }
            const norm = vSpan > 0 ? (v - this._valueMin) / vSpan : 0.5;
            _lutLookup(norm, this._tmpColor);
            this._stationColors[i * 3] = this._tmpColor.r;
            this._stationColors[i * 3 + 1] = this._tmpColor.g;
            this._stationColors[i * 3 + 2] = this._tmpColor.b;
        }
        this._uploadColors();
    }

    _uploadColors() {
        if (!this._stationColors) return;
        const planar = this._planarMesh?.geometry.getAttribute('color');
        if (planar) {
            this._planarColors(planar.array);
            planar.needsUpdate = true;
        }
        const sphere = this._sphericalMesh?.geometry.getAttribute('color');
        if (sphere) {
            sphere.array.set(this._stationColors);
            sphere.needsUpdate = true;
        }
    }

    /** Fill `out` with the colours of the planar mesh's stations, in vertex order. */
    _planarColors(out) {
        this._planarIndex.forEach((st, v) => {
            out[v * 3] = this._stationColors[st * 3];
            out[v * 3 + 1] = this._stationColors[st * 3 + 1];
            out[v * 3 + 2] = this._stationColors[st * 3 + 2];
        });
        return out;
    }

    /**
     * Get a data accessor for a vertex index, used by SOSTooltipProvider.
     * Returns the station's raw state at current timeline progress.
     *
     * @param {number} vertexIndex
     */
    getStationData(vertexIndex) {
        const st = this._stations[this.projection === 'planar' ? this._planarIndex[vertexIndex] : vertexIndex];
        if (!st) return null;
        const span = this._timeMax - this._timeMin;
        const t = this._timeMin + this._progress * (span > 0 ? span : 0);
        const series = st.timeseries || [];
        const idx = _nearestIndex(series, t);
        const sample = idx >= 0 ? series[idx] : null;
        return {
            id: st.id,
            name: st.name || st.id,
            lat: st.lat,
            lon: st.lon,
            value: sample ? sample.value : NaN,
            time: sample ? sample.time : null,
            uom: st.uom || '',
            idx,
            totalSamples: series.length,
        };
    }

    _rebuild() {
        this._disposeMeshes();
        const n = this._stations.length;
        if (n === 0) return;

        // Colors attribute — shared geometry allocation pattern for both
        // projections. We build two independent BufferGeometries so each
        // can hold its own position attribute; the color attribute is
        // re-uploaded to both on every `setProgress` via `_uploadColors`.
        this._rebuildPlanar();
        this._rebuildSpherical();
        this._updateVisibility();
    }

    _rebuildPlanar() {
        this._planarIndex = [];
        const vp = this._vp;
        if (!vp) return; // no viewport yet: setViewport builds the mesh
        const lonRange = vp.lonMax - vp.lonMin;
        const latRange = vp.latMax - vp.latMin;
        if (lonRange <= 0 || latRange <= 0) return;

        // Only stations inside the data viewport; _planarIndex maps vertex → station.
        const positions = [];
        for (let i = 0; i < this._stations.length; i++) {
            const st = this._stations[i];
            const normX = (st.lon - vp.lonMin) / lonRange;
            const normY = (vp.latMax - st.lat) / latRange;
            if (normX < -IN_VIEW_EPS || normX > 1 + IN_VIEW_EPS || normY < -IN_VIEW_EPS || normY > 1 + IN_VIEW_EPS) {
                continue;
            }
            this._planarIndex.push(i);
            const y = this._altitudeAt ? placedY(this._altitudeAt(st.lon, st.lat, i), this._exag) : 0;
            positions.push((normX - 0.5) * vp.scaleX, y, (normY - 0.5) * vp.scaleZ);
        }
        const n = this._planarIndex.length;
        if (n === 0) return;
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
        geom.setAttribute('color', new THREE.BufferAttribute(this._planarColors(new Float32Array(n * 3)), 3));
        const mesh = new THREE.Points(geom, this._pointMat);
        mesh.frustumCulled = false;
        mesh.position.y = this.yPosition;
        mesh.renderOrder = 1001;
        this._group.add(mesh);
        this._planarMesh = mesh;
    }

    _rebuildSpherical() {
        const n = this._stations.length;
        if (n === 0) return;

        const positions = new Float32Array(n * 3);
        const colors = new Float32Array(this._stationColors);
        for (let i = 0; i < n; i++) {
            const st = this._stations[i];
            const r = this._altitudeAt ? placedR(this._altitudeAt(st.lon, st.lat, i), this._exag) : _SPHERE_R;
            // Lift and height over the globe's growth
            lonLatToSphere(st.lon, st.lat, grownRadius(r, this._growth), positions, i * 3);
        }
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
        const mesh = new THREE.Points(geom, this._pointMat);
        mesh.frustumCulled = false;
        mesh.renderOrder = 1001;
        this._group.add(mesh);
        this._sphericalMesh = mesh;
    }

    _disposeMeshes() {
        if (this._planarMesh) {
            this._group.remove(this._planarMesh);
            this._planarMesh.geometry?.dispose?.();
            this._planarMesh = null;
        }
        if (this._sphericalMesh) {
            this._group.remove(this._sphericalMesh);
            this._sphericalMesh.geometry?.dispose?.();
            this._sphericalMesh = null;
        }
    }

    setViewport(scaleX, scaleZ, lonMin, lonMax, latMin, latMax) {
        this._vp = { scaleX, scaleZ, lonMin, lonMax, latMin, latMax };
        // Cheap rebuild of the planar mesh only — positions change; the
        // spherical mesh is viewport-independent. Reuse cached colors.
        if (this._stations.length > 0) {
            if (this._planarMesh) {
                this._group.remove(this._planarMesh);
                this._planarMesh.geometry?.dispose?.();
                this._planarMesh = null;
            }
            this._rebuildPlanar();
            if (!this._sphericalMesh) this._rebuildSpherical();
            this._updateVisibility();
        }
    }

    setOpacity(opacity) {
        const v = Math.max(0, Math.min(1, Number(opacity) || 0));
        this.opacity = v;
        this._pointMat.opacity = v;
    }

    setPointSize(px) {
        const v = Math.max(2, Math.min(40, Number(px) || DEFAULT_POINT_SIZE));
        this.pointSize = v;
        this._pointMat.size = v;
    }

    setProjection(projection) {
        this.projection = projection === 'spherical' ? 'spherical' : 'planar';
        this._updateVisibility();
    }

    /**
     * The globe grown k times (Kaveh 2026-11-15, "Like the plane"): the stations' lift and height over k.
     * @param {number} k - At least 1
     */
    setGrowth(k) {
        if (k === this._growth) return;
        this._growth = k;
        if (!this._sphericalMesh) return;
        this._group.remove(this._sphericalMesh);
        this._sphericalMesh.geometry?.dispose?.();
        this._sphericalMesh = null;
        this._rebuildSpherical();
        this._updateVisibility();
    }

    setVisible(visible) {
        this._datasetVisible = !!visible;
        this._group.visible = this._datasetVisible;
        this._updateVisibility();
    }

    _updateVisibility() {
        const planarOn = this.projection === 'planar';
        if (this._planarMesh) this._planarMesh.visible = planarOn && this._datasetVisible;
        if (this._sphericalMesh) this._sphericalMesh.visible = !planarOn && this._datasetVisible;
    }

    /**
     * Accessor for tooltip providers. Returns the currently-visible point
     * mesh (planar or spherical) so raycasts only hit the active one.
     */
    getVisibleMesh() {
        if (this.projection === 'spherical') return this._sphericalMesh;
        return this._planarMesh;
    }

    dispose() {
        this._disposeMeshes();
        if (this._group) this.scene.remove(this._group);
        this._pointMat?.dispose?.();
        this._stations = [];
        this._stationColors = null;
        log.info(`SOSStationRenderer disposed (${this.datasetId})`);
    }
}

export default SOSStationRenderer;
