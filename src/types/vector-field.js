import { typeRegistry } from './TypeRegistry.js';
import { PLANAR_SPHERICAL, elevationEntries, opacityControl, colorRampControl } from './common.js';
import { createS111Bridge } from '../ui/bridges/ControlBridges.js';
import { createVectorFieldLayer, vectorFieldLayerOf } from '../layers/VectorFieldLayer.js';

/** 2-D vector field over time (IHO S-111, MEDSEA and streamed u/v currents). */
typeRegistry.register({
    id: 'vector-field',
    label: 'Vector Field',
    aliases: ['S-111 Current'],
    renderModes: [{ value: 'arrows', label: 'Vector Arrows' }],
    projections: PLANAR_SPHERICAL,
    supportsTimeline: true,
    tick: true, // screen-space arrows, particle and smoke flow
    controls: () => [...elevationEntries(), colorRampControl('s111Metadata.gradientStops'), opacityControl(1.0)],
    bridge: createS111Bridge,
    createLayer: createVectorFieldLayer,
    // The layer's speed ramp (fields with a speed scale)
    loadGradient(app, ds) {
        const ramp = vectorFieldLayerOf(app, ds.id)?.gradient;
        if (!ramp || typeof app.loadGradientForDEM !== 'function') return false;
        app.loadGradientForDEM(ramp);
        return true;
    },
    outliner: {
        order: 2.5,
        icon: { char: '⚓', color: '#4fc3f7' },
        tree(ds, rows) {
            if (!ds.s111Metadata?.hierarchy) return null;
            return { children: [...gridNodes(ds), ...rows], expanded: true, country: ds.dataMetadata?.country };
        },
        toggle: toggleGrids,
    },
    rawData: vectorFieldRawData,
});

/** Raw Data table: cells of the shown grids at their step (3-D: surface slice). */
function vectorFieldRawData(APP, dataset) {
    const layer = vectorFieldLayerOf(APP, dataset.id);
    const columns = [
        { key: 'id', label: 'ID' },
        { key: 'lat', label: 'Lat (°)' },
        { key: 'lon', label: 'Lon (°)' },
        { key: 'speed', label: 'Speed (m/s)' },
        { key: 'direction', label: 'Direction (°)' },
    ];
    const rows = (layer?.cells() || []).map((cell, id) => ({
        id,
        lat: +cell.lat.toFixed(4),
        lon: +cell.lon.toFixed(4),
        speed: +cell.speed.toFixed(3),
        direction: +(cell.direction || 0).toFixed(1),
    }));
    if (!rows.length) return null;
    return { columns, rows, threshold: null };
}

/** Hierarchy entries (grids) under an Outliner node: a tier, a period or one grid. */
function entriesOf(ds, d) {
    const hierarchy = ds.s111Metadata.hierarchy;
    const tiers = d.gridTier === undefined ? Object.values(hierarchy) : [hierarchy[d.gridTier]].filter(Boolean);
    const entries = [];
    for (const tier of tiers) {
        for (const [key, period] of Object.entries(tier.periods || {})) {
            if (d.gridPeriod !== undefined && key !== d.gridPeriod) continue;
            for (const l of period.layers)
                if (d.gridIndex === undefined || l.layerIndex === d.gridIndex) entries.push(l);
        }
    }
    return entries;
}

/**
 * Eye of a tier, a period or one grid: flips its grids on the dataset's layer.
 * @returns {boolean|null} The node's new visibility (null: nothing to flip)
 */
function toggleGrids(d) {
    const ds = window.APP?.projectManager?.getDataset(d.datasetId);
    if (!ds?.s111Metadata?.hierarchy) return null;
    const entries = entriesOf(ds, d);
    if (!entries.length) return null;
    const visible = !entries.some((l) => l.visible !== false);
    for (const l of entries) l.visible = visible;
    vectorFieldLayerOf(window.APP, d.datasetId)?.setGridsVisible(
        entries.map((l) => l.layerIndex),
        visible
    );
    return visible;
}

/** Tier → period → grid folders (s111Metadata.hierarchy), each with an eye. */
function gridNodes(ds) {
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
                    gridIndex: layer.layerIndex,
                    toggle: 'Toggle layer', // eye → outliner.toggle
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
                    gridTier: tierKey,
                    gridPeriod: periodKey,
                    toggle: 'Toggle period',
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
                gridTier: tierKey,
                toggle: 'Toggle tier',
                visible: Object.values(tier.periods).some((p) => p.layers.some((l) => l.visible !== false)),
                treeIcon: { char: '\u{1F4C1}', color: '#4fc3f7' },
            },
            children: periodNodes,
        });
    }

    return tierNodes;
}
