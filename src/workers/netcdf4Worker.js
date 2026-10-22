/**
 * netcdf4Worker.js - NetCDF-4 files (HDF5 underneath) read off the main
 * thread by h5wasm 0.10.3 (HDF5 2.0, libs/h5wasm): a file is mounted
 * read-only (WORKERFS reads its bytes in slices, so a file of any size
 * opens), described as netCDF sees it, and its variables read by windows at
 * steps (HDF5 hyperslabs: only the chunks holding the chosen values are
 * read). Codecs HDF5 lacks come from h5wasm-plugins 0.3.0
 * (libs/h5wasm/plugins), each fetched the first time a variable needs it.
 * NetCDF4Reader.js speaks to it; requests run one at a time.
 *
 *   {id, op: 'open', key, blob}  → {id, result: {format, attributes, dimensions, variables, bytes}}
 *   {id, op: 'read', key, blob, path, start, count, step, out, unsigned}
 *                                → {id, result: {values, bytes}} (values transferred)
 *   a failure                    → {id, error}
 *
 * A read names its file again (key and blob): a worker started anew opens it.
 *
 * @license MIT
 */
import h5wasm from '../../libs/h5wasm/hdf5_hl.js';

const PLUGIN_URL = new URL('../../libs/h5wasm/plugins/', import.meta.url);
const PLUGIN_DIR = '/plugins';

/** HDF5's own filters: deflate, shuffle, fletcher32, szip, nbit, scale-offset */
const BUILT_IN = new Set([1, 2, 3, 4, 5, 6]);
/** Filter id → the h5wasm-plugins library decoding it */
const PLUGINS = {
    307: 'bz2',
    32000: 'lzf',
    32001: 'blosc',
    32004: 'lz4',
    32008: 'bshuf',
    32013: 'zfp',
    32015: 'zstd',
    32019: 'jpeg',
    32022: 'bitgroom',
    32023: 'bitround',
    32026: 'blosc2',
};

/** Attributes the netCDF library keeps to itself (dimension bookkeeping, provenance) */
const HIDDEN = new Set([
    'CLASS',
    'NAME',
    'REFERENCE_LIST',
    'DIMENSION_LIST',
    '_Netcdf4Dimid',
    '_Netcdf4Coordinates',
    '_NCProperties',
    '_nc3_strict',
    '_IsNetcdf4',
    '_SuperblockVersion',
]);
/** The NAME of a dimension scale holding no values: a dimension without a coordinate variable */
const NOT_A_VARIABLE = 'This is a netCDF dimension but not a netCDF variable.';
/** netCDF's prefix for a variable named as a dimension it is not the coordinate of */
const NON_COORD = /(^|\/)_nc4_non_coord_/;
const UNLIMITED = 2 ** 63; // a maxshape this large is H5S_UNLIMITED (2^64 − 1 as a double)
const STRING = 3; // H5T_STRING
const UNSIGNED = { byte: 'ubyte', short: 'ushort', int: 'uint' };

const ready = h5wasm.ready.then((Module) => {
    Module.activate_throwing_error_handler();
    // Codecs are looked for in one folder, filled as variables need them
    while (Module.get_plugin_search_paths().length) Module.remove_plugin_search_path(0);
    Module.FS.mkdirTree(PLUGIN_DIR);
    Module.insert_plugin_search_path(PLUGIN_DIR, 0);
    Module.FS.mkdir('/nc');
    return Module;
});
ready.catch(() => {}); // a failed start is each request's error

/** key → {file, bytes}: the files open, the bytes read from each */
const files = new Map();
const installed = new Set();

/** A netCDF name from an HDF5 path: groups kept ("forecast/wind"), netCDF's prefix dropped */
const ncName = (path) => path.replace(/^\//, '').replace(NON_COORD, '$1');

/** HDF5's own words for a failure: the innermost complaint of its error stack */
function hdf5Message(err) {
    const text = String(err?.message ?? err);
    const said = [...text.matchAll(/#\d+:.* in [\w.]+\(\): (.+)/g)].map((m) => m[1].trim());
    return said.length ? said[said.length - 1] : text;
}

/** Integer types by bytes: [unsigned, signed] */
const INTEGERS = { 1: ['ubyte', 'byte'], 2: ['ushort', 'short'], 4: ['uint', 'int'], 8: ['uint64', 'int64'] };

function typeName(m) {
    if (m.type === 0) return INTEGERS[m.size]?.[m.signed ? 1 : 0] ?? 'integer';
    if (m.type === 1) return { 4: 'float', 8: 'double' }[m.size] ?? `float${m.size * 8}`;
    if (m.type === STRING) return !m.vlen && m.size === 1 ? 'char' : 'string';
    return { 5: 'opaque', 6: 'compound', 8: 'enum', 9: 'vlen' }[m.type] ?? 'other';
}

/** An attribute as NetCDF3Reader gives one: text, a number, or a list; null when netCDF has none */
function attributeValue(attr) {
    const v = attr.value;
    if (v === null || v === undefined) return attr.metadata.type === STRING ? '' : [];
    if (typeof v === 'bigint') return Number(v);
    if (ArrayBuffer.isView(v)) {
        const list = Array.from(v, Number);
        return list.length === 1 ? list[0] : list;
    }
    if (Array.isArray(v)) {
        if (!v.every((s) => typeof s === 'string')) return null;
        return v.length === 1 ? v[0] : v;
    }
    return typeof v === 'string' || typeof v === 'number' ? v : null;
}

/** An object's attributes: `get(name)` any of them, `visible` those netCDF shows */
function attributesOf(obj) {
    const attrs = obj.attrs;
    const names = Object.keys(attrs);
    const get = (name) => (names.includes(name) ? attributeValue(attrs[name]) : undefined);
    const visible = {};
    for (const name of names) {
        if (HIDDEN.has(name)) continue;
        const value = get(name);
        if (value !== null) visible[name] = value;
    }
    return { names, get, visible };
}

/** A codec by the name its file gives it ("SZ3 compressor/decompressor…" → SZ3) and its id */
function codecName(f) {
    const name = (f.name || '').split(/[;:(]| compressor| filter/)[0].trim();
    return name ? `${name} (HDF5 filter ${f.id})` : `HDF5 filter ${f.id}`;
}

/** The file as netCDF sees it: dimensions (from the dimension scales), variables, attributes */
function describe(file) {
    // A group's datasets in creation order (netCDF's variable order), then its groups'
    const datasets = [];
    (function walk(group) {
        const groups = [];
        for (const key of group.keys()) {
            const obj = group.get(key);
            if (obj instanceof h5wasm.Group) groups.push(obj);
            else if (obj instanceof h5wasm.Dataset) datasets.push(obj);
        }
        groups.forEach(walk);
    })(file);

    const items = datasets.map((ds) => {
        const m = ds.metadata;
        const attrs = attributesOf(ds);
        const item = { ds, m, attrs, name: ncName(ds.path), shape: m.shape ?? [] };
        if (attrs.get('CLASS') === 'DIMENSION_SCALE') {
            item.scale = {
                dimid: attrs.get('_Netcdf4Dimid'),
                unlimited: (m.maxshape?.[0] ?? 0) >= UNLIMITED,
                variable: !String(attrs.get('NAME') ?? '').startsWith(NOT_A_VARIABLE),
            };
        }
        return item;
    });
    const scales = items.filter((it) => it.scale);
    const byId = new Map(scales.filter((s) => s.scale.dimid != null).map((s) => [s.scale.dimid, s.name]));
    const sizes = new Map(scales.map((s) => [s.name, s.shape[0] ?? 0]));
    const unlimited = new Set(scales.filter((s) => s.scale.unlimited).map((s) => s.name));
    const phony = new Map(); // "group|size|n" → name: axes without a dimension, as netCDF names them

    const variables = [];
    for (const item of items) {
        if (item.scale && !item.scale.variable) continue;
        const { ds, m, attrs, shape } = item;
        const coords = [attrs.get('_Netcdf4Coordinates') ?? []].flat();
        const listed = attrs.names.includes('DIMENSION_LIST');
        const seen = new Map(); // size → axes of that size so far without a dimension
        const dims = shape.map((size, i) => {
            let dim = item.scale && i === 0 ? item.name : null;
            if (!dim && listed) dim = ds.get_attached_scales(i).map(ncName)[0] ?? null;
            if (!dim) dim = byId.get(coords[i]) ?? null;
            if (!dim) {
                const group = ds.path.slice(0, ds.path.lastIndexOf('/') + 1);
                const n = seen.get(size) ?? 0;
                seen.set(size, n + 1);
                const key = `${group}|${size}|${n}`;
                if (!phony.has(key)) phony.set(key, `${ncName(group)}phony_dim_${phony.size}`);
                dim = phony.get(key);
                if ((m.maxshape?.[i] ?? 0) >= UNLIMITED) unlimited.add(dim);
            }
            sizes.set(dim, Math.max(sizes.get(dim) ?? 0, size));
            return dim;
        });

        let type = typeName(m);
        const unsigned = /^true$/i.test(String(attrs.visible._Unsigned ?? '')) && type in UNSIGNED;
        if (unsigned) type = UNSIGNED[type];
        const unknown = ds.filters.find((f) => !BUILT_IN.has(f.id) && !PLUGINS[f.id]);
        variables.push({
            name: item.name,
            path: ds.path,
            type,
            dims,
            shape,
            attributes: attrs.visible,
            unsigned,
            unreadable: unknown ? `compressed with ${codecName(unknown)}: not read` : null,
        });
    }

    // Dimensions in netCDF's order when every one has its id, then the axes without one
    const ordered = scales.every((s) => s.scale.dimid != null)
        ? [...scales].sort((a, b) => a.scale.dimid - b.scale.dimid)
        : scales;
    const dimensions = [...ordered.map((s) => s.name), ...phony.values()].map((name) => ({
        name,
        size: sizes.get(name) ?? 0,
        unlimited: unlimited.has(name),
    }));

    const root = attributesOf(file);
    const netcdf = scales.length > 0 || root.names.includes('_NCProperties');
    const format = !netcdf ? 'HDF5' : root.names.includes('_nc3_strict') ? 'netCDF-4 classic model' : 'netCDF-4';
    return { format, attributes: root.visible, dimensions, variables };
}

/** The file of `key`, opened the first time: its blob mounted read-only, its reads counted */
async function open(key, blob) {
    let entry = files.get(key);
    if (entry) return entry;
    const Module = await ready;
    const { FS } = Module;
    entry = { file: null, bytes: 0 };
    const counted = {
        size: blob.size,
        slice: (a, b) => {
            entry.bytes += Math.max(0, Math.min(b, blob.size) - a);
            return blob.slice(a, b);
        },
    };
    const dir = `/nc/${key}`;
    FS.mkdir(dir);
    FS.mount(FS.filesystems.WORKERFS, { blobs: [{ name: 'file', data: counted }] }, dir);
    try {
        entry.file = new h5wasm.File(`${dir}/file`, 'r');
    } catch (err) {
        FS.unmount(dir);
        FS.rmdir(dir);
        throw new Error(`Not a readable NetCDF-4 file (${hdf5Message(err)})`);
    }
    files.set(key, entry);
    return entry;
}

/** The codec libraries a variable's filters need, fetched once into the plugin folder */
async function installCodecs(filters) {
    const { FS } = await ready;
    for (const { id } of filters) {
        const lib = PLUGINS[id];
        if (!lib || installed.has(lib)) continue;
        const res = await fetch(new URL(`libH5Z${lib}.so`, PLUGIN_URL));
        if (!res.ok) throw new Error(`The ${lib} codec could not be loaded (HTTP ${res.status})`);
        FS.writeFile(`${PLUGIN_DIR}/libH5Z${lib}.so`, new Uint8Array(await res.arrayBuffer()));
        installed.add(lib);
    }
}

/** A window of a variable at its steps, as Float32 or Float64 values */
async function read({ key, blob, path, start, count, step, out, unsigned }) {
    const entry = await open(key, blob);
    const ds = entry.file.get(path);
    if (!(ds instanceof h5wasm.Dataset)) throw new Error(`No variable ${ncName(path)}`);
    await installCodecs(ds.filters);
    const before = entry.bytes;
    let raw;
    try {
        raw = start.length ? ds.slice(start.map((s, i) => [s, s + (count[i] - 1) * step[i] + 1, step[i]])) : ds.value;
    } catch (err) {
        throw new Error(`${ncName(path)} could not be read (${hdf5Message(err)})`);
    }
    if (typeof raw === 'number' || typeof raw === 'bigint') raw = [raw];
    if (!ArrayBuffer.isView(raw) && !(Array.isArray(raw) && raw.every((x) => typeof x === 'number'))) {
        throw new Error(`${ncName(path)} does not hold numbers`);
    }
    // A signed type with _Unsigned = "true" holds unsigned values
    if (unsigned) {
        const bits = 8 * ds.metadata.size;
        if (raw instanceof Int8Array) raw = new Uint8Array(raw.buffer, raw.byteOffset, raw.length);
        else if (raw instanceof Int16Array) raw = new Uint16Array(raw.buffer, raw.byteOffset, raw.length);
        else if (raw instanceof Int32Array) raw = new Uint32Array(raw.buffer, raw.byteOffset, raw.length);
        else raw = raw.map((x) => (x < 0 ? x + 2 ** bits : x));
    }
    const Out = out === 'float64' ? Float64Array : Float32Array;
    let values = raw;
    if (!(raw instanceof Out)) {
        values = new Out(raw.length);
        if (raw instanceof BigInt64Array || raw instanceof BigUint64Array) {
            for (let i = 0; i < raw.length; i++) values[i] = Number(raw[i]);
        } else {
            values.set(raw);
        }
    }
    return { result: { values, bytes: entry.bytes - before }, transfer: [values.buffer] };
}

async function handle({ id, op, ...args }) {
    try {
        let reply;
        if (op === 'open') {
            const entry = await open(args.key, args.blob);
            reply = { result: { ...describe(entry.file), bytes: entry.bytes } };
        } else if (op === 'read') {
            reply = await read(args);
        } else {
            throw new Error(`Unknown request ${op}`);
        }
        self.postMessage({ id, result: reply.result }, reply.transfer ?? []);
    } catch (err) {
        self.postMessage({ id, error: err?.message || String(err) });
    }
}

let queue = Promise.resolve();
self.onmessage = ({ data }) => {
    queue = queue.then(() => handle(data));
};
