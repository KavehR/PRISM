/**
 * THREDDSAdapter.js — THREDDS Catalog protocol adapter.
 *
 * THREDDS is a CATALOG layer wrapping one or more backend protocols (OPeNDAP,
 * HTTPServer, WMS, NetcdfSubset, WCS). Every gridded leaf exposes an OPeNDAP
 * access point that PRISM already streams via OPeNDAPStreamLoader, so this
 * adapter:
 *
 *   1. fetchDatasets(catalogUrl) — parses the catalog XML into a flat list of
 *      folder entries (<catalogRef>) + leaf entries (resolved OPeNDAP URLs).
 *      Folder selection re-enters fetchDatasets with the folder's URL; a
 *      back-navigation entry is prepended when the nav stack is non-root.
 *
 *   2. fetchParameters / fetchCanonicalInfo / getExtents / getLastDatasetInfo
 *      delegate to a composed OPeNDAPAdapter keyed off the leaf's resolved
 *      URL (datasetId).
 *
 *   3. `protocols` includes 'opendap' so RemoteDataPanel._createStreamLoader
 *      picks OPeNDAPStreamLoader without branching on protocol name.
 *
 * @license MIT
 */

import { ProtocolAdapter } from './ProtocolAdapter.js';
import { OPeNDAPAdapter } from './OPeNDAPAdapter.js';
import { parseCatalog } from '../parsers/thredds/ThreddsCatalogParser.js';
import { createLogger } from '../../utils/Logger.js';

const log = createLogger('THREDDSAdapter');

/**
 * Curated THREDDS catalog roots. Status flags default to 'unknown' because
 * per-server CORS posture changes over time — Kaveh verifies each during
 * the post-session QA batch.
 */
export const THREDDS_PRESETS = [
    {
        id: 'thredds-unidata',
        name: 'Unidata — Community THREDDS',
        url: 'https://thredds.ucar.edu/thredds/catalog.xml',
        status: 'unknown',
    },
    {
        id: 'thredds-ncei',
        name: 'NCEI — NOAA National Centers',
        url: 'https://www.ncei.noaa.gov/thredds/catalog.xml',
        status: 'unknown',
    },
    {
        id: 'thredds-psl',
        name: 'NOAA PSL — Physical Sciences',
        url: 'https://psl.noaa.gov/thredds/catalog.xml',
        status: 'unknown',
    },
    {
        id: 'thredds-marine-ie',
        name: 'Marine Institute Ireland',
        url: 'https://thredds.marine.ie/thredds/catalog.xml',
        status: 'unknown',
    },
];

/** OPeNDAP service-type tokens, case-insensitive. */
const OPENDAP_TOKENS = /opendap|dods|odap/i;

export class THREDDSAdapter extends ProtocolAdapter {
    constructor() {
        super();
        this._opendap = new OPeNDAPAdapter();
        this._abortControllers = new Set();
        // Chronological list of catalog URLs visited. Enables the back-entry
        // at the top of the Dataset dropdown and distinguishes forward-walk
        // (push) from back-walk (truncate).
        this._navStack = [];
    }

    get name() {
        return 'THREDDS';
    }

    // Include OPeNDAP tokens so _createStreamLoader picks OPeNDAPStreamLoader.
    get protocols() {
        return ['thredds', 'opendap', 'dap', 'dap2'];
    }

    async fetchServers() {
        return THREDDS_PRESETS.map((p) => ({
            id: p.id,
            name: p.name,
            url: p.url,
            status: p.status,
        }));
    }

    /**
     * Fetch + parse a THREDDS catalog; return a flat list of navigable
     * entries. Folders come first (catalog-refs), then leaf datasets that
     * expose OPeNDAP access. A "⬆ Parent catalog" back-entry is prepended
     * when nav-stack depth > 1. Leaves without OPeNDAP access are dropped —
     * streaming goes through OPeNDAP only in this session.
     *
     * @param {string} catalogUrl - Absolute URL of a catalog XML document.
     * @returns {Promise<Array<{id: string, title: string, isFolder: boolean}>>}
     */
    async fetchDatasets(catalogUrl) {
        const existing = this._navStack.indexOf(catalogUrl);
        if (existing >= 0) {
            // Back-walk: truncate stack at the existing level.
            this._navStack.length = existing + 1;
        } else {
            this._navStack.push(catalogUrl);
        }

        const ctrl = this._newController();
        let parsed;
        try {
            const xmlText = await this._fetchText(catalogUrl, ctrl.signal);
            parsed = parseCatalog(xmlText, catalogUrl);
        } finally {
            this._abortControllers.delete(ctrl);
        }

        const out = [];

        if (this._navStack.length > 1) {
            const parent = this._navStack[this._navStack.length - 2];
            out.push({
                id: parent,
                title: '⬆ Parent catalog',
                isFolder: true,
            });
        }

        for (const r of parsed.refs) {
            out.push({
                id: r.href,
                title: '📁 ' + r.name,
                isFolder: true,
            });
        }

        for (const d of parsed.datasets) {
            const opendap = d.access?.find(
                (a) => OPENDAP_TOKENS.test(a.serviceType || '') || OPENDAP_TOKENS.test(a.serviceName || '')
            );
            if (!opendap) continue;
            out.push({
                id: opendap.url,
                title: d.name,
                isFolder: false,
            });
        }

        log.info(
            `THREDDS catalog ${catalogUrl}: ${parsed.refs.length} folders, ` +
                `${out.filter((x) => !x.isFolder).length} OPeNDAP leaves`
        );

        return out;
    }

    /**
     * Reset navigation state. Called by the panel when server-level reset
     * fires, so switching to a different catalog root starts fresh.
     */
    resetNavigation() {
        this._navStack = [];
    }

    async fetchParameters(serverUrl, datasetId) {
        // datasetId is the absolute OPeNDAP URL resolved by the parser —
        // pass it straight through; OPeNDAPAdapter ignores serverUrl.
        return this._opendap.fetchParameters(serverUrl, datasetId);
    }

    fetchCanonicalInfo(serverUrl, datasetId, signal) {
        return this._opendap.fetchCanonicalInfo(serverUrl, datasetId, signal);
    }

    getCachedCanonicalInfo(serverUrl, datasetId) {
        return this._opendap.getCachedCanonicalInfo(serverUrl, datasetId);
    }

    getExtents(metadata) {
        return this._opendap.getExtents(metadata);
    }

    getLastDatasetInfo() {
        return this._opendap.getLastDatasetInfo();
    }

    abort() {
        for (const c of this._abortControllers) {
            try {
                c.abort();
            } catch {}
        }
        this._abortControllers.clear();
        this._opendap.abort();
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
        const res = await fetch(url, { signal, headers: { Accept: 'application/xml, text/xml, */*' } });
        if (!res.ok) {
            const body = await res.text().catch(() => '');
            const err = new Error(`THREDDS: ${url} → HTTP ${res.status}: ${res.statusText}`);
            err.queryUrl = url;
            err.httpStatus = res.status;
            err.responseBody = body.slice(0, 4096);
            throw err;
        }
        return res.text();
    }
}

export default THREDDSAdapter;
