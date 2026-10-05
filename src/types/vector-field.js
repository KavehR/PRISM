import { typeRegistry } from './TypeRegistry.js';
import { PLANAR_SPHERICAL, elevationEntries, opacityControl, colorRampControl } from './common.js';
import { createS111Bridge } from '../ui/bridges/ControlBridges.js';

/** 2-D vector field over time (IHO S-111, MEDSEA and streamed u/v currents). */
typeRegistry.register({
    id: 'vector-field',
    label: 'Vector Field',
    aliases: ['S-111 Current'],
    renderModes: [{ value: 'arrows', label: 'Vector Arrows' }],
    projections: PLANAR_SPHERICAL,
    supportsTimeline: true,
    controls: () => [...elevationEntries(), colorRampControl('s111Metadata.gradientStops'), opacityControl(1.0)],
    bridge: createS111Bridge,
    outliner: {
        order: 2.5,
        icon: { char: '⚓', color: '#4fc3f7' },
        tree(ds, rows) {
            if (!ds.s111Metadata?.hierarchy) return null;
            return { children: [...s111Children(ds), ...rows], expanded: true, country: ds.dataMetadata?.country };
        },
    },
});

/** S-111 tier → period → layer folders (s111Metadata.hierarchy). */
function s111Children(ds) {
    const hierarchy = ds.s111Metadata.hierarchy;
    const tierNodes = [];

    for (const tierKey in hierarchy) {
        const tier = hierarchy[tierKey];
        const periodNodes = [];

        for (const periodKey in tier.periods) {
            const period = tier.periods[periodKey];
            const layerNodes = period.layers.map((layer) => ({
                title: layer.areaCode || layer.name,
                key: `${ds.id}_s111_${layer.layerIndex}`,
                data: {
                    datasetId: ds.id,
                    isS111Layer: true,
                    layerIndex: layer.layerIndex,
                    visible: layer.visible !== false,
                    treeIcon: { char: '→', color: 'inherit' },
                },
            }));

            // Enriched label: "Jun 1-4 (18) 2025 (SHOM)"
            const countStr = `(${period.layers.length})`;
            const yearStr = period.year || ds.s111Metadata?.year || '';
            const orgStr = period.org || ds.s111Metadata?.org || '';
            const periodTitle = `${period.label} ${countStr}${yearStr ? ' ' + yearStr : ''}${orgStr ? ' (' + orgStr + ')' : ''}`;

            periodNodes.push({
                title: periodTitle,
                key: `${ds.id}_s111_period_${tierKey}_${periodKey}`,
                expanded: false,
                folder: true,
                data: {
                    datasetId: ds.id,
                    isS111Period: true,
                    tierKey,
                    periodKey,
                    periodLabel: period.label,
                    year: yearStr,
                    org: orgStr,
                    visible: period.layers.some((l) => l.visible !== false),
                    treeIcon: { char: '\u{1F4C5}', color: '#81d4fa' },
                },
                children: layerNodes,
            });
        }

        const totalLayers = Object.keys(tier.periods).reduce((sum, pk) => sum + tier.periods[pk].layers.length, 0);
        tierNodes.push({
            title: `${tier.label} (${totalLayers})`,
            key: `${ds.id}_s111_tier_${tierKey}`,
            expanded: true,
            folder: true,
            data: {
                datasetId: ds.id,
                isS111Tier: true,
                tierKey,
                visible: Object.values(tier.periods).some((p) => p.layers.some((l) => l.visible !== false)),
                treeIcon: { char: '\u{1F4C1}', color: '#4fc3f7' },
            },
            children: periodNodes,
        });
    }

    return tierNodes;
}
