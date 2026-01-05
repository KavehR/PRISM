
import LZ4WasmBundle from "./libs/node_modules/lz4-wasm/dist/bundle.js";

self.onmessage = async function (e) {
    const { id, data } = e.data;
    const decompressedTiles = {};
    const transfers = []; //console.log(data.batch);

    for (const tileInfo of data.batch) {
        const response = await fetch(tileInfo.url);
        const compressedBuffer = await response.arrayBuffer();

        const compressed = new Uint8Array(compressedBuffer);
        if (compressed.length === 0) {
            const blank = new Float32Array(256 * 256).fill(NaN).buffer;
            decompressedTiles[tileInfo.key] = blank;
            transfers.push(blank);
            continue;
        }

        const decompressed = await LZ4WasmBundle.decompress(compressed);

        if (decompressed.buffer.byteLength !== 256 * 256 * 4) {
            const blank = new Float32Array(256 * 256).fill(NaN).buffer;
            decompressedTiles[tileInfo.key] = blank;
            transfers.push(blank);
            continue;
        }

        decompressedTiles[tileInfo.key] = decompressed.buffer;
        transfers.push(decompressed.buffer);
    }

    self.postMessage({ id, data: { decompressedTiles } }, transfers);
};
