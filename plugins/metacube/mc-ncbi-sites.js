/**
 * A species' sampling sites from NCBI (Geo markers, mc-geo-markers.js): its
 * sample records (BioSample, read through NCBI's E-utilities, no key) that
 * hold a latitude/longitude, as GeoJSON points — at the record's depth below
 * the sea surface when it gives one, with its fields for the tooltip. A
 * record naming a place without coordinates gives no point. The browser
 * keeps a species' points a week (IndexedDB; without it they are fetched each
 * time).
 */

const EUTILS = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';
const PAGE = 500; // records per summary request (NCBI's most in JSON)
const PACE_MS = 350; // NCBI asks for at most 3 requests a second without a key
const KEEP_MS = 7 * 24 * 3600 * 1000; // a week, like KEGG maps

/**
 * A species' points: those kept from the last week, else fetched (and kept).
 * @param {{id: number}} species - Its NCBI taxon id
 * @param {{signal?: AbortSignal, progress?: Function}} [options] - progress(done, total) while fetching
 * @returns {Promise<Object[]>} GeoJSON point features
 */
export async function sitesOf(species, options) {
    const kept = await readKept(species.id);
    if (kept) return kept;
    const features = await samplingSites(species, options);
    await keep(species.id, features);
    return features;
}

/**
 * A species' NCBI sample records holding a lat/lon, as points, fetched.
 * @param {{id: number}} species - Its NCBI taxon id
 * @param {{signal?: AbortSignal, progress?: Function}} [options] - progress(done, total)
 * @returns {Promise<Object[]>} GeoJSON point features
 */
export async function samplingSites(species, { signal, progress } = {}) {
    const term = `txid${species.id}[Organism:exp] AND lat_lon[Attribute Name]`;
    const search = await getJson(
        `${EUTILS}/esearch.fcgi?db=biosample&retmode=json&usehistory=y&retmax=0&term=${encodeURIComponent(term)}`,
        signal
    );
    const { count, webenv, querykey } = search.esearchresult || {};
    const total = Number(count) || 0;
    const features = [];
    progress?.(0, total);
    for (let start = 0; start < total; start += PAGE) {
        await pause(PACE_MS, signal);
        const page = await getJson(
            `${EUTILS}/esummary.fcgi?db=biosample&retmode=json&query_key=${querykey}&WebEnv=${webenv}&retstart=${start}&retmax=${PAGE}`,
            signal
        );
        const result = page.result || {};
        for (const uid of result.uids || []) {
            const feature = siteFeature(result[uid]);
            if (feature) features.push(feature);
        }
        progress?.(Math.min(start + PAGE, total), total);
    }
    return features;
}

/**
 * A BioSample summary as a point, null without coordinates: its altitude the
 * record's depth below the sea surface, when it gives one; its record's
 * fields for the tooltip.
 * @param {Object} doc - An esummary record (accession, organism, sampledata XML)
 * @returns {Object|null} GeoJSON feature
 */
export function siteFeature(doc) {
    const attrs = sampleAttributes(doc?.sampledata || '');
    const at = latLon(attrs.lat_lon);
    if (!at) return null;
    const depth = depthMetres(attrs.depth);
    const properties = {
        Record: doc.accession,
        Strain: usable(attrs.strain) || usable(attrs.isolate),
        Organism: doc.organism,
        Place: usable(attrs.geo_loc_name),
        Collected: usable(attrs.collection_date),
        Source: usable(attrs.isolation_source) || usable(attrs.env_medium),
        NCBI: `https://www.ncbi.nlm.nih.gov/biosample/${doc.accession}`,
    };
    for (const key of Object.keys(properties)) if (!properties[key]) delete properties[key];
    return {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: Number.isFinite(depth) ? [at.lon, at.lat, -depth] : [at.lon, at.lat] },
        properties,
    };
}

/**
 * "43.12 N 6.52 E" (INSDC) or signed decimals, latitude first.
 * @returns {{lat: number, lon: number}|null}
 */
export function latLon(text) {
    const m = usable(text).match(/^(-?\d+(?:\.\d+)?)\s*([NS])?[\s,;]+(-?\d+(?:\.\d+)?)\s*([EW])?$/i);
    if (!m || !m[2] !== !m[4]) return null;
    const lat = m[2]?.toUpperCase() === 'S' ? -m[1] : +m[1];
    const lon = m[4]?.toUpperCase() === 'W' ? -m[3] : +m[3];
    return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

/**
 * "5m", "135 m", "0-10 m", "0.5 km" → metres below the surface (a range: its middle).
 * @returns {number} NaN when unreadable
 */
export function depthMetres(text) {
    const m = usable(text).match(
        /^-?(\d+(?:\.\d+)?)(?:\s*(?:-|–|to)\s*(\d+(?:\.\d+)?))?\s*(km|cm|mm|m|meters?|metres?)?\.?$/i
    );
    if (!m) return NaN;
    const value = m[2] ? (+m[1] + +m[2]) / 2 : +m[1];
    const unit = (m[3] || 'm').toLowerCase();
    return value * ({ km: 1000, cm: 0.01, mm: 0.001 }[unit] ?? 1);
}

/** A BioSample's attributes by their harmonized name (else the submitter's), from its XML */
function sampleAttributes(xml) {
    const attrs = {};
    for (const [, head, text] of xml.matchAll(/<Attribute\b([^>]*)>([^<]*)<\/Attribute>/g)) {
        const name = (head.match(/harmonized_name="([^"]+)"/) || head.match(/attribute_name="([^"]+)"/))?.[1];
        if (name && !(name in attrs)) attrs[name] = decodeXml(text).trim();
    }
    return attrs;
}

function decodeXml(text) {
    return text
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, '&');
}

const MISSING =
    /^(?:(?:missing|not (?:applicable|collected|provided|available|determined|recorded)|restricted access|unknown|n\/?a|none|null)\b|-$)/i;

/** @returns {string} An attribute's value, '' when it says it is missing */
function usable(value) {
    const v = (value || '').trim();
    return v && !MISSING.test(v) ? v : '';
}

async function getJson(url, signal) {
    const res = await fetch(url, { signal });
    if (!res.ok) throw new Error(`NCBI: HTTP ${res.status}`);
    return res.json();
}

function pause(ms, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason);
        const timer = setTimeout(resolve, ms);
        signal?.addEventListener(
            'abort',
            () => {
                clearTimeout(timer);
                reject(signal.reason);
            },
            { once: true }
        );
    });
}

// ── Kept a week in the browser ───────────────────────────────────────────────

const DB = 'metacube-ncbi-sites';
const STORE = 'species';

function openKept() {
    return new Promise((resolve) => {
        try {
            const req = indexedDB.open(DB, 1);
            req.onupgradeneeded = () => req.result.createObjectStore(STORE);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
}

async function readKept(id) {
    const db = await openKept();
    if (!db) return null;
    return new Promise((resolve) => {
        const req = db.transaction(STORE).objectStore(STORE).get(id);
        req.onsuccess = () => {
            const kept = req.result;
            resolve(kept && Date.now() - kept.at < KEEP_MS ? kept.features : null);
            db.close();
        };
        req.onerror = () => {
            resolve(null);
            db.close();
        };
    });
}

async function keep(id, features) {
    const db = await openKept();
    if (!db) return;
    await new Promise((resolve) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put({ at: Date.now(), features }, id);
        tx.oncomplete = tx.onerror = tx.onabort = resolve;
    });
    db.close();
}
