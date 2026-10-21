/**
 * OPeNDAPAdapter.js — OPeNDAP (DAP2) protocol adapter.
 *
 * OPeNDAP has no cross-server catalog, so the cascade collapses one level:
 *   • fetchServers() returns the COMPLETE dataset URLs this install lists
 *     (data/servers.json, e.g. `.../air.mon.mean.nc`); the panel adds
 *     "Custom URL…".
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
import { OPeNDAPStreamLoader, fetchDapText } from '../loaders/OPeNDAPStreamLoader.js';
import { axisExtents } from '../cf.js';
import { createLogger } from '../../utils/Logger.js';

const log = createLogger('OPeNDAPAdapter');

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
    static protocol = {
        id: 'opendap',
        label: 'OPeNDAP',
        kind: 'grid',
        loader: 'opendap',
        savedName: 'opendap',
        urlExample: 'https://server.example.org/thredds/dodsC/dataset.nc',
    };

    constructor() {
        super();
        this._abortControllers = new Set();
        this._canonicalCache = new Map(); // url → parsed DAS
        /** Extra headers (e.g. Authorization) merged into every fetch. */
        this.authHeaders = null;
        this._lastDatasetInfo = null;
    }

    get name() {
        return 'OPeNDAP';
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
            // Without a DAS the axes still resolve, by their names alone
            const das = parseDAS(dasText, Object.keys(coords));

            this._canonicalCache.set(base, das);

            // Build the flat info object that the panel's import path + getLastDatasetInfo read.
            // Coordinate variables are 1-D: their length, by name, lets
            // axis-range enrichment probe the [size-1] endpoint
            const dimensionSizes = {};
            for (const [name, c] of Object.entries(coords)) {
                const size = c.dims?.[0]?.size;
                if (Number.isFinite(size)) dimensionSizes[name] = size;
            }
            const axes = {};
            const dimensionsObj = {};
            for (const [kind, entry] of Object.entries(das.axes)) {
                axes[kind] = entry.name;
                dimensionsObj[kind] = true;
                // Its number of values (estimates: spacing = range / (size - 1))
                if (dimensionSizes[entry.name] > 0) entry.size = dimensionSizes[entry.name];
            }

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
                axes,
                dimensionSizes,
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
     * fetchParameters. If the cache misses (rare — happens only when the
     * panel calls canonical before parameters), fetches .das once more.
     *
     * Performs lazy axis-range enrichment when the DAS classified an axis
     * but didn't carry an `actual_range` attribute (typical for HYCOM TDS
     * and most plain THREDDS deployments): each such axis is read whole,
     * once, through the stream's shared coordinate reads, and its ends are
     * spliced onto the cached DAS record so subsequent reads return the
     * enriched data without further network traffic.
     */
    async fetchCanonicalInfo(serverUrl, datasetId, signal) {
        const base = String(datasetId || '').replace(/\/$/, '');
        let parsed = this._canonicalCache.get(base);

        if (!parsed) {
            const ctrl = this._newController();
            const effectiveSignal = signal || ctrl.signal;
            try {
                const text = await this._fetchText(`${base}.das`, effectiveSignal);
                parsed = parseDAS(text);
                this._canonicalCache.set(base, parsed);
            } finally {
                this._abortControllers.delete(ctrl);
            }
        }

        await this._enrichRangelessAxes(base, parsed, signal);
        return parsed;
    }

    /** Cached-only lookup. */
    getCachedCanonicalInfo(serverUrl, datasetId) {
        const base = String(datasetId || '').replace(/\/$/, '');
        return this._canonicalCache.get(base) || null;
    }

    /**
     * Extents from the last fetchParameters pass: each axis's actual_range
     * (sorted min/max; times as ISO by the axis's units), enriched ranges
     * included.
     */
    getExtents(metadata) {
        const info = metadata || this._lastDatasetInfo;
        if (!info) return {};
        return axisExtents(info.axes, (name) => info.variables.find((v) => v.name === name));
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

    /** An error answer is tried again as a stream's reads are; no answer at all fails at once. */
    async _fetchText(url, signal) {
        try {
            return await fetchDapText(url, { signal, authHeaders: this.authHeaders, retryNoAnswer: false });
        } catch (err) {
            if (err.queryUrl) err.message = `OPeNDAP: ${url} → ${err.message}`;
            throw err;
        }
    }

    /**
     * Enrich any axis records in `canonical.axes` whose `actual_range`
     * came back null from DAS parsing. Mutates the cache entry in place
     * so re-entry sees the enriched ranges; no-op when every axis already
     * has a range. A read that still fails leaves that axis without a
     * range — the panel handles partial extents gracefully via the
     * import-gate diagnostic.
     *
     * @param {string} base — dataset URL (no trailing slash)
     * @param {ReturnType<parseDAS>} canonical
     * @param {AbortSignal} [signal]
     * @private
     */
    async _enrichRangelessAxes(base, canonical, signal) {
        if (!canonical?.axes) return;
        const rangeless = Object.values(canonical.axes).filter((entry) => entry && entry.actual_range == null);
        if (!rangeless.length) return;

        // The stream's own reads: shared with the stream that follows, tried again as its reads are
        const loader = new OPeNDAPStreamLoader({ authHeaders: this.authHeaders });
        if (signal) {
            loader._ensureController();
            signal.addEventListener('abort', () => loader.abort(), { once: true });
        }
        await Promise.all(rangeless.map((entry) => this._enrichSingleAxis(loader, base, entry)));
    }

    /**
     * Read one rangeless axis whole and splice its ends back onto the
     * entry + the mirrored variable record consumed by getExtents().
     * @private
     */
    async _enrichSingleAxis(loader, base, entry) {
        try {
            const values = await loader.fetchCoordinate('', base, entry.name);
            const first = Number(values[0]);
            const last = Number(values.at(-1));
            if (!Number.isFinite(first) || !Number.isFinite(last)) {
                log.warn(`Axis "${entry.name}" read returned non-finite ends (first=${first}, last=${last})`);
                return;
            }
            entry.storageOrder = [first, last];
            entry.actual_range = [Math.min(first, last), Math.max(first, last)];
            entry.ascending = first <= last;
            this._mirrorAxisRangeToVariableInfo(entry.name, entry.actual_range);
            log.info(
                `Enriched axis "${entry.name}": [${first} → ${last}] ` +
                    `(${values.length} values, ascending=${entry.ascending})`,
            );
        } catch (err) {
            if (err?.name === 'AbortError') throw err;
            log.warn(`Axis "${entry.name}" read failed: ${err.message}`);
        }
    }

    /**
     * Mirror an axis's discovered range into _lastDatasetInfo.variables so
     * `getExtents()` (which reads from variables[].range) returns the same
     * data as the canonical info path. Without this mirror, getExtents
     * stays empty for HYCOM-style sources even after enrichment.
     * @private
     */
    _mirrorAxisRangeToVariableInfo(varName, range) {
        if (!this._lastDatasetInfo?.variables) return;
        const v = this._lastDatasetInfo.variables.find((x) => x.name === varName);
        if (v) v.range = range.slice();
    }
}

export default OPeNDAPAdapter;
