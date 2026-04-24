/**
 * SOSAdapter.js — OGC SOS 2.0.0 Sensor Observation Service adapter.
 *
 * SOS is a temporal-point service: GetObservation returns time-indexed
 * measurements from in-situ sensors (buoys, AQ stations, weather posts).
 * Unlike WMS/WFS/WCS (all spatial-gridded), SOS is station-based — the
 * renderer plants THREE.Points at sensor lat/lon and attaches cached
 * per-station timeseries accessed via tooltip + timeline progress.
 *
 * Adapter shape mirrors WCS/WFS:
 *
 *   1. fetchServers()      → curated endpoints (unverified CORS status)
 *   2. fetchDatasets(url)  → flat list of observation offerings
 *   3. fetchParameters(url, offeringId)
 *                          → synthetic list keyed by observed-property;
 *                            each entry carries a resolved list of
 *                            {stationId, lat, lon, name} built from a
 *                            GetFeatureOfInterest call per offering.
 *   4. getExtents()        → lat/lon bbox from the offering's observedArea
 *                            (no depth row — v1 surface-only).
 *
 * `protocols` returns ['sos'] with no overlap with the numeric-stream
 * tokens, so the panel bypasses the stream loader entirely and routes
 * import through `_importSosDataset`.
 *
 * @license MIT
 */

import { ProtocolAdapter } from './ProtocolAdapter.js';
import { parseCapabilities } from '../parsers/sos/SosCapabilitiesParser.js';
import { parseGmlPoint } from '../parsers/sos/SosCapabilitiesParser.js';
import { createLogger } from '../../utils/Logger.js';

const log = createLogger('SOSAdapter');

/**
 * Curated SOS endpoints. Status = 'unknown' until live QA flags which
 * ones answer with CORS + SOS 2.0. The 52°North demo is the most
 * reliable starting point.
 */
export const SOS_PRESETS = [
    {
        id: 'sos-52north-demo',
        name: '52°North SOS Demo',
        url: 'https://sensorweb.demo.52north.org/52n-sos-webapp/sos/kvp',
        status: 'unknown',
    },
    {
        id: 'sos-eea-airquality',
        name: 'EEA Air Quality',
        url: 'https://discomap.eea.europa.eu/SensorObservationService/sos',
        status: 'unknown',
    },
    {
        id: 'sos-cencoos',
        name: 'CENCOOS (NOAA IOOS)',
        url: 'https://data.cencoos.org/sos',
        status: 'unknown',
    },
    {
        id: 'sos-pegelonline',
        name: 'PEGELONLINE (German rivers)',
        url: 'https://www.pegelonline.wsv.de/webservices/zeitreihen/v2/sos',
        status: 'unknown',
    },
];

/** Build the KVP GetCapabilities URL for a SOS service root. @private */
function _buildCapabilitiesUrl(serverUrl) {
    const u = new URL(serverUrl);
    u.searchParams.set('SERVICE', 'SOS');
    u.searchParams.set('VERSION', '2.0.0');
    u.searchParams.set('REQUEST', 'GetCapabilities');
    return u.toString();
}

/**
 * Build the GetFeatureOfInterest URL for an offering's procedure.
 * @private
 */
function _buildGetFOIUrl(serverUrl, procedure) {
    const u = new URL(serverUrl);
    u.searchParams.set('SERVICE', 'SOS');
    u.searchParams.set('VERSION', '2.0.0');
    u.searchParams.set('REQUEST', 'GetFeatureOfInterest');
    if (procedure) u.searchParams.set('procedure', procedure);
    return u.toString();
}

/**
 * Short human-readable label for an observed-property URI. NERC Vocab
 * Server URIs end in a path segment (e.g. `BEMVGZUL`); other servers
 * emit meaningful names (e.g. `http://…/air_temperature`). Take the last
 * non-empty path segment as the label; fall back to the full URI.
 * @private
 */
function _observedPropertyLabel(uri) {
    if (!uri) return '';
    const m = uri.match(/\/([^/]+)\/?$/);
    if (m && m[1]) return decodeURIComponent(m[1]);
    return uri;
}

/**
 * Parse a GetFeatureOfInterest response into [{id, lat, lon, name}].
 * Tolerant of servers that wrap stations in <sams:SF_SpatialSamplingFeature>
 * vs. direct <sa:SamplingPoint>. Non-DOMParser-backed; runs in the main thread.
 *
 * Exported for unit testability.
 */
export function parseFeaturesOfInterest(xmlText) {
    if (typeof xmlText !== 'string' || !xmlText.trim()) {
        return [];
    }
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlText, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length > 0) return [];

    const stations = [];
    // All SAMS / SamplingPoint / SF_SpatialSamplingFeature wrappers reach
    // <gml:Point> as a descendant. Iterate all <Point> elements; attach
    // the nearest enclosing <gml:identifier> + <gml:name> to it.
    const root = doc.documentElement;
    if (!root) return stations;

    // Walk features — match multiple tag names.
    const allFeatures = [];
    const collect = (tag) => {
        const list = doc.getElementsByTagName(tag);
        for (let i = 0; i < list.length; i++) {
            allFeatures.push(list[i]);
        }
        const localList = doc.getElementsByTagNameNS('*', tag);
        for (let i = 0; i < localList.length; i++) {
            if (!allFeatures.includes(localList[i])) allFeatures.push(localList[i]);
        }
    };
    // SOS 2.0 spec shape:
    collect('SF_SpatialSamplingFeature');
    collect('SamplingPoint');
    collect('MonitoringPoint');

    for (const feat of allFeatures) {
        let id = '';
        const idEl = feat.getElementsByTagNameNS?.('*', 'identifier')?.[0];
        if (idEl) id = (idEl.textContent || '').trim();
        if (!id) {
            const idAttr =
                feat.getAttribute?.('{http://www.opengis.net/gml/3.2}id') ||
                feat.getAttribute?.('id') ||
                '';
            id = idAttr;
        }
        let name = '';
        const nameEl = feat.getElementsByTagNameNS?.('*', 'name')?.[0];
        if (nameEl) name = (nameEl.textContent || '').trim();

        const pointEl = feat.getElementsByTagNameNS?.('*', 'Point')?.[0];
        const ll = parseGmlPoint(pointEl);
        if (!ll || !Number.isFinite(ll.lat) || !Number.isFinite(ll.lon)) continue;
        if (!id) continue;
        stations.push({
            id,
            lat: ll.lat,
            lon: ll.lon,
            name: name || id,
        });
    }
    return stations;
}

export class SOSAdapter extends ProtocolAdapter {
    constructor() {
        super();
        this._abortControllers = new Set();
        this._capsCache = new Map(); // serverUrl → parsed caps
        this._offeringIndex = new Map(); // serverUrl → Map(offeringId → offering)
        this._foiCache = new Map(); // `${serverUrl}|${offeringId}` → stations[]
        this._lastCapabilities = null;
    }

    get name() {
        return 'SOS';
    }

    // `sos` does NOT overlap with _createStreamLoader's OPeNDAP tokens, so
    // numeric streaming never runs for this adapter — SOS imports take the
    // panel's `_importSosDataset` path instead.
    get protocols() {
        return ['sos'];
    }

    async fetchServers() {
        return SOS_PRESETS.map((p) => ({
            id: p.id,
            name: p.name,
            url: p.url,
            status: p.status,
        }));
    }

    /**
     * Fetch + parse GetCapabilities. Returns a flat offering list. SOS has
     * no hierarchical navigation.
     */
    async fetchDatasets(serverUrl) {
        const ctrl = this._newController();
        let parsed;
        try {
            const capsUrl = _buildCapabilitiesUrl(serverUrl);
            const xmlText = await this._fetchText(capsUrl, ctrl.signal);
            parsed = parseCapabilities(xmlText, serverUrl);
        } finally {
            this._abortControllers.delete(ctrl);
        }

        this._capsCache.set(serverUrl, parsed);
        this._lastCapabilities = parsed;

        const index = new Map();
        for (const off of parsed.offerings) {
            if (off.id) index.set(off.id, off);
        }
        this._offeringIndex.set(serverUrl, index);

        log.info(
            `SOS ${serverUrl}: version ${parsed.version}, ${parsed.offerings.length} offerings, responseFormats=${parsed.responseFormats.length}`
        );

        return parsed.offerings.map((off) => ({
            id: off.id,
            title: off.name || off.id,
            isFolder: false,
        }));
    }

    /**
     * Return one synthetic "parameter" per observed property for the
     * selected offering. Each entry carries the full station list
     * (resolved via GetFeatureOfInterest if the offering didn't advertise
     * it inline) so the panel's import path can build the dataset
     * without a second adapter round-trip.
     *
     * @param {string} serverUrl
     * @param {string} offeringId
     */
    async fetchParameters(serverUrl, offeringId) {
        const index = this._offeringIndex.get(serverUrl);
        const offering = index ? index.get(offeringId) : null;
        if (!offering) {
            throw new Error(`SOS: offering "${offeringId}" not found in capabilities for ${serverUrl}`);
        }
        const caps = this._capsCache.get(serverUrl);

        // Resolve stations. Prefer advertised featureOfInterest URIs (when
        // present) + a parallel GetFeatureOfInterest fetch for their
        // lat/lon; fall back to a single procedure-scoped GetFeatureOfInterest
        // fetch otherwise.
        const cacheKey = `${serverUrl}|${offeringId}`;
        let stations = this._foiCache.get(cacheKey);
        if (!stations) {
            stations = await this._resolveStations(serverUrl, offering);
            this._foiCache.set(cacheKey, stations);
        }

        const observedProperties = offering.observedProperties || [];
        const parameters = [];
        for (const propUri of observedProperties) {
            const label = _observedPropertyLabel(propUri);
            parameters.push({
                id: propUri,
                name: label,
                longName: label,
                units: '',
                dims: [],
                range: null,
                // Extras for the SOS import path:
                sosOffering: offering,
                sosObservedProperty: propUri,
                sosStations: stations,
                sosVersion: caps?.version || '2.0.0',
                sosResponseFormats:
                    offering.responseFormats && offering.responseFormats.length > 0
                        ? offering.responseFormats
                        : caps?.responseFormats || [],
                sosServerUrl: serverUrl,
            });
        }
        return parameters;
    }

    /** Empty canonical info — SOS has no .das / .dds surface. */
    async fetchCanonicalInfo() {
        return { axes: {}, variables: {}, global: {} };
    }

    getCachedCanonicalInfo() {
        return null;
    }

    /**
     * Lat/lon extents from offering's observedArea. No depth row in v1.
     */
    getExtents(metadata) {
        const off = metadata?.sosOffering || null;
        if (!off) return {};
        // Prefer the offering's advertised bbox; fall back to station
        // envelope when the bbox is missing or degenerate.
        let bbox = off.bbox;
        if (!bbox || !Number.isFinite(bbox.west)) {
            const stations = metadata.sosStations || [];
            if (stations.length > 0) {
                let w = Infinity,
                    e = -Infinity,
                    s = Infinity,
                    n = -Infinity;
                for (const st of stations) {
                    if (st.lon < w) w = st.lon;
                    if (st.lon > e) e = st.lon;
                    if (st.lat < s) s = st.lat;
                    if (st.lat > n) n = st.lat;
                }
                if (Number.isFinite(w)) bbox = { west: w, south: s, east: e, north: n };
            }
        }
        if (!bbox) return {};
        return {
            lat: { min: bbox.south, max: bbox.north },
            lon: { min: bbox.west, max: bbox.east },
        };
    }

    getLastDatasetInfo() {
        return {
            variables: [],
            dimensions: {},
            globalAttributes: this._lastCapabilities?.service || {},
        };
    }

    abort() {
        for (const c of this._abortControllers) {
            try {
                c.abort();
            } catch {}
        }
        this._abortControllers.clear();
    }

    // ─────────────────────────────────────────────────────────────────
    // internals
    // ─────────────────────────────────────────────────────────────────

    _newController() {
        const ctrl = new AbortController();
        this._abortControllers.add(ctrl);
        return ctrl;
    }

    async _fetchText(url, signal) {
        const res = await fetch(url, {
            signal,
            headers: { Accept: 'application/xml, text/xml, */*' },
        });
        if (!res.ok) {
            const body = await res.text().catch(() => '');
            const err = new Error(`SOS: ${url} → HTTP ${res.status}: ${res.statusText}`);
            err.queryUrl = url;
            err.httpStatus = res.status;
            err.responseBody = body.slice(0, 4096);
            throw err;
        }
        return res.text();
    }

    /**
     * Resolve stations for an offering. Strategy:
     *   1. If offering.featuresOfInterest is non-empty, assume the names are
     *      enough for caller display and no lat/lon resolution is possible
     *      from caps alone — fetch GetFeatureOfInterest with procedure=
     *      offering.procedure to enumerate ALL stations for that procedure.
     *   2. Otherwise, still fetch GetFeatureOfInterest by procedure.
     * Returns a deduplicated station list.
     * @private
     */
    async _resolveStations(serverUrl, offering) {
        const ctrl = this._newController();
        try {
            const foiUrl = _buildGetFOIUrl(serverUrl, offering.procedure);
            const xmlText = await this._fetchText(foiUrl, ctrl.signal);
            const stations = parseFeaturesOfInterest(xmlText);
            // If the offering also advertised a featuresOfInterest list,
            // restrict to those (the procedure query may return a superset
            // for multi-offering procedures).
            const advertised = new Set((offering.featuresOfInterest || []).map((s) => s));
            if (advertised.size > 0) {
                const filtered = stations.filter((s) => advertised.has(s.id));
                if (filtered.length > 0) return filtered;
            }
            return stations;
        } catch (err) {
            log.warn(
                `SOS GetFeatureOfInterest failed for offering "${offering.id}": ${err?.message || err}`
            );
            return [];
        } finally {
            this._abortControllers.delete(ctrl);
        }
    }
}

export default SOSAdapter;
