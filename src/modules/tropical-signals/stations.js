/**
 * Tropical Signals stations: a dataset per station file (name, place,
 * periods), added to the project once its layer has read the period files.
 * A station named by its file alone (a bundle entry) takes the rest from it.
 */
import { Dataset, DataSpec } from '../../project/Dataset.js';
import { dataUrl } from '../../utils/appUrls.js';
import { createLogger } from '../../utils/Logger.js';

const log = createLogger('TropicalSignals');

/** Folder of the bundled station files. */
export const TS_BASE_PATH = 'data/TS/converted/';

/** The real CIESM stations: [station file, country]. */
const REAL_STATIONS = [
    ['la_spezia_wc.json', 'Italy'],
    ['cavo_greco_wc.json', 'Cyprus'],
    ['qawra_wc.json', 'Malta'],
    ['marsalforn_wc.json', 'Malta'],
    ['qbajjar_wc.json', 'Malta'],
    ['ayvalik_wc.json', 'Turkey'],
    ['bodrum_wc.json', 'Turkey'],
    ['gokceada_wc.json', 'Turkey'],
    ['keldag_wc.json', 'Turkey'],
    ['saros_wc.json', 'Turkey'],
];

const RIBBON_BATCH = 24; // ribbon stations read at once

/**
 * Dataset options of a station from its file.
 * @param {Object} meta - The station file
 * @param {string} jsonFile
 * @param {{basePath?: string, defaultCountry?: string}} [opts]
 */
export function stationDataset(meta, jsonFile, { basePath = TS_BASE_PATH, defaultCountry } = {}) {
    // Outliner period entries
    const hierarchy = {};
    meta.periods.forEach((pm, idx) => {
        hierarchy[pm.periodCode] = {
            label: pm.label,
            layerIndex: idx,
            visible: true,
            frameCount: pm.frameCount,
            firstEpoch: pm.firstEpoch,
            lastEpoch: pm.lastEpoch,
        };
    });
    const first = meta.periods[0]?.firstEpoch || 0;
    const last = meta.periods[meta.periods.length - 1]?.lastEpoch || 0;
    const t = meta.temperature || {};
    return {
        name: meta.station.name,
        dataSpec: DataSpec.TS_WATER_COLUMN,
        dataSource: { type: 'ts-station', jsonFile, basePath },
        dataMetadata: {
            group: meta.group || 'CIESM Tropical Signals',
            subgroup: meta.subgroup || null,
            country: meta.country || defaultCountry || 'Unknown',
            ribbonStation: !!meta.ribbonStation,
            description: `${meta.station.location}, ${meta.numDepths} depths, ${t.unit}`,
            // Temperatures are stored 0..1 over this range
            valueRange: { min: t.normMin ?? 0, max: t.normMax ?? 1 },
            unit: t.unit || '°C',
            marineHeatwave: meta.ribbonStation
                ? { applicable: false, reason: 'Synthetic/CMEMS ribbon projection — not local observations' }
                : {
                      applicable: true,
                      eligible: true,
                      ready: false,
                      variable: 'temperature',
                      units: t.unit || '°C',
                      source: 'CIESM Tropical Signals',
                      reason: 'No documented daily sample preparation or aligned seasonal climatological baseline. TS binary uses global normalization (normMin + norm * (normMax - normMin)); descriptive P90 is not a validated seasonal climatology.',
                  },
        },
        // Hidden until its eye is on; depths not blended; opaque
        visualization: { visible: false, renderMode: 'nearest', opacity: 1 },
        tsMetadata: {
            station: meta.station,
            depths: meta.depths,
            temperature: meta.temperature,
            hierarchy,
            periodCount: meta.periods.length,
            timeRange: { min: first * 1000, max: last * 1000 },
        },
    };
}

/**
 * Load one station: its dataset joins the project once its layer has read
 * the period files.
 * @returns {Promise<string|null>} The dataset id (null when it did not load)
 */
export async function loadStation(APP, jsonFile, defaultCountry, basePath = TS_BASE_PATH) {
    try {
        const res = await fetch(dataUrl(basePath + jsonFile));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const meta = await res.json();
        const dataset = new Dataset(stationDataset(meta, jsonFile, { basePath, defaultCountry }));
        const layer = APP.layers.create(dataset);
        if (!(await layer.ready)) {
            APP.layers.remove(dataset.id);
            throw new Error('period files did not load');
        }
        APP.projectManager.addDataset(dataset);
        return dataset.id;
    } catch (e) {
        log.warn(`TS load failed (${jsonFile}):`, e.message);
        return null;
    }
}

/**
 * The bundled stations: the real ones (config `stations` or the default
 * list), then the ribbon projections listed in ribbon_manifest.json.
 * @param {Object} APP
 * @param {{stations?: string[][]}} [tsConfig]
 */
export async function loadStations(APP, tsConfig) {
    APP.loading?.show('Loading Tropical Signals stations...');
    const real = tsConfig?.stations || REAL_STATIONS;
    for (let i = 0; i < real.length; i++) {
        APP.loading?.update(`Loading real station ${i + 1}/${real.length}...`);
        await loadStation(APP, real[i][0], real[i][1]);
    }

    let ribbon = [];
    try {
        const res = await fetch(dataUrl(TS_BASE_PATH + 'ribbon_manifest.json'));
        if (res.ok) ribbon = (await res.json()).ribbon || [];
    } catch (e) {
        log.warn('ribbon_manifest.json fetch failed, no ribbon stations loaded:', e);
    }
    for (let i = 0; i < ribbon.length; i += RIBBON_BATCH) {
        const slice = ribbon.slice(i, i + RIBBON_BATCH);
        APP.loading?.update(`Loading ribbon ${Math.min(i + RIBBON_BATCH, ribbon.length)}/${ribbon.length}...`);
        await Promise.all(slice.map(([file, country]) => loadStation(APP, file, country)));
    }
    log.info(`TS: ${real.length} real + ${ribbon.length} ribbon stations`);
    APP.loading?.hide();
}

/**
 * Fill a station dataset named by its file alone from that file: name,
 * place, periods, temperatures (the file's country first, then the
 * dataset's).
 * @param {Object} dataset
 * @param {Object} meta - The station file
 */
export function describeStation(dataset, meta) {
    const src = dataset.dataSource || {};
    const own = stationDataset(meta, src.jsonFile, {
        basePath: src.basePath,
        defaultCountry: dataset.dataMetadata?.country,
    });
    dataset.name = own.name;
    Object.assign(dataset.dataMetadata, own.dataMetadata);
    Object.assign(dataset.tsMetadata, own.tsMetadata);
}
