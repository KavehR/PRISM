/**
 * Tropical Signals module: CIESM coastal water-column temperature stations.
 */
import { typeRegistry } from '../../types/TypeRegistry.js';
import { PLANAR, elevationEntries } from '../../types/common.js';
import { createTSBridge, createTSGroupBridge } from '../../ui/bridges/ControlBridges.js';

const INTERPOLATION = [
    { value: 'nearest', label: 'Nearest' },
    { value: 'linear', label: 'Linear' },
];

typeRegistry.register({
    id: 'ts-water-column',
    label: 'TS Water Column',
    aliases: ['TS Water Column'],
    renderModes: INTERPOLATION,
    projections: PLANAR,
    supportsTimeline: true,
    controls: () => [
        ...elevationEntries(),
        {
            id: 'ts_render_mode',
            label: 'Interpolation',
            type: 'dropdown',
            group: 'Rendering',
            valueKey: 'visualization.renderMode',
            options: { choices: [...INTERPOLATION] },
            lockable: true,
            default: 'linear',
        },
        {
            id: 'ts_opacity',
            label: 'Opacity',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.opacity',
            options: { min: 0, max: 1, step: 0.01, unit: '%' },
            lockable: true,
            default: 1.0,
        },
        {
            id: 'ts_height_exag',
            label: 'Height Exaggeration',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.heightExag',
            options: { min: 1, max: 2000, step: 1, unit: '×' },
            lockable: true,
            default: 100,
        },
    ],
    bridge: createTSBridge,
    groupBridge: createTSGroupBridge,
});
