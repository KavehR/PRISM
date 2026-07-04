/**
 * MantleDynamics.js — Iterative semi-Lagrangian advection of UU-P07 volume.
 *
 * Each animation frame, the vertical velocity is recomputed from the
 * CURRENT anomaly state (self-regulating): when a cold slab sinks away,
 * velocity at the vacated position drops — the slab keeps its shape
 * instead of smearing into grid boundaries.  Horizontal return flow
 * (pressure projection) is computed once from the present-day field.
 *
 * The animation loop owns a running `state` buffer that evolves via
 * advanceState().  Slider jumps use computeStateTo() which iterates
 * from t=0 in small steps.
 *
 * @license MIT
 */

const DISC_660_Z = 14.5;
const PRESSURE_ITERS = 30;
const ITER_DT = 2; // Ma per iteration step (small enough to stay in-grid)

export class MantleDynamics {
    constructor() {
        this._originalData = null;
        this._dims = null;
        this._fixedVx = null;  // horizontal velocity (pressure-projected, frozen)
        this._fixedVy = null;
        this._velocityZ = null; // vertical velocity (rebuilt each step)
        this._tempBuf = null;   // scratch buffer for advection output
        this._active = false;

        // Rates tuned for +/-100 Ma iterative advection.
        // Real slabs: 2-8 cm/yr = 0.2-0.8 cells/Ma at ~100km grid spacing.
        this.maxSinkRate = 0.15;
        this.maxRiseRate = 0.10;
    }

    get active() { return this._active; }

    /**
     * Initialize: build pressure-projected horizontal velocity (once).
     * Fast — no pre-computation of key frames.
     */
    init(data, dims) {
        this._originalData = new Float32Array(data);
        this._dims = { x: dims.x, y: dims.y, z: dims.z };
        const N = dims.x * dims.y * dims.z;
        const vx = new Float32Array(N);
        const vy = new Float32Array(N);
        this._velocityZ = new Float32Array(N);
        this._tempBuf = new Float32Array(N);

        this._buildPressureProjectedField(vx, vy);
        this._fixedVx = vx;
        this._fixedVy = vy;
        this._active = true;
    }

    dispose() {
        this._active = false;
        this._originalData = null;
        this._fixedVx = null;
        this._fixedVy = null;
        this._velocityZ = null;
        this._tempBuf = null;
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

    // ── initial horizontal velocity via pressure projection ────────────

    _buildPressureProjectedField(vx, vy) {
        const { x: W, y: H, z: D } = this._dims;
        const src = this._originalData;
        const vz = this._velocityZ;
        const WH = W * H;
        const N  = WH * D;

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

        // Divergence (dvz/dz)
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

        // Correct velocity -> sets vx, vy; adjusts vz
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
                    // vz correction not stored — vz is rebuilt each step anyway
                }
            }
        }
    }

    // ── per-step velocity rebuild + advection ──────────────────────────

    /** Rebuild vertical velocity from a data frame's anomalies. */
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

    /** Advect src -> dst by dt Ma using fixedVx/Vy + current _velocityZ. */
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

    // ── public API ─────────────────────────────────────────────────────

    /**
     * Advance `state` in-place by dtMa (positive = future, negative = past).
     * Called once per animation frame for smooth, flicker-free evolution.
     * @param {Float32Array} state — mutable running state
     * @param {number} dtMa — time increment this frame
     */
    advanceState(state, dtMa) {
        if (!this._active || Math.abs(dtMa) < 1e-6) return;
        this._rebuildVz(state);
        this._advectStep(state, this._tempBuf, dtMa);
        state.set(this._tempBuf);
    }

    /**
     * Compute the state at timeMa by iterating from t=0 in ITER_DT steps.
     * Used for slider jumps (non-animated). Returns a NEW buffer.
     * @param {number} timeMa
     * @returns {Float32Array}
     */
    computeStateTo(timeMa) {
        if (!this._active) return null;
        const N = this._dims.x * this._dims.y * this._dims.z;
        const state = new Float32Array(this._originalData);

        if (Math.abs(timeMa) < 0.01) return state;

        const sign = Math.sign(timeMa);
        const nSteps = Math.ceil(Math.abs(timeMa) / ITER_DT);
        const dt = timeMa / nSteps; // signed, magnitude <= ITER_DT

        for (let i = 0; i < nSteps; i++) {
            this._rebuildVz(state);
            this._advectStep(state, this._tempBuf, dt);
            state.set(this._tempBuf);
        }
        return state;
    }
}
