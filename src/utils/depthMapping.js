import { DEPTH_MIN, DEPTH_MAX } from './CoordinateTransforms.js';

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
 * structural, not coincidental. Depth readouts go the other way through
 * texFracToDepth / volumeDepthKm below.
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

/**
 * Inverse of depthToTexFrac: texture-Z fraction to depth in the units of
 * `levels`, linear between adjacent levels. Fractions outside [0, 1] clamp
 * to the first / last level.
 *
 * @param {number} texFrac  — texture-Z fraction
 * @param {number[]} levels — depth-level table (ascending)
 * @returns {number} depth
 */
export function texFracToDepth(texFrac, levels) {
    const n = levels.length;
    if (n < 2) return levels[0];
    const p = Math.min(Math.max(texFrac, 0), 1) * (n - 1);
    const i = Math.min(Math.floor(p), n - 2);
    return levels[i] + (p - i) * (levels[i + 1] - levels[i]);
}

/**
 * Depth (km, positive down) at texture-Z fraction `w` of a volume dataset:
 * the hovered layer inside the volume, extended linearly beyond its first
 * and last level. The volume readouts (status bar, voxel tooltip, Sting
 * label) use it so they agree with the ruler and the earthquake dots.
 *
 * @param {Object} [ds] — volume Dataset (`dataMetadata.depthLevels`, `dataMetadata.bounds.depth`)
 * @param {number} w    — texture-Z fraction (0 = shallowest level)
 * @returns {number} depth in km, positive down
 */
export function volumeDepthKm(ds, w) {
    const levels = depthLevelsKm(ds);
    if (w >= 0 && w <= 1) return texFracToDepth(w, levels);
    const top = levels[0];
    const bottom = levels[levels.length - 1];
    return top + w * (bottom - top);
}

/**
 * A volume's depth levels in km. `dataMetadata.depthLevels` is km for UU-P07
 * but in the source's units (metres) for MEDSEA and streamed volumes; the S8
 * bounds (altitude in metres) tell which. Without levels the bounds give a linear
 * two-level table; without bounds the scene's depth frame.
 */
export function depthLevelsKm(ds) {
    const bd = ds?.dataMetadata?.bounds?.depth;
    const boundsKm =
        Array.isArray(bd) && bd.length === 2 && bd.every(Number.isFinite) ? bd.map((m) => -m / 1000) : null;
    const levels = ds?.dataMetadata?.depthLevels;
    if (levels?.length > 1) {
        if (!boundsKm) return levels;
        const deepest = Math.max(...levels.map(Math.abs));
        const deepestKm = Math.max(...boundsKm.map(Math.abs));
        const inMetres = Math.abs(deepest / 1000 - deepestKm) < Math.abs(deepest - deepestKm);
        return inMetres ? levels.map((d) => d / 1000) : levels;
    }
    if (boundsKm) return [Math.min(...boundsKm), Math.max(...boundsKm)];
    return [DEPTH_MIN, DEPTH_MAX];
}

const RULER_GAP = 0.06; // share of the drawn height kept between two ruler labels
const RULER_FINEST = 1 / 50; // no round step finer than this share of the span

/**
 * Depths (km down) a depth ruler labels: the span's top and bottom and the
 * depths its dataset names (`dataMetadata.depthMarks`), then round depths
 * (1-2-5 steps, coarsest first) wherever they sit at least RULER_GAP of the
 * drawn height from every label placed — the drawn height follows the
 * volume's own levels, so uneven tables get their labels where they draw.
 *
 * @param {[number, number]} span — top and bottom, km down
 * @param {number[]} marks — depths the dataset names, km down
 * @param {number[]} levels — the volume's depth levels in km (depthLevelsKm)
 * @returns {number[]} ascending
 */
export function rulerDepths(span, marks, levels) {
    const top = Math.min(...span);
    const bottom = Math.max(...span);
    const range = bottom - top;
    if (!(range > 0)) return [top];
    const kept = [top, bottom, ...marks.filter((km) => Number.isFinite(km) && km > top && km < bottom)];
    const drawn = (km) => depthToTexFrac(km, levels);
    const clear = (km) => kept.every((k) => Math.abs(drawn(k) - drawn(km)) >= RULER_GAP);
    for (let decade = 10 ** Math.ceil(Math.log10(range)); decade >= range * RULER_FINEST; decade /= 10) {
        for (const step of [decade, decade / 2, decade / 5]) {
            if (step >= range || step < range * RULER_FINEST) continue;
            for (let i = Math.floor(top / step) + 1; i * step < bottom; i++) {
                const km = +(i * step).toPrecision(12);
                if (!kept.includes(km) && clear(km)) kept.push(km);
            }
        }
    }
    return kept.sort((a, b) => a - b);
}
