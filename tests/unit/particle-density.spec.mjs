/**
 * A particle run's accumulation map (src/layers/particleDensity.js; Kaveh 2026-12-03, "Density map building up",
 * Examples > C3, Marine Litter Drift 2025): particles count where they are at the time shown, between their records
 * while afloat, where they died once dead, none before their release or past their last record; each particle's
 * mass spread by a Gaussian whose weights sum to one (the map keeps the mass); per km² by the cells' areas; its
 * colours on a log scale from clear below the floor, its scale from the 99.5th percentile.
 */
import { test, expect } from '@playwright/test';
import {
    accumulate,
    blur,
    densityAt,
    densityGrid,
    densityScale,
    densityTexels,
    niceAbove,
    particleAt,
} from '../../src/layers/particleDensity.js';

const DAY = 86400000;
const T0 = Date.UTC(2025, 0, 1);

/** Two particles of three daily records: the first afloat (5°E → 7°E), the second beached at its second record */
function run() {
    return {
        count: 2,
        steps: 3,
        lon: Float32Array.from([5, 6, 7, 10, 11, NaN]),
        lat: Float32Array.from([40, 40, 40, 35, 35.5, NaN]),
        start: Float64Array.from([T0, T0 + DAY]),
        stepMs: DAY,
        last: Int32Array.from([2, 1]),
        death: Int32Array.from([-1, 1]),
    };
}

test('a particle is between its records while afloat, where it died once dead, nowhere before or after', () => {
    const r = run();
    const at = [0, 0];
    expect(particleAt(r, 0, T0 - 1, at)).toBe(false);
    expect(particleAt(r, 0, T0 + 1.5 * DAY, at)).toBe(true);
    expect(at[0]).toBeCloseTo(6.5, 6);
    expect(particleAt(r, 0, T0 + 3 * DAY, at)).toBe(false); // past its last record, alive: gone
    expect(particleAt(r, 1, T0 + 10 * DAY, at)).toBe(true); // dead: stays where it died
    expect(at).toEqual([11, 35.5]);
});

test('the map keeps the particles’ mass: kg per km² times the cells’ areas sums to the particles shown', () => {
    const grid = densityGrid({ west: 0, east: 20, south: 30, north: 45 }, 0.25);
    expect(grid.nLon).toBe(80);
    expect(grid.nLat).toBe(60);
    // A cell's area shrinks northward with its width
    expect(grid.area[0]).toBeLessThan(grid.area[grid.nLat - 1]);
    const values = accumulate(grid, run(), T0 + 1.5 * DAY, null, 1000, 15);
    let kg = 0;
    for (let j = 0; j < grid.nLat; j++)
        for (let i = 0; i < grid.nLon; i++) kg += values[j * grid.nLon + i] * grid.area[j];
    expect(kg).toBeCloseTo(2000, 0);
    // Hidden particles do not count
    const one = accumulate(grid, run(), T0 + 1.5 * DAY, Uint8Array.from([1, 0]), 1000, 15);
    let kgOne = 0;
    for (let j = 0; j < grid.nLat; j++)
        for (let i = 0; i < grid.nLon; i++) kgOne += one[j * grid.nLon + i] * grid.area[j];
    expect(kgOne).toBeCloseTo(1000, 0);
    // The value under a particle is the highest around it
    expect(densityAt(grid, values, 6.5, 40)).toBeGreaterThan(densityAt(grid, values, 8, 40));
    expect(densityAt(grid, values, 25, 40)).toBeNaN();
});

test('the Gaussian keeps the sum and spreads a spike evenly both ways', () => {
    const n = 21;
    const v = new Float32Array(n * n);
    v[10 * n + 10] = 1;
    blur(v, n, n, 2);
    expect(v.reduce((s, x) => s + x, 0)).toBeCloseTo(1, 5);
    expect(v[10 * n + 12]).toBeCloseTo(v[12 * n + 10], 6);
    expect(v[10 * n + 10]).toBeGreaterThan(v[10 * n + 12]);
});

test('the scale: its top the 99.5th percentile rounded up to 1, 2 or 5 × 10ⁿ, its floor three decades under', () => {
    expect(niceAbove(147.8)).toBe(200);
    expect(niceAbove(4.1)).toBe(5);
    expect(niceAbove(1000)).toBe(1000);
    const values = Float32Array.from({ length: 1000 }, (_, i) => i + 1);
    expect(densityScale(values)).toEqual({ min: 1, max: 1000, peak: 1000 });
    expect(densityScale(new Float32Array(4))).toEqual({ min: 0.001, max: 1, peak: 0 });
});

test('the colours: clear below the floor, the ramp’s ends at the floor and the top, alpha up the log scale', () => {
    const lut = new Float32Array(256 * 3);
    for (let i = 0; i < 256; i++) lut.set([i / 255, 0, 1 - i / 255], i * 3);
    const texels = densityTexels(Float32Array.from([0, 1, 10, 100, 1000]), { min: 1, max: 100 }, lut, 1);
    const px = (k) => Array.from(texels.slice(k * 4, k * 4 + 4));
    expect(px(0)[3]).toBe(0);
    expect(px(1)[3]).toBe(0); // at the floor: clear
    expect(px(2)[0]).toBe(128); // halfway up the log scale
    expect(px(3)).toEqual([255, 0, 0, 255]);
    expect(px(4)).toEqual([255, 0, 0, 255]); // past the top: its colour
    expect(px(2)[3]).toBeGreaterThan(0);
    expect(px(2)[3]).toBeLessThan(255);
});
