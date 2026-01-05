
import LZ4WasmBundle from "./node_modules/lz4-wasm/dist/bundle.js";

self.onmessage = async function (e) {
    const { id, data } = e.data;

    // Add initial check if LZ4WasmBundle loaded correctly
    if (!LZ4WasmBundle || typeof LZ4WasmBundle.decompress !== 'function') {
        console.error("lz4Worker: LZ4WasmBundle not loaded or decompress function missing.");
        // Post back an error object
        self.postMessage({ id, error: "LZ4 library failed to load in worker." }); // <-- Send error
        return;
    }

    const { batch } = data; // Expecting an array of { key, url } objects

    if (!batch || !Array.isArray(batch)) {
        console.error("lz4Worker: Received invalid batch data:", data);
        // Post back an error object
        self.postMessage({ id, error: "Invalid batch data format." }); // <-- Send error
        return;
    }

    if (batch.length === 0) {
        // Handle empty batch case
        self.postMessage({ id, data: { decompressedTiles: {} } }, []);
        return;
    }

    // console.log(`lz4Worker: Processing batch of ${batch.length} tiles for message ${id}`);

    const results = {};
    const transferList = [];

    // Use Promise.allSettled to fetch and decompress concurrently
    const promises = batch.map(async (tileInfo) => {
        // Ensure tileInfo has key and url
        if (!tileInfo || typeof tileInfo.key !== 'string' || typeof tileInfo.url !== 'string') {
            console.error("lz4Worker: Invalid tileInfo in batch:", tileInfo);
            // Cannot associate result, maybe skip or return a generic error marker?
            // For simplicity, we just won't add an entry for this invalid item.
            return null; // Indicate failure to process this item
        }
        const { key, url } = tileInfo;

        try {
            const response = await fetch(url, { mode: 'cors' }); // Ensure CORS mode if fetching cross-origin

            if (!response.ok) {
                // Tile not found (404) or other HTTP error - expected for missing tiles
                // console.warn(`lz4Worker: Tile fetch failed for ${key}: ${response.status} ${response.statusText}`);
                return { key, buffer: null, error: `HTTP ${response.status}` };
            }

            const compressedBuffer = await response.arrayBuffer();
            const compressed = new Uint8Array(compressedBuffer);

            if (compressed.length === 0) {
                // Handle case where file exists but is empty
                console.warn(`lz4Worker: Tile ${key} fetched but is empty.`);
                // Return a buffer filled with NaN for consistency with blank tiles
                const errorBuffer = new Float32Array(256 * 256).fill(NaN).buffer;
                return { key, buffer: errorBuffer, error: 'Empty file' };
            }

            // Decompress
            const decompressed = await LZ4WasmBundle.decompress(compressed);

            // Validate decompressed size
            const expectedSize = 256 * 256 * 4; // tileSize * tileSize * Float32 bytes
            if (decompressed.buffer.byteLength !== expectedSize) {
                console.warn(`lz4Worker: Decompressed size mismatch for ${key}. Expected ${expectedSize}, got ${decompressed.buffer.byteLength}.`);
                // Return NaN buffer as data is likely corrupt/invalid
                const errorBuffer = new Float32Array(256 * 256).fill(NaN).buffer;
                return { key, buffer: errorBuffer, error: 'Decompressed size mismatch' };
            }


            return { key, buffer: decompressed.buffer }; // Return the ArrayBuffer

        } catch (err) {
            console.error(`lz4Worker: Error processing tile ${key} (${url}):`, err);
            const errorBuffer = new Float32Array(256 * 256).fill(NaN).buffer;
            return { key, buffer: errorBuffer, error: err.message || 'Unknown processing error' };
        }
    });

    const settledResults = await Promise.allSettled(promises);

    // Process results and prepare the response message
    settledResults.forEach(result => {
        if (result.status === 'fulfilled' && result.value !== null) {
            const { key, buffer, error } = result.value; // Get potential error message
            if (key) {
                results[key] = buffer; // Store buffer (data or NaN)
                // Don't transfer NaN buffers if they exist (they might not be transferable or useful to transfer)
                if (buffer && buffer.byteLength === 256 * 256 * 4 /* Check it's valid data */) {
                    transferList.push(buffer);
                }
                // Optionally attach the error to the results map if needed on main thread
                // if (error) results[key+'_error'] = error;
            }
        } else if (result.status === 'rejected') {
            // Log rejection reason, but maybe don't halt everything
            console.error("lz4Worker: Promise rejection during tile processing:", result.reason);
            // Cannot easily associate this with a key here.
        }
    });


    // Send the map of { key: ArrayBuffer | null } back to the main thread
    try {
        // Post the results object (containing buffers or null/NaN buffers)
        self.postMessage({ id, data: { decompressedTiles: results } }, transferList);
    } catch (transferError) {
        console.error(`lz4Worker: Error transferring buffers for message ${id}:`, transferError);
        try {
            // Fallback WITHOUT transfer - send potential error message too
            self.postMessage({ id, error: `Transfer failed: ${transferError.message}` });
        } catch (fallbackError) {
            console.error(`lz4Worker: Fallback postMessage also failed for message ${id}:`, fallbackError);
            // Send minimal error message
            self.postMessage({ id, error: "Critical worker failure." });
        }
    }
};

// Add top-level error handler for the worker itself
self.onerror = function (event) {
    console.error("Unhandled error in lz4Worker global scope:", event.message, event);
    // Prevent default error handling? event.preventDefault();
};

//console.log("lz4Worker.js loaded successfully."); // Log on worker start
