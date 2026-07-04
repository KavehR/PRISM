/**
 * MantleDynamics.js — Semi-Lagrangian kinematic advection of UU-P07 volume.
 *
 * Extrapolates mantle convection +/-1 Ma from present by deriving a vertical
 * velocity field from P-wave tomographic anomalies:
 *   Cold (fast Vp) -> sinking slabs (2-8 cm/yr)
 *   Hot  (slow Vp) -> rising plumes (1-5 cm/yr)
 *
 * NOT a full convection code -- kinematic extrapolation using Stokes velocity
 * estimates with depth-dependent viscosity (upper/lower mantle jump at 660 km).
 *
 * References:
 *  Faccenna et al. (2014) Rev. Geophys. -- Mediterranean mantle dynamics
 *  Lithgow-Bertelloni & Richards (1998) -- density anomalies from tomography
 *  Goes et al. (2017) EPSL -- subduction-transition zone interaction
 *  Stegman et al. (2006) -- slab rollback velocities
 *  Dziewonski & Anderson (1981) -- PREM
 *
 * @license MIT
 */

// 660 km discontinuity: between UU-P07 depth indices 14 (627.5 km) and 15 (710 km)
const DISC_660_Z = 14.5;

export class MantleDynamics {
    constructor() {
        /** @type {Float32Array|null} Snapshot of original viewport data */
        this._originalData = null;
        /** @type {{x:number, y:number, z:number}|null} */
        this._dims = null;
        /** @type {Float32Array|null} Vertical velocity per voxel (depth-indices / Ma) */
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
        this._velocityZ = new Float32Array(N);
        this._frameBuffer = new Float32Array(N);
        this._buildVelocityField();
        this._active = true;
    }

    /** Release resources. */
    dispose() {
        this._active = false;
        this._originalData = null;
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
     *  - Lower mantle (z 15+):  reduced by ~5x viscosity jump,
     *    tapering further towards the core-mantle boundary
     * @param {number} z — depth index (0 = shallowest)
     * @returns {number} 0-1 scale factor
     */
    _depthFactor(z) {
        // Lithosphere
        if (z <= 1) return 0.1 + z * 0.15;     // 0.10, 0.25
        if (z <= 2) return 0.40;

        // Upper mantle — full rate
        if (z <= DISC_660_Z) return 1.0;

        // Lower mantle — viscosity-reduced, tapering to bottom
        const D = this._dims.z;
        const lmFrac = (z - DISC_660_Z) / (D - 1 - DISC_660_Z); // 0..1
        return 0.25 * (1.0 - 0.8 * lmFrac);   // 0.25 -> 0.05
    }

    /** Build vertical velocity field from tomographic anomalies. */
    _buildVelocityField() {
        const { x: W, y: H, z: D } = this._dims;
        const src = this._originalData;
        const vz = this._velocityZ;
        const WH = W * H;

        for (let z = 0; z < D; z++) {
            const df = this._depthFactor(z);
            const off = z * WH;
            for (let i = 0; i < WH; i++) {
                const anomaly = src[off + i] - 0.5;
                // Cold (anomaly < 0) -> sinking (+z)
                // Hot  (anomaly > 0) -> rising  (-z)
                const rate = anomaly < 0 ? this.maxSinkRate : this.maxRiseRate;
                vz[off + i] = -anomaly * 2.0 * rate * df;
            }
        }
    }

    /**
     * Compute an advected frame at time t.
     * Semi-Lagrangian: for each output voxel, trace back along velocity
     * to find the source position in the original data, then linearly
     * interpolate in the depth axis.
     *
     * @param {number} timeMa — offset from present in Ma (-1 to +1)
     * @returns {Float32Array}
     */
    computeFrame(timeMa) {
        if (!this._active) return null;

        const { x: W, y: H, z: D } = this._dims;
        const src = this._originalData;
        const out = this._frameBuffer;
        const vz  = this._velocityZ;
        const WH  = W * H;
        const Dm1 = D - 1;

        for (let z = 0; z < D; z++) {
            const off = z * WH;
            for (let i = 0; i < WH; i++) {
                const idx = off + i;

                // Trace back: where did this voxel's material come from?
                const srcZ = z - vz[idx] * timeMa;

                // Linear interpolation in z, clamped at boundaries
                if (srcZ <= 0) {
                    out[idx] = src[i];             // z = 0 slice
                } else if (srcZ >= Dm1) {
                    out[idx] = src[Dm1 * WH + i];  // z = D-1 slice
                } else {
                    const z0 = srcZ | 0;           // fast floor
                    const t  = srcZ - z0;
                    out[idx] = src[z0 * WH + i] * (1 - t)
                             + src[(z0 + 1) * WH + i] * t;
                }
            }
        }
        return out;
    }
}
