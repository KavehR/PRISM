/**
 * blosc.js - Blosc chunks (format version 1, c-blosc 1.x: what numcodecs and
 * zarr-python write, xarray's Zarr default being Blosc with LZ4 and byte
 * shuffle) decoded in the browser, LZ4 blocks and Zstd frames (fzstd,
 * libs/fzstd, loaded the first time one is read). A chunk's blocks are
 * split in one stream per byte of its type, or not (its header says);
 * LZ4 / LZ4HC, zlib and Zstd streams are read and the byte shuffle undone.
 * BloscLZ, Snappy and the bit shuffle are not read: an error names them.
 *
 * @license MIT
 */

const HEADER = 16;
const DO_SHUFFLE = 0x1;
const MEMCPYED = 0x2;
const DO_BITSHUFFLE = 0x4;
const DONT_SPLIT = 0x10;
const MAX_SPLITS = 16;
const MIN_BUFFERSIZE = 128;
const CODECS = ['BloscLZ', 'LZ4', 'Snappy', 'zlib', 'Zstd'];
const READ = new Set([1, 3, 4]); // LZ4, zlib, Zstd
const FZSTD = '../../../libs/fzstd/index.mjs';

/**
 * @param {Uint8Array} src - A Blosc chunk
 * @returns {Promise<Uint8Array>} Its bytes
 */
export async function bloscDecode(src) {
    if (src.length < HEADER) throw new Error('Blosc: chunk shorter than its header');
    const view = new DataView(src.buffer, src.byteOffset, src.byteLength);
    const flags = src[2];
    const typesize = src[3] || 1;
    const nbytes = view.getUint32(4, true);
    const blocksize = view.getUint32(8, true);
    const out = new Uint8Array(nbytes);
    if (flags & MEMCPYED) {
        out.set(src.subarray(HEADER, HEADER + nbytes));
        return out;
    }
    const codec = flags >> 5;
    if (!READ.has(codec)) throw new Error(`Blosc: ${CODECS[codec] ?? `codec ${codec}`} not read yet`);
    if (flags & DO_BITSHUFFLE && typesize > 1) throw new Error('Blosc: bit shuffle not read yet');
    const shuffled = !!(flags & DO_SHUFFLE) && typesize > 1;
    const blocks = Math.ceil(nbytes / blocksize);
    const leftover = nbytes % blocksize;
    const block = new Uint8Array(blocksize);
    for (let b = 0; b < blocks; b++) {
        const last = b === blocks - 1 && leftover > 0;
        const bsize = last ? leftover : blocksize;
        // A block (not the leftover one) split in one stream per byte of its type
        const splits =
            !(flags & DONT_SPLIT) && !last && typesize <= MAX_SPLITS && bsize / typesize >= MIN_BUFFERSIZE
                ? typesize
                : 1;
        const streamSize = bsize / splits;
        const target = shuffled ? block : out.subarray(b * blocksize, b * blocksize + bsize);
        let s = view.getInt32(HEADER + b * 4, true);
        for (let k = 0; k < splits; k++) {
            const cbytes = view.getInt32(s, true);
            s += 4;
            const stream = src.subarray(s, s + cbytes);
            const into = target.subarray(k * streamSize, (k + 1) * streamSize);
            if (cbytes === streamSize) into.set(stream);
            else if (codec === 1) lz4Block(stream, into);
            else if (codec === 4) into.set(sized(await zstdDecode(stream), streamSize));
            else into.set(await inflate(stream, streamSize));
            s += cbytes;
        }
        if (shuffled) unshuffle(block.subarray(0, bsize), out.subarray(b * blocksize, b * blocksize + bsize), typesize);
    }
    return out;
}

/**
 * An LZ4 block (no frame) decoded into `dst`.
 * @param {Uint8Array} src
 * @param {Uint8Array} dst - Sized to its decoded length
 * @returns {number} Bytes written
 */
export function lz4Block(src, dst) {
    let s = 0;
    let d = 0;
    while (s < src.length) {
        const token = src[s++];
        let literals = token >>> 4;
        if (literals === 15) {
            let byte;
            do {
                byte = src[s++];
                literals += byte;
            } while (byte === 255);
        }
        dst.set(src.subarray(s, s + literals), d);
        s += literals;
        d += literals;
        // The last sequence holds literals only
        if (s >= src.length) break;
        const offset = src[s] | (src[s + 1] << 8);
        s += 2;
        if (offset === 0 || offset > d) throw new Error('LZ4: bad match offset');
        let length = token & 15;
        if (length === 15) {
            let byte;
            do {
                byte = src[s++];
                length += byte;
            } while (byte === 255);
        }
        length += 4;
        if (d + length > dst.length) throw new Error('LZ4: block longer than announced');
        // Byte by byte: a match may overlap what it copies
        for (let from = d - offset, end = d + length; d < end; ) dst[d++] = dst[from++];
    }
    return d;
}

/**
 * A Zstd stream (one or more frames) decoded.
 * @param {Uint8Array} src
 * @returns {Promise<Uint8Array>}
 */
export async function zstdDecode(src) {
    const { decompress } = await import(FZSTD);
    return decompress(src);
}

/** A stream's bytes, of the length its block holds */
function sized(bytes, size) {
    if (bytes.length !== size) throw new Error('Blosc: Zstd stream of the wrong length');
    return bytes;
}

/** The byte shuffle undone: the first bytes of every value, then the second ones, … back in place */
function unshuffle(src, dst, typesize) {
    const n = Math.floor(src.length / typesize);
    for (let j = 0; j < typesize; j++) {
        const lane = j * n;
        for (let i = 0; i < n; i++) dst[i * typesize + j] = src[lane + i];
    }
    // Bytes past the last whole value stay as they are
    dst.set(src.subarray(n * typesize), n * typesize);
}

/** A zlib stream inflated (the browser's own decompressor) */
async function inflate(stream, size) {
    const bytes = new Uint8Array(
        await new Response(new Blob([stream]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer()
    );
    if (bytes.length !== size) throw new Error('Blosc: zlib stream of the wrong length');
    return bytes;
}
