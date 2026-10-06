/**
 * S104Loader.js — Load S-104 Water Level data (PRISM intermediate format).
 *
 * Reads a .bin (Float32 time-series grid) + .json (metadata) pair
 * produced by tools/s100_convert.py.
 *
 * Binary layout: all height frames concatenated (frame0, frame1, ..., frameN).
 * Each frame = nLon * nLat Float32 values.
 *
 * @license MIT
 */

import { createLogger } from '../../utils/Logger.js';

const log = createLogger('S104Loader');

/**
 * Load S-104 water level from a .json metadata file + paired .bin binary.
 * Can load from File objects (local import) or URLs (server-hosted).
 *
 * @param {Object} options
 * @param {File}   [options.jsonFile] — JSON metadata File object
 * @param {File}   [options.binFile]  — Binary data File object
 * @param {string} [options.jsonUrl]  — URL to JSON metadata
 * @param {string} [options.binUrl]   — URL to binary data
 * @returns {Promise<{meta: Object, data: Float32Array}>}
 */
export async function loadS104(options = {}) {
    let meta, data;

    if (options.jsonFile && options.binFile) {
        const jsonText = await options.jsonFile.text();
        meta = JSON.parse(jsonText);
        const binBuffer = await options.binFile.arrayBuffer();
        data = new Float32Array(binBuffer);
    } else if (options.jsonUrl) {
        const jsonResp = await fetch(options.jsonUrl);
        meta = await jsonResp.json();
        const binUrl = options.binUrl || options.jsonUrl.replace('.json', '.bin');
        const binResp = await fetch(binUrl);
        const binBuffer = await binResp.arrayBuffer();
        data = new Float32Array(binBuffer);
    } else {
        throw new Error('S104Loader: provide jsonFile+binFile or jsonUrl');
    }

    const frameSize = meta.grid.nLon * meta.grid.nLat;
    const steps = meta.time.steps;
    const expected = frameSize * steps;

    if (data.length !== expected) {
        log.warn(`Data length ${data.length} != expected ${expected} ` +
            `(${meta.grid.nLon}x${meta.grid.nLat}x${steps})`);
    }

    log.info(`Loaded S-104: ${meta.grid.nLon}x${meta.grid.nLat}, ${steps} steps, ` +
        `height [${meta.height.min.toFixed(1)}, ${meta.height.max.toFixed(1)}]m`);

    return { meta, data };
}

export default { loadS104 };
