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
 *       "view":      { camera?, viewport?, … } | undefined,
 *       "select":    "<bundle key>" | undefined,
 *       "settings":  { "<bundle>": { "<entry name>": { "<control id>": value, "elevation"?: {allSync, surface, depth} } } } | undefined,
 *       "recipes":   [ { "step": "...", ... }, ... ]
 *     }
 *
 * `boot` is consumed by the action handler in prism-app.html: when it
 * differs from the current `AUTOLOAD_MODE`, the handler navigates to
 * `?example=<key>` so the recipe runs against the requested boot. When
 * absent or matching, the recipe runs in-place against current state.
 * After the recipe the handler applies `view` (the saved-project view
 * format; only what it gives) and selects the bundled dataset `select`.
 * `settings` start the bundles' datasets they name (their control values,
 * over the bundle's own; `elevation`: their own exaggeration, the Elevation
 * "(all sync)" box unticked): what File > Save keeps of an example opened
 * (ExampleFile.js).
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
 *   bundle.<name>                                            — load data/bundles/<name>.json, or an older step name (Bundles.js OLDER_STEPS); adds only what is not loaded, with the example's settings
 *   dataset.setVisibility { bundle | id | name, visible }    — a bundled dataset by its bundle key (BundledData), else by id or name
 *   dataset.setOpacity { bundle | id | name, value }         — same lookup; its layer's opacity
 *   dataset.setControl { bundle | id | name, control, value } — same lookup; a Visualization Controls value by its
 *                                                              control id, as the user sets it (its bridge, its widget
 *                                                              when shown): what a step of the project's history
 *                                                              replays (src/history/ProjectHistory.js, kind 'control')
 *   gebco.setOpacity   { value }                             — older form of dataset.setOpacity on the bundled GEBCO
 *   viewport.setGeo    { lat:{min,max}, lon:{min,max} }      — set viewport geographic bounds
 *   timeline.setProgress { value }                           — the timeline's playhead (0..1); the layers on it follow
 *   loading.show       { message? }                          — global loading overlay
 *   loading.hide                                             — hide overlay
 *   delay              { ms }                                — sleep
 *
 * Adding a new bundle: write data/bundles/<name>.json — no RecipeRunner edit needed.
 * Adding a new step type: extend `dispatchStep` below and document it
 * in this header. Adding a new wait predicate: bake it into the step
 * type that semantically owns it (e.g. setDataset's extents wait).
 *
 * @license MIT
 */

import * as THREE from 'three';
import { Dataset, DataSpec } from '../../project/Dataset.js';
import { createLogger } from '../../utils/Logger.js';
import { dataUrl } from '../../utils/appUrls.js';
import { bundledDataset } from '../../app/BundledData.js';
import { createBridgeForDataset } from '../bridges/ControlBridges.js';

const log = createLogger('RecipeRunner');

export const EXAMPLE_FORMAT = 'prism-example/v1';

/** Folder of the example files and of their index, the Examples menu. */
export const EXAMPLES_PATH = 'data/examples/';

const DEFAULT_TIMEOUTS = {
    'panel.setProtocol': 5000,
    'panel.setServer': 3000,
    'panel.setCustomUrl': 20000,
    // One stalled axis read: the proxy gives up at 60 s, the loader retries
    'panel.setDataset': 120000,
    'panel.setParameter': 3000,
};

/**
 * Fetch and validate an example file.
 * @param {string} key — file basename, e.g. "hycom-uv3z" → data/examples/hycom-uv3z.prism
 * @returns {Promise<object>}
 */
export async function loadExampleFile(key) {
    if (!key || typeof key !== 'string') throw new Error('loadExampleFile: key must be a non-empty string');
    const url = `${EXAMPLES_PATH}${encodeURIComponent(key)}.prism`;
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
 * The Examples menu as data: data/examples/index.json ({items}).
 * @returns {Promise<Object>}
 */
export async function loadExamplesIndex() {
    const url = `${EXAMPLES_PATH}index.json`;
    const res = await fetch(dataUrl(url));
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return res.json();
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
                await dispatchStep(APP, step, exampleData?.settings ?? null);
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

async function dispatchStep(APP, step, settings = null) {
    if (!step || typeof step.step !== 'string') {
        throw new Error('Step is missing a "step" string field');
    }

    // bundle.* — a bundle file (data/bundles/<name>.json) or an older step name
    if (step.step.startsWith('bundle.')) {
        return bundleStep(APP, step.step.slice(7), settings);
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
            return datasetSetOpacity(APP, { bundle: 'gebco', value: step.value });
        case 'dataset.setOpacity':
            return datasetSetOpacity(APP, step);
        case 'dataset.setVisibility':
            return datasetSetVisibility(APP, step);
        case 'dataset.setControl':
            return datasetSetControl(APP, step);
        case 'viewport.setGeo':
            return viewportSetGeo(APP, step);
        case 'timeline.setProgress':
            return timelineSetProgress(APP, step);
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
    // The list (data/servers.json) arrives after the protocol is picked
    await waitFor(
        () => Array.from(select.options).some((o) => o.value === step.value),
        step.timeoutMs ?? DEFAULT_TIMEOUTS['panel.setServer'],
        `server "${step.value}" listed`
    );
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

/**
 * The dataset a step names: a bundled dataset by its bundle key
 * (BundledData), else by id, else by name.
 */
function stepDataset(APP, step) {
    const pm = APP.projectManager;
    if (!pm || !(step.bundle || step.id || step.name)) return null;
    if (step.bundle) return bundledDataset(pm, step.bundle);
    const all = pm.getAllDatasets();
    return (step.id ? all.find((d) => d.id === step.id) : all.find((d) => d.name === step.name)) ?? null;
}

function datasetSetVisibility(APP, step) {
    const ds = stepDataset(APP, step);
    if (!ds) {
        log.warn(`dataset.setVisibility: no dataset "${step.bundle || step.id || step.name}", skipping`);
        return;
    }
    ds.setVisible(step.visible !== false);
}

function datasetSetControl(APP, step) {
    const ds = stepDataset(APP, step);
    if (!ds || !step.control) {
        log.warn(`dataset.setControl: no dataset "${step.bundle || step.id || step.name}" or control, skipping`);
        return;
    }
    createBridgeForDataset(APP, ds).applyValue(step.control, step.value);
    APP.controlFactory?.showValue(step.control, step.value, [ds.id]);
}

function datasetSetOpacity(APP, step) {
    const ds = stepDataset(APP, step);
    if (!ds) {
        log.warn(`dataset.setOpacity: no dataset "${step.bundle || step.id || step.name}", skipping`);
        return;
    }
    ds.visualization.opacity = step.value ?? 1;
    APP.layers?.get(ds.id)?.setOpacity(ds.visualization.opacity);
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
    // Layers follow the new view
    if (vm.onViewportChanged) vm.onViewportChanged();
}

/** The timeline's playhead (0..1), e.g. at its end: every station already sampled; Play starts over. */
function timelineSetProgress(APP, step) {
    const progress = Math.min(1, Math.max(0, Number(step.value) || 0));
    if (typeof APP.timelineAnimator?.setProgress !== 'function') {
        log.warn('timeline.setProgress: no timeline');
        return;
    }
    APP.timelineAnimator.setProgress(progress, true);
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
// bundle.* steps — the data shipped with PRISM (src/app/Bundles.js)
// ────────────────────────────────────────────────────────────────────

async function bundleStep(APP, name, settings) {
    if (!APP.bundles) throw new Error('No bundle loader in this app');
    await APP.bundles.step(name, { settings });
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
        if (ds) attachEmbeddedVolume(APP, ds, step);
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
        if (stub && !stub._localData) {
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

        // The pre-deserialized dataset from the manifest, or a new one
        const pm = APP.projectManager;
        const layerName = step.layerName || name || `GeoJSON (${features.length})`;
        const ds =
            pm?.getAllDatasets().find((d) => d.id === datasetId || d.name === name) ||
            new Dataset({
                id: datasetId,
                name: name || layerName,
                dataSpec: step.dataSpec || DataSpec.GEO_TECTONIC,
                dataSource: { type: 'file', format: 'geojson', path: filename || '' },
            });
        ds.dataMetadata.geoTectonicLayer ||= layerName;
        // Its layer draws the features
        ds._geoJsonFeatures = features;
        if (!(await APP.layers.create(ds).ready)) {
            log.warn(`file.geojson: "${name}" did not load`);
            return;
        }
        if (!pm.getDataset(ds.id)) pm.addDataset(ds);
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

    if (attachEmbeddedVolume(APP, ds, step)) {
        log.info(`Restored imported dataset "${step.name}" (${ds._localData.frames.length} frame(s))`);
    } else {
        log.warn(`import.restore: no embedded data for "${step.name}" — re-import needed`);
    }
}

/**
 * Older files: a dataset's values embedded as recipe assets (one array or
 * frames over time) become its own data; a volume's layer draws them.
 * @returns {boolean} Whether the step carried data
 */
function attachEmbeddedVolume(APP, ds, step) {
    const frames = step._assetFrameData
        ? step._assetFrameData.filter((f) => f.data).map((f) => ({ data: f.data, timeMs: f.timeMs }))
        : step._assetData
          ? [{ data: step._assetData }]
          : [];
    if (!frames.length) return false;
    ds._localData = { frames };
    if (step.timeRange) ds.dataMetadata.timeRange = { ...step.timeRange };
    if (ds.dataSpec === DataSpec.VOLUMETRIC_3D) APP.layers?.create(ds);
    return true;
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
