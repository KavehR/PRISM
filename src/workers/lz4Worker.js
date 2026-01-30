/**
 * lz4Worker.js - Web Worker for LZ4 decompression of tile data
 *
 * Handles batch decompression of LZ4-compressed tiles for DEM streaming.
 */

import LZ4WasmBundle from "../../libs/node_modules/lz4-wasm/dist/bundle.js";

const TILE_SIZE = 256;
const EXPECTED_BUFFER_SIZE = TILE_SIZE * TILE_SIZE * 4; // Float32 = 4 bytes

/**
 * Handle incoming messages from main thread
 */
self.onmessage = async function(e) {
    const { id, data } = e.data;

    try {
        if (data.batch) {
            // Batch tile decompression
            const result = await processTileBatch(data.batch);
            self.postMessage({ id, data: result }, result.transfers);
        } else if (data.url) {
            // Single tile decompression
            const result = await processSingleTile(data.url, data.key);
            self.postMessage({ id, data: result }, result.transfers);
        } else {
            throw new Error('Unknown message format');
        }
    } catch (error) {
        self.postMessage({ id, error: error.message });
    }
};

/**
 * Process a batch of tiles
 * @param {Array<{url: string, key: string}>} batch - Tile batch info
 * @returns {Promise<{decompressedTiles: Object, transfers: ArrayBuffer[]}>}
 */
async function processTileBatch(batch) {
    const decompressedTiles = {};
    const transfers = [];

    for (const tileInfo of batch) {
        try {
            const buffer = await fetchAndDecompress(tileInfo.url);
            decompressedTiles[tileInfo.key] = buffer;
            transfers.push(buffer);
        } catch (error) {
            // Return blank tile on error
            const blank = createBlankTile();
            decompressedTiles[tileInfo.key] = blank;
            transfers.push(blank);
        }
    }

    return { decompressedTiles, transfers };
}

/**
 * Process a single tile
 * @param {string} url - Tile URL
 * @param {string} key - Cache key
 * @returns {Promise<{buffer: ArrayBuffer, key: string, transfers: ArrayBuffer[]}>}
 */
async function processSingleTile(url, key) {
    try {
        const buffer = await fetchAndDecompress(url);
        return { buffer, key, transfers: [buffer] };
    } catch (error) {
        const blank = createBlankTile();
        return { buffer: blank, key, error: error.message, transfers: [blank] };
    }
}

/**
 * Fetch and decompress a tile
 * @param {string} url - Tile URL
 * @returns {Promise<ArrayBuffer>}
 */
async function fetchAndDecompress(url) {
    const response = await fetch(url);

    if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
    }

    const compressedBuffer = await response.arrayBuffer();
    const compressed = new Uint8Array(compressedBuffer);

    // Empty response = blank tile
    if (compressed.length === 0) {
        return createBlankTile();
    }

    // Decompress using LZ4
    const decompressed = await LZ4WasmBundle.decompress(compressed);

    // Validate size
    if (decompressed.buffer.byteLength !== EXPECTED_BUFFER_SIZE) {
        throw new Error(`Invalid tile size: ${decompressed.buffer.byteLength}`);
    }

    return decompressed.buffer;
}

/**
 * Create a blank tile filled with NaN values
 * @returns {ArrayBuffer}
 */
function createBlankTile() {
    const blank = new Float32Array(TILE_SIZE * TILE_SIZE);
    blank.fill(NaN);
    return blank.buffer;
}
