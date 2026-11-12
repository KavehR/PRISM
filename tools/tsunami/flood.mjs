/**
 * flood.mjs — How far a tsunami floods inland from the height it reaches at
 * the shore (C6 World Tsunami Risk, phase 3).
 *
 * Hills & Mader's maximum distance inland on flat ground,
 *   X_max = 0.06 · H0^(4/3) / n²   (m; H0 the height at the shore, m; n Manning's roughness)
 * (Hills, J. G., & Mader, C. L., 1997, Ann. N. Y. Acad. Sci. 822, 381–394,
 * doi:10.1111/j.1749-6632.1997.tb48352.x; as Berryman, K. (ed.), 2005, "Review
 * of tsunami hazard and risk in New Zealand", GNS Science Client Report
 * 2005/104, Eq. 7.1), is used as a loss of the flow's depth d along its way:
 *   d(d^(4/3)) / dx = −(4/3) · k · n²,   k = 12.5 = 3 / (4 · 0.06),
 * which on flat ground ends the flood at X_max exactly. Over uneven ground the
 * water level carries across each step and the ground takes its share: a rise
 * higher than the water stops it (Berryman's Eq. 7.2 slope term is not used:
 * its friction term is ten times Eq. 7.1's average and it floods about a tenth
 * of a full simulation, Pradjoko et al. 2023).
 *
 * A grid of ground heights (m above mean sea level), the level of the sea at
 * high water per cell, and the water level at the cells where the flood
 * starts; Dijkstra's search on the water level (a higher level at a cell
 * floods everything a lower one would, and more).
 *
 * @license MIT
 */

/** k in the law above: 3 / (4 · 0.06). */
export const K_HILLS_MADER = 12.5;

/** Hills & Mader's maximum distance inland on flat ground, m. */
export function maxInland(h0, n) {
    return (0.06 * Math.pow(h0, 4 / 3)) / (n * n);
}

/** A max-heap of cell indices by a Float32Array of levels. */
class LevelHeap {
    constructor(levels) {
        this.levels = levels;
        this.items = [];
    }
    push(i) {
        const a = this.items,
            l = this.levels;
        a.push(i);
        let k = a.length - 1;
        while (k > 0) {
            const p = (k - 1) >> 1;
            if (l[a[p]] >= l[a[k]]) break;
            [a[p], a[k]] = [a[k], a[p]];
            k = p;
        }
    }
    pop() {
        const a = this.items,
            l = this.levels;
        const top = a[0];
        const last = a.pop();
        if (a.length) {
            a[0] = last;
            let k = 0;
            for (;;) {
                const c1 = 2 * k + 1,
                    c2 = c1 + 1;
                let m = k;
                if (c1 < a.length && l[a[c1]] > l[a[m]]) m = c1;
                if (c2 < a.length && l[a[c2]] > l[a[m]]) m = c2;
                if (m === k) break;
                [a[m], a[k]] = [a[k], a[m]];
                k = m;
            }
        }
        return top;
    }
    get size() {
        return this.items.length;
    }
}

/**
 * The flood over a grid.
 * @param {Object} o
 * @param {Float32Array} o.ground - Ground height per cell, m above mean sea level (row-major, w × h)
 * @param {number} o.w
 * @param {number} o.h
 * @param {Float32Array|number} o.highWater - The sea's level at high water, m (per cell, or one value): cells at or below it are sea
 * @param {Float32Array} o.start - The water level each sea cell gives the shore, m above mean sea level (NaN: none)
 * @param {number} o.dx - Cell width, m (east–west)
 * @param {number} o.dy - Cell height, m (north–south)
 * @param {number} o.n - Manning's roughness of the land
 * @param {Float32Array} [o.gate] - Per cell, the level the water must stand above to get in from a cell of a
 *   lower gate: the crest of the wall, dyke or ridge a polder lies behind (ground.mjs); −Infinity: none.
 *   Within one compartment (gates equal) the flood spreads as anywhere
 * @returns {Float32Array} The flood's depth over each land cell, m (0: dry; sea cells 0)
 */
export function floodGrid({ ground, w, h, highWater, start, dx, dy, n, gate = null }) {
    const N = w * h;
    const hw = typeof highWater === 'number' ? null : highWater;
    const hwOf = (c) => (hw ? hw[c] : highWater);
    // Over a barrier only above its crest: from a cell of a lower gate (outside, or a lower compartment)
    const shut = gate ? (from, L, c) => gate[c] > (from < 0 ? -Infinity : gate[from]) && !(L > gate[c]) : () => false;
    const level = new Float32Array(N).fill(-Infinity);
    const heap = new LevelHeap(level);
    const loss = (4 / 3) * K_HILLS_MADER * n * n; // per m, on d^(4/3)
    const steps = [
        [1, 0, dx],
        [-1, 0, dx],
        [0, 1, dy],
        [0, -1, dy],
        [1, 1, Math.hypot(dx, dy)],
        [1, -1, Math.hypot(dx, dy)],
        [-1, 1, Math.hypot(dx, dy)],
        [-1, -1, Math.hypot(dx, dy)],
    ];
    const isSea = (c) => ground[c] <= hwOf(c);
    // The water level at a land cell reached from `from` (level L) over `dist` m
    const reach = (L, c, dist) => {
        const d0 = L - ground[c];
        if (!(d0 > 0)) return -Infinity;
        const r = Math.pow(d0, 4 / 3) - loss * dist;
        return r > 0 ? ground[c] + Math.pow(r, 3 / 4) : -Infinity;
    };
    // The flood starts from the sea cells beside land, at their shore level
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const c = y * w + x;
            const L = start[c];
            if (!(L > -Infinity) || !isSea(c)) continue;
            for (const [sx, sy, dist] of steps) {
                const X = x + sx,
                    Y = y + sy;
                if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
                const m = Y * w + X;
                if (isSea(m) || shut(-1, L, m)) continue;
                const Lm = reach(L, m, dist);
                if (Lm > level[m]) {
                    level[m] = Lm;
                    heap.push(m);
                }
            }
        }
    }
    const done = new Uint8Array(N);
    while (heap.size) {
        const c = heap.pop();
        if (done[c]) continue;
        done[c] = 1;
        const x = c % w,
            y = (c - x) / w;
        for (const [sx, sy, dist] of steps) {
            const X = x + sx,
                Y = y + sy;
            if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
            const m = Y * w + X;
            if (done[m] || isSea(m) || shut(c, level[c], m)) continue;
            const Lm = reach(level[c], m, dist);
            if (Lm > level[m]) {
                level[m] = Lm;
                heap.push(m);
            }
        }
    }
    const depth = new Float32Array(N);
    for (let c = 0; c < N; c++) if (done[c]) depth[c] = level[c] - ground[c];
    return depth;
}

/**
 * The open sea of a grid: the sea cells (at or below high water) joined through sea cells to deep water
 * (at or below `deep`) or to one of `seeds`. A pond or a polder inland is not the sea: give the flood its
 * start levels on the open sea only, and none rises out of them (they stay out of it, as all sea).
 * @param {Object} o
 * @param {Float32Array} o.ground - Ground height per cell, m (row-major, w × h)
 * @param {Float32Array|number} o.highWater - The sea's level at high water, m (per cell, or one value)
 * @param {Iterable<number>} [o.seeds] - Cells known to be the sea (a coastal cell's own)
 * @param {number} [o.deep] - m: deeper than any pond inland
 * @returns {Uint8Array} 1 on the open sea
 */
export function openSea({ ground, w, h, highWater, seeds = [], deep = -10 }) {
    const N = w * h;
    const hwOf = typeof highWater === 'number' ? () => highWater : (c) => highWater[c];
    const open = new Uint8Array(N);
    const queue = new Int32Array(N);
    let tail = 0;
    const add = (c) => {
        if (open[c] || !(ground[c] <= hwOf(c))) return;
        open[c] = 1;
        queue[tail++] = c;
    };
    for (let c = 0; c < N; c++) if (ground[c] <= deep) add(c);
    for (const c of seeds) add(c);
    for (let head = 0; head < tail; head++) {
        const c = queue[head],
            x = c % w;
        if (x > 0) add(c - 1);
        if (x < w - 1) add(c + 1);
        if (c >= w) add(c - w);
        if (c < N - w) add(c + w);
    }
    return open;
}
