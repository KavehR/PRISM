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
 *   2. Its kind is 'coverage', not 'grid': the panel imports the coverage
 *      as a 2-D field (its layer reads it) and never streams it.
 *
 * @license MIT
 */

import { ProtocolAdapter } from './ProtocolAdapter.js';
import { parseCapabilities } from '../parsers/wcs/WcsCapabilitiesParser.js';
import { parseCoverageGrid } from '../parsers/wcs/WcsDescribeParser.js';
import { createLogger } from '../../utils/Logger.js';

const log = createLogger('WCSAdapter');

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
    static protocol = {
        id: 'wcs',
        label: 'WCS',
        kind: 'coverage',
        savedName: 'wcs',
        datasetType: '2d-field',
        version: '2.0.1',
        importLabel: 'Import Coverage',
        urlExample: 'https://server.example.org/wcs',
    };

    constructor() {
        super();
        this._abortControllers = new Set();
        this._capsCache = new Map(); // serverUrl → parsed GetCapabilities
        this._coverageIndex = new Map(); // serverUrl → Map(coverageId → coverage)
        this._lastCapabilities = null;
        this._lastCoverage = null; // the coverage whose parameters were read last
    }

    get name() {
        return 'WCS';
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
     * via `param.wcsCoverage`.
     */
    async fetchParameters(serverUrl, coverageId) {
        const index = this._coverageIndex.get(serverUrl);
        const cov = index ? index.get(coverageId) : null;
        if (!cov) {
            throw new Error(`WCS: coverage "${coverageId}" not found in capabilities for ${serverUrl}`);
        }
        const caps = this._capsCache.get(serverUrl);
        this._lastCoverage = cov;
        // Its own grid (axes, cell size): the window's size check; unknown when not described
        const grid = await this._describe(serverUrl, coverageId, caps?.version || '2.0.1').catch((err) => {
            log.warn(`WCS: ${coverageId} not described (${err.message}): no size check`);
            return null;
        });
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
                wcsGrid: grid,
            },
        ];
    }

    /** A coverage's grid from its DescribeCoverage (WCS 2.x): WcsDescribeParser's shape, or null. */
    async _describe(serverUrl, coverageId, version) {
        if (!version.startsWith('2')) return null;
        const u = new URL(serverUrl);
        u.searchParams.set('SERVICE', 'WCS');
        u.searchParams.set('VERSION', version);
        u.searchParams.set('REQUEST', 'DescribeCoverage');
        u.searchParams.set('COVERAGEID', coverageId);
        const ctrl = this._newController();
        try {
            return parseCoverageGrid(await this._fetchText(u.toString(), ctrl.signal));
        } finally {
            this._abortControllers.delete(ctrl);
        }
    }

    /** No canonical .das / .dds for WCS — return a minimal empty shape. */
    async fetchCanonicalInfo() {
        return { axes: {}, variables: {}, global: {} };
    }

    getCachedCanonicalInfo() {
        return null;
    }

    /**
     * Extents from the selected coverage's WGS84 bounding box (the last one
     * whose parameters were read, unless given): the window's sliders. Depth
     * is out of scope for v1 (3D coverages deferred to v2).
     */
    getExtents(metadata) {
        const cov = metadata?.wcsCoverage || this._lastCoverage || null;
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
