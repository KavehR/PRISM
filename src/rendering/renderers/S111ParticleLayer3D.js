/**
 * S111ParticleLayer3D.js — Particle Flow Mode through a full current column.
 *
 * Sibling to S111ParticleLayer (the 2D surface-only class, C2-F). Where the
 * 2D layer stores particles as (lon, lat) and samples a single velocity
 * slice, this 3D layer stores (lon, lat, depth) and samples the full
 * `speed3D`/`direction3D` volume via trilinear interpolation — non-uniform
 * `depthAxis[]` preserved (NCOM stretches toward deep water).
 *
 * Particles spawn distributed across the depth axis and drift horizontally
 * at their spawn depth. Vertical motion is intentionally absent: NCOM ships
 * no `water_w`, so honest physics is horizontal-only. Reconstructing w via
 * `∇·(u,v)` is deferred — see project_data_streams_c3.md.
 *
 * Scene projection:
 *   PLANAR    — y = -depth × WORLD_Y_PER_METER × elevationExaggeration.
 *               Joins the Depth-Glue invariant so a −5000 m particle lands
 *               at the same world-Y as a DEM at −5000 m and a volume slot
 *               at −5000 m at every multiplier. Note: `APP.metersToWorldY`
 *               is the raw metres→world-Y conversion and does NOT apply
 *               the exag — consumers multiply themselves (same pattern as
 *               DEM rescaleY and ViewportManager.updateMeshScale).
 *   SPHERICAL — R = S111_SPHERE_R - depth × SPH_DEPTH_SCALE. The scale
 *               constant is an aesthetic pre-magnified default tuned so
 *               5000 m maps to a visible shell (flagged for C3-E review).
 *               Spherical is intentionally outside the planar glue
 *               contract (per the convention in CLAUDE.md).
 *
 * Arrow-mode compat: the parent layer's surface (z=0) speed/direction arrays
 * drive the arrow renderer untouched. `speed3D`/`direction3D` live only on
 * the particle layer.
 *
 * @license MIT
 */

import * as THREE from 'three';
import { createLogger } from '../../utils/Logger.js';
import { GLOBE_R } from '../../utils/CoordinateTransforms.js';

const log = createLogger('S111ParticleLayer3D');

const _DEG = Math.PI / 180;
const S111_SPHERE_R = GLOBE_R.s111;
const M_PER_DEGREE_LAT = 111320;
const MAX_AGE_FRAMES = 180;

function _randn() {
    let u, v, s;
    do {
        u = Math.random() * 2 - 1;
        v = Math.random() * 2 - 1;
        s = u * u + v * v;
    } while (s >= 1 || s === 0);
    return u * Math.sqrt((-2 * Math.log(s)) / s);
}
// Aesthetic: 5000 m maps to ~0.025 radius delta — a visible shell above the
// globe surface. Tune at C3-E once Kaveh reviews.
const SPH_DEPTH_SCALE = 5e-6;

export class S111ParticleLayer3D {
    /**
     * @param {Object} parent - parent S111Renderer
     * @param {Object} layer - S-111 layer with 3D extras
     *   (`_speed3DArray`, `_direction3DArray`, `_depthAxis`, `meta.grid.nDepth`)
     * @param {{particleCount?: number, trailLength?: number, dt?: number}} [options]
     */
    constructor(parent, layer, options = {}) {
        this._parent = parent;
        this._layer = layer;
        this._app = parent._app;

        this._nLon = layer.meta.grid.nLon;
        this._nLat = layer.meta.grid.nLat;
        this._nDepth = layer.meta.grid.nDepth || 1;
        this._bounds = layer.geoBounds;
        this._noData = layer.meta.noDataValue;
        this._maxSpeed = layer.meta.speed.max || 1;
        this._speed3D = layer._speed3DArray;
        this._direction3D = layer._direction3DArray;
        this._depthAxis = layer._depthAxis;
        this._sliceSize = this._nLat * this._nLon;
        this._volumeSize = this._nDepth * this._sliceSize;
        this._step = Number.isFinite(layer.currentStep) ? layer.currentStep : 0;

        this._depthMin = Math.min(this._depthAxis[0], this._depthAxis[this._nDepth - 1]);
        this._depthMax = Math.max(this._depthAxis[0], this._depthAxis[this._nDepth - 1]);
        // Axis orientation: depthAxis[0] may be surface (ascending) or deep
        // (descending). `_depthIndexOf(depthValue)` walks in the native order.
        this._depthAscending = this._depthAxis[0] <= this._depthAxis[this._nDepth - 1];

        this.particleCount = Math.max(100, options.particleCount || 1500);
        this.trailLength = Math.max(2, options.trailLength || 8);
        this._visibleTrails = this.trailLength;
        this._trailStride = 1;
        this._trailFrameCount = 0;
        if (Number.isFinite(options.trailPct)) {
            const mult = options.trailPct / 100;
            if (mult <= 1) {
                this._visibleTrails = Math.max(1, Math.round(mult * this.trailLength));
            } else {
                this._visibleTrails = this.trailLength;
                this._trailStride = Math.max(1, Math.round(mult));
            }
        }
        this.maxAge = MAX_AGE_FRAMES;
        this._dlonGrid = (this._bounds.east - this._bounds.west) / Math.max(1, this._nLon - 1);
        this._dlatGrid = (this._bounds.north - this._bounds.south) / Math.max(1, this._nLat - 1);
        this._maxDepthGrid = new Float32Array(this._nLon * this._nLat).fill(-1);
        this._maxDepthStep = -1;

        const boundsSpanM = Math.min(
            (this._bounds.east - this._bounds.west) *
                M_PER_DEGREE_LAT *
                Math.cos((this._bounds.south + this._bounds.north) * 0.5 * _DEG),
            (this._bounds.north - this._bounds.south) * M_PER_DEGREE_LAT
        );
        const meanSpeedEst = Math.max(0.05, (this._maxSpeed || 1) * 0.5);
        const autoDt = (0.15 * boundsSpanM) / (this.trailLength * meanSpeedEst);
        this.dt = options.dt || Math.max(60, Math.min(3600, autoDt));

        this._positions = null; // (lon, lat, depth) per particle
        this._ages = null;
        this._trails = null; // ring buffer (lon, lat, depth) × T
        this._verts = null;
        this._colors = null;
        this._alphas = null;

        this._mesh = null;
        this._geom = null;
        this._material = null;

        this._init();
    }

    _init() {
        const N = this.particleCount;
        const T = this.trailLength;
        this._positions = new Float32Array(N * 3);
        this._ages = new Float32Array(N);
        this._trails = new Float32Array(N * T * 3);

        const vPerPart = 2 * T;
        this._verts = new Float32Array(N * vPerPart * 3);
        this._colors = new Float32Array(N * vPerPart * 3);
        this._alphas = new Float32Array(N * vPerPart);

        // Per-particle seabed-sample cache: { lon, lat, seabed }. Invalidates
        // on a horizontal move > 1 GEBCO cell (~0.00417° = 15 arcsec). Drift
        // sampling calls pass `i` so the GEBCO lookup only fires once per
        // particle per local neighbourhood; respawn calls omit `i` and
        // resample uncached (rare path, cheap).
        this._seabedCache = new Array(N);

        for (let i = 0; i < N; i++) this._respawn(i, true);

        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(this._verts, 3));
        geom.setAttribute('color', new THREE.BufferAttribute(this._colors, 3));
        geom.setAttribute('alpha', new THREE.BufferAttribute(this._alphas, 1));

        const mat = new THREE.ShaderMaterial({
            transparent: true,
            depthWrite: false,
            depthTest: false, // always render on top of volume raymarcher
            uniforms: { uOpacity: { value: this._layer.opacity ?? 1 } },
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
        lines.name = 's111-particles3d-' + this._layer.layerIndex;
        lines.renderOrder = 999;
        lines.visible = false;
        this._app.scene.add(lines);

        this._mesh = lines;
        this._geom = geom;
        this._material = mat;

        this._rebuildMesh();

        log.info(
            `S-111 3D particles layer ${this._layer.layerIndex}: ${N} × ${T}-segment trails across ${this._nDepth} depths`
        );
    }

    /** Respawn a single particle at a random cell + random depth. */
    _respawn(i, initial) {
        const { west, east, south, north } = this._bounds;
        let lon = west + Math.random() * (east - west);
        let lat = south + Math.random() * (north - south);
        // Uniform across depth indices — gives an even visual fill of the
        // water column on first render. C3-E may tune to surface-biased.
        let depthIdx = Math.floor(Math.random() * this._nDepth);
        let depth = this._depthAxis[depthIdx];

        // Seabed clamp (GEBCO): before committing depth, reject any pick
        // that would spawn below the sea floor. Re-roll depth up to 3
        // times to land in water — horizontal position stays so particles
        // don't over-concentrate in deep basins. If all 3 re-rolls still
        // miss (pathological bounds vs. a steep trench edge), fall back
        // to 90% of seabed depth.
        const app = this._app;
        const maskOn = () => app.seabedMaskingEnabled !== false && typeof app.sampleGebcoDepthAt === 'function';
        const clampDepthToSeabed = () => {
            if (!maskOn()) return;
            const seabedM = app.sampleGebcoDepthAt(lon, lat);
            if (!isFinite(seabedM) || depth <= seabedM) return;
            for (let tries = 0; tries < 3; tries++) {
                depthIdx = Math.floor(Math.random() * this._nDepth);
                depth = this._depthAxis[depthIdx];
                if (depth <= seabedM) return;
            }
            depth = seabedM * 0.9;
        };
        clampDepthToSeabed();

        for (let tries = 0; tries < 4; tries++) {
            const uv = this._sampleVelocity3D(lon, lat, depth);
            if (uv) break;
            lon = west + Math.random() * (east - west);
            lat = south + Math.random() * (north - south);
            depthIdx = Math.floor(Math.random() * this._nDepth);
            depth = this._depthAxis[depthIdx];
            clampDepthToSeabed();
        }

        // Invalidate the per-particle seabed-sample cache on respawn. Next
        // advect tick repopulates it with a fresh sample at the new (lon,lat).
        if (this._seabedCache) this._seabedCache[i] = null;

        const pi = i * 3;
        this._positions[pi] = lon;
        this._positions[pi + 1] = lat;
        this._positions[pi + 2] = depth;
        this._ages[i] = initial ? Math.random() * this.maxAge : 0;
        const T = this.trailLength;
        const base = i * T * 3;
        for (let t = 0; t < T; t++) {
            this._trails[base + t * 3] = lon;
            this._trails[base + t * 3 + 1] = lat;
            this._trails[base + t * 3 + 2] = depth;
        }
    }

    /**
     * Return the pair of surrounding depth indices + interpolation weight for
     * `depthValue`. Handles non-uniform + descending axes. Out-of-range
     * values clamp to the nearest endpoint.
     * @returns {{iLo: number, iHi: number, wHi: number}}
     */
    _depthBracket(depthValue) {
        const axis = this._depthAxis;
        const n = this._nDepth;
        if (n === 1) return { iLo: 0, iHi: 0, wHi: 0 };
        if (this._depthAscending) {
            if (depthValue <= axis[0]) return { iLo: 0, iHi: 0, wHi: 0 };
            if (depthValue >= axis[n - 1]) return { iLo: n - 1, iHi: n - 1, wHi: 0 };
            let i = 0;
            while (i < n - 1 && axis[i + 1] < depthValue) i++;
            const lo = axis[i];
            const hi = axis[i + 1];
            const span = hi - lo || 1;
            return { iLo: i, iHi: i + 1, wHi: (depthValue - lo) / span };
        } else {
            if (depthValue >= axis[0]) return { iLo: 0, iHi: 0, wHi: 0 };
            if (depthValue <= axis[n - 1]) return { iLo: n - 1, iHi: n - 1, wHi: 0 };
            let i = 0;
            while (i < n - 1 && axis[i + 1] > depthValue) i++;
            const lo = axis[i];
            const hi = axis[i + 1];
            const span = lo - hi || 1;
            return { iLo: i, iHi: i + 1, wHi: (lo - depthValue) / span };
        }
    }

    /**
     * Trilinear sample (u, v) at (lon, lat, depth). Returns null when any of
     * the 8 corner cells is noData — matches the 2D layer's "respawn" policy.
     * Depth interpolation uses the real axis (honours NCOM stretching); lat/
     * lon use fractional grid indices.
     *
     * GEBCO seabed mask (3D currents only): returns the sentinel `{u:0,v:0}`
     * when `depth` is below the sea floor at (lon, lat). Downstream, zero
     * velocity means the particle stops drifting and ages out within
     * MAX_AGE_FRAMES (gentle fade, no respawn churn). Respawn calls skip
     * this path because they pre-clamp depth above the seabed.
     *
     * @param {number} lon
     * @param {number} lat
     * @param {number} depth - metres below sea level
     * @param {number} [particleIdx] - optional owner index, enables the
     *   per-particle seabed-sample cache (keyed on ~1 GEBCO cell). Omit
     *   from respawn's retry loop — cache would churn on every retry.
     */
    _sampleVelocity3D(lon, lat, depth, particleIdx) {
        const { west, east, south, north } = this._bounds;
        if (lon < west || lon > east || lat < south || lat > north) return null;

        // Seabed mask: particles that drift below the bathymetry stop, age
        // out, then respawn at random. Bilinear GEBCO sample is cheap but
        // still runs up to N × 60 Hz if we call it per-tick per-particle —
        // the per-particle cache invalidates only when the particle moves
        // more than ~1 GEBCO cell (15 arcsec ≈ 0.00417°).
        const app = this._app;
        if (app.seabedMaskingEnabled !== false && typeof app.sampleGebcoDepthAt === 'function') {
            const GEBCO_CELL_DEG = 1 / 240; // 15 arcsec
            let seabedM;
            if (particleIdx != null && this._seabedCache) {
                const last = this._seabedCache[particleIdx];
                if (last && Math.abs(lon - last.lon) < GEBCO_CELL_DEG && Math.abs(lat - last.lat) < GEBCO_CELL_DEG) {
                    seabedM = last.seabed;
                } else {
                    seabedM = app.sampleGebcoDepthAt(lon, lat);
                    this._seabedCache[particleIdx] = { lon, lat, seabed: seabedM };
                }
            } else {
                seabedM = app.sampleGebcoDepthAt(lon, lat);
            }
            if (isFinite(seabedM) && depth > seabedM) return { u: 0, v: 0 };
        }

        const fx = ((lon - west) / (east - west)) * (this._nLon - 1);
        const fy = ((lat - south) / (north - south)) * (this._nLat - 1);
        const x0 = Math.max(0, Math.floor(fx));
        const y0 = Math.max(0, Math.floor(fy));
        const x1 = Math.min(x0 + 1, this._nLon - 1);
        const y1 = Math.min(y0 + 1, this._nLat - 1);
        const dx = fx - x0;
        const dy = fy - y0;

        const { iLo, iHi, wHi } = this._depthBracket(depth);

        const offsetStep = this._step * this._volumeSize;
        const speed = this._speed3D;
        const direction = this._direction3D;
        const noData = this._noData;
        const sliceSize = this._sliceSize;

        const sampleCell = (zi, row, col) => {
            const idx = offsetStep + zi * sliceSize + row * this._nLon + col;
            const spd = speed[idx];
            // Sub-threshold floor at 0.1 mm/s (1e-4) rejects the exact
            // zeros NCOM emits for below-seabed cells while keeping real
            // slow deep currents (≥ 1 mm/s thermohaline) visible.
            if (spd <= noData + 1 || spd < 1e-4) return null;
            const rad = direction[idx] * _DEG;
            return { u: spd * Math.sin(rad), v: spd * Math.cos(rad) };
        };

        const lo00 = sampleCell(iLo, y0, x0);
        const lo10 = sampleCell(iLo, y0, x1);
        const lo01 = sampleCell(iLo, y1, x0);
        const lo11 = sampleCell(iLo, y1, x1);
        if (!lo00 || !lo10 || !lo01 || !lo11) return null;

        const bilerp = (q00, q10, q01, q11) => ({
            u: (1 - dx) * (1 - dy) * q00.u + dx * (1 - dy) * q10.u + (1 - dx) * dy * q01.u + dx * dy * q11.u,
            v: (1 - dx) * (1 - dy) * q00.v + dx * (1 - dy) * q10.v + (1 - dx) * dy * q01.v + dx * dy * q11.v,
        });
        const lo = bilerp(lo00, lo10, lo01, lo11);

        if (iHi === iLo) return lo;

        const hi00 = sampleCell(iHi, y0, x0);
        const hi10 = sampleCell(iHi, y0, x1);
        const hi01 = sampleCell(iHi, y1, x0);
        const hi11 = sampleCell(iHi, y1, x1);
        if (!hi00 || !hi10 || !hi01 || !hi11) return null;
        const hi = bilerp(hi00, hi10, hi01, hi11);
        return {
            u: lo.u * (1 - wHi) + hi.u * wHi,
            v: lo.v * (1 - wHi) + hi.v * wHi,
        };
    }

    setStep(step) {
        this._step = step;
    }

    setParticleCount(n) {
        const clamped = Math.max(100, Math.min(50000, Math.floor(n)));
        if (clamped === this.particleCount) return;
        const wasVisible = !!this._mesh?.visible;
        this.particleCount = clamped;
        this._disposeMesh();
        this._init();
        if (this._mesh) this._mesh.visible = wasVisible;
    }

    setTrailLength(n) {
        const clamped = Math.max(2, Math.min(500, Math.floor(n)));
        if (clamped === this.trailLength) return;
        const wasVisible = !!this._mesh?.visible;
        this.trailLength = clamped;
        this._visibleTrails = clamped;
        this._disposeMesh();
        this._init();
        if (this._mesh) this._mesh.visible = wasVisible;
    }

    setVisibleTrails(value) {
        const T = this.trailLength;
        const mult = value / 100;
        if (mult <= 1) {
            this._visibleTrails = Math.max(1, Math.round(mult * T));
            this._trailStride = 1;
        } else {
            this._visibleTrails = T;
            this._trailStride = Math.max(1, Math.round(mult));
        }
        this._trailFrameCount = 0;
    }

    setVisible(v) {
        if (this._mesh) this._mesh.visible = v;
    }

    setOpacity(v) {
        if (this._material) this._material.uniforms.uOpacity.value = v;
    }

    get mesh() {
        return this._mesh;
    }

    /**
     * Advance particles horizontally at their spawn depth, then rebuild the
     * mesh for the active projection. No vertical advection — deferred to a
     * later pass that reconstructs `w` from continuity.
     */
    /** Max valid depth at a grid cell — scans depth levels, cached per step. */
    _maxDepthAtCell(gx, gy) {
        if (this._maxDepthStep !== this._step) {
            this._maxDepthGrid.fill(-1);
            this._maxDepthStep = this._step;
        }
        const key = gy * this._nLon + gx;
        if (this._maxDepthGrid[key] >= 0) return this._maxDepthGrid[key];
        const stepOff = this._step * this._volumeSize;
        for (let zi = this._nDepth - 1; zi >= 0; zi--) {
            const idx = stepOff + zi * this._sliceSize + gy * this._nLon + gx;
            const spd = this._speed3D[idx];
            if (spd > this._noData + 1 && spd >= 1e-4) {
                this._maxDepthGrid[key] = this._depthAxis[zi];
                return this._depthAxis[zi];
            }
        }
        this._maxDepthGrid[key] = 0;
        return 0;
    }

    /** Conservative: minimum ceiling across all 4 surrounding grid cells. */
    _maxValidDepth(lon, lat) {
        const { west, east, south, north } = this._bounds;
        const fx = ((lon - west) / (east - west)) * (this._nLon - 1);
        const fy = ((lat - south) / (north - south)) * (this._nLat - 1);
        const x0 = Math.max(0, Math.floor(fx));
        const y0 = Math.max(0, Math.floor(fy));
        const x1 = Math.min(x0 + 1, this._nLon - 1);
        const y1 = Math.min(y0 + 1, this._nLat - 1);
        return Math.min(
            this._maxDepthAtCell(x0, y0),
            this._maxDepthAtCell(x1, y0),
            this._maxDepthAtCell(x0, y1),
            this._maxDepthAtCell(x1, y1)
        );
    }

    /**
     * Compute horizontal divergence at (lon, lat, depth) via finite differences.
     * Used by vertical drift (continuity equation).
     */
    _sampleDivergence(lon, lat, depth, particleIdx) {
        const dlon = this._dlonGrid;
        const dlat = this._dlatGrid;
        const uvE = this._sampleVelocity3D(lon + dlon, lat, depth, particleIdx);
        const uvW = this._sampleVelocity3D(lon - dlon, lat, depth, particleIdx);
        const uvN = this._sampleVelocity3D(lon, lat + dlat, depth, particleIdx);
        const uvS = this._sampleVelocity3D(lon, lat - dlat, depth, particleIdx);
        if (!uvE || !uvW || !uvN || !uvS) return 0;
        const coslat = Math.max(Math.cos(lat * _DEG), 0.001);
        const dxM = 2 * dlon * M_PER_DEGREE_LAT * coslat;
        const dyM = 2 * dlat * M_PER_DEGREE_LAT;
        return (uvE.u - uvW.u) / dxM + (uvN.v - uvS.v) / dyM;
    }

    /** Compute vorticity at (lon, lat, depth) via finite differences. */
    _sampleVorticity(lon, lat, depth, particleIdx) {
        const dlon = this._dlonGrid;
        const dlat = this._dlatGrid;
        const uvE = this._sampleVelocity3D(lon + dlon, lat, depth, particleIdx);
        const uvW = this._sampleVelocity3D(lon - dlon, lat, depth, particleIdx);
        const uvN = this._sampleVelocity3D(lon, lat + dlat, depth, particleIdx);
        const uvS = this._sampleVelocity3D(lon, lat - dlat, depth, particleIdx);
        if (!uvE || !uvW || !uvN || !uvS) return 0;
        const coslat = Math.max(Math.cos(lat * _DEG), 0.001);
        const dxM = 2 * dlon * M_PER_DEGREE_LAT * coslat;
        const dyM = 2 * dlat * M_PER_DEGREE_LAT;
        return (uvE.v - uvW.v) / dxM - (uvN.u - uvS.u) / dyM;
    }

    advectAndRender() {
        if (this._material) {
            this._material.depthTest = false;
        }
        const N = this.particleCount;
        const T = this.trailLength;
        const { west, east, south, north } = this._bounds;
        const dt = this.dt;
        const pos = this._positions;
        const ages = this._ages;
        const trails = this._trails;
        const doBathySteering = this._parent._bathySteering;
        const doVertical = this._parent._verticalDrift;
        const doDiffusion = this._parent._diffusion;
        const Kh = this._parent._diffusionKh;
        const vhRatio = this._parent._diffusionVHRatio;
        const diffSigma = doDiffusion ? Math.sqrt(2 * Kh * dt) : 0;
        const diffSigmaV = doDiffusion ? Math.sqrt(2 * Kh * vhRatio * dt) : 0;

        // Trail stride: shift ring every N frames for longer trails
        this._trailFrameCount++;
        const shiftRing = this._trailFrameCount >= this._trailStride;
        if (shiftRing) this._trailFrameCount = 0;

        for (let i = 0; i < N; i++) {
            const pi = i * 3;
            const oldLon = pos[pi];
            const oldLat = pos[pi + 1];
            const oldDepth = pos[pi + 2];

            if (shiftRing) {
                const base = i * T * 3;
                for (let t = T - 1; t > 0; t--) {
                    trails[base + t * 3] = trails[base + (t - 1) * 3];
                    trails[base + t * 3 + 1] = trails[base + (t - 1) * 3 + 1];
                    trails[base + t * 3 + 2] = trails[base + (t - 1) * 3 + 2];
                }
                trails[base] = oldLon;
                trails[base + 1] = oldLat;
                trails[base + 2] = oldDepth;
            }

            const uv = this._sampleVelocity3D(oldLon, oldLat, oldDepth, i);
            ages[i] += 1;
            if (!uv) {
                this._respawn(i, false);
                continue;
            }
            if (ages[i] > this.maxAge) {
                this._respawn(i, false);
                continue;
            }

            const coslat = Math.max(Math.cos(oldLat * _DEG), 0.001);
            let dLon = (uv.u * dt) / (M_PER_DEGREE_LAT * coslat);
            let dLat = (uv.v * dt) / M_PER_DEGREE_LAT;
            if (doDiffusion) {
                const sigma = diffSigma / (M_PER_DEGREE_LAT * coslat);
                dLon += _randn() * sigma;
                dLat += _randn() * (diffSigma / M_PER_DEGREE_LAT);
            }
            let newLon = Math.max(west, Math.min(east, oldLon + dLon));
            let newLat = Math.max(south, Math.min(north, oldLat + dLat));
            let newDepth = oldDepth;

            // Vertical drift from continuity: w(z) ≈ -divH * z
            if (doVertical && oldDepth > 0) {
                const divH = this._sampleDivergence(newLon, newLat, oldDepth, i);
                const w = -divH * oldDepth;
                newDepth = Math.max(0, Math.min(this._depthMax, oldDepth + w * dt));
            }
            // Vertical diffusion
            if (doDiffusion && newDepth > 0) {
                newDepth += _randn() * diffSigmaV;
                newDepth = Math.max(0, Math.min(this._depthMax, newDepth));
            }

            // Bathymetric steering: GEBCO gradient pushes particles away
            // from coastlines and the seabed (topographic β-effect)
            if (doBathySteering) {
                const gebco = this._app.sampleGebcoDepthAt;
                if (gebco) {
                    const sb = gebco(newLon, newLat);
                    if (isFinite(sb) && sb > 0) {
                        const COAST = 150,
                            CUSH = 0.3;
                        let prox = 0,
                            vertPush = false;
                        if (sb < COAST) prox = 1 - sb / COAST;
                        if (newDepth > sb * (1 - CUSH)) {
                            prox = Math.max(prox, Math.min(1, (newDepth - sb * (1 - CUSH)) / (sb * CUSH)));
                            vertPush = true;
                        }
                        if (prox > 0.01) {
                            const C = 1 / 240;
                            const he = gebco(newLon + C, newLat);
                            const hw = gebco(newLon - C, newLat);
                            const hn = gebco(newLon, newLat + C);
                            const hs = gebco(newLon, newLat - C);
                            let gx = 0,
                                gy = 0;
                            if (isFinite(he) && isFinite(hw)) gx = (he - hw) * 0.5;
                            else if (isFinite(he)) gx = he - sb;
                            else if (isFinite(hw)) gx = sb - hw;
                            if (isFinite(hn) && isFinite(hs)) gy = (hn - hs) * 0.5;
                            else if (isFinite(hn)) gy = hn - sb;
                            else if (isFinite(hs)) gy = sb - hs;
                            const gm = Math.hypot(gx, gy);
                            if (gm > 1) {
                                const cl = Math.max(Math.cos(newLat * _DEG), 0.001);
                                const s = prox * prox * 0.3 * dt;
                                newLon += ((gx / gm) * s) / (M_PER_DEGREE_LAT * cl);
                                newLat += ((gy / gm) * s) / M_PER_DEGREE_LAT;
                            }
                            if (vertPush) {
                                newDepth -= prox * prox * 3;
                                newDepth = Math.max(0, newDepth);
                            }
                        }
                    }
                }
            }

            // Depth ceiling: grid-level max valid depth + GEBCO refinement
            if (newDepth > 0) {
                const ceiling = this._maxValidDepth(newLon, newLat);
                if (ceiling <= 0) {
                    ages[i] += 30;
                    continue;
                }
                if (newDepth > ceiling) newDepth = ceiling * 0.95;
                const gebcoSample = this._app.sampleGebcoDepthAt;
                if (gebcoSample) {
                    const seabed = gebcoSample(newLon, newLat);
                    if (isFinite(seabed) && seabed > 0 && newDepth > seabed * 0.95) {
                        newDepth = seabed * 0.95;
                    } else if (isFinite(seabed) && seabed <= 0) {
                        ages[i] += 30;
                        continue;
                    }
                }
            }

            // Reset trail on sudden depth jump (ceiling/seabed clamp) to
            // prevent vertical line artifacts at high exaggeration
            if (Math.abs(newDepth - oldDepth) > Math.max(50, oldDepth * 0.15)) {
                const base = i * T * 3;
                for (let t = 0; t < T; t++) {
                    trails[base + t * 3] = newLon;
                    trails[base + t * 3 + 1] = newLat;
                    trails[base + t * 3 + 2] = newDepth;
                }
            }

            // Velocity-field boundary collision: fast-age on bounce to
            // prevent particle accumulation bars at grid-cell edges
            const uvNew = this._sampleVelocity3D(newLon, newLat, newDepth, i);
            if (!uvNew) {
                ages[i] += 30;
                if (newDepth !== oldDepth) {
                    const uvLat = this._sampleVelocity3D(newLon, newLat, oldDepth, i);
                    if (uvLat) {
                        pos[pi] = newLon;
                        pos[pi + 1] = newLat;
                        continue;
                    }
                }
                continue;
            }

            pos[pi] = newLon;
            pos[pi + 1] = newLat;
            pos[pi + 2] = newDepth;
        }

        this._rebuildMesh();
    }

    _rebuildMesh() {
        const N = this.particleCount;
        const T = this.trailLength;
        const verts = this._verts;
        const colors = this._colors;
        const alphas = this._alphas;
        const maxSpeed = this._maxSpeed;
        const vPerPart = 2 * T;

        const isSpherical = this._app.currentProjection === 'spherical';
        if (!isSpherical) this._parent.refreshScale();
        // Planar Depth-Glue: every 3D dataset that maps metres → world-Y
        // multiplies by `WORLD_Y_PER_METER × elevationExaggeration` so
        // −5000 m on a particle sits at the same world-Y as −5000 m on a
        // DEM or volume slot at every slider multiplier. `metersToWorldY`
        // is the raw conversion (no exag) — consumers apply the exag.
        const worldYPerM = this._app.WORLD_Y_PER_METER || 0;
        const exag = Number.isFinite(this._app.elevationExaggeration) ? this._app.elevationExaggeration : 1;
        const planarYPerM = worldYPerM * exag;

        const projectInto = (lon, lat, depth, out, off) => {
            if (isSpherical) {
                const latR = lat * _DEG;
                const lonR = lon * _DEG;
                const cLat = Math.cos(latR);
                const sLat = Math.sin(latR);
                const cLon = Math.cos(lonR);
                const sLon = Math.sin(lonR);
                const R = S111_SPHERE_R - depth * SPH_DEPTH_SCALE;
                out[off] = R * cLat * sLon;
                out[off + 1] = R * sLat;
                out[off + 2] = R * cLat * cLon;
            } else {
                out[off] = this._parent.lonToSceneX(lon);
                out[off + 1] = -depth * planarYPerM;
                out[off + 2] = this._parent.latToSceneZ(lat);
            }
        };

        for (let i = 0; i < N; i++) {
            const pi = i * 3;
            const lon = this._positions[pi];
            const lat = this._positions[pi + 1];
            const depth = this._positions[pi + 2];

            const uv = this._sampleVelocity3D(lon, lat, depth, i);
            const spd = uv ? Math.hypot(uv.u, uv.v) : 0;
            const norm = Math.min(spd / (this._parent.gradientNormMax || maxSpeed), 1.0);
            let r, g, b;
            if (this._parent._vorticityColor) {
                const vort = this._sampleVorticity(lon, lat, depth, i);
                const maxVort = 2e-5;
                const vn = Math.max(-1, Math.min(1, vort / maxVort));
                if (vn > 0) {
                    r = 0.3 * (1 - vn);
                    g = 0.4 * (1 - vn);
                    b = 0.6 + 0.4 * vn;
                } else {
                    r = 0.6 + 0.4 * -vn;
                    g = 0.4 * (1 + vn);
                    b = 0.3 * (1 + vn);
                }
            } else {
                [r, g, b] = this._parent.sampleGradient(norm);
            }

            const partBase = i * vPerPart * 3;
            const alphaBase = i * vPerPart;
            const trailBase = i * T * 3;

            let prevLon = lon;
            let prevLat = lat;
            let prevDepth = depth;
            for (let t = 0; t < T; t++) {
                const tLon = this._trails[trailBase + t * 3];
                const tLat = this._trails[trailBase + t * 3 + 1];
                const tDepth = this._trails[trailBase + t * 3 + 2];
                const seg = partBase + t * 6;
                projectInto(prevLon, prevLat, prevDepth, verts, seg);
                projectInto(tLon, tLat, tDepth, verts, seg + 3);
                colors[seg] = r;
                colors[seg + 1] = g;
                colors[seg + 2] = b;
                colors[seg + 3] = r;
                colors[seg + 4] = g;
                colors[seg + 5] = b;
                const show = t < this._visibleTrails;
                alphas[alphaBase + t * 2] = show ? 1 - t / this._visibleTrails : 0;
                alphas[alphaBase + t * 2 + 1] = show ? Math.max(0, 1 - (t + 1) / this._visibleTrails) : 0;
                prevLon = tLon;
                prevLat = tLat;
                prevDepth = tDepth;
            }
        }

        this._geom.attributes.position.needsUpdate = true;
        this._geom.attributes.color.needsUpdate = true;
        this._geom.attributes.alpha.needsUpdate = true;
        this._geom.computeBoundingSphere();
    }

    _disposeMesh() {
        if (this._mesh) {
            this._app.scene.remove(this._mesh);
            this._mesh = null;
        }
        this._geom?.dispose();
        this._material?.dispose();
        this._geom = null;
        this._material = null;
    }

    dispose() {
        this._disposeMesh();
        this._positions = null;
        this._ages = null;
        this._trails = null;
        this._verts = null;
        this._colors = null;
        this._alphas = null;
    }
}
