/**
 * volumeTexels.js - How a volume's values go into its texture: scaled over
 * its value range to [TEXEL_MIN, 1], no data (NaN) to 0. The volume shaders
 * draw a voxel whose texel lies within the threshold, so with the Threshold
 * Min at TEXEL_MIN or above no data stays transparent while the lowest real
 * value still shows.
 */

/** The lowest texel of a real value: one step of the Threshold sliders */
export const TEXEL_MIN = 0.001;

/**
 * The texel of a value over [lo, lo + span] (clamped); a span of 0 puts
 * every value mid-range.
 * @param {number} v - NaN: no data
 * @param {number} lo
 * @param {number} span
 * @returns {number}
 */
export function texelOf(v, lo, span) {
    if (v !== v) return 0;
    const t = span > 0 ? (v - lo) / span : 0.5;
    return TEXEL_MIN + (1 - TEXEL_MIN) * (t < 0 ? 0 : t > 1 ? 1 : t);
}
