/**
 * viewportWorker.js — Extracts viewport subset from world volume data
 * off the main thread. Receives worldData once on init, then processes
 * extract requests each frame during zoom.
 *
 * Protocol:
 *   Main → Worker:
 *     { type:'setWorldData', buffer:ArrayBuffer, worldW, worldH }
 *     { type:'extract', offsetX, offsetY, offsetZ, sizeX, sizeY, sizeZ, seq }
 *     { type:'clear' }
 *   Worker → Main:
 *     { type:'extracted', buffer:ArrayBuffer, seq }
 */
let worldData = null;
let worldW = 0;
let worldH = 0;

self.onmessage = function (e) {
    const msg = e.data;

    if (msg.type === 'setWorldData') {
        worldData = new Float32Array(msg.buffer);
        worldW = msg.worldW;
        worldH = msg.worldH;
        return;
    }

    if (msg.type === 'extract') {
        if (!worldData) return;
        const { offsetX, offsetY, offsetZ, sizeX, sizeY, sizeZ, seq } = msg;
        const needed = sizeX * sizeY * sizeZ;
        const result = new Float32Array(needed);

        for (let z = 0; z < sizeZ; z++) {
            for (let y = 0; y < sizeY; y++) {
                const srcBase = (offsetZ + z) * worldW * worldH + (offsetY + y) * worldW + offsetX;
                const dstBase = z * sizeX * sizeY + y * sizeX;
                for (let x = 0; x < sizeX; x++) {
                    result[dstBase + x] = worldData[srcBase + x] || 0;
                }
            }
        }

        self.postMessage({ type: 'extracted', buffer: result.buffer, seq }, [result.buffer]);
        return;
    }

    if (msg.type === 'clear') {
        worldData = null;
    }
};
