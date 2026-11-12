/**
 * swe-worker.mjs — One band of rows of the tsunami solver (swe.mjs): the
 * linear shallow-water equations on the sphere, staggered (Arakawa C) and
 * leapfrogged as TUNAMI-N1 / COMCOT do (Imamura; Liu et al.): the surface η at
 * cell centres from the fluxes, then the fluxes M (east faces) and N (north
 * faces) from the new surface. Workers share the arrays and meet at a barrier
 * between the two halves of each step.
 *
 * @license MIT
 */
import { parentPort, workerData } from 'node:worker_threads';

const { nx, j0, j1, nWorkers, buffers, rows } = workerData;
const f32 = (b) => new Float32Array(b);
const h = f32(buffers.h);
const eta = f32(buffers.eta);
const M = f32(buffers.M);
const N = f32(buffers.N);
const hM = f32(buffers.hM);
const hN = f32(buffers.hN);
const etaMax = f32(buffers.etaMax);
const arrival = f32(buffers.arrival);
const sync = new Int32Array(buffers.sync); // [arrived, generation]
const bM = new Float64Array(rows.bM); // dt / (R cos φ dλ)
const bN = new Float64Array(rows.bN); // dt / (R cos φ dφ)
const cosN = new Float64Array(rows.cosN); // cos φ at the row's north face
const aM = new Float64Array(rows.aM); // g dt / (R cos φ dλ)
const damp = new Float64Array(rows.damp); // sponge: 1 inside the domain
const aN = rows.aN; // g dt / (R dφ)

/** All workers meet here (a sense-reversing barrier on shared memory). */
function barrier() {
    const gen = Atomics.load(sync, 1);
    if (Atomics.add(sync, 0, 1) === nWorkers - 1) {
        Atomics.store(sync, 0, 0);
        Atomics.add(sync, 1, 1);
        Atomics.notify(sync, 1);
    } else {
        while (Atomics.load(sync, 1) === gen) Atomics.wait(sync, 1, gen);
    }
}

/** The surface from the fluxes: η −= Δt/(R cos φ) · (∂M/∂λ + ∂(N cos φ)/∂φ). */
function surface(t, threshold) {
    for (let j = j0; j < j1; j++) {
        const row = j * nx;
        const rowS = row - nx;
        const bm = bM[j],
            bn = bN[j],
            cn = cosN[j],
            cs = j > 0 ? cosN[j - 1] : 0,
            dmp = damp[j];
        for (let i = 0; i < nx; i++) {
            const c = row + i;
            if (h[c] <= 0) continue;
            const mw = i === 0 ? M[row + nx - 1] : M[c - 1];
            const ns = j > 0 ? N[rowS + i] : 0;
            let e = eta[c] - bm * (M[c] - mw) - bn * (N[c] * cn - ns * cs);
            if (dmp !== 1) e *= dmp;
            eta[c] = e;
            if (e > etaMax[c]) etaMax[c] = e;
            if (arrival[c] < 0 && (e > threshold || e < -threshold)) arrival[c] = t;
        }
    }
}

/** The fluxes from the surface: M −= g h Δt/(R cos φ) ∂η/∂λ, N −= g h Δt/R ∂η/∂φ (closed faces stay 0). */
function fluxes() {
    for (let j = j0; j < j1; j++) {
        const row = j * nx;
        const rowN = row + nx;
        const am = aM[j],
            dmp = damp[j];
        for (let i = 0; i < nx; i++) {
            const c = row + i;
            const hm = hM[c];
            if (hm > 0) {
                const east = i === nx - 1 ? eta[row] : eta[c + 1];
                let m = M[c] - hm * am * (east - eta[c]);
                if (dmp !== 1) m *= dmp;
                M[c] = m;
            }
            const hn = hN[c];
            if (hn > 0) {
                let n = N[c] - hn * aN * (eta[rowN + i] - eta[c]);
                if (dmp !== 1) n *= dmp;
                N[c] = n;
            }
        }
    }
}

parentPort.on('message', ({ steps, step0, dt, threshold }) => {
    for (let s = 0; s < steps; s++) {
        surface((step0 + s + 1) * dt, threshold);
        barrier();
        fluxes();
        barrier();
    }
    parentPort.postMessage('done');
});
