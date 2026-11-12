/**
 * swe.mjs — The tsunami solver (C6 World Tsunami Risk, phase 3): the linear
 * shallow-water equations on the sphere over a grid of GEBCO elevations
 * (grid.mjs), started from the sea floor's uplift (okada.mjs), as tsunami
 * models propagate across oceans (TUNAMI-N1, COMCOT, MOST). A tsunami runs at
 * √(g h): about 200 m/s over 4 km of ocean, an ocean crossed in hours.
 *
 * Linear and frictionless, without Coriolis: the offshore heights hold; the
 * coast is a wall (cells shallower than hDry are land) and the coastal heights
 * come from the offshore ones later (Green's law). Longitudes wrap; the
 * northern and southern edges absorb what reaches them (a sponge). Workers
 * share the arrays (swe-worker.mjs), a band of rows each.
 *
 * @license MIT
 */
import os from 'node:os';
import { Worker } from 'node:worker_threads';

const G = 9.81;
const R = 6371000;
const DEG = Math.PI / 180;

/**
 * @param {{lon0: number, lat0: number, dlon: number, dlat: number, nx: number, ny: number, elev: Float32Array}} grid
 * @param {Object} [o]
 * @param {number} [o.hDry=5] - Shallower than this (m): land
 * @param {number} [o.sponge=2] - Width of the absorbing edges, degrees of latitude (0: walls)
 * @param {number} [o.workers] - Threads (default: the cores less two)
 * @param {number} [o.cfl=0.9] - Fraction of the stable time step
 * @param {number} [o.snap] - Seconds the time step divides exactly (frames at whole multiples)
 * @param {number} [o.threshold=0.01] - Height (m) that marks a wave's arrival
 */
export async function createSolver(grid, { hDry = 5, sponge = 2, workers, cfl = 0.9, snap, threshold = 0.01 } = {}) {
    const { nx, ny, lat0, dlon, dlat, elev } = grid;
    const n = nx * ny;
    const sab = () => new SharedArrayBuffer(n * 4);
    const buffers = {
        h: sab(),
        eta: sab(),
        M: sab(),
        N: sab(),
        hM: sab(),
        hN: sab(),
        etaMax: sab(),
        arrival: sab(),
        sync: new SharedArrayBuffer(8),
    };
    const h = new Float32Array(buffers.h);
    const hM = new Float32Array(buffers.hM);
    const hN = new Float32Array(buffers.hN);
    for (let c = 0; c < n; c++) h[c] = elev[c] < -hDry ? -elev[c] : 0;

    // Faces open between two wet cells; the north face of the last row is a wall
    const wetInRow = new Float64Array(ny);
    const hMaxRow = new Float64Array(ny);
    for (let j = 0; j < ny; j++) {
        const row = j * nx;
        for (let i = 0; i < nx; i++) {
            const c = row + i;
            const hc = h[c];
            if (hc <= 0) continue;
            wetInRow[j]++;
            if (hc > hMaxRow[j]) hMaxRow[j] = hc;
            const e = i === nx - 1 ? row : c + 1;
            if (h[e] > 0) hM[c] = (hc + h[e]) / 2;
            if (j < ny - 1 && h[c + nx] > 0) hN[c] = (hc + h[c + nx]) / 2;
        }
    }

    // The stable step: Δt ≤ 1 / (√(g h) √(1/Δx² + 1/Δy²)), its smallest over the rows
    const dLam = dlon * DEG,
        dPhi = dlat * DEG;
    const dy = R * dPhi;
    let rate = 0;
    const cosC = new Float64Array(ny);
    for (let j = 0; j < ny; j++) {
        cosC[j] = Math.cos((lat0 + (j + 0.5) * dlat) * DEG);
        const dx = R * cosC[j] * dLam;
        if (hMaxRow[j] > 0) rate = Math.max(rate, Math.sqrt(G * hMaxRow[j]) * Math.sqrt(1 / (dx * dx) + 1 / (dy * dy)));
    }
    let dt = cfl / rate;
    if (snap) dt = snap / Math.ceil(snap / dt);

    // Per row: the coefficients of both halves, and the sponge
    const rows = {
        bM: new Float64Array(ny),
        bN: new Float64Array(ny),
        cosN: new Float64Array(ny),
        aM: new Float64Array(ny),
        damp: new Float64Array(ny).fill(1),
        aN: (G * dt) / (R * dPhi),
    };
    const sigmaMax = 0.01; // s⁻¹ at the edge: a wave across 2° of sponge (~20 min) is gone
    const spongeRows = Math.round(sponge / dlat);
    for (let j = 0; j < ny; j++) {
        rows.bM[j] = dt / (R * cosC[j] * dLam);
        rows.bN[j] = dt / (R * cosC[j] * dPhi);
        rows.cosN[j] = Math.cos((lat0 + (j + 1) * dlat) * DEG);
        rows.aM[j] = (G * dt) / (R * cosC[j] * dLam);
        const edge = Math.min(j, ny - 1 - j);
        if (edge < spongeRows) {
            const r = 1 - edge / spongeRows;
            rows.damp[j] = Math.exp(-sigmaMax * dt * r * r);
        }
    }

    // Bands of rows, balanced by their wet cells
    const count = Math.max(1, Math.min(workers ?? os.cpus().length - 2, ny));
    const totalWet = wetInRow.reduce((a, b) => a + b, 0) || 1;
    const bands = [];
    let j0 = 0,
        acc = 0;
    for (let j = 0; j < ny; j++) {
        acc += wetInRow[j] + nx * 0.05; // land rows cost a little too
        if (bands.length < count - 1 && acc >= ((bands.length + 1) * (totalWet + ny * nx * 0.05)) / count) {
            bands.push([j0, j + 1]);
            j0 = j + 1;
        }
    }
    bands.push([j0, ny]);
    const pool = bands.map(
        ([b0, b1]) =>
            new Worker(new URL('./swe-worker.mjs', import.meta.url), {
                workerData: { nx, j0: b0, j1: b1, nWorkers: bands.length, buffers, rows },
            })
    );

    // One answer per worker per chunk; a worker's error fails the run
    const waiting = new Array(pool.length).fill(null);
    let failure = null;
    pool.forEach((w, k) => {
        w.on('message', () => {
            const r = waiting[k];
            waiting[k] = null;
            r?.resolve();
        });
        w.on('error', (err) => {
            failure = err;
            for (const r of waiting) r?.reject(err);
        });
    });
    const runChunk = (steps) =>
        Promise.all(
            pool.map(
                (w, k) =>
                    new Promise((resolve, reject) => {
                        if (failure) return reject(failure);
                        waiting[k] = { resolve, reject };
                        w.postMessage({ steps, step0: step, dt, threshold });
                    })
            )
        );

    const eta = new Float32Array(buffers.eta);
    const M = new Float32Array(buffers.M);
    const N = new Float32Array(buffers.N);
    const etaMax = new Float32Array(buffers.etaMax);
    const arrival = new Float32Array(buffers.arrival);
    let step = 0;

    const solver = {
        grid,
        dt,
        h,
        eta,
        etaMax,
        arrival,
        workers: pool.length,
        wet: totalWet,
        /** Simulated seconds so far. */
        get time() {
            return step * dt;
        },
        /** The sea surface at time 0: the uplift (m) over the sea, nothing over land; at rest. */
        setInitial(uplift) {
            for (let c = 0; c < n; c++) {
                const e = h[c] > 0 ? uplift[c] : 0;
                eta[c] = e;
                etaMax[c] = e;
                arrival[c] = e > threshold || e < -threshold ? 0 : -1;
            }
            M.fill(0);
            N.fill(0);
            step = 0;
        },
        /**
         * Run on: `seconds` more of simulated time, in chunks of `frameEvery` seconds
         * (onFrame(time, eta) after each, the workers idle), else of up to 400 steps.
         */
        async run(seconds, { frameEvery = 0, onFrame } = {}) {
            const total = Math.round(seconds / dt);
            const chunk = frameEvery > 0 ? Math.max(1, Math.round(frameEvery / dt)) : 400;
            for (let done = 0; done < total; ) {
                const steps = Math.min(chunk, total - done);
                await runChunk(steps);
                step += steps;
                done += steps;
                if (onFrame) await onFrame(step * dt, eta);
            }
        },
        /** The sea's volume above rest (m³): conserved between walls. */
        volume() {
            let v = 0;
            for (let j = 0; j < ny; j++) {
                const area = R * R * cosC[j] * dLam * dPhi;
                let s = 0;
                for (let i = 0, c = j * nx; i < nx; i++, c++) s += eta[c];
                v += s * area;
            }
            return v;
        },
        async dispose() {
            await Promise.all(pool.map((w) => w.terminate()));
        },
    };
    return solver;
}
