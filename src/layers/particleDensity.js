/**
 * particleDensity.js - A particle run's accumulation map (particleMetadata.density; Kaveh 2026-12-03, his choice
 * "Density map building up": empty at the start, the zones where the litter gathers growing on the coasts and at
 * sea as the timeline plays): where the particles are at a time, as mass per km² on a longitude / latitude grid
 * (row 0 north), each particle's mass spread by a Gaussian; afloat particles count where they are, beached (dead)
 * ones where they died. Its colours: a log scale over three decades. Shared with tools/litter/run.mjs, which sets
 * the scale from the run's end.
 *
 * @license MIT
 */
const KM_PER_DEG = 111.195; // 6,371 km × π / 180
const DECADES = 3; // the colour scale's span under its top

/**
 * @param {{west: number, east: number, south: number, north: number}} box
 * @param {number} cellDeg
 * @returns {{box: Object, cellDeg: number, nLon: number, nLat: number, area: Float32Array}} area: a cell's km², by row
 */
export function densityGrid(box, cellDeg) {
    const nLon = Math.max(1, Math.round((box.east - box.west) / cellDeg));
    const nLat = Math.max(1, Math.round((box.north - box.south) / cellDeg));
    const area = new Float32Array(nLat);
    for (let j = 0; j < nLat; j++) {
        const lat = box.north - (j + 0.5) * cellDeg;
        area[j] = (cellDeg * KM_PER_DEG) ** 2 * Math.cos((lat * Math.PI) / 180);
    }
    return { box: { ...box }, cellDeg, nLon, nLat, area };
}

/**
 * Particle p's place at time t into out [lon, lat]: between its records while afloat, where it died once dead.
 * @returns {boolean} Whether it is there (released, not gone)
 */
export function particleAt(run, p, t, out) {
    const s = (t - run.start[p]) / run.stepMs;
    if (!(s >= 0) || run.last[p] < 0) return false;
    const died = run.death[p];
    if (died < 0 && s > run.last[p] + 1e-6) return false;
    const head = Math.min(s, died >= 0 ? died : run.last[p]);
    const k0 = Math.floor(head);
    const k1 = Math.min(k0 + 1, run.last[p]);
    const f = head - k0;
    const i0 = p * run.steps + k0;
    const i1 = p * run.steps + k1;
    out[0] = run.lon[i0] + (run.lon[i1] - run.lon[i0]) * f;
    out[1] = run.lat[i0] + (run.lat[i1] - run.lat[i0]) * f;
    return Number.isFinite(out[0]) && Number.isFinite(out[1]);
}

/**
 * The mass per km² at time t on the grid.
 * @param {Object} grid - densityGrid
 * @param {Object} run - TrajectoryLoader's run
 * @param {number} t - epoch ms
 * @param {Uint8Array|null} shown - The particles counted (null: all)
 * @param {number} kgPerParticle
 * @param {number} sigmaKm - The Gaussian spreading each particle
 * @param {Float32Array} [out]
 * @returns {Float32Array} kg per km², [row × nLon + column]
 */
export function accumulate(grid, run, t, shown, kgPerParticle, sigmaKm, out) {
    const { box, cellDeg, nLon, nLat } = grid;
    const values = out ?? new Float32Array(nLon * nLat);
    values.fill(0);
    const at = [0, 0];
    for (let p = 0; p < run.count; p++) {
        if (shown && !shown[p]) continue;
        if (!particleAt(run, p, t, at)) continue;
        const i = Math.floor((at[0] - box.west) / cellDeg);
        const j = Math.floor((box.north - at[1]) / cellDeg);
        if (i < 0 || i >= nLon || j < 0 || j >= nLat) continue;
        values[j * nLon + i] += kgPerParticle;
    }
    blur(values, nLon, nLat, sigmaKm / (cellDeg * KM_PER_DEG));
    for (let j = 0; j < nLat; j++) {
        const a = grid.area[j];
        for (let i = 0; i < nLon; i++) values[j * nLon + i] /= a;
    }
    return values;
}

/** A separable Gaussian of sigma cells over the grid, in place (its weights summing to one: the mass kept) */
export function blur(values, nLon, nLat, sigma) {
    if (!(sigma > 0.05)) return values;
    const radius = Math.ceil(3 * sigma);
    const kernel = new Float32Array(2 * radius + 1);
    let sum = 0;
    for (let k = -radius; k <= radius; k++) sum += kernel[k + radius] = Math.exp(-(k * k) / (2 * sigma * sigma));
    for (let k = 0; k < kernel.length; k++) kernel[k] /= sum;
    const line = new Float32Array(Math.max(nLon, nLat));
    for (let j = 0; j < nLat; j++) {
        const row = j * nLon;
        for (let i = 0; i < nLon; i++) line[i] = values[row + i];
        for (let i = 0; i < nLon; i++) {
            let v = 0;
            for (let k = -radius; k <= radius; k++) {
                const ii = i + k;
                if (ii >= 0 && ii < nLon) v += line[ii] * kernel[k + radius];
            }
            values[row + i] = v;
        }
    }
    for (let i = 0; i < nLon; i++) {
        for (let j = 0; j < nLat; j++) line[j] = values[j * nLon + i];
        for (let j = 0; j < nLat; j++) {
            let v = 0;
            for (let k = -radius; k <= radius; k++) {
                const jj = j + k;
                if (jj >= 0 && jj < nLat) v += line[jj] * kernel[k + radius];
            }
            values[j * nLon + i] = v;
        }
    }
    return values;
}

/** 1, 2 or 5 × 10ⁿ at or above v */
export function niceAbove(v) {
    if (!(v > 0)) return 1;
    const e = 10 ** Math.floor(Math.log10(v));
    for (const m of [1, 2, 5, 10]) if (m * e >= v * 0.999) return m * e;
    return 10 * e;
}

/**
 * The colour scale of a map: its top the 99.5th percentile of the cells holding something (the hottest
 * spots saturate), rounded up to 1, 2 or 5 × 10ⁿ; its floor three decades under it.
 * @returns {{min: number, max: number, peak: number}}
 */
export function densityScale(values) {
    const held = [];
    let peak = 0;
    for (const v of values) {
        if (v > 0) held.push(v);
        if (v > peak) peak = v;
    }
    if (!held.length) return { min: 0.001, max: 1, peak: 0 };
    held.sort((a, b) => a - b);
    const max = niceAbove(held[Math.min(held.length - 1, Math.floor(held.length * 0.995))]);
    return { min: max / 10 ** DECADES, max, peak };
}

/**
 * The map's texels (RGBA bytes, row 0 north): a value's place on the log scale picks its colour in the ramp
 * (lut: rampLUT's 256 RGB floats) and its alpha, from clear below the floor to alphaMax at the top. A clear
 * texel keeps the ramp's first colour: no dark rim where the texture's filtering meets it.
 */
export function densityTexels(values, scale, lut, alphaMax = 0.9, out) {
    const texels = out ?? new Uint8Array(values.length * 4);
    const lo = Math.log10(scale.min);
    const span = Math.log10(scale.max) - lo || 1;
    const n = lut.length / 3;
    for (let i = 0; i < values.length; i++) {
        const v = values[i];
        const t = v > scale.min ? Math.min(1, (Math.log10(v) - lo) / span) : 0;
        const k = Math.round(t * (n - 1)) * 3;
        const o = i * 4;
        texels[o] = Math.round(lut[k] * 255);
        texels[o + 1] = Math.round(lut[k + 1] * 255);
        texels[o + 2] = Math.round(lut[k + 2] * 255);
        // Light where little has gathered, the colour itself where much has
        texels[o + 3] = v > scale.min ? Math.round(255 * alphaMax * (0.45 + 0.55 * t)) : 0;
    }
    return texels;
}

/** A value under the map at (lon, lat), NaN outside it */
export function densityAt(grid, values, lon, lat) {
    const i = Math.floor((lon - grid.box.west) / grid.cellDeg);
    const j = Math.floor((grid.box.north - lat) / grid.cellDeg);
    if (i < 0 || i >= grid.nLon || j < 0 || j >= grid.nLat) return NaN;
    return values[j * grid.nLon + i];
}
