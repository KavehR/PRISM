/**
 * @module Bundles
 * @description The data shipped with PRISM in bundles: data/bundles/<key>.json,
 * each a label and the saved-project entries of its datasets (type, name,
 * source, state: DatasetEntries.js), plus lists a type turns into entries
 * (registration `listEntries`, e.g. station files). One loader adds a
 * bundle's datasets in order, each once its layer has read its data, and
 * skips those the project already reads from the same source (BundledData.js).
 * The same loader restores a project's or a manifest's own entries (restore);
 * a type without map layers reads its datasets' data itself (`reopen`).
 * Recipe steps of older files (`bundle.volume`, …) name bundles through
 * OLDER_STEPS. The boot manifest (data/autoload.json) lists the bundles each
 * boot mode loads. An example's settings (its control values, by bundle and
 * entry name: ExampleFile.js) start the datasets they name; each dataset a
 * bundle adds knows the entry it came from (dataset._bundleEntry).
 */
import { entryDataset, replayState } from '../project/DatasetEntries.js';
import { typeRegistry } from '../types/TypeRegistry.js';
import { dataUrl } from '../utils/appUrls.js';
import { createLogger } from '../utils/Logger.js';
import { BUNDLED, bundledDataset, fits, isBundled } from './BundledData.js';

const log = createLogger('Bundles');

export const BUNDLE_FORMAT = 'prism-bundle/v1';
export const BUNDLES_PATH = 'data/bundles/';
export const BOOT_FORMAT = 'prism-boot/v1';
export const BOOT_FILE = 'data/autoload.json';
const BATCH = 24; // datasets read at once

/**
 * Bundle steps older recipes and files name: the bundles each loads, the
 * bundled data it shows when it added it (BundledData keys), the entry types
 * it keeps. Any other step name is a bundle.
 */
export const OLDER_STEPS = Object.freeze({
    volume: { bundles: ['uup07'] },
    coastlinesGebco: { bundles: ['coastlines', 'gebco'], show: ['coastlines'] },
    vggDem: { bundles: ['gebco', 'vgg'], show: ['vgg'] },
    tracking: { bundles: ['gebco', 'yelkouan'], show: ['yelkouan'] },
    ihoS111: { bundles: ['iho'], types: ['vector-field'] },
    geoTectonic: { bundles: ['mascle'] },
    nasaBlueMarble: { bundles: ['blueMarble'] },
});

/**
 * A boot mode of the boot manifest ({label, bundles}); a mode given as
 * another mode's name is that mode.
 * @param {Object} manifest - data/autoload.json
 * @param {string} mode
 * @returns {Object|null}
 */
export function bootMode(manifest, mode) {
    const modes = manifest?.modes || {};
    let found = modes[mode];
    for (let hops = 0; typeof found === 'string' && hops < 4; hops++) found = modes[found];
    return found && typeof found === 'object' ? found : null;
}

/** @returns {Promise<Object>} The boot mode, read from the boot manifest */
export async function readBootMode(mode) {
    // Asked again each time (an unchanged file answers 304): a cached old copy would load what is no longer there
    const res = await fetch(dataUrl(BOOT_FILE), { cache: 'no-cache' });
    if (!res.ok) throw new Error(`${BOOT_FILE}: HTTP ${res.status}`);
    const manifest = await res.json();
    if (manifest.format !== BOOT_FORMAT) throw new Error(`${BOOT_FILE} is not a ${BOOT_FORMAT} file`);
    const found = bootMode(manifest, mode);
    if (!found) throw new Error(`${BOOT_FILE} has no mode "${mode}"`);
    return found;
}

/**
 * Read a bundle file, its lists turned into entries.
 * @param {string} key
 * @returns {Promise<{key: string, label: string, entries: Object[]}>}
 */
export async function readBundle(key) {
    if (!/^[A-Za-z0-9_-]+$/.test(key)) throw new Error(`Not a bundle name: ${key}`);
    const res = await fetch(dataUrl(`${BUNDLES_PATH}${key}.json`), { cache: 'no-cache' });
    if (!res.ok) throw new Error(`No bundle "${key}" (HTTP ${res.status})`);
    const file = await res.json();
    if (file.format !== BUNDLE_FORMAT) throw new Error(`${key}.json is not a ${BUNDLE_FORMAT} file`);
    const entries = [...(file.entries || [])];
    for (const list of file.lists || []) entries.push(...(await listEntries(list)));
    return { key, label: file.label || key, entries };
}

/** Entries of a bundle's list, by the type that reads such lists. */
async function listEntries(list) {
    const type = typeRegistry.get(list.type);
    if (typeof type?.listEntries !== 'function') {
        log.warn(`${list.path}: type ${list.type} reads no lists — skipped`);
        return [];
    }
    try {
        const res = await fetch(dataUrl(list.path), { cache: 'no-cache' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return type.listEntries(await res.json(), list);
    } catch (err) {
        log.warn(`${list.path} did not load (${err.message}) — its datasets skipped`);
        return [];
    }
}

/**
 * Whether the project already reads that entry's data: the bundled dataset
 * it is (BundledData), else one with its id or the same data source.
 * @param {Object} projectManager
 * @param {Object} entry
 */
export function loadedFrom(projectManager, entry) {
    const key = Object.keys(BUNDLED).find((k) => isBundled(entry.source, k));
    if (key) return !!bundledDataset(projectManager, key);
    if (entry.id && projectManager.getDataset(entry.id)) return true;
    const source = entry.source?.dataSource;
    return projectManager.getAllDatasets().some((ds) => fits(ds.dataSource, source));
}

export class Bundles {
    /**
     * @param {Object} host - {projectManager, layers (LayerList), loading?
     *   ({show, update, hide}), failed?(bundle) → Promise<boolean> (retry?),
     *   after?(key, datasets): what loading it also does, bridgeFor?(dataset)
     *   (the controls bridge restored entries replay their values through),
     *   notLoaded?(label, entries, total) → Promise<boolean> (retry those?)}
     */
    constructor(host) {
        this.host = host;
        this._read = new Map(); // key → Promise of the read bundle
    }

    /** @returns {Promise<Object>} The bundle (read once per session) */
    read(key) {
        if (!this._read.has(key)) {
            const reading = readBundle(key);
            this._read.set(key, reading);
            reading.catch(() => this._read.delete(key));
        }
        return this._read.get(key);
    }

    /**
     * Add the bundle's datasets the project does not have, in order, each
     * once its layer has read its data. When none loads, `failed` may retry.
     * @param {string} key
     * @param {{hold?: boolean, only?: Function, settings?: Object}} [options] - hold: their
     *   layers stay hidden (show them as their eyes say later); only(entry):
     *   the entries to load; settings: control values by entry name (an
     *   example's, for this bundle), replacing the entries' own
     * @returns {Promise<Object[]>} The datasets added
     */
    async load(key, { hold = false, only = null, settings = null } = {}) {
        const bundle = await this.read(key);
        const todo = bundle.entries.filter((e) => (!only || only(e)) && !loadedFrom(this.host.projectManager, e));
        if (!todo.length) return [];
        const { added } = await this._load(bundle.label, todo, { hold, bundle: key, settings });
        if (!added.length) {
            // Not awaited: a boot or recipe goes on; a retry loads later
            Promise.resolve(this.host.failed?.(bundle)).then(
                (retry) => retry && this.load(key, { hold, only, settings })
            );
            return [];
        }
        await this.host.after?.(key, added);
        return added;
    }

    /**
     * A project's or a manifest's own entries: those whose ids the project
     * lacks, in order, each once its layer has read its data, then their
     * control values replayed (host bridgeFor). Those that do not load are
     * named at once (askAgain) unless the caller names them later.
     * @param {string} label - What they are (the loading line, the dialog)
     * @param {Object[]} entries
     * @param {{hold?: boolean, ask?: boolean}} [options] - hold: their layers
     *   stay hidden; ask: false when the caller names the failed ones itself
     * @returns {Promise<{added: Object[], failed: Object[]}>} The datasets added, the entries that did not load
     */
    async restore(label, entries, { hold = false, ask = true } = {}) {
        const todo = entries.filter((e) => !(e.id && this.host.projectManager.getDataset(e.id)));
        const result = todo.length ? await this._load(label, todo, { hold, replay: true }) : { added: [], failed: [] };
        if (ask) this.askAgain(label, result.failed, todo.length);
        return result;
    }

    /**
     * Name the entries that did not load in one dialog (host notLoaded);
     * Retry restores them again. Not awaited: what loaded goes on.
     * @param {string} label
     * @param {Object[]} failed
     * @param {number} total - Of how many
     */
    askAgain(label, failed, total) {
        if (!failed.length) return;
        Promise.resolve(this.host.notLoaded?.(label, failed, total)).then(
            (retry) => retry && this.restore(label, failed)
        );
    }

    /**
     * Add the entries' datasets in batches; those whose layers do not read
     * their data are dropped. A bundle's datasets know their entry, and start
     * from the settings that name it.
     */
    async _load(label, todo, { hold, replay = false, bundle = null, settings = null }) {
        const { projectManager, loading } = this.host;
        loading?.show(`Loading ${label}...`);
        const added = [];
        const failed = [];
        // An entry with its settings: their values over its own state, their
        // Elevation state (an own exaggeration, ExampleFile.js) as an entry keeps it
        const started = (entry) => {
            const set = settings?.[entry.name];
            if (!set) return { entry, own: null, ...this._start(entry, hold) };
            const { elevation, ...own } = set;
            const used = { ...entry, state: { ...entry.state, ...own }, ...(elevation && { elevation }) };
            return { entry, own, ...this._start(used, hold) };
        };
        try {
            for (let i = 0; i < todo.length; i += BATCH) {
                if (todo.length > 1) loading?.update(`${label} (${i + 1}/${todo.length})`);
                const batch = todo.slice(i, i + BATCH).map(started);
                for (const { entry, own, dataset, ready } of batch) {
                    if (await ready) {
                        if (bundle) dataset._bundleEntry = { bundle, name: entry.name };
                        projectManager.addDataset(dataset);
                        if (replay) this._replay(entry, dataset);
                        else if (own) this._replay({ ...entry, state: own }, dataset);
                        added.push(dataset);
                    } else {
                        if (dataset) this.host.layers.remove(dataset.id);
                        failed.push(entry);
                    }
                }
            }
        } finally {
            loading?.hide();
        }
        if (failed.length) log.warn(`${label}: ${failed.length} of ${todo.length} did not load`);
        return { added, failed };
    }

    /** A restored entry's control values through its bridge; one that fails leaves the others. */
    _replay(entry, dataset) {
        if (!this.host.bridgeFor) return;
        try {
            replayState(entry, dataset, this.host.bridgeFor(dataset));
        } catch (err) {
            log.warn(`${dataset.name}: control values not replayed (${err.message})`);
        }
    }

    /**
     * An entry's dataset and layer, reading its data. A type without map
     * layers reads it itself: registration `reopen(dataset)` → whether it did
     * (MetaCube shows its datasets in its own windows).
     */
    _start(entry, hold) {
        try {
            const dataset = entryDataset(entry);
            const layer = this.host.layers.create(dataset);
            if (hold) layer?.setVisible(false);
            const read = layer
                ? (layer.ready ?? true)
                : (typeRegistry.get(dataset.dataSpec)?.reopen?.(dataset) ?? false);
            return { dataset, ready: Promise.resolve(read).catch(() => false) };
        } catch (err) {
            log.warn(`${entry.name || entry.type} not restored: ${err.message}`);
            return { dataset: null, ready: Promise.resolve(false) };
        }
    }

    /**
     * A recipe's `bundle.<name>` step: an older step name (OLDER_STEPS) or a
     * bundle.
     * @param {string} name
     * @param {{settings?: Object}} [options] - settings: an example's, by bundle then entry name
     */
    async step(name, { settings = null } = {}) {
        const { bundles, show = [], types } = OLDER_STEPS[name] || { bundles: [name] };
        const only = types && ((entry) => types.includes(typeRegistry.resolve(entry.type)));
        const added = [];
        for (const key of bundles) added.push(...(await this.load(key, { only, settings: settings?.[key] })));
        // What the step shows, unless the settings say whether it shows
        const ownEye = (ds) => settings?.[ds._bundleEntry?.bundle]?.[ds._bundleEntry?.name]?.visible !== undefined;
        for (const ds of added) if (show.some((k) => isBundled(ds, k)) && !ownEye(ds)) ds.setVisible(true);
    }
}
