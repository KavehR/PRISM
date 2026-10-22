/**
 * NetCDF4Reader.js - A NetCDF-4 file (HDF5 underneath) read from a File or
 * Blob by h5wasm in a background worker (src/workers/netcdf4Worker.js),
 * with NetCDF3Reader's interface: format, dimensions, variables,
 * attributes, variable(name), read(name, window, Out). The file is read in
 * slices where it lies, so a file of any size opens. Variables in groups
 * are named by their path ("forecast/wind"); one compressed with a codec
 * h5wasm cannot decode says so (`unreadable`). One worker serves every
 * NetCDF-4 file: it starts with the first, stops after a minute without
 * work (its memory freed), and a later read starts it again, reopening the
 * file.
 *
 * @license MIT
 */
import { codeUrl } from '../../utils/appUrls.js';
import { fullWindow } from './NetCDF3Reader.js';

const IDLE_MS = 60 * 1000;

let worker = null;
let idleTimer = null;
let lastId = 0;
let lastKey = 0;
const calls = new Map(); // request id → {resolve, reject}

/** Stop the worker now (as after a minute without work); the next request starts another */
export function stopNetCDF4Worker() {
    clearTimeout(idleTimer);
    idleTimer = null;
    worker?.terminate();
    worker = null;
    const stopped = new Error('The NetCDF-4 reader stopped');
    for (const call of calls.values()) call.reject(stopped);
    calls.clear();
}

function request(message) {
    if (!worker) {
        worker = new Worker(codeUrl('src/workers/netcdf4Worker.js'), { type: 'module' });
        worker.onmessage = ({ data }) => {
            const call = calls.get(data.id);
            if (!call) return;
            calls.delete(data.id);
            if ('error' in data) call.reject(new Error(data.error));
            else call.resolve(data.result);
            if (!calls.size) idleTimer = setTimeout(stopNetCDF4Worker, IDLE_MS);
        };
        // Its module failed to load, or it failed outside a request
        worker.onerror = (event) => {
            event.preventDefault();
            const failed = new Error(`The NetCDF-4 reader could not start${event.message ? `: ${event.message}` : ''}`);
            for (const call of calls.values()) call.reject(failed);
            calls.clear();
            stopNetCDF4Worker();
        };
    }
    clearTimeout(idleTimer);
    idleTimer = null;
    const id = ++lastId;
    return new Promise((resolve, reject) => {
        calls.set(id, { resolve, reject });
        worker.postMessage({ id, ...message });
    });
}

export class NetCDF4Reader {
    /**
     * Read a NetCDF-4 file's structure.
     * @param {Blob} blob - A File or Blob
     * @returns {Promise<NetCDF4Reader>}
     */
    static async open(blob) {
        const key = ++lastKey;
        return new NetCDF4Reader(blob, key, await request({ op: 'open', key, blob }));
    }

    constructor(blob, key, header) {
        this.blob = blob;
        this.format = header.format;
        this.attributes = header.attributes;
        /** @type {{name: string, size: number, unlimited: boolean}[]} */
        this.dimensions = header.dimensions;
        /** Bytes of the file read so far: its structure, then each window */
        this.bytesRead = header.bytes;
        this._key = key;
        this._vars = new Map(header.variables.map((v) => [v.name, v]));
        /** @type {{name: string, type: string, dims: string[], shape: number[], attributes: Object, unreadable?: string}[]} */
        this.variables = header.variables.map(({ name, type, dims, shape, attributes, unreadable }) => ({
            name,
            type,
            dims,
            shape,
            attributes,
            ...(unreadable && { unreadable }),
        }));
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
        if (v.unreadable) throw new Error(`${name}: ${v.unreadable}`);
        const { start, count, step } = fullWindow(v, window);
        if (count.some((c) => c === 0)) return new Out(0);
        const { values, bytes } = await request({
            op: 'read',
            key: this._key,
            blob: this.blob,
            path: v.path,
            start,
            count,
            step,
            out: Out === Float64Array ? 'float64' : 'float32',
            unsigned: v.unsigned,
        });
        this.bytesRead += bytes;
        return values;
    }
}

export default NetCDF4Reader;
