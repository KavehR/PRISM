/**
 * grid.mjs — A world grid of GEBCO 2024 elevations for the tsunami solver
 * (C6 World Tsunami Risk, phase 3), averaged from PRISM's own GEBCO tile
 * pyramid (data/GEBCO_2024_tile_lz4, tools/lib/gebco_sampler.mjs): level z is
 * a square mosaic 256·2^z px wide of 256 px Float32 tiles (row 0 north), the
 * 180° of latitude in its middle half, so a pixel spans 360 / (256·2^z)°.
 *
 * Cell (i, j) spans lon0 + i·res … + res, lat0 + j·res … + res (rows from the
 * south); its value is the mean elevation (m, + up) of the mosaic pixels whose
 * centres fall in it (a pixel coarser than the cell: the one under its centre).
 *
 * @license MIT
 */
import fs from 'node:fs';
import path from 'node:path';

const TILE = 256;

/**
 * @param {Object} o
 * @param {string} o.tileDir - The pyramid folder (…/data/GEBCO_2024_tile_lz4)
 * @param {number} o.z - Pyramid level to read (6: 1.32′ px; 7: 0.66′)
 * @param {number} o.res - Cell size, degrees (1/30: 2′)
 * @param {number} [o.lon0=-180]
 * @param {number} o.lat0 - Southern edge, degrees
 * @param {number} o.lat1 - Northern edge, degrees
 * @returns {{lon0: number, lat0: number, dlon: number, dlat: number, nx: number, ny: number, elev: Float32Array}}
 */
export function buildElevationGrid({ tileDir, z, res, lon0 = -180, lat0, lat1 }) {
    const mosaic = TILE * 2 ** z;
    const pxDeg = 360 / mosaic;
    const yPad = mosaic / 4; // the latitude band starts a quarter down the square mosaic
    const nx = Math.round(360 / res);
    const ny = Math.round((lat1 - lat0) / res);
    const sum = new Float64Array(nx * ny);
    const count = new Uint32Array(nx * ny);
    const tiles = new Map();
    const tile = (tx, ty) => {
        const key = ty * 65536 + tx;
        if (tiles.has(key)) return tiles.get(key);
        let data = null;
        try {
            const buf = fs.readFileSync(path.join(tileDir, String(z), String(tx), `${ty}.bin`));
            data = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + TILE * TILE * 4));
        } catch {
            /* a padding row or a missing tile */
        }
        tiles.set(key, data);
        return data;
    };
    // Every mosaic pixel of the band [lat0, lat1] into the cell under its centre
    const py0 = Math.max(0, Math.floor((90 - lat1) / pxDeg + yPad));
    const py1 = Math.min(mosaic - 1, Math.ceil((90 - lat0) / pxDeg + yPad));
    for (let py = py0; py <= py1; py++) {
        const lat = 90 - (py - yPad + 0.5) * pxDeg;
        const j = Math.floor((lat - lat0) / res);
        if (j < 0 || j >= ny) continue;
        const ty = Math.floor(py / TILE);
        const row = (py % TILE) * TILE;
        for (let tx = 0; tx < mosaic / TILE; tx++) {
            const t = tile(tx, ty);
            if (!t) continue;
            for (let k = 0; k < TILE; k++) {
                const v = t[row + k];
                if (!Number.isFinite(v)) continue;
                const lon = -180 + (tx * TILE + k + 0.5) * pxDeg;
                let i = Math.floor((lon - lon0) / res);
                i = ((i % nx) + nx) % nx;
                const c = j * nx + i;
                sum[c] += v;
                count[c]++;
            }
        }
        // A finished tile row: drop its tiles (they are read once)
        if ((py + 1) % TILE === 0) tiles.clear();
    }
    const elev = new Float32Array(nx * ny);
    const empty = [];
    for (let c = 0; c < elev.length; c++) {
        if (count[c]) elev[c] = sum[c] / count[c];
        else empty.push(c);
    }
    // Cells finer than the pixels: the pixel under their centre
    for (const c of empty) {
        const i = c % nx,
            j = Math.floor(c / nx);
        const lon = lon0 + (i + 0.5) * res,
            lat = lat0 + (j + 0.5) * res;
        let px = Math.floor((lon + 180) / pxDeg);
        px = ((px % mosaic) + mosaic) % mosaic;
        const py = Math.floor((90 - lat) / pxDeg + yPad);
        const t = tile(Math.floor(px / TILE), Math.floor(py / TILE));
        elev[c] = t ? t[(py % TILE) * TILE + (px % TILE)] : 0;
    }
    return { lon0, lat0, dlon: res, dlat: res, nx, ny, elev };
}
