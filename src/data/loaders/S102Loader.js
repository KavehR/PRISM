/**
 * S102Loader.js — Load S-102 Bathymetric Surface data (PRISM intermediate format).
 *
 * Reads a .bin (Float32 grid) + .json (metadata) pair produced by tools/s102_convert.py.
 * Returns a structured object that renderers can consume directly.
 *
 * @license MIT
 */

import { createLogger } from '../../utils/Logger.js';

const log = createLogger('S102Loader');

/**
 * Load S-102 bathymetry from a .json metadata file + paired .bin binary.
 * Can load from File objects (local import) or URLs (server-hosted).
 *
 * @param {Object} options
 * @param {File} [options.jsonFile] — JSON metadata File object
 * @param {File} [options.binFile] — Binary data File object
 * @param {string} [options.jsonUrl] — URL to JSON metadata
 * @param {string} [options.binUrl] — URL to binary data
 * @returns {Promise<{meta: Object, data: Float32Array}>}
 */
export async function loadS102(options = {}) {
    let meta, data;

    if (options.jsonFile && options.binFile) {
        // Load from File objects (local folder import)
        const jsonText = await options.jsonFile.text();
        meta = JSON.parse(jsonText);

        const binBuffer = await options.binFile.arrayBuffer();
        data = new Float32Array(binBuffer);
    } else if (options.jsonUrl) {
        // Load from URLs (server-hosted)
        const jsonResp = await fetch(options.jsonUrl);
        meta = await jsonResp.json();

        const binUrl = options.binUrl || options.jsonUrl.replace('.json', '.bin');
        const binResp = await fetch(binUrl);
        const binBuffer = await binResp.arrayBuffer();
        data = new Float32Array(binBuffer);
    } else {
        throw new Error('S102Loader: provide jsonFile+binFile or jsonUrl');
    }

    const expected = meta.grid.nLon * meta.grid.nLat;
    if (data.length !== expected) {
        log.warn(`Data length ${data.length} != expected ${expected} (${meta.grid.nLon}x${meta.grid.nLat})`);
    }

    log.info(`Loaded S-102: ${meta.grid.nLon}x${meta.grid.nLat}, ` +
        `depth [${meta.depth.min.toFixed(1)}, ${meta.depth.max.toFixed(1)}]m, ` +
        `coverage ${(meta.depth.coverage * 100).toFixed(1)}%`);

    return { meta, data };
}

export default { loadS102 };
