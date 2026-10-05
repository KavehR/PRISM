/**
 * S111Renderer.js — IHO S-111 Surface Current Visualization
 *
 * Extracted from prism-app.html (Operation UX Shield Phase 5, H8).
 * Manages animated vector arrows, motion trails, coordinate mapping,
 * timeline integration, and tooltip for S-111 current data.
 *
 * Coordinate helpers (lonToSceneX, latToSceneZ, refreshScale) are
 * public — used by S-102 and S-104 positioning code.
 *
 * @param {Object} app - The APP global object (dependency injection)
 */

import * as THREE from 'three';
import { createLogger } from '../../utils/Logger.js';
import { GLOBE_R, STACK_OFFSET_M, LEGACY_PLANAR_Y } from '../../utils/CoordinateTransforms.js';
import { projectManager } from '../../project/ProjectManager.js';
import { Dataset, DataSpec } from '../../project/Dataset.js';
import { S111ParticleLayer } from './S111ParticleLayer.js';
import { S111ParticleLayer3D } from './S111ParticleLayer3D.js';
import { S111SmokeLayer } from './S111SmokeLayer.js';

const log = createLogger('S111Renderer');

// ── Organization lookup for IHO country codes ──
const _S111_ORG_MAP = { FR: 'SHOM', GB: 'UKHO', US: 'NOAA', DE: 'BSH', NO: 'NHS', JP: 'JHOD' };

/**
 * Valid cells of one step from a layer's 2-D speed/direction frames (the
 * surface slice for 3-D streams). Same validity rule as the arrows: no-data
 * sentinel and the 0.1 mm/s floor for below-seabed zeros.
 */
function _surfaceCells(meta, speed, direction, step) {
    const { nLon, nLat } = meta.grid;
    const { west, east, south, north } = meta.bounds;
    const offset = step * nLon * nLat;
    const cells = [];
    for (let r = 0; r < nLat; r++) {
        const lat = south + (r / Math.max(nLat - 1, 1)) * (north - south);
        for (let c = 0; c < nLon; c++) {
            const i = offset + r * nLon + c;
            const spd = speed[i];
            if (!(spd > meta.noDataValue + 1) || spd < 1e-4) continue;
            const lon = west + (c / Math.max(nLon - 1, 1)) * (east - west);
            cells.push({ lat, lon, speed: spd, direction: direction[i] });
        }
    }
    return cells;
}

export class S111Renderer {
    constructor(app) {
        this._app = app;
        this._layers = [];
        this._projA = new THREE.Vector3();
        this._projB = new THREE.Vector3();
        this._trailMultiplier = 1.0; // 1.0 = 20px default, user-adjustable up to 10x
        this._arrowScale = 1.0; // arrow size multiplier (1.0 = 15px screen-space)
        this._cachedScale = null;
        // Monotonic layer ID so splicing a layer out (Remote Streams removal,
        // subset-apply replace) never collides with a future push's ID. Array
        // position is NOT a stable handle — callers look up via `findLayer`.
        this._nextLayerIndex = 0;
        // Particle Flow Mode — NASA "perpetual ocean" alternative to arrows.
        // When on, each visible layer owns an `S111ParticleLayer` that
        // shadows the arrow mesh. Activated via setParticleMode(true). See
        // S111ParticleLayer.js for the per-cell advection + respawn logic.
        this._particleMode = false;
        this._particleOptions = { particleCount: 1500, trailLength: 40, trailPct: 100 };
        // Smoke Mode — dense point-sprite cloud with additive blending.
        this._smokeMode = false;
        this._smokeOptions = { count: 20000, pointSize: 5, colorMode: 0, trailPct: 0 };
        // Gradient LUT — 256-entry RGB (0-1) lookup table for speed→color.
        // All three modes (arrows, particles, smoke) sample from this.
        this._gradientLUT = new Float32Array(256 * 3);
        this._initDefaultGradientLUT();
        // Color normalization ceiling: set by the gradient adapter so
        // renderers normalize speed by the same range the LUT was built
        // for.  When null, falls back to per-layer meta.speed.max.
        this._gradientNormMax = null;
        // Physics toggles (apply to particles + smoke advection/coloring)
        this._verticalDrift = false;
        this._vorticityColor = false;
        this._extendedTrails = false;
        this._showArrows = true; // arrows visible alongside particles/smoke when true
        // Stochastic diffusion (Griffa 1996): Brownian noise representing
        // unresolved sub-grid turbulent mixing. Kh in m²/s.
        this._diffusion = false;
        this._diffusionKh = 30; // horizontal eddy diffusivity (m²/s), typical Med mesoscale
        this._diffusionVHRatio = 1 / 6; // Kv/Kh ratio — 1/6 per Schroeder/Marshall & Schott deep convection scaling
        // Bathymetric steering: GEBCO gradient repulsion near coast/seabed
        this._bathySteering = false;
    }

    /** Build the default blue→cyan→green→yellow→red speed ramp LUT. */
    _initDefaultGradientLUT() {
        const lut = this._gradientLUT;
        for (let i = 0; i < 256; i++) {
            const norm = i / 255;
            const off = i * 3;
            if (norm < 0.25) {
                lut[off] = 0;
                lut[off + 1] = norm * 4;
                lut[off + 2] = 1;
            } else if (norm < 0.5) {
                lut[off] = 0;
                lut[off + 1] = 1;
                lut[off + 2] = 1 - (norm - 0.25) * 4;
            } else if (norm < 0.75) {
                lut[off] = (norm - 0.5) * 4;
                lut[off + 1] = 1;
                lut[off + 2] = 0;
            } else {
                lut[off] = 1;
                lut[off + 1] = 1 - (norm - 0.75) * 4;
                lut[off + 2] = 0;
            }
        }
    }

    /** Replace the gradient LUT (called by gradient adapter). */
    setGradientLUT(lut) {
        if (lut?.length === 256 * 3) this._gradientLUT = lut;
    }

    set gradientNormMax(v) {
        this._gradientNormMax = v;
    }
    get gradientNormMax() {
        return this._gradientNormMax;
    }

    /** Sample the gradient at normalized speed (0-1). Returns [r, g, b] in 0-1. */
    sampleGradient(norm) {
        const idx = Math.max(0, Math.min(255, Math.round(norm * 255))) * 3;
        const lut = this._gradientLUT;
        return [lut[idx], lut[idx + 1], lut[idx + 2]];
    }

    // ── Physics toggles ──

    setVerticalDrift(v) {
        this._verticalDrift = !!v;
    }
    get verticalDrift() {
        return this._verticalDrift;
    }

    setVorticityColor(v) {
        this._vorticityColor = !!v;
    }
    get vorticityColor() {
        return this._vorticityColor;
    }

    setExtendedTrails(v) {
        this._extendedTrails = !!v;
        const maxAge = v ? 900 : 300;
        for (const layer of this._layers) {
            if (layer.smoke) layer.smoke.maxAge = maxAge;
            if (layer.particles) layer.particles.maxAge = maxAge;
        }
    }
    get extendedTrails() {
        return this._extendedTrails;
    }

    setDiffusion(v) {
        this._diffusion = !!v;
    }
    get diffusion() {
        return this._diffusion;
    }
    setDiffusionKh(v) {
        this._diffusionKh = Math.max(1, Math.min(200, v));
    }
    get diffusionKh() {
        return this._diffusionKh;
    }
    setDiffusionVHRatio(v) {
        this._diffusionVHRatio = Math.max(0.01, Math.min(1.0, v));
    }
    get diffusionVHRatio() {
        return this._diffusionVHRatio;
    }

    setBathySteering(v) {
        this._bathySteering = !!v;
    }
    get bathySteering() {
        return this._bathySteering;
    }

    setShowArrows(v) {
        this._showArrows = !!v;
        for (const layer of this._layers) this._applyLayerVisibility(layer, layer._userVisible);
    }
    get showArrows() {
        return this._showArrows;
    }

    // ── Public accessors ──

    get layers() {
        return this._layers;
    }

    get trailMultiplier() {
        return this._trailMultiplier;
    }
    set trailMultiplier(v) {
        this._trailMultiplier = v;
    }

    get arrowScale() {
        return this._arrowScale;
    }
    set arrowScale(v) {
        this._arrowScale = Math.max(0.1, Math.min(10, v));
    }

    // ── Coordinate mapping (public — used by S-102, S-104) ──

    /**
     * Refresh the cached viewport + scale for planar coordinate mapping.
     * Called at the start of each redraw batch.
     */
    refreshScale() {
        this._cachedScale = this._getScale();
    }

    /**
     * Convert longitude to scene X coordinate (planar projection).
     * Uses CoastlineRenderer's viewport pipeline for exact alignment.
     */
    lonToSceneX(lon) {
        const { scaleX, vp } = this._cachedScale || this._getScale();
        return ((lon - vp.lonMin) / (vp.lonMax - vp.lonMin) - 0.5) * scaleX;
    }

    /**
     * Convert latitude to scene Z coordinate (planar projection).
     * Uses CoastlineRenderer's viewport pipeline for exact alignment.
     */
    latToSceneZ(lat) {
        const { scaleZ, vp } = this._cachedScale || this._getScale();
        return ((vp.latMax - lat) / (vp.latMax - vp.latMin) - 0.5) * scaleZ;
    }

    // ── Layer management ──

    /**
     * Remove all S-111 layers from the scene and clean up resources.
     */
    clearLayers() {
        for (const layer of this._layers) {
            this._app.scene.remove(layer.mesh);
            layer.mesh.geometry?.dispose();
            layer.mesh.material?.dispose();
            layer.particles?.dispose();
            layer.particles = null;
            layer.smoke?.dispose();
            layer.smoke = null;
        }
        this._layers.length = 0;
        document.getElementById('goto-layer-bar')?.remove();
        // Remove dataset from ProjectManager
        if (this._app.s111DatasetId) {
            projectManager.removeDataset(this._app.s111DatasetId);
            this._app.s111DatasetId = null;
        }
        // Unregister from TimelineAnimator
        if (this._app._s111TimelineAdapter) {
            this._app.timelineAnimator?.unregisterRenderer(this._app._s111TimelineAdapter);
            this._app._s111TimelineAdapter = null;
        }
    }

    /**
     * Find a layer by its stable `.layerIndex` property (NOT array position).
     * Array position shifts on splice; layerIndex is monotonic and durable
     * across removals. Used by OutlinerPanel visibility handlers and the
     * tooltip provider to resolve hierarchy refs → live layer objects.
     * @param {number} layerIdx
     * @returns {Object|null}
     */
    findLayer(layerIdx) {
        return this._layers.find((l) => l.layerIndex === layerIdx) || null;
    }

    /**
     * Remove a single S-111 layer by `.layerIndex`, disposing its mesh/
     * material and splicing it out of the layer list. Does NOT touch
     * dataset registry, timeline adapter, or tooltip provider — callers
     * coordinate those (see prism-app.html's DATASET_REMOVED listener).
     * @param {number} layerIdx
     * @returns {boolean} true if a layer was found and removed
     */
    removeLayerByIndex(layerIdx) {
        const i = this._layers.findIndex((l) => l.layerIndex === layerIdx);
        if (i === -1) return false;
        const layer = this._layers[i];
        this._app.scene.remove(layer.mesh);
        layer.mesh.geometry?.dispose();
        layer.mesh.material?.dispose();
        layer.particles?.dispose();
        layer.particles = null;
        layer.smoke?.dispose();
        layer.smoke = null;
        this._layers.splice(i, 1);
        return true;
    }

    /**
     * Set a layer's user-intent visibility. Resolves to arrow or particle
     * mesh based on current mode. This is the single point of truth for
     * "should this layer be rendered right now" — external callers
     * (Outliner visibility handlers, dataset-level toggles) go through
     * this helper rather than poking `layer.mesh.visible` directly.
     * @param {Object} layer
     * @param {boolean} visible
     */
    _applyLayerVisibility(layer, visible) {
        if (!layer) return;
        const v = !!visible;
        layer._userVisible = v;
        const hasArrows = !layer._particleOnly;
        if (this._particleMode) {
            if (hasArrows) layer.mesh.visible = v && this._showArrows;
            // Lazy-create particles the first time a layer becomes visible
            // while particle mode is on (avoids building meshes we never
            // show for layers the user left hidden). Route 3D layers to
            // S111ParticleLayer3D — the 2D layer never sees a depth axis.
            if (v && !layer.particles) {
                const Ctor = layer._is3D ? S111ParticleLayer3D : S111ParticleLayer;
                layer.particles = new Ctor(this, layer, this._particleOptions);
            }
            layer.particles?.setVisible(v);
            layer.smoke?.setVisible(false);
        } else if (this._smokeMode) {
            if (hasArrows) layer.mesh.visible = v && this._showArrows;
            if (v && !layer.smoke) {
                layer.smoke = new S111SmokeLayer(this, layer, this._smokeOptions);
            }
            layer.smoke?.setVisible(v);
            layer.particles?.setVisible(false);
        } else {
            if (hasArrows) layer.mesh.visible = v && this._showArrows;
            layer.particles?.setVisible(false);
            layer.smoke?.setVisible(false);
        }
    }

    /**
     * Toggle Particle Flow Mode globally. When on, each layer's arrow
     * mesh is hidden and a per-layer `S111ParticleLayer` renders drifting
     * tadpoles sampled from the same velocity field. When off, particle
     * systems are disposed and arrow meshes resume per user visibility.
     * @param {boolean} enabled
     */
    setParticleMode(enabled) {
        const next = !!enabled;
        if (next === this._particleMode) return;
        // Disable smoke mode if turning particles on
        if (next && this._smokeMode) this.setSmokeMode(false);
        this._particleMode = next;
        for (const layer of this._layers) {
            this._applyLayerVisibility(layer, layer._userVisible);
            if (!next) {
                // Dispose once the mode turns off — we'll rebuild on next
                // activation. Keeps memory tight when the user only tries
                // particles briefly.
                layer.particles?.dispose();
                layer.particles = null;
            }
        }
    }

    /** Current particle-mode state (true when active). */
    get particleMode() {
        return this._particleMode;
    }

    /**
     * Update per-particle options (density, trail length, advection dt).
     * Applied to existing particle layers in place; stored for future
     * layers that get created when mode turns on again.
     * @param {{particleCount?: number, trailLength?: number, dt?: number}} opts
     */
    setParticleOptions(opts) {
        if (!opts) return;
        if (Number.isFinite(opts.particleCount)) {
            this._particleOptions.particleCount = opts.particleCount;
            for (const layer of this._layers) layer.particles?.setParticleCount(opts.particleCount);
        }
        if (Number.isFinite(opts.trailLength)) {
            this._particleOptions.trailLength = opts.trailLength;
            for (const layer of this._layers) layer.particles?.setTrailLength(opts.trailLength);
        }
        if (Number.isFinite(opts.dt)) {
            this._particleOptions.dt = opts.dt;
            for (const layer of this._layers) {
                if (layer.particles) layer.particles.dt = opts.dt;
            }
        }
        if (Number.isFinite(opts.trailPct)) {
            this._particleOptions.trailPct = opts.trailPct;
            for (const layer of this._layers) layer.particles?.setVisibleTrails(opts.trailPct);
        }
    }

    /**
     * Layers of one S-111 dataset, routed like the visibility handler
     * (DatasetEventRouter._onVisibilityChanged): hierarchy, else flat
     * layerIndices, else every layer for the legacy single dataset.
     * @param {Object} dataset
     * @returns {Object[]}
     */
    layersForDataset(dataset) {
        const md = dataset?.s111Metadata;
        const hier = md?.hierarchy;
        let indices;
        if (hier && Object.keys(hier).length > 0) {
            indices = [];
            for (const tk in hier) {
                for (const pk in hier[tk].periods) {
                    for (const li of hier[tk].periods[pk].layers) indices.push(li.layerIndex);
                }
            }
        } else if (md?.layerIndices) {
            indices = md.layerIndices;
        } else {
            return dataset && dataset.id === this._app.s111DatasetId ? [...this._layers] : [];
        }
        return this._layers.filter((l) => indices.includes(l.layerIndex));
    }

    /**
     * Rendering → Opacity for the given layers (default: all): arrows,
     * particles and smoke.
     * @param {number} value 0..1
     * @param {Object[]} [layers]
     */
    setOpacity(value, layers = this._layers) {
        for (const layer of layers) {
            layer.opacity = value;
            const u = layer.mesh?.material?.uniforms?.uOpacity;
            if (u) u.value = value;
            layer.particles?.setOpacity(value);
            layer.smoke?.setOpacity(value);
        }
    }

    /** Per-frame particle advect — only invokes when particle mode is on. */
    advectParticles() {
        if (!this._particleMode) return;
        for (const layer of this._layers) {
            const p = layer.particles;
            if (p && layer._userVisible) p.advectAndRender();
        }
    }

    // ── Smoke Mode ──

    /**
     * Toggle smoke mode. Mutually exclusive with particle mode.
     * @param {boolean} enabled
     */
    setSmokeMode(enabled) {
        const next = !!enabled;
        if (next === this._smokeMode) return;
        // Disable particle mode if turning smoke on
        if (next && this._particleMode) this.setParticleMode(false);
        this._smokeMode = next;
        for (const layer of this._layers) {
            this._applyLayerVisibility(layer, layer._userVisible);
            if (!next) {
                layer.smoke?.dispose();
                layer.smoke = null;
            }
        }
    }

    get smokeMode() {
        return this._smokeMode;
    }

    setSmokeOptions(opts) {
        if (!opts) return;
        if (Number.isFinite(opts.count)) {
            this._smokeOptions.count = opts.count;
            for (const layer of this._layers) layer.smoke?.setCount(opts.count);
        }
        if (Number.isFinite(opts.pointSize)) {
            this._smokeOptions.pointSize = opts.pointSize;
            for (const layer of this._layers) layer.smoke?.setPointSize(opts.pointSize);
        }
        if (Number.isFinite(opts.colorMode)) {
            this._smokeOptions.colorMode = opts.colorMode;
            for (const layer of this._layers) layer.smoke?.setColorMode(opts.colorMode);
        }
        if (Number.isFinite(opts.trailPct)) {
            this._smokeOptions.trailPct = opts.trailPct;
            for (const layer of this._layers) layer.smoke?.setTrailLength(opts.trailPct);
        }
    }

    /** Per-frame smoke advect — only invokes when smoke mode is on. */
    advectSmoke() {
        if (!this._smokeMode) return;
        for (const layer of this._layers) {
            const s = layer.smoke;
            if (s && layer._userVisible) s.advectAndRender();
        }
    }

    /**
     * Reposition all VISIBLE S-111 arrows when viewport changes (zoom/pan/keyboard).
     */
    updatePositions() {
        for (const layer of this._layers) {
            if (layer.mesh.visible) layer.reposition();
        }
    }

    // ── Visualization ──

    /**
     * Create and add a single S-111 layer with animated arrows and motion trails.
     * Each call adds one layer to this._layers (multiple files = multiple layers).
     *
     * Arrow rendering stays surface-only even when the source data is 3D: the
     * passed `speed`/`direction` arrays must be the surface slab. Callers with
     * a full velocity column hand the volume arrays in via `extras3D` — those
     * are stored on the layer for S111ParticleLayer3D to sample trilinearly
     * without touching the arrow code path.
     *
     * @param {Object} meta
     * @param {Float32Array} speed       — surface-slab speed, `steps × nLat × nLon`
     * @param {Float32Array} direction   — surface-slab direction (compass, degrees)
     * @param {string} candidateName
     * @param {{speed3D: Float32Array, direction3D: Float32Array, depthAxis: number[]} | null} [extras3D]
     */
    visualize(meta, speed, direction, candidateName, extras3D = null) {
        const self = this;

        const { nLon, nLat } = meta.grid;
        const steps = meta.time.steps;
        const { west, east, south, north } = meta.bounds;
        const maxSpeed = meta.speed.max || 1;
        const noData = meta.noDataValue;

        // 3D currents (Operation DATA STREAMS C3): when `extras3D` is
        // attached, arrows stack at EVERY depth level of the streamed
        // water column, matching particle-mode's 3D coverage. For 2D
        // source layers (IHO S-111 auto-load, 2D-native ERDDAP streams)
        // the axis degenerates to a single surface slab (nDepth=1,
        // depthAxis=[0]) so the unified loop collapses to the original
        // arrow field with no overhead.
        const nDepth = extras3D ? extras3D.depthAxis?.length || meta.grid.nDepth || 1 : 1;
        const depthAxis = extras3D?.depthAxis || [0];
        const sourceSpeed = extras3D?.speed3D || speed;
        const sourceDirection = extras3D?.direction3D || direction;
        const cellsPerSlice = nLon * nLat;
        const frameSize = nDepth * cellsPerSlice;

        log.info(`Visualizing S-111: ${nLon}x${nLat}x${nDepth}, ${steps} steps, max ${maxSpeed.toFixed(1)} m/s`);

        // Pre-compute lon/lat per grid cell (constant)
        const lons = new Float32Array(nLon);
        const lats = new Float32Array(nLat);
        for (let c = 0; c < nLon; c++) lons[c] = west + (c / Math.max(nLon - 1, 1)) * (east - west);
        for (let r = 0; r < nLat; r++) lats[r] = south + (r / Math.max(nLat - 1, 1)) * (north - south);
        // S8 sea-level datum: surface arrows sit at 2 m above sea level
        // (bias for draw order above coastlines). Deeper arrows sit at
        // `-depth[z]` metres below sea level. Both get the same
        // `× WORLD_Y_PER_METER × elevationExaggeration` Depth-Glue
        // factor applied inside `redraw()`, so the arrow field tracks
        // the global slider the same way DEM/volumes/S-102/S-104 do.
        // `metersToWorldY` is the raw conversion — consumers apply the
        // exag themselves.

        const count = frameSize; // total cells = nDepth × nLat × nLon
        const TRAIL_SEGS = 4; // number of fading trail segments behind each arrow
        const vPerArrow = 4 + TRAIL_SEGS * 2; // arrow (shaft+barb) + trail pairs
        const positions = new Float32Array(count * vPerArrow * 3);

        // Precompute sphere positions + tangent vectors for spherical projection.
        // Same convention as lonLatToSphere (CoordinateTransforms.js), inline
        // because the tangent frame reuses the same sines and cosines:
        //   x = R*cos(lat)*sin(lon), y = R*sin(lat), z = R*cos(lat)*cos(lon)
        // For 3D data we bake a per-depth radius into each cell's sphere
        // coords so spherical arrows stack as concentric shells (same
        // pre-magnified scale constant S111ParticleLayer3D uses — 5e-6
        // so 5000 m maps to a visible 0.025 radius delta).
        const S111_SPHERE_R = GLOBE_R.s111; // above coastlines and tracking
        const SPH_DEPTH_SCALE = 5e-6;
        const _DEG = Math.PI / 180;
        const _sphPos = new Float32Array(count * 3);
        const _sphE = new Float32Array(count * 3); // east tangent
        const _sphN = new Float32Array(count * 3); // north tangent
        for (let z = 0; z < nDepth; z++) {
            const Rz = S111_SPHERE_R - (depthAxis[z] || 0) * SPH_DEPTH_SCALE;
            const sliceBase = z * cellsPerSlice;
            for (let r = 0; r < nLat; r++) {
                for (let c = 0; c < nLon; c++) {
                    const si = (sliceBase + r * nLon + c) * 3;
                    const latR = lats[r] * _DEG;
                    const lonR = lons[c] * _DEG;
                    const cLat = Math.cos(latR),
                        sLat = Math.sin(latR);
                    const cLon = Math.cos(lonR),
                        sLon = Math.sin(lonR);
                    _sphPos[si] = Rz * cLat * sLon;
                    _sphPos[si + 1] = Rz * sLat;
                    _sphPos[si + 2] = Rz * cLat * cLon;
                    // East tangent: d/dlon (normalized) = (cos(lon), 0, -sin(lon))
                    _sphE[si] = cLon;
                    _sphE[si + 1] = 0;
                    _sphE[si + 2] = -sLon;
                    // North tangent: d/dlat (normalized) = (-sin(lat)*sin(lon), cos(lat), -sin(lat)*cos(lon))
                    _sphN[si] = -sLat * sLon;
                    _sphN[si + 1] = cLat;
                    _sphN[si + 2] = -sLat * cLon;
                }
            }
        }
        const colors = new Float32Array(count * vPerArrow * 3);

        // Direction/speed history for curved trails (ring buffer of previous time steps)
        const dirHistory = [];
        const spdHistory = [];
        for (let s = 0; s < TRAIL_SEGS; s++) {
            dirHistory.push(new Float32Array(count)); // radians per cell
            spdHistory.push(new Float32Array(count)); // normalized speed per cell
        }
        let prevStep = -1; // track step changes to shift history

        const alphas = new Float32Array(count * vPerArrow); // per-vertex alpha

        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
        geom.setAttribute('alpha', new THREE.BufferAttribute(alphas, 1));

        const mat = new THREE.ShaderMaterial({
            transparent: true,
            depthWrite: false,
            depthTest: false,
            uniforms: { uOpacity: { value: 1.0 } },
            vertexShader: `
                attribute vec3 color;
                attribute float alpha;
                varying vec3 vColor;
                varying float vAlpha;
                void main() {
                    vColor = color;
                    vAlpha = alpha;
                    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
                }
            `,
            fragmentShader: `
                uniform float uOpacity;
                varying vec3 vColor;
                varying float vAlpha;
                void main() {
                    gl_FragColor = vec4(vColor, vAlpha * uOpacity);
                }
            `,
        });
        const lines = new THREE.LineSegments(geom, mat);
        const layerIndex = self._nextLayerIndex++;
        lines.name = 's111-currents-' + layerIndex;
        lines.renderOrder = 999; // render on top of all other datasets
        lines.visible = false; // IHO S-100 starts hidden
        self._app.scene.add(lines);

        let currentStep = 0;

        // Redraw arrows using CURRENT viewport mapping (called on every step + viewport change)
        function redraw() {
            const isSpherical = self._app.currentProjection === 'spherical';
            if (!isSpherical) self.refreshScale(); // cache viewport + scale for planar

            // Recompute the arrow-plane Y each redraw so the field tracks
            // the Elevation > Exaggeration slider. 2 m above sea level ×
            // `WORLD_Y_PER_METER × elevationExaggeration` keeps arrows
            // pinned to the same metres→world-Y mapping DEM + volumes use
            // (planar Depth-Glue).
            const worldYPerM = self._app.WORLD_Y_PER_METER || 0;
            const exag = Number.isFinite(self._app.elevationExaggeration) ? self._app.elevationExaggeration : 1;
            // Surface-reference Y for camera-distance calc (below). Per-cell
            // Y varies by depth in the z loop.
            const surfaceY = worldYPerM
                ? STACK_OFFSET_M.s111 * worldYPerM * exag
                : (self._app.coastlineRenderer?.planarYOffset ?? LEGACY_PLANAR_Y.coast);

            // Fixed 15px screen-space arrow size — use distance to ARROW grid center
            const cam = self._app.camera;
            const canvas = self._app.renderer.domElement;
            let worldPerPx;
            if (cam.isOrthographicCamera) {
                worldPerPx = (cam.right - cam.left) / (cam.zoom * canvas.clientWidth);
            } else if (isSpherical) {
                const midIdx = (Math.floor(nLat / 2) * nLon + Math.floor(nLon / 2)) * 3;
                self._projA.set(_sphPos[midIdx], _sphPos[midIdx + 1], _sphPos[midIdx + 2]);
                const dist = cam.position.distanceTo(self._projA);
                worldPerPx = (2 * dist * Math.tan((cam.fov * Math.PI) / 360)) / canvas.clientHeight;
            } else {
                const gridCenterX = self.lonToSceneX(lons[Math.floor(nLon / 2)]);
                const gridCenterZ = self.latToSceneZ(lats[Math.floor(nLat / 2)]);
                self._projA.set(gridCenterX, surfaceY, gridCenterZ);
                const distToArrows = cam.position.distanceTo(self._projA);
                worldPerPx = (2 * distToArrows * Math.tan((cam.fov * Math.PI) / 360)) / canvas.clientHeight;
            }
            const arrowLen = 15 * self._arrowScale * worldPerPx;
            const trailSegLen = (20 * self._trailMultiplier * worldPerPx) / TRAIL_SEGS;
            const offset = currentStep * frameSize;

            // GEBCO-driven seabed mask (replaces the old 0.1 mm/s sub-threshold
            // floor). Precompute once per redraw since seabed(lon,lat) is
            // constant across the depth stack. Only build the table for 3D
            // layers — a 2D surface slab never has arrows below the seabed.
            // APP.sampleGebcoDepthAt returns Infinity when GEBCO isn't in
            // coverage / masking is off, so `zDepth > seabedM` is naturally
            // false there and the legacy sub-threshold floor still catches
            // NCOM's u=v=0 below-bottom cells.
            const sampleSeabed = self._app.sampleGebcoDepthAt;
            const seabedByCell = sampleSeabed && nDepth > 1 ? new Float32Array(cellsPerSlice) : null;
            if (seabedByCell) {
                for (let r = 0; r < nLat; r++) {
                    for (let c = 0; c < nLon; c++) {
                        seabedByCell[r * nLon + c] = sampleSeabed(lons[c], lats[r]);
                    }
                }
            }

            // Shift direction/speed history when timeline step changes
            if (currentStep !== prevStep) {
                // Shift history: oldest drops off, newest slot opens at [0]
                for (let s = TRAIL_SEGS - 1; s > 0; s--) {
                    dirHistory[s].set(dirHistory[s - 1]);
                    spdHistory[s].set(spdHistory[s - 1]);
                }
                // Record current step's direction/speed into slot [0]
                for (let i = 0; i < count; i++) {
                    const spd = sourceSpeed[offset + i];
                    const dir = sourceDirection[offset + i];
                    dirHistory[0][i] = spd <= noData + 1 || spd < 1e-4 ? 0 : (90 - dir) * (Math.PI / 180);
                    spdHistory[0][i] =
                        spd <= noData + 1 || spd < 1e-4 ? 0 : Math.min(spd / (self._gradientNormMax || maxSpeed), 1.0);
                }
                // On first load, fill all history with current directions (straight trail)
                if (prevStep === -1) {
                    for (let s = 1; s < TRAIL_SEGS; s++) {
                        dirHistory[s].set(dirHistory[0]);
                        spdHistory[s].set(spdHistory[0]);
                    }
                }
                prevStep = currentStep;
            }

            for (let z = 0; z < nDepth; z++) {
                const zDepth = depthAxis[z] || 0;
                // Surface (z=0): 2 m above sea level for draw-order bias
                // above coastlines. Deeper layers: −depth metres below
                // sea level. Both scale with `× WORLD_Y_PER_METER × exag`
                // (Depth-Glue). For 2D source layers nDepth=1 and
                // zDepth=0, so the field sits at the old surface Y.
                const zYLayer = z === 0 ? surfaceY : -zDepth * worldYPerM * exag;
                const sliceBase = z * cellsPerSlice;
                for (let row = 0; row < nLat; row++) {
                    for (let col = 0; col < nLon; col++) {
                        const idx = sliceBase + row * nLon + col;
                        const spd = sourceSpeed[offset + idx];
                        const dir = sourceDirection[offset + idx];
                        const pi = idx * vPerArrow * 3;

                        // Two-tier cull:
                        //   (1) Seabed mask — GEBCO says this (lon, lat)
                        //       bottoms out at `seabedM` metres, and this
                        //       slice sits at `zDepth` m. zDepth > seabedM
                        //       means the cell is below the sea floor.
                        //   (2) Sub-threshold floor — fallback for when
                        //       GEBCO isn't loaded / in coverage (seabedM
                        //       == Infinity). Still catches NCOM's exact
                        //       `u=v=0` below-bottom cells. Real deep
                        //       thermohaline flow is ≥ 1 mm/s, an order of
                        //       magnitude above the 1e-4 floor.
                        const seabedM = seabedByCell ? seabedByCell[row * nLon + col] : Infinity;
                        const belowSeabed = isFinite(seabedM) && zDepth > seabedM;
                        if (belowSeabed || spd <= noData + 1 || spd < 1e-4) {
                            for (let k = 0; k < vPerArrow * 3; k++) {
                                positions[pi + k] = 0;
                                colors[pi + k] = 0;
                            }
                            const ai = idx * vPerArrow;
                            for (let k = 0; k < vPerArrow; k++) alphas[ai + k] = 0;
                            continue;
                        }

                        const rad = (90 - dir) * (Math.PI / 180);
                        const norm = Math.min(spd / (self._gradientNormMax || maxSpeed), 1.0);
                        const len = arrowLen * (norm * 0.8 + 0.2);

                        if (isSpherical) {
                            // ── Spherical: arrows on sphere surface via tangent plane ──
                            const si = idx * 3;
                            const px = _sphPos[si],
                                py = _sphPos[si + 1],
                                pz = _sphPos[si + 2];
                            const ex = _sphE[si],
                                ey = _sphE[si + 1],
                                ez = _sphE[si + 2];
                            const nx = _sphN[si],
                                ny = _sphN[si + 1],
                                nz = _sphN[si + 2];
                            const cosR = Math.cos(rad),
                                sinR = Math.sin(rad);
                            // Arrow direction on tangent plane: east*cos + north*sin
                            const adx = (ex * cosR + nx * sinR) * len;
                            const ady = (ey * cosR + ny * sinR) * len;
                            const adz = (ez * cosR + nz * sinR) * len;
                            // Shaft
                            positions[pi] = px - adx * 0.5;
                            positions[pi + 1] = py - ady * 0.5;
                            positions[pi + 2] = pz - adz * 0.5;
                            positions[pi + 3] = px + adx * 0.5;
                            positions[pi + 4] = py + ady * 0.5;
                            positions[pi + 5] = pz + adz * 0.5;
                            // Barb
                            const bRad = rad + Math.PI * 0.8,
                                bLen = len * 0.3;
                            const cosB = Math.cos(bRad),
                                sinB = Math.sin(bRad);
                            const bx = (ex * cosB + nx * sinB) * bLen;
                            const by = (ey * cosB + ny * sinB) * bLen;
                            const bz = (ez * cosB + nz * sinB) * bLen;
                            positions[pi + 6] = px + adx * 0.5;
                            positions[pi + 7] = py + ady * 0.5;
                            positions[pi + 8] = pz + adz * 0.5;
                            positions[pi + 9] = px + adx * 0.5 + bx;
                            positions[pi + 10] = py + ady * 0.5 + by;
                            positions[pi + 11] = pz + adz * 0.5 + bz;
                        } else {
                            // ── Planar: arrows on XZ plane ──
                            const cx = self.lonToSceneX(lons[col]);
                            const cz = self.latToSceneZ(lats[row]);
                            const dx = Math.cos(rad) * len;
                            const dz = -Math.sin(rad) * len;
                            const baseX = cx - dx * 0.5,
                                baseZ = cz - dz * 0.5;
                            const tipX = cx + dx * 0.5,
                                tipZ = cz + dz * 0.5;
                            positions[pi] = baseX;
                            positions[pi + 1] = zYLayer;
                            positions[pi + 2] = baseZ;
                            positions[pi + 3] = tipX;
                            positions[pi + 4] = zYLayer;
                            positions[pi + 5] = tipZ;
                            const barbRad = rad + Math.PI * 0.8,
                                barbLen = len * 0.3;
                            positions[pi + 6] = tipX;
                            positions[pi + 7] = zYLayer;
                            positions[pi + 8] = tipZ;
                            positions[pi + 9] = tipX + Math.cos(barbRad) * barbLen;
                            positions[pi + 10] = zYLayer;
                            positions[pi + 11] = tipZ - Math.sin(barbRad) * barbLen;
                        }

                        // Arrow color from gradient LUT
                        const [r, g, b] = self.sampleGradient(norm);

                        // Set arrow colors + alpha (shaft + barb = 4 vertices)
                        const ai = idx * vPerArrow;
                        for (let v = 0; v < 4; v++) {
                            colors[pi + v * 3] = r;
                            colors[pi + v * 3 + 1] = g;
                            colors[pi + v * 3 + 2] = b;
                            alphas[ai + v] = 0.85;
                        }

                        // Curved trail segments
                        if (isSpherical) {
                            // ── Spherical trails ──
                            const si = idx * 3;
                            const px = _sphPos[si],
                                py = _sphPos[si + 1],
                                pz = _sphPos[si + 2];
                            const ex = _sphE[si],
                                ey = _sphE[si + 1],
                                ez = _sphE[si + 2];
                            const nx = _sphN[si],
                                ny = _sphN[si + 1],
                                nz = _sphN[si + 2];
                            const cosR0 = Math.cos(rad),
                                sinR0 = Math.sin(rad);
                            let tx = px - (ex * cosR0 + nx * sinR0) * len * 0.5;
                            let ty = py - (ey * cosR0 + ny * sinR0) * len * 0.5;
                            let tz = pz - (ez * cosR0 + nz * sinR0) * len * 0.5;
                            for (let s = 0; s < TRAIL_SEGS; s++) {
                                const ti = pi + 12 + s * 6;
                                const tvi = ai + 4 + s * 2;
                                const hRad = dirHistory[s][idx];
                                const hNorm = spdHistory[s][idx];
                                const sLen = trailSegLen * (hNorm * 0.8 + 0.2);
                                const cosH = Math.cos(hRad),
                                    sinH = Math.sin(hRad);
                                const sdx = -(ex * cosH + nx * sinH) * sLen;
                                const sdy = -(ey * cosH + ny * sinH) * sLen;
                                const sdz = -(ez * cosH + nz * sinH) * sLen;
                                positions[ti] = tx;
                                positions[ti + 1] = ty;
                                positions[ti + 2] = tz;
                                tx += sdx;
                                ty += sdy;
                                tz += sdz;
                                positions[ti + 3] = tx;
                                positions[ti + 4] = ty;
                                positions[ti + 5] = tz;
                                colors[ti] = r;
                                colors[ti + 1] = g;
                                colors[ti + 2] = b;
                                colors[ti + 3] = r;
                                colors[ti + 4] = g;
                                colors[ti + 5] = b;
                                alphas[tvi] = 0.6 * (1 - s / TRAIL_SEGS);
                                alphas[tvi + 1] = 0.6 * (1 - (s + 1) / TRAIL_SEGS);
                            }
                        } else {
                            // ── Planar trails ──
                            const cx = self.lonToSceneX(lons[col]);
                            const cz = self.latToSceneZ(lats[row]);
                            const dx = Math.cos(rad) * len;
                            const dz = -Math.sin(rad) * len;
                            let trailX = cx - dx * 0.5,
                                trailZ = cz - dz * 0.5;
                            for (let s = 0; s < TRAIL_SEGS; s++) {
                                const ti = pi + 12 + s * 6;
                                const tvi = ai + 4 + s * 2;
                                const hRad = dirHistory[s][idx];
                                const hNorm = spdHistory[s][idx];
                                const segLen = trailSegLen * (hNorm * 0.8 + 0.2);
                                const sdx = -Math.cos(hRad) * segLen;
                                const sdz = Math.sin(hRad) * segLen;
                                positions[ti] = trailX;
                                positions[ti + 1] = zYLayer;
                                positions[ti + 2] = trailZ;
                                trailX += sdx;
                                trailZ += sdz;
                                positions[ti + 3] = trailX;
                                positions[ti + 4] = zYLayer;
                                positions[ti + 5] = trailZ;
                                colors[ti] = r;
                                colors[ti + 1] = g;
                                colors[ti + 2] = b;
                                colors[ti + 3] = r;
                                colors[ti + 4] = g;
                                colors[ti + 5] = b;
                                alphas[tvi] = 0.6 * (1 - s / TRAIL_SEGS);
                                alphas[tvi + 1] = 0.6 * (1 - (s + 1) / TRAIL_SEGS);
                            }
                        }
                    } // col
                } // row
            } // z
            geom.attributes.position.needsUpdate = true;
            geom.attributes.color.needsUpdate = true;
            geom.attributes.alpha.needsUpdate = true;
            geom.computeBoundingSphere(); // keep raycaster bounding sphere current
        }

        redraw();

        // Parse filename for Outliner grouping
        const parsed = S111Renderer._parseFilename(candidateName || '');

        const layerObj = {
            mesh: lines,
            steps,
            geoBounds: { west, east, south, north },
            reposition: redraw,
            setStep(step) {
                currentStep = step;
                this.currentStep = step;
                redraw();
                // When particle mode is on, the attached particle layer
                // tracks the same velocity-field step. The particle mesh's
                // advection happens per-frame in updatePositions — this
                // call only updates the index it samples from.
                this.particles?.setStep(step);
                this.smoke?.setStep(step);
            },
            // Snapshot of the closure's currentStep for S111ParticleLayer,
            // which can be created mid-animation (when particle mode is
            // toggled on after the user has scrubbed the timeline).
            currentStep: 0,
            layerIndex,
            candidateName: candidateName || '',
            parsed,
            meta,
            // User-intent visibility (distinct from `mesh.visible`, which
            // the mode toggle drives). Callers go through
            // `s111Renderer._applyLayerVisibility(layer, v)` instead of
            // poking `mesh.visible` directly so arrows + particles stay in
            // sync with mode + user intent.
            _userVisible: false,
            // Rendering → Opacity (setOpacity); particle/smoke systems read it at creation.
            opacity: 1,
            // Particle-mode companion. Lazy — created when the mode turns
            // on for the first time (or when this layer becomes visible
            // while the mode is already on).
            particles: null,
            // Exposed for the particle system's velocity sampler. Tests
            // poke these directly so the initial mesh can re-emit them.
            _speedArray: speed,
            _directionArray: direction,
            // 3D column extras (C3) — non-null for streamed volume
            // currents. Both arrow rendering (`visualize` stacks arrow
            // grids at every depth level) and S111ParticleLayer3D
            // (trilinear velocity sampler) read from these.
            _is3D: !!extras3D,
            _speed3DArray: extras3D?.speed3D || null,
            _direction3DArray: extras3D?.direction3D || null,
            _depthAxis: extras3D?.depthAxis || null,
            // Raw Data rows: valid cells of the current step (surface slice)
            getCells() {
                return _surfaceCells(meta, speed, direction, currentStep);
            },
            // Tooltip data accessors
            vPerArrow,
            getArrowData(vertexIndex) {
                const cellIdx = Math.floor(vertexIndex / vPerArrow);
                // For 3D streams, decode the depth index first; for 2D
                // layers (nDepth=1, depthAxis=[0]) this degenerates to
                // z=0 and the surface-only behavior is preserved.
                const z = Math.floor(cellIdx / cellsPerSlice);
                const inSlice = cellIdx % cellsPerSlice;
                const row = Math.floor(inSlice / nLon);
                const col = inSlice % nLon;
                if (z >= nDepth || row >= nLat || col >= nLon) return null;
                const offset = currentStep * frameSize;
                const spd = sourceSpeed[offset + cellIdx];
                const dir = sourceDirection[offset + cellIdx];
                if (spd <= noData + 1 || spd < 1e-4) return null;
                // Compute time for current step
                const t0 = meta.time.first
                    ? new Date(
                          meta.time.first.replace(/(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z/, '$1-$2-$3T$4:$5:$6Z')
                      )
                    : null;
                const stepTime = t0
                    ? new Date(t0.getTime() + currentStep * (meta.time.intervalSeconds || 900) * 1000)
                    : null;
                return {
                    lat: lats[row],
                    lon: lons[col],
                    depth: nDepth > 1 ? depthAxis[z] : null,
                    speed: spd,
                    direction: dir,
                    step: currentStep,
                    totalSteps: steps,
                    time: stepTime,
                    areaCode: parsed.areaCode,
                    period: parsed.periodLabel,
                    org: parsed.org,
                };
            },
        };
        self._layers.push(layerObj);
        log.info(`S-111 layer added: ${count} arrows, ${steps} steps (${parsed.tierKey}/${parsed.periodKey})`);
        return layerObj;
    }

    /**
     * Add a particle/smoke-only layer — no arrow geometry. Used for hi-res
     * grids where creating millions of arrow vertices would OOM the browser.
     * Stores the velocity arrays so S111ParticleLayer/3D and S111SmokeLayer
     * can sample them, but the mesh is a lightweight invisible placeholder.
     */
    addParticleOnlyLayer(meta, speed, direction, candidateName, extras3D = null) {
        const self = this;
        const { nLon, nLat } = meta.grid;
        const steps = meta.time.steps;
        const { west, east, south, north } = meta.bounds;
        const nDepth = extras3D ? extras3D.depthAxis?.length || 1 : 1;
        const parsed = S111Renderer._parseFilename(candidateName || '');
        const layerIndex = self._nextLayerIndex++;

        // Dummy mesh — empty group, never rendered
        const dummy = new THREE.Group();
        dummy.name = 's111-particleonly-' + layerIndex;
        dummy.visible = false;

        let currentStep = 0;
        const layerObj = {
            mesh: dummy,
            steps,
            geoBounds: { west, east, south, north },
            reposition() {},
            setStep(step) {
                currentStep = step;
                this.currentStep = step;
                this.particles?.setStep(step);
                this.smoke?.setStep(step);
            },
            currentStep: 0,
            layerIndex,
            candidateName: candidateName || '',
            parsed,
            meta,
            _userVisible: false,
            opacity: 1,
            particles: null,
            smoke: null,
            _speedArray: speed,
            _directionArray: direction,
            _is3D: !!extras3D,
            _speed3DArray: extras3D?.speed3D || null,
            _direction3DArray: extras3D?.direction3D || null,
            _depthAxis: extras3D?.depthAxis || null,
            _particleOnly: true,
            vPerArrow: 0,
            getArrowData() {
                return null;
            },
            getCells() {
                return _surfaceCells(meta, speed, direction, currentStep);
            },
        };
        self._layers.push(layerObj);
        log.info(`S-111 particle-only layer added: ${nLon}x${nLat}x${nDepth}, ${steps} steps`);
        return layerObj;
    }

    // ── Timeline integration ──

    /**
     * Build and set the Timeline header title from S-111 dataset metadata.
     * "Timeline: IHO -- S-111 Surface Currents -- Jun 1-4 (N) 2025 (SHOM)"
     */
    setTimelineTitle() {
        if (!this._app.timelinePanel || !this._app.s111DatasetId) return;
        const ds = projectManager.getDataset(this._app.s111DatasetId);
        if (!ds) return;
        const meta = ds.s111Metadata;
        const hier = meta.hierarchy;
        // Find the first tier label (should be "S-111 Surface Currents")
        const tierKey = Object.keys(hier)[0];
        const tier = hier[tierKey];
        const tierLabel = tier?.label || 'S-111';
        // Find visible period(s) for context — pick the first visible one
        let periodCtx = '';
        for (const pk in tier?.periods || {}) {
            const p = tier.periods[pk];
            if (p.layers.some((l) => l.visible !== false)) {
                const count = p.layers.filter((l) => l.visible !== false).length;
                periodCtx = `${p.label} (${count})${p.year ? ' ' + p.year : ''}${p.org ? ' (' + p.org + ')' : ''}`;
                break;
            }
        }
        const parts = ['Timeline: IHO', tierLabel];
        if (periodCtx) parts.push(periodCtx);
        this._app.timelinePanel.setTitle(parts.join(' \u2013 '));
    }

    /**
     * Finalize S-111 import: build Outliner hierarchy, register timeline, create dataset.
     * NOTE: Caller is responsible for updating the Go-to bar after this returns.
     */
    finalizeImport(results, opts = {}) {
        if (this._layers.length === 0) return;

        // Compute combined geographic bounds
        let geoW = Infinity,
            geoE = -Infinity,
            geoS = Infinity,
            geoN = -Infinity;
        for (const l of this._layers) {
            geoW = Math.min(geoW, l.geoBounds.west);
            geoE = Math.max(geoE, l.geoBounds.east);
            geoS = Math.min(geoS, l.geoBounds.south);
            geoN = Math.max(geoN, l.geoBounds.north);
        }
        log.info(
            `S-111 geo bounds: lon [${geoW.toFixed(3)}, ${geoE.toFixed(3)}], lat [${geoS.toFixed(3)}, ${geoN.toFixed(3)}]`
        );

        // ── Derive year & organization from first layer ──
        const firstParsed = this._layers[0]?.parsed || {};
        const dataYear = firstParsed.year || '';
        const dataOrg = firstParsed.org || '';

        // ── Build Outliner hierarchy: flat (one group per period, no tier nesting) ──
        // Structure: { s111: { label: "S-111 Surface Currents", periods: { jun1_4: { label, layers[] } } } }
        const hierarchy = {};
        const tierKey = 's111';
        const tierLabel = 'S-111 Surface Currents';
        hierarchy[tierKey] = { label: tierLabel, periods: {} };

        for (const layer of this._layers) {
            const { periodKey, periodLabel, areaCode } = layer.parsed;
            const pk = periodKey;
            if (!hierarchy[tierKey].periods[pk]) {
                // Enriched label: "Jun 1-4 (N) 2025 (SHOM)"  — count filled in by Outliner
                hierarchy[tierKey].periods[pk] = {
                    label: periodLabel,
                    year: dataYear,
                    org: dataOrg,
                    layers: [],
                };
            }
            hierarchy[tierKey].periods[pk].layers.push({
                layerIndex: layer.layerIndex,
                name: layer.candidateName,
                areaCode,
                visible: layer.mesh.visible,
            });
        }

        // ── Compute time range from first/last timestamps across all layers ──
        let timeMin = Infinity,
            timeMax = -Infinity;
        for (const layer of this._layers) {
            if (layer.meta.time.first) {
                // Parse ISO-ish format: "20250601T000000Z"
                const t = Date.parse(
                    layer.meta.time.first.replace(/(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z/, '$1-$2-$3T$4:$5:$6Z')
                );
                if (!isNaN(t)) timeMin = Math.min(timeMin, t);
            }
            if (layer.meta.time.last) {
                const t = Date.parse(
                    layer.meta.time.last.replace(/(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z/, '$1-$2-$3T$4:$5:$6Z')
                );
                if (!isNaN(t)) timeMax = Math.max(timeMax, t);
            }
        }

        // ── Create Dataset in ProjectManager ──
        const s111Dataset = new Dataset({
            name: opts.name || 'S-111 Surface Currents',
            dataSpec: DataSpec.S111_CURRENT,
            dataSource: {
                type: opts.sourceType || 'iho-s111',
                basePath: opts.basePath || 'data/IHO/converted/',
                files: this._layers.map((l) => l.candidateName),
            },
            dataMetadata: {
                group: opts.group || 'IHO S-111',
                description: opts.description || `${this._layers.length} layers, Brittany coast`,
                bounds: { lon: [geoW, geoE], lat: [geoS, geoN] },
            },
            visualization: { visible: opts.visible !== undefined ? opts.visible : false, projection: 'planar' },
            s111Metadata: {
                hierarchy,
                timeRange: { min: isFinite(timeMin) ? timeMin : 0, max: isFinite(timeMax) ? timeMax : 0 },
                layerCount: this._layers.length,
                year: dataYear,
                org: dataOrg,
            },
        });
        projectManager.addDataset(s111Dataset);
        this._app.s111DatasetId = s111Dataset.id;

        // IHO S-100 starts hidden by default — hide all S-111 meshes
        // (route through _applyLayerVisibility so _userVisible stays
        // consistent). Callers can override via opts.visible = true.
        const startVisible = opts.visible !== undefined ? opts.visible : false;
        for (const layer of this._layers) this._applyLayerVisibility(layer, startVisible);

        // ── Timeline integration ──
        if (this._app.timelineAnimator) {
            this._app._s111TimelineAdapter = this._createTimelineAdapter();
            this._app.timelineAnimator.registerRenderer(this._app._s111TimelineAdapter);
        }
        if (this._app.timelinePanel && s111Dataset.s111Metadata.timeRange.max > 0) {
            this._app.timelinePanel.setTimeRange(s111Dataset.s111Metadata.timeRange);
            this.setTimelineTitle();
            // DOM widget for the Motion Trails slider is owned by
            // prism-app.html — it needs to mount for streamed-currents
            // sessions too (not just IHO auto-load), so `_ensureS111TrailSlider()`
            // lives next to `_ensureTrackingArrowToggle()`.
            this._app._ensureS111TrailSlider?.();
        }

        log.info(`S-111 import complete: ${this._layers.length} layers, dataset ${s111Dataset.id}`);
    }

    // ── Private helpers ──

    /**
     * Get current viewport bounds (lon/lat) from CoastlineRenderer or sourceRegion fallback.
     * EXACT same pipeline as CoastlineRenderer._geoToNormalized.
     */
    _getViewport() {
        // Use CoastlineRenderer's viewport if available (exact same bounds it uses)
        const cv = this._app.coastlineRenderer?.viewport;
        if (cv) return { lonMin: cv.lonMin, lonMax: cv.lonMax, latMin: cv.latMin, latMax: cv.latMax };
        // Fallback: compute from sourceRegion
        const { sourceRegion: sr, viewportSize: vs } = this._app.viewportManager;
        const ws = this._app.WORLD_SIZE;
        return {
            lonMin: (sr.offsetX / ws.x) * 360 - 180,
            lonMax: ((sr.offsetX + vs.x) / ws.x) * 360 - 180,
            latMax: 90 - (sr.offsetY / ws.y) * 180,
            latMin: 90 - ((sr.offsetY + vs.y) / ws.y) * 180,
        };
    }

    /**
     * Compute scale factors for aspect-ratio-correct planar coordinate mapping.
     */
    _getScale() {
        const vp = this._getViewport();
        // Use ViewportManager.getSubRectDims() — the single source of truth
        // for aspect-preserved scene scale. Previous code read from
        // volumeRenderer.meshPlanar.scale which falls back to 1×1 when no
        // volume is loaded, while DEM/coastlines/corner-labels use gridSize=2.
        const vm = this._app.viewportManager;
        if (vm) {
            const sub = vm.getSubRectDims();
            return { scaleX: sub.scaleX, scaleZ: sub.scaleZ, vp };
        }
        // Fallback (pre-boot): fit against VOLUME_SCALE
        const msX = this._app.VOLUME_SCALE?.x || 1;
        const msZ = this._app.VOLUME_SCALE?.z || 1;
        const lonRange = vp.lonMax - vp.lonMin;
        const latRange = vp.latMax - vp.latMin;
        const geoAspect = lonRange / latRange;
        const meshAspect = msX / msZ;
        let scaleX, scaleZ;
        if (geoAspect > meshAspect) {
            scaleX = msX;
            scaleZ = scaleX / geoAspect;
        } else {
            scaleZ = msZ;
            scaleX = scaleZ * geoAspect;
        }
        return { scaleX, scaleZ, vp };
    }

    /**
     * Create a timeline adapter that implements setProgress() for TimelineAnimator.
     * Maps 0-1 progress to time steps across all visible layers.
     */
    _createTimelineAdapter() {
        const self = this;
        return {
            setProgress(progress) {
                for (const layer of self._layers) {
                    if (!layer.mesh.visible) continue;
                    const step = Math.min(Math.floor(progress * layer.steps), layer.steps - 1);
                    layer.setStep(step);
                }
            },
        };
    }

    // ── Static helpers ──

    /**
     * Parse S-111 filename for Outliner grouping.
     * Filename: s111_111FR00_YYYYMMDD_YYYYMMDD_AREACODE_dcf2
     * Period: multi-day ranges (Jun 1-4, 5-8, 9-12), single-day = daily within period
     * Organization derived from IHO country code in filename (111FR00 = SHOM, France)
     */
    static _parseFilename(candidateName) {
        // e.g. "s111_111FR00_20250601_20250604_3GHINB00_dcf2"
        if (!candidateName || candidateName.split('_').length < 5) {
            return {
                periodKey: 'unknown',
                periodLabel: 'Unknown',
                areaCode: '',
                startDate: '',
                endDate: '',
                year: '',
                org: '',
            };
        }
        const parts = candidateName.split('_');
        // parts: [s111, 111FR00, startDate, endDate, areaCode, dcf2]
        const producerCode = parts[1] || ''; // e.g. "111FR00"
        const startDate = parts[2] || '';
        const endDate = parts[3] || '';
        const areaCode = parts[4] || '';

        // Extract country code (2 letters after "111") and map to organization
        const countryCode = producerCode.slice(3, 5);
        const org = _S111_ORG_MAP[countryCode] || countryCode || '';

        // Extract year from startDate
        const year = startDate.slice(0, 4) || '';

        // Determine date period — use the end date to group multi-day forecasts
        let periodKey, periodLabel;
        if (endDate <= '20250604') {
            periodKey = 'jun1_4';
            periodLabel = 'Jun 1-4';
        } else if (endDate <= '20250608') {
            periodKey = 'jun5_8';
            periodLabel = 'Jun 5-8';
        } else {
            periodKey = 'jun9_12';
            periodLabel = 'Jun 9-12';
        }
        // Single-day files (start == end) belong to the period containing that date
        if (startDate === endDate) {
            const day = parseInt(startDate.slice(6, 8));
            if (day <= 4) {
                periodKey = 'jun1_4';
                periodLabel = 'Jun 1-4';
            } else if (day <= 8) {
                periodKey = 'jun5_8';
                periodLabel = 'Jun 5-8';
            } else {
                periodKey = 'jun9_12';
                periodLabel = 'Jun 9-12';
            }
        }

        return { periodKey, periodLabel, areaCode, startDate, endDate, year, org };
    }
}
