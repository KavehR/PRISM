/**
 * common.js - Values and control entries shared by the type registrations.
 */
import { PLACEMENTS } from '../utils/placement.js';

/** Projection choices. */
export const PLANAR = [{ value: 'planar', label: 'Planar' }];
export const PLANAR_SPHERICAL = [...PLANAR, { value: 'spherical', label: 'Spherical' }];

/** Elevation folder: global surface / depth exaggeration sliders. */
export function elevationEntries() {
    return [
        {
            id: 'exaggeration_surface',
            label: 'Exaggeration (surface)',
            type: 'slider',
            group: 'Elevation',
            valueKey: null,
            options: { min: 0.1, max: 1000, step: 0.1, unit: 'x' },
            lockable: true,
            default: 1.0,
        },
        {
            id: 'exaggeration_depth',
            label: 'Exaggeration (depth)',
            type: 'slider',
            group: 'Elevation',
            valueKey: null,
            options: { min: 0.1, max: 1000, step: 0.1, unit: 'x' },
            lockable: true,
            default: 1.0,
        },
    ];
}

/**
 * Placement dropdown (H06.a): where a layer's features or stations stand.
 * @param {string} defaultValue - The layer's placement when the dataset sets none
 * @param {boolean} [ownHeights] - The data carries heights: 'Data' is offered
 */
export function placementControl(defaultValue, ownHeights = false) {
    return {
        id: 'placement',
        label: 'Placement',
        type: 'dropdown',
        group: 'Elevation',
        valueKey: 'visualization.placement',
        options: { choices: PLACEMENTS.filter((p) => ownHeights || p.value !== 'data').map((p) => ({ ...p })) },
        lockable: false,
        default: defaultValue,
    };
}

/** Layer opacity slider. */
export function opacityControl(defaultValue) {
    return {
        id: 'opacity',
        label: 'Opacity',
        type: 'slider',
        group: 'Rendering',
        valueKey: 'visualization.opacity',
        options: { min: 0, max: 1, step: 0.01, unit: '%' },
        lockable: true,
        default: defaultValue,
    };
}

/** Gradient editor bound to the dataset's gradient stops at `valueKey`. */
export function colorRampControl(valueKey) {
    return {
        id: 'color_ramp',
        label: 'Gradient Editor',
        type: 'colorRamp',
        group: 'Appearance',
        valueKey,
        options: {},
        lockable: true,
        default: [],
    };
}

/**
 * @returns {Map<string, string>} control id → dataset field (dot path), for
 *   the type's controls bound to one field
 */
export function controlFields(type, dataset) {
    const fields = new Map();
    for (const entry of type.controls?.(dataset) || []) {
        if (entry.valueKey && !entry.valueKey.includes(',')) fields.set(entry.id, entry.valueKey);
    }
    return fields;
}

export function getField(obj, path) {
    return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

export function setField(obj, path, value) {
    const keys = path.split('.');
    const last = keys.pop();
    let o = obj;
    for (const k of keys) o = o[k] ?? (o[k] = {});
    o[last] = value;
}

/**
 * @param {Object} type - Registration
 * @param {Object} [dataset]
 * @returns {{char: string, color: string}} The type's Outliner icon for the
 *   dataset (`outliner.icon` may be a function of it), else a grey dot
 */
export function outlinerIcon(type, dataset) {
    const icon = type?.outliner?.icon;
    return (typeof icon === 'function' ? icon(dataset) : icon) || { char: '●', color: '#888' };
}

/** A dataset's Outliner group as its metadata gives it: name, icon, fold, its sub-folder (saved with it). */
export const GROUP_FIELDS = Object.freeze(['group', 'groupIcon', 'groupFlatten', 'subgroup']);

/** @returns {Object} The listed fields of `obj` that are set */
export function pick(obj, keys) {
    return Object.fromEntries(keys.filter((k) => obj?.[k] !== undefined).map((k) => [k, obj[k]]));
}

/**
 * save/restore (DatasetEntries) for a dataset read from a service: the
 * source is its location (dataSource), extent and description, and the
 * listed fields of its type's metadata block; control values travel in the
 * entry's state.
 * @param {string} blockKey - e.g. 'wmsMetadata'
 * @param {string[]} fields - Block fields that locate or describe the data
 * @param {Function} [mapBlock] - Final edit of the saved block (drop fetched data)
 */
export function serviceEntry(blockKey, fields, mapBlock = (block) => block) {
    return {
        save: (ds) => ({
            dataSource: { ...ds.dataSource },
            dataMetadata: pick(ds.dataMetadata, ['bounds', 'description', ...GROUP_FIELDS, 'unit', 'icon']),
            [blockKey]: mapBlock(pick(ds[blockKey], fields)),
        }),
        restore: ({ id, name, type, source }) => ({ id, name, dataSpec: type, ...source }),
    };
}
