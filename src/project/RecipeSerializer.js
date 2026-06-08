/**
 * RecipeSerializer.js — Generate recipe steps from live project state.
 *
 * Converts the current set of datasets into an ordered array of recipe
 * steps that RecipeRunner can replay to reconstruct the project.
 *
 * Dataset origin categories:
 *   1. Bundle (local data/) — emits `bundle.<key>` step
 *   2. Remote (remoteQuery)  — emits panel.* steps to re-stream
 *   3. User import           — binary embedded in assets/
 *
 * After all data steps, visibility overrides are emitted for any
 * dataset whose visibility differs from its creation default.
 */

import { DataSpec } from './Dataset.js';

/**
 * Resolve which bundleLoader key created a dataset, or null if it
 * wasn't created by a bundle (e.g. remote stream, user import).
 * @param {Dataset} dataset
 * @returns {string|null}
 */
export function resolveBundleKey(dataset) {
    // Explicit tag wins (future-proofing: bundle loaders can set this)
    if (dataset.dataSource?.bundleKey) return dataset.dataSource.bundleKey;

    // Remote-origin datasets are not bundles
    if (dataset.dataMetadata?.remoteQuery) return null;

    const spec = dataset.dataSpec;
    const src = dataset.dataSource || {};

    switch (spec) {
        case DataSpec.VOLUMETRIC_3D: {
            const p = src.path || src.basePath || '';
            if (/medsea/i.test(p)) {
                if (/daily_sal/i.test(p)) return 'medseaDailySalinity';
                if (/daily/i.test(p)) return 'medseaDaily';
                return 'medsea';
            }
            return 'volume';
        }
        case DataSpec.COASTLINES:
            return 'coastlinesGebco';

        case DataSpec.DEM_TILED: {
            const dp = src.path || src.metadataPath || '';
            const tf = dataset.tileMetadata?.folder || '';
            if (/VGG/i.test(dp) || /VGG/i.test(tf)) return 'vggDem';
            return 'coastlinesGebco';
        }
        case DataSpec.TRACKING_DATA:
            return 'tracking';

        case DataSpec.S111_CURRENT: {
            if (src.type === 'cmems-currents') {
                const bp = src.basePath || '';
                if (/3mo/i.test(bp)) return 'medseaCurrents3mo';
                if (/hires/i.test(bp)) return 'medseaCurrentsHiRes';
                return 'medseaCurrents';
            }
            return 'iho';
        }
        case DataSpec.S102_BATHYMETRY:
        case DataSpec.S104_WATER_LEVEL:
            return 'iho';

        case DataSpec.TS_WATER_COLUMN:
            return 'tropicalSignals';

        case DataSpec.GEO_TECTONIC: {
            const grp = dataset.dataMetadata?.group || '';
            if (/USGS/i.test(grp)) return 'usgsEarthquakes';
            if (/Malo Rio/i.test(grp)) {
                if (/Squalus/i.test(dataset.name)) return 'maloSqualus';
                return 'maloGSA';
            }
            if (src.type === 'geopackage' || src.type === 'local') return 'geoTectonic';
            return 'geoTectonic';
        }
        case DataSpec.WMS_OVERLAY:
            if (/BlueMarble/i.test(dataset.wmsMetadata?.layerName || '')) return 'nasaBlueMarble';
            return null;

        default:
            return null;
    }
}

/**
 * Determine the origin category of a dataset.
 * @param {Dataset} dataset
 * @returns {'bundle'|'remote'|'import'|'unknown'}
 */
export function classifyOrigin(dataset) {
    if (dataset.dataMetadata?.remoteQuery) return 'remote';
    if (resolveBundleKey(dataset)) return 'bundle';
    // User imports have no bundleKey and no remoteQuery
    // They typically have dataSource.type like 'csv', 'shapefile', etc.
    // and were created via File > Import or drag-and-drop
    const srcType = dataset.dataSource?.type;
    if (
        srcType === 'import' ||
        srcType === 'csv' ||
        srcType === 'shapefile' ||
        srcType === 'geojson' ||
        srcType === 'xlsx'
    ) {
        return 'import';
    }
    return 'unknown';
}

/**
 * Build recipe steps from the current project state.
 * @param {import('./ProjectManager.js').ProjectManager} projectManager
 * @param {Object} [options]
 * @param {boolean} [options.portable=false] — embed remote data binary
 * @returns {{ recipes: Array, assetEntries: Array<{key:string, data:Uint8Array}> }}
 */
export function serializeRecipes(projectManager, options = {}) {
    const datasets = projectManager.getAllDatasets();
    const recipes = [];
    const assetEntries = [];
    const emittedBundles = new Set();

    // Pass 1: bundle steps (deduplicated — one step per bundle key)
    for (const ds of datasets) {
        const key = resolveBundleKey(ds);
        if (key && !emittedBundles.has(key)) {
            emittedBundles.add(key);
            recipes.push({ step: `bundle.${key}` });
        }
    }

    // Pass 2: remote stream steps (remoteQuery datasets)
    for (const ds of datasets) {
        if (!ds.dataMetadata?.remoteQuery) continue;
        const q = ds.dataMetadata.remoteQuery;
        recipes.push({
            step: 'remote.restore',
            datasetId: ds.id,
            name: ds.name,
            query: q,
            embed: options.portable === true,
        });

        // In portable mode, embed binary data as assets
        if (options.portable && ds._streamedFrames?.length > 0) {
            for (let i = 0; i < ds._streamedFrames.length; i++) {
                const frame = ds._streamedFrames[i];
                if (frame.planarArray) {
                    const { assetKey: ak } = _addAsset(assetEntries, ds.id, `frame${i}`, frame.planarArray);
                    // Mark the recipe step with asset references
                    if (!recipes[recipes.length - 1].assetFrames) {
                        recipes[recipes.length - 1].assetFrames = [];
                    }
                    recipes[recipes.length - 1].assetFrames.push({
                        key: ak,
                        timeMs: frame.timeMs,
                    });
                }
            }
            if (ds._streamedTimeRange) {
                recipes[recipes.length - 1].timeRange = {
                    min: ds._streamedTimeRange.min,
                    max: ds._streamedTimeRange.max,
                };
            }
        } else if (options.portable && ds._volumeData) {
            const { assetKey: ak } = _addAsset(assetEntries, ds.id, 'data', ds._volumeData);
            recipes[recipes.length - 1].assetKey = ak;
        }
    }

    // Pass 3: visibility overrides
    for (const ds of datasets) {
        const visible = ds.visualization?.visible !== false;
        // Emit visibility step for every dataset so load reproduces exact state.
        // RecipeRunner's dataset.setVisibility is a no-op if dataset not found.
        recipes.push({
            step: 'dataset.setVisibility',
            name: ds.name,
            visible,
        });
    }

    return { recipes, assetEntries };
}

/**
 * Estimate the ZIP file size for the save dialog.
 * @param {import('./ProjectManager.js').ProjectManager} projectManager
 * @param {boolean} portable
 * @returns {{ bytes: number, label: string }}
 */
export function estimateSize(projectManager, portable) {
    let bytes = 2048; // manifest overhead
    const datasets = projectManager.getAllDatasets();

    for (const ds of datasets) {
        bytes += 512; // per-dataset metadata overhead

        if (portable && ds.dataMetadata?.remoteQuery) {
            if (ds._streamedFrames?.length > 0) {
                for (const f of ds._streamedFrames) {
                    if (f.planarArray) bytes += f.planarArray.byteLength;
                }
            } else if (ds._volumeData) {
                bytes += ds._volumeData.byteLength;
            }
        }
    }

    // DEFLATE typically achieves ~60% on Float32 data
    const compressed = Math.round(bytes * 0.6);
    return {
        bytes: compressed,
        label: _formatBytes(compressed),
    };
}

function _formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function _addAsset(entries, datasetId, suffix, float32Array) {
    const short = datasetId.replace(/-/g, '').slice(0, 12);
    const key = `assets/${short}_${suffix}.bin`;
    const data = new Uint8Array(float32Array.buffer, float32Array.byteOffset, float32Array.byteLength);
    entries.push({ key, data });
    return { assetKey: key };
}
