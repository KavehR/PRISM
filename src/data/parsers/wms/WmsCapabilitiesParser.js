/**
 * WmsCapabilitiesParser.js — WMS GetCapabilities XML parser.
 *
 * Supports WMS 1.3.0 (default) and 1.1.1 (fallback). Emits a uniform tree
 * the RemoteDataPanel cascade + WMSOverlayRenderer can consume:
 *
 *   { version, service, layers, formats }
 *
 * Layer shape:
 *
 *   {
 *     name, title, abstract,
 *     crs:    string[],                    (inherited from parent when empty)
 *     bbox:   { west, south, east, north } | null   (NOT inherited; empirical)
 *     dimensions: {
 *       time?:      { values: string[], default: string, raw: string },
 *       elevation?: { values: string[], default: string, units: string, raw: string }
 *     },
 *     styles: [{ name, title, legendUrl? }]   (inherited from parent)
 *     children: Layer[],
 *     queryable: boolean
 *   }
 *
 * The #1 WMS footgun — EPSG:4326 BBox axis order — is version-dependent:
 *   1.3.0:  <BoundingBox CRS="EPSG:4326"     minx=south miny=west maxx=north maxy=east>
 *   1.1.1:  <BoundingBox SRS="EPSG:4326"     minx=west  miny=south maxx=east  maxy=north>
 *
 * Both are flipped to the uniform {west, south, east, north} form at parse time.
 * <EX_GeographicBoundingBox> (1.3.0) and <LatLonBoundingBox> (1.1.1) always
 * use lon-first conventions and need no flip.
 *
 * Cyclic <Layer> references (seen in some GeoServer catalogs) are capped at
 * MAX_DEPTH = 10 to avoid stack overflow.
 *
 * @license MIT
 */

const MAX_DEPTH = 10;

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

function _parseTimeDimensionValues(raw) {
    // WMS time dimensions can be CSV ("2020-01-01,2020-01-02,..."),
    // ISO range + period ("2020-01-01/2020-12-31/P1D"), or a single ISO
    // timestamp. Return the enumerated list (best-effort for ISO ranges).
    if (!raw) return [];
    const trimmed = raw.trim();
    if (!trimmed) return [];

    // CSV path — also covers single-ISO which is just a CSV with one entry.
    if (!trimmed.includes('/')) {
        return trimmed
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
    }

    // Slash form: either "start/end/period" or a comma-separated list of such.
    // We enumerate one range; multi-range strings get their ranges concatenated.
    const out = [];
    for (const segment of trimmed.split(',')) {
        const parts = segment.split('/').map((s) => s.trim()).filter(Boolean);
        if (parts.length === 1) {
            out.push(parts[0]);
            continue;
        }
        if (parts.length >= 2) {
            const start = new Date(parts[0]);
            const end = new Date(parts[1]);
            if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) {
                out.push(parts[0]);
                continue;
            }
            // Times written as the range writes them: days stay days, instants lose the
            // milliseconds a server can refuse (GIBS: 'YYYY-MM-DD' or 'YYYY-MM-DDThh:mm:ssZ')
            const days = !parts[0].includes('T');
            const form = (ms) => {
                const iso = new Date(ms).toISOString();
                return days ? iso.slice(0, 10) : iso.replace('.000Z', 'Z');
            };
            const stepMs = parts[2] ? _isoPeriodToMs(parts[2]) : (end.getTime() - start.getTime());
            if (!Number.isFinite(stepMs) || stepMs <= 0) {
                out.push(form(start.getTime()), form(end.getTime()));
                continue;
            }
            // A long range keeps its newest steps: a server's default is usually its latest
            const CAP = 366;
            const n = Math.floor((end.getTime() + 1 - start.getTime()) / stepMs) + 1;
            for (let i = Math.max(0, n - CAP); i < n; i++) {
                out.push(form(start.getTime() + i * stepMs));
            }
        }
    }
    return out;
}

/** Rough ISO-8601 period → milliseconds (covers P#D, PT#H, P#M, P#Y). */
function _isoPeriodToMs(p) {
    const re = /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/;
    const m = re.exec(p);
    if (!m) return NaN;
    const [, y, mo, d, h, mi, s] = m;
    const YEAR = 365.25 * 24 * 3600 * 1000;
    const MONTH = 30 * 24 * 3600 * 1000;
    return (
        (Number(y) || 0) * YEAR +
        (Number(mo) || 0) * MONTH +
        (Number(d) || 0) * 86400_000 +
        (Number(h) || 0) * 3600_000 +
        (Number(mi) || 0) * 60_000 +
        (Number(s) || 0) * 1000
    );
}

function _parseDimension(el) {
    const name = (el.getAttribute('name') || '').toLowerCase();
    const units = el.getAttribute('units') || '';
    const defaultVal = el.getAttribute('default') || '';
    const raw = (el.textContent || '').trim();
    const values = name === 'time' ? _parseTimeDimensionValues(raw) : raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : [];
    // The default time as listed ('2026-10-20' → '2026-10-20T00:00:00.000Z'): the Time menu shows the drawn one
    const def = name === 'time' ? _listedTime(defaultVal, values) : defaultVal;
    return { name, units, default: def, raw, values };
}

/** A time default in the list's own form; added in date order when the list lacks it. */
function _listedTime(def, values) {
    if (!def || values.includes(def)) return def;
    const t = Date.parse(def);
    const same = Number.isFinite(t) ? values.find((v) => Date.parse(v) === t) : undefined;
    if (same) return same;
    const later = Number.isFinite(t) ? values.findIndex((v) => Date.parse(v) > t) : -1;
    values.splice(later < 0 ? values.length : later, 0, def);
    return def;
}

// The WMTS parser lists its time dimensions the same way
export { _parseTimeDimensionValues as timeValues, _listedTime as listedTime };

function _parseBoundingBox(el, version) {
    // Both versions expose minx/miny/maxx/maxy attributes. Axis order of
    // those attributes depends on the declared CRS/SRS *and* WMS version.
    const minx = parseFloat(el.getAttribute('minx'));
    const miny = parseFloat(el.getAttribute('miny'));
    const maxx = parseFloat(el.getAttribute('maxx'));
    const maxy = parseFloat(el.getAttribute('maxy'));
    if (![minx, miny, maxx, maxy].every(Number.isFinite)) return null;

    const crs = (el.getAttribute('CRS') || el.getAttribute('SRS') || '').trim();
    const is130 = version === '1.3.0';
    const isGeographic4326 = /^(EPSG:4326|CRS:84)$/i.test(crs);

    // CRS:84 is always lon-first regardless of version. EPSG:4326 is
    // lat-first in 1.3.0, lon-first in 1.1.1. Every other EPSG code is
    // almost always projected metres (lon-first convention), so don't
    // try to outsmart the catalog — emit as-is.
    if (is130 && /^EPSG:4326$/i.test(crs)) {
        // 1.3.0 EPSG:4326 → minx=south, miny=west, maxx=north, maxy=east
        return { west: miny, south: minx, east: maxy, north: maxx };
    }
    // Everything else: minx=west, miny=south, maxx=east, maxy=north
    return { west: minx, south: miny, east: maxx, north: maxy };
}

function _parseGeoBoundingBox(el, version) {
    // 1.3.0: <EX_GeographicBoundingBox><westBoundLongitude>...
    // 1.1.1: <LatLonBoundingBox minx=... (west-first regardless of CRS)
    if (!el) return null;
    if (version === '1.3.0' || _localName(el) === 'EX_GeographicBoundingBox') {
        const w = parseFloat(_textOf(el, 'westBoundLongitude'));
        const e = parseFloat(_textOf(el, 'eastBoundLongitude'));
        const s = parseFloat(_textOf(el, 'southBoundLatitude'));
        const n = parseFloat(_textOf(el, 'northBoundLatitude'));
        if (![w, e, s, n].every(Number.isFinite)) return null;
        return { west: w, south: s, east: e, north: n };
    }
    // 1.1.1 LatLonBoundingBox: minx=west, miny=south, maxx=east, maxy=north
    const w = parseFloat(el.getAttribute('minx'));
    const s = parseFloat(el.getAttribute('miny'));
    const e = parseFloat(el.getAttribute('maxx'));
    const n = parseFloat(el.getAttribute('maxy'));
    if (![w, e, s, n].every(Number.isFinite)) return null;
    return { west: w, south: s, east: e, north: n };
}

function _parseStyle(el) {
    const name = _textOf(el, 'Name');
    const title = _textOf(el, 'Title') || name;
    let legendUrl = null;
    const legends = _childrenByTag(el, 'LegendURL');
    if (legends.length > 0) {
        const res = _childrenByTag(legends[0], 'OnlineResource')[0];
        if (res) {
            legendUrl =
                res.getAttributeNS?.('http://www.w3.org/1999/xlink', 'href') ||
                res.getAttribute('xlink:href') ||
                res.getAttribute('href') ||
                null;
        }
    }
    return name ? { name, title, legendUrl } : null;
}

function _walkLayer(el, version, inherited, depth, seen) {
    if (depth > MAX_DEPTH) return null;
    // Cyclic <Layer> defence — some GeoServer builds emit recursive refs.
    if (seen.has(el)) return null;
    seen.add(el);

    const name = _textOf(el, 'Name');
    const title = _textOf(el, 'Title') || name || '(untitled)';
    const abstract = _textOf(el, 'Abstract');
    const queryable = el.getAttribute('queryable') === '1';

    // CRS: 1.3.0 uses <CRS>, 1.1.1 uses <SRS>. Inherit from parent when absent.
    const crsTag = version === '1.3.0' ? 'CRS' : 'SRS';
    let crs = _childrenByTag(el, crsTag)
        .map((k) => (k.textContent || '').trim())
        .filter(Boolean);
    if (crs.length === 0) crs = inherited.crs.slice();

    // BBox — pick 1.3.0 / 1.1.1 geographic tag first, fall back to generic <BoundingBox CRS=EPSG:4326>.
    let bbox = null;
    const geoBbox130 = _childrenByTag(el, 'EX_GeographicBoundingBox')[0];
    const geoBbox111 = _childrenByTag(el, 'LatLonBoundingBox')[0];
    if (geoBbox130) {
        bbox = _parseGeoBoundingBox(geoBbox130, '1.3.0');
    } else if (geoBbox111) {
        bbox = _parseGeoBoundingBox(geoBbox111, '1.1.1');
    } else {
        const bboxes = _childrenByTag(el, 'BoundingBox');
        for (const b of bboxes) {
            const crsAttr = b.getAttribute('CRS') || b.getAttribute('SRS') || '';
            if (/^(EPSG:4326|CRS:84)$/i.test(crsAttr)) {
                bbox = _parseBoundingBox(b, version);
                break;
            }
        }
    }
    // Empirically most servers mis-populate or skip child BBox — fall back to
    // parent's bbox when this layer has none. The spec is ambiguous here;
    // GeoServer, THREDDS, and MapServer all inherit it in practice.
    if (!bbox && inherited.bbox) bbox = { ...inherited.bbox };

    // Dimensions — 1.3.0 emits <Dimension name="time" default="...">values</Dimension>.
    // 1.1.1 split this into <Extent name="time">values</Extent> + <Dimension name="time">
    // (metadata only). We merge both and key by lowercase name.
    const dims = {};
    for (const d of _childrenByTag(el, 'Dimension')) {
        const entry = _parseDimension(d);
        if (entry.name) dims[entry.name] = entry;
    }
    for (const ex of _childrenByTag(el, 'Extent')) {
        const entry = _parseDimension(ex);
        if (!entry.name) continue;
        const existing = dims[entry.name] || {};
        dims[entry.name] = {
            ...existing,
            ...entry,
            // Prefer the value list from <Extent> (1.1.1) over <Dimension>.
            values: entry.values.length ? entry.values : existing.values || [],
            raw: entry.raw || existing.raw || '',
        };
    }
    // Inherit parent dimensions when unspecified.
    for (const k of Object.keys(inherited.dimensions || {})) {
        if (!dims[k]) dims[k] = { ...inherited.dimensions[k] };
    }

    // Styles — union with parent's, keyed by name (later layers win).
    const ownStyles = _childrenByTag(el, 'Style').map(_parseStyle).filter(Boolean);
    const styleMap = new Map();
    for (const s of inherited.styles) styleMap.set(s.name, s);
    for (const s of ownStyles) styleMap.set(s.name, s);
    const styles = Array.from(styleMap.values());

    // Recurse into <Layer> children, passing merged inheritance downward.
    const children = [];
    const nextInherited = { crs, bbox, dimensions: dims, styles };
    for (const kid of _childrenByTag(el, 'Layer')) {
        const child = _walkLayer(kid, version, nextInherited, depth + 1, seen);
        if (child) children.push(child);
    }

    return {
        name: name || null,
        title,
        abstract,
        crs,
        bbox,
        dimensions: dims,
        styles,
        children,
        queryable,
    };
}

/**
 * Parse a WMS GetCapabilities XML document.
 *
 * @param {string} xmlText  — raw XML body
 * @param {string} serviceUrl — the URL that produced this document (used to
 *   surface per-layer errors; not validated against xlink refs)
 * @returns {{ version: string, service: Object, layers: Object[], formats: string[] }}
 */
export function parseCapabilities(xmlText, serviceUrl) {
    if (typeof xmlText !== 'string' || !xmlText.trim()) {
        throw new Error('WMS parser: empty or non-string input');
    }
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlText, 'application/xml');
    const perr = doc.getElementsByTagName('parsererror');
    if (perr.length > 0) {
        throw new Error(
            'WMS parser: invalid XML (' +
                (perr[0].textContent || '').slice(0, 200).replace(/\s+/g, ' ').trim() +
                ')'
        );
    }
    const root = doc.documentElement;
    if (!root) {
        throw new Error('WMS parser: no root element');
    }
    const rootName = _localName(root);
    // 1.3.0 → <WMS_Capabilities>, 1.1.1 → <WMT_MS_Capabilities>.
    const version130 = rootName === 'WMS_Capabilities';
    const version111 = rootName === 'WMT_MS_Capabilities';
    if (!version130 && !version111) {
        throw new Error(
            'WMS parser: expected <WMS_Capabilities> or <WMT_MS_Capabilities>, got <' +
                rootName +
                '>'
        );
    }
    const version = root.getAttribute('version') || (version130 ? '1.3.0' : '1.1.1');

    // Service block (Title/Abstract only — enough for tooltips).
    const serviceEl = _childrenByTag(root, 'Service')[0];
    const service = {
        title: _textOf(serviceEl, 'Title'),
        abstract: _textOf(serviceEl, 'Abstract'),
        url: serviceUrl || '',
    };

    // Supported GetMap formats (<Capability><Request><GetMap><Format>).
    const formats = [];
    const capEl = _childrenByTag(root, 'Capability')[0];
    if (capEl) {
        const reqEl = _childrenByTag(capEl, 'Request')[0];
        const getMapEl = reqEl ? _childrenByTag(reqEl, 'GetMap')[0] : null;
        if (getMapEl) {
            for (const f of _childrenByTag(getMapEl, 'Format')) {
                const t = (f.textContent || '').trim();
                if (t) formats.push(t);
            }
        }
    }

    // Walk the layer tree under <Capability>. Some servers nest it under a
    // single root <Layer>, others (rare) list multiple roots — handle both.
    const layers = [];
    const seen = new WeakSet();
    if (capEl) {
        const rootLayers = _childrenByTag(capEl, 'Layer');
        const inherited = { crs: [], bbox: null, dimensions: {}, styles: [] };
        for (const r of rootLayers) {
            const parsed = _walkLayer(r, version, inherited, 0, seen);
            if (parsed) layers.push(parsed);
        }
    }

    return { version, service, layers, formats };
}

/**
 * Flatten a parsed layer tree into a flat list of named leaves suitable for
 * the panel's Dataset dropdown. Unnamed parent layers (grouping containers
 * with no `<Name>`) are NOT emitted — their children surface at the top
 * level with indentation showing hierarchy. Named parents are renderable
 * via GetMap so they appear as leaves too, with their children indented
 * below. WMS catalogs are one-shot (no back-navigation), so we don't
 * surface folder entries.
 *
 * @param {Object[]} layers
 * @returns {Array<{id: string, title: string, isFolder: boolean, layer: Object}>}
 */
export function flattenLayerTree(layers) {
    const out = [];
    const walk = (node, depth) => {
        const indent = depth > 0 ? '  '.repeat(depth) : '';
        const hasChildren = Array.isArray(node.children) && node.children.length > 0;
        if (node.name) {
            out.push({
                id: node.name,
                title: indent + node.title,
                isFolder: false,
                layer: node,
            });
        }
        // Unnamed node: skip emission but still recurse. Children inherit
        // the same depth as the unnamed parent so the flat list reads cleanly.
        if (hasChildren) {
            const childDepth = node.name ? depth + 1 : depth;
            for (const k of node.children) walk(k, childDepth);
        }
    };
    for (const r of layers) walk(r, 0);
    return out;
}

export default parseCapabilities;
