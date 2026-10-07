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
 *
 * Datasets whose type saves itself are not recipe steps: they travel as
 * entries (DatasetEntries.js).
 */

import { DataSpec } from './Dataset.js';
import { typeRegistry } from '../types/TypeRegistry.js';
import { saveEntry, savesItself } from './DatasetEntries.js';

/**
 * Resolve which bundleLoader key created a dataset, or null if it
 * wasn't created by a bundle (e.g. remote stream, user import).
 * @param {Dataset} dataset
 * @returns {string|null}
 */
export function resolveBundleKey(dataset) {
    // Explicit tag wins (future-proofing: bundle loaders can set this)
    if (dataset.dataSource?.bundleKey) return dataset.dataSource.bundleKey;

    // Convert-to-Static GeoJSON downloads have their own load path
    // (file.geojson recipe step). Don't match type='file' alone — that
    // catches volume/DEM datasets loaded from local binary files.
    if (dataset.dataSource?.type === 'file' && dataset.dataSource?.format === 'geojson') return null;

    // Remote-origin datasets are not bundles — unless they've been
    // converted to static (Phase 3 embed). Static datasets keep remoteQuery
    // for Phase 4 round-trip but should resolve to their bundle key.
    if (dataset.dataMetadata?.remoteQuery && dataset.dataSource?.type === 'remote') return null;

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
        // Older files: their coastlines came back with GEBCO's step
        case DataSpec.COASTLINES:
            return 'coastlinesGebco';

        case DataSpec.DEM_TILED: {
            const dp = src.path || src.metadataPath || '';
            const tf = dataset.tileMetadata?.folder || '';
            if (/VGG/i.test(dp) || /VGG/i.test(tf)) return 'vggDem';
            return 'gebco';
        }
        case DataSpec.TRACKING_DATA:
            return 'tracking';

        case DataSpec.S111_CURRENT: {
            const p = [src.basePath, ...(Array.isArray(src.files) ? src.files : [])].join(' ');
            if (/MEDSEA/i.test(p)) {
                if (/3mo/i.test(p)) return 'medseaCurrents3mo';
                if (/hires/i.test(p)) return 'medseaCurrentsHiRes';
                return 'medseaCurrents';
            }
            // The bundled IHO S-111 files (older files: type iho-s111); streams and imports are not bundles
            const bundled = src.type === 'iho-s111' || (src.type === 'grid-files' && src.format === 's111');
            return bundled ? 'ihoS111' : null;
        }
        case DataSpec.OVERLAY_2D:
            // Older files: their IHO surfaces come back with the IHO bundle
            return /^(iho-)?s10[24]$/.test(src.type) || /^s10[24]$/.test(src.format) ? 'iho' : null;

        case DataSpec.TS_WATER_COLUMN:
            return 'tropicalSignals';

        case DataSpec.GEO_TECTONIC: {
            // A WFS feature type is read from its service, not a bundle
            if (dataset.wfsMetadata?.typeName) return null;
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
    // Converted-to-static datasets keep remoteQuery for Phase 4 round-trip
    // but should classify as bundle/import, not remote.
    if (dataset.dataMetadata?.remoteQuery && dataset.dataSource?.type === 'remote') return 'remote';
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
    const datasets = projectManager.getAllDatasets().filter((ds) => !savesItself(ds));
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

    // Pass 2: remote stream steps (currently-remote datasets only).
    // Converted-to-static datasets keep remoteQuery for Phase 4 but
    // are handled by Pass 1 (bundle) — skip them here.
    for (const ds of datasets) {
        if (!ds.dataMetadata?.remoteQuery) continue;
        if (ds.dataSource?.type !== 'remote') continue;
        const q = ds.dataMetadata.remoteQuery;
        const step = {
            step: 'remote.restore',
            datasetId: ds.id,
            name: ds.name,
            query: q,
            embed: options.portable === true,
        };
        recipes.push(step);

        // In portable mode, embed binary data as assets
        if (options.portable) {
            _embedDatasetBinary(ds, step, assetEntries);
        }
    }

    // Pass 2b: GeoJSON local-file datasets (Convert to Static).
    // Download path: lightweight reference (IndexedDB handle or file picker on reload).
    // Embed path: features packed into ZIP asset for self-contained .prism file.
    for (const ds of datasets) {
        if (ds.dataSource?.type !== 'file' || ds.dataSource?.format !== 'geojson') continue;
        const step = {
            step: 'file.geojson',
            datasetId: ds.id,
            name: ds.name,
            layerName: ds.dataMetadata?.geoTectonicLayer || undefined,
            filename: ds.dataSource.path || '',
            dataSpec: ds.dataSpec,
        };
        if (ds.dataSource.embedded && ds._geoJsonFeatures?.length) {
            const json = JSON.stringify({ type: 'FeatureCollection', features: ds._geoJsonFeatures });
            const bytes = new TextEncoder().encode(json);
            const short = ds.id.replace(/-/g, '').slice(0, 12);
            const key = `assets/${short}_geojson.json`;
            assetEntries.push({ key, data: bytes });
            step.assetKey = key;
        }
        recipes.push(step);
    }

    // Pass 3: user import embedding (ALWAYS — original file may be gone)
    for (const ds of datasets) {
        if (ds.dataMetadata?.remoteQuery) continue; // handled above
        if (ds.dataSource?.type === 'file' && ds.dataSource?.format === 'geojson') continue; // handled in Pass 2b
        if (resolveBundleKey(ds)) continue; // bundle data on disk

        const hasBinary = ds._volumeData || ds._streamedFrames?.length > 0;
        if (!hasBinary) continue;

        const step = {
            step: 'import.restore',
            datasetId: ds.id,
            name: ds.name,
            dataSpec: ds.dataSpec,
        };
        recipes.push(step);
        _embedDatasetBinary(ds, step, assetEntries);
    }

    // Pass 4: visibility overrides
    for (const ds of datasets) {
        const visible = ds.visualization?.visible !== false;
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
        // Data its type embeds (local imports; remote data when portable)
        for (const asset of Object.values(saveEntry(ds, { portable })?.assets || {})) bytes += asset.byteLength;
        const hasBinary = ds._volumeData || ds._streamedFrames?.length > 0;

        // Remote data: only in portable mode
        if (portable && ds.dataMetadata?.remoteQuery && hasBinary) {
            bytes += _datasetBinarySize(ds);
        }

        // User imports: always embedded
        if (!ds.dataMetadata?.remoteQuery && !resolveBundleKey(ds) && hasBinary) {
            bytes += _datasetBinarySize(ds);
        }
    }

    // DEFLATE typically achieves ~60% on Float32 data
    const compressed = Math.round(bytes * 0.6);
    return {
        bytes: compressed,
        label: _formatBytes(compressed),
    };
}

function _datasetBinarySize(ds) {
    let size = 0;
    if (ds._streamedFrames?.length > 0) {
        for (const f of ds._streamedFrames) {
            if (f.planarArray) size += f.planarArray.byteLength;
        }
    } else if (ds._volumeData) {
        size += ds._volumeData.byteLength;
    }
    return size;
}

function _formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Embed a dataset's binary data (Float32 volume or streamed frames)
 * into asset entries and annotate the recipe step with references.
 */
function _embedDatasetBinary(ds, step, assetEntries) {
    if (ds._streamedFrames?.length > 0) {
        step.assetFrames = [];
        for (let i = 0; i < ds._streamedFrames.length; i++) {
            const frame = ds._streamedFrames[i];
            if (frame.planarArray) {
                const { assetKey: ak } = _addAsset(assetEntries, ds.id, `frame${i}`, frame.planarArray);
                step.assetFrames.push({ key: ak, timeMs: frame.timeMs });
            }
        }
        if (ds._streamedTimeRange) {
            step.timeRange = {
                min: ds._streamedTimeRange.min,
                max: ds._streamedTimeRange.max,
            };
        }
    } else if (ds._volumeData) {
        const { assetKey: ak } = _addAsset(assetEntries, ds.id, 'data', ds._volumeData);
        step.assetKey = ak;
    }
}

function _addAsset(entries, datasetId, suffix, float32Array) {
    const short = datasetId.replace(/-/g, '').slice(0, 12);
    const key = `assets/${short}_${suffix}.bin`;
    const data = new Uint8Array(float32Array.buffer, float32Array.byteOffset, float32Array.byteLength);
    entries.push({ key, data });
    return { assetKey: key };
}

/**
 * Reconcile saved visualization state onto recipe-created datasets.
 * Recipes create datasets with defaults; this applies the saved overrides.
 * Called after recipe replay completes.
 * @param {import('./ProjectManager.js').ProjectManager} projectManager
 * @param {Array<Object>} savedDatasets — datasets[] from manifest
 */
export function reconcileVizState(projectManager, savedDatasets) {
    if (!savedDatasets?.length) return;

    // Build name→saved and id→saved lookups (recipes create new IDs, so match by name).
    // Also build dataSpec→saved for fallback when names change across versions.
    const byName = new Map();
    const byId = new Map();
    const bySpec = new Map();
    for (const sd of savedDatasets) {
        if (sd.name) byName.set(sd.name, sd);
        if (sd.id) byId.set(sd.id, sd);
        const spec = sd.dataSpec && typeRegistry.resolve(sd.dataSpec);
        if (spec && !bySpec.has(spec)) bySpec.set(spec, sd);
    }

    for (const ds of projectManager.getAllDatasets()) {
        const saved = byId.get(ds.id) || byName.get(ds.name) || bySpec.get(ds.dataSpec);
        if (!saved) continue;

        // Visualization overrides (opacity, renderMode, threshold, etc.)
        if (saved.visualization) {
            // Don't overwrite visibility — recipes handle that
            const { visible: _v, ...vizOverrides } = saved.visualization;
            Object.assign(ds.visualization, vizOverrides);
        }

        // Gradient CSS (volume datasets)
        if (saved.gradientCss) {
            ds._gradientStopsCss = saved.gradientCss;
        }

        // Clipping state
        if (saved.clipping) {
            ds.clipping = {
                geo: { ...ds.clipping.geo, ...saved.clipping.geo },
                depth: { ...ds.clipping.depth, ...saved.clipping.depth },
                allSync: saved.clipping.allSync !== false,
            };
        }

        // Lasso clipping
        if (saved.lassoClipping) {
            ds.lassoClipping = { ...saved.lassoClipping };
        }

        // DEM tile metadata (gradient stops, shading settings)
        if (saved.tileMetadata) {
            Object.assign(ds.tileMetadata, saved.tileMetadata);
        }

        // IHO metadata (gradient stops, layer state)
        if (saved.s111Metadata) Object.assign(ds.s111Metadata, saved.s111Metadata);

        // TS metadata
        if (saved.tsMetadata) Object.assign(ds.tsMetadata, saved.tsMetadata);

        // OGC metadata
        if (saved.wmsMetadata) Object.assign(ds.wmsMetadata, saved.wmsMetadata);
        if (saved.wfsMetadata) Object.assign(ds.wfsMetadata, saved.wfsMetadata);
        if (saved.wcsMetadata) Object.assign(ds.wcsMetadata, saved.wcsMetadata);
        if (saved.sosMetadata) Object.assign(ds.sosMetadata, saved.sosMetadata);

        // Tracking metadata (individual colors, hierarchy)
        if (saved.trackingMetadata) {
            Object.assign(ds.trackingMetadata, saved.trackingMetadata);
        }
    }
}
