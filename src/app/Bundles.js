/**
 * @module Bundles
 * @description The data shipped with PRISM in bundles: data/bundles/<key>.json,
 * each a label and the saved-project entries of its datasets (type, name,
 * source, state: DatasetEntries.js), plus lists a type turns into entries
 * (registration `listEntries`, e.g. station files). One loader adds a
 * bundle's datasets in order, each once its layer has read its data, and
 * skips those the project already reads from the same source (BundledData.js).
 * Recipe steps of older files (`bundle.volume`, …) name bundles through
 * OLDER_STEPS. The boot manifest (data/autoload.json) lists the bundles each
 * boot mode loads.
 */
import { entryDataset } from '../project/DatasetEntries.js';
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
    const res = await fetch(dataUrl(BOOT_FILE));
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
    const res = await fetch(dataUrl(`${BUNDLES_PATH}${key}.json`));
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
        const res = await fetch(dataUrl(list.path));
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
     *   before?(key), after?(key, datasets)}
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
     * @param {{hold?: boolean, only?: Function}} [options] - hold: their
     *   layers stay hidden (show them as their eyes say later); only(entry):
     *   the entries to load
     * @returns {Promise<Object[]>} The datasets added
     */
    async load(key, { hold = false, only = null } = {}) {
        const { projectManager, loading } = this.host;
        const bundle = await this.read(key);
        const todo = bundle.entries.filter((e) => (!only || only(e)) && !loadedFrom(projectManager, e));
        if (!todo.length) return [];
        await this.host.before?.(key);
        loading?.show(`Loading ${bundle.label}...`);
        const added = [];
        try {
            for (let i = 0; i < todo.length; i += BATCH) {
                if (todo.length > 1) loading?.update(`${bundle.label} (${i + 1}/${todo.length})`);
                const batch = todo.slice(i, i + BATCH).map((entry) => this._start(entry, hold));
                for (const { dataset, ready } of batch) {
                    if (await ready) {
                        projectManager.addDataset(dataset);
                        added.push(dataset);
                    } else if (dataset) {
                        this.host.layers.remove(dataset.id);
                    }
                }
            }
        } finally {
            loading?.hide();
        }
        const lost = todo.length - added.length;
        if (lost) log.warn(`${bundle.label}: ${lost} of ${todo.length} did not load`);
        if (!added.length) {
            // Not awaited: a boot or recipe goes on; a retry loads later
            Promise.resolve(this.host.failed?.(bundle)).then((retry) => retry && this.load(key, { hold, only }));
            return [];
        }
        await this.host.after?.(key, added);
        return added;
    }

    /** An entry's dataset and layer, reading its data. */
    _start(entry, hold) {
        try {
            const dataset = entryDataset(entry);
            const layer = this.host.layers.create(dataset);
            if (hold) layer?.setVisible(false);
            return { dataset, ready: Promise.resolve(layer ? (layer.ready ?? true) : false).catch(() => false) };
        } catch (err) {
            log.warn(`${entry.name || entry.type} not restored: ${err.message}`);
            return { dataset: null, ready: Promise.resolve(false) };
        }
    }

    /**
     * A recipe's `bundle.<name>` step: an older step name (OLDER_STEPS) or a
     * bundle.
     * @param {string} name
     */
    async step(name) {
        const { bundles, show = [], types } = OLDER_STEPS[name] || { bundles: [name] };
        const only = types && ((entry) => types.includes(typeRegistry.resolve(entry.type)));
        const added = [];
        for (const key of bundles) added.push(...(await this.load(key, { only })));
        for (const ds of added) if (show.some((k) => isBundled(ds, k))) ds.setVisible(true);
    }
}
