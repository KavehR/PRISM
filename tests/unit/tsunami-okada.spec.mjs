/**
 * The sea floor's displacement by an earthquake (tools/tsunami/okada.mjs):
 * Okada (1985), checked against the paper's own "Checklist for numerical
 * calculations" (Table 2, λ = μ, in units of the slip), then on a geographic
 * thrust: uplift over the shallow part of the fault, subsidence landward.
 */
import { test, expect } from '@playwright/test';
import { addUplift, okadaLocal, subfaultDisplacement } from '../../tools/tsunami/okada.mjs';

// Okada (1985) Table 2, finite rectangular sources (cases 2, 3 and 4): [ux, uy, uz]
const TABLE_2 = [
    {
        name: 'case 2',
        at: { x: 2, y: 3, d: 4, dip: 70, L: 3, W: 2 },
        strike: [-8.689e-3, -4.298e-3, -2.747e-3],
        dip: [-4.682e-3, -3.527e-2, -3.564e-2],
        tensile: [-2.66e-4, +1.056e-2, +3.214e-3],
    },
    {
        name: 'case 3',
        at: { x: 0, y: 0, d: 4, dip: 90, L: 3, W: 2 },
        strike: [0, +5.253e-3, 0],
        dip: [0, 0, 0],
        tensile: [+1.223e-2, 0, -1.606e-2],
    },
    {
        name: 'case 4',
        at: { x: 0, y: 0, d: 4, dip: -90, L: 3, W: 2 },
        strike: [0, -1.303e-3, 0],
        dip: [0, 0, 0],
        tensile: [+3.507e-3, 0, -7.74e-3],
    },
];

/** Equal to the table's four significant digits (half a unit of the last one), or both zero. */
function matches(got, want) {
    return Math.abs(got - want) <= Math.max(Math.abs(want) * 6e-4, 1e-9);
}

test("Okada (1985): the paper's Table 2, strike-slip, dip-slip and tensile, to its four digits", () => {
    const misses = [];
    for (const c of TABLE_2) {
        const { x, y, d, dip, L, W } = c.at;
        const sources = { strike: [1, 0, 0], dip: [0, 1, 0], tensile: [0, 0, 1] };
        for (const [kind, [U1, U2, U3]] of Object.entries(sources)) {
            const u = okadaLocal(x, y, d, dip, L, W, U1, U2, U3);
            const got = [u.ux, u.uy, u.uz];
            got.forEach((v, i) => {
                if (!matches(v, c[kind][i]))
                    misses.push(`${c.name} ${kind} u${'xyz'[i]}: ${v.toExponential(4)} ≠ ${c[kind][i]}`);
            });
        }
    }
    expect(misses).toEqual([]);
});

test('a thrust under the sea: uplift over its shallow part, subsidence landward, nothing far away', () => {
    // A subduction thrust striking north, dipping 15° east (under the land to its east), 10 m of slip
    const f = { lon: 140, lat: 38, depth: 20, strike: 0, dip: 15, rake: 90, slip: 10, length: 200, width: 100 };
    const uz = (dKmEast) =>
        subfaultDisplacement(f, f.lon + dKmEast / (111.195 * Math.cos(38 * (Math.PI / 180))), f.lat).uz;
    // The top edge's surface projection lies 48 km west of the centroid (50 km × cos 15°)
    const profile = [-150, -60, -40, 0, 40, 80, 400].map((d) => [d, +uz(d).toFixed(2)]);
    const at = Object.fromEntries(profile);
    expect(at[-40]).toBeGreaterThan(2); // over the shallow part: metres of uplift
    expect(at[0]).toBeGreaterThan(1);
    expect(at[80]).toBeLessThan(-0.3); // beyond the deep edge, landward: subsidence
    expect(Math.abs(at[400])).toBeLessThan(0.05); // far: almost nothing
    expect(Math.abs(at[-150])).toBeLessThan(0.3); // seaward of the trench: little
});

test('a grid of the sea floor gets the uplift where the fault lies, across the date line too', () => {
    // A world-wide row of 0.1° cells from 180°W, 30°N–50°N
    const grid = { lon0: -180, lat0: 30, dlon: 0.1, dlat: 0.1, nx: 3600, ny: 200, data: new Float32Array(3600 * 200) };
    // Dipping east from 179.5°E: its deep, landward side lies past the date line
    const f = { lon: 179.5, lat: 40, depth: 15, strike: 0, dip: 20, rake: 90, slip: 5, length: 100, width: 50 };
    addUplift(grid, f);
    let max = -Infinity,
        at = null;
    for (let j = 0; j < grid.ny; j++) {
        for (let i = 0; i < grid.nx; i++) {
            const v = grid.data[j * grid.nx + i];
            if (v > max) [max, at] = [v, [grid.lon0 + (i + 0.5) * grid.dlon, grid.lat0 + (j + 0.5) * grid.dlat]];
        }
    }
    expect(max).toBeGreaterThan(1);
    // The uplift over its shallow part, west of the centroid
    expect(Math.abs(at[1] - 40)).toBeLessThan(0.6);
    expect(at[0]).toBeGreaterThan(178.5);
    expect(at[0]).toBeLessThan(179.6);
    // Past the date line (180°W–178°W, row 40°N): displaced too
    const row = Math.round((40 - grid.lat0) / grid.dlat);
    const past = grid.data.subarray(row * grid.nx, row * grid.nx + 20);
    expect(past.some((v) => Math.abs(v) > 1e-3)).toBe(true);
    // Far away (the other side of the Earth), untouched
    expect(grid.data[row * grid.nx + 1800]).toBe(0);
});
