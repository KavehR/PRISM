/**
 * NetCDF3Reader.js - A NetCDF-3 file (classic CDF-1, 64-bit offset CDF-2,
 * 64-bit data CDF-5) read from a File or Blob: its header once (dimensions,
 * variables, attributes), then any window of a variable at any step, reading
 * only the bytes the window covers (Blob.slice), so a file of any size opens.
 * Values come back as stored, in the window's C order; CF unpacking is the
 * caller's (cf.cfUnpack). Format: NetCDF Users Guide, "File Format
 * Specifications".
 *
 * @license MIT
 */

const VERSIONS = { 1: 'classic', 2: '64-bit offset', 5: '64-bit data' };
const TAG = { dimension: 10, variable: 11, attribute: 12 };
const HEADER_READ = 64 * 1024; // the first header read; grown until the header fits
const READ_GAP = 64 * 1024; // spans of a window closer than this are read together
const READ_MAX = 16 * 1024 * 1024; // bytes per read, at most (unless one span is larger)

/** nc_type: name, bytes, value at an offset (big-endian) */
const TYPES = {
    1: { name: 'byte', size: 1, get: (dv, o) => dv.getInt8(o) },
    2: { name: 'char', size: 1, get: (dv, o) => dv.getUint8(o) },
    3: { name: 'short', size: 2, get: (dv, o) => dv.getInt16(o) },
    4: { name: 'int', size: 4, get: (dv, o) => dv.getInt32(o) },
    5: { name: 'float', size: 4, get: (dv, o) => dv.getFloat32(o) },
    6: { name: 'double', size: 8, get: (dv, o) => dv.getFloat64(o) },
    7: { name: 'ubyte', size: 1, get: (dv, o) => dv.getUint8(o) },
    8: { name: 'ushort', size: 2, get: (dv, o) => dv.getUint16(o) },
    9: { name: 'uint', size: 4, get: (dv, o) => dv.getUint32(o) },
    10: { name: 'int64', size: 8, get: (dv, o) => Number(dv.getBigInt64(o)) },
    11: { name: 'uint64', size: 8, get: (dv, o) => Number(dv.getBigUint64(o)) },
};

/** The unsigned type a byte, short or int with `_Unsigned = "true"` holds */
const UNSIGNED = { 1: 7, 3: 8, 4: 9 };

/** The netCDF library's fill value per type: what cells never written hold */
const DEFAULT_FILL = {
    byte: -127,
    char: 0,
    short: -32767,
    int: -2147483647,
    float: 9.969209968386869e36,
    double: 9.969209968386869e36,
    ubyte: 255,
    ushort: 65535,
    uint: 4294967295,
    int64: -9223372036854775806,
    uint64: 18446744073709551614,
};

/**
 * The fill value of a type: what a variable without _FillValue holds where
 * nothing was written. None for bytes and chars (the netCDF library's own
 * readers do not mask them either).
 * @param {string} type
 * @returns {number|null}
 */
export function defaultFill(type) {
    return type === 'byte' || type === 'ubyte' || type === 'char' ? null : (DEFAULT_FILL[type] ?? null);
}

/**
 * A window of a variable with its defaults filled in, per dimension: the
 * first index, the number of values, the index step; by default the whole
 * variable (count: the rest at that step).
 * @param {{name: string, dims: string[], shape: number[]}} v
 * @param {{start?: number[], count?: number[], step?: number[]}} [window]
 * @returns {{start: number[], count: number[], step: number[]}}
 * @throws {RangeError} When the window reaches outside the variable
 */
export function fullWindow(v, window = {}) {
    const { shape } = v;
    const start = window.start ?? shape.map(() => 0);
    const step = window.step ?? shape.map(() => 1);
    const count = window.count ?? shape.map((s, i) => Math.max(0, Math.ceil((s - start[i]) / step[i])));
    for (let i = 0; i < shape.length; i++) {
        const ok =
            Number.isInteger(start[i]) &&
            Number.isInteger(count[i]) &&
            Number.isInteger(step[i]) &&
            start[i] >= 0 &&
            count[i] >= 0 &&
            step[i] >= 1 &&
            (count[i] === 0 || start[i] + (count[i] - 1) * step[i] < shape[i]);
        if (!ok) throw new RangeError(`Window outside ${v.name} along ${v.dims[i]}`);
    }
    return { start, count, step };
}

const pad4 = (n) => (n + 3) & ~3;

/** Thrown when the header runs past the bytes read so far */
const SHORT = new Error('NetCDF header cut short');

/** Reads a header's fields in order */
class Cursor {
    constructor(dv, version) {
        this.dv = dv;
        this.pos = 0;
        this.cdf5 = version === 5;
        this.offset64 = version !== 1;
    }

    need(n) {
        if (this.pos + n > this.dv.byteLength) throw SHORT;
    }

    int() {
        this.need(4);
        const v = this.dv.getInt32(this.pos);
        this.pos += 4;
        return v;
    }

    uint32() {
        this.need(4);
        const v = this.dv.getUint32(this.pos);
        this.pos += 4;
        return v;
    }

    uint64() {
        this.need(8);
        const v = this.dv.getBigUint64(this.pos);
        this.pos += 8;
        return v;
    }

    /** A count or length: 32 bits, 64 in CDF-5 */
    nonNeg() {
        return this.cdf5 ? Number(this.uint64()) : this.uint32();
    }

    /** A data offset: 32 bits in CDF-1, else 64 */
    offset() {
        return this.offset64 ? Number(this.uint64()) : this.uint32();
    }

    name() {
        const n = this.nonNeg();
        this.need(pad4(n));
        const text = new TextDecoder().decode(new Uint8Array(this.dv.buffer, this.dv.byteOffset + this.pos, n));
        this.pos += pad4(n);
        return text;
    }

    /** An attribute's values: text for chars, a number for one value, else an array */
    values(code, n) {
        const type = TYPES[code];
        if (!type) throw new Error(`NetCDF header: unknown type ${code}`);
        const bytes = pad4(n * type.size);
        this.need(bytes);
        let out;
        if (code === 2) {
            const raw = new Uint8Array(this.dv.buffer, this.dv.byteOffset + this.pos, n);
            out = new TextDecoder().decode(raw).replace(/\0+$/, '');
        } else {
            const list = [];
            for (let i = 0; i < n; i++) list.push(type.get(this.dv, this.pos + i * type.size));
            out = n === 1 ? list[0] : list;
        }
        this.pos += bytes;
        return out;
    }

    /** A tagged list, or none (ABSENT) */
    list(tag, item) {
        const t = this.int();
        const n = this.nonNeg();
        if (t === 0 && n === 0) return [];
        if (t !== tag) throw new Error(`NetCDF header: tag ${t} where ${tag} was expected`);
        const out = [];
        for (let i = 0; i < n; i++) out.push(item());
        return out;
    }

    attributes() {
        const out = {};
        for (const [name, value] of this.list(TAG.attribute, () => {
            const name = this.name();
            const code = this.int();
            return [name, this.values(code, this.nonNeg())];
        })) {
            out[name] = value;
        }
        return out;
    }
}

/** The header's fields; numrecs null when the file says STREAMING */
function parseHeader(dv) {
    if (dv.byteLength < 4) throw SHORT;
    const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2));
    const version = dv.getUint8(3);
    if (magic !== 'CDF' || !VERSIONS[version]) throw new Error('Not a NetCDF-3 file');
    const c = new Cursor(dv, version);
    c.pos = 4;
    let numrecs;
    if (c.cdf5) {
        const n = c.uint64();
        numrecs = n === 0xffffffffffffffffn ? null : Number(n);
    } else {
        const n = c.uint32();
        numrecs = n === 0xffffffff ? null : n;
    }
    const dims = c.list(TAG.dimension, () => ({ name: c.name(), size: c.nonNeg() }));
    const attributes = c.attributes();
    const vars = c.list(TAG.variable, () => {
        const name = c.name();
        const rank = c.nonNeg();
        const dimIds = [];
        for (let i = 0; i < rank; i++) dimIds.push(c.nonNeg());
        const attrs = c.attributes();
        const code = c.int();
        if (!TYPES[code]) throw new Error(`NetCDF header: variable ${name} has unknown type ${code}`);
        c.nonNeg(); // vsize: redundant (and wrong past 4 GiB); sizes come from the shape
        return { name, dimIds, attributes: attrs, code, begin: c.offset() };
    });
    return { version, numrecs, dims, attributes, vars };
}

/** A header from the file's start, read in growing slices until it fits */
async function readHeader(blob) {
    let size = Math.min(blob.size, HEADER_READ);
    for (;;) {
        const dv = new DataView(await blob.slice(0, size).arrayBuffer());
        try {
            return parseHeader(dv);
        } catch (err) {
            if (err !== SHORT) throw err;
            if (size >= blob.size) throw new Error('Not a NetCDF-3 file: its header is cut short');
            size = Math.min(blob.size, size * 4);
        }
    }
}

export class NetCDF3Reader {
    /**
     * Read a NetCDF-3 file's header.
     * @param {Blob} blob - A File or Blob
     * @returns {Promise<NetCDF3Reader>}
     */
    static async open(blob) {
        return new NetCDF3Reader(blob, await readHeader(blob));
    }

    constructor(blob, header) {
        this.blob = blob;
        this.format = VERSIONS[header.version];
        this.attributes = header.attributes;
        const recordDim = header.dims.findIndex((d) => d.size === 0);

        // Record variables (first dimension the unlimited one) lie interleaved, a record after another
        const vars = header.vars.map((v) => {
            const code = /^true$/i.test(v.attributes._Unsigned ?? '') ? (UNSIGNED[v.code] ?? v.code) : v.code;
            const record = v.dimIds.length > 0 && v.dimIds[0] === recordDim;
            if (v.dimIds.some((id, i) => !header.dims[id] || (id === recordDim && i > 0))) {
                throw new Error(`NetCDF header: variable ${v.name} has a bad shape`);
            }
            const inner = v.dimIds.slice(record ? 1 : 0).map((id) => header.dims[id].size);
            const slab = inner.reduce((a, b) => a * b, 1) * TYPES[code].size;
            return { ...v, code, record, slab };
        });
        const records = vars.filter((v) => v.record);
        // One record variable: its records are not padded (the format's one exception)
        this._recordBytes = records.length === 1 ? records[0].slab : records.reduce((a, v) => a + pad4(v.slab), 0);
        let numrecs = header.numrecs;
        if (numrecs === null) {
            const first = Math.min(...records.map((v) => v.begin));
            numrecs = records.length && this._recordBytes ? Math.floor((blob.size - first) / this._recordBytes) : 0;
        }
        this.numRecords = recordDim >= 0 ? numrecs : 0;

        /** @type {{name: string, size: number, unlimited: boolean}[]} */
        this.dimensions = header.dims.map((d, i) => ({
            name: d.name,
            size: i === recordDim ? this.numRecords : d.size,
            unlimited: i === recordDim,
        }));
        this.recordDimension = recordDim >= 0 ? header.dims[recordDim].name : null;

        this._vars = new Map();
        /** @type {{name: string, type: string, dims: string[], shape: number[], attributes: Object}[]} */
        this.variables = vars.map((v) => {
            const shape = v.dimIds.map((id) => this.dimensions[id].size);
            const size = TYPES[v.code].size;
            // Bytes from one index to the next, per dimension
            const strides = shape.map((_, i) => shape.slice(i + 1).reduce((a, b) => a * b, size));
            if (v.record) strides[0] = this._recordBytes;
            this._vars.set(v.name, { code: v.code, begin: v.begin, shape, strides });
            return {
                name: v.name,
                type: TYPES[v.code].name,
                dims: v.dimIds.map((id) => header.dims[id].name),
                shape,
                attributes: v.attributes,
            };
        });
    }

    /** @returns {Object|null} The variable of that name */
    variable(name) {
        return this.variables.find((v) => v.name === name) || null;
    }

    /**
     * Values of a window of a variable, as stored (no CF unpacking), in the
     * window's C order.
     * @param {string} name
     * @param {{start?: number[], count?: number[], step?: number[]}} [window] - Per dimension: first
     *   index, number of values, index step; by default the whole variable (count: the rest at that step)
     * @param {Float32ArrayConstructor|Float64ArrayConstructor} [Out=Float32Array]
     * @returns {Promise<Float32Array|Float64Array>}
     */
    async read(name, window = {}, Out = Float32Array) {
        const v = this._vars.get(name);
        if (!v) throw new Error(`No variable "${name}"`);
        const { shape, strides, begin } = v;
        const { size, get } = TYPES[v.code];
        const n = shape.length;
        const { start, count, step } = fullWindow(this.variable(name), window);
        const out = new Out(count.reduce((a, b) => a * b, 1));
        if (!out.length) return out;
        if (n === 0) {
            const dv = new DataView(await this.blob.slice(begin, begin + size).arrayBuffer());
            out[0] = get(dv, 0);
            return out;
        }

        // A span per row of the window (its values along the last dimension), read in groups
        // of nearby spans; values lying far apart (a record variable of one dimension: a
        // record each) are spans of their own
        const last = n - 1;
        const stepBytes = step[last] * strides[last];
        const apart = stepBytes - size > READ_GAP;
        const outer = apart ? n : last; // the dimensions walked row by row
        const rowValues = apart ? 1 : count[last];
        const spanBytes = (rowValues - 1) * stepBytes + size;
        let pos = 0;
        let group = [];
        let groupStart = 0;
        let groupEnd = 0;
        const flush = async () => {
            const dv = new DataView(await this.blob.slice(groupStart, groupEnd).arrayBuffer());
            for (const offset of group) {
                for (let k = 0, o = offset - groupStart; k < rowValues; k++, o += stepBytes) out[pos++] = get(dv, o);
            }
            group = [];
        };
        const index = new Array(outer).fill(0); // the row's index along each outer dimension
        for (;;) {
            let offset = begin + (apart ? 0 : start[last] * strides[last]);
            for (let i = 0; i < outer; i++) offset += (start[i] + index[i] * step[i]) * strides[i];
            if (group.length && (offset - groupEnd > READ_GAP || offset + spanBytes - groupStart > READ_MAX)) {
                await flush();
            }
            if (!group.length) groupStart = offset;
            group.push(offset);
            groupEnd = offset + spanBytes;
            // Next row: the odometer over the outer dimensions
            let i = outer - 1;
            while (i >= 0 && ++index[i] === count[i]) index[i--] = 0;
            if (i < 0) break;
        }
        await flush();
        return out;
    }
}

export default NetCDF3Reader;
