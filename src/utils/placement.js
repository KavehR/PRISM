/**
 * placement.js - Where vector features and stations stand (H06.a): at sea
 * level, on the surface (land relief over land, the sea surface over water),
 * on the seabed (the terrain, sea floor included) or at the data's own
 * altitude or depth. Heights follow the shared vertical rule (K07): metres ×
 * the frame factor × surface (above sea level) or depth (below) exaggeration.
 */
import { GLOBE_R, GLOBE_Y_PER_METER, metersToWorldY } from './CoordinateTransforms.js';

/** The placements a layer offers ('data' only where the data carries heights). */
export const PLACEMENTS = Object.freeze([
    Object.freeze({ value: 'sea-level', label: 'Sea level' }),
    Object.freeze({ value: 'surface', label: 'Surface' }),
    Object.freeze({ value: 'seabed', label: 'Seabed' }),
    Object.freeze({ value: 'data', label: 'Data' }),
]);

/**
 * @param {string} placement - A PLACEMENTS value ('data': the layer's own heights, sea level here)
 * @param {number} ground - Signed elevation of the terrain there in metres; NaN where unknown
 * @returns {number} Altitude in metres (unknown ground: sea level)
 */
export function placementMetres(placement, ground) {
    if (!Number.isFinite(ground)) return 0;
    if (placement === 'surface') return Math.max(0, ground);
    if (placement === 'seabed') return ground;
    return 0;
}

/**
 * @param {number} metres - Signed altitude
 * @param {{surface: number, depth: number}} exaggeration
 * @returns {number} Planar world Y
 */
export function placedY(metres, { surface, depth }) {
    return metersToWorldY(metres) * (metres >= 0 ? surface : depth);
}

/**
 * @param {number} metres - Signed altitude
 * @param {{surface: number, depth: number}} exaggeration
 * @returns {number} Globe radius (the DEM globe's sea level is GLOBE_R.dem)
 */
export function placedR(metres, { surface, depth }) {
    return GLOBE_R.dem + metres * GLOBE_Y_PER_METER * (metres >= 0 ? surface : depth);
}
