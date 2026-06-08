/**
 * ZipContainer.js — ZIP read/write helpers for .prism v2 files.
 *
 * Uses fflate's synchronous zipSync/unzipSync for browser-side ZIP
 * creation and extraction. A .prism v2 file is a ZIP archive containing:
 *   - manifest.json  (project metadata, recipes, viz state)
 *   - assets/*.bin   (embedded binary blobs)
 *
 * Legacy .prism files (plain JSON, v1) are detected by checking the
 * first two bytes: PK (0x50 0x4B) = ZIP, otherwise JSON.
 */

import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';

const ZIP_MAGIC = [0x50, 0x4b]; // 'PK'

/**
 * Check whether a Uint8Array (or ArrayBuffer) starts with ZIP magic bytes.
 * @param {Uint8Array|ArrayBuffer} bytes
 * @returns {boolean}
 */
export function isZipFile(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    return u8.length >= 2 && u8[0] === ZIP_MAGIC[0] && u8[1] === ZIP_MAGIC[1];
}

/**
 * Create a ZIP archive from a manifest object and optional binary assets.
 * @param {Object} manifest — JSON-serializable project manifest
 * @param {Object<string, Uint8Array>} [assets={}] — keyed by filename
 *   (e.g. "assets/abc123.bin" → Uint8Array)
 * @returns {Uint8Array} ZIP file bytes
 */
export function createZip(manifest, assets = {}) {
    const files = {
        'manifest.json': strToU8(JSON.stringify(manifest, null, 2)),
    };
    for (const [name, data] of Object.entries(assets)) {
        files[name] = data;
    }
    return zipSync(files, { level: 6 });
}

/**
 * Extract a ZIP archive into manifest + assets.
 * @param {Uint8Array|ArrayBuffer} zipBytes
 * @returns {{ manifest: Object, assets: Object<string, Uint8Array> }}
 */
export function readZip(zipBytes) {
    const u8 = zipBytes instanceof Uint8Array ? zipBytes : new Uint8Array(zipBytes);
    const files = unzipSync(u8);

    const manifestBytes = files['manifest.json'];
    if (!manifestBytes) {
        throw new Error('Invalid .prism file: missing manifest.json in ZIP');
    }

    const manifest = JSON.parse(strFromU8(manifestBytes));
    const assets = {};
    for (const [name, data] of Object.entries(files)) {
        if (name !== 'manifest.json') {
            assets[name] = data;
        }
    }

    return { manifest, assets };
}

/**
 * Convert a Float32Array to a Uint8Array (view over the same buffer).
 * @param {Float32Array} f32
 * @returns {Uint8Array}
 */
export function float32ToBytes(f32) {
    return new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength);
}

/**
 * Convert a Uint8Array back to a Float32Array.
 * @param {Uint8Array} u8
 * @returns {Float32Array}
 */
export function bytesToFloat32(u8) {
    // Ensure alignment — Float32Array requires 4-byte alignment
    if (u8.byteOffset % 4 !== 0) {
        const aligned = new Uint8Array(u8.length);
        aligned.set(u8);
        return new Float32Array(aligned.buffer);
    }
    return new Float32Array(u8.buffer, u8.byteOffset, u8.byteLength / 4);
}

/**
 * Generate a short hash key for an asset filename.
 * Uses the dataset ID (already unique) truncated to keep paths readable.
 * @param {string} datasetId
 * @param {string} [suffix='data']
 * @returns {string} e.g. "assets/abc12345_data.bin"
 */
export function assetKey(datasetId, suffix = 'data') {
    const short = datasetId.replace(/-/g, '').slice(0, 12);
    return `assets/${short}_${suffix}.bin`;
}
