/**
 * ZarrReader.js - A Zarr store (format 2 or 3) read in the browser: from a
 * folder or zip picked in Import Data (localZarrStore) or over HTTP (httpZarrStore:
 * a data home's, a server's). Its arrays are NetCDF3Reader's variables
 * (`format`, `dimensions`, `variables`, `attributes`, `variable(name)`,
 * `read(name, window, Out)`), their dimensions named by xarray's
 * `_ARRAY_DIMENSIONS` (format 2) or `dimension_names` (format 3). A window is
 * read chunk by chunk: only the chunks it touches are fetched and decoded,
 * the last ones kept for the next read; a chunk the store lacks holds the
 * array's fill value. Read: format 2 compressors none, Blosc (blosc.js),
 * zlib, gzip, LZ4, Zstd (zarr-python 3's default); format 3 codecs bytes,
 * blosc, gzip, zstd, crc32c; either endianness. Others (sharding, filters,
 * other compressors) are named in an error when their array is read.
 *
 * @license MIT
 */
import { bloscDecode, lz4Block, zstdDecode } from './blosc.js';

// numpy kind and size → the reader's type name and array
const DTYPES = Object.freeze({
    f4: ['float', Float32Array],
    f8: ['double', Float64Array],
    i1: ['byte', Int8Array],
    u1: ['ubyte', Uint8Array],
    i2: ['short', Int16Array],
    u2: ['ushort', Uint16Array],
    i4: ['int', Int32Array],
    u4: ['uint', Uint32Array],
    i8: ['int64', BigInt64Array],
    u8: ['uint64', BigUint64Array],
    b1: ['bool', Uint8Array],
});
const V3_TYPES = Object.freeze({
    float32: 'f4',
    float64: 'f8',
    int8: 'i1',
    uint8: 'u1',
    int16: 'i2',
    uint16: 'u2',
    int32: 'i4',
    uint32: 'u4',
    int64: 'i8',
    uint64: 'u8',
    bool: 'b1',
});
const CACHE_BYTES = 192 * 1024 * 1024; // decoded chunks kept for the next reads

/**
 * A folder picked in Import Data as a store.
 * @param {Map<string, File>} files - Paths (with `/`) → files, as the folder picker gives them (or a
 *   zip's entries: zipEntries.js)
 * @param {string} [root] - The store's folder among them ('' : the map is the store)
 */
export function localZarrStore(files, root = '') {
    const prefix = root ? `${root.replace(/\/+$/, '')}/` : '';
    return {
        async get(key) {
            const file = files.get(prefix + key);
            return file ? new Uint8Array(await file.arrayBuffer()) : null;
        },
        keys() {
            return [...files.keys()].filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length));
        },
    };
}

/**
 * A store over HTTP (its keys under `base`); it cannot list itself, so
 * format 2 stores need their consolidated metadata (.zmetadata), format 3
 * ones theirs (in zarr.json).
 * @param {string} base - The store's address
 */
export function httpZarrStore(base) {
    const root = base.replace(/\/+$/, '');
    return {
        async get(key, signal) {
            const res = await fetch(`${root}/${key}`, { signal });
            if (res.status === 404 || res.status === 403) return null;
            if (!res.ok) throw new Error(`Zarr: ${key}: HTTP ${res.status}`);
            return new Uint8Array(await res.arrayBuffer());
        },
    };
}

export class ZarrReader {
    /**
     * Read a store's metadata.
     * @param {{get: Function, keys?: Function}} store
     * @param {{format?: 2|3}} [options] - Its format when known: the other's metadata not asked for
     *   (over HTTP each missing file is a failed request in the console)
     * @returns {Promise<ZarrReader>}
     */
    static async open(store, { format } = {}) {
        const v3 = format === 2 ? null : await getJson(store, 'zarr.json');
        if (v3?.zarr_format === 3)
            return new ZarrReader(store, 'zarr3', v3.attributes || {}, await v3Arrays(store, v3));
        const consolidated = format === 3 ? null : await getJson(store, '.zmetadata');
        if (consolidated?.metadata) {
            const md = consolidated.metadata;
            return new ZarrReader(store, 'zarr2', md['.zattrs'] || {}, v2Arrays(md));
        }
        if (store.keys) {
            const md = {};
            for (const key of store.keys()) {
                if (/(^|\/)\.z(array|attrs|group)$/.test(key)) md[key] = await getJson(store, key);
            }
            if (Object.keys(md).some((k) => k.endsWith('.zarray'))) {
                return new ZarrReader(store, 'zarr2', md['.zattrs'] || {}, v2Arrays(md));
            }
        }
        throw new Error(
            store.keys
                ? 'Not a Zarr store (no zarr.json, .zmetadata or .zarray)'
                : 'Zarr over HTTP: no consolidated metadata'
        );
    }

    constructor(store, format, attributes, arrays) {
        this.store = store;
        this.format = format;
        this.attributes = attributes;
        this._arrays = new Map(arrays.map((a) => [a.name, a]));
        this._cache = new Map(); // `${name}|${chunk key}` → decoded values, oldest first
        this._cached = 0;

        const sizes = new Map();
        for (const a of arrays) a.dims.forEach((d, i) => sizes.has(d) || sizes.set(d, a.shape[i]));
        /** @type {{name: string, size: number, unlimited: boolean}[]} */
        this.dimensions = [...sizes].map(([name, size]) => ({ name, size, unlimited: false }));
        /** @type {{name: string, type: string, dims: string[], shape: number[], chunks: number[], attributes: Object}[]} */
        this.variables = arrays.map((a) => ({
            name: a.name,
            type: a.type,
            dims: a.dims,
            shape: a.shape,
            chunks: a.chunks,
            attributes: a.attributes,
        }));
    }

    /** @returns {Object|null} The variable of that name */
    variable(name) {
        return this.variables.find((v) => v.name === name) || null;
    }

    /**
     * Values of a window of a variable, as stored (no CF unpacking), in the
     * window's C order; only the chunks the window touches are read.
     * @param {string} name
     * @param {{start?: number[], count?: number[], step?: number[]}} [window] - Per dimension: first
     *   index, number of values, index step; by default the whole variable (count: the rest at that step)
     * @param {Float32ArrayConstructor|Float64ArrayConstructor} [Out=Float32Array]
     * @param {AbortSignal} [signal]
     * @returns {Promise<Float32Array|Float64Array>}
     */
    async read(name, window = {}, Out = Float32Array, signal) {
        const a = this._arrays.get(name);
        if (!a) throw new Error(`No variable "${name}"`);
        if (!a.Values) throw new Error(`Zarr: ${name}: values of type ${a.type} not read`);
        const nd = a.shape.length;
        const step = a.shape.map((_, d) => window.step?.[d] ?? 1);
        const start = a.shape.map((_, d) => window.start?.[d] ?? 0);
        const count = a.shape.map((n, d) => window.count?.[d] ?? Math.max(0, Math.ceil((n - start[d]) / step[d])));
        for (let d = 0; d < nd; d++) {
            const last = start[d] + (count[d] - 1) * step[d];
            if (start[d] < 0 || count[d] < 0 || step[d] < 1 || (count[d] > 0 && last >= a.shape[d])) {
                throw new Error(`Zarr: ${name}: window outside the array`);
            }
        }
        const out = new Out(count.reduce((p, c) => p * c, 1));
        if (!out.length) return out;

        // Per dimension, the chunks the window touches and, in each, its positions
        const touched = a.shape.map((_, d) => {
            const byChunk = new Map(); // chunk index → [[window index, index in the chunk], …]
            for (let w = 0; w < count[d]; w++) {
                const i = start[d] + w * step[d];
                const c = Math.floor(i / a.chunks[d]);
                if (!byChunk.has(c)) byChunk.set(c, []);
                byChunk.get(c).push([w, i - c * a.chunks[d]]);
            }
            return [...byChunk];
        });
        const outStrides = count.map((_, d) => count.slice(d + 1).reduce((p, c) => p * c, 1));
        const chunkStrides = a.chunks.map((_, d) => a.chunks.slice(d + 1).reduce((p, c) => p * c, 1));

        // Every combination of touched chunks, one after the other
        const pick = new Array(nd).fill(0);
        for (;;) {
            const indices = pick.map((p, d) => touched[d][p][0]);
            const values = await this._chunk(a, indices, signal);
            copyInto(
                out,
                values,
                a.fill,
                pick.map((p, d) => touched[d][p][1]),
                outStrides,
                chunkStrides
            );
            let d = nd - 1;
            while (d >= 0 && ++pick[d] === touched[d].length) pick[d--] = 0;
            if (d < 0) break;
        }
        return out;
    }

    /** A chunk's values decoded (kept a while), null when the store lacks it (the fill value) */
    async _chunk(a, indices, signal) {
        const key = a.chunkKey(indices);
        const id = `${a.name}|${key}`;
        if (this._cache.has(id)) {
            const kept = this._cache.get(id);
            this._cache.delete(id);
            this._cache.set(id, kept);
            return kept;
        }
        const raw = await this.store.get(a.path ? `${a.path}/${key}` : key, signal);
        let values = null;
        try {
            values = raw ? a.decode(await a.decompress(raw)) : null;
        } catch (err) {
            throw new Error(err.message.startsWith('Zarr:') ? err.message : `Zarr: ${a.name}: ${err.message}`);
        }
        const bytes = values?.byteLength ?? 0;
        this._cache.set(id, values);
        this._cached += bytes;
        for (const [old, v] of this._cache) {
            if (this._cached <= CACHE_BYTES || old === id) break;
            this._cache.delete(old);
            this._cached -= v?.byteLength ?? 0;
        }
        return values;
    }
}

/** A chunk's share of a window copied into it (the fill value where the chunk is missing) */
function copyInto(out, values, fill, positions, outStrides, chunkStrides) {
    const nd = positions.length;
    const filler = fill;
    const big = values && typeof values[0] === 'bigint';
    const walk = (d, o, c) => {
        for (const [w, i] of positions[d]) {
            const oo = o + w * outStrides[d];
            const cc = c + i * chunkStrides[d];
            if (d < nd - 1) walk(d + 1, oo, cc);
            else out[oo] = values ? (big ? Number(values[cc]) : values[cc]) : filler;
        }
    };
    if (nd === 0) out[0] = values ? (big ? Number(values[0]) : values[0]) : filler;
    else walk(0, 0, 0);
}

/** Format 2 arrays of a store's (consolidated) metadata */
function v2Arrays(md) {
    return Object.keys(md)
        .filter((k) => k.endsWith('.zarray'))
        .map((k) => {
            const path = k === '.zarray' ? '' : k.slice(0, -'/.zarray'.length);
            const meta = md[k];
            const attrs = { ...(md[path ? `${path}/.zattrs` : '.zattrs'] || {}) };
            const dims = attrs._ARRAY_DIMENSIONS || meta.shape.map((_, i) => `${path || 'dim'}_${i}`);
            delete attrs._ARRAY_DIMENSIONS;
            // What it cannot read yet: said when the array is read (the others still are)
            const problem =
                meta.order && meta.order !== 'C'
                    ? `order ${meta.order} not read yet`
                    : meta.filters?.length
                      ? `filters ${meta.filters.map((f) => f.id)} not read yet`
                      : null;
            const { kind, little } = numpyType(meta.dtype);
            const sep = meta.dimension_separator || '.';
            return arrayOf({
                name: path || 'array',
                path,
                shape: meta.shape,
                chunks: meta.chunks,
                kind,
                little,
                fill: fillValue(meta.fill_value),
                dims,
                attrs,
                chunkKey: (idx) => (idx.length ? idx.join(sep) : '0'),
                decompress: problem ? unreadable(problem) : v2Compressor(meta.compressor),
            });
        });
}

/** Format 3 arrays: the root's consolidated metadata, else (a local folder) each node's zarr.json */
async function v3Arrays(store, root) {
    // A store holding one array: the array at its root
    let nodes = root.node_type === 'array' ? { '': root } : root.consolidated_metadata?.metadata;
    if (!nodes) {
        if (!store.keys) throw new Error('Zarr over HTTP: no consolidated metadata');
        nodes = {};
        for (const key of store.keys()) {
            if (key.endsWith('/zarr.json')) nodes[key.slice(0, -'/zarr.json'.length)] = await getJson(store, key);
        }
    }
    return Object.entries(nodes)
        .filter(([, meta]) => meta?.node_type === 'array')
        .map(([path, meta]) => {
            const kind = V3_TYPES[meta.data_type];
            const encoding = meta.chunk_key_encoding || { name: 'default' };
            const sep = encoding.configuration?.separator ?? (encoding.name === 'v2' ? '.' : '/');
            const { decompress, little } = v3Codecs(meta.codecs || []);
            // A grid other than regular chunks: listed, its values not read
            const chunks = meta.chunk_grid?.configuration?.chunk_shape ?? meta.shape;
            const grid = meta.chunk_grid?.configuration?.chunk_shape ? null : `chunk grid ${meta.chunk_grid?.name}`;
            return arrayOf({
                name: path || 'array',
                path,
                shape: meta.shape,
                chunks,
                kind,
                little,
                fill: fillValue(meta.fill_value),
                dims: meta.dimension_names?.every(Boolean)
                    ? meta.dimension_names
                    : meta.shape.map((_, i) => `${path}_${i}`),
                attrs: { ...(meta.attributes || {}) },
                chunkKey: (idx) =>
                    encoding.name === 'v2' ? (idx.length ? idx.join(sep) : '0') : ['c', ...idx].join(sep),
                decompress: grid ? unreadable(`${grid} not read yet`) : decompress,
            });
        });
}

/** The decoder of an array the reader cannot read: reading it says why */
function unreadable(problem) {
    return async () => {
        throw new Error(problem);
    };
}

/** An array's description, its values' type and decoder */
function arrayOf({ name, path, shape, chunks, kind, little, fill, dims, attrs, chunkKey, decompress }) {
    const [type, Values] = DTYPES[kind] || ['unknown', null];
    // A missing value is written as the fill value (none: NaN for floats)
    if (Number.isFinite(fill) && attrs._FillValue === undefined) attrs._FillValue = fill;
    const size = Values?.BYTES_PER_ELEMENT ?? 1;
    const length = chunks.reduce((p, c) => p * c, 1);
    return {
        name,
        path,
        type,
        Values,
        shape,
        chunks,
        dims,
        attributes: attrs,
        fill: typeof fill === 'number' ? fill : kind?.startsWith('f') ? NaN : 0,
        chunkKey,
        decompress,
        decode(bytes) {
            if (bytes.byteLength < length * size) throw new Error(`Zarr: ${name}: chunk shorter than its shape`);
            if (little && bytes.byteOffset % size === 0) return new Values(bytes.buffer, bytes.byteOffset, length);
            const copy = new Uint8Array(bytes.subarray(0, length * size));
            if (!little && size > 1) for (let i = 0; i < copy.length; i += size) copy.subarray(i, i + size).reverse();
            return new Values(copy.buffer, 0, length);
        },
    };
}

/** "<f4" → {kind: 'f4', little: true} */
function numpyType(dtype) {
    const m = typeof dtype === 'string' && dtype.match(/^([<>|=])([a-z])(\d+)$/);
    if (!m) return { kind: String(dtype), little: true };
    return { kind: `${m[2]}${m[3]}`, little: m[1] !== '>' };
}

/** A fill value as written: a number, "NaN", "Infinity", "-Infinity", null */
function fillValue(value) {
    if (typeof value === 'number') return value;
    if (value === 'NaN') return NaN;
    if (value === 'Infinity') return Infinity;
    if (value === '-Infinity') return -Infinity;
    if (typeof value === 'boolean') return Number(value);
    return null;
}

/** A format 2 compressor's decoder */
function v2Compressor(compressor) {
    if (!compressor) return async (raw) => raw;
    switch (compressor.id) {
        case 'blosc':
            return bloscDecode;
        case 'zlib':
            return (raw) => inflate(raw, 'deflate');
        case 'gzip':
            return (raw) => inflate(raw, 'gzip');
        case 'zstd':
            return zstdDecode;
        case 'lz4':
            // numcodecs' LZ4: the decoded length, then the block
            return async (raw) => {
                const length = new DataView(raw.buffer, raw.byteOffset, 4).getUint32(0, true);
                const out = new Uint8Array(length);
                lz4Block(raw.subarray(4), out);
                return out;
            };
        default:
            return unreadable(`compressor ${compressor.id} not read yet`);
    }
}

/** A format 3 codec chain's decoder (bytes → bytes codecs undone in reverse) and the bytes' endianness */
function v3Codecs(codecs) {
    let little = true;
    const steps = [];
    let problem = null;
    for (const codec of codecs) {
        const config = codec.configuration || {};
        switch (codec.name) {
            case 'bytes':
                little = (config.endian ?? 'little') === 'little';
                break;
            case 'blosc':
                steps.push(bloscDecode);
                break;
            case 'gzip':
                steps.push((raw) => inflate(raw, 'gzip'));
                break;
            case 'zstd':
                steps.push(zstdDecode);
                break;
            case 'crc32c':
                steps.push(async (raw) => raw.subarray(0, raw.length - 4));
                break;
            default:
                problem ??= `codec ${codec.name} not read yet`;
        }
    }
    const undo = steps.reverse();
    if (problem) return { little, decompress: unreadable(problem) };
    return {
        little,
        decompress: async (raw) => {
            let bytes = raw;
            for (const step of undo) bytes = await step(bytes);
            return bytes;
        },
    };
}

async function inflate(raw, format) {
    const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream(format));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function getJson(store, key) {
    const bytes = await store.get(key);
    if (!bytes) return null;
    try {
        return JSON.parse(new TextDecoder().decode(bytes));
    } catch {
        throw new Error(`Zarr: ${key} is not JSON`);
    }
}
