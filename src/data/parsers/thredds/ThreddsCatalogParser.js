/**
 * ThreddsCatalogParser.js — THREDDS InvCatalog 1.0 XML parser.
 *
 * Turns a THREDDS catalog XML document into three flat collections the
 * RemoteDataPanel cascade can iterate:
 *
 *   services  Map(name → { serviceType, base, children[] }). Compound
 *              services record their direct child service names so leaf URL
 *              resolution can fan out to the concrete accessors without
 *              re-walking the DOM.
 *   datasets  Array of leaf entries (urlPath present). Nested <dataset>
 *              hierarchies are walked recursively; every leaf surfaces at
 *              the top level. Each entry carries one `access` accessor per
 *              concrete service (typically odap + http + wms + ncss).
 *   refs      Array of { name, href, group? } sub-catalog links (absolute
 *              hrefs); group names the dataset a link sits in, when any.
 *
 * Inheritance via <metadata inherited="true"> is NOT supported. Modern
 * catalogs either specify <serviceName> at each leaf or rely on a Compound
 * service named "all"; both cases resolve correctly.
 *
 * @license MIT
 */

const XLINK_NS = 'http://www.w3.org/1999/xlink';

function _localName(el) {
    return el.localName || el.nodeName;
}

function _resolveUrl(href, baseUrl) {
    try {
        return new URL(href, baseUrl).toString();
    } catch {
        return href;
    }
}

function _serviceEntry(svc) {
    const name = svc.getAttribute('name');
    const serviceType = svc.getAttribute('serviceType') || '';
    const base = svc.getAttribute('base') || '';
    if (!name) return null;
    const children = [];
    for (const kid of Array.from(svc.children)) {
        if (_localName(kid) === 'service') {
            const kName = kid.getAttribute('name');
            if (kName) children.push(kName);
        }
    }
    return { name, serviceType, base, children };
}

/** Flat map of ALL services in the catalog, including Compound children. */
function _collectServices(catalog) {
    const services = new Map();
    const all = catalog.getElementsByTagNameNS('*', 'service');
    for (const svc of Array.from(all)) {
        const e = _serviceEntry(svc);
        if (e) services.set(e.name, e);
    }
    return services;
}

/** First direct <serviceName> child's text, or null. */
function _firstServiceName(el) {
    for (const kid of Array.from(el.children)) {
        if (_localName(kid) === 'serviceName') {
            const t = kid.textContent?.trim();
            if (t) return t;
        }
    }
    return null;
}

/**
 * Resolve a leaf dataset's accessor URLs — one entry per concrete service.
 * Compound services fan out to their direct children; nested compounds (rare
 * but legal) are skipped rather than recursed.
 */
function _resolveAccess(serviceName, urlPath, services, baseUrl) {
    const out = [];
    const startName =
        serviceName ||
        (services.has('all') ? 'all' : services.keys().next().value);
    if (!startName) return out;
    const svc = services.get(startName);
    if (!svc) return out;

    const concreteNames =
        (svc.serviceType || '').toLowerCase() === 'compound' ? svc.children : [svc.name];
    for (const n of concreteNames) {
        const s = services.get(n);
        if (!s) continue;
        if ((s.serviceType || '').toLowerCase() === 'compound') continue;
        const absBase = _resolveUrl(s.base || '', baseUrl);
        // Ensure base ends with '/' so the URL constructor treats urlPath as
        // path-relative — otherwise the last path segment of the base gets
        // replaced (common on servers that emit `base="/thredds/dodsC"` with
        // no trailing slash).
        const withSlash = absBase.endsWith('/') ? absBase : absBase + '/';
        const url = _resolveUrl(urlPath, withSlash);
        out.push({ serviceName: s.name, serviceType: s.serviceType, url });
    }
    return out;
}

function _parseCatalogRef(el, baseUrl) {
    const href =
        el.getAttributeNS(XLINK_NS, 'href') ||
        el.getAttribute('xlink:href') ||
        el.getAttribute('href');
    const title =
        el.getAttributeNS(XLINK_NS, 'title') ||
        el.getAttribute('xlink:title') ||
        el.getAttribute('title') ||
        el.getAttribute('name');
    if (!href) return null;
    return { name: title || href, href: _resolveUrl(href, baseUrl) };
}

/**
 * Recursive walk — leaves (urlPath present) collected in `leaves`, catalog
 * refs in `refs`. Nested <dataset> hierarchies recurse; children surface at
 * the same flat top level (catalog-refs remain the primary hierarchy
 * mechanism in THREDDS best practice). `group` is the name of the nearest
 * named <dataset> around the node.
 */
function _walkNode(el, baseUrl, services, leaves, refs, group = null) {
    const tag = _localName(el);

    if (tag === 'catalogRef') {
        const r = _parseCatalogRef(el, baseUrl);
        if (r) refs.push(group ? { ...r, group } : r);
        return;
    }

    if (tag !== 'dataset') return;

    const urlPath = el.getAttribute('urlPath');
    const name = el.getAttribute('name') || urlPath || '(unnamed)';
    const id = el.getAttribute('ID') || urlPath || name;

    if (urlPath) {
        const serviceName = _firstServiceName(el);
        const access = _resolveAccess(serviceName, urlPath, services, baseUrl);
        leaves.push({
            isFolder: false,
            isLeaf: true,
            name,
            id,
            urlPath,
            access,
        });
    }

    for (const kid of Array.from(el.children)) {
        _walkNode(kid, baseUrl, services, leaves, refs, el.getAttribute('name') || group);
    }
}

/**
 * Parse a THREDDS Catalog XML document.
 *
 * @param {string} xmlText
 * @param {string} baseUrl
 * @returns {{ services: Map, datasets: Array, refs: Array }}
 */
export function parseCatalog(xmlText, baseUrl) {
    if (typeof xmlText !== 'string' || !xmlText.trim()) {
        throw new Error('THREDDS parser: empty or non-string input');
    }
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlText, 'application/xml');
    // DOMParser does not throw on malformed XML — it returns a document whose
    // root is <parsererror>. Surface with a useful prefix.
    const perr = doc.getElementsByTagName('parsererror');
    if (perr.length > 0) {
        throw new Error(
            'THREDDS parser: invalid XML (' +
                (perr[0].textContent || '').slice(0, 200).replace(/\s+/g, ' ').trim() +
                ')'
        );
    }
    const root = doc.documentElement;
    if (!root || _localName(root) !== 'catalog') {
        throw new Error(
            'THREDDS parser: expected <catalog> root, got <' + (root?.nodeName || 'nothing') + '>'
        );
    }

    const services = _collectServices(root);
    const datasets = [];
    const refs = [];

    for (const child of Array.from(root.children)) {
        _walkNode(child, baseUrl, services, datasets, refs);
    }

    return { services, datasets, refs };
}

export default parseCatalog;
