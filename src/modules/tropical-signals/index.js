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
    // Sting Ray-Probe depth profiles
    probe: true,
    outliner: {
        icon: { char: '▥', color: '#ff7043' },
        // Period entries; stations group by subgroup and country.
        tree(ds, rows) {
            if (!ds.tsMetadata?.hierarchy) return null;
            return {
                children: [...periodChildren(ds), ...rows],
                expanded: !ds.dataMetadata?.ribbonStation,
                country: ds.dataMetadata?.country,
                subgroup: ds.dataMetadata?.subgroup,
            };
        },
    },
});

/** Clickable period entries (tsMetadata.hierarchy, no tiers). */
function periodChildren(ds) {
    const hierarchy = ds.tsMetadata.hierarchy;
    const periodNodes = [];
    let idx = 0;

    for (const periodCode in hierarchy) {
        const period = hierarchy[periodCode];
        periodNodes.push({
            title: period.label,
            key: `${ds.id}_ts_period_${periodCode}`,
            data: {
                datasetId: ds.id,
                isTSPeriod: true,
                periodCode,
                periodIdx: period.layerIndex != null ? period.layerIndex : idx,
                treeIcon: { char: '\u{1F4C5}', color: '#ff7043' },
            },
        });
        idx++;
    }

    return periodNodes;
}
