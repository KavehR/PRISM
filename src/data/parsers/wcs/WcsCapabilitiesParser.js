/**
 * WcsCapabilitiesParser.js — OGC WCS GetCapabilities XML parser.
 *
 * Supports WCS 2.0.1 (default) and 1.1.2 (fallback). Emits a uniform shape
 * the RemoteDataPanel cascade + WCSCoverageRenderer can consume:
 *
 *   { version, service, coverages, formats }
 *
 * Coverage shape:
 *
 *   {
 *     id,                          — 2.x CoverageId, 1.1.x Identifier
 *     title, abstract,
 *     bbox: { west, south, east, north } | null,
 *     subtype: string | null,      — 2.x CoverageSubtype (e.g. "RectifiedGridCoverage")
 *     supportedFormats: string[],  — per-coverage formats (rare; usually empty)
 *     supportedCRS: string[],      — per-coverage CRS list (rare; usually empty)
 *     keywords: string[]
 *   }
 *
 * Like WFS, WCS coverages do NOT nest — <wcs:Contents> is a flat list.
 *
 * Axis-order footgun: <ows:WGS84BoundingBox> is always lon-first so no flip
 * is needed. Generic <ows:BoundingBox crs="..."> follows the declared CRS's
 * convention; the urn form of EPSG:4326 (urn:ogc:def:crs:EPSG::4326) is
 * lat-first in 2.x, everything else is lon-first.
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

function _parseWGS84BoundingBox(el) {
    if (!el) return null;
    const lower = _textOf(el, 'LowerCorner');
    const upper = _textOf(el, 'UpperCorner');
    if (!lower || !upper) return null;
    const lo = lower.split(/\s+/).map((s) => parseFloat(s));
    const up = upper.split(/\s+/).map((s) => parseFloat(s));
    if (lo.length < 2 || up.length < 2) return null;
    if (![lo[0], lo[1], up[0], up[1]].every(Number.isFinite)) return null;
    return { west: lo[0], south: lo[1], east: up[0], north: up[1] };
}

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
    const latFirst = /urn:ogc:def:crs:EPSG:{1,2}4326/i.test(crs);
    if (latFirst) {
        return { west: lo[1], south: lo[0], east: up[1], north: up[0] };
    }
    return { west: lo[0], south: lo[1], east: up[0], north: up[1] };
}

/**
 * Parse a <wcs:CoverageSummary> element. 2.x and 1.1.x share the structure
 * but differ on the identifier tag: 2.x uses <CoverageId>, 1.1.x uses
 * <Identifier>. We accept either so the parser is version-agnostic.
 * @private
 */
function _parseCoverageSummary(el) {
    const id = _textOf(el, 'CoverageId') || _textOf(el, 'Identifier');
    if (!id) return null;
    const title = _textOf(el, 'Title') || id;
    const abstract = _textOf(el, 'Abstract');
    const subtype = _textOf(el, 'CoverageSubtype') || null;

    // Prefer WGS84BoundingBox (lon-first) over generic BoundingBox.
    let bbox = _parseWGS84BoundingBox(_childrenByTag(el, 'WGS84BoundingBox')[0]);
    if (!bbox) bbox = _parseGenericBoundingBox(_childrenByTag(el, 'BoundingBox')[0]);

    const supportedFormats = [];
    for (const f of _childrenByTag(el, 'SupportedFormat')) {
        const t = (f.textContent || '').trim();
        if (t) supportedFormats.push(t);
    }
    const supportedCRS = [];
    for (const c of _childrenByTag(el, 'SupportedCRS')) {
        const t = (c.textContent || '').trim();
        if (t) supportedCRS.push(t);
    }

    const keywords = [];
    const kw = _childrenByTag(el, 'Keywords')[0];
    if (kw) {
        for (const k of _childrenByTag(kw, 'Keyword')) {
            const t = (k.textContent || '').trim();
            if (t) keywords.push(t);
        }
    }

    return {
        id,
        title,
        abstract,
        subtype,
        bbox,
        supportedFormats,
        supportedCRS,
        keywords,
    };
}

/**
 * Harvest the GetCoverage operation's Format parameter values. Formats may
 * also appear under <wcs:ServiceMetadata><wcs:formatSupported>Format</...>
 * (WCS 2.x core); we walk both so every shape we've seen in live caps
 * resolves.
 * @private
 */
function _parseSupportedFormats(root) {
    const formats = new Set();

    // 2.x: <wcs:ServiceMetadata><wcs:formatSupported>...</...></...>
    const svcMeta = _childrenByTag(root, 'ServiceMetadata')[0];
    if (svcMeta) {
        for (const f of _childrenByTag(svcMeta, 'formatSupported')) {
            const t = (f.textContent || '').trim();
            if (t) formats.add(t);
        }
    }

    // 1.1.x / 2.x fallback: OperationsMetadata → Operation(GetCoverage) →
    // Parameter(Format or format) → AllowedValues → Value.
    const opsMeta = _descendants(root, 'OperationsMetadata')[0];
    if (opsMeta) {
        for (const op of _descendants(opsMeta, 'Operation')) {
            const opName = (op.getAttribute('name') || '').toLowerCase();
            if (opName !== 'getcoverage') continue;
            for (const p of _descendants(op, 'Parameter')) {
                const pName = (p.getAttribute('name') || '').toLowerCase();
                if (pName !== 'format') continue;
                const allowed = _descendants(p, 'AllowedValues')[0] || p;
                for (const v of _descendants(allowed, 'Value')) {
                    const t = (v.textContent || '').trim();
                    if (t) formats.add(t);
                }
            }
        }
    }

    return Array.from(formats);
}

/**
 * Pick the best supported GeoTIFF output format from a server's list.
 * WCS servers expose image/tiff, image/geotiff, or (rarely) a vendor
 * variant. Returns null when none match (caller must fall back to
 * server's nativeFormat or error out).
 */
export function pickGeoTiffFormat(formats) {
    if (!Array.isArray(formats) || formats.length === 0) return null;
    for (const f of formats) {
        const lf = f.toLowerCase();
        if (lf === 'image/tiff' || lf === 'image/geotiff' || lf === 'image/tiff;application=geotiff') {
            return f;
        }
    }
    for (const f of formats) {
        if (/tiff/i.test(f)) return f;
    }
    return null;
}

/**
 * Parse a WCS GetCapabilities XML document.
 *
 * @param {string} xmlText
 * @param {string} serviceUrl
 * @returns {{ version: string, service: Object, coverages: Object[], formats: string[] }}
 */
export function parseCapabilities(xmlText, serviceUrl) {
    if (typeof xmlText !== 'string' || !xmlText.trim()) {
        throw new Error('WCS parser: empty or non-string input');
    }
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlText, 'application/xml');
    const perr = doc.getElementsByTagName('parsererror');
    if (perr.length > 0) {
        throw new Error(
            'WCS parser: invalid XML (' +
                (perr[0].textContent || '').slice(0, 200).replace(/\s+/g, ' ').trim() +
                ')'
        );
    }
    const root = doc.documentElement;
    if (!root) throw new Error('WCS parser: no root element');
    const rootName = _localName(root);
    if (rootName !== 'Capabilities') {
        throw new Error('WCS parser: expected <Capabilities>, got <' + rootName + '>');
    }
    const version = root.getAttribute('version') || '2.0.1';

    const serviceEl =
        _childrenByTag(root, 'ServiceIdentification')[0] || _childrenByTag(root, 'Service')[0] || null;
    const service = {
        title: _textOf(serviceEl, 'Title'),
        abstract: _textOf(serviceEl, 'Abstract'),
        url: serviceUrl || '',
    };

    const coverages = [];
    const contentsEl = _childrenByTag(root, 'Contents')[0];
    if (contentsEl) {
        for (const cov of _childrenByTag(contentsEl, 'CoverageSummary')) {
            const parsed = _parseCoverageSummary(cov);
            if (parsed) coverages.push(parsed);
        }
    }

    const formats = _parseSupportedFormats(root);

    return { version, service, coverages, formats };
}

export default parseCapabilities;
