/**
 * zipEntries.js - A ZIP file's entries, read in place: its central directory
 * from the file's end, an entry's bytes only when asked for (a slice of the
 * file, inflated when deflated). A zipped Zarr store picked in Import Data
 * (zarr-python's ZipStore, a .zarr folder zipped) is read this way: only the
 * chunks a frame touches. Read: stored and deflated entries, ZIP64 (over
 * 65,535 entries or 4 GB); others named when their entry is read.
 *
 * @license MIT
 */

const END = 0x06054b50; // end of central directory record
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_END = 0x06064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const SATURATED = 0xffffffff; // a size or offset ZIP64's extra field holds
// The end record, its longest comment and the ZIP64 locator before it
const TAIL = 22 + 0xffff + 20;

/** @returns {Promise<Uint8Array>} The file's bytes from start to end */
async function bytesOf(file, start, end) {
    return new Uint8Array(await file.slice(start, end).arrayBuffer());
}

/**
 * @param {Blob} file - A .zip (a picked File)
 * @returns {Promise<Map<string, {name: string, size: number, arrayBuffer: () => Promise<ArrayBuffer>}>>}
 *   Its files by path (folders left out), each read when asked, as a picked file is
 */
export async function zipEntries(file) {
    const tail = await bytesOf(file, Math.max(0, file.size - TAIL), file.size);
    const view = new DataView(tail.buffer);
    let at = tail.length - 22;
    while (at >= 0 && view.getUint32(at, true) !== END) at--;
    if (at < 0) throw new Error('Not a ZIP file (no end of central directory)');
    let count = view.getUint16(at + 10, true);
    let size = view.getUint32(at + 12, true);
    let offset = view.getUint32(at + 16, true);
    // ZIP64: its own end record, which the locator before the end record points to
    if (at >= 20 && view.getUint32(at - 20, true) === ZIP64_LOCATOR) {
        const recordAt = Number(view.getBigUint64(at - 12, true));
        const record = new DataView((await bytesOf(file, recordAt, recordAt + 56)).buffer);
        if (record.getUint32(0, true) !== ZIP64_END) throw new Error('ZIP64: end record not found');
        count = Number(record.getBigUint64(32, true));
        size = Number(record.getBigUint64(40, true));
        offset = Number(record.getBigUint64(48, true));
    }

    const dir = await bytesOf(file, offset, offset + size);
    const dv = new DataView(dir.buffer);
    const decoder = new TextDecoder();
    const entries = new Map();
    let p = 0;
    for (let n = 0; n < count; n++) {
        if (p + 46 > dir.length || dv.getUint32(p, true) !== CENTRAL) {
            throw new Error('ZIP: central directory unreadable');
        }
        const flags = dv.getUint16(p + 8, true);
        const method = dv.getUint16(p + 10, true);
        let packed = dv.getUint32(p + 20, true);
        let length = dv.getUint32(p + 24, true);
        const nameLength = dv.getUint16(p + 28, true);
        const extraLength = dv.getUint16(p + 30, true);
        let local = dv.getUint32(p + 42, true);
        // Some Windows tools write \ between folders
        const path = decoder.decode(dir.subarray(p + 46, p + 46 + nameLength)).replace(/\\/g, '/');
        // ZIP64's extra field (id 1): the sizes and offset left saturated above, in this order
        const extraEnd = p + 46 + nameLength + extraLength;
        for (let e = p + 46 + nameLength; e + 4 <= extraEnd; e += 4 + dv.getUint16(e + 2, true)) {
            if (dv.getUint16(e, true) !== 1) continue;
            let q = e + 4;
            const next = () => {
                const value = Number(dv.getBigUint64(q, true));
                q += 8;
                return value;
            };
            if (length === SATURATED) length = next();
            if (packed === SATURATED) packed = next();
            if (local === SATURATED) local = next();
        }
        p = extraEnd + dv.getUint16(p + 32, true); // its comment
        if (!path.endsWith('/')) entries.set(path, entry(file, path, { flags, method, packed, length, local }));
    }
    return entries;
}

/** An entry as a picked file: its name, its size and its bytes when asked */
function entry(file, path, { flags, method, packed, length, local }) {
    return {
        name: path.split('/').pop(),
        size: length,
        async arrayBuffer() {
            if (flags & 1) throw new Error(`ZIP: ${path} is encrypted`);
            // Its data after its local header, whose extra field may differ from the directory's
            const header = new DataView((await bytesOf(file, local, local + 30)).buffer);
            if (header.getUint32(0, true) !== LOCAL) throw new Error(`ZIP: ${path}: no local header`);
            const start = local + 30 + header.getUint16(26, true) + header.getUint16(28, true);
            const raw = file.slice(start, start + packed);
            if (method === 0) return raw.arrayBuffer();
            if (method === 8) {
                return new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
            }
            throw new Error(`ZIP: ${path} compressed with method ${method}, not read`);
        },
    };
}
