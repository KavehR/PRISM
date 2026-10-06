/**
 * Auto-load of the bundled IHO S-100 datasets (S-111 + S-102 + S-104) from
 * the PRISM intermediate files in data/IHO/converted/.
 */
import { createLogger } from '../../utils/Logger.js';
import { loadS102 } from './S102Loader.js';
import { loadS104 } from './S104Loader.js';
import { s111DatasetOptions } from './s111.js';
import { createBathyGradientTexture, createWaterLevelGradientTexture } from './ramps.js';

const log = createLogger('IHOAutoLoad');

/**
 * @param {Object} APP
 * @param {{basePath?: string, s111?: string[], s104?: string[], s102?: string}} [ihoConfig]
 */
export async function loadIHO(APP, ihoConfig) {
    const BASE = ihoConfig?.basePath || 'data/IHO/converted/';
    const s111Files = ihoConfig?.s111 || [];
    const s104Files = ihoConfig?.s104 || [];
    const s102Name = ihoConfig?.s102 || 's102_bathy';
    const s111Renderer = APP.s111Renderer;
    const ihoMgr = APP.ihoSurfaceManager;
    log.info(`Auto-loading IHO S-100: ${s111Files.length} S-111, 1 S-102, ${s104Files.length} S-104`);
    APP.loading.show('Loading IHO S-100 datasets...');

    // S-111 Surface Currents (load in parallel batches of 10)
    try {
        s111Renderer.clearLayers();
        APP.loading.update('Loading S-111 surface currents...');
        const BATCH = 10;
        for (let i = 0; i < s111Files.length; i += BATCH) {
            const batch = s111Files.slice(i, i + BATCH);
            const results = await Promise.all(
                batch.map(async (f) => {
                    const [meta, buf] = await Promise.all([
                        fetch(BASE + f + '.json').then((r) => r.json()),
                        fetch(BASE + f + '.bin').then((r) => r.arrayBuffer()),
                    ]);
                    const f32 = new Float32Array(buf);
                    const frameSize = meta.grid.nLon * meta.grid.nLat;
                    const steps = meta.time.steps;
                    return {
                        meta,
                        speed: f32.subarray(0, steps * frameSize),
                        direction: f32.subarray(steps * frameSize),
                        name: f,
                    };
                })
            );
            for (const r of results) s111Renderer.visualize(r.meta, r.speed, r.direction, r.name);
        }
        s111Renderer.finalizeImport(
            s111Renderer.layers.map((l) => ({
                meta: l.meta,
                speed: null,
                direction: null,
                candidate: { name: l.candidateName },
            })),
            s111DatasetOptions(s111Renderer.layers)
        );
        APP.navigationHelpers?.updateGoToBar();
        log.info(`S-111 auto-loaded: ${s111Renderer.layers.length} layers`);
    } catch (e) {
        log.warn('S-111 autoload failed:', e.message, e);
    }

    // S-102 Bathymetry
    try {
        APP.loading.update('Loading S-102 bathymetry...');
        const s102 = await loadS102({ jsonUrl: BASE + s102Name + '.json' });
        ihoMgr.visualizeS102(s102.meta, s102.data, createBathyGradientTexture);
        ihoMgr.finalizeS102Import(s102.meta);
        log.info('S-102 auto-loaded');
    } catch (e) {
        log.warn('S-102 autoload failed:', e.message, e);
    }

    // S-104 Water Level
    try {
        APP.loading.update('Loading S-104 water level...');
        ihoMgr.clearS104Layers();
        for (const f of s104Files) {
            const result = await loadS104({ jsonUrl: BASE + f + '.json' });
            ihoMgr.visualizeS104(result.meta, result.data, f, createWaterLevelGradientTexture);
        }
        ihoMgr.finalizeS104Import();
        log.info(`S-104 auto-loaded: ${ihoMgr.s104Layers.length} layers`);
    } catch (e) {
        log.warn('S-104 autoload failed:', e.message, e);
    }

    APP.loading.hide();
}
