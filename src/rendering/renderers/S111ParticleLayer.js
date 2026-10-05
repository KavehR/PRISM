/**
 * S111ParticleLayer.js — Particle Flow Mode for S-111 currents.
 *
 * NASA/ESA "perpetual ocean" alternative to fixed arrow rendering: thousands
 * of tadpoles drift through the velocity field, each leaving a fading trail.
 * Per-cell velocity is sampled via bilinear interpolation off the parent
 * S-111 layer's `speed` + `direction` arrays (each advection step converts
 * (speed, compass-dir) back to (u, v) via the same convention used in
 * RemoteDataPanel._buildCurrentsDerivedState).
 *
 * Coordinate model: particles store (lon, lat). Both planar and spherical
 * projections share that state; the per-frame mesh rebuild projects to the
 * active scene via S111Renderer.lonToSceneX/latToSceneZ (planar) or a local
 * sphere projection (matching S111Renderer's _sphPos convention).
 *
 * Respawn: a particle re-seeds at a random grid cell when it (a) exits the
 * bbox, (b) lands on a noData cell, or (c) reaches MAX_AGE frames.
 *
 * Shader mirrors the arrow mesh (per-vertex color + alpha ShaderMaterial)
 * so the two modes share the same blue→cyan→green→yellow→red speed ramp.
 *
 * @license MIT
 */

import * as THREE from 'three';
import { createLogger } from '../../utils/Logger.js';
import { GLOBE_R, STACK_OFFSET_M, LEGACY_PLANAR_Y } from '../../utils/CoordinateTransforms.js';

const log = createLogger('S111ParticleLayer');

const _DEG = Math.PI / 180;
const S111_SPHERE_R = GLOBE_R.s111; // match the arrow-mesh sphere radius
const M_PER_DEGREE_LAT = 111320;
const MAX_AGE_FRAMES = 180; // ~3 s at 60 fps before a forced respawn

/**
 * One particle system bound to a single S-111 layer. The parent S111Renderer
 * owns the mode toggle; this class holds per-layer state.
 */
export class S111ParticleLayer {
    /**
     * @param {Object} parent - parent S111Renderer (for coord helpers + app)
     * @param {Object} layer - S-111 layer (geoBounds, meta, speed/dir arrays)
     * @param {{particleCount?: number, trailLength?: number, dt?: number}} [options]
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
        // Inherit the parent layer's current timeline step so particles
        // sample the correct velocity field when mode is activated after
        // the user has already scrubbed (initial respawn + first mesh
        // rebuild both read `_step`).
        this._step = Number.isFinite(layer.currentStep) ? layer.currentStep : 0;

        this.particleCount = Math.max(100, options.particleCount || 1500);
        this.maxAge = MAX_AGE_FRAMES;
        this._dlonGrid = (this._bounds.east - this._bounds.west) / Math.max(1, this._nLon - 1);
        this._dlatGrid = (this._bounds.north - this._bounds.south) / Math.max(1, this._nLat - 1);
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
        // Simulated ocean-time advected per frame. Auto-scaled so an 8-step
        // trail at the layer's peak speed spans roughly 15 % of the smaller
        // bounds dimension — otherwise S-111 tiles (~20 km, ~3 m/s peaks)
        // produce streaks that cross the grid every 2–3 frames while slow
        // NCOM regions (~100 km, ~0.5 m/s) look frozen. Clamp to [60, 3600]s.
        const boundsSpanM = Math.min(
            (this._bounds.east - this._bounds.west) *
                M_PER_DEGREE_LAT *
                Math.cos((this._bounds.south + this._bounds.north) * 0.5 * _DEG),
            (this._bounds.north - this._bounds.south) * M_PER_DEGREE_LAT
        );
        const meanSpeedEst = Math.max(0.05, (this._maxSpeed || 1) * 0.5);
        const autoDt = (0.15 * boundsSpanM) / (this.trailLength * meanSpeedEst);
        this.dt = options.dt || Math.max(60, Math.min(3600, autoDt));

        this._positions = null; // lon, lat per particle
        this._ages = null;
        this._trails = null; // ring buffer of past lon, lat per particle (ordered newest→oldest)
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
        this._positions = new Float32Array(N * 2);
        this._ages = new Float32Array(N);
        this._trails = new Float32Array(N * T * 2);

        // Each particle renders as T line segments (current → trail[0],
        // trail[0] → trail[1], …, trail[T-2] → trail[T-1]). That is 2T
        // vertices per particle, xyz per vertex.
        const vPerPart = 2 * T;
        this._verts = new Float32Array(N * vPerPart * 3);
        this._colors = new Float32Array(N * vPerPart * 3);
        this._alphas = new Float32Array(N * vPerPart);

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
        lines.name = 's111-particles-' + this._layer.layerIndex;
        lines.renderOrder = 999;
        lines.visible = false; // parent toggles per-frame based on user intent
        this._app.scene.add(lines);

        this._mesh = lines;
        this._geom = geom;
        this._material = mat;

        // Seed the mesh once so the first animate-loop tick sees a valid
        // geometry (trail ring was filled with the spawn point, so each
        // particle renders as a single 0-length segment at its spawn
        // position — visually negligible until advection starts shifting
        // the ring on the next frame).
        this._rebuildMesh();

        log.info(`S-111 particles layer ${this._layer.layerIndex}: ${N} × ${T}-segment trails`);
    }

    /** Respawn a single particle at a random grid cell (stagger ages). */
    _respawn(i, initial) {
        const { west, east, south, north } = this._bounds;
        // Try a few times to land on a data cell; give up gracefully and
        // seed anywhere so the system tolerates sparse coverage.
        let lon = west + Math.random() * (east - west);
        let lat = south + Math.random() * (north - south);
        for (let tries = 0; tries < 4; tries++) {
            const uv = this._sampleVelocity(lon, lat);
            if (uv) break;
            lon = west + Math.random() * (east - west);
            lat = south + Math.random() * (north - south);
        }
        this._positions[i * 2] = lon;
        this._positions[i * 2 + 1] = lat;
        this._ages[i] = initial ? Math.random() * this.maxAge : 0;
        // Seed trail with the spawn point so the initial frame renders as
        // a single dot-length segment, not a streak from (0, 0).
        const T = this.trailLength;
        const base = i * T * 2;
        for (let t = 0; t < T; t++) {
            this._trails[base + t * 2] = lon;
            this._trails[base + t * 2 + 1] = lat;
        }
    }

    /**
     * Bilinear-sample (u, v) in m/s at (lon, lat). Returns null if any of
     * the 4 corner cells is noData (caller treats this as "respawn").
     */
    _sampleVelocity(lon, lat) {
        const { west, east, south, north } = this._bounds;
        if (lon < west || lon > east || lat < south || lat > north) return null;
        const fx = ((lon - west) / (east - west)) * (this._nLon - 1);
        const fy = ((lat - south) / (north - south)) * (this._nLat - 1);
        const x0 = Math.max(0, Math.floor(fx));
        const y0 = Math.max(0, Math.floor(fy));
        const x1 = Math.min(x0 + 1, this._nLon - 1);
        const y1 = Math.min(y0 + 1, this._nLat - 1);
        const offset = this._step * this._frameSize;

        const sample = (row, col) => {
            const idx = offset + row * this._nLon + col;
            const spd = this._speed[idx];
            // Sub-threshold floor at 0.1 mm/s (1e-4) filters the exact
            // zeros NCOM emits for below-seabed cells without clipping
            // real slow thermohaline flow (≥ 1 mm/s).
            if (spd <= this._noData + 1 || spd < 1e-4) return null;
            // (speed, compass-dir) → (u, v). atan2(u, v) = direction
            // (clockwise from north), so the inverse is u = spd*sin(dir),
            // v = spd*cos(dir). Matches RemoteDataPanel's forward conversion.
            const rad = this._direction[idx] * _DEG;
            return { u: spd * Math.sin(rad), v: spd * Math.cos(rad) };
        };

        const q00 = sample(y0, x0);
        const q10 = sample(y0, x1);
        const q01 = sample(y1, x0);
        const q11 = sample(y1, x1);
        if (!q00 || !q10 || !q01 || !q11) return null;

        const dx = fx - x0;
        const dy = fy - y0;
        const u = (1 - dx) * (1 - dy) * q00.u + dx * (1 - dy) * q10.u + (1 - dx) * dy * q01.u + dx * dy * q11.u;
        const v = (1 - dx) * (1 - dy) * q00.v + dx * (1 - dy) * q10.v + (1 - dx) * dy * q01.v + dx * dy * q11.v;
        return { u, v };
    }

    /** Compute vorticity at a position via centered finite differences. */
    _sampleVorticity(lon, lat) {
        const dlon = this._dlonGrid;
        const dlat = this._dlatGrid;
        const uvE = this._sampleVelocity(lon + dlon, lat);
        const uvW = this._sampleVelocity(lon - dlon, lat);
        const uvN = this._sampleVelocity(lon, lat + dlat);
        const uvS = this._sampleVelocity(lon, lat - dlat);
        if (!uvE || !uvW || !uvN || !uvS) return 0;
        const coslat = Math.max(Math.cos(lat * _DEG), 0.001);
        const dxM = 2 * dlon * M_PER_DEGREE_LAT * coslat;
        const dyM = 2 * dlat * M_PER_DEGREE_LAT;
        return (uvE.v - uvW.v) / dxM - (uvN.u - uvS.u) / dyM;
    }

    /** Update the velocity-field source step. Called by timeline adapter. */
    setStep(step) {
        this._step = step;
    }

    /** Swap particle density. Reinitialises state. */
    setParticleCount(n) {
        const clamped = Math.max(100, Math.min(50000, Math.floor(n)));
        if (clamped === this.particleCount) return;
        // _init seeds the new mesh `visible = false`; capture the old mesh
        // intent so a density/trail drag keeps particles on-screen instead
        // of blanking until the parent re-applies visibility.
        const wasVisible = !!this._mesh?.visible;
        this.particleCount = clamped;
        this._disposeMesh();
        this._init();
        if (this._mesh) this._mesh.visible = wasVisible;
    }

    /** Swap trail length. Reinitialises state. */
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

    /** Parent controls mesh visibility to mirror user + mode intent. */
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
     * Advance particles by one simulation step and rebuild mesh geometry
     * for the CURRENT projection. Expected to be called per-frame from
     * S111Renderer's updatePositions flow while particle mode is active.
     */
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
        const gebcoSample = this._app.sampleGebcoDepthAt;

        // Trail stride: shift ring every N frames for longer trails
        this._trailFrameCount++;
        const shiftRing = this._trailFrameCount >= this._trailStride;
        if (shiftRing) this._trailFrameCount = 0;

        for (let i = 0; i < N; i++) {
            const pi = i * 2;
            const oldLon = pos[pi];
            const oldLat = pos[pi + 1];

            // Shift trail ring: oldest slot drops off, slot 0 opens for
            // the pre-advection position we're about to write into.
            if (shiftRing) {
                const base = i * T * 2;
                for (let t = T - 1; t > 0; t--) {
                    trails[base + t * 2] = trails[base + (t - 1) * 2];
                    trails[base + t * 2 + 1] = trails[base + (t - 1) * 2 + 1];
                }
                trails[base] = oldLon;
                trails[base + 1] = oldLat;
            }

            const uv = this._sampleVelocity(oldLon, oldLat);
            ages[i] += 1;
            if (!uv) {
                this._respawn(i, false);
                continue;
            }
            if (ages[i] > this.maxAge) {
                this._respawn(i, false);
                continue;
            }

            const dLat = (uv.v * dt) / M_PER_DEGREE_LAT;
            const coslat = Math.max(Math.cos(oldLat * _DEG), 0.001);
            const dLon = (uv.u * dt) / (M_PER_DEGREE_LAT * coslat);
            let newLon = oldLon + dLon;
            let newLat = oldLat + dLat;

            // Bathymetric steering: coastal repulsion (surface particles)
            if (doBathySteering && gebcoSample) {
                const sb = gebcoSample(newLon, newLat);
                if (isFinite(sb) && sb > 0 && sb < 150) {
                    const prox = 1 - sb / 150;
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
                            const s = prox * prox * 0.3 * dt;
                            newLon += ((gx / gm) * s) / (M_PER_DEGREE_LAT * coslat);
                            newLat += ((gy / gm) * s) / M_PER_DEGREE_LAT;
                        }
                    }
                }
            }

            newLon = Math.max(west, Math.min(east, newLon));
            newLat = Math.max(south, Math.min(north, newLat));

            // Boundary collision: if new position is on land (noData), bounce
            const uvNew = this._sampleVelocity(newLon, newLat);
            if (!uvNew) {
                ages[i] += 30; // fast-age to prevent bar accumulation at boundaries
                continue;
            }
            pos[pi] = newLon;
            pos[pi + 1] = newLat;
        }

        this._rebuildMesh();
    }

    /** Update geometry attributes from current state. */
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
        // Planar Depth-Glue: 2 m × WORLD_Y_PER_METER × elevationExaggeration
        // tracks the global slider so surface particles sit at the same
        // world-Y as DEM / volumes / S-102 / S-104 at every multiplier.
        // `metersToWorldY` is the raw conversion (no exag) — consumers
        // apply the exag themselves, matching DEM rescaleY and
        // ViewportManager.updateMeshScale.
        const worldYPerM = this._app.WORLD_Y_PER_METER || 0;
        const exag = Number.isFinite(this._app.elevationExaggeration) ? this._app.elevationExaggeration : 1;
        const yLayer = worldYPerM
            ? STACK_OFFSET_M.s111 * worldYPerM * exag
            : (this._app.coastlineRenderer?.planarYOffset ?? LEGACY_PLANAR_Y.coast);

        // Project a (lon, lat) into world coords, writing x/y/z at the given
        // offset inside `verts`. Uses inline math for spherical (avoids the
        // per-cell _sphPos cache inside S111Renderer.visualize since we
        // don't know the cell row/col ahead of time for particle positions).
        const projectInto = (lon, lat, out, off) => {
            if (isSpherical) {
                const latR = lat * _DEG;
                const lonR = lon * _DEG;
                const cLat = Math.cos(latR);
                const sLat = Math.sin(latR);
                const cLon = Math.cos(lonR);
                const sLon = Math.sin(lonR);
                out[off] = S111_SPHERE_R * cLat * sLon;
                out[off + 1] = S111_SPHERE_R * sLat;
                out[off + 2] = S111_SPHERE_R * cLat * cLon;
            } else {
                out[off] = this._parent.lonToSceneX(lon);
                out[off + 1] = yLayer;
                out[off + 2] = this._parent.latToSceneZ(lat);
            }
        };

        for (let i = 0; i < N; i++) {
            const lon = this._positions[i * 2];
            const lat = this._positions[i * 2 + 1];

            // Color from current-cell speed (may be null if the particle
            // is stalled on noData and about to respawn next frame).
            const uv = this._sampleVelocity(lon, lat);
            const spd = uv ? Math.hypot(uv.u, uv.v) : 0;
            const norm = Math.min(spd / (this._parent.gradientNormMax || maxSpeed), 1.0);
            let r, g, b;
            if (this._parent._vorticityColor) {
                const vort = this._sampleVorticity(lon, lat);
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
            const trailBase = i * T * 2;

            // Build T segments: current→trail[0], trail[0]→trail[1], …
            // Alpha fades from 1.0 at the head to 0 at the tail.
            let prevLon = lon;
            let prevLat = lat;
            for (let t = 0; t < T; t++) {
                const tLon = this._trails[trailBase + t * 2];
                const tLat = this._trails[trailBase + t * 2 + 1];
                const seg = partBase + t * 6;
                projectInto(prevLon, prevLat, verts, seg);
                projectInto(tLon, tLat, verts, seg + 3);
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
            }
        }

        this._geom.attributes.position.needsUpdate = true;
        this._geom.attributes.color.needsUpdate = true;
        this._geom.attributes.alpha.needsUpdate = true;
        this._geom.computeBoundingSphere();
    }

    /** Drop the current mesh (used by setParticleCount / setTrailLength / dispose). */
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
