/**
 * Auto-load of the bundled IHO S-100 datasets (S-111 + S-102 + S-104) from
 * the PRISM intermediate files in data/IHO/converted/.
 */
import { Dataset } from '../../project/Dataset.js';
import { createLogger } from '../../utils/Logger.js';
import { loadS104 } from './S104Loader.js';
import { s111DatasetOptions } from './s111.js';
import { createWaterLevelGradientTexture } from './ramps.js';
import { s102Dataset } from './surfaces.js';

const log = createLogger('IHOAutoLoad');

/**
 * Load the configured parts: `s111` and `s104` file lists, `s102` file name
 * (default 's102_bathy'; null skips it).
 * @param {Object} APP
 * @param {{basePath?: string, s111?: string[], s104?: string[], s102?: string|null, s102Description?: string}} [ihoConfig]
 */
export async function loadIHO(APP, ihoConfig) {
    const BASE = ihoConfig?.basePath || 'data/IHO/converted/';
    const s111Files = ihoConfig?.s111 || [];
    const s104Files = ihoConfig?.s104 || [];
    const s102Name = ihoConfig?.s102 === undefined ? 's102_bathy' : ihoConfig.s102;
    const s111Renderer = APP.s111Renderer;
    const ihoMgr = APP.ihoSurfaceManager;
    log.info(`Auto-loading IHO S-100: ${s111Files.length} S-111, ${s102Name ? 1 : 0} S-102, ${s104Files.length} S-104`);
    APP.loading.show('Loading IHO S-100 datasets...');

    // S-111 Surface Currents (load in parallel batches of 10)
    if (s111Files.length) {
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
    }

    // S-102 Bathymetry: a 2-D field whose layer reads the grid files
    if (s102Name) {
        try {
            APP.loading.update('Loading S-102 bathymetry...');
            const options = s102Dataset({
                description: ihoConfig?.s102Description,
                dataSource: { type: 'grid-files', format: 's102', files: [BASE + s102Name + '.json'] },
            });
            await addLayerDataset(APP, options);
            log.info('S-102 auto-loaded');
        } catch (e) {
            log.warn('S-102 autoload failed:', e.message, e);
        }
    }

    // S-104 Water Level
    if (s104Files.length) {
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
    }

    APP.loading.hide();
}

/** Add a dataset once its layer has drawn the data. */
async function addLayerDataset(APP, options) {
    const dataset = new Dataset(options);
    const layer = APP.layers.create(dataset);
    if (!(await (layer?.ready ?? true))) {
        APP.layers.remove(dataset.id);
        throw new Error(`${dataset.name}: data did not load`);
    }
    APP.projectManager.addDataset(dataset);
    return dataset;
}
