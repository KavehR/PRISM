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
    rawData: vectorFieldRawData,
});

/** Raw Data table: cells of the visible layers at the current step (3-D: surface slice). */
function vectorFieldRawData(APP, dataset) {
    const layers = APP.s111Renderer?.layersForDataset(dataset).filter((l) => l._userVisible) || [];

    const columns = [
        { key: 'id', label: 'ID' },
        { key: 'lat', label: 'Lat (°)' },
        { key: 'lon', label: 'Lon (°)' },
        { key: 'speed', label: 'Speed (m/s)' },
        { key: 'direction', label: 'Direction (°)' },
    ];

    const rows = [];
    let id = 0;
    for (const layer of layers) {
        for (const cell of layer.getCells()) {
            rows.push({
                id: id++,
                lat: +cell.lat.toFixed(4),
                lon: +cell.lon.toFixed(4),
                speed: +cell.speed.toFixed(3),
                direction: +(cell.direction || 0).toFixed(1),
            });
        }
    }
    if (!rows.length) return null;
    return { columns, rows, threshold: null };
}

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
