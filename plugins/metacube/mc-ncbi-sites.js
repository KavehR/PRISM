/**
 * A species' sampling sites from NCBI (Geo markers, mc-geo-markers.js): its
 * sample records (BioSample, read through NCBI's E-utilities, no key) that
 * hold a latitude/longitude, as GeoJSON points — at the record's depth below
 * the sea surface when it gives one, with its fields for the tooltip. A
 * record naming a place without coordinates gives no point. The browser
 * keeps a species' points a week (mc-kept.js).
 */
import { getJson, pause } from './mc-fetch.js';
import { keptOr } from './mc-kept.js';

const EUTILS = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';
const PAGE = 500; // records per summary request (NCBI's most in JSON)
const PACE_MS = 350; // NCBI asks for at most 3 requests a second without a key
const KEPT = 'metacube-ncbi'; // the points kept, by species id

/**
 * A species' points: those kept from the last week, else fetched (and kept).
 * @param {{id: number}} species - Its NCBI taxon id
 * @param {{signal?: AbortSignal, progress?: Function}} [options] - progress(done, total) while fetching
 * @returns {Promise<Object[]>} GeoJSON point features
 */
export function sitesOf(species, options) {
    return keptOr(KEPT, species.id, () => samplingSites(species, options));
}

/**
 * A species' NCBI sample records holding a lat/lon, as points, fetched.
 * @param {{id: number}} species - Its NCBI taxon id
 * @param {{signal?: AbortSignal, progress?: Function}} [options] - progress(done, total)
 * @returns {Promise<Object[]>} GeoJSON point features
 */
export async function samplingSites(species, { signal, progress } = {}) {
    const search = await getJson(
        `${EUTILS}/esearch.fcgi?db=biosample&retmode=json&usehistory=y&retmax=0&term=${siteTerm(species)}`,
        signal,
        'NCBI'
    );
    const { count, webenv, querykey } = search.esearchresult || {};
    const total = Number(count) || 0;
    const features = [];
    progress?.(0, total);
    for (let start = 0; start < total; start += PAGE) {
        await pause(PACE_MS, signal);
        const page = await getJson(
            `${EUTILS}/esummary.fcgi?db=biosample&retmode=json&query_key=${querykey}&WebEnv=${webenv}&retstart=${start}&retmax=${PAGE}`,
            signal,
            'NCBI'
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
 * How many of a species' NCBI sample records have a latitude/longitude field
 * (some say it is missing: they give no point); none fetched.
 * @param {{id: number}} species - Its NCBI taxon id
 * @returns {Promise<number>}
 */
export async function siteCount(species, signal) {
    const search = await getJson(
        `${EUTILS}/esearch.fcgi?db=biosample&retmode=json&retmax=0&term=${siteTerm(species)}`,
        signal,
        'NCBI'
    );
    return Number(search.esearchresult?.count) || 0;
}

/** The search of a species' sample records with a latitude/longitude field, its taxon's below it too */
function siteTerm(species) {
    return encodeURIComponent(`txid${species.id}[Organism:exp] AND lat_lon[Attribute Name]`);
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
