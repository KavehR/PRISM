/**
 * TSLoader.js — Loader for Tropical Signals water column binary data
 *
 * Loads the consolidated .json metadata + per-period .bin files
 * produced by tools/ts_convert.py.
 *
 * @license MIT
 */

import { createLogger } from '../../utils/Logger.js';

const log = createLogger('TSLoader');

/**
 * Load the TS metadata JSON
 * @param {string} jsonPath - Path to la_spezia_wc.json
 * @returns {Promise<Object>} metadata
 */
export async function loadTSMetadata(jsonPath) {
    const res = await fetch(jsonPath);
    if (!res.ok) throw new Error(`Failed to load ${jsonPath}: ${res.status}`);
    return res.json();
}

/**
 * Load a single period's binary data
 * @param {string} binPath - Path to the .bin file
 * @returns {Promise<Float32Array>}
 */
export async function loadTSPeriodBin(binPath) {
    const res = await fetch(binPath);
    if (!res.ok) throw new Error(`Failed to load ${binPath}: ${res.status}`);
    const buf = await res.arrayBuffer();
    return new Float32Array(buf);
}
