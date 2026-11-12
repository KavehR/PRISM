/**
 * The tsunami solver (tools/tsunami/swe.mjs): on a flat 4,000 m ocean (a strip
 * around the Equator, walls at ±15°), a 1 m Gaussian hump runs out at √(g h),
 * keeps its volume, stays symmetric east–west, and does the same on one
 * thread or several; land stays dry and marks no arrival.
 */
import { test, expect } from '@playwright/test';
import { createSolver } from '../../tools/tsunami/swe.mjs';

const RES = 0.5;
const R = 6371000;
const DEG = Math.PI / 180;

/** A world strip of 0.5° cells, 15°S–15°N, all ocean 4,000 m deep unless `land` says otherwise. */
function strip(land = () => false) {
    const grid = { lon0: -180, lat0: -15, dlon: RES, dlat: RES, nx: 360 / RES, ny: 30 / RES };
    grid.elev = new Float32Array(grid.nx * grid.ny);
    const uplift = new Float32Array(grid.nx * grid.ny);
    for (let j = 0; j < grid.ny; j++) {
        for (let i = 0; i < grid.nx; i++) {
            const lon = grid.lon0 + (i + 0.5) * RES,
                lat = grid.lat0 + (j + 0.5) * RES;
            grid.elev[j * grid.nx + i] = land(lon, lat) ? 100 : -4000;
            const x = R * lon * DEG * Math.cos(lat * DEG),
                y = R * lat * DEG;
            uplift[j * grid.nx + i] = Math.exp(-(x * x + y * y) / (2 * 80000 * 80000));
        }
    }
    return { grid, uplift };
}

async function run(grid, uplift, workers, seconds) {
    const s = await createSolver(grid, { sponge: 0, workers, snap: 60 });
    s.setInitial(uplift);
    const v0 = s.volume();
    await s.run(seconds);
    const out = {
        dt: s.dt,
        v0,
        v1: s.volume(),
        eta: Float32Array.from(s.eta),
        arrival: Float32Array.from(s.arrival),
        h: s.h,
    };
    await s.dispose();
    return out;
}

test('a hump on a flat ocean runs out at √(g h), keeps its volume, symmetric, the same on 1 or 3 threads', async () => {
    const { grid, uplift } = strip();
    const one = await run(grid, uplift, 1, 3600);
    const three = await run(grid, uplift, 3, 3600);
    // The row just south of the Equator, eastward from the hump at 0°E
    const j = 15 / RES - 1,
        i0 = 180 / RES - 1;
    const row = three.eta.subarray(j * grid.nx, (j + 1) * grid.nx);
    let best = 0,
        at = 0;
    for (let k = 1; k < 40; k++) if (row[i0 + k] > best) [best, at] = [row[i0 + k], k];
    const crestKm = ((at - 0.5) * RES * DEG * R * Math.cos(0.25 * DEG)) / 1000;
    const expectedKm = (Math.sqrt(9.81 * 4000) * 3600) / 1000; // 713 km
    expect(Math.abs(crestKm - expectedKm)).toBeLessThan(RES * 111.2); // within a cell
    expect(Math.abs((three.v1 - three.v0) / three.v0)).toBeLessThan(1e-6);
    let asym = 0;
    for (let k = 1; k < 40; k++) asym = Math.max(asym, Math.abs(row[i0 + k] - row[i0 + 1 - k]));
    expect(asym).toBe(0);
    expect(one.eta).toEqual(three.eta);
});

test('land stays dry: no height, no arrival; the wave reflects off the coast', async () => {
    // A north–south wall of land from 5°E to 6°E
    const { grid, uplift } = strip((lon) => lon > 5 && lon < 6);
    const out = await run(grid, uplift, 2, 3600);
    let landEta = 0,
        landArrival = 0,
        landCells = 0;
    for (let c = 0; c < out.eta.length; c++) {
        if (out.h[c] > 0) continue;
        landCells++;
        if (out.eta[c] !== 0) landEta++;
        if (out.arrival[c] >= 0) landArrival++;
    }
    expect(landCells).toBeGreaterThan(0);
    expect([landEta, landArrival]).toEqual([0, 0]);
    // Volume still kept (the coast is a wall)
    expect(Math.abs((out.v1 - out.v0) / out.v0)).toBeLessThan(1e-6);
});
