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

// ── GEBCO tile sampler (z8, 256² Float32, row 0 = north) ─────────────

const Z = 8, TS = 256, GEBCO_W = 86400, GEBCO_H = 43200, RES = 360 / GEBCO_W;
const MOSAIC = TS * (1 << Z);
const MS = MOSAIC / GEBCO_W;
const Y_PAD = (MOSAIC - GEBCO_H * MS) / 2;
const ANCHOR_RADIUS_PX = 3;
const _tiles = new Map();

function tile(tx, ty) {
    const key = `${tx}/${ty}`;
    if (_tiles.has(key)) return _tiles.get(key);
    let data = null;
    try {
        const buf = fs.readFileSync(path.join(TILE_DIR, String(Z), String(tx), `${ty}.bin`));
        data = new Float32Array(buf.buffer, buf.byteOffset, TS * TS);
    } catch { /* ocean-free padding row or missing tile */ }
    _tiles.set(key, data);
    return data;
}

function sampleAt(px, py) {
    px = ((px % MOSAIC) + MOSAIC) % MOSAIC;
    const t = tile(Math.floor(px / TS), Math.floor(py / TS));
    if (!t) return NaN;
    return t[(py % TS) * TS + (px % TS)];
}

function anchorElevation(lat, lon) {
    const px = Math.floor((lon + 180) / RES * MS);
    const py = Math.floor((90 - lat) / RES * MS + Y_PAD);
    let max = -Infinity;
    for (let dy = -ANCHOR_RADIUS_PX; dy <= ANCHOR_RADIUS_PX; dy++) {
        for (let dx = -ANCHOR_RADIUS_PX; dx <= ANCHOR_RADIUS_PX; dx++) {
            if (dx * dx + dy * dy > ANCHOR_RADIUS_PX * ANCHOR_RADIUS_PX) continue;
            const v = sampleAt(px + dx, py + dy);
            if (v > max) max = v;
        }
    }
    return Number.isFinite(max) ? Math.round(max) : 0;
}

// ── Size estimate (km) ───────────────────────────────────────────────

const KM_PER_DEG = 111.32;

function sizeFromWkt(geoms, lat) {
    let w = Infinity, e = -Infinity, s = Infinity, n = -Infinity;
    for (const g of geoms) {
        const nums = g.match(/-?\d+(\.\d+)?/g);
        if (!nums) continue;
        for (let i = 0; i + 1 < nums.length; i += 2) {
            const x = +nums[i], y = +nums[i + 1];
            if (x < w) w = x; if (x > e) e = x;
            if (y < s) s = y; if (y > n) n = y;
        }
    }
    if (!Number.isFinite(w)) return 0;
    let dLon = e - w;
    if (dLon > 180) dLon = 360 - dLon;   // antimeridian-crossing geometry
    const dx = dLon * KM_PER_DEG * Math.cos(lat * Math.PI / 180);
    const dy = (n - s) * KM_PER_DEG;
    return Math.hypot(dx, dy);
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
    const size = sizeFromWkt(f.geometries ?? [], lat) || sizeFromDimension(f.dimension) || termSize(term);
    return {
        name, term, lat, lon, size, src: 0,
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
        size: isMV ? 2 : 1, src: 1, unnamed: !name,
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
                `details.json ${kb('details.json')} KB, ${_tiles.size} tiles read`);
}

main().catch((e) => { console.error(e); process.exit(1); });
