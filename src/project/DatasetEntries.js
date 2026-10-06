/**
 * DatasetEntries.js - One save record per dataset, written and read by the
 * dataset's type: {type, id, name, source, state}.
 *
 * `source` says where the data comes from (the registration's `save`;
 * `restore` turns it back into Dataset options). `state` holds the dataset's
 * control values by control id plus `visible`; on restore they are replayed
 * through the type's bridge, so renderer and controls agree.
 */
import { typeRegistry } from '../types/TypeRegistry.js';
import { controlFields, getField, setField } from '../types/common.js';
import { Dataset } from './Dataset.js';

/** @returns {boolean} Whether the dataset's type saves and restores its datasets */
export function savesItself(dataset) {
    const type = typeRegistry.get(dataset.dataSpec);
    return typeof type?.save === 'function' && typeof type?.restore === 'function';
}

/** @returns {Object|null} The dataset's entry, or null when its type does not save itself */
export function saveEntry(dataset) {
    if (!savesItself(dataset)) return null;
    const type = typeRegistry.get(dataset.dataSpec);
    const state = { visible: dataset.visualization?.visible !== false };
    for (const [id, path] of controlFields(type, dataset)) {
        const value = getField(dataset, path);
        if (value !== undefined) state[id] = value;
    }
    return { type: type.id, id: dataset.id, name: dataset.name, source: type.save(dataset), state };
}

/**
 * Recreate an entry's dataset and layer, then replay its control values
 * through the type's bridge.
 * @param {Object} entry
 * @param {Object} host - {projectManager, layers (LayerList), bridgeFor(dataset)}
 * @returns {Object} The dataset
 */
export function restoreEntry(entry, { projectManager, layers, bridgeFor }) {
    const type = typeRegistry.get(entry.type);
    if (typeof type?.restore !== 'function') throw new Error(`Type ${entry.type} does not restore datasets`);
    const dataset = new Dataset(type.restore(structuredClone(entry)));
    const state = entry.state || {};
    dataset.visualization.visible = state.visible !== false;
    const fields = controlFields(type, dataset);
    for (const [id, path] of fields) if (id in state) setField(dataset, path, state[id]);
    layers.create(dataset);
    projectManager.addDataset(dataset);
    const bridge = bridgeFor(dataset);
    for (const id of fields.keys()) if (id in state) bridge.applyValue(id, state[id]);
    return dataset;
}
