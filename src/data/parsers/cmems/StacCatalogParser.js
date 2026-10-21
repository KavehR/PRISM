/**
 * StacCatalogParser.js — SpatioTemporal Asset Catalog (STAC) 1.0 parser.
 *
 * Pure JSON → structured catalog/collection/item. No network; the caller
 * (CMEMSAdapter) fetches and passes both the parsed object and the URL
 * that delivered it — every relative href is resolved against that URL.
 *
 * Supports three STAC entity types:
 *
 *   - Catalog     — nav-only container with `links[]` pointing to
 *                   children (rel=child / item / root / parent / self).
 *   - Collection  — dataset-shaped entity with `extent.spatial.bbox[0]`
 *                   (lon-first per STAC spec 1.0+) and
 *                   `extent.temporal.interval[0]`. May expose items
 *                   via links[rel=item] or `properties.cube:variables`
 *                   directly.
 *   - Item        — a single dataset (GeoTIFF / NetCDF / Zarr), a GeoJSON
 *                   Feature: its title in `properties.title`, its area in
 *                   `bbox`, its dates in `properties` (start/end_datetime,
 *                   else datetime). Exposes `assets{}` keyed by role (wms,
 *                   arco-geo-series, etc.) + optional `cube:variables` for
 *                   variable listing.
 *
 * Also tolerates `{type: 'FeatureCollection', features:[...]}` wrappers
 * some servers emit for item lists.
 *
 * @license MIT
 */

const MAX_DEPTH = 10;

function _resolve(href, baseUrl) {
    if (!href) return '';
    try {
        return new URL(href, baseUrl).toString();
    } catch {
        return href;
    }
}

/**
 * Walk a STAC links[] array and split by rel. Absolute hrefs returned for
 * child / item / parent / root / self. `nav` captures `parent`/`root`/`self`
 * so the panel can expose a back-navigation entry when the nav stack is
 * nonempty.
 * @private
 */
function _splitLinks(links, baseUrl) {
    const out = { children: [], items: [], nav: {} };
    if (!Array.isArray(links)) return out;
    for (const l of links) {
        if (!l || typeof l.href !== 'string') continue;
        const entry = {
            href: _resolve(l.href, baseUrl),
            title: l.title || '',
            type: l.type || '',
        };
        const rel = (l.rel || '').toLowerCase();
        if (rel === 'child') out.children.push(entry);
        else if (rel === 'item') out.items.push(entry);
        else if (rel === 'parent' || rel === 'root' || rel === 'self') {
            out.nav[rel] = entry;
        }
    }
    return out;
}

/**
 * Normalize an STAC assets object `{key: {href, title, type, roles[]}}` to
 * an array of enriched entries. Keys become `key` + roles are always an
 * array even if the source omits them. Relative hrefs resolved.
 * @private
 */
function _normalizeAssets(assets, baseUrl) {
    if (!assets || typeof assets !== 'object') return [];
    const out = [];
    for (const [key, raw] of Object.entries(assets)) {
        if (!raw || typeof raw.href !== 'string') continue;
        out.push({
            key,
            href: _resolve(raw.href, baseUrl),
            title: raw.title || '',
            type: raw.type || '',
            roles: Array.isArray(raw.roles) ? raw.roles.slice() : [],
            description: raw.description || '',
        });
    }
    return out;
}

/**
 * Extract the first spatial bbox from a Collection extent. STAC 1.0+ is
 * lon-first: `[west, south, east, north]`. Returns null when malformed.
 * @private
 */
function _extractBbox(extent) {
    const bbox = extent?.spatial?.bbox?.[0];
    if (!Array.isArray(bbox) || bbox.length < 4) return null;
    const [west, south, east, north] = bbox;
    if (![west, south, east, north].every((v) => typeof v === 'number')) return null;
    return { west, south, east, north };
}

/**
 * Extract the first temporal interval from a Collection extent. Entries
 * are ISO 8601 strings; nulls mean open-ended.
 * @private
 */
function _extractTemporal(extent) {
    const iv = extent?.temporal?.interval?.[0];
    if (!Array.isArray(iv) || iv.length < 2) return null;
    return { min: iv[0], max: iv[1] };
}

/**
 * An Item's own area: its GeoJSON `bbox`, `[west, south, east, north]` or
 * with heights `[west, south, min, east, north, max]`. An all-zero box (a
 * version listed before it is published) counts as none.
 * @private
 */
function _itemBbox(bbox) {
    if (!Array.isArray(bbox) || (bbox.length !== 4 && bbox.length !== 6)) return null;
    const [west, south, east, north] = bbox.length === 6 ? [bbox[0], bbox[1], bbox[3], bbox[4]] : bbox;
    if (![west, south, east, north].every((v) => typeof v === 'number')) return null;
    if (west === 0 && south === 0 && east === 0 && north === 0) return null;
    return { west, south, east, north };
}

/**
 * An Item's own dates: `start_datetime` / `end_datetime`, else its single
 * `datetime`. Null when it has none.
 * @private
 */
function _itemTemporal(properties) {
    const min = properties?.start_datetime || properties?.datetime || null;
    const max = properties?.end_datetime || properties?.datetime || null;
    return min || max ? { min, max } : null;
}

/**
 * Harvest variables via STAC datacube extension. Returns an array of
 * `{id, name, longName, units}` entries or an empty list when no hint
 * is present. Callers fall through to a synthetic "data" entry if needed.
 *
 * Order of precedence:
 *   1. `properties["cube:variables"]`     — STAC cube extension
 *   2. `summaries.variables`              — some providers emit this
 *   3. `properties.variables` / `summaries["cube:variables"]`
 * @private
 */
function _extractVariables(node) {
    const pulls = [
        node?.properties?.['cube:variables'],
        node?.summaries?.variables,
        node?.properties?.variables,
        node?.summaries?.['cube:variables'],
    ];
    for (const src of pulls) {
        if (!src || typeof src !== 'object') continue;
        if (Array.isArray(src)) {
            return src
                .map((v, i) => _variableFromObject(v, `var_${i}`))
                .filter(Boolean);
        }
        const entries = Object.entries(src);
        if (entries.length > 0) {
            return entries
                .map(([k, v]) => _variableFromObject(v, k))
                .filter(Boolean);
        }
    }
    return [];
}

function _variableFromObject(v, fallbackId) {
    if (!v || typeof v !== 'object') return null;
    const id = v.id || v.name || fallbackId;
    const longName = v.description || v.long_name || v.standard_name || id;
    const units = v.unit || v.units || '';
    return { id, name: id, longName, units };
}

/**
 * Detect STAC entity type from the `type` field, falling back to heuristics
 * when the server omits it (some CMEMS datasets do). Returns one of
 * 'Catalog' / 'Collection' / 'Item' / 'FeatureCollection' / 'Unknown'.
 * @private
 */
function _detectType(node) {
    const declared = (node?.type || '').toString();
    if (declared === 'Catalog' || declared === 'Collection' || declared === 'Item' || declared === 'FeatureCollection') {
        return declared;
    }
    if (node?.features && Array.isArray(node.features)) return 'FeatureCollection';
    if (node?.assets && typeof node.assets === 'object') return 'Item';
    if (node?.extent || node?.summaries) return 'Collection';
    if (Array.isArray(node?.links)) return 'Catalog';
    return 'Unknown';
}

/**
 * Parse a STAC JSON document. Returns a normalized shape all callers
 * share, regardless of whether the source was a Catalog / Collection /
 * Item. `children` + `items` are flat absolute-href lists; assets + bbox
 * + temporal are only populated on Item/Collection nodes that carry them.
 *
 * @param {any} json     — parsed JSON (not a string)
 * @param {string} url   — the URL that delivered this JSON (relative href base)
 * @param {number} [depth=0]  — recursion guard (unused here; reserved for
 *                              callers doing eager walks)
 * @returns {{
 *   type: string,
 *   id: string,
 *   title: string,
 *   description: string,
 *   children: Array<{href, title, type}>,
 *   items: Array<{href, title, type}>,
 *   assets: Array<{key, href, title, type, roles, description}>,
 *   variables: Array<{id, name, longName, units}>,
 *   bbox: {west,south,east,north} | null,
 *   temporal: {min: string|null, max: string|null} | null,
 *   nav: {parent?, root?, self?},
 *   raw: any
 * }}
 */
export function parseCatalog(json, url, depth = 0) {
    if (!json || typeof json !== 'object') {
        throw new Error('StacCatalogParser: expected a JSON object, got ' + typeof json);
    }
    if (depth > MAX_DEPTH) {
        throw new Error(`StacCatalogParser: recursion depth > ${MAX_DEPTH} at ${url}`);
    }
    const type = _detectType(json);
    const split = _splitLinks(json.links, url);

    // FeatureCollection (rare for STAC search result pages) — the GeoJSON
    // `features[]` become `items[]` entries that point to themselves since
    // they're already the full Item shape.
    if (type === 'FeatureCollection') {
        const items = [];
        for (const f of json.features || []) {
            if (!f || typeof f !== 'object') continue;
            const selfLink = f.links?.find((l) => (l.rel || '').toLowerCase() === 'self');
            const href = selfLink?.href ? _resolve(selfLink.href, url) : url;
            items.push({ href, title: f.properties?.title || f.id || '', type: f.stac_extensions ? 'Item' : '' });
        }
        return {
            type,
            id: json.id || '',
            title: '',
            description: '',
            children: [],
            items,
            assets: [],
            variables: [],
            bbox: null,
            temporal: null,
            nav: split.nav,
            raw: json,
        };
    }

    const assets = type === 'Item' || type === 'Collection' ? _normalizeAssets(json.assets, url) : [];
    const variables = _extractVariables(json);
    const bbox = _extractBbox(json.extent) || _itemBbox(json.bbox);
    const temporal = _extractTemporal(json.extent) || _itemTemporal(json.properties);

    return {
        type,
        id: json.id || '',
        title: json.title || json.properties?.title || '',
        description: json.description || '',
        children: split.children,
        items: split.items,
        assets,
        variables,
        bbox,
        temporal,
        nav: split.nav,
        raw: json,
    };
}

/**
 * Classify STAC assets into access methods that PRISM knows how to consume.
 * v1 understands WMS primarily; ARCO / Subset / OPeNDAP are surfaced so the
 * import path can tell the user they exist (and later sessions can wire
 * them). MIME + role strings vary across providers; this function is the
 * one place the mapping lives.
 *
 * @param {Array} assets — output of `parseCatalog(...).assets`
 * @returns {Array<string>} — subset of ['wms', 'wmts', 'arco', 'subset', 'opendap', 'http']
 */
export function classifyAccessMethods(assets) {
    const methods = new Set();
    for (const a of assets) {
        const roles = (a.roles || []).map((r) => r.toLowerCase());
        const type = (a.type || '').toLowerCase();
        const key = (a.key || '').toLowerCase();
        const href = (a.href || '').toLowerCase();

        if (roles.includes('wmts') || key.includes('wmts') || href.includes('wmts')) methods.add('wmts');
        if (roles.includes('wms') || type.includes('wms') || key.includes('wms') || /geoserver|wmts?/.test(href)) {
            // Exclude /wmts/ false match above already handled by the wmts branch.
            if (!key.includes('wmts')) methods.add('wms');
        }
        if (roles.some((r) => r.startsWith('arco'))) methods.add('arco');
        if (key.includes('zarr') || href.includes('.zarr')) methods.add('arco');
        if (key.includes('subset') || roles.includes('subset')) methods.add('subset');
        if (type.includes('opendap') || key.includes('opendap') || href.includes('/dodsc/')) methods.add('opendap');
        if (roles.includes('data') && href.startsWith('http')) methods.add('http');
    }
    return Array.from(methods);
}

/**
 * Pick the best WMS asset href + resolved layer name from an Item's asset
 * list. Returns `null` when no WMS asset exists. Layer name is read from
 * the asset's `title` or `description` — CMEMS STAC assets include the
 * GeoServer layer identifier there.
 *
 * The fallback layer name = asset key when title/description are empty.
 *
 * @param {Array} assets
 * @returns {{href: string, layerName: string, title: string} | null}
 */
export function pickWmsAsset(assets) {
    for (const a of assets) {
        const roles = (a.roles || []).map((r) => r.toLowerCase());
        const type = (a.type || '').toLowerCase();
        const key = (a.key || '').toLowerCase();
        if (key.includes('wmts')) continue; // Prefer WMS over WMTS for v1
        const looksWms =
            roles.includes('wms') ||
            type.includes('wms') ||
            key.includes('wms') ||
            /geoserver|wms/.test(a.href.toLowerCase());
        if (!looksWms) continue;
        const layerName = _deriveLayerName(a);
        return { href: a.href, layerName, title: a.title || a.description || a.key };
    }
    return null;
}

/**
 * The WMTS asset of an Item (Copernicus Marine: key 'wmts', role 'visual',
 * its href a GetCapabilities), or null.
 *
 * @param {Array} assets
 * @returns {{href: string} | null}
 */
export function pickWmtsAsset(assets) {
    const a = assets.find(
        (a) =>
            (a.key || '').toLowerCase().includes('wmts') ||
            (a.roles || []).some((r) => r.toLowerCase() === 'wmts') ||
            /[?&]service=wmts(&|$)/i.test(a.href || '')
    );
    return a ? { href: a.href } : null;
}

function _deriveLayerName(asset) {
    // CMEMS assets frequently carry the layer name in title / description;
    // fall back to key when absent.
    const candidates = [asset.title, asset.description, asset.key];
    for (const c of candidates) {
        if (typeof c === 'string' && c.trim()) return c.trim();
    }
    return asset.key || '';
}

export default parseCatalog;
