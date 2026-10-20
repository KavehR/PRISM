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
 *   3. It declares the OPeNDAP stream loader, which streams its leaves.
 *
 * @license MIT
 */

import { ProtocolAdapter } from './ProtocolAdapter.js';
import { OPeNDAPAdapter } from './OPeNDAPAdapter.js';
import { parseCatalog } from '../parsers/thredds/ThreddsCatalogParser.js';
import { createLogger } from '../../utils/Logger.js';

const log = createLogger('THREDDSAdapter');

/** OPeNDAP service-type tokens, case-insensitive. */
const OPENDAP_TOKENS = /opendap|dods|odap/i;

export class THREDDSAdapter extends ProtocolAdapter {
    static protocol = {
        id: 'thredds',
        label: 'THREDDS',
        kind: 'grid',
        loader: 'opendap',
        savedName: 'thredds',
        urlExample: 'https://server.example.org/thredds/catalog.xml',
    };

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
            // Links read against the address that answered: servers redirect their catalog.xml
            let answered = catalogUrl;
            const xmlText = await this._fetchText(catalogUrl, ctrl.signal, (url) => (answered = url));
            parsed = parseCatalog(xmlText, answered);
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
                // A folder inside a dataset shows its name (models list the same FORECAST, ANALYSIS…)
                title: '📁 ' + (r.group ? `${r.group} / ${r.name}` : r.name),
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

    /** @param {(url: string) => void} [onAnswer] - Told the address that answered (after redirects) */
    async _fetchText(url, signal, onAnswer) {
        const res = await fetch(url, { signal, headers: { Accept: 'application/xml, text/xml, */*' } });
        if (!res.ok) {
            const body = await res.text().catch(() => '');
            const err = new Error(`THREDDS: ${url} → HTTP ${res.status}: ${res.statusText}`);
            err.queryUrl = url;
            err.httpStatus = res.status;
            err.responseBody = body.slice(0, 4096);
            throw err;
        }
        if (res.url) onAnswer?.(res.url);
        return res.text();
    }
}

export default THREDDSAdapter;
