/**
 * RecipeRunner.js — Declarative example runtime.
 *
 * An "example" is a `data/examples/<key>.prism` JSON file with shape:
 *
 *     {
 *       "version":   "1.0.0",
 *       "format":    "prism-example/v1",
 *       "metadata":  { "name": "...", "description": "..." },
 *       "boot":      "bare" | "minimal" | "full" | undefined,
 *       "datasets":  [],
 *       "recipes":   [ { "step": "...", ... }, ... ]
 *     }
 *
 * `boot` is consumed by the action handler in prism-app.html: when it
 * differs from the current `AUTOLOAD_MODE`, the handler navigates to
 * `?example=<key>` so the recipe runs against the requested boot. When
 * absent or matching, the recipe runs in-place against current state.
 *
 * `recipes` is an array of typed steps the runtime walks sequentially.
 * Each `panel.*` step has an *implicit wait* baked in (e.g. setProtocol
 * waits for the adapter to swap, setDataset waits for extents to
 * populate). Override per-step via `timeoutMs` or skip via `wait: false`.
 *
 * Step types:
 *   panel.openRemoteData                                     — show panel + 200ms settle
 *   panel.setProtocol  { value }                             — protocol dropdown + adapter swap
 *   panel.setServer    { value }                             — server dropdown (custom URL when value === '__custom__')
 *   panel.setCustomUrl { url }                               — fill custom URL + Enter + dataset list populates
 *   panel.setDataset   { id, expectCurrents? }               — dataset dropdown + extents settle
 *   panel.setParameter { id }                                — parameter dropdown
 *   panel.setExtents   { lat?, lon?, depth? }                — write _extentValues (lat/lon/depth = {min,max} or [lo,hi])
 *   panel.setTimeRange { start, end }                        — write start/end ISO date inputs + reposition handles
 *   panel.setStatus    { message, level? }                   — panel status line
 *   bundle.<name>                                            — invoke APP.bundleLoaders[name]() (idempotent)
 *   dataset.setVisibility { name, visible }                  — find dataset by name, toggle visibility
 *   viewport.setGeo    { lat:{min,max}, lon:{min,max} }      — set viewport geographic bounds
 *   loading.show       { message? }                          — global loading overlay
 *   loading.hide                                             — hide overlay
 *   delay              { ms }                                — sleep
 *
 * Adding a new bundle: register in APP.bundleLoaders — no RecipeRunner edit needed.
 * Adding a new step type: extend `dispatchStep` below and document it
 * in this header. Adding a new wait predicate: bake it into the step
 * type that semantically owns it (e.g. setDataset's extents wait).
 *
 * @license MIT
 */

import { createLogger } from '../../utils/Logger.js';

const log = createLogger('RecipeRunner');

export const EXAMPLE_FORMAT = 'prism-example/v1';

const DEFAULT_TIMEOUTS = {
    'panel.setProtocol': 5000,
    'panel.setServer': 3000,
    'panel.setCustomUrl': 20000,
    'panel.setDataset': 30000,
    'panel.setParameter': 3000,
};

/**
 * Fetch and validate an example file.
 * @param {string} key — file basename, e.g. "hycom-uv3z" → data/examples/hycom-uv3z.prism
 * @returns {Promise<object>}
 */
export async function loadExampleFile(key) {
    if (!key || typeof key !== 'string') throw new Error('loadExampleFile: key must be a non-empty string');
    const url = `data/examples/${encodeURIComponent(key)}.prism`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Example file not found: ${url} (HTTP ${res.status})`);
    let data;
    try {
        data = await res.json();
    } catch (e) {
        throw new Error(`Example file is not valid JSON: ${url} (${e.message})`);
    }
    // Accept prism-project/v1, prism-project/v2, and legacy prism-example/v1
    const fmt = data.format;
    if (fmt && fmt !== 'prism-project/v1' && fmt !== 'prism-project/v2' && fmt !== EXAMPLE_FORMAT) {
        throw new Error(`Unsupported .prism format: ${url} (format=${fmt})`);
    }
    return data;
}

/**
 * Run an example end-to-end. Re-entry guarded — a second concurrent
 * invocation logs a warning and returns immediately.
 * @param {object} APP
 * @param {object} exampleData — parsed `prism-example/v1` JSON
 */
export async function runExample(APP, exampleData) {
    if (APP._exampleRunning) {
        log.warn('Example already running; ignoring duplicate invocation');
        return;
    }
    APP._exampleRunning = true;
    let didShowLoading = false;
    try {
        const recipes = Array.isArray(exampleData?.recipes) ? exampleData.recipes : [];
        log.info(`Running example "${exampleData?.metadata?.name || '<unnamed>'}" (${recipes.length} steps)`);
        for (let i = 0; i < recipes.length; i++) {
            const step = recipes[i];
            if (step?.step === 'loading.show') didShowLoading = true;
            try {
                await dispatchStep(APP, step);
            } catch (err) {
                throw new Error(`Recipe step #${i} (${step?.step || 'unknown'}) failed: ${err.message}`);
            }
        }
        log.info('Example complete');
    } finally {
        // Failsafe: if a recipe throws before its loading.hide step, the
        // overlay would otherwise stick. Hide it on the way out.
        if (didShowLoading && typeof APP.loading?.hide === 'function') {
            APP.loading.hide();
        }
        APP._exampleRunning = false;
    }
}

async function dispatchStep(APP, step) {
    if (!step || typeof step.step !== 'string') {
        throw new Error('Step is missing a "step" string field');
    }

    // bundle.* — registry lookup against APP.bundleLoaders.
    // Adding a new bundle = register the loader, done. No switch case needed.
    if (step.step.startsWith('bundle.')) {
        return bundleStep(APP, step.step.slice(7));
    }

    switch (step.step) {
        case 'panel.openRemoteData':
            return panelOpenRemoteData(APP, step);
        case 'panel.setProtocol':
            return panelSetProtocol(APP, step);
        case 'panel.setServer':
            return panelSetServer(APP, step);
        case 'panel.setCustomUrl':
            return panelSetCustomUrl(APP, step);
        case 'panel.setDataset':
            return panelSetDataset(APP, step);
        case 'panel.setParameter':
            return panelSetParameter(APP, step);
        case 'panel.setExtents':
            return panelSetExtents(APP, step);
        case 'panel.setTimeRange':
            return panelSetTimeRange(APP, step);
        case 'panel.setStatus':
            return panelSetStatus(APP, step);
        case 'gebco.setOpacity':
            if (APP.demRendererGEBCO) {
                APP.demRendererGEBCO.settings.opacity = step.value ?? 1;
                APP.demRendererGEBCO.renderTiles?.();
            }
            return;
        case 'dataset.setVisibility':
            return datasetSetVisibility(APP, step);
        case 'viewport.setGeo':
            return viewportSetGeo(APP, step);
        case 'camera.animate':
            return cameraAnimate(APP, step);
        case 'camera.setOrtho':
            return cameraSetOrtho(APP, step);
        case 'remote.restore':
            return remoteRestore(APP, step);
        case 'file.geojson':
            return fileGeojson(APP, step);
        case 'import.restore':
            return importRestore(APP, step);
        case 'loading.show':
            return loadingShow(APP, step);
        case 'loading.hide':
            return loadingHide(APP);
        case 'delay':
            return sleep(step.ms ?? 100);
        default:
            throw new Error(`Unknown step type: ${step.step}`);
    }
}

// ────────────────────────────────────────────────────────────────────
// Helpers
// ────────────────────────────────────────────────────────────────────

function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(predicate, timeoutMs, label) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        try {
            const v = predicate();
            if (v) return v;
        } catch (_) {
            // Predicates probe internal state that may not exist yet —
            // swallow and retry until timeout.
        }
        await sleep(100);
    }
    throw new Error(`Timed out waiting for ${label} (${timeoutMs}ms)`);
}

function setSelect(select, value) {
    if (!select) throw new Error('setSelect: select element is null');
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return select.value;
}

function getRemotePanel(APP) {
    const panel = APP?.remoteDataPanel;
    if (!panel) throw new Error('Remote Data Stream panel not initialised');
    return panel;
}

// ────────────────────────────────────────────────────────────────────
// panel.* steps
// ────────────────────────────────────────────────────────────────────

async function panelOpenRemoteData(APP, step) {
    const panel = getRemotePanel(APP);
    if (typeof panel.show === 'function') panel.show();
    await sleep(step.settleMs ?? 200);
}

async function panelSetProtocol(APP, step) {
    const panel = getRemotePanel(APP);
    const select = panel._protocolSection?.select;
    if (!select) throw new Error('Protocol dropdown not available (panel._protocolSection.select)');
    if (!step.value) throw new Error('panel.setProtocol requires `value`');
    setSelect(select, step.value);
    if (step.wait === false) return;
    const expected = step.adapterName || step.value;
    await waitFor(
        () => {
            const name = panel._adapter?.name;
            if (!name) return false;
            return name === expected || name.toLowerCase() === String(expected).toLowerCase();
        },
        step.timeoutMs ?? DEFAULT_TIMEOUTS['panel.setProtocol'],
        `protocol "${expected}" adapter active`
    );
}

async function panelSetServer(APP, step) {
    const panel = getRemotePanel(APP);
    const select = panel._serverSection?.select;
    if (!select) throw new Error('Server dropdown not available (panel._serverSection.select)');
    if (typeof step.value !== 'string') throw new Error('panel.setServer requires `value`');
    setSelect(select, step.value);
    if (step.wait === false) return;
    if (step.value === '__custom__') {
        await waitFor(
            () => panel._customUrlInput && getComputedStyle(panel._customUrlInput).display !== 'none',
            step.timeoutMs ?? DEFAULT_TIMEOUTS['panel.setServer'],
            'custom URL input visible'
        );
    }
}

async function panelSetCustomUrl(APP, step) {
    const panel = getRemotePanel(APP);
    const input = panel._customUrlInput;
    if (!input) throw new Error('Custom URL input not available (panel._customUrlInput)');
    const url = step.url ?? step.value;
    if (typeof url !== 'string' || !url) throw new Error('panel.setCustomUrl requires `url`');
    input.value = url;
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    if (step.wait === false) return;
    await waitFor(
        () => {
            if (Array.isArray(panel._datasets) && panel._datasets.some((d) => d.id === url)) return true;
            const sel = panel._datasetSection?.select;
            if (!sel) return false;
            if (sel.value === url) return true;
            for (const opt of sel.options || []) {
                if (opt.value === url) return true;
            }
            return false;
        },
        step.timeoutMs ?? DEFAULT_TIMEOUTS['panel.setCustomUrl'],
        'dataset list populated from custom URL'
    );
}

async function panelSetDataset(APP, step) {
    const panel = getRemotePanel(APP);
    const select = panel._datasetSection?.select;
    if (!select) throw new Error('Dataset dropdown not available (panel._datasetSection.select)');
    const id = step.id ?? step.value;
    if (typeof id !== 'string' || !id) throw new Error('panel.setDataset requires `id`');
    setSelect(select, id);
    if (step.wait === false) return;
    await waitFor(
        () => {
            if (step.expectCurrents) {
                return !!panel._currentsPair && Object.keys(panel._extents || {}).length >= 3;
            }
            const hasParams = Array.isArray(panel._parameters) && panel._parameters.length > 0;
            const hasExtents = panel._extents && Object.keys(panel._extents).length >= 2;
            return hasParams && hasExtents;
        },
        step.timeoutMs ?? DEFAULT_TIMEOUTS['panel.setDataset'],
        `dataset "${id}" parameters + extents ready`
    );
}

async function panelSetParameter(APP, step) {
    const panel = getRemotePanel(APP);
    const select = panel._paramSection?.select;
    if (!select) throw new Error('Parameter dropdown not available (panel._paramSection.select)');
    const id = step.id ?? step.value;
    if (typeof id !== 'string' || !id) throw new Error('panel.setParameter requires `id`');
    setSelect(select, id);
    if (step.wait === false) return;
    await waitFor(
        () => panel._selectedParameter?.id === id,
        step.timeoutMs ?? DEFAULT_TIMEOUTS['panel.setParameter'],
        `parameter "${id}" selected`
    );
}

function panelSetExtents(APP, step) {
    const panel = getRemotePanel(APP);
    if (!panel._extentValues) panel._extentValues = {};
    const setAxis = (key, range) => {
        if (range == null) return;
        let min, max;
        if (Array.isArray(range)) {
            [min, max] = range;
        } else if (typeof range === 'object') {
            min = range.min;
            max = range.max;
        }
        if (Number.isFinite(min) && Number.isFinite(max)) {
            panel._extentValues[key] = { min, max };
        } else {
            log.warn(`panel.setExtents: ignoring ${key} — min/max not finite (${JSON.stringify(range)})`);
        }
    };
    setAxis('lat', step.lat);
    setAxis('lon', step.lon);
    setAxis('depth', step.depth);
    if (typeof panel._refreshExtentSliders === 'function') panel._refreshExtentSliders();
}

function panelSetTimeRange(APP, step) {
    const panel = getRemotePanel(APP);
    if (panel._timeStart?.input && step.start) panel._timeStart.input.value = step.start;
    if (panel._timeEnd?.input && step.end) panel._timeEnd.input.value = step.end;
    if (typeof panel._positionTimeHandles === 'function') panel._positionTimeHandles();
}

function panelSetStatus(APP, step) {
    const panel = getRemotePanel(APP);
    if (typeof panel._setStatus === 'function') {
        panel._setStatus(step.message ?? '', step.level ?? 'info');
    }
}

// ────────────────────────────────────────────────────────────────────
// dataset.* steps
// ────────────────────────────────────────────────────────────────────

function datasetSetVisibility(APP, step) {
    const name = step.name;
    const id = step.id;
    if (!name && !id) {
        log.warn('dataset.setVisibility: missing `name` or `id`');
        return;
    }
    const visible = step.visible !== false;
    const pm = APP.projectManager;
    if (!pm) {
        log.warn('dataset.setVisibility: projectManager not available');
        return;
    }
    const all = typeof pm.getAllDatasets === 'function' ? pm.getAllDatasets() : [];
    const ds = id ? all.find((d) => d.id === id) : all.find((d) => d.name === name);
    if (!ds) {
        log.warn(`dataset.setVisibility: dataset "${name}" not found, skipping`);
        return;
    }
    ds.setVisible(visible);
}

// ────────────────────────────────────────────────────────────────────
// viewport.* steps
// ────────────────────────────────────────────────────────────────────

function viewportSetGeo(APP, step) {
    const vm = APP.viewportManager;
    if (typeof vm?.setViewportFromGeo !== 'function') {
        log.warn('viewport.setGeo: viewportManager.setViewportFromGeo not available');
        return;
    }
    const lat = step.lat || {};
    const lon = step.lon || {};
    vm.setViewportFromGeo(lon.min ?? -180, lon.max ?? 180, lat.min ?? -90, lat.max ?? 90);
    // Sync mesh positions + layer transforms without re-extracting the
    // volume texture (recreateTexture would overwrite MEDSEA slot textures
    // with worldData). updateMeshScale positions regional volumes correctly.
    if (typeof vm.updateMeshScale === 'function') vm.updateMeshScale();
    if (vm.onViewportChanged) vm.onViewportChanged();
    APP.updateDEMTrackingPosition?.();
}

// ────────────────────────────────────────────────────────────────────
// camera.* steps
// ────────────────────────────────────────────────────────────────────

async function cameraAnimate(APP, step) {
    const animate = APP.animateCameraTo;
    if (typeof animate !== 'function') {
        log.warn('camera.animate: animateCameraTo not available');
        return;
    }
    const pos = step.position;
    const tgt = step.target;
    const up = step.up;
    if (!pos) {
        log.warn('camera.animate: missing position');
        return;
    }
    const THREE = await import('three');
    const opts = {
        position: new THREE.Vector3(pos[0], pos[1], pos[2]),
        duration: step.duration ?? 400,
    };
    if (tgt) opts.target = new THREE.Vector3(tgt[0], tgt[1], tgt[2]);
    if (up) opts.up = new THREE.Vector3(up[0], up[1], up[2]);
    if (step.enableRotate !== undefined) opts.enableRotate = step.enableRotate;
    await new Promise((resolve) => {
        opts.onComplete = resolve;
        animate(opts);
    });
}

function cameraSetOrtho(APP, step) {
    const enabled = step.enabled !== false;
    if (typeof APP.setOrthographicMode === 'function') {
        APP.setOrthographicMode(enabled);
    }
}

// ────────────────────────────────────────────────────────────────────
// bundle.* steps — async dataset orchestrators registered on APP.bundleLoaders
// ────────────────────────────────────────────────────────────────────

async function bundleStep(APP, name) {
    const loader = APP.bundleLoaders?.[name];
    if (typeof loader !== 'function') {
        throw new Error(`APP.bundleLoaders.${name} not registered`);
    }
    await loader();
}

// ────────────────────────────────────────────────────────────────────
// remote.restore — re-stream or restore embedded remote dataset
// ────────────────────────────────────────────────────────────────────

async function remoteRestore(APP, step) {
    // If embedded binary data was unpacked from ZIP assets, restore it
    // directly into a dataset without re-streaming.
    if (step._assetData || step._assetFrameData) {
        log.info(`Restoring embedded remote dataset: ${step.name}`);
        // The dataset was already created by the datasets[] array in the
        // manifest. Just attach the binary data to it.
        const pm = APP.projectManager;
        const ds = pm ? pm.getAllDatasets().find((d) => d.name === step.name || d.id === step.datasetId) : null;
        if (ds) {
            if (step._assetFrameData) {
                ds._streamedFrames = step._assetFrameData
                    .filter((f) => f.data)
                    .map((f) => ({
                        planarArray: f.data,
                        planarTexture: null,
                        timeMs: f.timeMs,
                    }));
                ds._streamedTimeRange = step.timeRange || null;
                ds._isLoaded = true;
            } else if (step._assetData) {
                ds._volumeData = step._assetData;
                ds._isLoaded = true;
            }
        }
        return;
    }

    // No embedded data — re-stream from the stored query.
    if (!step.query) {
        log.warn(`Remote dataset "${step.name}" has no stored query — cannot re-stream`);
        return;
    }
    const panel = APP?.remoteDataPanel;
    if (!panel || typeof panel.restoreFromQuery !== 'function') {
        log.warn(`Remote dataset "${step.name}" needs re-stream but panel unavailable`);
        return;
    }

    // Remove the pre-deserialized stub dataset (created by _loadProjectV2's
    // deserialize pass). _finalizeStream will create a fresh dataset with
    // actual data — keeping the stub would leave a duplicate in the Outliner.
    const pm = APP.projectManager;
    if (pm) {
        const stub = pm.getAllDatasets().find((d) => d.name === step.name || d.id === step.datasetId);
        if (stub && !stub._volumeData && !stub._streamedFrames?.length) {
            pm.removeDataset(stub.id);
        }
    }

    log.info(`Re-streaming remote dataset: ${step.name}`);
    try {
        const dataset = await panel.restoreFromQuery(step.query);
        if (dataset) {
            log.info(`Re-stream complete: ${dataset.name}`);
        } else {
            log.warn(`Re-stream for "${step.name}" produced no dataset (server down or data unavailable)`);
        }
    } catch (err) {
        log.warn(`Re-stream failed for "${step.name}":`, err.message || err);
    }
}

// ────────────────────────────────────────────────────────────────────
// file.geojson — load GeoJSON from a local file (Convert to Static)
// ────────────────────────────────────────────────────────────────────

async function fileGeojson(APP, step) {
    const { datasetId, name, filename, assetKey } = step;

    APP.loading?.show?.(`Loading local file: ${filename || name}...`);
    try {
        let features = null;

        // Priority 1: embedded asset in the .prism ZIP
        if (assetKey && step._assetData) {
            try {
                const text = new TextDecoder().decode(step._assetData);
                const json = JSON.parse(text);
                features = json.features || [];
                log.info(`file.geojson: loaded ${features.length} features from embedded asset`);
            } catch (e) {
                log.warn(`file.geojson: embedded asset parse failed, falling back:`, e.message);
            }
        }

        // Priority 2: pre-deserialized dataset may already have features cached
        if (!features?.length) {
            const pm = APP.projectManager;
            const existingDs = pm?.getAllDatasets().find((d) => d.id === datasetId || d.name === name);
            if (existingDs?._geoJsonFeatures?.length) {
                features = existingDs._geoJsonFeatures;
                log.info(`file.geojson: using cached features from dataset`);
            }
        }

        // Priority 3: IndexedDB handle or file picker
        if (!features?.length && APP._readGeoJsonFile) {
            features = await APP._readGeoJsonFile(datasetId, filename);
        }
        if (!features?.length) {
            log.warn(`file.geojson: no features loaded for "${name}" — skipped`);
            return;
        }

        // Find the pre-deserialized dataset from the manifest
        const pm = APP.projectManager;
        const ds = pm?.getAllDatasets().find((d) => d.id === datasetId || d.name === name);

        // Feed to GeoTectonicRenderer
        const gtr = APP.geoTectonicRenderer;
        if (gtr) {
            if (!gtr.groupPlanar.parent) {
                gtr.addToScene(APP.scene);
                gtr.setProjection(APP.currentProjection || 'planar');
            }
            if (APP.viewportManager && !gtr._viewport) {
                const { scaleX, scaleZ, lonRange, latRange } = APP.viewportManager.getSubRectDims();
                const center = APP.viewportManager.getStableGeoCenter();
                gtr.setViewport(
                    center.lon - lonRange / 2,
                    center.lon + lonRange / 2,
                    center.lat - latRange / 2,
                    center.lat + latRange / 2,
                    new THREE.Vector3(scaleX, 1, scaleZ)
                );
            }
            const layerName =
                step.layerName || ds?.dataMetadata?.geoTectonicLayer || name || `GeoJSON (${features.length})`;
            await gtr.loadLayerFromData(layerName, { geomType: 'Point', features });
            APP._geoTectonicLayerMap = APP._geoTectonicLayerMap || {};
            if (ds) {
                APP._geoTectonicLayerMap[ds.id] = layerName;
                ds._geoJsonFeatures = features;
            }
            // Wire up the timeline dot-reveal + volume ripple adapter
            APP._ensureGeoTectonicTimelineAdapter?.();
        }
        log.info(`file.geojson loaded: ${name} (${features.length} features)`);
    } catch (err) {
        log.warn(`file.geojson failed for "${name}":`, err.message || err);
    } finally {
        APP.loading?.hide?.();
    }
}

// ────────────────────────────────────────────────────────────────────
// import.restore — restore user-imported dataset from embedded assets
// ────────────────────────────────────────────────────────────────────

function importRestore(APP, step) {
    // Find the dataset in the manifest's datasets[] (deserialized during load).
    // User imports are in the datasets array with their full metadata — they
    // just need their binary data re-attached from ZIP assets.
    const pm = APP.projectManager;
    const ds = pm ? pm.getAllDatasets().find((d) => d.name === step.name || d.id === step.datasetId) : null;
    if (!ds) {
        log.warn(`import.restore: dataset "${step.name}" not found — may need re-import`);
        return;
    }

    if (step._assetFrameData) {
        ds._streamedFrames = step._assetFrameData
            .filter((f) => f.data)
            .map((f) => ({
                planarArray: f.data,
                planarTexture: null,
                timeMs: f.timeMs,
            }));
        ds._streamedTimeRange = step.timeRange || null;
        ds._isLoaded = true;
        log.info(`Restored imported dataset "${step.name}" (${ds._streamedFrames.length} frames)`);
    } else if (step._assetData) {
        ds._volumeData = step._assetData;
        ds._isLoaded = true;
        log.info(`Restored imported dataset "${step.name}" (${ds._volumeData.length} samples)`);
    } else {
        log.warn(`import.restore: no embedded data for "${step.name}" — re-import needed`);
    }
}

// ────────────────────────────────────────────────────────────────────
// loading.* steps
// ────────────────────────────────────────────────────────────────────

function loadingShow(APP, step) {
    if (typeof APP.loading?.show === 'function') {
        APP.loading.show(step.message ?? 'Loading...');
    }
}

function loadingHide(APP) {
    if (typeof APP.loading?.hide === 'function') APP.loading.hide();
}

export default { loadExampleFile, runExample, EXAMPLE_FORMAT };
