
import LZ4WasmBundle from "./libs/node_modules/lz4-wasm/dist/bundle.js";

self.onmessage = async function (e) {
    const { id, data } = e.data;
    try {
        const decompressedTiles = {};
        const errors = {};
        const transfers = [];
        const EXPECTED = 256 * 256 * 4;

        for (const tileInfo of data.batch) {
            try {
                const response = await fetch(tileInfo.url);
                if (!response.ok) {
                    errors[tileInfo.key] = 'http-' + response.status;
                    continue;
                }
                const compressedBuffer = await response.arrayBuffer();

                const compressed = new Uint8Array(compressedBuffer);
                if (compressed.length === 0) {
                    const blank = new Float32Array(256 * 256).fill(NaN).buffer;
                    decompressedTiles[tileInfo.key] = blank;
                    transfers.push(blank);
                    continue;
                }

                const decompressed = await LZ4WasmBundle.decompress(compressed);

                if (decompressed.byteLength !== EXPECTED) {
                    errors[tileInfo.key] = 'wrong-size';
                    continue;
                }

                // Extract exact intended bytes (safe even if view is offset)
                const buf = (decompressed.byteOffset === 0 && decompressed.buffer.byteLength === EXPECTED)
                    ? decompressed.buffer
                    : decompressed.buffer.slice(decompressed.byteOffset, decompressed.byteOffset + EXPECTED);
                decompressedTiles[tileInfo.key] = buf;
                transfers.push(buf);
            } catch (tileErr) {
                errors[tileInfo.key] = 'exception';
            }
        }

        self.postMessage({ id, data: { decompressedTiles, errors } }, transfers);
    } catch (err) {
        self.postMessage({ id, error: err.message || String(err) });
    }
};
