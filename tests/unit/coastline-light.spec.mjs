/**
 * The light copy of the HD coastlines (tools/coastline_light.mjs) for the website's globe on touch screens: tiles read
 * and written in the HD tiles' format, lines simplified within a tolerance on the ground (a degree of longitude
 * shrinking with the latitude), their ends kept (neighbours across a tile's edge still meet), only small closed lines
 * (islands) left out.
 */
import { test, expect } from '@playwright/test';
import { readTile, simplify, tooSmall, writeTile } from '../../tools/coastline_light.mjs';

test('a tile written then read gives its lines back, in the HD tiles format', () => {
    const lines = [new Float32Array([0, 0, 1, 1, 2, 0]), new Float32Array([10, 45, 10.5, 45.5])];
    const bytes = writeTile(lines);
    const dv = new DataView(bytes.buffer);
    // uint32 lines, uint32 point counts, float32 longitude / latitude pairs
    expect(dv.getUint32(0, true)).toBe(2);
    expect([dv.getUint32(4, true), dv.getUint32(8, true)]).toEqual([3, 2]);
    expect(bytes.length).toBe(4 + 2 * 4 + 5 * 8);
    expect(readTile(bytes).map((l) => [...l])).toEqual(lines.map((l) => [...l]));
});

test('Douglas-Peucker on the ground: points within the tolerance go, the ends and the far points stay', () => {
    // Small wiggles along a straight line: its two ends alone
    expect([...simplify(new Float32Array([0, 0, 1, 0.01, 2, -0.01, 3, 0.01, 4, 0]), 0.05)]).toEqual([0, 0, 4, 0]);
    // A corner far past the tolerance stays
    expect([...simplify(new Float32Array([0, 0, 1, 1, 2, 0]), 0.05)]).toEqual([0, 0, 1, 1, 2, 0]);
    // 0.06 degrees of longitude off a meridian: 0.06 on the ground at the equator, 0.03 at 60 N
    expect(simplify(new Float32Array([0, 0, 0.06, 0.5, 0, 1]), 0.04).length / 2).toBe(3);
    expect(simplify(new Float32Array([0, 60, 0.06, 60.5, 0, 61]), 0.04).length / 2).toBe(2);
    // Two points: as they are
    const two = new Float32Array([5, 5, 6, 6]);
    expect(simplify(two, 1)).toBe(two);
});

test('only closed lines narrower than the minimum are left out: a coast cut at a tile edge never is', () => {
    const islet = new Float32Array([0, 0, 0.1, 0, 0.1, 0.1, 0, 0]);
    expect(tooSmall(islet, 0.2)).toBe(true);
    expect(tooSmall(islet, 0.05)).toBe(false);
    // Open: a coast cut at a tile's edge
    expect(tooSmall(new Float32Array([0, 0, 0.1, 0, 0.1, 0.1]), 0.2)).toBe(false);
    // At 60 N an island 0.3 degrees of longitude wide is 0.15 on the ground
    expect(tooSmall(new Float32Array([0, 60, 0.3, 60, 0.3, 60.1, 0, 60]), 0.2)).toBe(true);
});
