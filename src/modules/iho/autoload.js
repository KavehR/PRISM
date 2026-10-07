/**
 * Auto-load of the bundled IHO S-100 datasets (S-111 + S-102 + S-104) from
 * the PRISM intermediate files in data/IHO/converted/.
 */
import { Dataset } from '../../project/Dataset.js';
import { createLogger } from '../../utils/Logger.js';
import { s111Dataset } from './s111.js';
import { s102Dataset, s104Dataset } from './surfaces.js';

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
    log.info(`Auto-loading IHO S-100: ${s111Files.length} S-111, ${s102Name ? 1 : 0} S-102, ${s104Files.length} S-104`);
    APP.loading.show('Loading IHO S-100 datasets...');

    // S-111 Surface Currents: a vector field whose layer reads the files
    if (s111Files.length) {
        try {
            APP.loading.update('Loading S-111 surface currents...');
            const dataSource = { type: 'grid-files', format: 's111', files: s111Files.map((f) => BASE + f + '.json') };
            await addLayerDataset(APP, s111Dataset(s111Files, { dataSource }));
            log.info(`S-111 auto-loaded: ${s111Files.length} grids`);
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

    // S-104 Water Level: one 2-D field, one grid per file (the layer reads them)
    if (s104Files.length) {
        try {
            APP.loading.update('Loading S-104 water level...');
            const files = await Promise.all(
                s104Files.map(async (f) => ({ name: f, meta: await (await fetch(BASE + f + '.json')).json() }))
            );
            const dataSource = { type: 'grid-files', format: 's104', files: s104Files.map((f) => BASE + f + '.json') };
            await addLayerDataset(APP, s104Dataset(files, { dataSource }));
            log.info(`S-104 auto-loaded: ${files.length} grids`);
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
