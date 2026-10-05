import { typeRegistry } from './TypeRegistry.js';
import { PLANAR_SPHERICAL, elevationEntries, opacityControl } from './common.js';
import { createTrackingBridge } from '../ui/bridges/ControlBridges.js';

const RENDER_MODES = [
    { value: 'lines', label: 'Trajectory Lines' },
    { value: 'points', label: 'Points Only' },
    { value: 'fatlines', label: 'Fat Lines' },
];

/** Timed trajectories of tracked individuals. */
typeRegistry.register({
    id: 'tracks',
    label: 'Tracking Data',
    aliases: ['Tracking Data'],
    renderModes: RENDER_MODES,
    projections: PLANAR_SPHERICAL,
    supportsTimeline: true,
    controls: tracksControls,
    bridge: createTrackingBridge,
});

function tracksControls(ds) {
    const range = ds.trackingMetadata.timeRange;
    return [
        ...elevationEntries(),
        // --- Rendering ---
        {
            id: 'render_mode',
            label: 'Render Mode',
            type: 'dropdown',
            group: 'Rendering',
            valueKey: 'visualization.renderMode',
            options: { choices: [...RENDER_MODES] },
            lockable: false,
            default: 'lines',
        },
        opacityControl(1.0),
        // --- Timeline ---
        {
            id: 'time_range',
            label: 'Time Range',
            type: 'dateRange',
            group: 'Timeline',
            valueKey: 'trackingMetadata.timeRange.min,trackingMetadata.timeRange.max',
            options: {
                min: range?.min || 0,
                max: range?.max || Date.now(),
            },
            lockable: false,
            default: [range?.min || 0, range?.max || Date.now()],
        },
    ];
}
