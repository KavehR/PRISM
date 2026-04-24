/**
 * WfsCapabilitiesParser.js — OGC WFS GetCapabilities XML parser.
 *
 * Supports WFS 2.0.0 (default) and 1.1.0 (fallback). Emits a uniform shape
 * the RemoteDataPanel cascade + WFSVectorRenderer can consume:
 *
 *   { version, service, featureTypes, outputFormats }
 *
 * FeatureType shape:
 *
 *   {
 *     name, title, abstract,
 *     defaultCrs:  string,
 *     otherCrs:    string[],
 *     bbox:        { west, south, east, north } | null,
 *     keywords:    string[]
 *   }
 *
 * Unlike WMS, WFS feature types do NOT nest — <FeatureTypeList> is a flat
 * list. No cyclic-reference guard is needed; every entry stands on its own.
 *
 * Axis-order footgun (mirrors WMS): <ows:WGS84BoundingBox> is always
 * lon-first (lower → west,south; upper → east,north), so no flip is needed.
 * Generic <ows:BoundingBox crs="..."> follows the declared CRS's convention
 * — we prefer WGS84BoundingBox whenever present and only fall back to the
 * generic form otherwise.
 *
 * Namespaces vary across servers (ows:, ows11:, unprefixed, wfs:, etc.).
 * All child lookups use local-name matching via the _childrenByTag /
 * _textOf helpers — the same pattern WmsCapabilitiesParser uses.
 *
 * @license MIT
 */

function _localName(el) {
    return el.localName || el.nodeName;
}

function _textOf(el, tag) {
    if (!el) return '';
    const kids = el.children;
    for (let i = 0; i < kids.length; i++) {
        if (_localName(kids[i]) === tag) {
            return (kids[i].textContent || '').trim();
        }
    }
    return '';
}

function _childrenByTag(el, tag) {
    const out = [];
    if (!el) return out;
    const kids = el.children;
    for (let i = 0; i < kids.length; i++) {
        if (_localName(kids[i]) === tag) out.push(kids[i]);
    }
    return out;
}

/**
 * Recursively locate the first descendant with the given local name. Used
 * for deeply-nested OWS tags like OperationsMetadata→Operation→Parameter→
 * AllowedValues that different servers scatter under varying namespaces.
 * Depth-capped to MAX_DEPTH for the same reason WmsCapabilitiesParser caps
 * its layer walk.
 * @private
 */
const MAX_DEPTH = 12;
function _descendants(el, tag, depth = 0, out = []) {
    if (!el || depth > MAX_DEPTH) return out;
    const kids = el.children;
    for (let i = 0; i < kids.length; i++) {
        const k = kids[i];
        if (_localName(k) === tag) out.push(k);
        _descendants(k, tag, depth + 1, out);
    }
    return out;
}

/**
 * Parse an <ows:WGS84BoundingBox> — LowerCorner + UpperCorner, always
 * lon-first. Returns null when either corner is missing or non-finite.
 * @private
 */
function _parseWGS84BoundingBox(el) {
    if (!el) return null;
    const lower = _textOf(el, 'LowerCorner');
    const upper = _textOf(el, 'UpperCorner');
    if (!lower || !upper) return null;
    const lo = lower.split(/\s+/).map((s) => parseFloat(s));
    const up = upper.split(/\s+/).map((s) => parseFloat(s));
    if (lo.length < 2 || up.length < 2) return null;
    if (![lo[0], lo[1], up[0], up[1]].every(Number.isFinite)) return null;
    // WGS84BoundingBox: x = longitude, y = latitude (always).
    return { west: lo[0], south: lo[1], east: up[0], north: up[1] };
}

/**
 * Parse a generic <ows:BoundingBox crs="..."> — axis order follows the
 * declared CRS. For EPSG:4326 in WFS 2.0.0 that's lat-first; for
 * urn:ogc:def:crs:OGC:1.3:CRS84 it's lon-first. We inspect the crs
 * attribute to pick the flip. Returns null when crs is unrecognised or
 * coords are non-finite.
 * @private
 */
function _parseGenericBoundingBox(el) {
    if (!el) return null;
    const lower = _textOf(el, 'LowerCorner');
    const upper = _textOf(el, 'UpperCorner');
    if (!lower || !upper) return null;
    const lo = lower.split(/\s+/).map((s) => parseFloat(s));
    const up = upper.split(/\s+/).map((s) => parseFloat(s));
    if (lo.length < 2 || up.length < 2) return null;
    if (![lo[0], lo[1], up[0], up[1]].every(Number.isFinite)) return null;
    const crs = el.getAttribute('crs') || el.getAttribute('srsName') || '';
    // CRS84 and the bare EPSG:4326 label are lon-first. The urn form of
    // EPSG:4326 (urn:ogc:def:crs:EPSG::4326) is lat-first in WFS 2.0.0.
    const latFirst = /urn:ogc:def:crs:EPSG:{1,2}4326/i.test(crs);
    if (latFirst) {
        return { west: lo[1], south: lo[0], east: up[1], north: up[0] };
    }
    return { west: lo[0], south: lo[1], east: up[0], north: up[1] };
}

/**
 * Parse a single <FeatureType> element. Pulls name/title/abstract plus
 * the various CRS + bbox flavours. Keywords harvested from any
 * <ows:Keywords>/<ows:Keyword> tree nested under the type.
 * @private
 */
function _parseFeatureType(el) {
    const name = _textOf(el, 'Name');
    const title = _textOf(el, 'Title') || name || '(untitled)';
    const abstract = _textOf(el, 'Abstract');
    // Version-agnostic CRS keys. WFS 2.0.0 uses DefaultCRS + OtherCRS;
    // 1.1.0 uses DefaultSRS + OtherSRS. Some mapservers emit both at once
    // — union keeps us safe either way.
    const defaultCrs = _textOf(el, 'DefaultCRS') || _textOf(el, 'DefaultSRS') || '';
    const otherCrs = [
        ..._childrenByTag(el, 'OtherCRS').map((k) => (k.textContent || '').trim()),
        ..._childrenByTag(el, 'OtherSRS').map((k) => (k.textContent || '').trim()),
    ].filter(Boolean);

    // Prefer WGS84BoundingBox (always lon-first) over generic BoundingBox.
    let bbox = _parseWGS84BoundingBox(_childrenByTag(el, 'WGS84BoundingBox')[0]);
    if (!bbox) bbox = _parseGenericBoundingBox(_childrenByTag(el, 'BoundingBox')[0]);

    // Keywords — nested under <ows:Keywords> as one or more <ows:Keyword>
    // children. Tolerant of depth-1 + depth-2 layouts we see in the wild.
    const keywords = [];
    const kw = _childrenByTag(el, 'Keywords')[0];
    if (kw) {
        for (const k of _childrenByTag(kw, 'Keyword')) {
            const t = (k.textContent || '').trim();
            if (t) keywords.push(t);
        }
    }

    return {
        name: name || null,
        title,
        abstract,
        defaultCrs,
        otherCrs,
        bbox,
        keywords,
    };
}

/**
 * Harvest the GetFeature operation's outputFormat parameter values.
 * Output formats appear under OperationsMetadata → Operation(name=GetFeature)
 * → Parameter(name=outputFormat) → AllowedValues → Value*, with `Value`
 * occasionally replaced by direct text children. We walk defensively so
 * every shape we've seen in live capabilities resolves.
 * @private
 */
function _parseOutputFormats(root) {
    const opsMeta = _descendants(root, 'OperationsMetadata')[0];
    if (!opsMeta) return [];
    const ops = _descendants(opsMeta, 'Operation');
    let getFeature = null;
    for (const op of ops) {
        const opName = (op.getAttribute('name') || '').toLowerCase();
        if (opName === 'getfeature') {
            getFeature = op;
            break;
        }
    }
    if (!getFeature) return [];
    const params = _descendants(getFeature, 'Parameter');
    let outputParam = null;
    for (const p of params) {
        const pName = (p.getAttribute('name') || '').toLowerCase();
        if (pName === 'outputformat') {
            outputParam = p;
            break;
        }
    }
    if (!outputParam) return [];
    const out = new Set();
    const allowed = _descendants(outputParam, 'AllowedValues')[0] || outputParam;
    for (const v of _descendants(allowed, 'Value')) {
        const t = (v.textContent || '').trim();
        if (t) out.add(t);
    }
    return Array.from(out);
}

/**
 * Pick the best supported JSON output format from a server's list. WFS
 * servers expose application/json, application/geo+json, or json — any of
 * those work for our adapter. Returns null when none match (caller should
 * fall back to GML, which is out of scope for v1).
 */
export function pickJsonOutputFormat(formats) {
    if (!Array.isArray(formats) || formats.length === 0) return null;
    for (const f of formats) {
        const lf = f.toLowerCase();
        if (lf === 'application/json' || lf === 'application/geo+json' || lf === 'geo+json' || lf === 'json') {
            return f;
        }
    }
    return null;
}

/**
 * Parse a WFS GetCapabilities XML document.
 *
 * @param {string} xmlText  — raw XML body
 * @param {string} serviceUrl — the URL that produced this document (used
 *   for provenance; not validated against xlink refs)
 * @returns {{ version: string, service: Object, featureTypes: Object[], outputFormats: string[] }}
 */
export function parseCapabilities(xmlText, serviceUrl) {
    if (typeof xmlText !== 'string' || !xmlText.trim()) {
        throw new Error('WFS parser: empty or non-string input');
    }
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlText, 'application/xml');
    const perr = doc.getElementsByTagName('parsererror');
    if (perr.length > 0) {
        throw new Error(
            'WFS parser: invalid XML (' +
                (perr[0].textContent || '').slice(0, 200).replace(/\s+/g, ' ').trim() +
                ')'
        );
    }
    const root = doc.documentElement;
    if (!root) throw new Error('WFS parser: no root element');
    const rootName = _localName(root);
    if (rootName !== 'WFS_Capabilities') {
        throw new Error('WFS parser: expected <WFS_Capabilities>, got <' + rootName + '>');
    }
    // Version — declared on the root element. Default to 2.0.0 when absent.
    const version = root.getAttribute('version') || '2.0.0';

    // Service block — WFS 2.0.0 uses <ows:ServiceIdentification>; 1.1.0
    // also uses that form (the pre-2.0 <Service> block is rare in the wild).
    // Title + Abstract are enough for tooltips.
    const serviceEl =
        _childrenByTag(root, 'ServiceIdentification')[0] || _childrenByTag(root, 'Service')[0] || null;
    const service = {
        title: _textOf(serviceEl, 'Title'),
        abstract: _textOf(serviceEl, 'Abstract'),
        url: serviceUrl || '',
    };

    // Feature type list — flat, no nesting. Anonymous entries (no <Name>)
    // are dropped because they can't be requested via TYPENAMES.
    const featureTypes = [];
    const ftListEl = _childrenByTag(root, 'FeatureTypeList')[0];
    if (ftListEl) {
        for (const ft of _childrenByTag(ftListEl, 'FeatureType')) {
            const parsed = _parseFeatureType(ft);
            if (parsed.name) featureTypes.push(parsed);
        }
    }

    const outputFormats = _parseOutputFormats(root);

    return { version, service, featureTypes, outputFormats };
}

export default parseCapabilities;
