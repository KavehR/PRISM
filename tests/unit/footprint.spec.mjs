/**
 * A tile pyramid's data footprint as an outline (src/layers/footprint.js; Kaveh 2026-11-26, "highlight the extents of
 * a layer when I hover it in the Outliner", "Its data footprint"): marching squares over the no-data mask, halfway
 * between pixel centres, closed, across tile edges without a seam, holes outlined, placed on PRISM's pyramid grid.
 */
import { test, expect } from '@playwright/test';
import { MAX_FOOTPRINT_TILES, footprintSegments } from '../../src/layers/footprint.js';

const SIDE = 256;

/** A tile with data (0) at the given [row, col] pixels, NaN elsewhere */
function tile(pixels) {
    const t = new Float32Array(SIDE * SIDE).fill(NaN);
    for (const [i, j] of pixels) t[i * SIDE + j] = 0;
    return t;
}

/** The pixels of a block of rows r0..r1, columns c0..c1 */
function block(r0, r1, c0, c1) {
    const out = [];
    for (let i = r0; i <= r1; i++) for (let j = c0; j <= c1; j++) out.push([i, j]);
    return out;
}

/** Each end shared by exactly two segments: the outline closes */
function closed(seg) {
    const ends = new Map();
    for (let k = 0; k < seg.length; k += 2) {
        const key = `${seg[k].toFixed(9)},${seg[k + 1].toFixed(9)}`;
        ends.set(key, (ends.get(key) ?? 0) + 1);
    }
    return [...ends.values()].every((n) => n === 2);
}

/** A pixel's centre at level z (PRISM's grid: rows from 90°N offset by a quarter) */
function centre(z, x, y, i, j) {
    const p = 360 / (SIDE * 2 ** z);
    const first = (SIDE * 2 ** z) / 4;
    return [-180 + (x * SIDE + j + 0.5) * p, 90 - (y * SIDE + i - first + 0.5) * p];
}

test('one pixel: a diamond round its centre, half a pixel out', () => {
    const z = 10;
    const seg = footprintSegments(new Map([['520/300', tile([[40, 70]])]]), z);
    expect(seg.length / 4).toBe(4);
    expect(closed(seg)).toBe(true);
    const [lon, lat] = centre(z, 520, 300, 40, 70);
    const p = 360 / (SIDE * 2 ** z);
    const lons = seg.filter((_, k) => k % 2 === 0);
    const lats = seg.filter((_, k) => k % 2 === 1);
    expect(Math.min(...lons)).toBeCloseTo(lon - p / 2, 10);
    expect(Math.max(...lons)).toBeCloseTo(lon + p / 2, 10);
    expect(Math.min(...lats)).toBeCloseTo(lat - p / 2, 10);
    expect(Math.max(...lats)).toBeCloseTo(lat + p / 2, 10);
});

test('a block: one closed outline round it; a hole in it: a second one', () => {
    const z = 11;
    const solid = footprintSegments(new Map([['1000/600', tile(block(10, 19, 30, 49))]]), z);
    expect(closed(solid)).toBe(true);
    // 10 rows × 20 columns: 2 × (10 + 20) - 4 straight sides plus 4 corners cut
    expect(solid.length / 4).toBe(2 * (10 + 20) - 4 + 4);
    const holed = footprintSegments(
        new Map([['1000/600', tile(block(10, 19, 30, 49).filter(([i, j]) => !(i === 14 && j === 40)))]]),
        z
    );
    expect(closed(holed)).toBe(true);
    expect(holed.length / 4).toBe(solid.length / 4 + 4);
});

test('across two tiles: no seam where they meet, the same outline as in one', () => {
    const z = 10;
    // Columns 250..261 of the mosaic: 250..255 in tile 500, 0..5 in tile 501
    const left = tile(block(100, 104, 250, 255));
    const right = tile(block(100, 104, 0, 5));
    const two = footprintSegments(
        new Map([
            ['500/300', left],
            ['501/300', right],
        ]),
        z
    );
    expect(closed(two)).toBe(true);
    // 5 rows × 12 columns as one block
    expect(two.length / 4).toBe(2 * (5 + 12) - 4 + 4);
    // Its western and eastern ends: the first and last columns' outer halves
    const lons = two.filter((_, k) => k % 2 === 0);
    const p = 360 / (SIDE * 2 ** z);
    expect(Math.min(...lons)).toBeCloseTo(centre(z, 500, 300, 0, 250)[0] - p / 2, 10);
    expect(Math.max(...lons)).toBeCloseTo(centre(z, 501, 300, 0, 5)[0] + p / 2, 10);
});

test('nothing to trace: no segments; the tile cap', () => {
    expect(footprintSegments(new Map(), 10).length).toBe(0);
    expect(footprintSegments(new Map([['1/1', tile([])]]), 3).length).toBe(0);
    expect(MAX_FOOTPRINT_TILES).toBe(64);
});
