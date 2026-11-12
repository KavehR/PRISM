/**
 * The tsunami scenarios' earthquakes (tools/tsunami: rectangles.mjs,
 * sources.mjs, efsm20.mjs, slab2.mjs) and the coast's height (coast.mjs):
 * papers' reference points brought to the fault's centre, USGS finite-fault
 * rows read as their sub-faults' upper corners, Leonard (2014) ruptures on
 * EFSM20 faults, slab ruptures evenly along a curved trench and the Tsunami
 * Recipe's slip, Green's law; and the two catalogues themselves.
 */
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { greensLaw } from '../../tools/tsunami/coast.mjs';
import { faultRupture, leonardInterplate, loadFaults } from '../../tools/tsunami/efsm20.mjs';
import { centredFault, mechanismFault } from '../../tools/tsunami/rectangles.mjs';
import {
    TSUNAMI_RECIPE,
    destination,
    distanceKm,
    momentOf,
    recipeSlip,
    slabRupture,
} from '../../tools/tsunami/slab2.mjs';
import { readUsgsParam } from '../../tools/tsunami/sources.mjs';

const KM_PER_DEG = (Math.PI / 180) * 6371;
const DEG = Math.PI / 180;

test('a rectangle given by its top edge is centred half its width down the dip, half its length along the strike', () => {
    // Strike north, dipping 30° east, 100 × 40 km, its top at the sea floor, from the top edge's southern end
    const f = centredFault({
        lon: 0,
        lat: 0,
        at: 'top-start',
        depth: 0,
        depthAt: 'top',
        strike: 0,
        dip: 30,
        rake: 90,
        length: 100,
        width: 40,
        slip: 1,
    });
    expect(f.lat * KM_PER_DEG).toBeCloseTo(50, 3);
    expect(f.lon * KM_PER_DEG).toBeCloseTo(20 * Math.cos(Math.PI / 6), 2); // a degree of longitude a little shorter at 0.45°N
    expect(f.depth).toBeCloseTo(10, 9);
    expect(f.at).toBeUndefined();
    // From the top edge's middle: only down the dip
    const g = centredFault({
        lon: 0,
        lat: 0,
        at: 'top-centre',
        depth: 2,
        depthAt: 'top',
        strike: 90,
        dip: 30,
        rake: 90,
        length: 100,
        width: 40,
        slip: 1,
    });
    expect(g.lat * KM_PER_DEG).toBeCloseTo(-20 * Math.cos(Math.PI / 6), 3); // strike east: dips south
    expect(Math.abs(g.lon)).toBeLessThan(1e-9);
    expect(g.depth).toBeCloseTo(12, 9);
    // A centroid too shallow for its width is refused
    expect(() =>
        centredFault({ lon: 0, lat: 0, depth: 5, strike: 0, dip: 30, rake: 90, length: 10, width: 40, slip: 1 })
    ).toThrow(/above the sea floor/);
});

test('a USGS finite-fault row is its sub-fault’s upper corner: centred by half a cell along the strike and down the dip', () => {
    // The older format writes "Dx = 40.00km" (spaces around =); 2 sub-faults, the second without slip
    const text = [
        ' #Total number of fault_segments=           1',
        '#Fault_segment =   1 nx(Along-strike)=  2 Dx = 40.00km ny(downdip)=   1 Dy = 30.00km',
        ' #Lon.  Lat.  Depth',
        '   0.0  0.0  1.0',
        ' #Lat. Lon. depth slip rake strike dip t_rup t_ris t_fal mo',
        '  0.000000  0.000000  1.000000  250.0  90.0  0.0  20.0  1.0  1.0  1.0  1e27',
        '  0.359730  0.000000  1.000000  0.0  90.0  0.0  20.0  1.0  1.0  1.0  0',
    ].join('\n');
    const subs = readUsgsParam(text);
    expect(subs).toHaveLength(1);
    const [f] = subs;
    expect(f.slip).toBeCloseTo(2.5, 9);
    expect([f.length, f.width]).toEqual([40, 30]);
    expect(f.lat * KM_PER_DEG).toBeCloseTo(20, 3); // half of Dx north (strike 0)
    expect(f.lon * KM_PER_DEG).toBeCloseTo(15 * Math.cos((20 * Math.PI) / 180), 3); // half of Dy east, flattened by the dip
    expect(f.depth).toBeCloseTo(1 + 15 * Math.sin((20 * Math.PI) / 180), 9);
});

test('Leonard (2014) interplate scaling: area and width by the kind of slip', () => {
    const ds = leonardInterplate(7.0, -90);
    expect(ds.area).toBeCloseTo(1000, 6);
    expect(ds.width).toBeCloseTo(10 ** (3.37 / 2.5), 6);
    const ss = leonardInterplate(7.0, 180);
    expect(ss.area).toBeCloseTo(10 ** 3.01, 6);
    expect(ss.width).toBeCloseTo(10 ** (3.12 / 2.5), 6);
});

test('a rupture on an EFSM20 fault: the trace turned to its strike, the width and length held to the fault’s, the moment kept', () => {
    // A straight fault drawn southwards although its strike is north (the file's trace order is not the strike's)
    const file = test.info().outputPath('cf_top.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const props = {
        idfs: 'TEST1',
        idsource: 'T1',
        strikeavg: 0,
        dipavg: 45,
        rakeavg: -90,
        mindepth: 1,
        maxdepth: 15,
        widthavg: 19.8,
        mu: 30,
        fslname: 'Leonard2014_Interplate',
        mwmaxavg: 7,
    };
    const trace = [
        [20, 38 + 60 / KM_PER_DEG],
        [20, 38],
    ];
    fs.writeFileSync(
        file,
        JSON.stringify({
            type: 'FeatureCollection',
            features: [{ type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: trace } }],
        })
    );
    const [fault] = loadFaults(file);
    expect(fault.trace[0][1]).toBeLessThan(fault.trace[1][1]); // turned to run north
    expect(fault.mu).toBe(3e10);

    // Mw 6.5: scaled 316 km², width 14 km (narrower than the fault's 19.8): 22.6 km long, inside the 60 km trace
    const small = faultRupture({ mw: 6.5, lon: 20.1, lat: 38.2 }, fault);
    expect(small.capped).toBe(false);
    expect(small.width).toBeCloseTo(leonardInterplate(6.5, -90).width, 6);
    expect(small.length * small.width).toBeCloseTo(leonardInterplate(6.5, -90).area, 6);
    let m0 = 0;
    for (const f of small.subfaults) {
        m0 += fault.mu * f.length * f.width * 1e6 * f.slip;
        expect(f.depth).toBeCloseTo(1 + (f.width / 2) * Math.sin(Math.PI / 4), 6); // its top at the fault's
        expect(f.lon).toBeGreaterThan(20); // dipping east: the centres east of the trace
    }
    expect(m0 / momentOf(6.5)).toBeCloseTo(1, 9);

    // Mw 7.5: wider and longer than the fault: the whole fault, the slip making up the moment
    const big = faultRupture({ mw: 7.5, lon: 20, lat: 38.3 }, fault);
    expect(big.capped).toBe(true);
    expect(big.width).toBe(19.8);
    expect(big.length).toBeCloseTo(60, 1);
    expect(big.slip).toBeCloseTo(momentOf(7.5) / (3e10 * big.length * 19.8 * 1e6), 9);
});

test('a mechanism sized by the subduction scaling keeps its top below minTop when its centroid depth is given', () => {
    const { fault, width, capped } = mechanismFault({
        lon: 131.6,
        lat: -5.06,
        depth: 60,
        strike: 276,
        dip: 63,
        rake: 70,
        mw: 8.6,
    });
    expect(capped).toBe(true);
    expect(fault.depth - (width / 2) * Math.sin((63 * Math.PI) / 180)).toBeCloseTo(5, 9);
    expect(4e10 * fault.length * width * 1e6 * fault.slip).toBeCloseTo(momentOf(8.6), -15);
});

test("Green's law carries a height from 50 m to 1 m deep: × 2.66", () => {
    expect(greensLaw(1, 50)).toBeCloseTo(50 ** 0.25, 12);
    expect(greensLaw(2, 50)).toBeCloseTo(2 * 2.659, 3);
    expect(greensLaw(1, 0.5)).toBe(1); // already shallower than the shore depth
});

test('scenarios.json: 51 events, each with a source of a known kind and references that exist', () => {
    const file = new URL('../../tools/tsunami/scenarios.json', import.meta.url);
    const { format, references, scenarios } = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(format).toBe('prism-tsunami-scenarios/v1');
    expect(scenarios).toHaveLength(51);
    expect(new Set(scenarios.map((s) => s.id)).size).toBe(51);
    for (const sc of scenarios) {
        expect(['ffm', 'slab', 'fault', 'mechanism', 'efsm20'], sc.id).toContain(sc.source.kind);
        expect(sc.source.refs, sc.id).toContain('noaa');
        for (const r of sc.source.refs) expect(references[r], `${sc.id}: ${r}`).toBeTruthy();
        expect(Number.isFinite(sc.mw) && Number.isFinite(sc.lon) && Number.isFinite(sc.lat), sc.id).toBe(true);
        if (sc.source.kind === 'fault')
            for (const f of sc.source.faults) expect(() => centredFault(f), sc.id).not.toThrow();
    }
    for (const r of Object.values(references)) expect(r.url).toMatch(/^https:\/\//);
});

test('scenarios-potential.json: 53 events with references that exist, every subduction segment asking for the Tsunami Recipe', () => {
    const file = new URL('../../tools/tsunami/scenarios-potential.json', import.meta.url);
    const { format, references, scenarios } = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(format).toBe('prism-tsunami-scenarios/v1');
    expect(scenarios).toHaveLength(53);
    for (const sc of scenarios) {
        for (const r of sc.source.refs) expect(references[r], `${sc.id}: ${r}`).toBeTruthy();
        // Kaveh 2026-11-12, "Recipe, potential only"
        if (sc.source.kind === 'slab') expect(sc.source.options?.slip, sc.id).toBe('herp2017');
    }
    expect(references.herp2017.url).toBe('https://jishin.go.jp/main/tsunami/17jan_tsunami-recipe.pdf');
});

/**
 * A slab whose trench is a circle of `R` km around (0°, 0°), dipping 15° away from it from 2 km deep, in Slab2's
 * layout (0.05° nodes, depth positive down, the dip on the strike's right): a margin as curved as the tightest.
 */
function ringSlab(R) {
    const step = 0.05,
        lon0 = -6,
        lat0 = -6,
        nx = 241,
        ny = 241;
    const grid = () => new Float32Array(nx * ny).fill(NaN);
    const slab = { code: 'ring', lon0, lat0, step, nx, ny, depth: grid(), dip: grid(), strike: grid() };
    for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) {
            const lat = lat0 + j * step,
                east = (lon0 + i * step) * KM_PER_DEG * Math.cos(lat * DEG),
                north = lat * KM_PER_DEG;
            const r = Math.hypot(east, north);
            const depth = 2 + (r - R) * Math.tan(15 * DEG);
            if (r < R || depth > 80) continue;
            const k = j * nx + i;
            slab.depth[k] = depth;
            slab.dip[k] = 15;
            slab.strike[k] = (Math.atan2(east, north) / DEG - 90 + 360) % 360;
        }
    return slab;
}

test('a slab rupture on a curved margin: its columns evenly spaced along the trench, the moment kept', () => {
    const slab = ringSlab(150);
    // Mw 8.5 on the 20-km contour north of the ring's centre: 350 × 170 km, 7 columns of 3 patches
    const r = slabRupture({ mw: 8.5, lon: 0, lat: 1.95 }, slab);
    expect(r.recipe).toBe(false);
    expect(r.patches).toBe(r.subfaults.length);
    const columns = [];
    let prev = Infinity;
    for (const f of r.subfaults) {
        if (!(f.depth > prev)) columns.push([]);
        columns.at(-1).push(f);
        prev = f.depth;
    }
    expect(columns.map((c) => c.length)).toEqual(Array(7).fill(3));
    expect(r.length).toBeCloseTo(7 * r.subfaults[0].length, 9);
    // Their top edges one patch length apart along the trench (spaced along the 20-km contour and walked up, they
    // bunched to 0.75 of it here: the trench's radius over the contour's)
    const tops = columns.map(([f]) => destination(f.lon, f.lat, f.strike - 90, (f.width / 2) * Math.cos(f.dip * DEG)));
    for (let k = 1; k < tops.length; k++) {
        const ratio = distanceKm(...tops[k - 1], ...tops[k]) / r.subfaults[0].length;
        expect(ratio, `columns ${k - 1}–${k}`).toBeGreaterThan(0.9);
        expect(ratio, `columns ${k - 1}–${k}`).toBeLessThan(1.1);
    }
    const m0 = r.subfaults.reduce((s, f) => s + 4e10 * f.slip * f.length * f.width * 1e6, 0);
    expect(m0 / momentOf(8.5)).toBeCloseTo(1, 9);
    expect(() => slabRupture({ mw: 8.5, lon: 0, lat: 1.95 }, slab, { slip: 'herp' })).toThrow(
        /'uniform' or 'herp2017'/
    );
});

test("the Tsunami Recipe's slip (HERP 2017): 4×, 2× and 0.2/0.7 × the mean down each column from the trench, where the mean is 10 m or less", () => {
    // Two columns of 3 m patches, 5 and 3 deep (the slab cut the second short): 4 strips each
    const patch = (lon, row) => ({
        lon,
        lat: 0,
        depth: 10 + 10 * row,
        strike: 0,
        dip: 12,
        rake: 90,
        slip: 3,
        length: 50,
        width: 48,
    });
    const columns = [[0, 1, 2, 3, 4].map((row) => patch(140, row)), [0, 1, 2].map((row) => patch(140.5, row))];
    const strips = recipeSlip(columns);
    expect(strips).toHaveLength(8 * TSUNAMI_RECIPE.strips);
    const ratio = strips.map((s) => +(s.slip / 3).toFixed(4));
    // 20 strips: the tenth (2) at 4×, the next fifth (4) at 2×, the rest at 0.2/0.7
    expect(ratio.slice(0, 20)).toEqual([4, 4, 2, 2, 2, 2, ...Array(14).fill(0.2857)]);
    // 12 strips: the band edges inside a strip give it their mean
    expect(ratio.slice(20)).toEqual([4, 2.4, 2, 1.3143, ...Array(8).fill(0.2857)]);
    // Each column keeps its moment
    const moment = (list) => list.reduce((s, f) => s + f.slip * f.length * f.width, 0);
    expect(moment(strips.slice(0, 20))).toBeCloseTo(moment(columns[0]), 9);
    expect(moment(strips.slice(20))).toBeCloseTo(moment(columns[1]), 9);
    // A quarter of their patch's width each, from its top down its dip
    expect(strips[0].width).toBe(12);
    expect(strips[1].depth - strips[0].depth).toBeCloseTo(12 * Math.sin(12 * DEG), 9);
    expect(strips[0].depth).toBeCloseTo(10 - 18 * Math.sin(12 * DEG), 9);

    // On a slab rupture, where its mean allows: the moment kept, 4 strips a patch
    const slab = ringSlab(150);
    const ev = { mw: 8.5, lon: 0, lat: 1.95 };
    const h = slabRupture(ev, slab, { slip: 'herp2017' });
    expect(h.recipe).toBe(true);
    expect(h.subfaults).toHaveLength(4 * h.patches);
    expect(h.slipRange[1] / h.slip).toBeCloseTo(4, 9);
    expect(h.slipRange[0] / h.slip).toBeCloseTo(0.2 / 0.7, 9);
    const m0 = h.subfaults.reduce((s, f) => s + 4e10 * f.slip * f.length * f.width * 1e6, 0);
    expect(m0 / momentOf(8.5)).toBeCloseTo(1, 9);
    // Above 10 m on average (Mw 9.2 on a 200 km segment): uniform, as the recipe allows no more
    const big = slabRupture({ ...ev, mw: 9.2 }, slab, { slip: 'herp2017', length: 200 });
    expect(big.slip).toBeGreaterThan(TSUNAMI_RECIPE.maxMean);
    expect(big.recipe).toBe(false);
    expect(big.subfaults).toHaveLength(big.patches);
});
