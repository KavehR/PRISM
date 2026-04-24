/**
 * OmObservationParser.js — SOS GetObservation response parser.
 *
 * Targets WaterML 2.0 (<wml2:MeasurementTimeseries>) as the primary shape
 * since it's the most widely supported, with a fallback to O&M 2.0 + SWE
 * Common (<swe:DataArray>) for 52°North-style servers. Both produce the
 * same output:
 *
 *   parseObservations(xmlText) → {
 *     observations: [{
 *       stationId:         string,       — feature-of-interest URI
 *       observedProperty:  string,       — property URI
 *       timeseries:        [{time, value}],  — time = epochMs, value = number (NaN for nil)
 *       uom:               string        — unit-of-measure code when advertised
 *     }]
 *   }
 *
 * Tolerant of: multiple observations per document, empty timeseries,
 * xsi:nil="true" values, missing <wml2:value> elements, mixed TVP ordering.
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

const MAX_DEPTH = 16;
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
 * Read an xlink:href attribute, tolerating browsers that do or don't honor
 * namespace-qualified attribute lookups.
 * @private
 */
function _xlinkHref(el) {
    if (!el) return '';
    return (
        el.getAttribute('{http://www.w3.org/1999/xlink}href') ||
        el.getAttributeNS?.('http://www.w3.org/1999/xlink', 'href') ||
        el.getAttribute('href') ||
        ''
    );
}

/**
 * Pull the station feature-of-interest URI out of an observation. O&M 2.0
 * wraps this in <om:featureOfInterest xlink:href="..."/> OR nests a
 * <sams:SF_SpatialSamplingFeature><gml:identifier/>...</> block.
 * @private
 */
function _extractStationId(obsEl) {
    const foiEl = _childrenByTag(obsEl, 'featureOfInterest')[0];
    if (!foiEl) return '';
    const href = _xlinkHref(foiEl);
    if (href) return href;
    // Inline feature — dig for <gml:identifier> (SAMS shape).
    const inner = _descendants(foiEl, 'identifier')[0];
    if (inner) return (inner.textContent || '').trim();
    return '';
}

/**
 * Pull the observed-property URI out of an observation.
 * @private
 */
function _extractObservedProperty(obsEl) {
    const opEl = _childrenByTag(obsEl, 'observedProperty')[0];
    if (!opEl) return '';
    return _xlinkHref(opEl) || (opEl.textContent || '').trim();
}

/**
 * Parse one <wml2:MeasurementTimeseries> → [{time, value}]. Tolerant of:
 *   - <wml2:point><wml2:MeasurementTVP><wml2:time>T</wml2:time><wml2:value>V</wml2:value></wml2:MeasurementTVP></wml2:point>
 *   - xsi:nil="true" on <wml2:value> → NaN
 *   - missing <wml2:value> element → NaN
 *   - trailing whitespace / empty strings
 * @private
 */
function _parseWaterMLTimeseries(tsEl) {
    const points = [];
    if (!tsEl) return points;
    const pointEls = _descendants(tsEl, 'point');
    for (const p of pointEls) {
        const tvp = _childrenByTag(p, 'MeasurementTVP')[0] || _descendants(p, 'MeasurementTVP')[0];
        if (!tvp) continue;
        const timeText = _textOf(tvp, 'time');
        if (!timeText) continue;
        const t = Date.parse(timeText);
        if (!Number.isFinite(t)) continue;
        const valueEl = _childrenByTag(tvp, 'value')[0];
        let v = NaN;
        if (valueEl) {
            const isNil =
                valueEl.getAttribute('{http://www.w3.org/2001/XMLSchema-instance}nil') === 'true' ||
                valueEl.getAttributeNS?.('http://www.w3.org/2001/XMLSchema-instance', 'nil') === 'true';
            if (!isNil) {
                const txt = (valueEl.textContent || '').trim();
                if (txt) {
                    const n = parseFloat(txt);
                    if (Number.isFinite(n)) v = n;
                }
            }
        }
        points.push({ time: t, value: v });
    }
    return points;
}

/**
 * Parse one <swe:DataArray> shape (O&M 2.0 + SWE Common fallback) —
 * returns [{time, value}]. The data lives in <swe:values> as a block of
 * tokens separated by the advertised token/block separators (typically
 * `,` for fields and `@@` for records). Each record is (time, value)
 * by convention when the schema declares time as the first field —
 * we assume this for v1 and don't introspect elementType.
 * @private
 */
function _parseSweDataArray(daEl) {
    const points = [];
    if (!daEl) return points;
    const enc = _descendants(daEl, 'TextEncoding')[0];
    const blockSep = (enc?.getAttribute('blockSeparator') || '@@').trim() || '@@';
    const tokenSep = (enc?.getAttribute('tokenSeparator') || ',').trim() || ',';
    const valuesEl = _descendants(daEl, 'values')[0];
    if (!valuesEl) return points;
    const raw = (valuesEl.textContent || '').trim();
    if (!raw) return points;
    const records = raw.split(blockSep);
    for (const rec of records) {
        const tokens = rec.trim().split(tokenSep);
        if (tokens.length < 2) continue;
        const t = Date.parse(tokens[0]);
        if (!Number.isFinite(t)) continue;
        const n = parseFloat(tokens[1]);
        points.push({ time: t, value: Number.isFinite(n) ? n : NaN });
    }
    return points;
}

/**
 * Extract the unit-of-measure code from either a <wml2:defaultPointMetadata>
 * <wml2:uom code="..."/> or an O&M 2.0 <om:result uom="..."/>. Returns ''
 * when not advertised.
 * @private
 */
function _extractUom(resultEl, tsEl) {
    if (resultEl) {
        const code = resultEl.getAttribute('uom') || '';
        if (code) return code;
    }
    if (tsEl) {
        const uomEl = _descendants(tsEl, 'uom')[0];
        if (uomEl) return uomEl.getAttribute('code') || '';
    }
    return '';
}

/**
 * Parse a single <om:OM_Observation> element into a flat observation.
 * @private
 */
function _parseObservation(obsEl) {
    const stationId = _extractStationId(obsEl);
    const observedProperty = _extractObservedProperty(obsEl);
    const resultEl = _childrenByTag(obsEl, 'result')[0];

    let timeseries = [];
    let uom = '';

    if (resultEl) {
        // WaterML 2.0 path: <om:result><wml2:MeasurementTimeseries/>
        const tsEl =
            _childrenByTag(resultEl, 'MeasurementTimeseries')[0] ||
            _descendants(resultEl, 'MeasurementTimeseries')[0];
        if (tsEl) {
            timeseries = _parseWaterMLTimeseries(tsEl);
            uom = _extractUom(resultEl, tsEl);
        } else {
            // SWE Common DataArray fallback (O&M 2.0).
            const daEl = _childrenByTag(resultEl, 'DataArray')[0] || _descendants(resultEl, 'DataArray')[0];
            if (daEl) {
                timeseries = _parseSweDataArray(daEl);
                uom = _extractUom(resultEl, daEl);
            }
        }
    }

    return {
        stationId,
        observedProperty,
        timeseries,
        uom,
    };
}

/**
 * Parse a SOS GetObservation response XML document into flat observations.
 *
 * @param {string} xmlText
 * @returns {{ observations: Array<{stationId: string, observedProperty: string, timeseries: Array<{time: number, value: number}>, uom: string}> }}
 */
export function parseObservations(xmlText) {
    if (typeof xmlText !== 'string' || !xmlText.trim()) {
        throw new Error('SOS O&M parser: empty or non-string input');
    }
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlText, 'application/xml');
    const perr = doc.getElementsByTagName('parsererror');
    if (perr.length > 0) {
        throw new Error(
            'SOS O&M parser: invalid XML (' +
                (perr[0].textContent || '').slice(0, 200).replace(/\s+/g, ' ').trim() +
                ')'
        );
    }
    const root = doc.documentElement;
    if (!root) throw new Error('SOS O&M parser: no root element');

    // Find all OM_Observation elements — may be direct children of
    // <sos:GetObservationResponse><sos:observationData><om:OM_Observation/>
    // or nested one level deeper.
    const observations = [];
    const allObs = _descendants(root, 'OM_Observation');
    for (const obs of allObs) {
        const parsed = _parseObservation(obs);
        if (parsed) observations.push(parsed);
    }

    return { observations };
}

/**
 * Build a lookup of stationId → [{time, value}] from a parsed response.
 * Useful for per-station UI rendering.
 *
 * @param {{observations: Array<{stationId: string, timeseries: Array}>}} parsed
 * @returns {Map<string, Array<{time: number, value: number}>>}
 */
export function groupByStation(parsed) {
    const byStation = new Map();
    if (!parsed?.observations) return byStation;
    for (const obs of parsed.observations) {
        if (!obs.stationId) continue;
        const existing = byStation.get(obs.stationId);
        if (existing) {
            existing.push(...obs.timeseries);
        } else {
            byStation.set(obs.stationId, obs.timeseries.slice());
        }
    }
    return byStation;
}

export default parseObservations;
