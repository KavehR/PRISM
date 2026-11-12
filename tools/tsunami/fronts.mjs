/**
 * fronts.mjs — The tsunamis' fronts (C6 World Tsunami Risk; Kaveh 2026-11-12,
 * "C: real wave speed"): each earthquake's wave from its moved plate (the sea
 * floor its rupture raised or lowered, okada.mjs) to the coasts it floods
 * worst, at the speed of a long wave, √(g h), over the runs' world grid
 * (run.mjs GRID): slower over shelves, where the fronts bunch up and turn to
 * face the shore, and around islands, never across land.
 *
 * - `travelSearch` / `travelTimes`: the time a long wave takes from its seeds
 *   to each sea cell, over the 16 neighbours of a cell (the 8 around it and
 *   the 8 a knight's move away: within 2.7 % of the straight time in any
 *   direction on square cells), never cutting a corner of land (Dijkstra).
 * - `waveFronts`: one earthquake's shape and fronts. Its plate: where the
 *   seafloor moved by a tenth of its most, under the sea, the narrow hinge
 *   between its rise and its fall closed (`morph`). Its coasts: the coastal
 *   cells where it is the worst (risk.mjs coastHeights), 1 m or more at the
 *   shore, within 1,500 km of its fault line, those its wave reaches first up
 *   to the time that holds 80 % of their weight (shore height squared: a long
 *   coast of moderate waves does not outweigh a shorter one struck by great
 *   ones). Its shape: the water the wave crosses to reach them in time, each
 *   coast given a tenth more than its own arrival, plus three minutes (a cell
 *   belongs where its time from the plate and its time on to one of the
 *   coasts fit that coast's budget: a second search, back from the coasts).
 *   A raster over its box, 2′ cells, four planes of bytes (PLANES): along
 *   (the wave's time ÷ the time it reaches its coasts, 255 = 2), shape (how
 *   surely the cell is in it, fading at its edges), moved (the plate), way
 *   (its time ÷ its time plus its time on to the nearest of its coasts: 0 at
 *   the plate, 1 at any of them, so each coast reddens as its wave arrives,
 *   near or far); the shape reaches two cells under the land, which hides it,
 *   so no gap shows along a coast the 2′ grid draws coarser than the terrain.
 *   Three or four arrows where the wave is halfway to its coasts, along the
 *   rise of its time (`frontArrows`).
 *
 * @license MIT
 */
import { addUplift } from './okada.mjs';

const DEG = Math.PI / 180;
const R_KM = 6371.0088;
const G = 9.81;

/** What decides the shapes (origins.mjs writes them into waves.json). */
export const FRONTS = Object.freeze({
    minShore: 1, // m at the shore: the coasts it floods
    maxKm: 1500, // from its fault
    weight: 0.8, // the share of its coasts' weight (shore²) the fronts reach
    slack: 0.1, // a coast's budget: its own arrival × 1.1 …
    slackS: 180, // … plus 3 minutes
    fade: 0.35, // the edge fades over this share of the slack
    plate: 0.1, // the moved plate: where the seafloor moved by a tenth of its most
    close: 6, // … its hinge closed over this many cells (22 km)
    under: 2, // cells the shape reaches under the land
    maxCells: 1024, // a raster's side, at most (coarser cells beyond)
    hours: 12, // a search stops there
    aMax: 2, // how far along byte 255 means
});

/** The 16 steps from a cell: [di, dj, kind] (1 side, 2 diagonal, 3 knight). */
const STEPS = (() => {
    const out = [];
    for (const [di, dj] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
        [1, 1],
        [1, -1],
        [-1, 1],
        [-1, -1],
        [1, 2],
        [2, 1],
        [-1, 2],
        [-2, 1],
        [1, -2],
        [2, -1],
        [-1, -2],
        [-2, -1],
    ])
        out.push([di, dj, Math.abs(di) + Math.abs(dj)]);
    return out;
})();

/** A binary heap of cells by time (typed arrays, grown as needed). */
class Heap {
    constructor(capacity = 1 << 16) {
        this.keys = new Float64Array(capacity);
        this.cells = new Int32Array(capacity);
        this.size = 0;
    }

    push(key, cell) {
        if (this.size === this.keys.length) {
            const keys = new Float64Array(this.size * 2),
                cells = new Int32Array(this.size * 2);
            keys.set(this.keys);
            cells.set(this.cells);
            this.keys = keys;
            this.cells = cells;
        }
        let n = this.size++;
        while (n > 0) {
            const p = (n - 1) >> 1;
            if (this.keys[p] <= key) break;
            this.keys[n] = this.keys[p];
            this.cells[n] = this.cells[p];
            n = p;
        }
        this.keys[n] = key;
        this.cells[n] = cell;
    }

    /** The earliest's time (Infinity when empty). */
    peek() {
        return this.size ? this.keys[0] : Infinity;
    }

    /** Takes the earliest; its time is `peek()`'s before the call. */
    pop() {
        const cell = this.cells[0];
        const n = --this.size;
        if (n > 0) {
            const key = this.keys[n],
                last = this.cells[n];
            let i = 0;
            for (;;) {
                let c = 2 * i + 1;
                if (c >= n) break;
                if (c + 1 < n && this.keys[c + 1] < this.keys[c]) c++;
                if (this.keys[c] >= key) break;
                this.keys[i] = this.keys[c];
                this.cells[i] = this.cells[c];
                i = c;
            }
            this.keys[i] = key;
            this.cells[i] = last;
        }
        return cell;
    }
}

/**
 * The grid's cells in km: along a row (east), at each row's middle latitude, and across rows (north).
 * @param {{ny: number, lat0: number, dlat: number, dlon: number}} grid - Rows from the south
 * @returns {{dx: Float64Array, dy: number}}
 */
export function cellKm(grid) {
    const dx = new Float64Array(grid.ny);
    for (let j = 0; j < grid.ny; j++)
        dx[j] = R_KM * Math.cos((grid.lat0 + (j + 0.5) * grid.dlat) * DEG) * grid.dlon * DEG;
    return { dx, dy: R_KM * grid.dlat * DEG };
}

/**
 * A search of a long wave's travel times over the sea, from seeds, resumable: `run(limit)` settles every cell
 * reached by `limit` seconds; cells keep their times in `T` (the caller's array, Infinity where not reached;
 * `touched` lists those set, so the array can be cleared for the next search).
 * @param {{nx: number, ny: number, lat0: number, dlat: number, dlon: number}} grid - Longitudes wrap
 * @param {Float32Array} h - Depth per cell, m (≤ 0: land)
 * @param {Iterable<number[]>} seeds - [cell, start time s] (a negative start: a budget, `corridor`)
 * @param {Object} [o]
 * @param {Float32Array} [o.T] - Times, filled with Infinity (one per cell)
 * @param {{j0: number, j1: number, i0: number, span: number}} [o.box] - Rows j0…j1, columns i0 … i0 + span − 1
 *   (wrapping): the search stays inside
 * @param {(cell: number) => void} [o.settled] - Each cell as its time is final
 */
export function travelSearch(grid, h, seeds, { T, box = null, settled = null } = {}) {
    const { nx, ny } = grid;
    T ??= new Float32Array(nx * ny).fill(Infinity);
    const { dx, dy } = cellKm(grid);
    const touched = [];
    const heap = new Heap();
    // Each cell queued with its time as kept (T's precision), so its entry is never taken for a stale one
    for (const [c, t] of seeds) {
        if (!(h[c] > 0) || !(t < T[c])) continue;
        if (T[c] === Infinity) touched.push(c);
        T[c] = t;
        heap.push(T[c], c);
    }
    const inBox = (i, j) => !box || (j >= box.j0 && j <= box.j1 && (i - box.i0 + nx) % nx < box.span);
    const sea = (i, j) => h[j * nx + (((i % nx) + nx) % nx)] > 0;
    return {
        T,
        touched,
        /** The time the next cell would settle at (Infinity: none left). */
        next: () => heap.peek(),
        run(limit = Infinity, stop = null) {
            while (heap.size) {
                const t = heap.peek();
                if (t > limit) return;
                const c = heap.pop();
                if (t > T[c]) continue;
                settled?.(c);
                if (stop?.()) return;
                const i = c % nx,
                    j = (c - i) / nx;
                const slow = 0.5 / Math.sqrt(G * h[c]);
                for (const [di, dj, kind] of STEPS) {
                    const nj = j + dj;
                    if (nj < 0 || nj >= ny) continue;
                    const ni = (i + di + nx) % nx;
                    const n = nj * nx + ni;
                    if (!(h[n] > 0) || !inBox(ni, nj)) continue;
                    // No corner of land cut: a diagonal past one sea side at least, a knight's move between two sea cells
                    if (kind === 2 && !sea(i + di, j) && !sea(i, nj)) continue;
                    if (
                        kind === 3 &&
                        (!sea(Math.floor(i + di / 2), Math.floor(j + dj / 2)) ||
                            !sea(Math.ceil(i + di / 2), Math.ceil(j + dj / 2)))
                    )
                        continue;
                    const km = Math.hypot(di * 0.5 * (dx[j] + dx[nj]), dj * dy);
                    const nt = t + km * 1000 * (slow + 0.5 / Math.sqrt(G * h[n]));
                    if (nt < T[n]) {
                        if (T[n] === Infinity) touched.push(n);
                        T[n] = nt;
                        heap.push(T[n], n);
                    }
                }
            }
        },
    };
}

/**
 * Travel times (s) from seeds, every cell reached by `limit`.
 * @returns {{T: Float32Array, touched: number[]}}
 */
export function travelTimes(grid, h, seeds, { limit = Infinity, T, box } = {}) {
    const search = travelSearch(grid, h, seeds, { T, box });
    search.run(limit);
    return { T: search.T, touched: search.touched };
}

/** The cells of a world grid as a box around points: rows and wrapping columns `km` beyond them. */
export function boxAround(grid, points, km) {
    const { nx, ny, lon0, lat0, dlon, dlat } = grid;
    let south = Infinity,
        north = -Infinity;
    for (const [, lat] of points) {
        south = Math.min(south, lat);
        north = Math.max(north, lat);
    }
    const dLat = km / (R_KM * DEG);
    south = Math.max(lat0, south - dLat);
    north = Math.min(lat0 + ny * dlat, north + dLat);
    // Longitudes next to the first point's, widened at the box's highest latitude
    const ref = points[0][0];
    let west = Infinity,
        east = -Infinity;
    for (const [lon] of points) {
        const u = ref + ((((lon - ref + 180) % 360) + 360) % 360) - 180;
        west = Math.min(west, u);
        east = Math.max(east, u);
    }
    const cos = Math.max(0.05, Math.cos(Math.max(Math.abs(south), Math.abs(north)) * DEG));
    const dLon = km / (R_KM * DEG * cos);
    const span = Math.min(nx, Math.ceil((east - west + 2 * dLon) / dlon) + 1);
    const i0 = ((Math.floor((west - dLon - lon0) / dlon) % nx) + nx) % nx;
    return {
        j0: Math.max(0, Math.floor((south - lat0) / dlat)),
        j1: Math.min(ny - 1, Math.ceil((north - lat0) / dlat)),
        i0: span >= nx ? 0 : i0,
        span,
    };
}

/** Distance (km) from a point to a polyline (degrees), on a local plane at each segment. */
export function distanceToLine(lon, lat, line) {
    let best = Infinity;
    for (let s = 0; s < Math.max(1, line.length - 1); s++) {
        const a = line[s],
            b = line[Math.min(s + 1, line.length - 1)];
        const k = R_KM * DEG,
            kx = k * Math.cos(((a[1] + b[1]) / 2) * DEG);
        const wrap = (d) => ((((d + 180) % 360) + 360) % 360) - 180;
        const bx = wrap(b[0] - a[0]) * kx,
            by = (b[1] - a[1]) * k;
        const px = wrap(lon - a[0]) * kx,
            py = (lat - a[1]) * k;
        const len = bx * bx + by * by;
        const t = len > 0 ? Math.max(0, Math.min(1, (px * bx + py * by) / len)) : 0;
        best = Math.min(best, Math.hypot(px - t * bx, py - t * by));
    }
    return best;
}

/**
 * The shared state of a run of `waveFronts`: the world grid's depths (run.mjs: shallower than 5 m is land) and
 * the arrays each earthquake reuses.
 * @param {{nx: number, ny: number, lon0: number, lat0: number, dlon: number, dlat: number, elev: Float32Array}} grid
 * @param {Int32Array} coast - The coastal sea cells (run.mjs coast.i32), as risk.mjs's coastal cells
 */
export function frontsWorld(grid, coast, { hDry = 5 } = {}) {
    const n = grid.nx * grid.ny;
    const h = new Float32Array(n);
    for (let c = 0; c < n; c++) h[c] = grid.elev[c] < -hDry ? -grid.elev[c] : 0;
    return {
        grid,
        h,
        coast,
        uplift: new Float32Array(n),
        Tf: new Float32Array(n).fill(Infinity),
        Tb: new Float32Array(n).fill(Infinity),
    };
}

/** The cells of a search cleared for the next one. */
function clear(T, touched) {
    for (const c of touched) T[c] = Infinity;
}

/**
 * One earthquake's fronts (see the file's head).
 * @param {ReturnType<typeof frontsWorld>} world
 * @param {Object[]} subfaults - Okada rectangles (sources.mjs)
 * @param {number[][]} trace - Its fault line, [[lon, lat], …] (origins.mjs ruptureTrace)
 * @param {{q: number, lon: number, lat: number, shore: number}[]} cells - The coastal cells where it is the worst
 *   (q: index into world.coast)
 * @returns {{box: number[], size: number[], planes: Uint8Array, minutes: number, arrows: Object[], cells: number}|null}
 *   box [west, south, east, north] (west may lie past −180, east past 180: one piece), size [columns, rows],
 *   planes: along, shape, plate (columns × rows bytes each, rows from the north); null: no coast to reach
 */
export function waveFronts(world, subfaults, trace, cells, opts = {}) {
    const o = { ...FRONTS, ...opts };
    const { grid, h, coast, uplift, Tf, Tb } = world;
    const { nx, lon0, lat0, dlon, dlat } = grid;

    // Its coasts: where it is the worst, high enough, near enough
    const near = cells.filter((c) => c.shore >= o.minShore && distanceToLine(c.lon, c.lat, trace) <= o.maxKm);
    if (!near.length) return null;

    // The moved plate: the seafloor the rupture moved, a tenth of its most at least, under the sea
    uplift.fill(0);
    for (const f of subfaults) addUplift({ ...grid, data: uplift }, f);
    const reachKm = Math.max(...subfaults.map((f) => 3 * (Math.max(f.length, f.width) + f.depth)));
    const area = boxAround(
        grid,
        subfaults.map((f) => [f.lon, f.lat]),
        reachKm
    );
    let most = 0;
    forBox(grid, area, (c) => {
        const v = Math.abs(uplift[c]);
        if (v > most) most = v;
    });
    if (!(most > 0)) return null;
    // Whole: the narrow hinge between its rise and its fall closed (a dilation, then an erosion)
    const aw = area.span,
        ah = area.j1 - area.j0 + 1;
    const mask = new Uint8Array(aw * ah);
    for (let y = 0; y < ah; y++)
        for (let x = 0; x < aw; x++)
            if (Math.abs(uplift[(area.j0 + y) * nx + ((area.i0 + x) % nx)]) >= o.plate * most) mask[y * aw + x] = 1;
    const whole = morph(morph(mask, aw, ah, o.close, 1), aw, ah, o.close, 0);
    const plate = [];
    const plateSet = new Set();
    for (let y = 0; y < ah; y++)
        for (let x = 0; x < aw; x++) {
            const c = (area.j0 + y) * nx + ((area.i0 + x) % nx);
            if (whole[y * aw + x] && h[c] > 0) {
                plate.push(c);
                plateSet.add(c);
            }
        }
    if (!plate.length) return null;

    // Forward: from the plate, until every one of its coasts is reached (or the hours run out)
    const box = boxAround(grid, [...trace, ...near.map((c) => [c.lon, c.lat])], 300);
    const wanted = new Map(near.map((c) => [coast[c.q], c]));
    let left = wanted.size;
    const forward = travelSearch(
        grid,
        h,
        plate.map((c) => [c, 0]),
        {
            T: Tf,
            box,
            settled: (c) => {
                if (wanted.has(c)) left--;
            },
        }
    );
    forward.run(o.hours * 3600, () => left === 0);
    const reached = near.filter((c) => Number.isFinite(Tf[coast[c.q]])).map((c) => ({ ...c, t: Tf[coast[c.q]] }));
    if (!reached.length) {
        clear(Tf, forward.touched);
        return null;
    }
    // Up to the time that holds most of their weight
    reached.sort((a, b) => a.t - b.t);
    const total = reached.reduce((s, c) => s + c.shore * c.shore, 0);
    let acc = 0;
    const reach = Math.max(
        60,
        reached.find((c) => (acc += c.shore * c.shore) >= o.weight * total)?.t ?? reached.at(-1).t
    );
    const targets = reached.filter((c) => c.t <= reach);
    const budget = (t) => (1 + o.slack) * t + o.slackS;
    // Past those coasts' budgets, so every cell of the shape has its time
    forward.run(budget(reach));

    // Back from the coasts: each one's budget less its time on to it; the shape where the time from the plate fits
    const back = travelSearch(
        grid,
        h,
        targets.map((c) => [coast[c.q], -budget(c.t)]),
        { T: Tb, box }
    );
    back.run(0);
    const fade = o.fade * (o.slack * reach + o.slackS);
    const sure = new Map(); // shape cell → how surely it is in (its edge fades)
    for (const c of back.touched) {
        const e = Tf[c] + Tb[c];
        if (e <= 0) sure.set(c, Math.min(1, -e / fade));
    }
    for (const c of plate) if (!sure.has(c)) sure.set(c, 1);
    clear(Tb, back.touched);
    // Then the time on to the nearest of those coasts: how far along its way to a coast the wave is (0 at the
    // plate, 1 there), so each coast reddens as its wave arrives, near or far
    const onward = travelSearch(
        grid,
        h,
        targets.map((c) => [coast[c.q], 0]),
        { T: Tb, box }
    );
    onward.run(budget(reach));
    const inShape = [...sure.keys()];
    const ref = lon0 + ((plate[0] % nx) + 0.5) * dlon;
    let iMin = Infinity,
        iMax = -Infinity,
        jMin = Infinity,
        jMax = -Infinity;
    for (const c of inShape) {
        const i = c % nx,
            j = (c - i) / nx;
        const u = Math.round((unwrap(lon0 + (i + 0.5) * dlon, ref) - lon0) / dlon - 0.5);
        iMin = Math.min(iMin, u);
        iMax = Math.max(iMax, u);
        jMin = Math.min(jMin, j);
        jMax = Math.max(jMax, j);
    }
    const pad = o.under + 1;
    iMin -= pad;
    iMax += pad;
    jMin = Math.max(0, jMin - pad);
    jMax = Math.min(grid.ny - 1, jMax + pad);
    const k = Math.max(1, Math.ceil(Math.max(iMax - iMin + 1, jMax - jMin + 1) / o.maxCells));
    const cols = Math.ceil((iMax - iMin + 1) / k),
        rows = Math.ceil((jMax - jMin + 1) / k);
    const n = cols * rows;
    const planes = new Uint8Array(n * PLANES);
    const along = planes.subarray(0, n),
        shape = planes.subarray(n, 2 * n),
        moved = planes.subarray(2 * n, 3 * n),
        way = planes.subarray(3 * n);
    const cell = (ri, rj, di = 0, dj = 0) => {
        const j = jMax - rj * k - dj; // raster rows from the north
        const i = (((iMin + ri * k + di) % nx) + nx) % nx;
        return j < jMin || j < 0 ? -1 : j * nx + i;
    };
    const wet = new Uint8Array(n); // set from the sea (not reached under the land)
    for (let rj = 0; rj < rows; rj++) {
        for (let ri = 0; ri < cols; ri++) {
            // A raster cell: the mean of its grid cells in the shape (one cell unless the box is too wide)
            let a = 0,
                s = 0,
                m = 0,
                w = 0,
                count = 0;
            for (let dj = 0; dj < k; dj++) {
                for (let di = 0; di < k; di++) {
                    const c = cell(ri, rj, di, dj);
                    if (c < 0 || !(h[c] > 0) || !sure.has(c)) continue;
                    const t = Number.isFinite(Tf[c]) ? Tf[c] : 0;
                    a += t / reach;
                    s += sure.get(c);
                    m = Math.max(m, plateSet.has(c) ? 1 : smooth(0.05, 0.1, Math.abs(uplift[c]) / most));
                    w += Number.isFinite(Tb[c]) && t + Tb[c] > 0 ? t / (t + Tb[c]) : plateSet.has(c) ? 0 : 1;
                    count++;
                }
            }
            if (!count) continue;
            const q = rj * cols + ri;
            along[q] = byte(a / count / o.aMax);
            shape[q] = byte(s / count);
            moved[q] = byte(m);
            way[q] = byte(w / count);
            wet[q] = 1;
        }
    }
    // Under the land: the shape's nearest values, `under` cells in
    for (let pass = 0; pass < o.under; pass++) {
        const add = [];
        for (let rj = 0; rj < rows; rj++) {
            for (let ri = 0; ri < cols; ri++) {
                const q = rj * cols + ri;
                if (shape[q]) continue;
                const c = cell(ri, rj);
                if (c >= 0 && h[c] > 0) continue; // sea outside the shape stays clear
                let best = -1;
                for (let dj = -1; dj <= 1; dj++)
                    for (let di = -1; di <= 1; di++) {
                        const ni = ri + di,
                            nj = rj + dj;
                        if (ni < 0 || nj < 0 || ni >= cols || nj >= rows) continue;
                        const nq = nj * cols + ni;
                        if (shape[nq] && (best < 0 || shape[nq] > shape[best])) best = nq;
                    }
                if (best >= 0) add.push([q, best]);
            }
        }
        for (const [q, from] of add) {
            along[q] = along[from];
            shape[q] = shape[from];
            way[q] = way[from];
        }
    }

    const west = lon0 + iMin * dlon,
        north = lat0 + (jMax + 1) * dlat;
    const result = {
        box: [west, north - rows * k * dlat, west + cols * k * dlon, north],
        size: [cols, rows],
        planes,
        minutes: Math.round(reach / 60),
        arrows: frontArrows(
            {
                way,
                shape,
                wet,
                cols,
                rows,
                box: [west, 0, 0, north],
                cell: k * dlon,
                time: (ri, rj) => {
                    if (ri < 0 || rj < 0 || ri >= cols || rj >= rows) return NaN;
                    const c = cell(ri, rj);
                    return c >= 0 && sure.has(c) && Number.isFinite(Tf[c]) ? Tf[c] : NaN;
                },
            },
            plate.map((c) => cellLonLat(grid, c))
        ),
        cells: targets.length,
    };
    clear(Tf, forward.touched);
    clear(Tb, onward.touched);
    return result;
}

/** A raster's planes, in order: along (the wave's time, ÷ its reach, 255 = FRONTS.aMax), shape, moved plate, way (how far along its way to the nearest of its coasts). */
export const PLANES = 4;

/**
 * Three or four arrows across a shape where the wave is halfway to its coasts, on the sea, pointing where it goes
 * (the rise of its time): spread evenly by bearing from the plate, four when they spread wider than they lie far
 * from it (an arc of 86°).
 * @param {Object} r - The raster: `way` (how far along its way to a coast, a byte), `shape`, `wet` (bytes, rows
 *   from the north), `cols`, `rows`, `box` ([0] west, [3] north), `cell` (degrees), `time(ri, rj)` (the wave's
 *   time there, s, NaN outside)
 * @param {number[][]} plate - The plate's cells, [lon, lat]
 * @returns {{at: number[], az: number, km: number}[]}
 */
export function frontArrows(r, plate) {
    const { way, shape, wet, cols, rows, cell } = r;
    const [west, , , north] = r.box;
    let cx = 0,
        cy = 0;
    const ref = plate[0][0];
    for (const [lon, lat] of plate) {
        cx += unwrap(lon, ref);
        cy += lat;
    }
    const centre = [cx / plate.length, cy / plate.length];
    const lonOf = (ri) => west + (ri + 0.5) * cell,
        latOf = (rj) => north - (rj + 0.5) * cell;
    const pick = (lo, hi) => {
        const out = [];
        for (let rj = 1; rj < rows - 1; rj++)
            for (let ri = 1; ri < cols - 1; ri++) {
                const q = rj * cols + ri;
                const w = way[q] / 255;
                if (wet[q] && shape[q] >= 153 && w >= lo && w <= hi) out.push(q);
            }
        return out;
    };
    let candidates = pick(0.45, 0.65);
    if (candidates.length < 3) candidates = pick(0.3, 0.8);
    if (!candidates.length) return [];
    const placed = candidates.map((q) => {
        const ri = q % cols,
            rj = (q - ri) / cols;
        const at = [lonOf(ri), latOf(rj)];
        return { q, ri, rj, at, ...headingFrom(centre, at) };
    });
    // Bearings around their mean, so a front across north stays in one piece
    const mean =
        Math.atan2(
            placed.reduce((s, p) => s + Math.sin(p.az * DEG), 0),
            placed.reduce((s, p) => s + Math.cos(p.az * DEG), 0)
        ) / DEG;
    for (const p of placed) p.d = ((((p.az - mean + 180) % 360) + 360) % 360) - 180;
    placed.sort((a, b) => a.d - b.d);
    // Four when the front is wider than 1.5 times its distance from the plate (an arc of 86°)
    const lo = placed[Math.floor(0.05 * (placed.length - 1))].d,
        hi = placed[Math.ceil(0.95 * (placed.length - 1))].d;
    const n = (hi - lo) * DEG > 1.5 ? 4 : 3;
    const arrows = [];
    for (let m = 0; m < n; m++) {
        const p = placed[Math.min(placed.length - 1, Math.floor(((m + 0.5) / n) * placed.length))];
        // Where the wave goes: the rise of its time across the cell (two cells either side, on the sea)
        const slope = (a, b, c) =>
            Number.isFinite(a) && Number.isFinite(b)
                ? (a - b) / 2
                : Number.isFinite(a)
                  ? a - c
                  : Number.isFinite(b)
                    ? c - b
                    : 0;
        const here = r.time(p.ri, p.rj);
        const kx = Math.cos(p.at[1] * DEG);
        const east = slope(r.time(p.ri + 2, p.rj), r.time(p.ri - 2, p.rj), here) / kx;
        const northward = slope(r.time(p.ri, p.rj - 2), r.time(p.ri, p.rj + 2), here);
        const az = east || northward ? (Math.atan2(east, northward) / DEG + 360) % 360 : p.az;
        arrows.push({ at: p.at, az, km: Math.min(200, Math.max(15, 0.2 * p.km)) });
    }
    return arrows;
}

/** Bearing (° from north) and distance (km) from a to b, on a local plane (short ranges). */
function headingFrom(a, b) {
    const k = R_KM * DEG;
    const east = unwrap(b[0], a[0]) - a[0];
    const x = east * k * Math.cos(((a[1] + b[1]) / 2) * DEG),
        y = (b[1] - a[1]) * k;
    return { az: (Math.atan2(x, y) / DEG + 360) % 360, km: Math.hypot(x, y) };
}

/** A longitude next to `ref` (within ±180°). */
function unwrap(lon, ref) {
    return ref + ((((lon - ref + 180) % 360) + 360) % 360) - 180;
}

/** A cell's centre, [lon, lat]. */
function cellLonLat(grid, c) {
    const i = c % grid.nx;
    return [grid.lon0 + (i + 0.5) * grid.dlon, grid.lat0 + ((c - i) / grid.nx + 0.5) * grid.dlat];
}

/**
 * A mask grown (`grow` 1: a cell set when any within `r` cells is) or shrunk (0: kept when all within `r` are),
 * over a square of side 2r + 1, rows then columns; outside the mask counts as unset.
 * @param {Uint8Array} mask - w × h, 0 or 1
 * @returns {Uint8Array}
 */
export function morph(mask, w, h, r, grow) {
    const pass = (src, horizontal) => {
        const out = new Uint8Array(w * h);
        const [n, m] = horizontal ? [h, w] : [w, h];
        for (let a = 0; a < n; a++) {
            const at = (b) => (horizontal ? a * w + b : b * w + a);
            // Set cells within reach, counted as a window slides
            let count = 0;
            for (let b = 0; b < Math.min(m, r); b++) count += src[at(b)];
            for (let b = 0; b < m; b++) {
                if (b + r < m) count += src[at(b + r)];
                if (b - r - 1 >= 0) count -= src[at(b - r - 1)];
                out[at(b)] = grow ? (count > 0 ? 1 : 0) : count === 2 * r + 1 ? 1 : 0;
            }
        }
        return out;
    };
    return pass(pass(mask, true), false);
}

/** Each cell of a box (rows, wrapping columns). */
function forBox(grid, box, fn) {
    const { nx } = grid;
    for (let j = box.j0; j <= box.j1; j++) for (let s = 0; s < box.span; s++) fn(j * nx + ((box.i0 + s) % nx));
}

function smooth(a, b, x) {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
}

/** 0…1 as a byte. */
function byte(v) {
    return Math.max(0, Math.min(255, Math.round(v * 255)));
}
