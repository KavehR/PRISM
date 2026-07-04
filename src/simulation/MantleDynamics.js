/**
 * MantleDynamics.js — Iterative semi-Lagrangian advection of UU-P07 volume.
 *
 * Extrapolates mantle convection +/-100 Ma from present.  At each time step
 * the vertical velocity is recomputed from the CURRENT anomaly distribution
 * (self-regulating): when a cold slab sinks out of a region, the velocity
 * there drops — the slab maintains its shape instead of smearing into grid
 * boundaries.  Horizontal return flow (pressure projection) is computed once
 * from the present-day field and held fixed through iterations.
 *
 * Key frames are pre-computed at init (~1-2 s) and stored for instant
 * playback.  computeFrame() is a simple lookup.
 *
 * References:
 *  Faccenna et al. (2014) Rev. Geophys. — Mediterranean mantle dynamics
 *  Lithgow-Bertelloni & Richards (1998) — density anomalies from tomography
 *  Schellart et al. (2007) — 3D subduction dynamics / toroidal flow
 *
 * @license MIT
 */

const DISC_660_Z = 14.5;
const PRESSURE_ITERS = 30;

// Iteration parameters
const COMPUTE_DT = 2;   // Ma per iteration step
const SAVE_EVERY = 5;   // Ma between stored key frames
const MAX_TIME   = 100; // Ma in each direction

export class MantleDynamics {
    constructor() {
        this._originalData = null;
        this._dims = null;
        this._fixedVx = null;   // horizontal velocity (pressure-projected, fixed)
        this._fixedVy = null;
        this._velocityZ = null; // vertical velocity (rebuilt per iteration step)
        this._frameBuffer = null;
        /** @type {Map<number, Float32Array>|null} */
        this._keyFrames = null;
        this._active = false;

        this.maxSinkRate = 3.0;
        this.maxRiseRate = 2.0;
    }

    get active() { return this._active; }

    /**
     * Initialize: build velocity field, pre-compute key frames.
     * Takes ~1-2 s on a typical 100x100x29 grid.
     */
    init(data, dims) {
        this._originalData = new Float32Array(data);
        this._dims = { x: dims.x, y: dims.y, z: dims.z };
        const N = dims.x * dims.y * dims.z;

        // Temporary arrays for full velocity build (pressure projection)
        this._velocityX = new Float32Array(N);
        this._velocityY = new Float32Array(N);
        this._velocityZ = new Float32Array(N);
        this._frameBuffer = new Float32Array(N);

        this._buildInitialVelocityField();

        // Save fixed horizontal velocity from pressure projection
        this._fixedVx = new Float32Array(this._velocityX);
        this._fixedVy = new Float32Array(this._velocityY);
        this._velocityX = null;
        this._velocityY = null;
        // _velocityZ kept for iterative vertical rebuilds

        this._keyFrames = new Map();
        this._precomputeKeyFrames();
        this._active = true;
    }

    dispose() {
        this._active = false;
        this._keyFrames?.clear();
        this._keyFrames = null;
        this._originalData = null;
        this._fixedVx = null;
        this._fixedVy = null;
        this._velocityZ = null;
        this._frameBuffer = null;
        this._dims = null;
    }

    getOriginalData() { return this._originalData; }

    // ── depth-dependent flow factor ────────────────────────────────────

    _depthFactor(z) {
        if (z <= 1) return 0.1 + z * 0.15;
        if (z <= 2) return 0.40;
        if (z <= DISC_660_Z) return 1.0;
        const D = this._dims.z;
        const lmFrac = (z - DISC_660_Z) / (D - 1 - DISC_660_Z);
        return 0.25 * (1.0 - 0.8 * lmFrac);
    }

    // ── initial velocity field with pressure projection ────────────────

    _buildInitialVelocityField() {
        const { x: W, y: H, z: D } = this._dims;
        const src = this._originalData;
        const vx = this._velocityX;
        const vy = this._velocityY;
        const vz = this._velocityZ;
        const WH = W * H;
        const N  = WH * D;

        // Step 1: vertical velocity from anomalies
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

        // Step 2: divergence (dvz/dz only)
        const div = new Float32Array(N);
        for (let z = 0; z < D; z++) {
            const off = z * WH;
            for (let i = 0; i < WH; i++) {
                const zp = z < D - 1 ? vz[off + WH + i] : vz[off + i];
                const zm = z > 0     ? vz[off - WH + i] : vz[off + i];
                div[off + i] = (zp - zm) * 0.5;
            }
        }

        // Step 3: Gauss-Seidel pressure solve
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

        // Step 4: correct velocity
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
    }

    // ── iterative key-frame pre-computation ────────────────────────────

    /**
     * Rebuild vertical velocity from a data frame's anomalies.
     * Horizontal velocity stays fixed (from initial pressure projection).
     */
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
    }

    /**
     * Advect `src` by dt Ma using fixedVx/Vy + current _velocityZ,
     * writing the result into `dst`.
     */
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

    _precomputeKeyFrames() {
        const N = this._dims.x * this._dims.y * this._dims.z;
        const bufA = new Float32Array(N);
        const bufB = new Float32Array(N);

        this._keyFrames.set(0, new Float32Array(this._originalData));

        // Forward (future): positive time steps
        bufA.set(this._originalData);
        for (let t = COMPUTE_DT; t <= MAX_TIME; t += COMPUTE_DT) {
            this._rebuildVz(bufA);
            this._advectStep(bufA, bufB, COMPUTE_DT);
            bufA.set(bufB);
            if (t % SAVE_EVERY === 0) {
                this._keyFrames.set(t, new Float32Array(bufA));
            }
        }

        // Backward (past): negative time steps
        bufA.set(this._originalData);
        for (let t = -COMPUTE_DT; t >= -MAX_TIME; t -= COMPUTE_DT) {
            this._rebuildVz(bufA);
            this._advectStep(bufA, bufB, -COMPUTE_DT);
            bufA.set(bufB);
            if ((-t) % SAVE_EVERY === 0) {
                this._keyFrames.set(t, new Float32Array(bufA));
            }
        }
        // bufA and bufB are now garbage-collectable
    }

    // ── playback ───────────────────────────────────────────────────────

    /**
     * Return the pre-computed key frame nearest to timeMa.
     * @param {number} timeMa — offset from present (-100 to +100)
     * @returns {Float32Array}
     */
    computeFrame(timeMa) {
        if (!this._active || !this._keyFrames) return null;

        // Snap to nearest stored key frame
        const snapped = Math.round(timeMa / SAVE_EVERY) * SAVE_EVERY;
        const clamped = Math.max(-MAX_TIME, Math.min(MAX_TIME, snapped));

        const frame = this._keyFrames.get(clamped);
        if (frame) {
            this._frameBuffer.set(frame);
            return this._frameBuffer;
        }
        // Fallback
        this._frameBuffer.set(this._originalData);
        return this._frameBuffer;
    }
}
