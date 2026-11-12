/**
 * The tsunamis' fronts (C6 World Tsunami Risk; Kaveh 2026-11-12, "C: real
 * wave speed"; tools/tsunami/fronts.mjs): a long wave's travel times over the
 * sea at √(g h), around land and never through a corner of it, across the
 * date line; the moved plate whole; one earthquake's shape, fronts and arrows
 * toward the coast it floods.
 */
import { test, expect } from '@playwright/test';
import {
    FRONTS,
    PLANES,
    frontsWorld,
    morph,
    travelSearch,
    travelTimes,
    waveFronts,
} from '../../tools/tsunami/fronts.mjs';
import { coastCells } from '../../tools/tsunami/run.mjs';

const G = 9.81;
const KM_PER_DEG = 6371.0088 * (Math.PI / 180);

/** A grid of 2′ cells from (lon0, lat0), `elev(i, j)` metres (rows from the south). */
function grid(nx, ny, elev, lon0 = 0, lat0 = -2) {
    const data = new Float32Array(nx * ny);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) data[j * nx + i] = elev(i, j);
    return { lon0, lat0, dlon: 1 / 30, dlat: 1 / 30, nx, ny, elev: data };
}

/** Depths as the solver reads them: shallower than 5 m is land. */
const depths = (g) => Float32Array.from(g.elev, (v) => (v < -5 ? -v : 0));

test('a long wave crosses a flat ocean at √(g h), within 3 % in every direction (16 neighbours)', () => {
    const g = grid(120, 120, () => -4000);
    const h = depths(g);
    const c = 60 * 120 + 60;
    const { T } = travelTimes(g, h, [[c, 0]], { limit: 900 });
    const speed = Math.sqrt(G * 4000);
    // Cells of 2′ at the equator: 3.706 km each way
    const km = KM_PER_DEG / 30;
    for (const [di, dj] of [
        [30, 0],
        [0, 30],
        [30, 30],
        [30, 15],
        [30, 8],
        [-25, 20],
        [12, -30],
    ]) {
        const t = T[(60 + dj) * 120 + 60 + di];
        const exact = (Math.hypot(di, dj) * km * 1000) / speed;
        expect(t / exact).toBeGreaterThanOrEqual(0.995);
        expect(t / exact).toBeLessThan(1.03);
    }
});

test('around an island, never across it: land gets no time, the sea behind it a longer one', () => {
    const island = (i, j) => Math.hypot(i - 80, j - 60) <= 8;
    const g = grid(120, 120, (i, j) => (island(i, j) ? 30 : -4000));
    const h = depths(g);
    const { T } = travelTimes(g, h, [[60 * 120 + 60, 0]], { limit: 900 });
    expect(T[60 * 120 + 80]).toBe(Infinity);
    const behind = T[60 * 120 + 95];
    const straight = (((35 * KM_PER_DEG) / 30) * 1000) / Math.sqrt(G * 4000);
    expect(behind).toBeGreaterThan(straight * 1.01);
    // Beside the island, in the open, the time is the straight one
    expect(T[85 * 120 + 60] / ((25 * KM_PER_DEG * 1000) / 30 / Math.sqrt(G * 4000))).toBeLessThan(1.03);
});

test('no corner of land cut: a diagonal wall of single cells holds the wave', () => {
    // The wall from corner to corner, land at both sides (no way round)
    const g = grid(80, 80, (i, j) => (i === j || i === 0 || i === 79 ? 30 : -4000));
    const h = depths(g);
    const { T } = travelTimes(g, h, [[10 * 80 + 40, 0]]);
    let reached = 0;
    for (let j = 0; j < 80; j++) for (let i = 1; i < j; i++) if (Number.isFinite(T[j * 80 + i])) reached++;
    expect(reached).toBe(0);
    // Its own side fills
    expect(Number.isFinite(T[5 * 80 + 70])).toBe(true);
});

test('across the date line: the next cell east of 180° is a step away, not the way round the world', () => {
    const g = grid(10800, 6, () => -4000, -180, 0);
    const h = depths(g);
    const { T } = travelTimes(g, h, [[3 * 10800 + 10799, 0]], { limit: 120 });
    const step = (KM_PER_DEG * 1000) / 30 / Math.sqrt(G * 4000);
    expect(T[3 * 10800 + 2] / (3 * step)).toBeCloseTo(1, 2);
});

test('a search resumed gives the times of one run straight through', () => {
    const g = grid(90, 90, (i, j) => (Math.hypot(i - 50, j - 40) < 6 ? 10 : -3000 - 20 * i));
    const h = depths(g);
    const once = travelTimes(g, h, [[20 * 90 + 20, 0]]).T;
    const s = travelSearch(g, h, [[20 * 90 + 20, 0]]);
    s.run(200);
    s.run(600);
    s.run();
    expect(Array.from(s.T)).toEqual(Array.from(once));
});

test('a mask grown, shrunk, closed: a narrow gap filled, a lone cell gone', () => {
    const w = 9,
        h = 5;
    const mask = new Uint8Array(w * h);
    // Two blocks of 3 × 3 two cells apart
    for (let y = 1; y < 4; y++) for (const x of [1, 2, 3, 6, 7, 8]) if (x < w) mask[y * w + x] = 1;
    const closed = morph(morph(mask, w, h, 2, 1), w, h, 2, 0);
    for (const x of [4, 5]) expect(closed[2 * w + x]).toBe(1);
    // A lone cell: grown to 3 × 3, shrunk away
    const one = new Uint8Array(w * h);
    one[2 * w + 4] = 1;
    expect(morph(one, w, h, 1, 1).reduce((s, v) => s + v, 0)).toBe(9);
    expect(morph(one, w, h, 1, 0).reduce((s, v) => s + v, 0)).toBe(0);
});

/** A sea 4,000 m deep from 4°S to 2.5°N, land north of it and on its two sides; a thrust at 1°S. */
function oneQuake() {
    const g = grid(240, 240, (i, j) => (j >= 195 || i === 0 || i === 239 ? 50 : -4000), 0, -4);
    const world = frontsWorld(g, coastCells(g, depths(g)));
    const subfaults = [
        { lon: 4, lat: -1.2, depth: 15, strike: 90, dip: 15, rake: 90, length: 100, width: 40, slip: 5 },
    ];
    const trace = [
        [4.45, -1.03],
        [3.55, -1.03],
    ];
    // The coast it floods worst: the stretch facing it, 3–5°E
    const cells = [];
    world.coast.forEach((c, q) => {
        const i = c % g.nx,
            j = (c - i) / g.nx;
        const lon = g.lon0 + (i + 0.5) * g.dlon,
            lat = g.lat0 + (j + 0.5) * g.dlat;
        if (lat > 2 && lon >= 3 && lon <= 5) cells.push({ q, lon, lat, shore: 3 });
    });
    return { g, world, subfaults, trace, cells };
}

test("one earthquake's wave: from its moved plate to its coast, around it nothing; each plane where it should be", () => {
    const { world, subfaults, trace, cells } = oneQuake();
    expect(cells.length).toBeGreaterThan(50);
    const r = waveFronts(world, subfaults, trace, cells);
    expect(r).not.toBeNull();
    const [cols, rows] = r.size;
    const [west, south, east, north] = r.box;
    expect(r.planes.length).toBe(cols * rows * PLANES);
    expect((east - west) / cols).toBeCloseTo(1 / 30, 9);
    const read = (lon, lat) => {
        const ri = Math.floor(((lon - west) / (east - west)) * cols),
            rj = Math.floor(((north - lat) / (north - south)) * rows);
        if (ri < 0 || rj < 0 || ri >= cols || rj >= rows) return { along: 0, shape: 0, moved: 0, way: 0 };
        const q = rj * cols + ri,
            n = cols * rows;
        return { along: r.planes[q], shape: r.planes[n + q], moved: r.planes[2 * n + q], way: r.planes[3 * n + q] };
    };
    // About 380 km of 4,000 m deep water (198 m/s): half an hour, less the plate's width
    expect(r.minutes).toBeGreaterThan(15);
    expect(r.minutes).toBeLessThan(40);
    // Between the plate and the coast: in the shape, on its way
    const mid = read(4, 1);
    expect(mid.shape).toBeGreaterThan(128);
    expect(mid.way / 255).toBeGreaterThan(0.2);
    expect(mid.way / 255).toBeLessThan(0.95);
    expect(mid.along).toBeGreaterThan(0);
    // Off the coast: nearly there; farther along than midway
    const near = read(4, 2.4);
    expect(near.way / 255).toBeGreaterThan(0.75);
    expect(near.along).toBeGreaterThan(mid.along);
    // The plate: moved, its fronts start there
    let moved = 0;
    for (let lat = -1.6; lat <= -0.6; lat += 0.05) moved = Math.max(moved, read(4, lat).moved);
    expect(moved).toBe(255);
    // Behind the fault, and far to the side of its coast: no wave
    expect(read(4, -3.5).shape).toBe(0);
    expect(read(0.8, 1).shape).toBe(0);
    expect(read(7.2, 1).shape).toBe(0);
    // Under the land's edge, a little: no gap along the coast
    expect(read(4, 2.52).shape).toBeGreaterThan(0);
    // Three or four arrows, on the sea, pointing to the coast (north)
    expect([3, 4]).toContain(r.arrows.length);
    for (const a of r.arrows) {
        expect(a.at[1]).toBeLessThan(2.5);
        expect(a.at[1]).toBeGreaterThan(-1);
        expect(Math.min(a.az, 360 - a.az)).toBeLessThan(60);
        expect(a.km).toBeGreaterThanOrEqual(15);
    }
    // Its searches cleared for the next earthquake
    expect(world.Tf.every((t) => t === Infinity)).toBe(true);
    expect(world.Tb.every((t) => t === Infinity)).toBe(true);
});

test('no coast to reach (none worst there, too low, too far): no wave', () => {
    const { world, subfaults, trace, cells } = oneQuake();
    expect(waveFronts(world, subfaults, trace, [])).toBeNull();
    expect(
        waveFronts(
            world,
            subfaults,
            trace,
            cells.map((c) => ({ ...c, shore: 0.5 }))
        )
    ).toBeNull();
    expect(waveFronts(world, subfaults, trace, cells, { maxKm: 200 })).toBeNull();
    expect(FRONTS.maxKm).toBe(1500);
});
