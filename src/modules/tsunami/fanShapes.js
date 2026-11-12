/**
 * fanShapes.js — The waves' shapes in longitude and latitude (C6 World
 * Tsunami Risk; Kaveh 2026-11-12, "C: real wave speed"): each earthquake's
 * raster of fronts (tools/tsunami/fronts.mjs, origins.mjs: waves.json and
 * fronts.bin) read into its planes and texels, the grid it is drawn on, what
 * lies under a point (its tooltip), and the arrows. No THREE here: the layer
 * places these on the plane or the globe (WaveFansLayer.js).
 *
 * A raster: `size` columns × rows over its `box` [west, south, east, north]
 * (west may lie past −180, east past 180: one piece), rows from the north,
 * four planes of bytes: along (the wave's time ÷ its minutes, 255 = aMax),
 * shape (how surely the cell is in the water it crosses), moved (the plate
 * its earthquake moved), way (how far along its way to the nearest of its
 * coasts: 0 at the plate, 255 there).
 *
 * @license MIT
 */

const DEG = Math.PI / 180;
const KM_PER_DEG = 111.195;

/** A raster's planes, in the file's order. */
export const PLANE_NAMES = Object.freeze(['along', 'shape', 'moved', 'way']);

/** A longitude brought next to `ref` (within ±180°), so a shape across the date line stays whole. */
export function unwrapLon(lon, ref) {
    return ref + ((((lon - ref + 180) % 360) + 360) % 360) - 180;
}

/**
 * A fan's planes in the inflated fronts file.
 * @param {ArrayBuffer} buffer
 * @param {{size: number[], offset: number}} fan
 * @returns {{cols: number, rows: number, along: Uint8Array, shape: Uint8Array, moved: Uint8Array, way: Uint8Array}}
 */
export function frontPlanes(buffer, fan) {
    const [cols, rows] = fan.size;
    const n = cols * rows;
    const out = { cols, rows };
    PLANE_NAMES.forEach((name, p) => {
        out[name] = new Uint8Array(buffer, fan.offset + p * n, n);
    });
    return out;
}

/**
 * The texels of a fan's texture: one RGBA texel per cell (along, shape, moved, way), rows from the north.
 * @returns {Uint8Array}
 */
export function frontTexels(front) {
    const n = front.cols * front.rows;
    const out = new Uint8Array(n * 4);
    for (let q = 0; q < n; q++) {
        out[q * 4] = front.along[q];
        out[q * 4 + 1] = front.shape[q];
        out[q * 4 + 2] = front.moved[q];
        out[q * 4 + 3] = front.way[q];
    }
    return out;
}

/**
 * A grid over a box: (cols + 1) × (rows + 1) vertices from its north-west corner, each with its texture
 * coordinate (u east, v south: the raster's rows from the north), two triangles per cell.
 * @param {number[]} box - [west, south, east, north]
 * @returns {{lonLat: Float64Array, uv: Float32Array, index: Uint32Array}}
 */
export function boxGrid(box, cols = 1, rows = 1) {
    const [west, south, east, north] = box;
    const n = (cols + 1) * (rows + 1);
    const lonLat = new Float64Array(n * 2);
    const uv = new Float32Array(n * 2);
    let k = 0;
    for (let j = 0; j <= rows; j++) {
        const v = j / rows;
        for (let i = 0; i <= cols; i++) {
            const u = i / cols;
            lonLat[k * 2] = west + (east - west) * u;
            lonLat[k * 2 + 1] = north - (north - south) * v;
            uv[k * 2] = u;
            uv[k * 2 + 1] = v;
            k++;
        }
    }
    const index = new Uint32Array(cols * rows * 6);
    let q = 0;
    for (let j = 0; j < rows; j++) {
        for (let i = 0; i < cols; i++) {
            const a = j * (cols + 1) + i,
                b = a + 1,
                c = a + cols + 1,
                d = c + 1;
            index.set([a, c, b, b, c, d], q);
            q += 6;
        }
    }
    return { lonLat, uv, index };
}

/**
 * The waves over a point (its tooltip): those whose shape holds it past their clear start (`minWay` of the way
 * to their coasts) and those whose moved plate it lies on, the reddest (the farthest along) first.
 * @param {{box: number[], front: Object}[]} fans - With their planes (frontPlanes)
 * @param {number} minWay - Nearer the plate the bands are all but clear: not counted
 * @returns {{index: number, along: number}[]} along: how far along its way to its coasts (0…1)
 */
export function fansAt(fans, lon, lat, minWay = 0) {
    const out = [];
    fans.forEach((fan, index) => {
        const f = fan.front;
        if (!f) return;
        const [west, south, east, north] = fan.box;
        const u = west + ((((lon - west) % 360) + 360) % 360);
        if (u >= east || lat <= south || lat >= north) return;
        const ri = Math.min(f.cols - 1, Math.floor(((u - west) / (east - west)) * f.cols)),
            rj = Math.min(f.rows - 1, Math.floor(((north - lat) / (north - south)) * f.rows));
        const q = rj * f.cols + ri;
        const way = f.way[q] / 255;
        if (f.moved[q] >= 128 || (f.shape[q] >= 128 && way >= minWay)) out.push({ index, along: way });
    });
    return out.sort((a, b) => b.along - a.along);
}

/**
 * An arrow on a wave: a shaft and a head pointing along `az`, `km` long, centred on `at`.
 * @param {{at: number[], az: number, km: number}} arrow
 * @returns {{lonLat: number[], index: number[]}} 7 vertices (shaft 4, head 3), 3 triangles
 */
export function arrowShape(arrow) {
    const [lon, lat] = arrow.at;
    const L = arrow.km;
    const a = arrow.az * DEG;
    const fwd = [Math.sin(a), Math.cos(a)],
        side = [Math.cos(a), -Math.sin(a)]; // east, north components: forward, and to its right
    // In km from the centre: along (forward) and across (right)
    const local = [
        [-0.5, -0.08],
        [0.12, -0.08],
        [0.12, 0.08],
        [-0.5, 0.08],
        [0.12, -0.24],
        [0.5, 0],
        [0.12, 0.24],
    ];
    const kx = KM_PER_DEG * Math.cos(lat * DEG);
    const lonLat = [];
    for (const [f, s] of local) {
        const east = (f * fwd[0] + s * side[0]) * L,
            north = (f * fwd[1] + s * side[1]) * L;
        lonLat.push(lon + east / kx, lat + north / KM_PER_DEG);
    }
    return { lonLat, index: [0, 1, 2, 0, 2, 3, 4, 5, 6] };
}
