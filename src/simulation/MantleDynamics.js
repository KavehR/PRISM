/**
 * MantleDynamics.js — Buoyancy-driven advection of UU-P07 volume.
 *
 * Cold material sinks, hot material rises — simple gravity-driven
 * fluid dynamics.  Horizontal return flow enforced by pressure
 * projection (incompressibility).  Depth-dependent viscosity
 * (660 km discontinuity).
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

export class MantleDynamics {
    constructor() {
        this._originalData = null;
        this._dims = null;
        this._velocityX = null;
        this._velocityY = null;
        this._velocityZ = null;
        this._frameBuffer = null;
        this._active = false;

        // Paper-based rates (depth-indices per Ma at full anomaly)
        // Slab: ~4 cm/yr = 40 km/Ma, grid ~50 km/level → 0.8
        // Plume: ~2 cm/yr = 20 km/Ma → 0.4
        this.maxSinkRate = 0.8;
        this.maxRiseRate = 0.4;
    }

    get active() { return this._active; }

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

    dispose() {
        this._active = false;
        this._originalData = null;
        this._velocityX = null;
        this._velocityY = null;
        this._velocityZ = null;
        this._frameBuffer = null;
        this._dims = null;
    }

    getOriginalData() { return this._originalData; }

    _depthFactor(z) {
        if (z <= 1) return 0.1 + z * 0.15;
        if (z <= 2) return 0.40;
        if (z <= DISC_660_Z) return 1.0;
        const D = this._dims.z;
        const lmFrac = (z - DISC_660_Z) / (D - 1 - DISC_660_Z);
        return 0.25 * (1.0 - 0.8 * lmFrac);
    }

    _buildVelocityField() {
        const { x: W, y: H, z: D } = this._dims;
        const src = this._originalData;
        const vx = this._velocityX;
        const vy = this._velocityY;
        const vz = this._velocityZ;
        const WH = W * H, N = WH * D;

        // Vertical velocity from anomalies: cold sinks, hot rises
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

        // Pressure projection for incompressible horizontal return flow
        const div = new Float32Array(N);
        for (let z = 0; z < D; z++) {
            const off = z * WH;
            for (let i = 0; i < WH; i++) {
                const zp = z < D - 1 ? vz[off + WH + i] : vz[off + i];
                const zm = z > 0     ? vz[off - WH + i] : vz[off + i];
                div[off + i] = (zp - zm) * 0.5;
            }
        }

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

    /**
     * Advect the original data by timeMa using the fixed velocity field.
     * Simple trace-back + trilinear interpolation.
     */
    computeFrame(timeMa) {
        if (!this._active) return null;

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

                    let sx = x - _vx[idx] * timeMa;
                    let sy = y - _vy[idx] * timeMa;
                    let sz = z - _vz[idx] * timeMa;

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
