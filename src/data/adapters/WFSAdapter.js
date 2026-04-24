/**
 * WFSAdapter.js — OGC WFS (2.0.0 + 1.1.0) protocol adapter.
 *
 * WFS is a vector service: GetFeature returns a GeoJSON (or GML) feature
 * collection — points, lines, polygons with attribute tables. Not raster,
 * not gridded numeric. Consequently this adapter diverges from the
 * numeric adapters the same way WMSAdapter does:
 *
 *   1. fetchParameters() returns a synthetic single-entry list keyed on
 *      the selected feature type — the panel's WFS branch shows no
 *      value-range probe and no extents depth row.
 *
 *   2. `protocols` is ['wfs'] which does NOT overlap the tokens
 *      `_createStreamLoader` tests for. WFS import bypasses the numeric
 *      stream loaders entirely and routes through a WFS-specific import
 *      helper in RemoteDataPanel.
 *
 * @license MIT
 */

import { ProtocolAdapter } from './ProtocolAdapter.js';
import { parseCapabilities } from '../parsers/wfs/WfsCapabilitiesParser.js';
import { createLogger } from '../../utils/Logger.js';

const log = createLogger('WFSAdapter');

/**
 * Curated WFS endpoints. CORS posture varies across servers and over
 * time, so every preset except the GeoServer demo seeds with 'unknown'
 * and Kaveh flags working ones during the post-session QA batch.
 */
export const WFS_PRESETS = [
    {
        id: 'wfs-geoserver-demo',
        name: 'GeoServer Demo (Hocevar)',
        url: 'https://ahocevar.com/geoserver/wfs',
        status: 'ok',
    },
    {
        id: 'wfs-emodnet-biology',
        name: 'EMODnet Biology',
        url: 'https://geo.vliz.be/geoserver/Emodnetbio/wfs',
        status: 'unknown',
    },
    {
        id: 'wfs-emodnet-humanactivities',
        name: 'EMODnet Human Activities',
        url: 'https://ows.emodnet-humanactivities.eu/wfs',
        status: 'unknown',
    },
    {
        id: 'wfs-seadatanet-cdi',
        name: 'SeaDataNet CDI',
        url: 'https://cdi.seadatanet.org/wfs',
        status: 'unknown',
    },
];

/**
 * Build the GetCapabilities URL for a WFS service root. Merges into any
 * query already on the URL rather than overwriting.
 * @private
 */
function _buildCapabilitiesUrl(serverUrl) {
    const u = new URL(serverUrl);
    u.searchParams.set('SERVICE', 'WFS');
    u.searchParams.set('REQUEST', 'GetCapabilities');
    // No VERSION — let the server pick its preferred one; the parser
    // detects the version attribute on the root element.
    return u.toString();
}

export class WFSAdapter extends ProtocolAdapter {
    constructor() {
        super();
        this._abortControllers = new Set();
        this._capsCache = new Map(); // serverUrl → parsed GetCapabilities
        this._featureIndex = new Map(); // serverUrl → Map(featureTypeName → featureType)
        this._lastCapabilities = null;
    }

    get name() {
        return 'WFS';
    }

    // `wfs` does NOT overlap with _createStreamLoader's OPeNDAP tokens,
    // so numeric streaming never runs for this adapter — WFS imports
    // take the panel's `_importWfsDataset` path instead.
    get protocols() {
        return ['wfs'];
    }

    async fetchServers() {
        return WFS_PRESETS.map((p) => ({
            id: p.id,
            name: p.name,
            url: p.url,
            status: p.status,
        }));
    }

    /**
     * Fetch + parse GetCapabilities. Returns a flat list of named feature
     * types. WFS has no hierarchical navigation — every entry is a leaf.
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
        for (const ft of parsed.featureTypes) {
            if (ft.name) index.set(ft.name, ft);
        }
        this._featureIndex.set(serverUrl, index);

        log.info(
            `WFS ${serverUrl}: version ${parsed.version}, ${parsed.featureTypes.length} feature types, outputFormats=${
                parsed.outputFormats.length
            }`
        );

        return parsed.featureTypes.map((ft) => ({
            id: ft.name,
            title: ft.title || ft.name,
            isFolder: false,
        }));
    }

    /**
     * Return a synthetic single-entry "parameter" list describing the
     * selected feature type. The panel's WFS import path detects this
     * shape via `param.spec === DataSpec.WFS_VECTOR`.
     */
    async fetchParameters(serverUrl, typeName) {
        const index = this._featureIndex.get(serverUrl);
        const ft = index ? index.get(typeName) : null;
        if (!ft) {
            throw new Error(`WFS: feature type "${typeName}" not found in capabilities for ${serverUrl}`);
        }
        const caps = this._capsCache.get(serverUrl);
        return [
            {
                id: typeName,
                name: typeName,
                longName: ft.title || typeName,
                units: '',
                dims: [],
                range: null,
                // Extras for the WFS import path:
                wfsFeatureType: ft,
                wfsVersion: caps?.version || '2.0.0',
                wfsOutputFormats: caps?.outputFormats || [],
                wfsServerUrl: serverUrl,
            },
        ];
    }

    /**
     * No canonical .das / .dds for WFS. Return a minimal shape so the
     * panel's `_mergeExtents` path still sees a consistent adapter API.
     */
    async fetchCanonicalInfo() {
        return { axes: {}, variables: {}, global: {} };
    }

    getCachedCanonicalInfo() {
        return null;
    }

    /**
     * Extents pulled from the selected feature type's WGS84 bounding box.
     * WFS has no depth / time axes in v1 scope (temporal WFS is deferred),
     * so only lat + lon surface.
     */
    getExtents(metadata) {
        const ft = metadata?.wfsFeatureType || null;
        if (!ft?.bbox) return {};
        return {
            lat: { min: ft.bbox.south, max: ft.bbox.north },
            lon: { min: ft.bbox.west, max: ft.bbox.east },
        };
    }

    /**
     * Panel reads this for the "last info" hint. For WFS we surface an
     * empty variables/dimensions shape — the import path is dedicated and
     * never calls `Dataset.inferControlSchema` against this.
     */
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
            const err = new Error(`WFS: ${url} → HTTP ${res.status}: ${res.statusText}`);
            err.queryUrl = url;
            err.httpStatus = res.status;
            err.responseBody = body.slice(0, 4096);
            throw err;
        }
        return res.text();
    }
}

export default WFSAdapter;
