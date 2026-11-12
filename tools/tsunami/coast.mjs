/**
 * coast.mjs — From the offshore wave to the coast (C6 World Tsunami Risk,
 * phase 3). A linear solver on a 2′ grid is reliable offshore, not in the
 * shallow cells against the shore: each coastal sea cell reads the wave at a
 * reference point offshore, the nearest sea cell at least `dRef` deep (the
 * deepest within reach on wide shallow shelves), and the shore height comes
 * from it by the amplification of a wave running into shallower water:
 * Green's law to a depth of 1 m (greensLaw), as the Japan Meteorological
 * Agency's warnings from points about 50 m deep (Hayashi, 2010, Earth Planets
 * Space 62:269, doi:10.5047/eps.2009.11.006) and the NEAMTHM18 hazard model's
 * alternative measure ("We fix as customary this reference depth to 1 m":
 * Basili et al., 2021, Front. Earth Sci. 8:616594, doi:10.3389/feart.2020.616594).
 *
 * @license MIT
 */

/**
 * Green's law: a long wave's height grows as the fourth root of the depth's
 * fall, H_shore = H · (h / h_shore)^(1/4).
 * @param {number} height - Wave height at the reference point, m
 * @param {number} depth - Its depth, m (> 0)
 * @param {number} [shoreDepth=1] - The depth the height is carried to, m
 * @returns {number} Height at the shore, m
 */
export function greensLaw(height, depth, shoreDepth = 1) {
    return height * Math.pow(Math.max(depth, shoreDepth) / shoreDepth, 0.25);
}

/** McCowan's limit: a wave stands at most this fraction of the water's depth (McCowan, J., 1894, "On the highest wave of permanent type", Phil. Mag. 38(233), 351–358). */
export const BREAKING_RATIO = 0.78;

/**
 * The height a wave brings to the shore: Green's law to 1 m deep, but no
 * further than the depth where it reaches McCowan's limit (H = 0.78 h), where
 * it breaks and runs ashore as a bore of that height. Small waves keep
 * Green's law (they reach 1 m before the limit); great ones stop growing
 * offshore: Tohoku 2011's 8.3 m at 34 m deep off the Sendai plain gives
 * 10.5 m (surveyed: about 10 m), where Green's law alone gives 20 m.
 * @param {number} height - Wave height at the reference point, m
 * @param {number} depth - Its depth, m
 * @param {number} [shoreDepth=1]
 * @returns {number} Height at the shore, m
 */
export function shoreHeight(height, depth, shoreDepth = 1) {
    if (!(height > 0)) return 0;
    const green = greensLaw(height, depth, shoreDepth);
    // Green's law H(h) = height · (depth / h)^(1/4) meets 0.78 h at h_b
    const hb = Math.pow((height * Math.pow(Math.max(depth, shoreDepth), 0.25)) / BREAKING_RATIO, 0.8);
    return Math.min(green, BREAKING_RATIO * hb);
}

/**
 * Each coastal sea cell's reference point offshore.
 * @param {{nx: number, ny: number}} grid
 * @param {Float32Array} h - Depth per cell (m, ≤ 0: land)
 * @param {Int32Array} coast - Coastal sea cells (run.mjs coastCells)
 * @param {Object} [o]
 * @param {number} [o.dRef=50] - Reference depth, m
 * @param {number} [o.radius=6] - Search radius in cells (6 × 2′ ≈ 22 km)
 * @returns {{ref: Int32Array, refDepth: Float32Array}} Grid index of each one's reference cell, and its depth
 */
export function coastReference(grid, h, coast, { dRef = 50, radius = 6 } = {}) {
    const { nx, ny } = grid;
    const ref = new Int32Array(coast.length);
    const refDepth = new Float32Array(coast.length);
    for (let q = 0; q < coast.length; q++) {
        const c = coast[q];
        const ci = c % nx,
            cj = (c - ci) / nx;
        let best = c,
            bestD2 = Infinity,
            deep = c,
            deepH = h[c];
        for (let dj = -radius; dj <= radius; dj++) {
            const j = cj + dj;
            if (j < 0 || j >= ny) continue;
            for (let di = -radius; di <= radius; di++) {
                const d2 = di * di + dj * dj;
                if (d2 > radius * radius) continue;
                const k = j * nx + ((ci + di + nx) % nx);
                const hk = h[k];
                if (hk >= dRef && d2 < bestD2) [best, bestD2] = [k, d2];
                if (hk > deepH) [deep, deepH] = [k, hk];
            }
        }
        const k = bestD2 < Infinity ? best : deep;
        ref[q] = k;
        refDepth[q] = h[k];
    }
    return { ref, refDepth };
}
