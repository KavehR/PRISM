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
    outliner: {
        order: 2,
        icon: { char: '✈', color: '#ff9f43' },
        // Country → individual folders before the metadata rows.
        tree(ds, rows) {
            if (!ds.trackingMetadata?.hierarchy) return null;
            return { children: [...trackingChildren(ds), ...rows], expanded: false, country: ds.dataMetadata?.country };
        },
        rows(ds) {
            const h = ds.trackingMetadata?.hierarchy;
            if (!h) return [];
            return [
                ['Countries', Object.keys(h).length],
                ['Individuals', Object.values(h).reduce((sum, arr) => sum + arr.length, 0)],
            ];
        },
    },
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

/** Country folders of individual tracks (trackingMetadata.hierarchy). */
function trackingChildren(ds) {
    const hierarchy = ds.trackingMetadata.hierarchy;
    const colors = ds.trackingMetadata.individualColors || {};
    const countryNodes = [];

    for (const country in hierarchy) {
        const individuals = hierarchy[country];
        const individualNodes = individuals.map((ind) => ({
            title: `${ind.deviceId} (${ind.recordCount} pts)`,
            key: `${ds.id}_${ind.key}`,
            data: {
                datasetId: ds.id,
                individualKey: ind.key,
                isIndividual: true,
                color: ind.color || colors[ind.key],
                visible: true,
                treeIcon: { char: '●', color: 'inherit' },
            },
        }));

        countryNodes.push({
            title: `${country} (${individuals.length})`,
            key: `${ds.id}_country_${country}`,
            expanded: false,
            folder: true,
            data: {
                datasetId: ds.id,
                isCountry: true,
                country: country,
                treeIcon: { char: '\u{1F4C1}', color: '#ff9f43' },
            },
            children: individualNodes,
        });
    }

    return countryNodes;
}
