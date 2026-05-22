/**
 * WMSAdapter.js — OGC WMS (1.3.0 + 1.1.1) protocol adapter.
 *
 * WMS is a raster service: GetMap returns a pre-rendered PNG/JPEG tile of the
 * requested layer, NOT numeric gridded data. Consequently this adapter
 * diverges from the ERDDAP/OPeNDAP/THREDDS shape at two points:
 *
 *   1. fetchParameters() returns a synthetic single-entry list keyed on the
 *      selected layer — style/dimension pickers live in the "parameter"
 *      descriptor rather than in the cascade's extent/time rows.
 *
 *   2. `protocols` is ['wms', 'wmts'] which does NOT overlap the tokens
 *      `_createStreamLoader` tests for. That means the panel's stream-loader
 *      factory never picks a loader for this adapter — WMS import bypasses
 *      `_streamVolumeDataset` / `_streamCurrentsDataset` and routes through
 *      a WMS-specific import helper instead (see RemoteDataPanel).
 *
 * @license MIT
 */

import { ProtocolAdapter } from './ProtocolAdapter.js';
import { parseCapabilities, flattenLayerTree } from '../parsers/wms/WmsCapabilitiesParser.js';
import { createLogger } from '../../utils/Logger.js';

const log = createLogger('WMSAdapter');

/**
 * Curated WMS endpoints. GetCapabilities + GetMap CORS posture changes over
 * time, so every preset seeds with `unknown` and Kaveh flags working ones
 * during the post-session QA batch.
 */
export const WMS_PRESETS = [
    {
        id: 'wms-nasa-gibs',
        name: 'NASA GIBS (Global Imagery)',
        url: 'https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi',
        status: 'ok',
    },
    {
        id: 'wms-gebco',
        name: 'GEBCO Bathymetry',
        url: 'https://wms.gebco.net/mapserv',
        status: 'ok',
    },
    {
        id: 'wms-emodnet-bathymetry',
        name: 'EMODnet Bathymetry',
        url: 'https://ows.emodnet-bathymetry.eu/wms',
        status: 'ok',
    },
    {
        id: 'wms-geoserver-demo',
        name: 'GeoServer Demo (Hocevar)',
        url: 'https://ahocevar.com/geoserver/wms',
        status: 'ok',
    },
    {
        id: 'wms-copernicus-marine',
        name: 'Copernicus Marine',
        url: 'https://wms.marine.copernicus.eu/ows/wms',
        status: 'unknown',
    },
    {
        id: 'wms-nowcoast-rtma',
        name: 'NOAA nowCOAST — RTMA',
        url: 'https://nowcoast.noaa.gov/arcgis/services/nowcoast/analysis_meteohydro_sfc_rtma_time/MapServer/WMSServer',
        status: 'unknown',
    },
    {
        id: 'wms-emodnet-physics',
        name: 'EMODnet Physics (ERDDAP WMS)',
        url: 'https://erddap.emodnet-physics.eu/erddap/wms/EP_ERD_INT_PSAL_V_AL_RE/request',
        status: 'unknown',
    },
];

/**
 * Build the GetCapabilities URL for a given service root. If the URL already
 * carries query parameters, we merge rather than overwrite.
 * @private
 */
function _buildCapabilitiesUrl(serverUrl) {
    const u = new URL(serverUrl);
    // Many servers accept both lowercase and uppercase parameter names; we
    // emit uppercase per spec. SERVICE=WMS is required.
    u.searchParams.set('SERVICE', 'WMS');
    u.searchParams.set('REQUEST', 'GetCapabilities');
    // No VERSION — let the server pick its preferred one, then the parser
    // detects the emitted root tag. This is what every production client does.
    return u.toString();
}

export class WMSAdapter extends ProtocolAdapter {
    constructor() {
        super();
        this._abortControllers = new Set();
        this._capsCache = new Map(); // serverUrl → parsed GetCapabilities
        this._layerIndex = new Map(); // serverUrl → Map(layerName → layer)
        this._lastCapabilities = null; // most-recent parse (for panel hints)
    }

    get name() {
        return 'WMS';
    }

    // `wms` + `wmts` are the tokens the panel's `_createStreamLoader` uses
    // when routing to ERDDAP / OPeNDAP stream loaders — neither matches, so
    // the factory falls through to the numeric loader path that the panel
    // bypasses entirely for WMS imports.
    get protocols() {
        return ['wms', 'wmts'];
    }

    async fetchServers() {
        return WMS_PRESETS.map((p) => ({
            id: p.id,
            name: p.name,
            url: p.url,
            status: p.status,
        }));
    }

    /**
     * Fetch + parse GetCapabilities. Returns a flattened list with folder
     * entries for named-parent layers and leaf entries (name + queryable) for
     * renderable layers. Folders are NOT navigable back/forward like THREDDS
     * — the tree is one walk, so the panel renders them as indented siblings
     * in a flat dropdown.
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

        // Build a lookup index from layer name → layer (for fetchParameters).
        const index = new Map();
        const walk = (node) => {
            if (node.name) index.set(node.name, node);
            if (node.children) for (const k of node.children) walk(k);
        };
        for (const r of parsed.layers) walk(r);
        this._layerIndex.set(serverUrl, index);

        const entries = flattenLayerTree(parsed.layers);
        const leafCount = entries.filter((e) => !e.isFolder).length;
        log.info(
            `WMS ${serverUrl}: version ${parsed.version}, ${entries.length} entries, ${leafCount} renderable layers`
        );
        return entries.map(({ id, title, isFolder }) => ({ id, title, isFolder }));
    }

    /**
     * Return a synthetic single-entry "parameter" list describing the
     * selected layer's rendering controls (styles + dimensions). The panel's
     * import path detects this shape via `param.spec === DataSpec.WMS_OVERLAY`.
     */
    async fetchParameters(serverUrl, layerName) {
        const index = this._layerIndex.get(serverUrl);
        const layer = index ? index.get(layerName) : null;
        if (!layer) {
            throw new Error(`WMS: layer "${layerName}" not found in capabilities for ${serverUrl}`);
        }
        const caps = this._capsCache.get(serverUrl);
        return [
            {
                id: layerName,
                name: layerName,
                longName: layer.title || layerName,
                units: '',
                dims: [],
                range: null,
                // Extras for WMS import path:
                wmsLayer: layer,
                wmsVersion: caps?.version || '1.3.0',
                wmsFormats: caps?.formats || [],
                wmsServerUrl: serverUrl,
            },
        ];
    }

    /**
     * No canonical .das / .dds for WMS. Return a minimal shape so the panel's
     * `_mergeExtents` still works — it only looks at keys it expects.
     */
    async fetchCanonicalInfo() {
        return { axes: {}, variables: {}, global: {} };
    }

    getCachedCanonicalInfo() {
        return null;
    }

    /**
     * Extents pulled from the selected layer's BBox. Depth is sourced from
     * an `elevation` dimension when present; otherwise left undefined so the
     * panel hides the depth slider.
     *
     * `metadata` is optional; the panel calls this after fetchParameters, so
     * we key on the stash.
     */
    getExtents(metadata) {
        const layer = metadata?.wmsLayer || this._lastSelectedLayer || null;
        if (!layer?.bbox) return {};
        const out = {
            lat: { min: layer.bbox.south, max: layer.bbox.north },
            lon: { min: layer.bbox.west, max: layer.bbox.east },
        };
        const elev = layer.dimensions?.elevation;
        if (elev?.values?.length) {
            const nums = elev.values.map((v) => Number(v)).filter(Number.isFinite);
            if (nums.length >= 2) {
                out.depth = { min: Math.min(...nums), max: Math.max(...nums) };
            }
        }
        const time = layer.dimensions?.time;
        if (time?.values?.length) {
            out.time = {
                min: time.values[0],
                max: time.values[time.values.length - 1],
            };
        }
        return out;
    }

    /**
     * Panel reads this for the ERDDAP-style "last info" hint. For WMS we
     * surface a thin shape keyed by the selected layer's dimension names,
     * which the panel's inferControlSchema-like code ignores (WMS takes a
     * separate import path) but that keeps the interface uniform.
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
            const err = new Error(`WMS: ${url} → HTTP ${res.status}: ${res.statusText}`);
            err.queryUrl = url;
            err.httpStatus = res.status;
            err.responseBody = body.slice(0, 4096);
            throw err;
        }
        return res.text();
    }
}

export default WMSAdapter;
