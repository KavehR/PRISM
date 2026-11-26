/**
 * The globe's HD coastline tiles by distance (Kaveh 2026-11-26, "Floating layers first", its second step;
 * src/rendering/renderers/coastTiles.js): each area two levels under the one the terrain draws there, between z3 and
 * z9; one cover of the world, none inside another; a finer tile shown once it and its siblings have come.
 */
import { test, expect } from '@playwright/test';
import {
    COAST_MAX,
    COAST_MIN,
    coastBox,
    coastChildren,
    coastCover,
    coastKey,
    coastShown,
    coastTileInBox,
    coastTilesOver,
    neededCoastTiles,
    parseCoastKey,
} from '../../src/rendering/renderers/coastTiles.js';

/** Whether no key lies inside another of the set */
const disjoint = (keys) => {
    const set = new Set(keys);
    for (const key of set) {
        let { z, x, y } = parseCoastKey(key);
        while (z > COAST_MIN) {
            z -= 1;
            x >>= 1;
            y >>= 1;
            if (set.has(coastKey(z, x, y))) return false;
        }
    }
    return true;
};

/** The share of the world a set of tiles covers (1: all of it) */
const share = (keys) => [...keys].reduce((sum, key) => sum + 1 / 2 ** (2 * parseCoastKey(key).z - 1), 0);

test('a part asks for the tiles over its box two levels under its own, between z3 and z9', () => {
    const near = neededCoastTiles([{ level: 12, w: 4.4, e: 4.45, s: 42.8, n: 42.85 }]);
    expect([...near].every((k) => parseCoastKey(k).z === COAST_MAX)).toBe(true);
    const mid = neededCoastTiles([{ level: 7, w: 0, e: 10, s: 40, n: 45 }]);
    expect([...mid].every((k) => parseCoastKey(k).z === 5)).toBe(true);
    // 0-10°E at z5 (11.25° a tile): column 16; 40-45°N: row 4 from the north pole
    expect([...mid]).toEqual([coastKey(5, 16, 4)]);
    const far = neededCoastTiles([{ level: 3, w: -180, e: 180, s: -90, n: 90 }]);
    expect(far.size).toBe(32);
    expect([...far].every((k) => parseCoastKey(k).z === COAST_MIN)).toBe(true);
});

test('a box across 180° takes its tiles on both sides', () => {
    const xs = [];
    coastTilesOver(3, { w: 170, e: 190, s: 0, n: 10 }, (x) => xs.push(x));
    expect(xs.sort((a, b) => a - b)).toEqual([0, 7]);
    const box = coastBox(3, 7, 1);
    expect(box).toEqual({ w: 135, e: 180, n: 45, s: 0 });
});

test('the cover: the world once, none inside another, each needed area at its level or finer', () => {
    const needed = neededCoastTiles([
        { level: 11, w: 4, e: 5, s: 42.5, n: 43.5 },
        { level: 8, w: 2, e: 8, s: 41, n: 44 },
        { level: 5, w: -10, e: 20, s: 30, n: 50 },
    ]);
    const { cover, split } = coastCover(needed);
    expect(disjoint(cover)).toBe(true);
    expect(share(cover)).toBeCloseTo(1, 12);
    // Every needed tile drawn itself or inside finer ones (never by a coarser one)
    for (const key of needed) {
        const { z, x, y } = parseCoastKey(key);
        const drawnAtOrFiner =
            cover.has(key) || (split.has(key) && coastChildren(z, x, y).every((c) => cover.has(c) || split.has(c)));
        expect(drawnAtOrFiner).toBe(true);
    }
    // Far off the z3 roots: the antipode of the Gulf of Lion
    expect(cover.has(coastKey(3, 0, 2))).toBe(true);
    expect(Math.max(...[...cover].map((k) => parseCoastKey(k).z))).toBe(COAST_MAX);
});

test('shown: the cover where it has come; a split tile whole until its children have come; never one inside another', () => {
    const plan = coastCover(new Set([coastKey(5, 16, 7)]));
    const all = coastShown(plan, () => true);
    expect([...all].sort()).toEqual([...plan.cover].sort());
    // One child of the split z4 tile not come yet, the z4 tile in the cache: it shows whole, none of its children
    const parent = coastKey(4, 8, 3);
    expect(plan.split.has(parent)).toBe(true);
    const missing = coastKey(5, 16, 7);
    const waiting = coastShown(plan, (k) => k !== missing);
    expect(waiting.has(parent)).toBe(true);
    for (const c of coastChildren(4, 8, 3)) expect(waiting.has(c)).toBe(false);
    expect(disjoint(waiting)).toBe(true);
    // Neither it nor its parent come: its siblings shown, a gap where it goes
    const gap = coastShown(plan, (k) => k !== missing && plan.cover.has(k));
    expect(gap.has(missing)).toBe(false);
    expect(gap.has(parent)).toBe(false);
    expect(gap.has(coastKey(5, 17, 7))).toBe(true);
    expect(disjoint(gap)).toBe(true);
});

test("a tile meets the globe's box, across 180° too", () => {
    expect(coastTileInBox(coastKey(3, 4, 1), null)).toBe(true);
    const box = { west: 170, east: -170, south: -10, north: 10 };
    expect(coastTileInBox(coastKey(3, 7, 1), box)).toBe(true);
    expect(coastTileInBox(coastKey(3, 0, 1), box)).toBe(true);
    expect(coastTileInBox(coastKey(3, 4, 1), box)).toBe(false);
    expect(coastTileInBox(coastKey(3, 7, 0), box)).toBe(false);
});
