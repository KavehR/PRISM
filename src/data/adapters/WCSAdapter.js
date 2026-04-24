/**
 * WCSAdapter.js — OGC WCS (2.0.1 + 1.1.2) protocol adapter.
 *
 * WCS is a gridded-coverage service: GetCoverage returns raw gridded data
 * (GeoTIFF most commonly, sometimes NetCDF). Unlike ERDDAP/OPeNDAP which
 * speak custom numeric protocols, WCS delivers a binary raster blob whose
 * decoding (GeoTIFF → Float32 grid) happens on the panel side via
 * `GeoTIFFDecoder`. Consequently this adapter diverges from the numeric
 * adapters the same way WMS/WFS do:
 *
 *   1. fetchParameters() returns a synthetic single-entry list keyed on
 *      the selected coverage — the panel's WCS branch shows no value-range
 *      probe and no extents depth row (WCS value ranges are known only
 *      AFTER decode, at which point GradientManager uses the decoded
 *      min/max).
 *
 *   2. `protocols` is ['wcs'] which does NOT overlap the tokens
 *      `_createStreamLoader` tests for. WCS import bypasses the numeric
 *      stream loaders entirely and routes through a WCS-specific import
 *      helper in RemoteDataPanel.
 *
 * @license MIT
 */

import { ProtocolAdapter } from './ProtocolAdapter.js';
import { parseCapabilities } from '../parsers/wcs/WcsCapabilitiesParser.js';
import { createLogger } from '../../utils/Logger.js';

const log = createLogger('WCSAdapter');

/**
 * Curated WCS endpoints. Only the GeoServer demo has been cross-verified
 * for CORS + WCS Core; everything else seeds 'unknown' and Kaveh flags
 * working ones during post-session QA.
 */
export const WCS_PRESETS = [
    {
        id: 'wcs-geoserver-demo',
        name: 'GeoServer Demo (Hocevar)',
        url: 'https://ahocevar.com/geoserver/wcs',
        status: 'ok',
    },
    {
        id: 'wcs-emodnet-bathymetry',
        name: 'EMODnet Bathymetry',
        url: 'https://ows.emodnet-bathymetry.eu/wcs',
        status: 'unknown',
    },
    {
        id: 'wcs-mundialis-srtm',
        name: 'Mundialis SRTM (public demo)',
        url: 'https://ows.mundialis.de/services/service',
        status: 'unknown',
    },
    {
        id: 'wcs-rasdaman-demo',
        name: 'Rasdaman EarthServer',
        url: 'https://ows.rasdaman.org/rasdaman/ows',
        status: 'unknown',
    },
];

/**
 * Build the GetCapabilities URL for a WCS service root. Omits VERSION so
 * the server picks its preferred one; the parser detects the version
 * attribute on the root element.
 * @private
 */
function _buildCapabilitiesUrl(serverUrl) {
    const u = new URL(serverUrl);
    u.searchParams.set('SERVICE', 'WCS');
    u.searchParams.set('REQUEST', 'GetCapabilities');
    return u.toString();
}

export class WCSAdapter extends ProtocolAdapter {
    constructor() {
        super();
        this._abortControllers = new Set();
        this._capsCache = new Map(); // serverUrl → parsed GetCapabilities
        this._coverageIndex = new Map(); // serverUrl → Map(coverageId → coverage)
        this._lastCapabilities = null;
    }

    get name() {
        return 'WCS';
    }

    // `wcs` does NOT overlap with _createStreamLoader's OPeNDAP tokens, so
    // numeric streaming never runs for this adapter — WCS imports take the
    // panel's `_importWcsDataset` path instead.
    get protocols() {
        return ['wcs'];
    }

    async fetchServers() {
        return WCS_PRESETS.map((p) => ({
            id: p.id,
            name: p.name,
            url: p.url,
            status: p.status,
        }));
    }

    /**
     * Fetch + parse GetCapabilities. Returns a flat list of named
     * coverages. WCS has no hierarchical navigation — every entry is a
     * leaf.
     *
     * @param {string} serverUrl
     * @returns {Promise<Array<{id: string, title: string, isFolder: boolean}>>}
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
        for (const cov of parsed.coverages) {
            if (cov.id) index.set(cov.id, cov);
        }
        this._coverageIndex.set(serverUrl, index);

        log.info(
            `WCS ${serverUrl}: version ${parsed.version}, ${parsed.coverages.length} coverages, formats=${parsed.formats.length}`
        );

        return parsed.coverages.map((cov) => ({
            id: cov.id,
            title: cov.title || cov.id,
            isFolder: false,
        }));
    }

    /**
     * Return a synthetic single-entry "parameter" list describing the
     * selected coverage. The panel's WCS import path detects this shape
     * via `param.spec === DataSpec.WCS_COVERAGE`.
     */
    async fetchParameters(serverUrl, coverageId) {
        const index = this._coverageIndex.get(serverUrl);
        const cov = index ? index.get(coverageId) : null;
        if (!cov) {
            throw new Error(`WCS: coverage "${coverageId}" not found in capabilities for ${serverUrl}`);
        }
        const caps = this._capsCache.get(serverUrl);
        return [
            {
                id: coverageId,
                name: coverageId,
                longName: cov.title || coverageId,
                units: '',
                dims: [],
                range: null,
                // Extras for the WCS import path:
                wcsCoverage: cov,
                wcsVersion: caps?.version || '2.0.1',
                wcsFormats: caps?.formats || [],
                wcsServerUrl: serverUrl,
            },
        ];
    }

    /** No canonical .das / .dds for WCS — return a minimal empty shape. */
    async fetchCanonicalInfo() {
        return { axes: {}, variables: {}, global: {} };
    }

    getCachedCanonicalInfo() {
        return null;
    }

    /**
     * Extents from the selected coverage's WGS84 bounding box. Depth is
     * out of scope for v1 (3D coverages deferred to v2).
     */
    getExtents(metadata) {
        const cov = metadata?.wcsCoverage || null;
        if (!cov?.bbox) return {};
        return {
            lat: { min: cov.bbox.south, max: cov.bbox.north },
            lon: { min: cov.bbox.west, max: cov.bbox.east },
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
            const err = new Error(`WCS: ${url} → HTTP ${res.status}: ${res.statusText}`);
            err.queryUrl = url;
            err.httpStatus = res.status;
            err.responseBody = body.slice(0, 4096);
            throw err;
        }
        return res.text();
    }
}

export default WCSAdapter;
