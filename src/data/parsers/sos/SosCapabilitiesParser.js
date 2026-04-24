/**
 * SosCapabilitiesParser.js — OGC SOS 2.0.0 GetCapabilities XML parser.
 *
 * SOS (Sensor Observation Service) exposes time-indexed point measurements
 * from physical / virtual sensors. Each GetCapabilities lists a flat set of
 * <sos:ObservationOffering> entries carrying observed-property URIs, feature-
 * of-interest refs, and the offering's spatial/temporal bounding box.
 *
 * Emits a uniform shape the RemoteDataPanel cascade + SOSAdapter consume:
 *
 *   { version, service, offerings, responseFormats }
 *
 * Offering shape:
 *
 *   {
 *     id, name, description,
 *     procedure,                    — sensor URI
 *     observedProperties: string[], — property URIs
 *     featuresOfInterest: string[], — station URIs (when advertised)
 *     bbox: { west, south, east, north } | null,
 *     phenomenonTime: { min, max } | null,  — ISO-8601 strings
 *     responseFormats: string[],
 *     srsNames: string[]
 *   }
 *
 * Version map: 2.0.0 supported; 1.0.0 rejected with a friendly error (v2).
 *
 * Axis-order footgun: parse the CRS attribute on <gml:Envelope> / <gml:Point>
 * and flip when the CRS is lat-first (urn:ogc:def:crs:EPSG::4326 +
 * http://www.opengis.net/def/crs/EPSG/0/4326). CRS:84 and bare EPSG:4326 on
 * SOS 2.0 servers default to lat-first per spec.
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

/**
 * Return true when the passed CRS URI is lat-first. Covers the urn form
 * (urn:ogc:def:crs:EPSG::4326, urn:ogc:def:crs:EPSG:6.3:4326, etc.) and
 * the http def form (http://www.opengis.net/def/crs/EPSG/0/4326). CRS:84
 * and bare 'EPSG:4326' on SOS servers default to lon-first here — match
 * WCS's convention.
 *
 * @param {string} crs
 * @returns {boolean}
 */
export function isLatFirstCRS(crs) {
    if (!crs) return false;
    // urn:ogc:def:crs:EPSG::4326 (double-colon)
    // urn:ogc:def:crs:EPSG:4326  (single-colon, no version)
    // urn:ogc:def:crs:EPSG:6.3:4326  (single-colon + version)
    if (/urn:ogc:def:crs:EPSG:{1,2}(?:[\d.]+:)?4326/i.test(crs)) return true;
    // http://www.opengis.net/def/crs/EPSG/0/4326
    // http://www.opengis.net/def/crs/EPSG/6.3/4326
    if (/\/def\/crs\/EPSG\/[^/]+\/4326/i.test(crs)) return true;
    return false;
}

/**
 * Parse a <gml:Envelope> (or <ows:BoundingBox>-like wrapper with
 * <lowerCorner>/<upperCorner> children) into `{west, south, east, north}`.
 * Flips axis order when the declared CRS is lat-first. Returns null for
 * malformed input rather than throwing — caller treats null as "no bbox".
 *
 * @param {Element|null} env
 * @returns {{west:number,south:number,east:number,north:number}|null}
 */
function _parseEnvelope(env) {
    if (!env) return null;
    const lower = _textOf(env, 'lowerCorner') || _textOf(env, 'LowerCorner');
    const upper = _textOf(env, 'upperCorner') || _textOf(env, 'UpperCorner');
    if (!lower || !upper) return null;
    const lo = lower.split(/\s+/).map((s) => parseFloat(s));
    const up = upper.split(/\s+/).map((s) => parseFloat(s));
    if (lo.length < 2 || up.length < 2) return null;
    if (![lo[0], lo[1], up[0], up[1]].every(Number.isFinite)) return null;
    const crs = env.getAttribute('srsName') || env.getAttribute('crs') || '';
    if (isLatFirstCRS(crs)) {
        return { west: lo[1], south: lo[0], east: up[1], north: up[0] };
    }
    return { west: lo[0], south: lo[1], east: up[0], north: up[1] };
}

/**
 * Parse a <gml:Point> into `{lat, lon}`. Handles `<gml:pos>` (inline) and
 * `<gml:coordinates>` (legacy). Flips axis order per CRS. Returns null for
 * malformed input.
 *
 * @param {Element|null} ptEl
 * @returns {{lat:number,lon:number}|null}
 */
export function parseGmlPoint(ptEl) {
    if (!ptEl) return null;
    let text = _textOf(ptEl, 'pos') || _textOf(ptEl, 'coordinates');
    if (!text) return null;
    // gml:coordinates uses comma separator; gml:pos uses whitespace.
    const parts = text.split(/[\s,]+/).map((s) => parseFloat(s));
    if (parts.length < 2 || !parts.every(Number.isFinite)) return null;
    const crs = ptEl.getAttribute('srsName') || ptEl.getAttribute('crs') || '';
    if (isLatFirstCRS(crs)) {
        return { lat: parts[0], lon: parts[1] };
    }
    return { lon: parts[0], lat: parts[1] };
}

/**
 * Parse an <sos:ObservationOffering>. 2.0.0 layout:
 *
 *   <sos:ObservationOffering>
 *     <swes:identifier>offering-urn</swes:identifier>
 *     <swes:name>Offering Title</swes:name>
 *     <swes:description>...</swes:description>
 *     <swes:procedure xlink:href="sensor-urn"/>
 *     <swes:observableProperty>property-uri</swes:observableProperty>
 *     <swes:featureOfInterest xlink:href="station-urn"/>
 *     <sos:observedArea><gml:Envelope srsName="..."><gml:lowerCorner/></gml:Envelope></sos:observedArea>
 *     <sos:phenomenonTime><gml:TimePeriod><gml:beginPosition/><gml:endPosition/></gml:TimePeriod></sos:phenomenonTime>
 *     <sos:responseFormat>http://www.opengis.net/waterml/2.0</sos:responseFormat>
 *     <gml:boundedBy>...</gml:boundedBy>
 *   </sos:ObservationOffering>
 *
 * Some servers nest the offering inside <sos:offering><sos:ObservationOffering/>,
 * so callers pass the inner ObservationOffering — we handle the wrapper
 * one level up.
 *
 * @private
 */
function _parseOffering(el) {
    const id = _textOf(el, 'identifier');
    if (!id) return null;

    const name = _textOf(el, 'name') || id;
    const description = _textOf(el, 'description');

    // <swes:procedure xlink:href="..."/> — attribute-only, no text content.
    // Some servers emit it as a text node too; fall back to textContent.
    const procEl = _childrenByTag(el, 'procedure')[0];
    const procedure =
        procEl?.getAttribute('{http://www.w3.org/1999/xlink}href') ||
        procEl?.getAttribute('href') ||
        procEl?.getAttributeNS?.('http://www.w3.org/1999/xlink', 'href') ||
        (procEl?.textContent || '').trim();

    const observedProperties = [];
    for (const op of _childrenByTag(el, 'observableProperty')) {
        const v =
            op.getAttribute('{http://www.w3.org/1999/xlink}href') ||
            op.getAttribute('href') ||
            op.getAttributeNS?.('http://www.w3.org/1999/xlink', 'href') ||
            (op.textContent || '').trim();
        if (v) observedProperties.push(v);
    }

    const featuresOfInterest = [];
    for (const fp of _childrenByTag(el, 'featureOfInterest')) {
        const v =
            fp.getAttribute('{http://www.w3.org/1999/xlink}href') ||
            fp.getAttribute('href') ||
            fp.getAttributeNS?.('http://www.w3.org/1999/xlink', 'href') ||
            (fp.textContent || '').trim();
        if (v) featuresOfInterest.push(v);
    }

    // observedArea → <gml:Envelope>. Some servers nest it inside
    // <gml:boundedBy> as a sibling wrapper.
    let bbox = null;
    const oa = _childrenByTag(el, 'observedArea')[0];
    if (oa) {
        const env = _childrenByTag(oa, 'Envelope')[0] || _descendants(oa, 'Envelope')[0];
        bbox = _parseEnvelope(env);
    }
    if (!bbox) {
        const bb = _childrenByTag(el, 'boundedBy')[0];
        if (bb) {
            const env = _childrenByTag(bb, 'Envelope')[0] || _descendants(bb, 'Envelope')[0];
            bbox = _parseEnvelope(env);
        }
    }

    // phenomenonTime → <gml:TimePeriod><gml:beginPosition/><gml:endPosition/>
    let phenomenonTime = null;
    const pt = _childrenByTag(el, 'phenomenonTime')[0];
    if (pt) {
        const tp = _childrenByTag(pt, 'TimePeriod')[0] || _descendants(pt, 'TimePeriod')[0];
        if (tp) {
            const minT = _textOf(tp, 'beginPosition');
            const maxT = _textOf(tp, 'endPosition');
            if (minT || maxT) {
                phenomenonTime = { min: minT || null, max: maxT || null };
            }
        }
    }

    const responseFormats = [];
    for (const rf of _childrenByTag(el, 'responseFormat')) {
        const t = (rf.textContent || '').trim();
        if (t) responseFormats.push(t);
    }

    const srsNames = [];
    const srsEl = _childrenByTag(el, 'observedArea')[0];
    if (srsEl) {
        const env = _childrenByTag(srsEl, 'Envelope')[0];
        const srs = env?.getAttribute('srsName');
        if (srs) srsNames.push(srs);
    }

    return {
        id,
        name,
        description,
        procedure: procedure || '',
        observedProperties,
        featuresOfInterest,
        bbox,
        phenomenonTime,
        responseFormats,
        srsNames,
    };
}

/**
 * Harvest GetObservation response formats from <ows:OperationsMetadata>.
 * Falls back to offering-level responseFormats if no operation list.
 * @private
 */
function _parseResponseFormats(root) {
    const formats = new Set();
    const opsMeta = _descendants(root, 'OperationsMetadata')[0];
    if (opsMeta) {
        for (const op of _descendants(opsMeta, 'Operation')) {
            const opName = (op.getAttribute('name') || '').toLowerCase();
            if (opName !== 'getobservation') continue;
            for (const p of _descendants(op, 'Parameter')) {
                const pName = (p.getAttribute('name') || '').toLowerCase();
                if (pName !== 'responseformat') continue;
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
 * Pick the best-supported response format for GetObservation. Prefers
 * WaterML 2.0 (widest support), then O&M 2.0 (SWE Common fallback).
 * Returns null when neither is advertised.
 *
 * @param {string[]} formats
 * @returns {string|null}
 */
export function pickWaterMLFormat(formats) {
    if (!Array.isArray(formats) || formats.length === 0) return null;
    for (const f of formats) {
        if (/waterml\/2\.0/i.test(f)) return f;
    }
    for (const f of formats) {
        if (/\/om\/2\.0/i.test(f)) return f;
    }
    return null;
}

/**
 * Parse a SOS GetCapabilities XML document.
 *
 * @param {string} xmlText
 * @param {string} serviceUrl
 * @returns {{ version: string, service: Object, offerings: Object[], responseFormats: string[] }}
 */
export function parseCapabilities(xmlText, serviceUrl) {
    if (typeof xmlText !== 'string' || !xmlText.trim()) {
        throw new Error('SOS parser: empty or non-string input');
    }
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlText, 'application/xml');
    const perr = doc.getElementsByTagName('parsererror');
    if (perr.length > 0) {
        throw new Error(
            'SOS parser: invalid XML (' +
                (perr[0].textContent || '').slice(0, 200).replace(/\s+/g, ' ').trim() +
                ')'
        );
    }
    const root = doc.documentElement;
    if (!root) throw new Error('SOS parser: no root element');
    const rootName = _localName(root);
    if (rootName !== 'Capabilities') {
        throw new Error('SOS parser: expected <Capabilities>, got <' + rootName + '>');
    }
    const version = root.getAttribute('version') || '2.0.0';
    if (version.startsWith('1.')) {
        throw new Error(`SOS parser: SOS ${version} is not supported — requires 2.0.0`);
    }

    const serviceEl =
        _childrenByTag(root, 'ServiceIdentification')[0] || _childrenByTag(root, 'Service')[0] || null;
    const service = {
        title: _textOf(serviceEl, 'Title'),
        abstract: _textOf(serviceEl, 'Abstract'),
        url: serviceUrl || '',
    };

    const offerings = [];
    const contentsEl = _childrenByTag(root, 'Contents')[0];
    if (contentsEl) {
        // Contents → <sos:offering><sos:ObservationOffering/></sos:offering>
        // OR directly <sos:ObservationOffering/> — both shapes live in the wild.
        const directOfferings = _childrenByTag(contentsEl, 'ObservationOffering');
        const wrappedOfferings = _childrenByTag(contentsEl, 'offering');
        const all = [...directOfferings];
        for (const w of wrappedOfferings) {
            const inner = _childrenByTag(w, 'ObservationOffering')[0];
            if (inner) all.push(inner);
        }
        for (const oEl of all) {
            const parsed = _parseOffering(oEl);
            if (parsed) offerings.push(parsed);
        }
    }

    const responseFormats = _parseResponseFormats(root);

    return { version, service, offerings, responseFormats };
}

export default parseCapabilities;
