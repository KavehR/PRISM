/**
 * DDSParser.js — Parse the OPeNDAP DAP2 "Dataset Descriptor Structure" text.
 *
 * The .dds document tells us the *structure* of an OPeNDAP dataset: variables,
 * their base types (Float32, Int16, …), and their dimension names + sizes.
 * Attributes (units, ranges, fill values) live in the sibling .das document
 * — see DASParser.js.
 *
 * Grammar (simplified DAP2):
 *   Dataset { declaration* } name;
 *   declaration:
 *     base_type var;
 *     base_type var[dim_name = dim_size] ...;
 *     Grid { ARRAY: decl MAPS: decl+ } var;
 *     Structure { decl+ } var;
 *     Sequence { decl+ } var;           // skipped — not streamable as gridded
 *     List { decl+ } var;                // skipped
 *
 *   base_type: Byte | Int16 | UInt16 | Int32 | UInt32 | Float32 | Float64 |
 *              String | URL
 *
 * Output shape (after flatten()):
 *   [{ name, type, dims: [{name, size}], isGrid?, maps?: [{name, type, dims}] }]
 *
 * The parser is a small recursive-descent built on a regex tokenizer. It is
 * forgiving about whitespace and case (`ARRAY` vs `Array`, `URL` vs `Url`).
 *
 * @license MIT
 */

const BASE_TYPE_RX = /^(Byte|Int16|UInt16|Int32|UInt32|Float32|Float64|String|URL|Url)$/;

/**
 * Thrown when the DDS text is malformed (unmatched brace, unexpected token).
 * Carries the tokenizer position so callers can surface a useful diagnostic.
 */
export class DDSParseError extends Error {
    constructor(message, token, index) {
        super(`DDS parse error at token #${index} (${token ?? '<EOF>'}): ${message}`);
        this.name = 'DDSParseError';
        this.token = token;
        this.index = index;
    }
}

/**
 * Parse a DAP2 DDS document.
 * @param {string} text
 * @returns {{ name: string|null, declarations: Array<Object> }}
 */
export function parseDDS(text) {
    const tokens = _tokenize(text);
    const state = { tokens, pos: 0 };
    return _parseDataset(state);
}

/**
 * Flatten a parsed DDS into a list of primitive-array variables suitable for
 * the adapter's fetchParameters contract. Grids are collapsed to the outer
 * variable name plus the ARRAY's type/dims; Maps are preserved separately so
 * the adapter can expose coordinate ranges.
 *
 * @param {{declarations: Array<Object>}} parsed
 * @returns {Array<{name: string, type: string, dims: Array<{name: string|null, size: number}>, isGrid?: boolean, maps?: Array<Object>}>}
 */
export function flattenDDS(parsed) {
    const out = [];
    for (const d of parsed.declarations) {
        if (d.kind === 'primitive') {
            out.push({ name: d.name, type: d.type, dims: d.dims });
        } else if (d.kind === 'grid' && d.array) {
            out.push({
                name: d.name,
                type: d.array.type,
                dims: d.array.dims,
                isGrid: true,
                maps: d.maps,
            });
        }
        // Structure / Sequence / List: silently skipped — not streamable here.
    }
    return out;
}

// ─────────────────────────────────────────────────────────────────────────
// Tokenizer
// ─────────────────────────────────────────────────────────────────────────

/**
 * Split DDS text into tokens. DDS tokens are: identifiers (incl. dots),
 * integers, and single-char punctuation { } [ ] ; = :.
 * @private
 */
function _tokenize(text) {
    const tokens = [];
    // Strip trailing inline comments (DAP2 uses none officially but Hyrax
    // occasionally emits `// ...`). Cheap safety net.
    const cleaned = text.replace(/\/\/[^\n]*/g, '');
    const rx = /[A-Za-z_][\w.]*|\d+|[{};=\[\]:]/g;
    let m;
    while ((m = rx.exec(cleaned))) tokens.push(m[0]);
    return tokens;
}

function _peek(s) {
    return s.tokens[s.pos];
}
function _eat(s) {
    return s.tokens[s.pos++];
}
function _expect(s, t) {
    const x = _eat(s);
    if (x !== t) throw new DDSParseError(`expected '${t}'`, x, s.pos - 1);
    return x;
}

// ─────────────────────────────────────────────────────────────────────────
// Parser
// ─────────────────────────────────────────────────────────────────────────

function _parseDataset(s) {
    _expect(s, 'Dataset');
    _expect(s, '{');
    const declarations = [];
    while (_peek(s) && _peek(s) !== '}') {
        const d = _parseDeclaration(s);
        if (d) declarations.push(d);
    }
    _expect(s, '}');
    // Optional "Dataset <name>;" trailer
    let name = null;
    if (_peek(s) && _peek(s) !== ';') name = _eat(s);
    if (_peek(s) === ';') _eat(s);
    return { name, declarations };
}

function _parseDeclaration(s) {
    const head = _peek(s);
    if (!head) return null;
    if (head === 'Grid') return _parseGrid(s);
    if (head === 'Structure') return _parseStructure(s);
    if (head === 'Sequence' || head === 'List') return _skipContainer(s);
    if (BASE_TYPE_RX.test(head)) return _parsePrimitive(s);

    // Unknown — skip to end of this statement so we don't deadlock. Useful
    // for forward-compat (DAP4 adds new primitive types the DAP2 set misses).
    while (_peek(s) && _peek(s) !== ';' && _peek(s) !== '}') _eat(s);
    if (_peek(s) === ';') _eat(s);
    return null;
}

function _parsePrimitive(s) {
    const type = _eat(s);
    const name = _eat(s);
    const dims = [];
    while (_peek(s) === '[') {
        _eat(s); // [
        const first = _eat(s);
        if (_peek(s) === '=') {
            _eat(s); // =
            const size = parseInt(_eat(s), 10);
            dims.push({ name: first, size: Number.isFinite(size) ? size : 0 });
        } else {
            // Anonymous dim — just a size integer
            const size = parseInt(first, 10);
            dims.push({ name: null, size: Number.isFinite(size) ? size : 0 });
        }
        _expect(s, ']');
    }
    if (_peek(s) === ';') _eat(s);
    return { kind: 'primitive', type, name, dims };
}

function _parseGrid(s) {
    _eat(s); // Grid
    _expect(s, '{');
    let array = null;
    const maps = [];
    let section = null; // 'array' | 'maps' | null
    while (_peek(s) && _peek(s) !== '}') {
        const tok = _peek(s);
        if (/^(ARRAY|Array)$/.test(tok)) {
            _eat(s);
            _expect(s, ':');
            section = 'array';
            continue;
        }
        if (/^(MAPS|Maps)$/.test(tok)) {
            _eat(s);
            _expect(s, ':');
            section = 'maps';
            continue;
        }
        const d = _parseDeclaration(s);
        if (!d) continue;
        if (section === 'array' || (!section && !array)) array = d;
        else maps.push(d);
    }
    _expect(s, '}');
    const name = _eat(s);
    if (_peek(s) === ';') _eat(s);
    return { kind: 'grid', name, array, maps };
}

function _parseStructure(s) {
    _eat(s); // Structure
    _expect(s, '{');
    const members = [];
    while (_peek(s) && _peek(s) !== '}') {
        const d = _parseDeclaration(s);
        if (d) members.push(d);
    }
    _expect(s, '}');
    const name = _eat(s);
    if (_peek(s) === ';') _eat(s);
    return { kind: 'structure', name, members };
}

function _skipContainer(s) {
    _eat(s); // Sequence or List
    // Walk to the matching closing brace
    let depth = 0;
    let opened = false;
    while (_peek(s)) {
        const t = _eat(s);
        if (t === '{') {
            depth++;
            opened = true;
        } else if (t === '}') {
            depth--;
            if (opened && depth === 0) break;
        }
    }
    if (_peek(s)) _eat(s); // trailing name
    if (_peek(s) === ';') _eat(s);
    return null;
}

// ─────────────────────────────────────────────────────────────────────────
// Convenience: axis classification + main-variable picking
// ─────────────────────────────────────────────────────────────────────────

/** Case-insensitive axis-name patterns shared with DASParser._axisClassify. */
const AXIS_NAMES = {
    lat: /^(lat|latitude|y)$/i,
    lon: /^(lon|longitude|x)$/i,
    time: /^(time|t)$/i,
    depth: /^(depth|altitude|z|lev|level|pressure|plev)$/i,
};

/**
 * Classify a variable name as a coordinate axis or null. Kept here so the
 * adapter can introspect DDS flatten() output without round-tripping DAS.
 */
export function classifyAxis(name) {
    if (!name) return null;
    if (AXIS_NAMES.lat.test(name)) return 'lat';
    if (AXIS_NAMES.lon.test(name)) return 'lon';
    if (AXIS_NAMES.time.test(name)) return 'time';
    if (AXIS_NAMES.depth.test(name)) return 'depth';
    return null;
}

/**
 * From a flattened DDS, separate coordinate-axis vars from data vars. A var
 * is considered a coord when its name matches AXIS_NAMES and it has one dim
 * whose name equals its own (`lat[lat = 73]`). Everything else is data.
 *
 * @param {Array<Object>} flat
 * @returns {{data: Array<Object>, coords: Record<string, Object>}}
 */
export function splitCoordsAndData(flat) {
    const coords = {};
    const data = [];
    for (const v of flat) {
        const axis = classifyAxis(v.name);
        const selfDim = v.dims.length === 1 && v.dims[0].name === v.name;
        if (axis && selfDim) {
            coords[axis] = v;
        } else {
            data.push(v);
        }
    }
    return { data, coords };
}

export default { parseDDS, flattenDDS, classifyAxis, splitCoordsAndData, DDSParseError };
