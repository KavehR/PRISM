/**
 * common.js - Dataset readings shared by the layer implementations.
 */

/** @returns {{west, east, south, north}} The dataset's geographic bounds (world when unknown) */
export function datasetBBox(dataset) {
    const b = dataset.dataMetadata?.bounds || {};
    return {
        west: b.lon?.[0] ?? -180,
        east: b.lon?.[1] ?? 180,
        south: b.lat?.[0] ?? -90,
        north: b.lat?.[1] ?? 90,
    };
}

/**
 * Place a layer again when the reference terrain changes (another DEM,
 * finer tiles): after `delayMs` while it shows, else once shown again.
 * @param {Object|null} terrain - host.terrain (Terrain.js)
 * @param {Function} place - Places the layer on the current ground
 * @param {Function} shown - Whether the layer shows
 * @returns {{show(): void, placed(): void, dispose(): void}} show() when the
 *   layer is shown again; placed() after placing it for another reason
 */
export function followTerrain(terrain, place, shown, delayMs = 200) {
    let stale = false;
    let timer = null;
    const changed = () => {
        stale = true;
        if (timer || !shown()) return;
        timer = setTimeout(() => {
            timer = null;
            if (!stale) return;
            stale = false;
            place();
        }, delayMs);
    };
    const off = terrain?.onChange(changed);
    return {
        show() {
            if (stale) changed();
        },
        placed() {
            stale = false;
        },
        dispose() {
            off?.();
            clearTimeout(timer);
        },
    };
}

/** @returns {number} The dataset's opacity, or the type's default */
export function datasetOpacity(dataset, fallback) {
    const v = dataset.visualization?.opacity;
    return Number.isFinite(v) ? v : fallback;
}

/** Epoch ms of an ISO 8601 time, basic (20251201T000000Z) or extended form. */
export function parseTime(t) {
    if (typeof t === 'number') return t;
    if (typeof t !== 'string') return NaN;
    const m = t.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : Date.parse(t);
}

/**
 * Epoch ms the timeline shows at `progress`: over the range it shows (every
 * timed layer plays that date), else over `own` (the layer's first → last time).
 * @param {{min: number, max: number}|null} shown - The timeline's range (host.timeline.range())
 * @param {number} progress - 0..1
 * @param {{min: number, max: number}} own
 */
export function shownDate(shown, progress, own) {
    const p = Math.min(1, Math.max(0, progress));
    const { min, max } = shown?.max > shown?.min ? shown : own;
    return min + p * (max - min);
}

/** Time `t` as progress over `span`: 0 before it starts, 1 after it ends. */
export function progressIn(span, t) {
    if (!(span?.max > span?.min)) return 1;
    return Math.min(1, Math.max(0, (t - span.min) / (span.max - span.min)));
}

/**
 * Step of a timed grid at time t: the last frame that started by t.
 * @param {{steps: number, startMs: number, endMs: number, times?: number[]|null}} tile - Frame
 *   times listed, or evenly spaced from startMs to endMs
 */
export function stepAt(tile, t) {
    if (tile.times) {
        let step = 0;
        while (step + 1 < tile.steps && tile.times[step + 1] <= t) step++;
        return step;
    }
    const dt = tile.steps > 1 ? (tile.endMs - tile.startMs) / (tile.steps - 1) : 0;
    const step = dt > 0 ? Math.floor((t - tile.startMs) / dt + 1e-6) : 0;
    return Math.min(tile.steps - 1, Math.max(0, step));
}

/**
 * The time mosaic: grids over the same area are one place at different
 * times. Per area, the visible grid whose period started last by t is
 * current (else the earliest); grids without a start time always are.
 * @param {{bounds: {west, east, south, north}, startMs: number, visible: boolean}[]} tiles
 * @param {number} t - Epoch ms
 * @returns {Set<Object>} The current tiles
 */
export function currentTiles(tiles, t) {
    const areas = new Map();
    for (const tile of tiles) {
        const key = areaKey(tile.bounds);
        if (!areas.has(key)) areas.set(key, []);
        areas.get(key).push(tile);
    }
    const current = new Set();
    for (const area of areas.values()) {
        const timed = area.filter((x) => x.visible && Number.isFinite(x.startMs));
        let pick = null;
        for (const x of timed) if (x.startMs <= t && (!pick || x.startMs > pick.startMs)) pick = x;
        if (!pick) for (const x of timed) if (!pick || x.startMs < pick.startMs) pick = x;
        for (const x of area) if (x === pick || !Number.isFinite(x.startMs)) current.add(x);
    }
    return current;
}

function areaKey(b) {
    return [b.west, b.east, b.south, b.north].map((v) => v.toFixed(5)).join(',');
}

/** [r, g, b] (0..255) of a colour ramp at t (0..1), linear between stops. */
export function rampColour(stops, t) {
    if (!stops.length) return [128, 128, 128];
    let lo = stops[0];
    let hi = stops[stops.length - 1];
    for (let i = 0; i < stops.length - 1; i++) {
        if (t >= stops[i].position && t <= stops[i + 1].position) {
            lo = stops[i];
            hi = stops[i + 1];
            break;
        }
    }
    const span = hi.position - lo.position;
    const f = span > 0 ? (t - lo.position) / span : 0;
    const rgb = (hex) => [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16));
    const a = rgb(lo.color);
    const b = rgb(hi.color);
    return a.map((x, k) => Math.round(x + (b[k] - x) * f));
}
