/**
 * S111Loader.js — Load S-111 Surface Current data (PRISM intermediate format).
 *
 * Reads a .bin (Float32 speed+direction time-series) + .json metadata pair.
 * Binary layout: [all speed frames] then [all direction frames].
 *
 * @license MIT
 */

import { createLogger } from '../../utils/Logger.js';
import { S111_SPEED_UNIT } from './s111.js';

const log = createLogger('S111Loader');

/**
 * Load S-111 surface currents from File objects or URLs.
 * @returns {Promise<{meta: Object, speed: Float32Array, direction: Float32Array}>}
 */
export async function loadS111(options = {}) {
    let meta, rawData;

    if (options.jsonFile && options.binFile) {
        meta = JSON.parse(await options.jsonFile.text());
        rawData = new Float32Array(await options.binFile.arrayBuffer());
    } else if (options.jsonUrl) {
        meta = await (await fetch(options.jsonUrl)).json();
        const binUrl = options.binUrl || options.jsonUrl.replace('.json', '.bin');
        rawData = new Float32Array(await (await fetch(binUrl)).arrayBuffer());
    } else {
        throw new Error('S111Loader: provide jsonFile+binFile or jsonUrl');
    }

    const { nLon, nLat } = meta.grid;
    const steps = meta.time.steps;
    const frameSize = nLon * nLat;
    const totalPerField = steps * frameSize;

    // Binary layout: speed frames (steps × nLat × nLon) then direction frames
    const speed = rawData.subarray(0, totalPerField);
    const direction = rawData.subarray(totalPerField, totalPerField * 2);

    const unit = meta.speed.unit || S111_SPEED_UNIT;
    log.info(`Loaded S-111: ${nLon}x${nLat}, ${steps} steps, speed [${meta.speed.min.toFixed(1)}, ${meta.speed.max.toFixed(1)}] ${unit}`);

    return { meta, speed, direction };
}

export default { loadS111 };
