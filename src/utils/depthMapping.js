/**
 * depthMapping.js — Single source of truth for depth-to-texture-fraction mapping.
 *
 * Maps a physical depth (km) to its texture-slice fraction [0,1] using a
 * volume's non-uniformly-spaced depth-level table. Linear interpolation
 * between adjacent levels matches the GPU's linear sampling of the 3D
 * texture's Z axis (layer-index space).
 *
 * Consumers: depth ruler ticks (prism-app.html), earthquake dot placement
 * (GeoTectonicRenderer), and any future depth-positioned overlay.
 * All MUST call this single function so between-node agreement is
 * structural, not coincidental.
 *
 * @param {number} depthKm  — physical depth in kilometres (positive downward)
 * @param {number[]} levels — depth-level table in km (ascending, e.g. [0, 50, 100, ...])
 * @returns {number} texture-Z fraction in [0, 1]
 */
export function depthToTexFrac(depthKm, levels) {
    const n = levels.length;
    const d = Math.abs(depthKm);
    if (d <= levels[0]) return 0;
    if (d >= levels[n - 1]) return 1;
    for (let i = 0; i < n - 1; i++) {
        if (d <= levels[i + 1]) {
            const frac = (d - levels[i]) / (levels[i + 1] - levels[i]);
            return (i + frac) / (n - 1);
        }
    }
    return 1;
}
