/**
 * From the shore inland (tools/tsunami: coast.mjs shoreHeight, flood.mjs,
 * ground.mjs, tiles.mjs): Green's law until the wave breaks, Hills & Mader's
 * flood over the ground (DeltaDTM's bare ground merged into GEBCO's), the
 * depth ramp, and the PNG tiles and their pyramid.
 */
import zlib from 'node:zlib';
import { test, expect } from '@playwright/test';
import { BREAKING_RATIO, greensLaw, shoreHeight } from '../../tools/tsunami/coast.mjs';
import { floodGrid, maxInland, openSea } from '../../tools/tsunami/flood.mjs';
import {
    CAP,
    CLASS,
    MASK,
    addCells,
    cellCounts,
    classOf,
    classTile,
    dtmName,
    groundOf,
    isLand,
    isSeaAtHighWater,
    mergeTile,
    fillLevels,
} from '../../tools/tsunami/ground.mjs';
import { RAMP, TILE, depthByte, depthColour, encodePNG, parentTile, byteDepth } from '../../tools/tsunami/tiles.mjs';

test("the shore height: Green's law for a small wave, McCowan's limit for a great one", () => {
    // 0.1 m at 50 m reaches 1 m deep unbroken: Green's law
    expect(shoreHeight(0.1, 50)).toBeCloseTo(greensLaw(0.1, 50), 12);
    // 8.3 m at 34 m (Tohoku 2011 off the Sendai plain) breaks where it stands at 0.78 of the depth
    const h = shoreHeight(8.3, 34);
    expect(h).toBeCloseTo(10.47, 2);
    const hb = h / BREAKING_RATIO;
    expect(greensLaw(8.3, 34, hb)).toBeCloseTo(h, 9); // Green's law carried to that depth gives the same height
    expect(h).toBeLessThan(greensLaw(8.3, 34));
    expect(shoreHeight(0, 50)).toBe(0);
});

test('the flood’s ground: a pixel mostly ocean is sea, else its land cells’ mean; GEBCO’s above the cap, under water alone, outside DeltaDTM', () => {
    const cells = (o) => ({ all: 100, ocean: 0, land: 0, sum: 0, capped: 0, ...o });
    // Banda Aceh's Grand Mosque: GEBCO 9.0 m (roofs and trees), 82 land cells at 2.7 m, 28 river cells
    expect(groundOf(9, cells({ all: 110, land: 82, sum: 82 * 2.7 }))).toBeCloseTo(2.7, 6);
    // Ulee Lheue's shore: 80 of 110 cells ocean; GEBCO's land there becomes sea, its sea floor stays
    expect(groundOf(3, cells({ all: 110, ocean: 80, land: 14, sum: 14 * 2.3 }))).toBe(-1);
    expect(groundOf(-20, cells({ ocean: 60, land: 40, sum: 40 }))).toBe(-20);
    // Most land cells at DeltaDTM's 30 m cap: GEBCO's when higher, else the cap
    expect(groundOf(80, cells({ land: 100, sum: 100 * CAP, capped: 100 }))).toBe(80);
    expect(groundOf(26, cells({ land: 100, sum: 100 * CAP, capped: 100 }))).toBe(CAP);
    // Lakes and rivers alone, and outside DeltaDTM: GEBCO's
    expect(groundOf(4, cells({ land: 0 }))).toBe(4);
    expect(groundOf(7, cells({ all: 0 }))).toBe(7);
    // A 1° square's tile, named by its south-west corner; 180° E is 180° W
    expect([dtmName(95, 5), dtmName(-72, -34), dtmName(180, 10), dtmName(-180, -1)]).toEqual([
        'N05E095',
        'S34W072',
        'N10W180',
        'S01W180',
    ]);
});

test('the open sea: joined to deep water or a coastal cell; a pond inland is not the sea, a lagoon open to it is', () => {
    // 8 × 4: deep sea in columns 0–1, a shallow strip in column 2, land at 2 m; a pond at (5, 1), a lagoon along row 3
    const w = 8,
        h = 4;
    const g = new Float32Array(w * h).fill(2);
    for (let y = 0; y < h; y++) [g[y * w], g[y * w + 1], g[y * w + 2]] = [-20, -20, -1];
    g[1 * w + 5] = -1; // the pond
    [g[3 * w + 3], g[3 * w + 4]] = [-0.5, -0.5]; // the lagoon, open to the strip
    const open = openSea({ ground: g, w, h, highWater: 0 });
    expect([open[0], open[2], open[3 * w + 3], open[3 * w + 4]]).toEqual([1, 1, 1, 1]);
    expect(open[1 * w + 5]).toBe(0); // the pond
    expect(open[1 * w + 3]).toBe(0); // land
    // No deep water in the window: a coastal cell's own pixel tells where the sea is
    const shallow = g.map((v) => (v < -1 ? -1 : v));
    expect(openSea({ ground: shallow, w, h, highWater: 0 })[0]).toBe(0);
    expect(openSea({ ground: shallow, w, h, highWater: 0, seeds: [0] })[2 * w + 2]).toBe(1);
});

test('what a pixel is: the sea, inland water, land, and low land either tidal or held behind its line', () => {
    const c = (o) => ({ all: 100, ocean: 0, land: 0, tidal: 0, held: 0, ...o });
    expect(classOf(c({ all: 0 }))).toBe(CLASS.unknown); // outside DeltaDTM: its height tells
    expect(classOf(c({ ocean: 60, land: 40 }))).toBe(CLASS.sea);
    expect(classOf(c({ ocean: 10 }))).toBe(CLASS.water); // lakes and rivers alone
    expect(classOf(c({ land: 90, tidal: 10, held: 20 }))).toBe(CLASS.land); // most of it above high water
    expect(classOf(c({ land: 90, tidal: 50, held: 10 }))).toBe(CLASS.tidal); // a tidal flat
    expect(classOf(c({ land: 90, tidal: 5, held: 80 }))).toBe(CLASS.low); // a polder behind its wall
    // The flood crosses land (low land behind its line too, above its gate); the sea and tidal flats are its sea
    const cases = [
        [CLASS.land, true, false],
        [CLASS.tidal, false, true],
        [CLASS.sea, false, true],
        [CLASS.water, false, false],
        [CLASS.low, true, false], // land the flood enters only above its gate
    ];
    for (const [k, land, sea] of cases) expect([isLand(k, -1, 0.5), isSeaAtHighWater(k, -1, 0.5)]).toEqual([land, sea]);
    // Without DeltaDTM: its height alone
    expect([isLand(CLASS.unknown, 0.6, 0.5), isSeaAtHighWater(CLASS.unknown, 0.4, 0.5)]).toEqual([true, true]);
    const acc = cellCounts();
    [acc.all[0], acc.land[0]] = [100, 100];
    [acc.all[1], acc.ocean[1]] = [100, 100];
    acc.all[2] = 100; // lakes only
    [acc.all[3], acc.land[3], acc.held[3]] = [100, 100, 90];
    expect([...classTile(acc).subarray(0, 5)]).toEqual([CLASS.land, CLASS.sea, CLASS.water, CLASS.low, CLASS.unknown]);
});

test('fill levels at 1″: a tidal flat fills at its own height, a polder at its wall’s crest; a river is no path', () => {
    const { land, ocean, river } = MASK;
    // Each row: the ocean, a tidal flat (0.5 m, 1 m), a 4 m wall, a polder (−1 m, −1.5 m), dry land at 5 m
    const w = 7,
        h = 2;
    const m = new Uint8Array(w * h).fill(land);
    const v = new Float32Array(w * h).fill(5);
    for (let r = 0; r < h; r++) {
        m[r * w] = ocean;
        [v[r * w + 1], v[r * w + 2], v[r * w + 3], v[r * w + 4], v[r * w + 5]] = [0.5, 1, 4, -1, -1.5];
    }
    const fill = fillLevels(v, m, w, h);
    expect([...fill.subarray(0, w)]).toEqual([-Infinity, 0.5, 1, 4, 4, 4, 5]);
    // Low land beyond a river from the ocean: the sea never gets there
    const shut = fillLevels(Float32Array.from([0, 0, 0, -1]), Uint8Array.from([ocean, river, river, land]), 4, 1);
    expect([...shut]).toEqual([-Infinity, Infinity, Infinity, Infinity]);
});

test('a polder behind its wall: dry under a small wave, flooded across once the water tops the crest', () => {
    const w = 40;
    const ground = new Float32Array(w).fill(0.5);
    ground[0] = -5; // the sea
    const landLevel = new Float32Array(w).fill(0); // high water 0
    const gate = new Float32Array(w).fill(-Infinity);
    for (let x = 10; x < 30; x++) [ground[x], landLevel[x], gate[x]] = [-1, -1e9, 3]; // below the sea, behind a 3 m crest
    const flood = (level) => {
        const start = new Float32Array(w).fill(NaN);
        start[0] = level;
        return floodGrid({ ground, w, h: 1, highWater: landLevel, start, dx: 10, dy: 10, n: 0.017, gate });
    };
    const small = flood(2),
        great = flood(6);
    expect(small[5]).toBeGreaterThan(0); // the land before the wall
    expect(small[15]).toBe(0); // the polder stays dry
    expect(great[10]).toBeGreaterThan(4); // over the crest: deep inside
    expect(great[29]).toBeGreaterThan(0); // and on across the polder, below the crest by then
});

test('DeltaDTM’s cells go to the pixel holding their centre; one west of the tile counts nowhere', () => {
    const PX = 0.703125 / TILE; // a pixel of level 9
    const gebco = new Float32Array(TILE * TILE).fill(9);
    const acc = cellCounts();
    // Two pixels' worth of cells, 2 × 2 per pixel, from the tile's corner; one more column west of the tile
    const rx = PX / 2;
    const { land, ocean } = MASK;
    addCells(
        acc,
        { west: 95, north: 6, px: PX },
        {
            west: 95 - rx,
            north: 6,
            rx,
            ry: rx,
            w: 5,
            h: 2,
            v: [50, 1, 2, 3, 4, 50, 5, 6, 7, 8],
            m: [land, land, land, ocean, ocean, land, land, land, land, ocean],
        }
    );
    expect([acc.all[0], acc.land[0], acc.all[1], acc.ocean[1]]).toEqual([4, 4, 4, 3]);
    const g = mergeTile(gebco, acc);
    expect(g[0]).toBeCloseTo((1 + 2 + 5 + 6) / 4, 6); // the mean of its land cells
    expect(g[1]).toBe(-1); // 3 of its 4 cells ocean: sea
    expect([g[2], g[TILE]]).toEqual([9, 9]); // pixels without cells keep GEBCO's
});

/** A strip of land 10 m cells wide, the sea in its first column at `level` m. */
function strip({ ground = 0.5, level = 10, n = 0.025, w = 1500, ridge = null, highWater = 0 } = {}) {
    const h = 3;
    const g = new Float32Array(w * h).fill(ground);
    const start = new Float32Array(w * h).fill(NaN);
    for (let y = 0; y < h; y++) {
        g[y * w] = -5;
        start[y * w] = level;
        if (ridge) g[y * w + ridge.at] = ridge.height;
    }
    const depth = floodGrid({ ground: g, w, h, highWater, start, dx: 10, dy: 10, n });
    let last = 0;
    for (let x = 0; x < w; x++) if (depth[w + x] > 0) last = x;
    return { depth: depth.subarray(w, 2 * w), lastM: last * 10 };
}

test('flat ground floods as far as Hills & Mader say, the depth falling all the way', () => {
    const { depth, lastM } = strip();
    expect(Math.abs(lastM - maxInland(9.5, 0.025))).toBeLessThanOrEqual(10); // within a cell
    expect(depth[1]).toBeGreaterThan(depth[100]);
    expect(depth[100]).toBeGreaterThan(depth[180]);
    // Rougher land floods less far
    expect(strip({ n: 0.035 }).lastM).toBeLessThan(lastM);
});

test('a ridge above the water stops the flood; one below lets it pass shallower', () => {
    const high = strip({ ridge: { at: 50, height: 12 } });
    expect(high.lastM).toBe(490);
    const low = strip({ ridge: { at: 50, height: 5 } });
    const none = strip();
    expect(low.depth[60]).toBeGreaterThan(0);
    expect(low.depth[60]).toBeLessThan(none.depth[60]); // the shallow crossing cost more
    expect(low.lastM).toBeLessThanOrEqual(none.lastM);
});

test('the sea at high water is not flooded land: low ground under it stays sea', () => {
    // Ground at 0.5 m under a 1 m high water: all sea, nothing flooded
    expect(strip({ highWater: 1 }).lastM).toBe(0);
    // The same wave on top of high water reaches higher ground
    const dry = strip({ ground: 3, level: 4 });
    const tide = strip({ ground: 3, level: 6, highWater: 2 });
    expect(tide.lastM).toBeGreaterThan(dry.lastM);
});

test('the depth bands: clear below 0.3 m, then flat green, yellow from 1 m, red from 2 m — no blending', () => {
    expect(depthColour(0)).toEqual([0, 0, 0, 0]);
    expect(depthColour(0.15)).toEqual([0, 0, 0, 0]); // negligible risk: left clear
    expect(depthColour(0.3)).toEqual([...RAMP[0].rgb, 255]);
    expect(depthColour(0.99)).toEqual([...RAMP[0].rgb, 255]); // still green: no yellowish green
    expect(depthColour(1)).toEqual([...RAMP[1].rgb, 255]);
    expect(depthColour(1.99)).toEqual([...RAMP[1].rgb, 255]);
    expect(depthColour(2)).toEqual([...RAMP[2].rgb, 255]);
    expect(depthColour(9)).toEqual([...RAMP[2].rgb, 255]);
    // Depth bytes keep the marks exactly
    for (const d of [0.3, 1, 2]) expect(byteDepth(depthByte(d))).toBeCloseTo(d, 9);
    expect(depthByte(0.001)).toBe(1); // any water shows
});

test('a PNG tile decodes back to its pixels', () => {
    const w = 5,
        h = 3;
    const rgba = Uint8Array.from({ length: w * h * 4 }, (_, i) => (i * 37) % 256);
    const png = encodePNG(rgba, w, h);
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    // Walk the chunks, checking each CRC; inflate IDAT and undo the Sub filter
    let p = 8,
        idat = null;
    for (;;) {
        const len = png.readUInt32BE(p);
        const type = png.toString('latin1', p + 4, p + 8);
        expect(png.readUInt32BE(p + 8 + len)).toBe(zlib.crc32(png.subarray(p + 4, p + 8 + len)));
        if (type === 'IHDR')
            expect([png.readUInt32BE(p + 8), png.readUInt32BE(p + 12), png[p + 16], png[p + 17]]).toEqual([w, h, 8, 6]);
        if (type === 'IDAT') idat = png.subarray(p + 8, p + 8 + len);
        p += 12 + len;
        if (type === 'IEND') break;
    }
    const raw = zlib.inflateSync(idat);
    const out = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
        expect(raw[y * (w * 4 + 1)]).toBe(1);
        for (let i = 0; i < w * 4; i++)
            out[y * w * 4 + i] = (raw[y * (w * 4 + 1) + 1 + i] + (i >= 4 ? out[y * w * 4 + i - 4] : 0)) & 255;
    }
    expect([...out]).toEqual([...rgba]);
});

test('a parent tile keeps the deepest of each 2 × 2 block; no water, no tile', () => {
    expect(parentTile([null, null, null, null])).toBeNull();
    const kid = new Uint8Array(TILE * TILE);
    kid[0] = 5;
    kid[1] = 9;
    kid[TILE] = 7;
    kid[TILE * TILE - 1] = 3;
    const p = parentTile([null, kid, null, null]); // top-right quarter
    expect(p[TILE / 2]).toBe(9);
    expect(p[(TILE / 2 - 1) * TILE + TILE - 1]).toBe(3);
    expect(p[0]).toBe(0);
});
