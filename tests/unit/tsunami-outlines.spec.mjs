/**
 * The flood bands' outlines (C6 World Tsunami Risk; tools/tsunami/outlines.mjs
 * and src/modules/tsunami/lineTiles.js): marching squares on the depth bytes
 * at each band's first byte, crossings halfway between pixel centres, joined
 * across tiles; simplified, cut into the overlay grid's tiles and read back;
 * the level a view reads.
 */
import { test, expect } from '@playwright/test';
import {
    bandBytes,
    bandSegments,
    cutIntoTiles,
    encodeLineTile,
    joinSegments,
    lineDegrees,
    simplify,
    unpackPoint,
} from '../../tools/tsunami/outlines.mjs';
import { RAMP, TILE, byteDepth } from '../../tools/tsunami/tiles.mjs';
import { decodeLineTile, gridOf, planarLevel, tileBox, tilesOver } from '../../src/modules/tsunami/lineTiles.js';

const tile = () => new Uint8Array(TILE * TILE);
const rings = (tiles, limit) => joinSegments(bandSegments(tiles, limit));
const closed = (line) => line[0] === line.at(-1);

test('each band starts at the first byte the map colours as that band', () => {
    const bytes = bandBytes();
    expect(bytes).toEqual([15, 50, 100]);
    bytes.forEach((b, i) => {
        expect(byteDepth(b)).toBeGreaterThanOrEqual(RAMP[i].depth);
        expect(byteDepth(b - 1)).toBeLessThan(RAMP[i].depth);
    });
});

test('one pixel in the band: a ring halfway to its four neighbours', () => {
    const t = tile();
    t[100 * TILE + 100] = 60;
    const lines = rings(new Map([['5,3', t]]), 50);
    expect(lines.length).toBe(1);
    expect(closed(lines[0])).toBe(true);
    // Doubled pixel coordinates: the pixel's centre is (2·1380, 2·868)
    const points = lines[0].slice(0, -1).map(unpackPoint);
    expect(points.map((p) => p.join(':')).sort()).toEqual(['2759:1736', '2760:1735', '2760:1737', '2761:1736']);
    // Below the band's byte: nothing
    expect(rings(new Map([['5,3', t]]), 100)).toEqual([]);
});

test('a zone across tiles is one ring; one at a corner with no neighbours closes; diagonal pixels join', () => {
    const a = tile(),
        b = tile();
    a[10 * TILE + 255] = 120;
    b[10 * TILE] = 120;
    b[11 * TILE] = 120;
    const across = rings(
        new Map([
            ['5,3', a],
            ['6,3', b],
        ]),
        100
    );
    expect(across.length).toBe(1);
    expect(closed(across[0])).toBe(true);

    const corner = tile();
    corner[0] = 20;
    const c = rings(new Map([['7,2', corner]]), 15);
    expect(c.length).toBe(1);
    expect(closed(c[0])).toBe(true);
    expect(c[0].length).toBe(5);

    const diagonal = tile();
    diagonal[50 * TILE + 50] = 60;
    diagonal[51 * TILE + 51] = 60;
    expect(rings(new Map([['1,1', diagonal]]), 50).length).toBe(1);
});

test('a block on the corner of four tiles: each cell drawn once, one ring', () => {
    const t = { nw: tile(), ne: tile(), sw: tile(), se: tile() };
    t.nw[255 * TILE + 255] = 80;
    t.ne[255 * TILE] = 80;
    t.sw[255] = 80;
    t.se[0] = 80;
    const tiles = new Map([
        ['2,2', t.nw],
        ['3,2', t.ne],
        ['2,3', t.sw],
        ['3,3', t.se],
    ]);
    const segs = bandSegments(tiles, 50);
    const keys = [];
    for (let i = 0; i < segs.length; i += 2) keys.push([segs[i], segs[i + 1]].sort((p, q) => p - q).join('-'));
    expect(new Set(keys).size).toBe(keys.length);
    const lines = joinSegments(segs);
    expect(lines.length).toBe(1);
    expect(closed(lines[0])).toBe(true);
    expect(lines[0].length).toBe(9); // 8 crossings around the 2 × 2 block, back to the first
});

test('simplified: a straight run keeps its ends, a ring at least three points', () => {
    expect(simplify([0, 0, 1, 0.0001, 2, 0, 3, 0.0001, 4, 0], 0.01)).toEqual([0, 0, 4, 0]);
    expect(simplify([0, 0, 1, 1, 2, 0], 0.01)).toEqual([0, 0, 1, 1, 2, 0]);
    const ring = [0, 0, 0.001, 0, 0.001, 0.001, 0, 0.001, 0, 0];
    expect(simplify(ring, 1).length / 2).toBe(3);
    // Degrees of a level-9 ring: pixel centres at their middle
    const t = tile();
    t[0] = 60;
    const [line] = rings(new Map([['0,0', t]]), 50);
    const deg = lineDegrees(line, 9);
    const px = 360 / (TILE * 2 ** 9);
    expect(Math.min(...deg.filter((_, i) => i % 2 === 0))).toBeCloseTo(-180, 9);
    expect(Math.max(...deg.filter((_, i) => i % 2 === 1))).toBeCloseTo(90, 9);
    expect(Math.max(...deg.filter((_, i) => i % 2 === 0))).toBeCloseTo(-180 + px, 9);
});

test("lines cut at the tiles' edges, and a tile read back as written", () => {
    const cut = cutIntoTiles([{ band: 2, pts: [-0.5, 10.2, 0.5, 10.3] }], 9);
    expect([...cut.keys()].sort()).toEqual(['255,113', '256,113']);
    const [endLon, endLat] = cut.get('255,113')[0].pts.slice(-2);
    const [startLon, startLat] = cut.get('256,113')[0].pts.slice(0, 2);
    expect([endLon, startLon]).toEqual([0, 0]); // on the tiles' edge
    expect(endLat).toBeCloseTo(10.25, 9);
    expect(startLat).toBe(endLat);

    const box = tileBox(9, 256, 113);
    const pieces = [
        { band: 2, pts: [0.1, 10.5, 0.3, 10.4, 0.6, 10.45] },
        { band: 0, pts: [0.2, 10.2, 0.2, 10.2] }, // a dot: kept as two points a step apart
    ];
    const read = decodeLineTile(new Uint8Array(encodeLineTile(pieces, box)).buffer, box);
    expect([...read.bands]).toEqual([0, 2]); // drawn in band order, red last
    expect([...read.ends]).toEqual([2, 5]);
    const step = box.dLon / 65535;
    expect(read.lonLat[0]).toBeCloseTo(0.2, 4);
    expect(Math.abs(read.lonLat[2] - read.lonLat[0])).toBeCloseTo(step, 9);
    const red = [0.1, 10.5, 0.3, 10.4, 0.6, 10.45];
    red.forEach((v, i) => expect(Math.abs(read.lonLat[4 + i] - v)).toBeLessThan(step));
});

test("the overlay grid and the level a view reads: the drape's", () => {
    expect(gridOf(0)).toEqual({ nx: 1, ny: 1, dLon: 360, dLat: 180 });
    expect(gridOf(9)).toEqual({ nx: 512, ny: 256, dLon: 360 / 512, dLat: 180 / 256 });
    expect(tilesOver(1, -180, 180, -90, 90)).toEqual([
        { x: 0, y: 0 },
        { x: 1, y: 0 },
    ]);
    expect(tilesOver(3, 0, 45, 0, 45)).toEqual([{ x: 4, y: 1 }]);
    expect(planarLevel(360, 9)).toBe(3);
    expect(planarLevel(12, 9)).toBe(7);
    expect(planarLevel(0.5, 9)).toBe(9);
    expect(planarLevel(0, 9)).toBe(0);
});
