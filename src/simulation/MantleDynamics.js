/**
 * MantleDynamics.js — Semi-Lagrangian kinematic advection of UU-P07 volume.
 *
 * Extrapolates mantle convection +/-1 Ma from present by deriving a 3D
 * velocity field from P-wave tomographic anomalies. Incompressibility is
 * enforced via pressure projection (Helmholtz-Hodge decomposition), giving
 * horizontal return flow so material curves as it sinks/rises — slabs roll
 * back, plumes tilt, asthenosphere wraps around rigid bodies.
 *
 * NOT a full convection code — kinematic extrapolation with Stokes velocity
 * estimates, depth-dependent viscosity, and divergence-free projection.
 *
 * References:
 *  Faccenna et al. (2014) Rev. Geophys. — Mediterranean mantle dynamics
 *  Lithgow-Bertelloni & Richards (1998) — density anomalies from tomography
 *  Goes et al. (2017) EPSL — subduction-transition zone interaction
 *  Stegman et al. (2006) — slab rollback velocities
 *  Schellart et al. (2007) — 3D subduction dynamics / toroidal flow
 *
 * @license MIT
 */

// 660 km discontinuity: between UU-P07 depth indices 14 (627.5 km) and 15 (710 km)
const DISC_660_Z = 14.5;

// Jacobi/Gauss-Seidel iterations for pressure solve
const PRESSURE_ITERS = 30;

export class MantleDynamics {
    constructor() {
        /** @type {Float32Array|null} Snapshot of original viewport data */
        this._originalData = null;
        /** @type {{x:number, y:number, z:number}|null} */
        this._dims = null;
        /** @type {Float32Array|null} */
        this._velocityX = null;
        this._velocityY = null;
        this._velocityZ = null;
        /** @type {Float32Array|null} Reusable output buffer */
        this._frameBuffer = null;
        this._active = false;

        // Max displacement in depth-indices per Ma (at full anomaly, peak depth)
        this.maxSinkRate = 3.0;   // cold slabs  (~60 km/Ma at mid-upper-mantle spacing)
        this.maxRiseRate = 2.0;   // hot plumes  (~40 km/Ma)
    }

    get active() { return this._active; }

    /**
     * Initialize from a snapshot of the current viewport texture data.
     * @param {Float32Array} data  — normalized 0-1 volume (viewport subset)
     * @param {{x:number, y:number, z:number}} dims
     */
    init(data, dims) {
        this._originalData = new Float32Array(data);
        this._dims = { x: dims.x, y: dims.y, z: dims.z };
        const N = dims.x * dims.y * dims.z;
        this._velocityX = new Float32Array(N);
        this._velocityY = new Float32Array(N);
        this._velocityZ = new Float32Array(N);
        this._frameBuffer = new Float32Array(N);
        this._buildVelocityField();
        this._active = true;
    }

    /** Release resources. */
    dispose() {
        this._active = false;
        this._originalData = null;
        this._velocityX = null;
        this._velocityY = null;
        this._velocityZ = null;
        this._frameBuffer = null;
        this._dims = null;
    }

    /** @returns {Float32Array|null} The un-advected snapshot. */
    getOriginalData() { return this._originalData; }

    /**
     * Depth-dependent flow-rate factor.
     *  - Lithosphere (z 0-2):  suppressed (rigid plate)
     *  - Upper mantle (z 3-14): full convective vigor
     *  - Lower mantle (z 15+):  reduced by ~5x viscosity jump
     * @param {number} z
     * @returns {number} 0-1
     */
    _depthFactor(z) {
        if (z <= 1) return 0.1 + z * 0.15;
        if (z <= 2) return 0.40;
        if (z <= DISC_660_Z) return 1.0;
        const D = this._dims.z;
        const lmFrac = (z - DISC_660_Z) / (D - 1 - DISC_660_Z);
        return 0.25 * (1.0 - 0.8 * lmFrac);
    }

    /**
     * Build divergence-free 3D velocity field:
     *  1. Vertical velocity from tomographic anomalies
     *  2. Pressure projection (Gauss-Seidel) enforces incompressibility
     *  3. Horizontal return flow emerges naturally
     */
    _buildVelocityField() {
        const { x: W, y: H, z: D } = this._dims;
        const src = this._originalData;
        const vx = this._velocityX;
        const vy = this._velocityY;
        const vz = this._velocityZ;
        const WH = W * H;
        const N  = WH * D;

        // ── Step 1: initial vertical velocity from anomalies ──
        vx.fill(0);
        vy.fill(0);
        for (let z = 0; z < D; z++) {
            const df = this._depthFactor(z);
            const off = z * WH;
            for (let i = 0; i < WH; i++) {
                const anomaly = src[off + i] - 0.5;
                const rate = anomaly < 0 ? this.maxSinkRate : this.maxRiseRate;
                vz[off + i] = -anomaly * 2.0 * rate * df;
            }
        }

        // ── Step 2: divergence of initial field (dvz/dz only) ──
        const div = new Float32Array(N);
        for (let z = 0; z < D; z++) {
            const off = z * WH;
            for (let i = 0; i < WH; i++) {
                const zp = z < D - 1 ? vz[off + WH + i] : vz[off + i];
                const zm = z > 0     ? vz[off - WH + i] : vz[off + i];
                div[off + i] = (zp - zm) * 0.5;
            }
        }

        // ── Step 3: pressure solve  nabla^2 p = div  (Gauss-Seidel) ──
        const p = new Float32Array(N); // starts at 0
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

        // ── Step 4: correct velocity  v = v* - grad(p) ──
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
                    vx[idx]  = -(px - mx) * 0.5;
                    vy[idx]  = -(py - my) * 0.5;
                    vz[idx] -= (pz - mz) * 0.5;
                }
            }
        }
        // div and p are now garbage-collectable
    }

    /**
     * Logarithmic time compression: linear within +/-1 Ma (full
     * resolution for near-present dynamics), sub-linear beyond
     * (prevents trace-backs from exiting the grid at large |t|,
     * which would cause boundary-clamp granularity artifacts).
     *
     * Max effective displacement ~17 depth-indices at +/-100 Ma
     * (~58% of the 29-level grid — significant but no saturation).
     * @param {number} t — raw time in Ma
     * @returns {number} compressed effective time
     */
    _compressTime(t) {
        const abs = Math.abs(t);
        return abs <= 1 ? t : Math.sign(t) * (1 + Math.log(abs));
    }

    /**
     * Compute an advected frame at time t.
     * Semi-Lagrangian: trace back along the 3D velocity field, then
     * trilinear-interpolate the original data.  Time is logarithmically
     * compressed so features maintain their spatial scale at large |t|.
     *
     * @param {number} timeMa — offset from present in Ma (-100 to +100)
     * @returns {Float32Array}
     */
    computeFrame(timeMa) {
        if (!this._active) return null;

        const effectiveT = this._compressTime(timeMa);
        const { x: W, y: H, z: D } = this._dims;
        const src = this._originalData;
        const out = this._frameBuffer;
        const _vx = this._velocityX;
        const _vy = this._velocityY;
        const _vz = this._velocityZ;
        const WH  = W * H;
        const Wm1 = W - 1, Hm1 = H - 1, Dm1 = D - 1;

        for (let z = 0; z < D; z++) {
            for (let y = 0; y < H; y++) {
                for (let x = 0; x < W; x++) {
                    const idx = z * WH + y * W + x;

                    // Trace back along velocity (compressed time)
                    let sx = x - _vx[idx] * effectiveT;
                    let sy = y - _vy[idx] * effectiveT;
                    let sz = z - _vz[idx] * effectiveT;

                    // Clamp to domain
                    if (sx < 0) sx = 0; else if (sx > Wm1) sx = Wm1;
                    if (sy < 0) sy = 0; else if (sy > Hm1) sy = Hm1;
                    if (sz < 0) sz = 0; else if (sz > Dm1) sz = Dm1;

                    // Trilinear interpolation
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

                    out[idx] =
                        itz * (ity * (itx * src[o00 + x0] + tx * src[o00 + x1])
                             +  ty * (itx * src[o10 + x0] + tx * src[o10 + x1]))
                      + tz  * (ity * (itx * src[o01 + x0] + tx * src[o01 + x1])
                             +  ty * (itx * src[o11 + x0] + tx * src[o11 + x1]));
                }
            }
        }
        return out;
    }
}
