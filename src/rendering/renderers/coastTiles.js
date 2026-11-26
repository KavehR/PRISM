/**
 * coastTiles.js - Which HD coastline tiles the globe draws (Kaveh 2026-11-26, "Floating layers first", its second
 * step: coastline detail by distance). The coastline pyramid (tools/coastline_tiles.py): level z has 2^z x 2^(z-1)
 * tiles, x from 180°W, y from 90°N, each its lines simplified to that level (Douglas-Peucker: 0.05° at z3 ... 0.0005°
 * at z9). On the globe each area takes two levels under the one the terrain draws there, as the drape (Kaveh
 * 2026-11-21, "Drawn level − 2"; its Quadtree's parts: GlobeQuadtree drawnParts), between z3 and z9: fine near the
 * camera, coarse far off, as the relief under it (a line's tolerance there about half a screen pixel: the Quadtree
 * draws ~8 samples a pixel, a level's tolerance ~0.2 of its pixel; the level drawn itself: 8.4M points on C1's tilted
 * view, 862 tiles). The tiles drawn are one
 * cover of the world, none inside another (a coast drawn once), the z3 roots where the terrain draws nothing finer;
 * a finer tile replaces its parent once it and its siblings have come (no gap, no coast twice).
 *
 * @license MIT
 */

/** The coarsest and finest levels the globe draws (z0-z2 tiles are 30-60 MB: never) */
export const COAST_MIN = 3;
export const COAST_MAX = 9;

/** Levels under the one the terrain draws (as the drape's "Drawn level − 2") */
export const COAST_BELOW_DRAWN = 2;

/** @returns {string} A tile's key, "z/x/y" */
export const coastKey = (z, x, y) => `${z}/${x}/${y}`;

/** @returns {{z: number, x: number, y: number}} A key's tile */
export function parseCoastKey(key) {
    const [z, x, y] = key.split('/').map(Number);
    return { z, x, y };
}

/** @returns {{w: number, e: number, s: number, n: number}} A tile's box (degrees) */
export function coastBox(z, x, y) {
    const lon = 360 / 2 ** z;
    const lat = 180 / 2 ** (z - 1);
    return { w: -180 + x * lon, e: -180 + (x + 1) * lon, n: 90 - y * lat, s: 90 - (y + 1) * lat };
}

/**
 * The tiles of a level over a box (degrees; west may lie under -180 or east past 180: round the world).
 * @param {number} z
 * @param {{w: number, e: number, s: number, n: number}} box
 * @param {(x: number, y: number) => void} each
 */
export function coastTilesOver(z, box, each) {
    const nx = 2 ** z;
    const ny = 2 ** (z - 1);
    const width = box.e - box.w;
    if (!(width > 0) || !(box.n > box.s)) return;
    const y0 = Math.max(0, Math.floor(((90 - box.n) / 180) * ny));
    const y1 = Math.min(ny - 1, Math.floor(((90 - box.s) / 180) * ny - 1e-9));
    let x0 = Math.floor(((box.w + 180) / 360) * nx);
    let x1 = Math.floor(((box.e + 180) / 360) * nx - 1e-9);
    if (width >= 360) {
        x0 = 0;
        x1 = nx - 1;
    }
    for (let x = x0; x <= x1; x++) {
        const wx = ((x % nx) + nx) % nx;
        for (let y = y0; y <= y1; y++) each(wx, y);
    }
}

/**
 * Each tile the terrain's drawn parts ask for: a part at level L asks for the tiles over its box at L − 2
 * (COAST_BELOW_DRAWN), between the coarsest and finest coastline levels.
 * @param {{level: number, w: number, e: number, s: number, n: number}[]} parts - GlobeQuadtree drawnParts
 * @returns {Set<string>} Their keys
 */
export function neededCoastTiles(parts) {
    const needed = new Set();
    for (const part of parts) {
        const z = Math.min(COAST_MAX, Math.max(COAST_MIN, Math.floor(part.level) - COAST_BELOW_DRAWN));
        coastTilesOver(z, part, (x, y) => needed.add(coastKey(z, x, y)));
    }
    return needed;
}

/** @returns {string[]} A tile's four children's keys */
export function coastChildren(z, x, y) {
    return [
        coastKey(z + 1, 2 * x, 2 * y),
        coastKey(z + 1, 2 * x + 1, 2 * y),
        coastKey(z + 1, 2 * x, 2 * y + 1),
        coastKey(z + 1, 2 * x + 1, 2 * y + 1),
    ];
}

/**
 * The tiles that cover the world, none inside another: the roots (z3), each split into its four children while a
 * needed tile lies finer inside it.
 * @param {Set<string>} needed - neededCoastTiles
 * @returns {{cover: Set<string>, split: Set<string>}} The cover and the tiles split for it
 */
export function coastCover(needed) {
    const split = new Set();
    for (const key of needed) {
        let { z, x, y } = parseCoastKey(key);
        while (z > COAST_MIN) {
            z -= 1;
            x >>= 1;
            y >>= 1;
            const parent = coastKey(z, x, y);
            if (split.has(parent)) break;
            split.add(parent);
        }
    }
    const cover = new Set();
    const stack = [];
    for (let x = 0; x < 2 ** COAST_MIN; x++)
        for (let y = 0; y < 2 ** (COAST_MIN - 1); y++) stack.push(coastKey(COAST_MIN, x, y));
    while (stack.length) {
        const key = stack.pop();
        if (!split.has(key)) {
            cover.add(key);
            continue;
        }
        const { z, x, y } = parseCoastKey(key);
        stack.push(...coastChildren(z, x, y));
    }
    return { cover, split };
}

/**
 * What to draw now: the cover where its tiles have come; a split tile whose children have not all come shows whole if
 * it has (coarser, no gap), else those of its children that have (a gap where none has yet). Never a tile and one
 * inside it.
 * @param {{cover: Set<string>, split: Set<string>}} plan - coastCover
 * @param {(key: string) => boolean} ready - Whether a tile's lines are here
 * @returns {Set<string>}
 */
export function coastShown(plan, ready) {
    const shown = new Set();
    // Returns whether the tile's area is drawn whole (its keys added to `into`)
    const visit = (key, into) => {
        if (!plan.split.has(key)) {
            if (!ready(key)) return false;
            into.add(key);
            return true;
        }
        const { z, x, y } = parseCoastKey(key);
        const kids = new Set();
        let whole = true;
        for (const child of coastChildren(z, x, y)) whole = visit(child, kids) && whole;
        if (whole || !ready(key)) {
            for (const k of kids) into.add(k);
            return whole;
        }
        into.add(key);
        return true;
    };
    for (let x = 0; x < 2 ** COAST_MIN; x++)
        for (let y = 0; y < 2 ** (COAST_MIN - 1); y++) visit(coastKey(COAST_MIN, x, y), shown);
    return shown;
}

/**
 * Whether a tile's box meets the globe's data viewport box (degrees; null: the whole globe; west past east across 180°).
 * @param {string} key
 * @param {{west: number, east: number, south: number, north: number}|null} box
 * @returns {boolean}
 */
export function coastTileInBox(key, box) {
    if (!box) return true;
    const { z, x, y } = parseCoastKey(key);
    const t = coastBox(z, x, y);
    if (t.n < box.south || t.s > box.north) return false;
    if (box.west <= -180 && box.east >= 180) return true;
    const meets = (w, e) => t.e > w && t.w < e;
    return box.west <= box.east ? meets(box.west, box.east) : meets(box.west, 180) || meets(-180, box.east);
}
