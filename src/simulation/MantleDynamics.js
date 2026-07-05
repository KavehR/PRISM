/**
 * MantleDynamics.js — Iterative buoyancy-driven advection of UU-P07 volume.
 *
 * Cold material sinks, hot material rises — gravity-driven fluid dynamics
 * with incompressible horizontal return flow.  Iterative: the entire field
 * advances in 2 Ma steps, rebuilding vertical velocity from the current
 * anomaly distribution at each step.  The slab moves as a coherent body
 * because all its voxels share similar cold anomalies and are advected
 * together — no per-voxel scattering.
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
const ITER_DT = 2;  // Ma per internal iteration step

export class MantleDynamics {
    constructor() {
        this._originalData = null;
        this._dims = null;
        this._fixedVx = null;   // horizontal velocity (pressure-projected, frozen)
        this._fixedVy = null;
        this._velocityZ = null; // vertical velocity (rebuilt per step)
        this._frameBuffer = null;
        this._tempBuf = null;
        this._active = false;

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
        this._velocityZ = null;
        this._frameBuffer = null;
        this._tempBuf = null;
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

    /** Iterate from src by totalDt Ma in ITER_DT steps, return new state. */
    _iterateTo(src, totalDt) {
        const state = new Float32Array(src);
        const nSteps = Math.max(1, Math.ceil(Math.abs(totalDt) / ITER_DT));
        const dt = totalDt / nSteps;
        for (let i = 0; i < nSteps; i++) {
            this._rebuildVz(state);
            this._advectStep(state, this._tempBuf, dt);
            state.set(this._tempBuf);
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
                this._advectStep(this._cachedState, this._tempBuf, delta);
                this._cachedState.set(this._tempBuf);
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
