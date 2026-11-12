/**
 * sources.mjs — The earthquakes of the tsunami scenarios (C6 World Tsunami
 * Risk, phase 3; Kaveh 2026-11-10: the largest on record per zone, NOAA's
 * magnitudes) as rectangular sub-faults for okada.mjs. A scenario's source is
 * one of:
 *   ffm   — a USGS finite-fault model (basic_inversion.param of the event's
 *           finite-fault product; public domain): its sub-faults as published;
 *   slab  — a rupture laid on a Slab2 subduction interface from the
 *           magnitude and the epicentre (slab2.mjs; `options.slip`
 *           'herp2017': the Tsunami Recipe's levels where they apply);
 *   fault — published rectangles (strike, dip, rake, size, slip), cited, at
 *           the point their paper gives (rectangles.mjs centredFault: `at`,
 *           `depthAt`);
 *   mechanism — a published or measured mechanism (strike, dip, rake) at a
 *           given place, sized like the slab ruptures (rectangles.mjs
 *           mechanismFault);
 *   efsm20 — a rupture on a crustal fault of the European Fault-Source Model
 *           2020 (efsm20.mjs), by its id or the one nearest the epicentre.
 * The magnitude is the scenario's (NOAA's) unless the source gives its own.
 *
 * @license MIT
 */
import fs from 'node:fs';
import path from 'node:path';
import { faultRupture, loadFaults, nearestFault } from './efsm20.mjs';
import { centredFault, mechanismFault } from './rectangles.mjs';
import { loadSlab, slabRupture } from './slab2.mjs';

/**
 * A USGS basic_inversion.param file's sub-faults. Its rows give lat, lon,
 * depth (km), slip (cm), rake, strike, dip of each, the segment headers
 * their size (Dx along strike, Dy down dip, km). A row's point is its
 * sub-fault's upper corner on the strike's starting side: the first row is
 * the corner of its segment's outline, the outline runs nx·Dx along the
 * strike from it, and each event's hypocentre lies near the middle of the
 * cell the file names (0.40–0.45 of a cell along the strike and down the dip
 * from that cell's point in all seven files used; the matching
 * complete_inversion.fsp gives the centres, within about 1 km of these).
 * @param {string} text
 * @returns {Object[]} Sub-faults for okada.mjs (centred; slip in m)
 */
export function readUsgsParam(text) {
    const out = [];
    let dx = 0,
        dy = 0;
    for (const line of text.split(/\r?\n/)) {
        const m = line.match(/Dx\s*=\s*([\d.]+)\s*km.*Dy\s*=\s*([\d.]+)\s*km/);
        if (m) {
            [dx, dy] = [+m[1], +m[2]];
            continue;
        }
        if (line.trim().startsWith('#') || !line.trim()) continue;
        const v = line.trim().split(/\s+/).map(Number);
        if (v.length < 7 || !dx) continue; // the segments' outlines (lon lat depth) have 3 columns
        const [lat, lon, depth, slipCm, rake, strike, dip] = v;
        if (!(slipCm > 0)) continue;
        out.push(
            centredFault({
                lon,
                lat,
                at: 'top-start',
                depth,
                depthAt: 'top',
                strike,
                dip,
                rake,
                slip: slipCm / 100,
                length: dx,
                width: dy,
            })
        );
    }
    return out;
}

/**
 * A scenario's sub-faults.
 * @param {Object} sc - A scenarios.json entry
 * @param {{slabDir: string, ffmDir: string, efsm20: string}} where - Slab2's text grids; the USGS .param files
 *   (named <event id>.param); EFSM20's efsm20_cf_top GeoJSON file
 * @param {Map<string, Object>} [cache] - Slabs and fault lists read so far (shared between scenarios)
 * @returns {{subfaults: Object[], note: string, recipe?: boolean}} `recipe`: a slab rupture laid with the Tsunami
 *   Recipe's levels
 */
export function scenarioSubfaults(sc, where, cache = new Map()) {
    const src = sc.source;
    const mw = src.mw ?? sc.mw;
    if (src.kind === 'ffm') {
        const subfaults = readUsgsParam(fs.readFileSync(path.join(where.ffmDir, `${src.usgsId}.param`), 'utf8'));
        return { subfaults, note: `USGS finite-fault model ${src.usgsId}: ${subfaults.length} sub-faults` };
    }
    if (src.kind === 'slab') {
        if (!cache.has(src.slab)) cache.set(src.slab, loadSlab(where.slabDir, src.slab));
        const r = slabRupture({ mw, lon: src.lon ?? sc.lon, lat: src.lat ?? sc.lat }, cache.get(src.slab), src.options);
        const slip = r.recipe
            ? `slip ${r.slipRange[0].toFixed(1)}–${r.slipRange[1].toFixed(1)} m, ${r.slip.toFixed(1)} m on average (Tsunami Recipe)`
            : `slip ${r.slip.toFixed(1)} m${src.options?.slip === 'herp2017' ? " (uniform: above the Tsunami Recipe's 10 m on average)" : ''}`;
        return {
            subfaults: r.subfaults,
            note: `Slab2 ${src.slab}: ${r.patches} patches, ${r.length.toFixed(0)} × ${r.width.toFixed(0)} km, ${slip}, top ${r.topDepth.toFixed(0)} km`,
            recipe: r.recipe,
        };
    }
    if (src.kind === 'fault') {
        const subfaults = src.faults.map((f) => centredFault(f));
        return { subfaults, note: `published fault model: ${subfaults.length} plane(s)` };
    }
    if (src.kind === 'mechanism') {
        const { fault, width, capped } = mechanismFault({ ...src, mw, lon: src.lon ?? sc.lon, lat: src.lat ?? sc.lat });
        return {
            subfaults: [fault],
            note: `mechanism ${src.strike}/${src.dip}/${src.rake}: ${fault.length.toFixed(0)} × ${width.toFixed(0)} km${capped ? ' (width held)' : ''}, slip ${fault.slip.toFixed(1)} m, top ${(fault.depth - (width / 2) * Math.sin((fault.dip * Math.PI) / 180)).toFixed(0)} km`,
        };
    }
    if (src.kind === 'efsm20') {
        if (!cache.has('efsm20')) cache.set('efsm20', loadFaults(where.efsm20));
        const faults = cache.get('efsm20');
        const lon = src.lon ?? sc.lon,
            lat = src.lat ?? sc.lat;
        const fault = src.fault ? faults.find((f) => f.id === src.fault) : nearestFault(faults, lon, lat).fault;
        if (!fault) throw new Error(`${sc.id}: EFSM20 fault ${src.fault} not found`);
        const r = faultRupture({ mw, lon, lat }, fault);
        return {
            subfaults: r.subfaults,
            note: `EFSM20 ${fault.id} (${fault.source}) ${fault.strike}/${fault.dip}/${fault.rake}: ${r.length.toFixed(0)} × ${r.width.toFixed(0)} km${r.capped ? ' (the whole fault)' : ''}, slip ${r.slip.toFixed(1)} m, top ${fault.top} km, ${r.nearestKm.toFixed(0)} km from the epicentre`,
        };
    }
    throw new Error(`${sc.id}: unknown source kind ${src.kind}`);
}
