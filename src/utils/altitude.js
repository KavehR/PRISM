/**
 * altitude.js — Shared altitude-gate constants + helpers.
 *
 * The ±50 km cutoff divides datasets into sea-level-adjacent (DEM, S-102,
 * S-104, NCOM) and deep-Earth (UU-P07, deeper tomography) groups. The
 * global elevation-exaggeration slider cascades only into sea-level
 * renderers — deep-Earth volumes get an independent per-slot multiplier.
 *
 * @license MIT
 */

/** Metres. Any dataset whose |altitude| on either bound stays below this
 *  is treated as "sea-level-adjacent" and inherits the global
 *  surface / depth exaggeration. */
export const SHALLOW_ALTITUDE_CUTOFF_M = 50_000;

/**
 * @param {number} topM   Signed altitude of the top bound, metres.
 * @param {number} bottomM Signed altitude of the bottom bound, metres.
 * @returns {boolean} true when both bounds are within ±cutoff of sea level.
 */
export function isShallowAltitudeRange(topM, bottomM) {
    const absMax = Math.max(Math.abs(topM || 0), Math.abs(bottomM || 0));
    return absMax < SHALLOW_ALTITUDE_CUTOFF_M;
}

/**
 * @param {number} topM   Signed altitude of the top bound, metres.
 * @param {number} bottomM Signed altitude of the bottom bound, metres.
 * @returns {boolean} true when either bound exceeds ±cutoff — i.e. the
 *   dataset is deep-Earth and should NOT be driven by the global
 *   elevation-exaggeration slider.
 */
export function isDeepAltitudeRange(topM, bottomM) {
    return !isShallowAltitudeRange(topM, bottomM);
}

/**
 * Format a signed-altitude range as a positive-down depth range, like the
 * clipping depth sliders: km for deep-Earth ranges, m for sea-level-adjacent
 * ones. [-5000, -2815000] → "5 to 2815 km"; [0, -200] → "0 to 200 m".
 * @param {number} topM   Signed altitude of the top bound, metres.
 * @param {number} bottomM Signed altitude of the bottom bound, metres.
 * @returns {string}
 */
export function formatDepthRange(topM, bottomM) {
    const deep = isDeepAltitudeRange(topM, bottomM);
    const depth = (m) => +(deep ? -m / 1000 : -m).toFixed(1);
    return `${depth(topM)} to ${depth(bottomM)} ${deep ? 'km' : 'm'}`;
}
