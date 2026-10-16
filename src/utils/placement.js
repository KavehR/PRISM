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

const NOTHING = -2; // no height read yet (a height of unknown level is kept at -1)
const READ = { level: -1 };

/**
 * The finest ground read so far at each point of one geometry. The terrain's
 * tiles change level with the view and fall back to coarser ones while finer
 * ones load, so a point keeps the height of the finest level it has read: a
 * coarser or missing answer does not move it back. Another terrain starts over.
 */
export class FinestGround {
    constructor() {
        this._holder = undefined;
        this._metres = new Float32Array(0);
        this._level = new Int8Array(0);
    }

    /**
     * @param {Object|null} terrain - host.terrain (Terrain.js)
     * @param {number} k - The point's index in its geometry
     * @param {number} lon - Degrees
     * @param {number} lat - Degrees
     * @returns {number} Signed metres; NaN while nothing is known there
     */
    at(terrain, k, lon, lat) {
        const holder = terrain?.datasetId ?? null;
        if (holder !== this._holder) {
            this._holder = holder;
            this._level.fill(NOTHING);
        }
        if (k >= this._level.length) this._grow(k + 1);
        READ.level = -1;
        const v = terrain ? terrain.elevationAt(lon, lat, READ) : NaN;
        if (Number.isFinite(v) && READ.level >= this._level[k]) {
            this._metres[k] = v;
            this._level[k] = READ.level;
        }
        return this._level[k] === NOTHING ? NaN : this._metres[k];
    }

    _grow(n) {
        const size = Math.max(n, this._level.length * 2);
        const metres = new Float32Array(size);
        const level = new Int8Array(size).fill(NOTHING);
        metres.set(this._metres);
        level.set(this._level);
        this._metres = metres;
        this._level = level;
    }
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
