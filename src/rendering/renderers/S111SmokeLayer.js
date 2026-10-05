/**
 * S111SmokeLayer.js — Dense particle "wind tunnel smoke" for S-111 currents.
 *
 * High-count point sprites with additive blending and soft Gaussian falloff.
 * Vortices emerge naturally from particle accumulation in eddies/gyres.
 * Supports both 2D (surface) and 3D (multi-depth) velocity fields.
 *
 * Key differences from S111ParticleLayer:
 *   - THREE.Points instead of LineSegments (1 vertex/particle, not 2T)
 *   - Additive blending + soft circle fragment shader
 *   - No trail ring buffer — just current positions (lower memory)
 *   - Higher default count (20K vs 1500)
 *   - Color modes: speed ramp, white smoke, warm
 *
 * @license MIT
 */

import * as THREE from 'three';
import { createLogger } from '../../utils/Logger.js';
import { GLOBE_R, STACK_OFFSET_M, LEGACY_PLANAR_Y } from '../../utils/CoordinateTransforms.js';

const log = createLogger('S111SmokeLayer');

const _DEG = Math.PI / 180;
const S111_SPHERE_R = GLOBE_R.s111;
const M_PER_DEGREE_LAT = 111320;
const MAX_AGE_FRAMES = 300; // longer than particle mode — slow fade

/** Box-Muller transform: returns a standard normal N(0,1) sample. */
function _randn() {
    let u, v, s;
    do {
        u = Math.random() * 2 - 1;
        v = Math.random() * 2 - 1;
        s = u * u + v * v;
    } while (s >= 1 || s === 0);
    return u * Math.sqrt((-2 * Math.log(s)) / s);
}

// Color modes
const COLOR_SPEED = 0; // blue → cyan → green → yellow → red
const COLOR_WHITE = 1; // white, alpha by speed
const COLOR_WARM = 2; // dark blue → violet → orange → white

export class S111SmokeLayer {
    /**
     * @param {Object} parent  - S111Renderer
     * @param {Object} layer   - S-111 layer
     * @param {{count?: number, pointSize?: number, colorMode?: number}} [options]
     */
    constructor(parent, layer, options = {}) {
        this._parent = parent;
        this._layer = layer;
        this._app = parent._app;

        this._nLon = layer.meta.grid.nLon;
        this._nLat = layer.meta.grid.nLat;
        this._bounds = layer.geoBounds;
        this._noData = layer.meta.noDataValue;
        this._maxSpeed = layer.meta.speed.max || 1;
        this._speed = layer._speedArray;
        this._direction = layer._directionArray;
        this._frameSize = this._nLat * this._nLon;
        this._step = Number.isFinite(layer.currentStep) ? layer.currentStep : 0;

        // 3D support
        this._is3D = !!layer._is3D;
        this._speed3D = layer._speed3DArray;
        this._direction3D = layer._direction3DArray;
        this._depthAxis = layer._depthAxis;
        this._nDepth = this._depthAxis?.length || 1;
        this._volumeSize = this._nDepth * this._frameSize;

        this.count = Math.max(500, options.count || 20000);
        this.pointSize = options.pointSize || 5;
        this.colorMode = options.colorMode ?? COLOR_SPEED;
        this.maxAge = MAX_AGE_FRAMES;

        // Grid spacing for finite differences (divergence/vorticity)
        this._dlonGrid = (this._bounds.east - this._bounds.west) / Math.max(1, this._nLon - 1);
        this._dlatGrid = (this._bounds.north - this._bounds.south) / Math.max(1, this._nLat - 1);

        // Auto-scale dt like S111ParticleLayer
        const boundsSpanM = Math.min(
            (this._bounds.east - this._bounds.west) *
                M_PER_DEGREE_LAT *
                Math.cos((this._bounds.south + this._bounds.north) * 0.5 * _DEG),
            (this._bounds.north - this._bounds.south) * M_PER_DEGREE_LAT
        );
        const meanSpeedEst = Math.max(0.05, (this._maxSpeed || 1) * 0.5);
        this.dt = options.dt || Math.max(60, Math.min(3600, (0.1 * boundsSpanM) / (8 * meanSpeedEst)));

        // Per-grid-cell maximum valid depth cache (from velocity noData scan).
        // Invalidated when timeline step changes. Exact at grid resolution.
        this._maxDepthGrid = this._is3D ? new Float32Array(this._nLon * this._nLat).fill(-1) : null;
        this._maxDepthStep = -1;

        // Per-particle state: lon, lat, depth
        this._positions = null;
        this._depths = null;
        this._ages = null;

        // GPU buffers
        this._verts = null;
        this._colors = null;
        this._alphas = null;

        this._mesh = null;
        this._geom = null;
        this._material = null;

        // Trail support: ring buffer of recent positions + secondary LineSegments
        this._trailSlots = 20;
        this._visibleTrails = 0;
        this._trailStride = 1;
        this._trailFrameCount = 0;
        if (Number.isFinite(options.trailPct) && options.trailPct > 0) {
            const mult = options.trailPct / 100;
            if (mult <= 1) {
                this._visibleTrails = Math.max(1, Math.round(mult * this._trailSlots));
            } else {
                this._visibleTrails = this._trailSlots;
                this._trailStride = Math.max(1, Math.round(mult));
            }
        }
        this._trailRing = null;
        this._trailMesh = null;
        this._trailGeom = null;
        this._trailMat = null;

        this._init();
    }

    _init() {
        const N = this.count;
        this._positions = new Float32Array(N * 2); // lon, lat
        this._depths = new Float32Array(N);
        this._ages = new Float32Array(N);

        this._verts = new Float32Array(N * 3);
        this._colors = new Float32Array(N * 3);
        this._alphas = new Float32Array(N);

        // Trail ring buffer: (lon, lat, depth) per trail slot per particle
        this._trailRing = new Float32Array(N * this._trailSlots * 3);

        for (let i = 0; i < N; i++) this._respawn(i, true);

        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(this._verts, 3));
        geom.setAttribute('color', new THREE.BufferAttribute(this._colors, 3));
        geom.setAttribute('alpha', new THREE.BufferAttribute(this._alphas, 1));

        const mat = new THREE.ShaderMaterial({
            transparent: true,
            depthWrite: false,
            depthTest: false, // always render on top of volume raymarcher
            blending: THREE.AdditiveBlending,
            uniforms: {
                uPointSize: { value: this.pointSize },
                uOpacity: { value: this._layer.opacity ?? 1 },
            },
            vertexShader: /* glsl */ `
                attribute vec3 color;
                attribute float alpha;
                uniform float uPointSize;
                varying vec3 vColor;
                varying float vAlpha;
                void main() {
                    vColor = color;
                    vAlpha = alpha;
                    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
                    gl_Position = projectionMatrix * mvPos;
                    gl_PointSize = uPointSize * (1.0 / max(-mvPos.z, 0.01));
                }
            `,
            fragmentShader: /* glsl */ `
                uniform float uOpacity;
                varying vec3 vColor;
                varying float vAlpha;
                void main() {
                    float r = length(gl_PointCoord - 0.5) * 2.0;
                    if (r > 1.0) discard;
                    float soft = exp(-r * r * 3.0);
                    // Additive blending: intensity carries the fade.
                    gl_FragColor = vec4(vColor * soft * vAlpha * uOpacity, 1.0);
                }
            `,
        });

        const points = new THREE.Points(geom, mat);
        points.name = 's111-smoke-' + this._layer.layerIndex;
        points.renderOrder = 998;
        points.visible = false;
        this._app.scene.add(points);

        this._mesh = points;
        this._geom = geom;
        this._material = mat;
        this._rebuildMesh();

        // Trail LineSegments mesh (created only when trails are enabled)
        if (this._visibleTrails > 0) this._initTrailMesh();

        log.info(`Smoke layer ${this._layer.layerIndex}: ${N} particles, ${this._nDepth} depths`);
    }

    _respawn(i, initial) {
        const { west, east, south, north } = this._bounds;
        let lon = west + Math.random() * (east - west);
        let lat = south + Math.random() * (north - south);
        let depth = 0;
        if (this._is3D && this._depthAxis) {
            const di = Math.floor(Math.random() * this._nDepth);
            depth = this._depthAxis[di];
        }
        for (let tries = 0; tries < 8; tries++) {
            // Grid-level ceiling: deepest depth with valid velocity at this cell
            if (this._is3D && depth > 0) {
                const ceiling = this._maxValidDepth(lon, lat);
                if (ceiling <= 0) {
                    // Land cell — re-roll
                    lon = west + Math.random() * (east - west);
                    lat = south + Math.random() * (north - south);
                    continue;
                }
                if (depth > ceiling * 0.9) depth = ceiling * 0.9;
            }
            const uv = this._sampleVelocity(lon, lat, depth);
            if (uv) break;
            lon = west + Math.random() * (east - west);
            lat = south + Math.random() * (north - south);
            if (this._is3D && this._depthAxis) {
                depth = this._depthAxis[Math.floor(Math.random() * this._nDepth)];
            }
        }
        this._positions[i * 2] = lon;
        this._positions[i * 2 + 1] = lat;
        this._depths[i] = depth;
        this._ages[i] = initial ? Math.random() * this.maxAge : 0;

        // Seed trail ring with spawn point
        if (this._trailRing) {
            const T = this._trailSlots;
            const tBase = i * T * 3;
            for (let t = 0; t < T; t++) {
                this._trailRing[tBase + t * 3] = lon;
                this._trailRing[tBase + t * 3 + 1] = lat;
                this._trailRing[tBase + t * 3 + 2] = depth;
            }
        }
    }

    _sampleVelocity(lon, lat, depth) {
        const { west, east, south, north } = this._bounds;
        if (lon < west || lon > east || lat < south || lat > north) return null;

        const fx = ((lon - west) / (east - west)) * (this._nLon - 1);
        const fy = ((lat - south) / (north - south)) * (this._nLat - 1);
        const x0 = Math.max(0, Math.floor(fx));
        const y0 = Math.max(0, Math.floor(fy));
        const x1 = Math.min(x0 + 1, this._nLon - 1);
        const y1 = Math.min(y0 + 1, this._nLat - 1);
        const dx = fx - x0;
        const dy = fy - y0;

        // Choose source arrays + offset based on 2D vs 3D
        let speed, direction, offset;
        if (this._is3D && this._speed3D && this._depthAxis) {
            const zi = this._depthBracket(depth);
            const sliceSize = this._frameSize;
            offset = this._step * this._volumeSize + zi * sliceSize;
            speed = this._speed3D;
            direction = this._direction3D;
        } else {
            offset = this._step * this._frameSize;
            speed = this._speed;
            direction = this._direction;
        }

        const sample = (row, col) => {
            const idx = offset + row * this._nLon + col;
            const spd = speed[idx];
            if (spd <= this._noData + 1 || spd < 1e-4) return null;
            const rad = direction[idx] * _DEG;
            return { u: spd * Math.sin(rad), v: spd * Math.cos(rad) };
        };

        const q00 = sample(y0, x0);
        const q10 = sample(y0, x1);
        const q01 = sample(y1, x0);
        const q11 = sample(y1, x1);
        if (!q00 || !q10 || !q01 || !q11) return null;

        return {
            u: (1 - dx) * (1 - dy) * q00.u + dx * (1 - dy) * q10.u + (1 - dx) * dy * q01.u + dx * dy * q11.u,
            v: (1 - dx) * (1 - dy) * q00.v + dx * (1 - dy) * q10.v + (1 - dx) * dy * q01.v + dx * dy * q11.v,
        };
    }

    /** Find nearest depth index (snap, not interpolate — adequate for smoke). */
    _depthBracket(depth) {
        const axis = this._depthAxis;
        if (!axis || axis.length <= 1) return 0;
        let best = 0;
        let bestDist = Math.abs(depth - axis[0]);
        for (let i = 1; i < axis.length; i++) {
            const d = Math.abs(depth - axis[i]);
            if (d < bestDist) {
                bestDist = d;
                best = i;
            }
        }
        return best;
    }

    /**
     * Maximum valid depth at a grid cell. Scans depth levels top-down and
     * returns the deepest level with valid velocity data. Cached per-cell,
     * invalidated on timeline step change. Returns 0 for land cells.
     */
    /** Max valid depth at a single grid cell (cached). */
    _maxDepthAtCell(gx, gy) {
        if (!this._is3D || !this._maxDepthGrid) return 0;
        if (this._maxDepthStep !== this._step) {
            this._maxDepthGrid.fill(-1);
            this._maxDepthStep = this._step;
        }
        const key = gy * this._nLon + gx;
        if (this._maxDepthGrid[key] >= 0) return this._maxDepthGrid[key];
        const speed = this._speed3D;
        const stepOff = this._step * this._volumeSize;
        for (let zi = this._nDepth - 1; zi >= 0; zi--) {
            const idx = stepOff + zi * this._frameSize + gy * this._nLon + gx;
            const spd = speed[idx];
            if (spd > this._noData + 1 && spd >= 1e-4) {
                this._maxDepthGrid[key] = this._depthAxis[zi];
                return this._depthAxis[zi];
            }
        }
        this._maxDepthGrid[key] = 0;
        return 0;
    }

    /**
     * Conservative max valid depth at (lon, lat): checks ALL 4 surrounding
     * grid cells and returns the MINIMUM ceiling. This prevents particles
     * from slipping between a deep-water cell and a shallow/land cell at
     * coastline boundaries where the coarse grid straddles the shelf edge.
     */
    _maxValidDepth(lon, lat) {
        if (!this._is3D) return 0;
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

    setStep(step) {
        this._step = step;
    }

    setCount(n) {
        const clamped = Math.max(500, Math.min(200000, Math.floor(n)));
        if (clamped === this.count) return;
        const wasVisible = !!this._mesh?.visible;
        this.count = clamped;
        this._disposeMesh();
        this._init();
        if (this._mesh) this._mesh.visible = wasVisible;
        if (this._trailMesh) this._trailMesh.visible = wasVisible && this._visibleTrails > 0;
    }

    setPointSize(s) {
        this.pointSize = Math.max(0.1, Math.min(50.0, s));
        if (this._material) this._material.uniforms.uPointSize.value = this.pointSize;
    }

    setColorMode(mode) {
        this.colorMode = mode;
    }

    setVisible(v) {
        if (this._mesh) this._mesh.visible = v;
        if (this._trailMesh) this._trailMesh.visible = v && this._visibleTrails > 0;
    }

    setOpacity(v) {
        if (this._material) this._material.uniforms.uOpacity.value = v;
        if (this._trailMat) this._trailMat.uniforms.uOpacity.value = v;
    }
    get mesh() {
        return this._mesh;
    }

    /**
     * Compute horizontal divergence and vorticity at a grid-aligned position
     * via centered finite differences on the 4 nearest neighbors.
     * Returns {divH, vort} in s⁻¹, or null if any neighbor is noData.
     */
    _sampleDivVort(lon, lat, depth) {
        const dlon = this._dlonGrid;
        const dlat = this._dlatGrid;
        const uvE = this._sampleVelocity(lon + dlon, lat, depth);
        const uvW = this._sampleVelocity(lon - dlon, lat, depth);
        const uvN = this._sampleVelocity(lon, lat + dlat, depth);
        const uvS = this._sampleVelocity(lon, lat - dlat, depth);
        if (!uvE || !uvW || !uvN || !uvS) return null;
        const coslat = Math.max(Math.cos(lat * _DEG), 0.001);
        const dxM = 2 * dlon * M_PER_DEGREE_LAT * coslat;
        const dyM = 2 * dlat * M_PER_DEGREE_LAT;
        return {
            divH: (uvE.u - uvW.u) / dxM + (uvN.v - uvS.v) / dyM,
            vort: (uvE.v - uvW.v) / dxM - (uvN.u - uvS.u) / dyM,
        };
    }

    advectAndRender() {
        // Adaptive depth test: when camera is above (Y>0), standard LessEqual
        // clips particles underground. When camera is below (Y<0), reverse to
        // GreaterDepth so particles inside the basin (behind the DEM from
        // below) remain visible while those outside are culled.
        if (this._material) {
            this._material.depthTest = false;
        }
        if (this._trailMat) {
            this._trailMat.depthTest = false;
        }

        const N = this.count;
        const { west, east, south, north } = this._bounds;
        const dt = this.dt;
        const pos = this._positions;
        const depths = this._depths;
        const ages = this._ages;
        const ring = this._trailRing;
        const trailSlots = this._trailSlots;
        // Trail stride: shift ring every N frames for longer trails
        this._trailFrameCount++;
        const shiftRing = ring && this._trailFrameCount >= this._trailStride;
        if (shiftRing) this._trailFrameCount = 0;
        const doBathySteering = this._parent._bathySteering;
        const doVertical = this._parent._verticalDrift && this._is3D;
        const maxDepth = this._depthAxis ? this._depthAxis[this._nDepth - 1] : 0;
        const gebcoSample = this._app.sampleGebcoDepthAt;
        const doDiffusion = this._parent._diffusion;
        const Kh = this._parent._diffusionKh;
        const vhRatio = this._parent._diffusionVHRatio;
        const diffSigma = doDiffusion ? Math.sqrt(2 * Kh * dt) : 0;
        // Kv = Kh * vhRatio. Default 1/6 per Schroeder/Marshall & Schott
        // deep convection scaling. User-adjustable for visualization.
        const diffSigmaV = doDiffusion ? Math.sqrt(2 * Kh * vhRatio * dt) : 0;

        for (let i = 0; i < N; i++) {
            const pi = i * 2;
            const oldLon = pos[pi];
            const oldLat = pos[pi + 1];
            const oldDepth = depths[i];

            // Shift trail ring: push pre-advection position into slot 0
            if (shiftRing) {
                const tBase = i * trailSlots * 3;
                for (let t = trailSlots - 1; t > 0; t--) {
                    ring[tBase + t * 3] = ring[tBase + (t - 1) * 3];
                    ring[tBase + t * 3 + 1] = ring[tBase + (t - 1) * 3 + 1];
                    ring[tBase + t * 3 + 2] = ring[tBase + (t - 1) * 3 + 2];
                }
                ring[tBase] = oldLon;
                ring[tBase + 1] = oldLat;
                ring[tBase + 2] = oldDepth;
            }

            const uv = this._sampleVelocity(oldLon, oldLat, oldDepth);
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

            // Stochastic diffusion (Griffa 1996): Brownian displacement
            // σ = √(2·Kh·dt) representing unresolved turbulent mixing.
            // Converts particles' deterministic streamlines into realistic
            // spreading plumes — without it, tracers form unphysical filaments.
            if (doDiffusion) {
                const sigma = diffSigma / (M_PER_DEGREE_LAT * coslat);
                dLon += _randn() * sigma;
                dLat += _randn() * (diffSigma / M_PER_DEGREE_LAT);
            }

            let newLon = oldLon + dLon;
            let newLat = oldLat + dLat;
            let newDepth = oldDepth;

            // Vertical drift from continuity: w(z) ≈ -divH * z
            if (doVertical && oldDepth > 0) {
                const dv = this._sampleDivVort(newLon, newLat, oldDepth);
                if (dv) {
                    const w = -dv.divH * oldDepth;
                    newDepth = Math.max(0, Math.min(maxDepth, oldDepth + w * dt));
                }
            }
            // Vertical diffusion: Kv-driven Brownian noise breaks laminar
            // depth layers into vertical mixing columns, revealing vortex
            // tubes and upwelling/downwelling structures.
            if (doDiffusion && this._is3D && newDepth > 0) {
                newDepth += _randn() * diffSigmaV;
                newDepth = Math.max(0, Math.min(maxDepth, newDepth));
            }

            // Bathymetric steering: GEBCO gradient pushes particles away
            // from coastlines and the seabed (topographic β-effect)
            if (doBathySteering && gebcoSample) {
                const sb = gebcoSample(newLon, newLat);
                if (isFinite(sb) && sb > 0) {
                    const COAST = 150,
                        CUSH = 0.3;
                    let prox = 0,
                        vertPush = false;
                    if (sb < COAST) prox = 1 - sb / COAST;
                    if (this._is3D && newDepth > sb * (1 - CUSH)) {
                        prox = Math.max(prox, Math.min(1, (newDepth - sb * (1 - CUSH)) / (sb * CUSH)));
                        vertPush = true;
                    }
                    if (prox > 0.01) {
                        const C = 1 / 240;
                        const he = gebcoSample(newLon + C, newLat);
                        const hw = gebcoSample(newLon - C, newLat);
                        const hn = gebcoSample(newLon, newLat + C);
                        const hs = gebcoSample(newLon, newLat - C);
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

            // Bounding box clamp
            newLon = Math.max(west, Math.min(east, newLon));
            newLat = Math.max(south, Math.min(north, newLat));

            // Depth ceiling: velocity-field max valid depth (always available,
            // exact at grid resolution) + GEBCO bathymetry (high-res, when loaded)
            if (this._is3D && newDepth > 0) {
                const gridCeiling = this._maxValidDepth(newLon, newLat);
                if (gridCeiling <= 0) {
                    ages[i] += 30; // fast-age stuck particles to prevent bar accumulation
                    continue;
                }
                if (newDepth > gridCeiling) newDepth = gridCeiling * 0.95;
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
            if (ring && Math.abs(newDepth - oldDepth) > Math.max(50, oldDepth * 0.15)) {
                const tBase = i * trailSlots * 3;
                for (let t = 0; t < trailSlots; t++) {
                    ring[tBase + t * 3] = newLon;
                    ring[tBase + t * 3 + 1] = newLat;
                    ring[tBase + t * 3 + 2] = newDepth;
                }
            }

            // Velocity-field boundary collision: respawn quickly on repeated
            // bounces to prevent particle accumulation at grid-cell edges
            const uvNew = this._sampleVelocity(newLon, newLat, newDepth);
            if (!uvNew) {
                ages[i] += 30; // accelerate aging → respawn in ~10 bounces
                if (newDepth !== oldDepth) {
                    const uvLatOnly = this._sampleVelocity(newLon, newLat, oldDepth);
                    if (uvLatOnly) {
                        pos[pi] = newLon;
                        pos[pi + 1] = newLat;
                        continue;
                    }
                }
                continue;
            }

            pos[pi] = newLon;
            pos[pi + 1] = newLat;
            depths[i] = newDepth;
        }
        this._rebuildMesh();
    }

    _rebuildMesh() {
        const N = this.count;
        const verts = this._verts;
        const colors = this._colors;
        const alphas = this._alphas;
        const maxSpeed = this._maxSpeed;
        const mode = this.colorMode;

        const isSpherical = this._app.currentProjection === 'spherical';
        if (!isSpherical) this._parent.refreshScale();

        const worldYPerM = this._app.WORLD_Y_PER_METER || 0;
        const exag = Number.isFinite(this._app.elevationExaggeration) ? this._app.elevationExaggeration : 1;

        for (let i = 0; i < N; i++) {
            const lon = this._positions[i * 2];
            const lat = this._positions[i * 2 + 1];
            const depth = this._depths[i];
            const off = i * 3;

            // Project
            if (isSpherical) {
                const SPH_DEPTH_SCALE = 5e-6;
                const latR = lat * _DEG;
                const lonR = lon * _DEG;
                const cLat = Math.cos(latR);
                const R = S111_SPHERE_R - depth * SPH_DEPTH_SCALE;
                verts[off] = R * cLat * Math.sin(lonR);
                verts[off + 1] = R * Math.sin(latR);
                verts[off + 2] = R * cLat * Math.cos(lonR);
            } else {
                const yPos =
                    depth > 0
                        ? -depth * worldYPerM * exag
                        : worldYPerM
                          ? STACK_OFFSET_M.s111 * worldYPerM * exag
                          : LEGACY_PLANAR_Y.coast;
                verts[off] = this._parent.lonToSceneX(lon);
                verts[off + 1] = yPos;
                verts[off + 2] = this._parent.latToSceneZ(lat);
            }

            // Velocity for color
            const uv = this._sampleVelocity(lon, lat, depth);
            const spd = uv ? Math.hypot(uv.u, uv.v) : 0;
            const norm = Math.min(spd / (this._parent.gradientNormMax || maxSpeed), 1.0);

            // Age fade: full brightness first half, linear fade second half
            const ageFrac = this._ages[i] / this.maxAge;
            const ageFade = ageFrac < 0.5 ? 1.0 : 1.0 - (ageFrac - 0.5) * 2.0;

            let r, g, b, a;

            // Vorticity coloring: blue (cyclonic) ← white → red (anticyclonic)
            if (this._parent._vorticityColor) {
                const dv = this._sampleDivVort(lon, lat, depth);
                const vort = dv ? dv.vort : 0;
                // Normalize to ±maxVort (typical Med eddies: ~1e-5 s⁻¹)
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
                a = (0.3 + Math.abs(vn) * 0.7) * ageFade;
            } else if (mode === COLOR_WHITE) {
                r = 1;
                g = 1;
                b = 1;
                a = (0.15 + norm * 0.85) * ageFade;
            } else if (mode === COLOR_WARM) {
                // dark blue → violet → orange → white
                if (norm < 0.33) {
                    const t = norm / 0.33;
                    r = 0.1 + t * 0.4;
                    g = 0.05;
                    b = 0.4 + t * 0.2;
                } else if (norm < 0.66) {
                    const t = (norm - 0.33) / 0.33;
                    r = 0.5 + t * 0.5;
                    g = 0.05 + t * 0.4;
                    b = 0.6 - t * 0.5;
                } else {
                    const t = (norm - 0.66) / 0.34;
                    r = 1.0;
                    g = 0.45 + t * 0.55;
                    b = 0.1 + t * 0.9;
                }
                a = (0.2 + norm * 0.8) * ageFade;
            } else {
                // Speed ramp from gradient LUT
                [r, g, b] = this._parent.sampleGradient(norm);
                a = (0.2 + norm * 0.8) * ageFade;
            }

            colors[off] = r;
            colors[off + 1] = g;
            colors[off + 2] = b;
            alphas[i] = a;
        }

        this._geom.attributes.position.needsUpdate = true;
        this._geom.attributes.color.needsUpdate = true;
        this._geom.attributes.alpha.needsUpdate = true;
        this._geom.computeBoundingSphere();

        // Rebuild trail geometry (reuses per-particle colors from _colors)
        if (this._visibleTrails > 0 && this._trailGeom) {
            this._rebuildTrailMesh();
        }
    }

    _initTrailMesh() {
        const N = this.count;
        const T = this._trailSlots;
        const vPer = 2 * T;
        this._trailVerts = new Float32Array(N * vPer * 3);
        this._trailColors = new Float32Array(N * vPer * 3);
        this._trailAlphas = new Float32Array(N * vPer);

        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(this._trailVerts, 3));
        geom.setAttribute('color', new THREE.BufferAttribute(this._trailColors, 3));
        geom.setAttribute('alpha', new THREE.BufferAttribute(this._trailAlphas, 1));

        const mat = new THREE.ShaderMaterial({
            transparent: true,
            depthWrite: false,
            depthTest: false,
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
        lines.name = 's111-smoke-trail-' + this._layer.layerIndex;
        lines.renderOrder = 997;
        lines.visible = !!this._mesh?.visible;
        this._app.scene.add(lines);

        this._trailMesh = lines;
        this._trailGeom = geom;
        this._trailMat = mat;
    }

    _rebuildTrailMesh() {
        const N = this.count;
        const T = this._trailSlots;
        const V = this._visibleTrails;
        const verts = this._trailVerts;
        const colors = this._trailColors;
        const alphas = this._trailAlphas;
        const ring = this._trailRing;
        const vPer = 2 * T;
        const isSpherical = this._app.currentProjection === 'spherical';
        const worldYPerM = this._app.WORLD_Y_PER_METER || 0;
        const exag = Number.isFinite(this._app.elevationExaggeration) ? this._app.elevationExaggeration : 1;
        const SPH = 5e-6;

        for (let i = 0; i < N; i++) {
            const lon = this._positions[i * 2];
            const lat = this._positions[i * 2 + 1];
            const depth = this._depths[i];
            const r = this._colors[i * 3];
            const g = this._colors[i * 3 + 1];
            const b = this._colors[i * 3 + 2];
            const ageFrac = this._ages[i] / this.maxAge;
            const ageFade = ageFrac < 0.5 ? 1.0 : 1.0 - (ageFrac - 0.5) * 2.0;

            const partBase = i * vPer * 3;
            const alphaBase = i * vPer;
            const tBase = i * T * 3;
            let prevLon = lon,
                prevLat = lat,
                prevDepth = depth;

            for (let t = 0; t < T; t++) {
                const tLon = ring[tBase + t * 3];
                const tLat = ring[tBase + t * 3 + 1];
                const tDepth = ring[tBase + t * 3 + 2];
                const seg = partBase + t * 6;

                if (isSpherical) {
                    let latR = prevLat * _DEG,
                        lonR = prevLon * _DEG;
                    let cLat = Math.cos(latR);
                    let R = S111_SPHERE_R - prevDepth * SPH;
                    verts[seg] = R * cLat * Math.sin(lonR);
                    verts[seg + 1] = R * Math.sin(latR);
                    verts[seg + 2] = R * cLat * Math.cos(lonR);
                    latR = tLat * _DEG;
                    lonR = tLon * _DEG;
                    cLat = Math.cos(latR);
                    R = S111_SPHERE_R - tDepth * SPH;
                    verts[seg + 3] = R * cLat * Math.sin(lonR);
                    verts[seg + 4] = R * Math.sin(latR);
                    verts[seg + 5] = R * cLat * Math.cos(lonR);
                } else {
                    const yPrev =
                        prevDepth > 0
                            ? -prevDepth * worldYPerM * exag
                            : worldYPerM
                              ? STACK_OFFSET_M.s111 * worldYPerM * exag
                              : LEGACY_PLANAR_Y.coast;
                    verts[seg] = this._parent.lonToSceneX(prevLon);
                    verts[seg + 1] = yPrev;
                    verts[seg + 2] = this._parent.latToSceneZ(prevLat);
                    const yT =
                        tDepth > 0
                            ? -tDepth * worldYPerM * exag
                            : worldYPerM
                              ? STACK_OFFSET_M.s111 * worldYPerM * exag
                              : LEGACY_PLANAR_Y.coast;
                    verts[seg + 3] = this._parent.lonToSceneX(tLon);
                    verts[seg + 4] = yT;
                    verts[seg + 5] = this._parent.latToSceneZ(tLat);
                }

                colors[seg] = r;
                colors[seg + 1] = g;
                colors[seg + 2] = b;
                colors[seg + 3] = r;
                colors[seg + 4] = g;
                colors[seg + 5] = b;

                if (t < V) {
                    alphas[alphaBase + t * 2] = (1 - t / V) * 0.6 * ageFade;
                    alphas[alphaBase + t * 2 + 1] = Math.max(0, 1 - (t + 1) / V) * 0.6 * ageFade;
                } else {
                    alphas[alphaBase + t * 2] = 0;
                    alphas[alphaBase + t * 2 + 1] = 0;
                }
                prevLon = tLon;
                prevLat = tLat;
                prevDepth = tDepth;
            }
        }
        this._trailGeom.attributes.position.needsUpdate = true;
        this._trailGeom.attributes.color.needsUpdate = true;
        this._trailGeom.attributes.alpha.needsUpdate = true;
        this._trailGeom.computeBoundingSphere();
    }

    _disposeTrailMesh() {
        if (this._trailMesh) {
            this._app.scene.remove(this._trailMesh);
            this._trailMesh = null;
        }
        this._trailGeom?.dispose();
        this._trailMat?.dispose();
        this._trailGeom = null;
        this._trailMat = null;
        this._trailVerts = null;
        this._trailColors = null;
        this._trailAlphas = null;
    }

    setTrailLength(value) {
        const T = this._trailSlots;
        const mult = value / 100; // 0-20
        let newV;
        if (mult <= 0) {
            newV = 0;
            this._trailStride = 1;
        } else if (mult <= 1) {
            newV = Math.max(1, Math.round(mult * T));
            this._trailStride = 1;
        } else {
            newV = T;
            this._trailStride = Math.max(1, Math.round(mult));
        }
        const wasOff = this._visibleTrails === 0;
        this._visibleTrails = newV;
        this._trailFrameCount = 0;
        if (wasOff && newV > 0 && !this._trailMesh) {
            this._initTrailMesh();
        } else if (newV === 0 && this._trailMesh) {
            this._disposeTrailMesh();
        }
        if (this._trailMesh) {
            this._trailMesh.visible = newV > 0 && !!this._mesh?.visible;
        }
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
        this._disposeTrailMesh();
    }

    dispose() {
        this._disposeMesh();
        this._positions = this._depths = this._ages = null;
        this._verts = this._colors = this._alphas = null;
        this._trailRing = null;
    }
}

export { COLOR_SPEED, COLOR_WHITE, COLOR_WARM };
