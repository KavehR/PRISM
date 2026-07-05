/**
 * MantleDynamics.js — Iterative buoyancy-driven advection of UU-P07 volume.
 *
 * Cold material sinks, hot material rises — gravity-driven fluid dynamics
 * with incompressible horizontal return flow.  Iterative: the entire field
 * advances in 1 Ma steps, rebuilding vertical velocity from the current
 * anomaly distribution at each step.  The slab moves as a coherent body
 * because all its voxels share similar cold anomalies and are advected
 * together — no per-voxel scattering.
 *
 * Forward time: semi-Lagrangian gather (velocity at destination).
 * Backward time: push-based scatter (velocity at source) — correctly
 * undoes forward sinking by evaluating each voxel's own velocity.
 *
 * Live horizontal velocity: pressure projection (div(v)=0) recomputed
 * at each step so cold matter pushes hot mantle aside and follows curved
 * paths along density interfaces — like a carpet sliding underneath,
 * not leaking straight through.  Warm-start Gauss-Seidel (5 iterations
 * after the first 30) keeps this fast.
 *
 * Thermal physics (ragout/butter cycle):
 *  - Diffusion: 3D Laplacian smoothing (κ ≈ 10⁻⁶ m²/s)
 *  - Core heating: bottom boundary nudges toward hot (cold blocks melt)
 *  - Surface cooling: top boundary nudges toward cold (new lithosphere)
 *  - Internal heating: uniform radioactive warming
 * Depth-wise velocity smoothing (viscous coupling) prevents slab
 * pinch-off at the material boundary.
 *
 * Consecutive animation frames use cached state for ~17 ms incremental
 * advancement.  The computeFrame() API is unchanged from the caller's
 * perspective.
 *
 * Rates from literature:
 *  - Slab sinking: ~4 cm/yr = 40 km/Ma (Faccenna et al. 2014)
 *  - Plume rising:  ~2 cm/yr = 20 km/Ma
 *  - At ~50 km grid spacing: 0.8 / 0.4 depth-indices per Ma
 *
 * @license MIT
 */

const DISC_660_Z = 14.5;
const PRESSURE_ITERS = 30;
const PRESSURE_WARM  = 5;   // warm-start iterations (subsequent steps)
const ITER_DT = 1;  // Ma per internal iteration step (CFL ≤ 0.8)

// Thermal physics (ragout/butter cycle)
const THERMAL_ALPHA     = 0.013;  // κ·dt/dx² per Ma (κ ≈ 10⁻⁶ m²/s, dx ≈ 50 km)
const CORE_HEAT_RATE    = 0.02;   // boundary nudge per Ma at z = D-1
const CORE_TARGET       = 0.7;    // normalised core temperature
const CORE_LAYERS       = 3;      // heated boundary thickness (z-indices)
const SURFACE_COOL_RATE = 0.02;   // boundary nudge per Ma at z = 0
const SURFACE_TARGET    = 0.3;    // normalised surface temperature
const SURFACE_LAYERS    = 2;      // cooled boundary thickness (z-indices)
const RADIO_HEAT_RATE   = 0.001;  // uniform radioactive warming per Ma

// Subduction feed — persistent cold source at slab entry
const FEED_COLD_THRESH  = 0.4;   // original data below this → subduction zone
const FEED_LAYERS       = 3;     // top z-layers where feed applies

export class MantleDynamics {
    constructor() {
        this._originalData = null;
        this._dims = null;
        this._fixedVx = null;   // horizontal velocity (pressure-projected, live)
        this._fixedVy = null;
        this._pressureBuffer = null; // persistent pressure for warm-start
        this._velocityZ = null; // vertical velocity (rebuilt per step)
        this._frameBuffer = null;
        this._tempBuf = null;
        this._active = false;
        this._weightsBuffer = null; // for scatter advection

        // Cached iterative state — enables incremental animation frames
        this._cachedState = null;  // Float32Array
        this._cachedTime = null;   // number (Ma)

        // Paper-based rates (depth-indices per Ma at full anomaly)
        this.maxSinkRate = 0.8;  // ~4 cm/yr at ~50 km grid spacing
        this.maxRiseRate = 0.4;  // ~2 cm/yr
    }

    get active() { return this._active; }

    init(data, dims) {
        this._originalData = new Float32Array(data);
        this._dims = { x: dims.x, y: dims.y, z: dims.z };
        const N = dims.x * dims.y * dims.z;
        this._velocityZ = new Float32Array(N);
        this._frameBuffer = new Float32Array(N);
        this._tempBuf = new Float32Array(N);
        this._weightsBuffer = new Float32Array(N);
        this._pressureBuffer = new Float32Array(N);
        this._cachedState = null;
        this._cachedTime = null;

        // Build pressure-projected horizontal velocity once
        const vx = new Float32Array(N);
        const vy = new Float32Array(N);
        this._buildHorizontalVelocity(vx, vy);
        this._fixedVx = vx;
        this._fixedVy = vy;

        this._active = true;
    }

    dispose() {
        this._active = false;
        this._originalData = null;
        this._fixedVx = null;
        this._fixedVy = null;
        this._pressureBuffer = null;
        this._velocityZ = null;
        this._frameBuffer = null;
        this._tempBuf = null;
        this._weightsBuffer = null;
        this._cachedState = null;
        this._cachedTime = null;
        this._dims = null;
    }

    getOriginalData() { return this._originalData; }

    // ── depth factor ───────────────────────────────────────────────────

    _depthFactor(z) {
        if (z <= 1) return 0.1 + z * 0.15;
        if (z <= 2) return 0.40;
        if (z <= DISC_660_Z) return 1.0;
        const D = this._dims.z;
        const lmFrac = (z - DISC_660_Z) / (D - 1 - DISC_660_Z);
        return 0.25 * (1.0 - 0.8 * lmFrac);
    }

    // ── pressure-projected horizontal velocity (once at init) ──────────

    _buildHorizontalVelocity(vx, vy) {
        const { x: W, y: H, z: D } = this._dims;
        const src = this._originalData;
        const vz = this._velocityZ;
        const WH = W * H, N = WH * D;

        // Vertical velocity from anomalies
        vx.fill(0); vy.fill(0);
        for (let z = 0; z < D; z++) {
            const df = this._depthFactor(z);
            const off = z * WH;
            for (let i = 0; i < WH; i++) {
                const anomaly = src[off + i] - 0.5;
                const rate = anomaly < 0 ? this.maxSinkRate : this.maxRiseRate;
                vz[off + i] = -anomaly * 2.0 * rate * df;
            }
        }

        // Divergence of vertical velocity
        const div = new Float32Array(N);
        for (let z = 0; z < D; z++) {
            const off = z * WH;
            for (let i = 0; i < WH; i++) {
                const zp = z < D - 1 ? vz[off + WH + i] : vz[off + i];
                const zm = z > 0     ? vz[off - WH + i] : vz[off + i];
                div[off + i] = (zp - zm) * 0.5;
            }
        }

        // Gauss-Seidel pressure solve
        const p = new Float32Array(N);
        for (let iter = 0; iter < PRESSURE_ITERS; iter++) {
            for (let z = 0; z < D; z++) {
                for (let y = 0; y < H; y++) {
                    for (let x = 0; x < W; x++) {
                        const idx = z * WH + y * W + x;
                        const px = x < W - 1 ? p[idx + 1]  : p[idx];
                        const mx = x > 0     ? p[idx - 1]  : p[idx];
                        const py = y < H - 1 ? p[idx + W]  : p[idx];
                        const my = y > 0     ? p[idx - W]  : p[idx];
                        const pz = z < D - 1 ? p[idx + WH] : p[idx];
                        const mz = z > 0     ? p[idx - WH] : p[idx];
                        p[idx] = (px + mx + py + my + pz + mz - div[idx]) / 6;
                    }
                }
            }
        }

        // Extract horizontal velocity from pressure gradient
        for (let z = 0; z < D; z++) {
            for (let y = 0; y < H; y++) {
                for (let x = 0; x < W; x++) {
                    const idx = z * WH + y * W + x;
                    const px = x < W - 1 ? p[idx + 1]  : p[idx];
                    const mx = x > 0     ? p[idx - 1]  : p[idx];
                    const py = y < H - 1 ? p[idx + W]  : p[idx];
                    const my = y > 0     ? p[idx - W]  : p[idx];
                    vx[idx] = -(px - mx) * 0.5;
                    vy[idx] = -(py - my) * 0.5;
                }
            }
        }
    }

    // ── live horizontal velocity (per-step) ────────────────────────────

    /**
     * Recompute horizontal velocity from the current vertical velocity via
     * pressure projection.  Enforces div(v)=0 at every step so cold matter
     * pushes hot mantle aside (lateral displacement) instead of leaking
     * straight through.  Uses warm-start from the previous pressure field.
     */
    _rebuildHorizontalVelocity(nIters) {
        const { x: W, y: H, z: D } = this._dims;
        const vz = this._velocityZ;
        const vx = this._fixedVx, vy = this._fixedVy;
        const WH = W * H;

        // Divergence of vertical velocity (scratch: _weightsBuffer)
        const div = this._weightsBuffer;
        for (let z = 0; z < D; z++) {
            const off = z * WH;
            for (let i = 0; i < WH; i++) {
                const zp = z < D - 1 ? vz[off + WH + i] : vz[off + i];
                const zm = z > 0     ? vz[off - WH + i] : vz[off + i];
                div[off + i] = (zp - zm) * 0.5;
            }
        }

        // Gauss-Seidel pressure solve (warm-start from _pressureBuffer)
        const p = this._pressureBuffer;
        for (let iter = 0; iter < nIters; iter++) {
            for (let z = 0; z < D; z++) {
                for (let y = 0; y < H; y++) {
                    for (let x = 0; x < W; x++) {
                        const idx = z * WH + y * W + x;
                        const px = x < W - 1 ? p[idx + 1]  : p[idx];
                        const mx = x > 0     ? p[idx - 1]  : p[idx];
                        const py = y < H - 1 ? p[idx + W]  : p[idx];
                        const my = y > 0     ? p[idx - W]  : p[idx];
                        const pz = z < D - 1 ? p[idx + WH] : p[idx];
                        const mz = z > 0     ? p[idx - WH] : p[idx];
                        p[idx] = (px + mx + py + my + pz + mz - div[idx]) / 6;
                    }
                }
            }
        }

        // Extract horizontal velocity from pressure gradient
        for (let z = 0; z < D; z++) {
            for (let y = 0; y < H; y++) {
                for (let x = 0; x < W; x++) {
                    const idx = z * WH + y * W + x;
                    const px = x < W - 1 ? p[idx + 1] : p[idx];
                    const mx = x > 0     ? p[idx - 1] : p[idx];
                    const py = y < H - 1 ? p[idx + W] : p[idx];
                    const my = y > 0     ? p[idx - W] : p[idx];
                    vx[idx] = -(px - mx) * 0.5;
                    vy[idx] = -(py - my) * 0.5;
                }
            }
        }
    }

    // ── per-step primitives ────────────────────────────────────────────

    /** Rebuild vertical velocity from current anomaly distribution. */
    _rebuildVz(data) {
        const { x: W, y: H, z: D } = this._dims;
        const vz = this._velocityZ;
        const WH = W * H;
        for (let z = 0; z < D; z++) {
            const df = this._depthFactor(z);
            const off = z * WH;
            for (let i = 0; i < WH; i++) {
                const anomaly = data[off + i] - 0.5;
                const rate = anomaly < 0 ? this.maxSinkRate : this.maxRiseRate;
                vz[off + i] = -anomaly * 2.0 * rate * df;
            }
        }
        this._smoothVz();
        // Plate convergence: enforce minimum downward velocity at subduction zones.
        // Without this, depthFactor (0.1 at z=0) throttles surface sinking to ~0.03
        // idx/Ma while the slab body at depth sinks at ~0.5 — tearing them apart.
        const orig = this._originalData;
        const minVz = this.maxSinkRate * 0.5;
        for (let z = 0; z < FEED_LAYERS && z < D; z++) {
            const off = z * WH;
            for (let i = 0; i < WH; i++) {
                if (orig[off + i] < FEED_COLD_THRESH && data[off + i] < FEED_COLD_THRESH) {
                    if (vz[off + i] < minVz) vz[off + i] = minVz;
                }
            }
        }
    }

    /**
     * Depth-wise box-filter smoothing of vertical velocity (2 passes).
     * Models mantle viscous coupling — prevents the sharp velocity jump
     * at the slab boundary from causing pinch-off / fragmentation in
     * the semi-Lagrangian gather step.
     */
    _smoothVz() {
        const { x: W, y: H, z: D } = this._dims;
        const vz = this._velocityZ;
        const tmp = this._tempBuf;
        const WH = W * H;
        for (let pass = 0; pass < 2; pass++) {
            for (let y = 0; y < H; y++) {
                for (let x = 0; x < W; x++) {
                    const col = y * W + x;
                    for (let z = 0; z < D; z++) {
                        const idx = z * WH + col;
                        const prev = z > 0     ? vz[idx - WH] : vz[idx];
                        const next = z < D - 1 ? vz[idx + WH] : vz[idx];
                        tmp[idx] = (prev + vz[idx] + next) / 3;
                    }
                }
            }
            // Copy smoothed values back
            for (let i = 0; i < WH * D; i++) vz[i] = tmp[i];
        }
    }

    // ── 3D simplex noise (utility for future use) ─────────────────────

    /** 3D simplex noise → approximately [-1, 1]. */
    _simplex3D(xin, yin, zin) {
        const F3 = 1/3, G3 = 1/6;
        const s = (xin + yin + zin) * F3;
        const i = Math.floor(xin+s), j = Math.floor(yin+s), k = Math.floor(zin+s);
        const t = (i + j + k) * G3;
        const x0 = xin-(i-t), y0 = yin-(j-t), z0 = zin-(k-t);

        let i1,j1,k1,i2,j2,k2;
        if (x0 >= y0) {
            if (y0 >= z0)      { i1=1;j1=0;k1=0;i2=1;j2=1;k2=0; }
            else if (x0 >= z0) { i1=1;j1=0;k1=0;i2=1;j2=0;k2=1; }
            else               { i1=0;j1=0;k1=1;i2=1;j2=0;k2=1; }
        } else {
            if (y0 < z0)       { i1=0;j1=0;k1=1;i2=0;j2=1;k2=1; }
            else if (x0 < z0)  { i1=0;j1=1;k1=0;i2=0;j2=1;k2=1; }
            else               { i1=0;j1=1;k1=0;i2=1;j2=1;k2=0; }
        }

        const x1=x0-i1+G3, y1=y0-j1+G3, z1=z0-k1+G3;
        const x2=x0-i2+2*G3, y2=y0-j2+2*G3, z2=z0-k2+2*G3;
        const x3=x0-1+0.5, y3=y0-1+0.5, z3=z0-1+0.5;

        const _g = (hx,hy,hz, dx,dy,dz) => {
            let h = ((hx*374761393 + hy*668265263 + hz*1440670219)|0);
            h = ((h ^ (h>>>13)) * 1274126177) | 0;
            h &= 11;
            const u = h < 8 ? dx : dy;
            const v = h < 4 ? dy : (h===12||h===14 ? dx : dz);
            return ((h&1) ? -u : u) + ((h&2) ? -v : v);
        };

        let n = 0, t0, t1, t2, t3;
        t0 = 0.6 - x0*x0 - y0*y0 - z0*z0;
        if (t0>0) { t0*=t0; n += t0*t0 * _g(i,j,k, x0,y0,z0); }
        t1 = 0.6 - x1*x1 - y1*y1 - z1*z1;
        if (t1>0) { t1*=t1; n += t1*t1 * _g(i+i1,j+j1,k+k1, x1,y1,z1); }
        t2 = 0.6 - x2*x2 - y2*y2 - z2*z2;
        if (t2>0) { t2*=t2; n += t2*t2 * _g(i+i2,j+j2,k+k2, x2,y2,z2); }
        t3 = 0.6 - x3*x3 - y3*y3 - z3*z3;
        if (t3>0) { t3*=t3; n += t3*t3 * _g(i+1,j+1,k+1, x3,y3,z3); }
        return 32 * n;
    }

    /** Continuous cold source at subduction zones — river cascade feed.
     *  Where the original data is cold at the surface, reset to original value
     *  each step.  Cold material sinks via buoyancy, source replenishes → cascade. */
    _applySubductionFeed(state) {
        const WH = this._dims.x * this._dims.y;
        const orig = this._originalData;
        for (let z = 0; z < FEED_LAYERS && z < this._dims.z; z++) {
            const off = z * WH;
            for (let i = 0; i < WH; i++) {
                if (orig[off + i] < FEED_COLD_THRESH) {
                    state[off + i] = orig[off + i];
                }
            }
        }
    }

    // ── thermal physics (ragout/butter cycle) ─────────────────────────

    /** 3D Laplacian smoothing — heat spreads toward neighbors each step. */
    _applyThermalDiffusion(state, dt) {
        const { x: W, y: H, z: D } = this._dims;
        const WH = W * H, a = THERMAL_ALPHA * dt;
        const s = this._tempBuf;
        s.set(state);
        for (let z = 0; z < D; z++) {
            const off = z * WH;
            for (let y = 0; y < H; y++) {
                for (let x = 0; x < W; x++) {
                    const i = off + y * W + x, c = s[i];
                    state[i] = c + a * (
                        (x < W-1 ? s[i+1] : c) + (x > 0 ? s[i-1] : c) +
                        (y < H-1 ? s[i+W] : c) + (y > 0 ? s[i-W] : c) +
                        (z < D-1 ? s[i+WH] : c) + (z > 0 ? s[i-WH] : c) - 6*c);
                }
            }
        }
    }

    /** Core heating — voxels near z=D-1 nudge toward hot (cold blocks melt). */
    _applyCoreHeating(state, dt) {
        const { z: D } = this._dims, WH = this._dims.x * this._dims.y;
        for (let dz = 0; dz < CORE_LAYERS; dz++) {
            const z = D - 1 - dz;
            if (z < 0) break;
            const str = CORE_HEAT_RATE * dt * (1 - dz / CORE_LAYERS);
            const off = z * WH;
            for (let i = 0; i < WH; i++) state[off+i] += (CORE_TARGET - state[off+i]) * str;
        }
    }

    /** Surface cooling — voxels near z=0 nudge toward cold (new lithosphere). */
    _applySurfaceCooling(state, dt) {
        const WH = this._dims.x * this._dims.y;
        for (let z = 0; z < SURFACE_LAYERS && z < this._dims.z; z++) {
            const str = SURFACE_COOL_RATE * dt * (1 - z / SURFACE_LAYERS);
            const off = z * WH;
            for (let i = 0; i < WH; i++) state[off+i] += (SURFACE_TARGET - state[off+i]) * str;
        }
    }

    /** Radioactive internal heating — tiny uniform nudge toward hot. */
    _applyInternalHeating(state, dt) {
        const N = this._dims.x * this._dims.y * this._dims.z;
        const r = RADIO_HEAT_RATE * dt;
        for (let i = 0; i < N; i++) {
            const v = state[i] + r;
            state[i] = v > 1 ? 1 : v;
        }
    }

    /** Advect src → dst by dt Ma. */
    _advectStep(src, dst, dt) {
        const { x: W, y: H, z: D } = this._dims;
        const vx = this._fixedVx, vy = this._fixedVy, vz = this._velocityZ;
        const WH = W * H;
        const Wm1 = W - 1, Hm1 = H - 1, Dm1 = D - 1;

        for (let z = 0; z < D; z++) {
            for (let y = 0; y < H; y++) {
                for (let x = 0; x < W; x++) {
                    const idx = z * WH + y * W + x;
                    let sx = x - vx[idx] * dt;
                    let sy = y - vy[idx] * dt;
                    let sz = z - vz[idx] * dt;

                    if (sx < 0) sx = 0; else if (sx > Wm1) sx = Wm1;
                    if (sy < 0) sy = 0; else if (sy > Hm1) sy = Hm1;
                    if (sz < 0) sz = 0; else if (sz > Dm1) sz = Dm1;

                    const x0 = sx | 0, y0 = sy | 0, z0 = sz | 0;
                    const x1 = x0 < Wm1 ? x0 + 1 : Wm1;
                    const y1 = y0 < Hm1 ? y0 + 1 : Hm1;
                    const z1 = z0 < Dm1 ? z0 + 1 : Dm1;
                    const tx = sx - x0, ty = sy - y0, tz = sz - z0;
                    const itx = 1 - tx, ity = 1 - ty, itz = 1 - tz;

                    const o00 = z0 * WH + y0 * W;
                    const o10 = z0 * WH + y1 * W;
                    const o01 = z1 * WH + y0 * W;
                    const o11 = z1 * WH + y1 * W;

                    dst[idx] =
                        itz * (ity * (itx * src[o00 + x0] + tx * src[o00 + x1])
                             +  ty * (itx * src[o10 + x0] + tx * src[o10 + x1]))
                      + tz  * (ity * (itx * src[o01 + x0] + tx * src[o01 + x1])
                             +  ty * (itx * src[o11 + x0] + tx * src[o11 + x1]));
                }
            }
        }
    }

    /**
     * Push-based (scatter) advection for backward time.
     *
     * Semi-Lagrangian gather evaluates velocity at the DESTINATION — fine for
     * forward time, but for backward it makes the slab sink instead of rise
     * because the hot region above the slab never "sees" the cold below.
     *
     * Scatter evaluates velocity at the SOURCE: each voxel pushes its value
     * to dest = source − v × dt, which undoes the forward motion and
     * translates the slab upward as a coherent body.
     */
    _advectStepScatter(src, dst, dt) {
        const { x: W, y: H, z: D } = this._dims;
        const vx = this._fixedVx, vy = this._fixedVy, vz = this._velocityZ;
        const WH = W * H, N = WH * D;
        const wt = this._weightsBuffer;
        const Wm1 = W - 1, Hm1 = H - 1, Dm1 = D - 1;

        dst.fill(0);
        wt.fill(0);

        for (let z = 0; z < D; z++) {
            for (let y = 0; y < H; y++) {
                for (let x = 0; x < W; x++) {
                    const idx = z * WH + y * W + x;
                    const val = src[idx];

                    // Reverse displacement: undo forward v*dt
                    let dx = x - vx[idx] * dt;
                    let dy = y - vy[idx] * dt;
                    let dz = z - vz[idx] * dt;

                    if (dx < 0) dx = 0; else if (dx > Wm1) dx = Wm1;
                    if (dy < 0) dy = 0; else if (dy > Hm1) dy = Hm1;
                    if (dz < 0) dz = 0; else if (dz > Dm1) dz = Dm1;

                    const x0 = dx | 0, y0 = dy | 0, z0 = dz | 0;
                    const x1 = x0 < Wm1 ? x0 + 1 : Wm1;
                    const y1 = y0 < Hm1 ? y0 + 1 : Hm1;
                    const z1 = z0 < Dm1 ? z0 + 1 : Dm1;
                    const fx = dx - x0, fy = dy - y0, fz = dz - z0;
                    const ifx = 1 - fx, ify = 1 - fy, ifz = 1 - fz;

                    const w000 = ifx * ify * ifz, w100 = fx * ify * ifz;
                    const w010 = ifx * fy  * ifz, w110 = fx * fy  * ifz;
                    const w001 = ifx * ify * fz,  w101 = fx * ify * fz;
                    const w011 = ifx * fy  * fz,  w111 = fx * fy  * fz;

                    let j;
                    j = z0*WH + y0*W + x0; dst[j] += val*w000; wt[j] += w000;
                    j = z0*WH + y0*W + x1; dst[j] += val*w100; wt[j] += w100;
                    j = z0*WH + y1*W + x0; dst[j] += val*w010; wt[j] += w010;
                    j = z0*WH + y1*W + x1; dst[j] += val*w110; wt[j] += w110;
                    j = z1*WH + y0*W + x0; dst[j] += val*w001; wt[j] += w001;
                    j = z1*WH + y0*W + x1; dst[j] += val*w101; wt[j] += w101;
                    j = z1*WH + y1*W + x0; dst[j] += val*w011; wt[j] += w011;
                    j = z1*WH + y1*W + x1; dst[j] += val*w111; wt[j] += w111;
                }
            }
        }

        // Normalize; un-reached voxels keep source value
        for (let i = 0; i < N; i++) {
            dst[i] = wt[i] > 1e-6 ? dst[i] / wt[i] : src[i];
        }
    }

    /** Iterate from src by totalDt Ma in ITER_DT steps, return new state. */
    _iterateTo(src, totalDt) {
        const state = new Float32Array(src);
        const nSteps = Math.max(1, Math.ceil(Math.abs(totalDt) / ITER_DT));
        const stepDt = Math.abs(totalDt) / nSteps;   // always positive
        const backward = totalDt < 0;
        this._pressureBuffer.fill(0);  // cold start for new trajectory
        for (let i = 0; i < nSteps; i++) {
            this._rebuildVz(state);
            this._rebuildHorizontalVelocity(i === 0 ? PRESSURE_ITERS : PRESSURE_WARM);
            if (backward) {
                this._advectStepScatter(state, this._tempBuf, stepDt);
            } else {
                this._advectStep(state, this._tempBuf, stepDt);
            }
            state.set(this._tempBuf);
            this._applyThermalDiffusion(state, stepDt);
            this._applyCoreHeating(state, stepDt);
            this._applySurfaceCooling(state, stepDt);
            this._applyInternalHeating(state, stepDt);
            this._applySubductionFeed(state);
        }
        return state;
    }

    // ── public API ─────────────────────────────────────────────────────

    /**
     * Return the iteratively advected state at timeMa.
     *
     * Animation frames arrive with incrementally advancing time —
     * these are handled as one cheap step from the cached state (~17 ms).
     * Slider jumps or direction changes recompute from t=0.
     *
     * @param {number} timeMa — offset from present (-100 to +100)
     * @returns {Float32Array}
     */
    computeFrame(timeMa) {
        if (!this._active) return null;
        timeMa = Math.max(-50, Math.min(15, timeMa));

        // At present: return original data, clear cache
        if (Math.abs(timeMa) < 0.01) {
            this._cachedState = null;
            this._cachedTime = null;
            this._frameBuffer.set(this._originalData);
            return this._frameBuffer;
        }

        // ── Incremental: advance one step from cached state ──
        if (this._cachedState && this._cachedTime !== null) {
            const delta = timeMa - this._cachedTime;
            const sameDirection = (Math.sign(timeMa) === Math.sign(this._cachedTime))
                               || Math.abs(this._cachedTime) < 0.01;
            const advancing = Math.abs(timeMa) >= Math.abs(this._cachedTime);

            if (sameDirection && advancing && Math.abs(delta) < ITER_DT * 3) {
                this._rebuildVz(this._cachedState);
                this._rebuildHorizontalVelocity(PRESSURE_WARM);
                if (timeMa < 0) {
                    this._advectStepScatter(this._cachedState, this._tempBuf, Math.abs(delta));
                } else {
                    this._advectStep(this._cachedState, this._tempBuf, delta);
                }
                this._cachedState.set(this._tempBuf);
                const tDt = Math.abs(delta);
                this._applyThermalDiffusion(this._cachedState, tDt);
                this._applyCoreHeating(this._cachedState, tDt);
                this._applySurfaceCooling(this._cachedState, tDt);
                this._applyInternalHeating(this._cachedState, tDt);
                this._applySubductionFeed(this._cachedState);
                this._cachedTime = timeMa;
                this._frameBuffer.set(this._cachedState);
                return this._frameBuffer;
            }
        }

        // ── Full recompute from t=0 ──
        this._cachedState = this._iterateTo(this._originalData, timeMa);
        this._cachedTime = timeMa;
        this._frameBuffer.set(this._cachedState);
        return this._frameBuffer;
    }
}
