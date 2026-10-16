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

/**
 * Dataset options of a station from its file.
 * @param {Object} meta - The station file
 * @param {string} jsonFile
 * @param {{basePath?: string, defaultCountry?: string}} [opts]
 */
export function stationDataset(meta, jsonFile, { basePath = TS_BASE_PATH, defaultCountry } = {}) {
    // Outliner period entries in date order (a file may list them out of order);
    // layerIndex: the period's place in the file
    const hierarchy = {};
    const inOrder = meta.periods.map((pm, idx) => ({ pm, idx })).sort((a, b) => a.pm.firstEpoch - b.pm.firstEpoch);
    for (const { pm, idx } of inOrder) {
        hierarchy[pm.periodCode] = {
            label: pm.label,
            layerIndex: idx,
            visible: true,
            frameCount: pm.frameCount,
            firstEpoch: pm.firstEpoch,
            lastEpoch: pm.lastEpoch,
        };
    }
    // The station's span: its earliest start to its latest end
    const starts = meta.periods.map((pm) => pm.firstEpoch).filter(Number.isFinite);
    const ends = meta.periods.map((pm) => pm.lastEpoch).filter(Number.isFinite);
    const first = starts.length ? Math.min(...starts) : 0;
    const last = ends.length ? Math.max(...ends) : 0;
    const t = meta.temperature || {};
    return {
        name: meta.station.name,
        dataSpec: DataSpec.TS_WATER_COLUMN,
        dataSource: { type: 'ts-station', jsonFile, basePath },
        dataMetadata: {
            group: meta.group || 'CIESM Tropical Signals',
            groupIcon: 'palm',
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

/**
 * A bundle's station list (ribbon_manifest.json: {ribbon: [[file, country],
 * …]}) as bundle entries: each station read from the list's folder.
 * @param {Object} json - The list file
 * @param {{path: string, state?: Object}} list - The bundle's list item
 * @returns {Object[]}
 */
export function stationListEntries(json, { path, state }) {
    const basePath = path.slice(0, path.lastIndexOf('/') + 1);
    return (json.ribbon || []).map(([jsonFile, country]) => ({
        type: DataSpec.TS_WATER_COLUMN,
        source: { dataSource: { type: 'ts-station', jsonFile, basePath }, dataMetadata: { country } },
        state: { ...state },
    }));
}
