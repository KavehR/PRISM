#!/usr/bin/env node
/**
 * undersea_features_build.mjs — Builds the Bathymetric Flight label dataset.
 *
 * Sources (data/UnderseaFeatures/source/, refresh with --fetch):
 *   gebco_gazetteer.json            IHO-IOC GEBCO Gazetteer of Undersea Feature
 *                                   Names (IHO DCDB / NOAA NCEI API export)
 *   mud_volc_fluid_emis_pt_250k.json EMODnet Geology — mud volcanoes and
 *   mud_volc_fluid_emis_pt_100k.json fluid emissions, points (ISPRA WFS)
 *
 * Kept from EMODnet: every mud volcano, plus any named site.  Unnamed
 * pockmarks / seeps would be thousands of identical labels.
 *
 * Each feature's anchor elevation is sampled from the local GEBCO 2024 z8
 * .bin tiles (~0.6 km/px): max within ANCHOR_RADIUS_PX, so a label sits on
 * the summit and not in a neighbouring trough.
 *
 * Outputs (data/UnderseaFeatures/):
 *   features.json  — columnar core set, sorted by rank (loaded at boot)
 *   details.json   — per-feature info, same order (loaded on first click)
 *
 * Usage: node tools/undersea_features_build.mjs [--fetch]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGebcoSampler } from './lib/gebco_sampler.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'data/UnderseaFeatures');
const SRC_DIR = path.join(OUT_DIR, 'source');
const TILE_DIR = path.join(ROOT, 'data/GEBCO_2024_tile_lz4');

const GAZ_API = 'https://www.ngdc.noaa.gov/gazetteer/api/v1/feature-export?format=json&itemsPerPage=200';
const EMOD_WFS = 'https://drive.emodnet-geology.eu/geoserver/ispra/wfs?service=WFS&version=2.0.0' +
                 '&request=GetFeature&outputFormat=application/json&srsName=EPSG:4326&typeNames=ispra:';
const EMOD_LAYERS = ['mud_volc_fluid_emis_pt_250k', 'mud_volc_fluid_emis_pt_100k'];

// ── Fetch ────────────────────────────────────────────────────────────

async function fetchSources() {
    fs.mkdirSync(SRC_DIR, { recursive: true });
    const items = [];
    for (let page = 1; ; page++) {
        const r = await fetch(`${GAZ_API}&page=${page}`);
        if (!r.ok) throw new Error(`gazetteer page ${page}: HTTP ${r.status}`);
        const j = await r.json();
        items.push(...j.items);
        if (page >= j.totalPages) break;
    }
    fs.writeFileSync(path.join(SRC_DIR, 'gebco_gazetteer.json'), JSON.stringify(items));
    console.log(`gazetteer: ${items.length} features`);
    for (const layer of EMOD_LAYERS) {
        const r = await fetch(EMOD_WFS + layer);
        if (!r.ok) throw new Error(`${layer}: HTTP ${r.status}`);
        fs.writeFileSync(path.join(SRC_DIR, `${layer}.json`), await r.text());
        console.log(`${layer}: saved`);
    }
}

// ── GEBCO anchor elevation ───────────────────────────────────────────

const ANCHOR_RADIUS_PX = 3;
const gebco = createGebcoSampler(TILE_DIR);
const anchorElevation = (lat, lon) => gebco.maxNear(lat, lon, ANCHOR_RADIUS_PX);

// ── Size estimate (km) ───────────────────────────────────────────────

const KM_PER_DEG = 111.32;

/**
 * Geometry bbox {w, e, s, n}, or null.  e < w when it crosses 180°.
 * Some gazetteer geometries carry longitudes past ±180 (e.g. 192.5), so
 * longitudes are normalised and the narrower of the two wraps is kept:
 * [-180, 180) or [0, 360).
 */
function bboxFromWkt(geoms) {
    let w = Infinity, e = -Infinity, w360 = Infinity, e360 = -Infinity;
    let s = Infinity, n = -Infinity;
    for (const g of geoms) {
        const nums = g.match(/-?\d+(\.\d+)?/g);
        if (!nums) continue;
        for (let i = 0; i + 1 < nums.length; i += 2) {
            const x = ((+nums[i] + 180) % 360 + 360) % 360 - 180;
            const x360 = (x + 360) % 360;
            const y = +nums[i + 1];
            if (x < w) w = x; if (x > e) e = x;
            if (x360 < w360) w360 = x360; if (x360 > e360) e360 = x360;
            if (y < s) s = y; if (y > n) n = y;
        }
    }
    if (!Number.isFinite(w)) return null;
    if (e360 - w360 < e - w) {
        w = w360 > 180 ? w360 - 360 : w360;
        e = e360 > 180 ? e360 - 360 : e360;
    }
    return { w, e, s, n };
}

const bboxLonSpan = (b) => ((b.e - b.w) % 360 + 360) % 360;

function sizeFromBbox(b, lat) {
    if (!b) return 0;
    const dx = bboxLonSpan(b) * KM_PER_DEG * Math.cos(lat * Math.PI / 180);
    const dy = (b.n - b.s) * KM_PER_DEG;
    return Math.hypot(dx, dy);
}

function bboxCenter(b) {
    let lon = b.w + bboxLonSpan(b) / 2;
    if (lon > 180) lon -= 360;
    return { lat: (b.s + b.n) / 2, lon };
}

function sizeFromDimension(dim) {
    if (!dim) return 0;
    let max = 0;
    for (const m of dim.matchAll(/(\d+(?:[.,]\d+)?)\s*(km|m|nm|NM)\b/g)) {
        let v = parseFloat(m[1].replace(',', '.'));
        if (m[2] === 'm') v /= 1000;
        else if (m[2].toLowerCase() === 'nm') v *= 1.852;
        if (v > max) max = v;
    }
    return max;
}

// Typical sizes when a feature carries no geometry or dimension (km).
const TERM_SIZE = [
    [/trench|abyssal plain|fracture zone|basin|rise|plateau|province|borderland|chain|ridge|fan|plain|trough/i, 400],
    [/escarpment|seachannel|sea channel|channel|valley|canyon|gap|passage|shelf|slope|terrace|deep|scarp/i, 60],
    [/seamount|guyot|tablemount|bank|caldera|spur/i, 30],
    [/.*/, 8],
];
const termSize = (term) => TERM_SIZE.find(([re]) => re.test(term))[1];

// Rank: log size, lightly boosted for the feature classes this flight is
// about.  Higher = placed first when labels compete for screen space.
const TERM_BOOST = [
    [/mud volcano/i, 1.0],
    [/canyon|seamount|guyot|trench|caldera/i, 0.6],
    [/pockmark|seep|emission/i, -0.3],
];
function rank(term, sizeKm) {
    const boost = TERM_BOOST.find(([re]) => re.test(term))?.[1] ?? 0;
    return Math.log10(Math.max(sizeKm, 0.5)) + boost;
}

// ── Spy-view framing ─────────────────────────────────────────────────
// The details card orbits a camera around each feature.  Framing circle:
// centred on the geometry bbox (the label anchor can sit at one end of a
// canyon), radius from the feature size, clamped so point features keep
// some context and ocean-spanning ridges stay a readable region.  The
// relief range inside it lets the camera fit the displaced terrain.

const FRAME_KM_MIN = 4;
const FRAME_KM_MAX = 300;
const FRAME_GRID = 25;   // samples per axis over the framing circle

function spyFraming(f) {
    const r = Math.min(FRAME_KM_MAX, Math.max(FRAME_KM_MIN, f.size * 0.55));
    const { lat, lon } = f.center;
    const rDeg = r / KM_PER_DEG;   // degree space: the flight maps lon/lat 1:1
    let zMin = f.elev, zMax = f.elev;
    for (let j = 0; j < FRAME_GRID; j++) {
        const v = (j / (FRAME_GRID - 1)) * 2 - 1;
        for (let i = 0; i < FRAME_GRID; i++) {
            const u = (i / (FRAME_GRID - 1)) * 2 - 1;
            if (u * u + v * v > 1) continue;
            const z = gebco.sample(Math.max(-89.9, Math.min(89.9, lat - v * rDeg)), lon + u * rDeg);
            if (!Number.isFinite(z)) continue;
            if (z < zMin) zMin = z;
            if (z > zMax) zMax = z;
        }
    }
    return { lat: +lat.toFixed(5), lon: +lon.toFixed(5), r: +r.toFixed(2),
             zMin: Math.round(zMin), zMax: Math.round(zMax) };
}

// ── Normalisation ────────────────────────────────────────────────────

const clean = (s) => (typeof s === 'string' ? s.trim().replace(/\s+/g, ' ') : '') || null;
const titleCase = (s) => s.replace(/\b\w/g, (c) => c.toUpperCase());

function fromGazetteer(f) {
    const lat = f.singlePointLatitude, lon = f.singlePointLongitude;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const term = clean(f.genericTerm) ?? 'Feature';
    const specific = clean(f.name);
    if (!specific) return null;
    // Gazetteer names are the specific part only ("Barcelona" + "Canyon").
    const name = specific.toLowerCase().includes(term.toLowerCase()) ? specific : `${specific} ${term}`;
    const bbox = bboxFromWkt(f.geometries ?? []);
    const size = sizeFromBbox(bbox, lat) || sizeFromDimension(f.dimension) || termSize(term);
    return {
        name, term, lat, lon, size, src: 0,
        center: bbox ? bboxCenter(bbox) : { lat, lon },
        info: {
            minDepth: f.minDepth ?? null, maxDepth: f.maxDepth ?? null,
            relief: f.totalRelief ?? null, dimension: clean(f.dimension),
            discoveryYear: f.discoveryYear ?? null, proposalYear: f.proposalYear ?? null,
            meetings: f.meetings?.length ? f.meetings.join(', ') : null,
            history: clean(f.history), comments: clean(f.comments),
            ref: `GEBCO gazetteer #${f.featureId}`,
        },
    };
}

function fromEmodnet(f) {
    const p = f.properties;
    const g = f.geometry;
    if (!g || g.type !== 'Point') return null;
    const [lon, lat] = g.coordinates;
    const isMV = p.type === 'mud volcanoes';
    const name = clean(p.name);
    if (!isMV && !name) return null;
    const morpho = clean(p.morpho_t);
    const term = isMV ? 'Mud Volcano' : titleCase(morpho ?? 'Fluid Emission');
    return {
        name: name ?? 'Mud Volcano', term, lat, lon,
        size: isMV ? 2 : 1, src: 1, unnamed: !name, center: { lat, lon },
        info: {
            minDepth: null, maxDepth: null,
            relief: Number.isFinite(p.height) && p.height > 0 ? p.height : null,
            dimension: null, discoveryYear: null, proposalYear: null, meetings: null,
            history: null,
            comments: [clean(p.region), clean(p.activity_t), morpho, clean(p.comment)]
                .filter(Boolean).join(' · ') || null,
            ref: clean(p.references),
        },
    };
}

// ── Build ────────────────────────────────────────────────────────────

async function main() {
    if (process.argv.includes('--fetch')) await fetchSources();

    const gaz = JSON.parse(fs.readFileSync(path.join(SRC_DIR, 'gebco_gazetteer.json'), 'utf8'));
    let feats = gaz.map(fromGazetteer).filter(Boolean);
    const nGaz = feats.length;

    // EMODnet: drop duplicates of an already-kept feature (same name
    // within 5 km, or an unnamed point within 1 km of anything).
    const near = (a, b, km) =>
        Math.hypot((a.lon - b.lon) * Math.cos(a.lat * Math.PI / 180), a.lat - b.lat) * KM_PER_DEG < km;
    let nEmod = 0;
    for (const layer of EMOD_LAYERS) {
        const fc = JSON.parse(fs.readFileSync(path.join(SRC_DIR, `${layer}.json`), 'utf8'));
        for (const raw of fc.features) {
            const f = fromEmodnet(raw);
            if (!f) continue;
            const dup = feats.some((o) =>
                (o.name.toLowerCase() === f.name.toLowerCase() && near(o, f, 5)) ||
                (f.unnamed && near(o, f, 1)));
            if (dup) continue;
            feats.push(f);
            nEmod++;
        }
    }

    for (const f of feats) {
        f.elev = anchorElevation(f.lat, f.lon);
        f.rank = rank(f.term, f.size);
        f.info.spy = spyFraming(f);
    }
    feats.sort((a, b) => b.rank - a.rank);

    const terms = [...new Set(feats.map((f) => f.term))].sort();
    const termIdx = new Map(terms.map((t, i) => [t, i]));
    const core = {
        format: 'prism-undersea-features/v1',
        built: new Date().toISOString().slice(0, 10),
        sources: [
            { name: 'IHO-IOC GEBCO Gazetteer of Undersea Feature Names',
              url: 'https://www.ngdc.noaa.gov/gazetteer/' },
            { name: 'EMODnet Geology — Submarine mud volcanoes and fluid emissions (CC BY 4.0)',
              url: 'https://www.emodnet-geology.eu/' },
        ],
        elevation: 'GEBCO 2024, z8 max within 3 px of the anchor (m, +up)',
        terms,
        count: feats.length,
        name: feats.map((f) => f.name),
        term: feats.map((f) => termIdx.get(f.term)),
        lat: feats.map((f) => +f.lat.toFixed(5)),
        lon: feats.map((f) => +f.lon.toFixed(5)),
        elev: feats.map((f) => f.elev),
        rank: feats.map((f) => +f.rank.toFixed(3)),
        src: feats.map((f) => f.src),
    };
    const details = { format: 'prism-undersea-features-details/v1', items: feats.map((f) => f.info) };

    fs.writeFileSync(path.join(OUT_DIR, 'features.json'), JSON.stringify(core));
    fs.writeFileSync(path.join(OUT_DIR, 'details.json'), JSON.stringify(details));
    const kb = (p) => (fs.statSync(path.join(OUT_DIR, p)).size / 1024).toFixed(0);
    console.log(`${feats.length} features (${nGaz} gazetteer + ${nEmod} EMODnet), ` +
                `${terms.length} terms, features.json ${kb('features.json')} KB, ` +
                `details.json ${kb('details.json')} KB, ${gebco.tilesRead} tiles read`);
}

main().catch((e) => { console.error(e); process.exit(1); });
