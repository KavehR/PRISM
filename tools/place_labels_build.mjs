#!/usr/bin/env node
/**
 * place_labels_build.mjs — Countries & Cities labels for Bathymetric Flight.
 *
 * Sources (data/PlaceLabels/source/, Natural Earth — public domain;
 * refresh with --fetch):
 *   ne_50m_admin_0_countries.geojson        LABEL_X / LABEL_Y label points
 *   ne_10m_populated_places_simple.geojson  pop_max, adm0cap
 *
 * Kept: every country / dependency label point; every national capital;
 * every place with pop_max ≥ Toulon's (the reference size requested).
 *
 * Output: data/PlaceLabels/places.json — columnar, sorted by rank, with a
 * small inline info record per place (no separate details file).
 *
 * Usage: node tools/place_labels_build.mjs [--fetch]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGebcoSampler } from './lib/gebco_sampler.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'data/PlaceLabels');
const SRC_DIR = path.join(OUT_DIR, 'source');
const NE = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson';
const FILES = ['ne_50m_admin_0_countries', 'ne_10m_populated_places_simple'];

const REFERENCE_CITY = { name: 'Toulon', adm0: 'FRA' };
const NAME_LONG_MAX = 24;   // prefer the full country name up to this length

async function fetchSources() {
    fs.mkdirSync(SRC_DIR, { recursive: true });
    for (const f of FILES) {
        const r = await fetch(`${NE}/${f}.geojson`);
        if (!r.ok) throw new Error(`${f}: HTTP ${r.status}`);
        fs.writeFileSync(path.join(SRC_DIR, `${f}.geojson`), await r.text());
        console.log(`${f}: saved`);
    }
}

const read = (f) => JSON.parse(fs.readFileSync(path.join(SRC_DIR, `${f}.geojson`), 'utf8'));
const log10 = (v) => Math.log10(Math.max(v || 0, 1));

async function main() {
    if (process.argv.includes('--fetch')) await fetchSources();
    const gebco = createGebcoSampler(path.join(ROOT, 'data/GEBCO_2024_tile_lz4'));
    const out = [];

    for (const { properties: p } of read(FILES[0]).features) {
        if (!Number.isFinite(p.LABEL_X) || !Number.isFinite(p.LABEL_Y)) continue;
        const name = p.NAME_LONG && p.NAME_LONG.length <= NAME_LONG_MAX ? p.NAME_LONG : p.NAME;
        out.push({
            name, kind: 'country', lat: p.LABEL_Y, lon: p.LABEL_X, pop: p.POP_EST,
            // Countries outrank every city; larger countries first.
            rank: 3 + log10(p.POP_EST),
            info: { type: p.TYPE, sovereign: p.SOVEREIGNT !== p.ADMIN ? p.SOVEREIGNT : null,
                    region: p.SUBREGION || p.CONTINENT, population: p.POP_EST },
        });
    }

    const places = read(FILES[1]).features;
    const ref = places.find((f) => f.properties.name === REFERENCE_CITY.name &&
                                   f.properties.adm0_a3 === REFERENCE_CITY.adm0);
    if (!ref) throw new Error('reference city not found');
    const minPop = ref.properties.pop_max;

    for (const { properties: p, geometry: g } of places) {
        const capital = p.adm0cap === 1;
        if (!capital && !(p.pop_max >= minPop)) continue;
        const [lon, lat] = g.coordinates;
        out.push({
            name: p.name, kind: capital ? 'capital' : 'city', lat, lon, pop: p.pop_max,
            rank: log10(p.pop_max) + (capital ? 1 : 0),
            info: { country: p.adm0name, region: p.adm1name, population: p.pop_max,
                    capital: capital ? (p.capalt === 1 ? 'Secondary capital' : 'National capital') : null },
        });
    }

    out.sort((a, b) => b.rank - a.rank);
    const kinds = ['country', 'capital', 'city'];
    const data = {
        format: 'prism-place-labels/v1',
        built: new Date().toISOString().slice(0, 10),
        sources: [{ name: 'Natural Earth (public domain)', url: 'https://www.naturalearthdata.com/' }],
        minCityPopulation: minPop,
        elevation: 'GEBCO 2024, z8 max within 1 px of the anchor (m, +up)',
        kinds,
        count: out.length,
        name: out.map((f) => f.name),
        kind: out.map((f) => kinds.indexOf(f.kind)),
        lat: out.map((f) => +f.lat.toFixed(5)),
        lon: out.map((f) => +f.lon.toFixed(5)),
        elev: out.map((f) => gebco.maxNear(f.lat, f.lon, 1)),
        pop: out.map((f) => f.pop ?? 0),
        rank: out.map((f) => +f.rank.toFixed(3)),
        info: out.map((f) => f.info),
    };
    fs.writeFileSync(path.join(OUT_DIR, 'places.json'), JSON.stringify(data));
    const count = (k) => out.filter((f) => f.kind === k).length;
    console.log(`${out.length} places: ${count('country')} countries, ${count('capital')} capitals, ` +
                `${count('city')} cities ≥ ${minPop.toLocaleString('en-US')} (Toulon), ` +
                `${(fs.statSync(path.join(OUT_DIR, 'places.json')).size / 1024).toFixed(0)} KB`);
}

main().catch((e) => { console.error(e); process.exit(1); });
