/**
 * @module BundledData
 * @description The data shipped with PRISM, known by its source. Bundle
 * loaders, recipe steps and tools find these datasets by where they are
 * read from: the app keeps no ids for them. Plain data, shared with the
 * tests.
 */

/** A frozen pattern: `{ [section]: { [field]: value } }`. */
const by = (section, field, value) => Object.freeze({ [section]: Object.freeze({ [field]: value }) });

/** Each bundled dataset → the dataset fields that identify it. */
export const BUNDLED = Object.freeze({
    uup07: by('dataSource', 'path', 'data/sat_world.bin'),
    gebco: by('dataSource', 'metadataPath', 'data/GEBCO_2026_metadata.json'),
    vgg: by('dataSource', 'metadataPath', 'data/vgg_smooth_Oct16_metadata.json'),
    // The Multi-source Bathymetry Mosaic's EMODnet DTM (Kaveh 2026-11-24; a terrain mosaic's source)
    emodnet: by('dataSource', 'metadataPath', 'data/EMODnet_2024_metadata.json'),
    yelkouan: by('dataSource', 'path', 'data/all-datasets-yelkouans_latest.csv'),
    coastlines: by('dataSource', 'path', 'data/coastlines.json'),
    coastlinesHD: by('dataSource', 'path', 'data/CoastlinesHD/tiles'),
    medsea: by('dataSource', 'path', 'data/MEDSEA/converted'),
    medseaDaily: by('dataSource', 'path', 'data/MEDSEA/converted_daily'),
    medseaDailySalinity: by('dataSource', 'path', 'data/MEDSEA/converted_daily_sal'),
    medseaCurrents: by('dataSource', 'files', ['data/MEDSEA/converted_daily_cur/medsea_currents.json']),
    medseaCurrents3mo: by('dataSource', 'files', ['data/MEDSEA/converted_daily_cur_3mo/medsea_currents.json']),
    medseaCurrentsHiRes: by('dataSource', 'files', ['data/MEDSEA/converted_daily_cur_hires/medsea_currents.json']),
    blueMarble: by('wmsMetadata', 'layerName', 'BlueMarble_ShadedRelief_Bathymetry'),
    // The first station of GEOTRACES GA04N (the others: by their own source)
    geotraces: by('dataSource', 'station', '64PE370-01'),
    // Examples > C3, Marine Litter Drift 2025 (Kaveh 2026-12-03): the run tools/litter writes
    litter: by('dataSource', 'path', 'data/Litter/run/litter_2025.zarr'),
    jellywatch: Object.freeze({
        particleMetadata: Object.freeze({
            runs: Object.freeze({
                path: 'data/JellyWatch/output/{year}/{season}/{mode}/trajectories_{year}_{season}_{mode}.zarr',
            }),
        }),
    }),
    usgsEarthquakes: Object.freeze({
        dataMetadata: Object.freeze({
            remoteQuery: Object.freeze({ baseUrl: 'https://earthquake.usgs.gov/fdsnws/event/1/query' }),
        }),
    }),
});

/** Whether every value of `pattern` sits at the same place in `obj`. */
export function fits(obj, pattern) {
    return Object.entries(pattern).every(([k, v]) => (v && typeof v === 'object' ? fits(obj?.[k], v) : obj?.[k] === v));
}

/**
 * @param {Object} dataset
 * @param {string} key - A BUNDLED key
 * @returns {boolean} Whether the dataset is read from that bundled source
 */
export function isBundled(dataset, key) {
    const pattern = BUNDLED[key];
    if (!pattern) throw new Error(`No bundled data "${key}"`);
    return !!dataset && fits(dataset, pattern);
}

/**
 * @param {Object} dataset
 * @returns {string|null} The BUNDLED key of the source it is read from, null for none
 */
export function bundleKeyOf(dataset) {
    return Object.keys(BUNDLED).find((key) => isBundled(dataset, key)) ?? null;
}

/**
 * @param {Object} projectManager
 * @param {string} key - A BUNDLED key
 * @returns {Object|null} The project's dataset read from that bundled source
 */
export function bundledDataset(projectManager, key) {
    return projectManager.getAllDatasets().find((d) => isBundled(d, key)) ?? null;
}
