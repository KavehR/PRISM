/**
 * CMEMSAdapter.js — Copernicus Marine Service (STAC + WMTS/WMS) adapter.
 *
 * CMEMS exposes its catalog as a STAC 1.0 tree: a root Catalog whose
 * children are product Collections, each of which either points to
 * dataset Collections (another level) or directly to Item documents.
 * Items advertise multiple access methods: WMS/WMTS, ARCO (Zarr),
 * Subset API, legacy OPeNDAP. This adapter surfaces an item's WMTS layer
 * (Copernicus Marine's tiles, public), else its WMS: WMSOverlayRenderer
 * draws either.
 *
 * Shape mirrors THREDDSAdapter:
 *   1. fetchServers()      → this install's STAC roots (data/servers.json)
 *   2. fetchDatasets(url)  → folder entries (child catalogs / collections)
 *                            + Item leaves whose `id` = absolute Item URL.
 *                            A "⬆ Parent catalog" back-entry is prepended
 *                            when nav depth > 1.
 *   3. fetchParameters(serverUrl, itemUrl)
 *                          → fetches the Item STAC; returns variable
 *                            descriptors (cube:variables or a synthetic
 *                            "data" entry) enriched with
 *                            `cmemsItem` + `cmemsAssets` +
 *                            `cmemsAccessMethods` + `cmemsServerUrl`.
 *   4. getExtents()        → none: the import draws the WMTS layer's own
 *                            area and days.
 *
 * Its kind is 'stac-item', not 'grid': the panel imports the item's WMTS or
 * WMS layer through the WMS overlay pipeline and never streams it.
 *
 * Authentication (Basic auth against Copernicus Marine credentials, the
 * sign-in it declares) lives at the renderer's fetch layer, not here — the
 * STAC catalog and the WMTS tiles are public.
 *
 * @license MIT
 */

import { ProtocolAdapter } from './ProtocolAdapter.js';
import {
    parseCatalog,
    classifyAccessMethods,
    pickWmsAsset,
    pickWmtsAsset,
} from '../parsers/cmems/StacCatalogParser.js';
import { parseWmtsLayer } from '../parsers/wmts/WmtsCapabilitiesParser.js';
import { createLogger } from '../../utils/Logger.js';

const log = createLogger('CMEMSAdapter');

export class CMEMSAdapter extends ProtocolAdapter {
    static protocol = {
        id: 'cmems',
        label: 'Copernicus Marine',
        kind: 'stac-item',
        savedName: 'cmems',
        datasetType: 'wms',
        version: '1.3.0',
        signIn: { service: 'cmems', label: 'Copernicus Marine' },
        importLabel: 'Import',
        urlExample: 'https://stac.example.org/catalog.stac.json',
    };

    constructor() {
        super();
        this._abortControllers = new Set();
        // Chronological list of catalog URLs visited — fuels the
        // "⬆ Parent catalog" back-entry the same way THREDDSAdapter does.
        this._navStack = [];
        // Item URL → parsed STAC node cache. Consulted by fetchParameters
        // so the Item document isn't re-fetched when the user reselects a
        // recently-visited dataset.
        this._itemCache = new Map();
        // The last fetched parameter list's Item node (for getExtents fallback).
        this._lastItem = null;
    }

    get name() {
        return 'CMEMS';
    }

    /**
     * Fetch a STAC Catalog / Collection / FeatureCollection and return a
     * flat list of navigable entries. Child catalogs / nested collections
     * become folders; linked Items become leaves. The root URL gets pushed
     * onto the nav stack; revisiting an earlier URL truncates the stack
     * (back-walk).
     *
     * @param {string} catalogUrl
     * @returns {Promise<Array<{id: string, title: string, isFolder: boolean}>>}
     */
    async fetchDatasets(catalogUrl) {
        const existing = this._navStack.indexOf(catalogUrl);
        if (existing >= 0) {
            this._navStack.length = existing + 1;
        } else {
            this._navStack.push(catalogUrl);
        }

        const ctrl = this._newController();
        let parsed;
        try {
            const json = await this._fetchJson(catalogUrl, ctrl.signal);
            parsed = parseCatalog(json, catalogUrl);
        } finally {
            this._abortControllers.delete(ctrl);
        }

        const out = [];

        if (this._navStack.length > 1) {
            out.push({
                id: this._navStack[this._navStack.length - 2],
                title: '⬆ Parent catalog',
                isFolder: true,
            });
        }

        // Child catalogs / collections → folders. Each href points to
        // another STAC JSON document, so `isFolder=true` tells the panel
        // to re-enter `fetchDatasets` instead of `fetchParameters`.
        for (const c of parsed.children) {
            out.push({
                id: c.href,
                title: '📁 ' + (c.title || c.href.split('/').slice(-2).join('/')),
                isFolder: true,
            });
        }

        // Linked Items → leaves. The leaf `id` = absolute Item URL; the
        // panel passes it through as `datasetId` to fetchParameters. A name
        // listed once per version gets the version from its dataset id:
        // 'Temperature, daily (202511)'.
        const leaves = parsed.items.map((it) => ({
            id: it.href,
            title: it.title || it.href.split('/').pop() || it.href,
            isFolder: false,
        }));
        const named = new Map();
        for (const leaf of leaves) named.set(leaf.title, (named.get(leaf.title) || 0) + 1);
        for (const leaf of leaves) {
            const version = named.get(leaf.title) > 1 && /_(\d{6})\/[^/]*$/.exec(leaf.id)?.[1];
            out.push(version ? { ...leaf, title: `${leaf.title} (${version})` } : leaf);
        }

        // Some CMEMS Collections ARE the dataset (no separate Item links).
        // Surface them as leaves so the user can drill in directly.
        if (parsed.type === 'Collection' && parsed.assets.length > 0 && out.filter((e) => !e.isFolder).length === 0) {
            out.push({
                id: catalogUrl,
                title: parsed.title || parsed.id || catalogUrl,
                isFolder: false,
            });
        }

        log.info(
            `CMEMS STAC ${catalogUrl}: ${parsed.children.length} children, ` +
                `${out.filter((e) => !e.isFolder).length - (this._navStack.length > 1 ? 0 : 0)} leaves`
        );

        return out;
    }

    /**
     * Reset navigation state when the cascade rewinds to server level.
     * Called by the panel via `_resetFrom`.
     */
    resetNavigation() {
        this._navStack = [];
        this._itemCache.clear();
        this._lastItem = null;
    }

    /**
     * Fetch the Item STAC (if not cached) and produce parameter entries
     * for each variable the dataset exposes. When no `cube:variables` hint
     * is present, a synthetic `{id: 'data', name: 'Data'}` entry is
     * returned so the user can still select + import.
     *
     * @param {string} serverUrl   — unused (kept for adapter-signature compat)
     * @param {string} itemUrl
     */
    async fetchParameters(serverUrl, itemUrl) {
        let item = this._itemCache.get(itemUrl);
        if (!item) {
            const ctrl = this._newController();
            try {
                const json = await this._fetchJson(itemUrl, ctrl.signal);
                item = parseCatalog(json, itemUrl);
            } finally {
                this._abortControllers.delete(ctrl);
            }
            this._itemCache.set(itemUrl, item);
        }
        this._lastItem = item;

        const access = classifyAccessMethods(item.assets);
        const variables = item.variables.length > 0
            ? item.variables
            : [{ id: 'data', name: 'Data', longName: item.title || 'Dataset', units: '' }];

        return variables.map((v) => ({
            id: v.id,
            name: v.name,
            longName: v.longName || v.name,
            units: v.units || '',
            dims: [],
            range: null,
            cmemsItem: item,
            cmemsAssets: item.assets,
            cmemsAccessMethods: access,
            cmemsServerUrl: itemUrl,
        }));
    }

    /** No canonical info surface for STAC — return an empty shape. */
    async fetchCanonicalInfo() {
        return { axes: {}, variables: {}, global: {} };
    }

    getCachedCanonicalInfo() {
        return null;
    }

    /**
     * No extents: the import draws the WMTS layer's own area and days (its
     * Rendering menus), so the panel shows no sliders or day pickers that
     * would not apply. The Item's own area stays the import's fallback.
     */
    getExtents() {
        return {};
    }

    getLastDatasetInfo() {
        return {
            variables: [],
            dimensions: {},
            globalAttributes: this._lastItem?.raw?.properties || {},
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

    /**
     * Pick the first WMS asset for the currently-selected parameter (most
     * recent `fetchParameters` call). Returns null when the Item has no
     * WMS asset. The panel uses this at import time to route to the WMS
     * overlay renderer.
     */
    pickWmsAsset() {
        if (!this._lastItem) return null;
        return pickWmsAsset(this._lastItem.assets);
    }

    /**
     * The variable's layer in the last Item's WMTS (parseWmtsLayer's shape),
     * or null when the Item has no WMTS asset or its WMTS no such layer on the
     * overlay's tile grid.
     * @param {string} variable
     */
    async wmtsLayer(variable) {
        const asset = this._lastItem && pickWmtsAsset(this._lastItem.assets);
        if (!asset) return null;
        const ctrl = this._newController();
        try {
            return parseWmtsLayer(await this._fetchText(asset.href, ctrl.signal), variable);
        } finally {
            this._abortControllers.delete(ctrl);
        }
    }

    // ─────────────────────────────────────────────────────────────────
    // internals
    // ─────────────────────────────────────────────────────────────────

    _newController() {
        const ctrl = new AbortController();
        this._abortControllers.add(ctrl);
        return ctrl;
    }

    async _fetchJson(url, signal) {
        const res = await fetch(url, {
            signal,
            headers: { Accept: 'application/json, */*' },
        });
        if (!res.ok) {
            const body = await res.text().catch(() => '');
            const err = new Error(`CMEMS STAC: ${url} → HTTP ${res.status}: ${res.statusText}`);
            err.queryUrl = url;
            err.httpStatus = res.status;
            err.responseBody = body.slice(0, 4096);
            throw err;
        }
        return res.json();
    }

    async _fetchText(url, signal) {
        const res = await fetch(url, { signal, headers: { Accept: 'application/xml, text/xml, */*' } });
        if (!res.ok) throw new Error(`CMEMS WMTS: ${url} → HTTP ${res.status}: ${res.statusText}`);
        return res.text();
    }
}

export default CMEMSAdapter;
