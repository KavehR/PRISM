/**
 * OPeNDAPAdapter.js — OPeNDAP (DAP2) protocol adapter.
 *
 * OPeNDAP has no cross-server catalog, so the cascade collapses one level:
 *   • fetchServers() returns a curated list of COMPLETE dataset URLs
 *     (e.g. `.../air.mon.mean.nc`) plus the panel's built-in "Custom URL…".
 *   • fetchDatasets(serverUrl) treats the URL as the dataset itself and
 *     returns a single entry so the Dataset dropdown still behaves like
 *     ERDDAP's cascade without any panel-side branching.
 *
 * Metadata is built by fetching `<url>.dds` + `<url>.das` and merging via
 * DDSParser/DASParser.
 *
 * @license MIT
 */

import { ProtocolAdapter } from './ProtocolAdapter.js';
import { parseDDS, flattenDDS, splitCoordsAndData } from '../parsers/dap/DDSParser.js';
import { parseDAS } from '../parsers/dap/DASParser.js';
import { createLogger } from '../../utils/Logger.js';

const log = createLogger('OPeNDAPAdapter');

/**
 * Curated preset dataset URLs. Each points at a complete OPeNDAP dataset
 * (not a server root). Status flag seeds the UI tooltip so users know
 * up-front which entries might need auth or might be CORS-blocked.
 *
 *   ok      — verified cross-origin-accessible public dataset
 *   unknown — public but not tested here; user may hit CORS
 *   auth    — requires login (EDL, Copernicus, etc.) — adapter surfaces
 *             the 401/403 with a friendly message in fetchParameters
 */
export const OPENDAP_PRESETS = [
    {
        id: 'opendap-psl-ersst',
        name: 'NOAA PSL — ERSST v5 monthly SST',
        url: 'https://psl.noaa.gov/thredds/dodsC/Datasets/noaa.ersst.v5/sst.mnmean.nc',
        status: 'unknown',
    },
    {
        id: 'opendap-psl-reanalysis',
        name: 'NOAA PSL — NCEP Reanalysis air.mon.mean',
        url: 'https://psl.noaa.gov/thredds/dodsC/Datasets/ncep.reanalysis.derived/surface/air.mon.mean.nc',
        status: 'unknown',
    },
    {
        id: 'opendap-unidata-demo',
        name: 'Unidata — Hyrax test (COADS climatology)',
        url: 'https://test.opendap.org/opendap/data/nc/coads_climatology.nc',
        status: 'unknown',
    },
    {
        id: 'opendap-ncei-woa18',
        name: 'NCEI — WOA18 temperature decav 1°',
        url: 'https://www.ncei.noaa.gov/thredds/dodsC/ncei/woa/temperature/decav/1.00/woa18_decav_t00_01.nc',
        status: 'unknown',
    },
    {
        id: 'opendap-gesdisc-auth',
        name: 'NASA GES DISC (requires Earthdata Login)',
        url: 'https://opendap.earthdata.nasa.gov/',
        status: 'auth',
    },
];

/**
 * Derive a human-readable title from a dataset URL's trailing path segment.
 * `.../air.mon.mean.nc` → "air.mon.mean"
 * @private
 */
function _titleFromUrl(url) {
    try {
        const u = new URL(url);
        const name = u.pathname.replace(/\/$/, '').split('/').pop() || url;
        return name.replace(/\.(nc|nc4|h5|hdf5)$/i, '');
    } catch {
        return url;
    }
}

export class OPeNDAPAdapter extends ProtocolAdapter {
    constructor() {
        super();
        this._abortControllers = new Set();
        this._canonicalCache = new Map(); // url → parsed DAS
        this._lastDatasetInfo = null;
    }

    get name() {
        return 'OPeNDAP';
    }

    get protocols() {
        return ['opendap', 'dap', 'dap2'];
    }

    async fetchServers() {
        return OPENDAP_PRESETS.map((p) => ({
            id: p.id,
            name: p.status === 'auth' ? `${p.name} 🔒` : p.name,
            url: p.url,
            status: p.status,
        }));
    }

    /**
     * OPeNDAP has no catalog — the "dataset list" is a single synthetic
     * entry representing the URL itself. The panel's existing cascade then
     * moves on to fetchParameters with this URL as `datasetId`.
     */
    async fetchDatasets(serverUrl) {
        const url = String(serverUrl || '').trim();
        if (!url) return [];
        return [
            {
                id: url,
                title: _titleFromUrl(url),
                institution: 'OPeNDAP',
            },
        ];
    }

    /**
     * Fetch `.dds` and `.das` in parallel, parse both, and merge into the
     * adapter's parameter-descriptor shape.
     */
    async fetchParameters(serverUrl, datasetId) {
        const base = String(datasetId || '').replace(/\/$/, '');
        const ctrl = this._newController();
        const signal = ctrl.signal;

        try {
            const [ddsText, dasText] = await Promise.all([
                this._fetchText(`${base}.dds`, signal),
                this._fetchText(`${base}.das`, signal).catch((err) => {
                    // DAS can fail without fatally blocking discovery — we can
                    // still expose variable names + dims from DDS alone.
                    log.warn(`.das fetch failed (${err.message}); continuing with DDS only`);
                    return '';
                }),
            ]);

            const dds = parseDDS(ddsText);
            const flat = flattenDDS(dds);
            const { data, coords } = splitCoordsAndData(flat);
            const das = dasText ? parseDAS(dasText) : { axes: {}, variables: {}, global: {} };

            this._canonicalCache.set(base, das);

            // Build the flat info object that the panel's import path + getLastDatasetInfo read.
            const dimNames = Object.keys(coords);
            const dimensionsObj = {};
            for (const k of dimNames) dimensionsObj[k] = true;

            const mergedVariables = [];
            for (const v of flat) {
                const attrs = das.variables[v.name] || {};
                mergedVariables.push({
                    name: v.name,
                    longName: attrs.long_name || attrs.standard_name || null,
                    units: typeof attrs.units === 'string' ? attrs.units : null,
                    dataType: v.type,
                    dimensions: v.dims.map((d) => d.name).filter(Boolean),
                    range: Array.isArray(attrs.actual_range) && attrs.actual_range.length === 2
                        ? attrs.actual_range
                        : null,
                    fillValue: Number.isFinite(attrs._FillValue) ? attrs._FillValue : null,
                });
            }

            this._lastDatasetInfo = {
                variables: mergedVariables,
                dimensions: dimensionsObj,
                globalAttributes: das.global,
            };

            // Return only data (non-coordinate) variables as selectable
            // parameters. The cascade builds extents from coords separately.
            return data.map((v) => {
                const attrs = das.variables[v.name] || {};
                const longName = attrs.long_name || attrs.standard_name || v.name;
                const range = Array.isArray(attrs.actual_range) && attrs.actual_range.length === 2
                    ? attrs.actual_range
                    : null;
                return {
                    id: v.name,
                    name: v.name,
                    longName,
                    units: typeof attrs.units === 'string' ? attrs.units : null,
                    dims: v.dims.map((d) => d.name).filter(Boolean),
                    range,
                    fillValue: Number.isFinite(attrs._FillValue) ? attrs._FillValue : null,
                };
            });
        } finally {
            this._abortControllers.delete(ctrl);
        }
    }

    /**
     * Canonical axis info — reuses the cached DAS parse from the preceding
     * fetchParameters. If the cache miss (rare — happens only when the panel
     * calls canonical before parameters), fetches .das once more.
     */
    async fetchCanonicalInfo(serverUrl, datasetId, signal) {
        const base = String(datasetId || '').replace(/\/$/, '');
        if (this._canonicalCache.has(base)) return this._canonicalCache.get(base);

        const ctrl = this._newController();
        const effectiveSignal = signal || ctrl.signal;
        try {
            const text = await this._fetchText(`${base}.das`, effectiveSignal);
            const parsed = parseDAS(text);
            this._canonicalCache.set(base, parsed);
            return parsed;
        } finally {
            this._abortControllers.delete(ctrl);
        }
    }

    /** Cached-only lookup. */
    getCachedCanonicalInfo(serverUrl, datasetId) {
        const base = String(datasetId || '').replace(/\/$/, '');
        return this._canonicalCache.get(base) || null;
    }

    /**
     * Extents from the last fetchParameters pass.  Prefers DAS actual_range
     * tuples (sorted min/max) and falls back to the most-recent canonical
     * info if available.
     */
    getExtents(metadata) {
        const info = metadata || this._lastDatasetInfo;
        if (!info) return {};

        const out = {};
        for (const v of info.variables) {
            const axis = _axisKey(v.name);
            if (!axis) continue;
            if (!Array.isArray(v.range) || v.range.length < 2) continue;
            const a = Number(v.range[0]);
            const b = Number(v.range[1]);
            if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
            const min = Math.min(a, b);
            const max = Math.max(a, b);
            if (axis === 'time') out.time = { min: String(min), max: String(max) };
            else out[axis] = { min, max };
        }
        return out;
    }

    /** Panel's import path reads this via _finalizeStream. */
    getLastDatasetInfo() {
        return this._lastDatasetInfo;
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
        const res = await fetch(url, { signal, headers: { Accept: 'text/plain, */*' } });
        if (!res.ok) {
            const body = await res.text().catch(() => '');
            const err = new Error(`OPeNDAP: ${url} → HTTP ${res.status}: ${res.statusText}`);
            err.queryUrl = url;
            err.httpStatus = res.status;
            err.responseBody = body.slice(0, 4096);
            throw err;
        }
        return res.text();
    }
}

/**
 * Flip a coordinate variable name to the axis key used by the panel.
 * Centralized here so both getExtents and adapter consumers agree.
 * @private
 */
function _axisKey(name) {
    const ln = (name || '').toLowerCase();
    if (ln === 'lat' || ln === 'latitude' || ln === 'y') return 'lat';
    if (ln === 'lon' || ln === 'longitude' || ln === 'x') return 'lon';
    if (ln === 'depth' || ln === 'altitude' || ln === 'z' || ln === 'lev' || ln === 'level' || ln === 'pressure' || ln === 'plev')
        return 'depth';
    if (ln === 'time' || ln === 't') return 'time';
    return null;
}

export default OPeNDAPAdapter;
