/**
 * gebco_sampler.mjs — Reads GEBCO 2024 elevations from the local z8 .bin
 * tile pyramid (256² Float32, row 0 = north, ~0.6 km/px).  Used by the
 * Bathymetric Flight label builders to anchor labels on the terrain.
 */

import fs from 'node:fs';
import path from 'node:path';

const Z = 8, TS = 256, GEBCO_W = 86400, GEBCO_H = 43200, RES = 360 / GEBCO_W;
const MOSAIC = TS * (1 << Z);
const MS = MOSAIC / GEBCO_W;
const Y_PAD = (MOSAIC - GEBCO_H * MS) / 2;

export function createGebcoSampler(tileDir) {
    const tiles = new Map();

    function tile(tx, ty) {
        const key = `${tx}/${ty}`;
        if (tiles.has(key)) return tiles.get(key);
        let data = null;
        try {
            const buf = fs.readFileSync(path.join(tileDir, String(Z), String(tx), `${ty}.bin`));
            data = new Float32Array(buf.buffer, buf.byteOffset, TS * TS);
        } catch { /* padding row or missing tile */ }
        tiles.set(key, data);
        return data;
    }

    function sampleAt(px, py) {
        px = ((px % MOSAIC) + MOSAIC) % MOSAIC;
        const t = tile(Math.floor(px / TS), Math.floor(py / TS));
        return t ? t[(py % TS) * TS + (px % TS)] : NaN;
    }

    /** Elevation (m) of the texel under (lat, lon); NaN if no data. */
    function sample(lat, lon) {
        return sampleAt(Math.floor((lon + 180) / RES * MS), Math.floor((90 - lat) / RES * MS + Y_PAD));
    }

    /** Max elevation (m, rounded) within radiusPx of (lat, lon); 0 if no data. */
    function maxNear(lat, lon, radiusPx) {
        const px = Math.floor((lon + 180) / RES * MS);
        const py = Math.floor((90 - lat) / RES * MS + Y_PAD);
        let max = -Infinity;
        for (let dy = -radiusPx; dy <= radiusPx; dy++) {
            for (let dx = -radiusPx; dx <= radiusPx; dx++) {
                if (dx * dx + dy * dy > radiusPx * radiusPx) continue;
                const v = sampleAt(px + dx, py + dy);
                if (v > max) max = v;
            }
        }
        return Number.isFinite(max) ? Math.round(max) : 0;
    }

    return { sample, maxNear, get tilesRead() { return tiles.size; } };
}
