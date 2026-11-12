/**
 * The tsunamis' origins (C6 World Tsunami Risk; tools/tsunami/origins.mjs and
 * src/modules/tsunami/fanShapes.js): each rupture's top edge drawn with the
 * side it dips under on the left, cut at the date line, its mechanism from
 * the rake; each wave's raster as the layer reads it (its planes, texels and
 * grid, what lies under a point) and its arrows. The fronts themselves:
 * tsunami-fronts.spec.mjs.
 */
import { test, expect } from '@playwright/test';
import {
    bearing,
    destination,
    eventName,
    magnitudeText,
    mechanismOf,
    ruptureTrace,
    splitAtDateline,
} from '../../tools/tsunami/origins.mjs';
import {
    arrowShape,
    boxGrid,
    fansAt,
    frontPlanes,
    frontTexels,
    unwrapLon,
} from '../../src/modules/tsunami/fanShapes.js';

test('a point at a distance and bearing, and back: the same distance and bearing', () => {
    const a = [142.5, 38.1];
    for (const [km, az] of [
        [205, 303],
        [1200, 57],
        [40, 180],
    ]) {
        const b = destination(a, km, az);
        const back = bearing(a, b);
        expect(back.km).toBeCloseTo(km, 6);
        expect(back.az).toBeCloseTo(az, 6);
    }
    // Across the date line the longitude wraps into −180…180
    expect(destination([179.5, 0], 200, 90)[0]).toBeLessThan(-178);
});

test("an earthquake's name: its zone and year, BC when negative; a potential one its zone alone", () => {
    expect(eventName({ zone: 'Japan Trench', year: 2011 })).toBe('Japan Trench 2011');
    expect(eventName({ zone: 'Gulf of Corinth (Helike)', year: -373 })).toBe('Gulf of Corinth (Helike) 373 BC');
    expect(eventName({ zone: 'Makran', year: null })).toBe('Makran');
});

test('a magnitude as the tooltips write it: always one decimal (Kaveh 2026-11-12, "Always one decimal")', () => {
    expect(magnitudeText(9)).toBe('Mw 9.0');
    expect(magnitudeText(8.3)).toBe('Mw 8.3');
    expect(magnitudeText(7)).toBe('Mw 7.0');
});

test('the mechanism from the rake: thrust 45°–135°, normal −135°–−45°, strike-slip between', () => {
    expect(mechanismOf(90)).toBe('thrust');
    expect(mechanismOf(45)).toBe('thrust');
    expect(mechanismOf(135)).toBe('thrust');
    expect(mechanismOf(450)).toBe('thrust');
    expect(mechanismOf(-90)).toBe('normal');
    expect(mechanismOf(0)).toBe('strike-slip');
    expect(mechanismOf(180)).toBe('strike-slip');
    expect(mechanismOf(-170)).toBe('strike-slip');
});

test('a line across the date line: two parts meeting at ±180, the long way round never drawn', () => {
    const parts = splitAtDateline([
        [179, 50],
        [-179, 52],
    ]);
    expect(parts).toEqual([
        [
            [179, 50],
            [180, 51],
        ],
        [
            [-180, 51],
            [-179, 52],
        ],
    ]);
    // Continuous longitudes past 180 wrap the same way
    expect(
        splitAtDateline([
            [178, 0],
            [182, 4],
        ])
    ).toEqual([
        [
            [178, 0],
            [180, 2],
        ],
        [
            [-180, 2],
            [-178, 4],
        ],
    ]);
    // A line that stays on one side is one part
    expect(
        splitAtDateline([
            [10, 0],
            [12, 1],
        ])
    ).toEqual([
        [
            [10, 0],
            [12, 1],
        ],
    ]);
});

test("a rupture's trace: its shallowest row's top edge, drawn against the strike (the side it dips under on the left)", () => {
    // Strike north, dipping east: a shallow row (10 km) and a deep one (25 km) 40 km down-dip
    const f = (lat, lon, depth) => ({ lon, lat, depth, strike: 0, dip: 20, rake: 90, length: 50, width: 40, slip: 5 });
    const subfaults = [];
    for (const lat of [37, 37.45, 37.9, 38.35]) subfaults.push(f(lat, 143, 10), f(lat, 143.45, 25));
    const { trace, strike, rake } = ruptureTrace(subfaults);
    expect(strike).toBeCloseTo(0, 6);
    expect(mechanismOf(rake)).toBe('thrust');
    // North to south: walking it, east (where the plate goes under) is on the left
    expect(trace[0][1]).toBeGreaterThan(trace.at(-1)[1]);
    // The top edge lies up the dip (west) of the shallow row's centres, never on the deep row
    for (const [lon] of trace) expect(lon).toBeLessThan(143);
    // As long as the rupture: its ends half a sub-fault beyond the outer centres
    expect(trace[0][1]).toBeGreaterThan(38.35);
    expect(trace.at(-1)[1]).toBeLessThan(37);
});

/** A wave's raster: `cols` × `rows` cells over `box`, its planes filled cell by cell (rows from the north). */
function raster(box, cols, rows, cells) {
    const n = cols * rows;
    const front = { cols, rows };
    for (const name of ['along', 'shape', 'moved', 'way']) front[name] = new Uint8Array(n);
    for (const [ri, rj, values] of cells)
        for (const [name, v] of Object.entries(values)) front[name][rj * cols + ri] = v;
    return { box, front };
}

test("a wave's planes in the fronts file: from its offset, one after another; its texels interleave them", () => {
    // Two waves, 3 × 2 and 2 × 1 cells, their planes back to back
    const buffer = new ArrayBuffer(3 * 2 * 4 + 2 * 1 * 4);
    const bytes = new Uint8Array(buffer);
    bytes.forEach((_, i) => (bytes[i] = i));
    const first = frontPlanes(buffer, { size: [3, 2], offset: 0 });
    const second = frontPlanes(buffer, { size: [2, 1], offset: 24 });
    expect([first.cols, first.rows]).toEqual([3, 2]);
    expect([...first.along]).toEqual([0, 1, 2, 3, 4, 5]);
    expect([...first.shape]).toEqual([6, 7, 8, 9, 10, 11]);
    expect([...first.moved]).toEqual([12, 13, 14, 15, 16, 17]);
    expect([...first.way]).toEqual([18, 19, 20, 21, 22, 23]);
    expect([...second.way]).toEqual([30, 31]);
    // A texel per cell: along, shape, moved, way
    expect([...frontTexels(second)]).toEqual([24, 26, 28, 30, 25, 27, 29, 31]);
});

test('a grid over a box: its first row on the north edge (texture row 0), the last on the south', () => {
    const g = boxGrid([10, -2, 14, 2], 2, 1);
    expect(g.lonLat.length).toBe(6 * 2);
    expect(g.index.length).toBe(2 * 1 * 6);
    // North-west corner: u 0, v 0; south-east: u 1, v 1
    expect([g.lonLat[0], g.lonLat[1], g.uv[0], g.uv[1]]).toEqual([10, 2, 0, 0]);
    expect([g.lonLat[10], g.lonLat[11], g.uv[10], g.uv[11]]).toEqual([14, -2, 1, 1]);
    expect(Math.max(...g.index)).toBe(5);
    // One cell: a quad
    expect(boxGrid([0, 0, 1, 1]).lonLat.length).toBe(8);
});

test('the waves over a point (its tooltip): inside a shape past its clear start, or on its moved plate; the reddest first', () => {
    // 4 × 2 cells of 1° over 0–4°E, 0–2°N; row 0 the northern one
    const a = raster([0, 0, 4, 2], 4, 2, [
        [1, 0, { shape: 255, way: 200 }], // 1–2°E, 1–2°N
        [2, 0, { shape: 255, way: 20 }], // 2–3°E: near its plate, all but clear
        [3, 1, { shape: 100, way: 255 }], // 3–4°E, 0–1°N: the shape's faded edge
        [0, 1, { moved: 255 }], // 0–1°E, 0–1°N: the moved plate
    ]);
    const b = raster([1, 1, 2, 2], 1, 1, [[0, 0, { shape: 255, way: 100 }]]);
    expect(fansAt([a], 1.5, 1.5, 0.15)).toEqual([{ index: 0, along: 200 / 255 }]);
    expect(fansAt([a], 2.5, 1.5, 0.15)).toEqual([]);
    expect(fansAt([a], 2.5, 1.5, 0)).toEqual([{ index: 0, along: 20 / 255 }]);
    expect(fansAt([a], 3.5, 0.5, 0)).toEqual([]);
    expect(fansAt([a], 0.5, 0.5, 0.15).map((f) => f.index)).toEqual([0]);
    expect(fansAt([a], 4.5, 1.5, 0)).toEqual([]);
    expect(fansAt([a], 1.5, 2.5, 0)).toEqual([]);
    // Two over the point: the one nearer its coast (the redder) first
    expect(fansAt([b, a], 1.5, 1.5, 0.15).map((f) => f.index)).toEqual([1, 0]);
    // Across the date line (its box east past 180°), whichever side the point is given on
    const dateline = raster([178, -1, 182, 1], 4, 2, [[2, 0, { shape: 255, way: 255 }]]);
    expect(fansAt([dateline], -179.5, 0.5, 0)).toEqual([{ index: 0, along: 1 }]);
    expect(fansAt([dateline], 180.5, 0.5, 0)).toEqual([{ index: 0, along: 1 }]);
    expect(unwrapLon(-179, 179)).toBe(181);
});

test('an arrow points along its bearing: its tip ahead of its tail', () => {
    const east = arrowShape({ at: [10, 45], az: 90, km: 100 });
    expect(east.lonLat.length).toBe(14);
    expect(east.index).toEqual([0, 1, 2, 0, 2, 3, 4, 5, 6]);
    const tip = [east.lonLat[10], east.lonLat[11]];
    const tail = [(east.lonLat[0] + east.lonLat[6]) / 2, (east.lonLat[1] + east.lonLat[7]) / 2];
    expect(tip[0]).toBeGreaterThan(tail[0]);
    expect(tip[1]).toBeCloseTo(45, 6);
    // 100 km long: half ahead of its centre, half behind
    expect(bearing([10, 45], tip).km).toBeCloseTo(50, 0);
    const north = arrowShape({ at: [10, 45], az: 0, km: 100 });
    expect(north.lonLat[11]).toBeGreaterThan(45);
});
