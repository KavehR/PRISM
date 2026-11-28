/**
 * DatasetEntries.js - One save record per dataset, written and read by the
 * dataset's type: {type, id, name, source, state, clipping?, elevation?, assets?}.
 *
 * `source` says where the data comes from (the registration's `save`;
 * `restore` turns it back into Dataset options). Data that exists only in
 * memory (a local import) is embedded: `save(dataset, embed, {portable})`
 * calls `embed(name, bytes)` and `restore` finds the bytes in
 * `entry.assets[name]`; in a project file each asset is a file of the ZIP.
 * A portable save also embeds data read from remote services. `state` holds the
 * dataset's control values by control id plus `visible`; on restore they are
 * replayed through the type's bridge, so renderer and controls agree.
 * `clipping` is the dataset's own clipping (box, depth window, whether it
 * follows the shared box) when it is not the one it starts with; `elevation`
 * its own exaggeration ({allSync: false, surface, depth}) when its Elevation
 * "(all sync)" box is unticked.
 */
import { typeRegistry } from '../types/TypeRegistry.js';
import { controlFields, getField, setField } from '../types/common.js';
import { Dataset, elevationState, ownExaggeration, startDepthClip } from './Dataset.js';

/** @returns {boolean} Whether the dataset's type saves and restores its datasets */
export function savesItself(dataset) {
    const type = typeRegistry.get(dataset.dataSpec);
    return typeof type?.save === 'function' && typeof type?.restore === 'function';
}

/**
 * @param {Object} dataset
 * @param {{portable?: boolean}} [options]
 * @returns {Object|null} The dataset's entry, or null when its type does not save itself
 */
export function saveEntry(dataset, options = {}) {
    if (!savesItself(dataset)) return null;
    const type = typeRegistry.get(dataset.dataSpec);
    const state = { visible: dataset.visualization?.visible !== false };
    for (const [id, path] of controlFields(type, dataset)) {
        const value = getField(dataset, path);
        if (value !== undefined) state[id] = value;
    }
    const assets = {};
    const source = type.save(
        dataset,
        (name, bytes) => {
            assets[name] = bytes;
        },
        { portable: options.portable === true }
    );
    const entry = { type: type.id, id: dataset.id, name: dataset.name, source, state };
    const clipping = ownClipping(dataset);
    if (clipping) entry.clipping = clipping;
    const own = ownExaggeration(dataset);
    if (own) entry.elevation = { allSync: false, ...own };
    // The Gradient Editor's "Color Ramp" choice and its Preset / custom stops
    if (dataset.colorRamp) entry.colorRamp = structuredClone(dataset.colorRamp);
    if (Object.keys(assets).length > 0) entry.assets = assets;
    return entry;
}

/**
 * The dataset's clipping when it is not the one it starts with: the whole
 * world, its start depth window (Dataset.js), the shared box followed.
 * @returns {{geo: Object, depth: Object, allSync: boolean}|null}
 */
function ownClipping(dataset) {
    const { geo, depth, allSync } = dataset.clipping ?? {};
    if (!geo || !depth) return null;
    const start = startDepthClip(dataset.dataMetadata);
    const world = geo.west === -180 && geo.east === 180 && geo.south === -90 && geo.north === 90;
    if (world && allSync !== false && depth.top === start.top && depth.bottom === start.bottom) return null;
    return { geo: { ...geo }, depth: { ...depth }, allSync: allSync !== false };
}

/**
 * Entries as a project file stores them: each asset becomes a ZIP file and
 * the entry keeps its path.
 * @param {Object[]} entries
 * @returns {{entries: Object[], files: Object<string, Uint8Array>}}
 */
export function packEntries(entries) {
    const files = {};
    const packed = entries.map((entry) => {
        if (!entry.assets) return entry;
        const assets = {};
        for (const [name, bytes] of Object.entries(entry.assets)) {
            const path = `assets/entries/${entry.id}/${name}`;
            files[path] = bytes;
            assets[name] = path;
        }
        return { ...entry, assets };
    });
    return { entries: packed, files };
}

/**
 * Entries read from a project file: asset paths replaced by the ZIP's files.
 * @param {Object[]} entries
 * @param {Object<string, Uint8Array>} [files] - ZIP files by path
 * @returns {Object[]}
 */
export function unpackEntries(entries, files = {}) {
    return entries.map((entry) => {
        if (!entry.assets) return entry;
        const assets = {};
        for (const [name, path] of Object.entries(entry.assets)) if (files[path]) assets[name] = files[path];
        return { ...entry, assets };
    });
}

/**
 * The dataset an entry describes, with its control values and clipping (no layer yet).
 * What the entry leaves out and its files' names say, the format that knows
 * them fills (TypeRegistry.registerFormat).
 * @param {Object} entry
 * @returns {Object} The dataset
 */
export function entryDataset(entry) {
    const type = typeRegistry.get(entry.type);
    if (typeof type?.restore !== 'function') throw new Error(`Type ${entry.type} does not restore datasets`);
    const { assets, ...rest } = entry;
    const options = type.restore({ ...structuredClone(rest), assets });
    typeRegistry.format(options.dataSource?.format)?.complete?.(options);
    const dataset = new Dataset(options);
    if (entry.clipping) {
        const c = entry.clipping;
        dataset.clipping = {
            geo: { ...dataset.clipping.geo, ...c.geo },
            depth: { ...dataset.clipping.depth, ...c.depth },
            allSync: c.allSync !== false,
        };
    }
    if (entry.elevation) dataset.elevation = elevationState(entry.elevation);
    if (entry.colorRamp) dataset.colorRamp = structuredClone(entry.colorRamp);
    const state = entry.state || {};
    dataset.visualization.visible = state.visible !== false;
    for (const [id, path] of controlFields(type, dataset)) if (id in state) setField(dataset, path, state[id]);
    return dataset;
}

/**
 * Replay an entry's control values through the type's bridge, so renderer
 * and controls agree.
 * @param {Object} entry
 * @param {Object} dataset - Its dataset (entryDataset)
 * @param {{applyValue(id, value)}} bridge
 */
export function replayState(entry, dataset, bridge) {
    const state = entry.state || {};
    for (const id of controlFields(typeRegistry.get(entry.type), dataset).keys()) {
        if (id in state) bridge.applyValue(id, state[id]);
    }
}

/**
 * Recreate an entry's dataset and layer, then replay its control values
 * through the type's bridge.
 * @param {Object} entry
 * @param {Object} host - {projectManager, layers (LayerList), bridgeFor(dataset)}
 * @returns {Object} The dataset
 */
export function restoreEntry(entry, { projectManager, layers, bridgeFor }) {
    const dataset = entryDataset(entry);
    layers.create(dataset);
    projectManager.addDataset(dataset);
    replayState(entry, dataset, bridgeFor(dataset));
    return dataset;
}
