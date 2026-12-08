/**
 * zipEntries.js - A ZIP file's entries, read in place: its central directory
 * from the file's end, an entry's bytes only when asked for (a slice of the
 * file, inflated when deflated). A zipped Zarr store picked in Import Data
 * (zarr-python's ZipStore, a .zarr folder zipped) is read this way: only the
 * chunks a frame touches. Read: stored and deflated entries, ZIP64 (over
 * 65,535 entries or 4 GB); others named when their entry is read.
 *
 * The records and their fields are those of PKWARE's ZIP File Format
 * Specification (APPNOTE.TXT 4.3: local file header, central directory
 * header, ZIP64 end of central directory record and locator, end of central
 * directory record; 4.5.3: the ZIP64 extended information extra field).
 *
 * @license MIT
 */

// Each record begins with the letters "PK" and two bytes naming its kind
const LETTER_P = 'P'.charCodeAt(0);
const LETTER_K = 'K'.charCodeAt(0);
const RECORDS = {
    localHeader: { kind: [3, 4], size: 30 },
    centralHeader: { kind: [1, 2], size: 46 },
    end: { kind: [5, 6], size: 22 },
    zip64End: { kind: [6, 6], size: 56 },
    zip64Locator: { kind: [6, 7], size: 20 },
};

// The fields read from each record, by name: [their offset in the record, their width in bytes]
const END_FIELDS = { entries: [10, 2], directorySize: [12, 4], directoryOffset: [16, 4] };
const ZIP64_LOCATOR_FIELDS = { endOffset: [8, 8] };
const ZIP64_END_FIELDS = { entries: [32, 8], directorySize: [40, 8], directoryOffset: [48, 8] };
const CENTRAL_FIELDS = {
    flags: [8, 2],
    method: [10, 2],
    packedSize: [20, 4],
    size: [24, 4],
    nameLength: [28, 2],
    extraLength: [30, 2],
    commentLength: [32, 2],
    localOffset: [42, 4],
};
const LOCAL_FIELDS = { nameLength: [26, 2], extraLength: [28, 2] };

// A size or offset too large for its field is left at the field's largest value, the ZIP64 extra field holding it
const UNKNOWN = 2 ** 32 - 1;
// The ZIP64 extra field's id, and the fields it holds when they are UNKNOWN, in this order
const ZIP64_EXTRA = 1;
const ZIP64_EXTRA_FIELDS = ['size', 'packedSize', 'localOffset'];
// The end record's comment is at most this long: the file's tail read holds the end record, its comment and the
// ZIP64 locator before it
const MAX_COMMENT = 2 ** 16 - 1;
const TAIL = RECORDS.end.size + MAX_COMMENT + RECORDS.zip64Locator.size;
// General purpose flag: the entry is encrypted
const ENCRYPTED = 1;
// Compression methods read
const STORED = 0;
const DEFLATED = 8;

/** @returns {Promise<Uint8Array>} The file's bytes from start to end */
async function bytesOf(file, start, end) {
    return new Uint8Array(await file.slice(start, end).arrayBuffer());
}

/** @returns {boolean} Whether a record of that kind starts at `at`: "PK" and its two bytes */
function isRecord(bytes, at, record) {
    return (
        at >= 0 &&
        at + 4 <= bytes.length &&
        bytes[at] === LETTER_P &&
        bytes[at + 1] === LETTER_K &&
        bytes[at + 2] === record.kind[0] &&
        bytes[at + 3] === record.kind[1]
    );
}

/** @returns {number} An unsigned little-endian number of 2, 4 or 8 bytes */
function readNumber(view, at, width) {
    if (width === 2) return view.getUint16(at, true);
    if (width === 4) return view.getUint32(at, true);
    return Number(view.getBigUint64(at, true));
}

/** @returns {Object<string, number>} A record's fields, by name */
function readFields(view, at, fields) {
    const values = {};
    for (const [name, [offset, width]] of Object.entries(fields)) values[name] = readNumber(view, at + offset, width);
    return values;
}

/**
 * Where the central directory is and how many entries it lists: the end record, the last one in the file (its
 * comment may follow it), or for ZIP64 its own end record, which the locator just before the end record points to
 * @returns {Promise<{entries: number, size: number, offset: number}>}
 */
async function findDirectory(file) {
    const tail = await bytesOf(file, Math.max(0, file.size - TAIL), file.size);
    const view = new DataView(tail.buffer);
    let at = tail.length - RECORDS.end.size;
    while (at >= 0 && !isRecord(tail, at, RECORDS.end)) at--;
    if (at < 0) throw new Error('Not a ZIP file (no end of central directory)');
    const end = readFields(view, at, END_FIELDS);
    const locatorAt = at - RECORDS.zip64Locator.size;
    if (!isRecord(tail, locatorAt, RECORDS.zip64Locator)) {
        return { entries: end.entries, size: end.directorySize, offset: end.directoryOffset };
    }
    const { endOffset } = readFields(view, locatorAt, ZIP64_LOCATOR_FIELDS);
    const record = await bytesOf(file, endOffset, endOffset + RECORDS.zip64End.size);
    if (!isRecord(record, 0, RECORDS.zip64End)) throw new Error('ZIP64: end record not found');
    const zip64 = readFields(new DataView(record.buffer), 0, ZIP64_END_FIELDS);
    return { entries: zip64.entries, size: zip64.directorySize, offset: zip64.directoryOffset };
}

/** A central header's UNKNOWN sizes and offset, from its ZIP64 extra field (between start and end) */
function readZip64Extra(view, start, end, header) {
    for (let at = start; at + 4 <= end; at += 4 + view.getUint16(at + 2, true)) {
        if (view.getUint16(at, true) !== ZIP64_EXTRA) continue;
        let next = at + 4;
        for (const field of ZIP64_EXTRA_FIELDS) {
            if (header[field] !== UNKNOWN) continue;
            header[field] = Number(view.getBigUint64(next, true));
            next += 8;
        }
    }
}

/**
 * @param {Blob} file - A .zip (a picked File)
 * @returns {Promise<Map<string, {name: string, size: number, arrayBuffer: () => Promise<ArrayBuffer>}>>}
 *   Its files by path (folders left out), each read when asked, as a picked file is
 */
export async function zipEntries(file) {
    const directory = await findDirectory(file);
    const bytes = await bytesOf(file, directory.offset, directory.offset + directory.size);
    const view = new DataView(bytes.buffer);
    const utf8 = new TextDecoder();
    const entries = new Map();
    let at = 0;
    for (let n = 0; n < directory.entries; n++) {
        if (at + RECORDS.centralHeader.size > bytes.length || !isRecord(bytes, at, RECORDS.centralHeader)) {
            throw new Error('ZIP: central directory unreadable');
        }
        const header = readFields(view, at, CENTRAL_FIELDS);
        const nameStart = at + RECORDS.centralHeader.size;
        const extraStart = nameStart + header.nameLength;
        const extraEnd = extraStart + header.extraLength;
        // Some Windows tools write \ between folders
        const path = utf8.decode(bytes.subarray(nameStart, extraStart)).replaceAll('\\', '/');
        readZip64Extra(view, extraStart, extraEnd, header);
        at = extraEnd + header.commentLength;
        if (!path.endsWith('/')) entries.set(path, entry(file, path, header));
    }
    return entries;
}

/** An entry as a picked file: its name, its size and its bytes when asked */
function entry(file, path, { flags, method, packedSize, size, localOffset }) {
    return {
        name: path.split('/').pop(),
        size,
        async arrayBuffer() {
            if (flags & ENCRYPTED) throw new Error(`ZIP: ${path} is encrypted`);
            // Its data after its local header, whose extra field may differ from the directory's
            const local = await bytesOf(file, localOffset, localOffset + RECORDS.localHeader.size);
            if (!isRecord(local, 0, RECORDS.localHeader)) throw new Error(`ZIP: ${path}: no local header`);
            const { nameLength, extraLength } = readFields(new DataView(local.buffer), 0, LOCAL_FIELDS);
            const start = localOffset + RECORDS.localHeader.size + nameLength + extraLength;
            const data = file.slice(start, start + packedSize);
            if (method === STORED) return data.arrayBuffer();
            if (method === DEFLATED) return inflateRaw(data);
            throw new Error(`ZIP: ${path} compressed with method ${method}, not read`);
        },
    };
}

/** @returns {Promise<ArrayBuffer>} Deflated data inflated, by the browser's own DecompressionStream */
function inflateRaw(blob) {
    return new Response(blob.stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
}
