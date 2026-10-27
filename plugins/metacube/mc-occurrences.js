/**
 * A species' records from OBIS (the Ocean Biodiversity Information System)
 * and GBIF (the Global Biodiversity Information Facility), for Geo markers
 * (mc-geo-markers.js): each record holding a position, as a GeoJSON point at
 * its depth below the sea surface (OBIS, GBIF) or its elevation (GBIF, on
 * land), with its fields for the tooltip. Absence records ("looked for, not
 * found") give no point. At most OBIS_LIMIT / GBIF_LIMIT records a species
 * (past the limit: the first ones the source sends). GBIF's points leave out
 * what OBIS holds (each record drawn once): records GBIF got through the OBIS
 * network, and those at an OBIS record's place and date. A GBIF record's own
 * photo (an iNaturalist observation's) goes with its point (`_picture`, its
 * author and licence: the tooltip shows it). The browser keeps a
 * species' points, and its ids by name, a week (mc-kept.js). Both services
 * answer browsers directly (CORS), no key.
 */
import { getJson, pause } from './mc-fetch.js';
import { keptOr } from './mc-kept.js';

const OBIS = 'https://api.obis.org/v3';
const GBIF = 'https://api.gbif.org/v1';
export const OBIS_LIMIT = 20000;
export const GBIF_LIMIT = 10000;
const OBIS_PAGE = 10000; // OBIS's most per request
const GBIF_PAGE = 300; // GBIF's most per request
const GBIF_PACE_MS = 500; // between GBIF's pages (it answers 429 to a rush)
// GBIF's records drawn: with a position, no geospatial issue, present (not absences)
const GBIF_DRAWN = '&hasCoordinate=true&hasGeospatialIssue=false&occurrenceStatus=PRESENT';
// GBIF's key of the OBIS network (datasets OBIS publishes through GBIF)
const OBIS_NETWORK = '2b7c7b4f-4d4f-40d3-94de-c28b6fa054a6';
const OBIS_FIELDS = [
    'id',
    'decimalLongitude',
    'decimalLatitude',
    'depth',
    'eventDate',
    'scientificName',
    'basisOfRecord',
    'datasetName',
    'dataset_id',
    'institutionCode',
    'absence',
].join(',');
const KEPT_OBIS = 'metacube-obis';
const KEPT_GBIF = 'metacube-gbif';

/**
 * A species' OBIS points, kept a week.
 * @param {{id: number}} taxon - Its OBIS (WoRMS) id
 * @param {{signal?: AbortSignal, progress?: Function}} [options] - progress(done, total) while fetching
 * @returns {Promise<Object[]>} GeoJSON point features
 */
export function obisOf(taxon, options) {
    return keptOr(KEPT_OBIS, taxon.id, () => obisRecords(taxon, options));
}

/**
 * A species' GBIF points, kept a week, without what OBIS holds.
 * @param {{key: number}} taxon - Its GBIF backbone key
 * @param {Object[]} obisFeatures - The species' OBIS points (their places and dates left out)
 * @param {{signal?: AbortSignal, progress?: Function}} [options]
 * @returns {Promise<Object[]>} GeoJSON point features
 */
export function gbifOf(taxon, obisFeatures, options) {
    return keptOr(KEPT_GBIF, taxon.key, () => gbifRecords(taxon, { ...options, skip: placesOf(obisFeatures) }));
}

/**
 * A species' OBIS records with a position, as points, fetched.
 * @param {{id: number}} taxon
 * @param {{signal?: AbortSignal, progress?: Function, limit?: number}} [options]
 */
export async function obisRecords(taxon, { signal, progress, limit = OBIS_LIMIT } = {}) {
    const features = [];
    let after = null;
    let total = null;
    let read = 0;
    while (read < limit) {
        const size = Math.min(OBIS_PAGE, limit - read);
        const page = await getJson(
            `${OBIS}/occurrence?taxonid=${taxon.id}&size=${size}&fields=${OBIS_FIELDS}${after ? `&after=${after}` : ''}`,
            signal,
            'OBIS'
        );
        const results = page.results || [];
        total ??= Math.min(Number(page.total) || 0, limit);
        for (const rec of results) {
            const feature = obisFeature(rec);
            if (feature) features.push(feature);
        }
        read += results.length;
        progress?.(Math.min(read, total), total);
        if (results.length < size) break;
        after = results[results.length - 1].id;
    }
    return features;
}

/**
 * A species' GBIF records with a position, as points, fetched: present
 * records without geospatial issues, those of the OBIS network and those at
 * a skipped place and date left out.
 * @param {{key: number}} taxon
 * @param {{signal?: AbortSignal, progress?: Function, limit?: number, skip?: Set<string>}} [options]
 */
export async function gbifRecords(taxon, { signal, progress, limit = GBIF_LIMIT, skip = new Set() } = {}) {
    const features = [];
    let total = null;
    for (let offset = 0; offset < limit; offset += GBIF_PAGE) {
        if (offset) await pause(GBIF_PACE_MS, signal);
        const size = Math.min(GBIF_PAGE, limit - offset);
        const page = await getJson(
            `${GBIF}/occurrence/search?taxonKey=${taxon.key}${GBIF_DRAWN}&limit=${size}&offset=${offset}`,
            signal,
            'GBIF'
        );
        const results = page.results || [];
        total ??= Math.min(Number(page.count) || 0, limit);
        for (const rec of results) {
            if ((rec.networkKeys || []).includes(OBIS_NETWORK)) continue;
            const feature = gbifFeature(rec);
            if (feature && !skip.has(placeOf(feature))) features.push(feature);
        }
        progress?.(Math.min(offset + results.length, total), total);
        if (page.endOfRecords || results.length < size) break;
    }
    return features;
}

/**
 * How many records OBIS has of a species (absences among them); none fetched.
 * @param {{id: number}} taxon
 * @returns {Promise<number>}
 */
export async function obisCount(taxon, signal) {
    const page = await getJson(`${OBIS}/occurrence?taxonid=${taxon.id}&size=1&fields=id`, signal, 'OBIS');
    return Number(page.total) || 0;
}

/**
 * How many records GBIF has of a species to draw (OBIS's among them); none fetched.
 * @param {{key: number}} taxon
 * @returns {Promise<number>}
 */
export async function gbifCount(taxon, signal) {
    const page = await getJson(`${GBIF}/occurrence/search?taxonKey=${taxon.key}${GBIF_DRAWN}&limit=0`, signal, 'GBIF');
    return Number(page.count) || 0;
}

/**
 * An OBIS record as a point, null without a position or when absent: at its
 * depth below the sea surface when it gives one.
 */
export function obisFeature(rec) {
    const lon = Number(rec?.decimalLongitude);
    const lat = Number(rec?.decimalLatitude);
    if (rec?.absence || !onEarth(lon, lat)) return null;
    const depth = Number(rec.depth);
    return feature(lon, lat, Number.isFinite(depth) ? -depth : NaN, {
        Organism: rec.scientificName,
        Dataset: rec.datasetName,
        Institution: rec.institutionCode,
        Observed: dayOf(rec.eventDate),
        Kind: kindOf(rec.basisOfRecord),
        OBIS: rec.dataset_id ? `https://obis.org/dataset/${rec.dataset_id}` : null,
    });
}

/**
 * A GBIF record as a point, null without a position: at its elevation less
 * its depth (a lake's floor, the sea's), when it gives them.
 */
export function gbifFeature(rec) {
    const lon = Number(rec?.decimalLongitude);
    const lat = Number(rec?.decimalLatitude);
    if (!onEarth(lon, lat)) return null;
    const depth = Number(rec.depth);
    const elevation = Number(rec.elevation);
    const altitude =
        Number.isFinite(depth) || Number.isFinite(elevation)
            ? (Number.isFinite(elevation) ? elevation : 0) - (Number.isFinite(depth) ? depth : 0)
            : NaN;
    return feature(lon, lat, altitude, {
        Organism: rec.scientificName,
        Dataset: rec.datasetName,
        Institution: rec.institutionCode,
        Observed: dayOf(rec.eventDate),
        Kind: kindOf(rec.basisOfRecord),
        Country: rec.country,
        Licence: licenceOf(rec.license),
        GBIF: rec.key ? `https://www.gbif.org/occurrence/${rec.key}` : null,
        _picture: recordPhoto(rec),
    });
}

/**
 * A GBIF record's own photo (its first still image, on https): iNaturalist's
 * medium size rather than its original, its author and licence.
 * @returns {{url, page, credit, licence, source}|null}
 */
function recordPhoto(rec) {
    const media = (rec.media || []).find((m) => m.type === 'StillImage' && /^https:\/\//.test(m.identifier || ''));
    if (!media) return null;
    return {
        url: media.identifier.replace(/\/original\.(jpe?g|png)$/i, '/medium.$1'),
        page: rec.key ? `https://www.gbif.org/occurrence/${rec.key}` : '',
        credit: media.creator || media.rightsHolder || '',
        licence: licenceOf(media.license),
        source: media.publisher ? `${media.publisher} via GBIF` : 'GBIF',
    };
}

/**
 * A species' OBIS id by its name, kept a week: its accepted WoRMS taxon,
 * an exact match only.
 * @returns {Promise<{id: number, name: string}|null>}
 */
export function obisTaxon(name, signal) {
    return keptOr(KEPT_OBIS, `name:${name}`, async () => {
        const list = await getJson(`${OBIS}/taxon/complete/verbose/${encodeURIComponent(name)}`, signal, 'OBIS');
        const hit = (Array.isArray(list) ? list : []).find(
            (t) => t.scientificName?.toLowerCase() === name.toLowerCase()
        );
        if (!hit) return null;
        const id = Number(hit.acceptedNameUsageID) || Number(hit.id);
        return Number.isFinite(id) ? { id, name: hit.scientificName } : null;
    });
}

/**
 * A species' GBIF backbone key by its name, kept a week: its accepted
 * taxon, an exact match only.
 * @returns {Promise<{key: number, name: string}|null>}
 */
export function gbifTaxon(name, signal) {
    return keptOr(KEPT_GBIF, `name:${name}`, async () => {
        const m = await getJson(`${GBIF}/species/match?strict=true&name=${encodeURIComponent(name)}`, signal, 'GBIF');
        if (m.matchType !== 'EXACT' || !m.usageKey) return null;
        return { key: m.acceptedUsageKey ?? m.usageKey, name: m.canonicalName || name };
    });
}

/** A point's place and day: an OBIS record GBIF also holds is at the same */
function placeOf(f) {
    const [lon, lat] = f.geometry.coordinates;
    return `${lon.toFixed(4)},${lat.toFixed(4)},${f.properties.Observed || ''}`;
}

function placesOf(features = []) {
    return new Set(features.map(placeOf));
}

function feature(lon, lat, altitude, properties) {
    for (const key of Object.keys(properties)) if (!properties[key]) delete properties[key];
    return {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: Number.isFinite(altitude) ? [lon, lat, altitude] : [lon, lat] },
        properties,
    };
}

function onEarth(lon, lat) {
    return Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
}

/** "2022-04-17T10:31:00+02:00" → "2022-04-17" (a period: its start) */
function dayOf(date) {
    return typeof date === 'string' ? date.slice(0, 10) : '';
}

/** "HUMAN_OBSERVATION" / "HumanObservation" → "Human observation" */
function kindOf(basis) {
    if (typeof basis !== 'string' || !basis) return '';
    const words = basis
        .replace(/_/g, ' ')
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .toLowerCase();
    return words[0].toUpperCase() + words.slice(1);
}

/** "http://creativecommons.org/licenses/by-nc/4.0/legalcode" → "CC BY-NC 4.0" */
function licenceOf(url) {
    const m = typeof url === 'string' && url.match(/licenses\/([a-z-]+)\/([\d.]+)/i);
    if (m) return `CC ${m[1].toUpperCase()} ${m[2]}`;
    return /publicdomain\/zero/i.test(url || '') ? 'CC0 1.0' : url || '';
}
