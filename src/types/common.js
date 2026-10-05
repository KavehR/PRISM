/**
 * common.js - Values and control entries shared by the type registrations.
 */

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
