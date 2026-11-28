import { typeRegistry } from './TypeRegistry.js';
import { GROUP_FIELDS, PLANAR_SPHERICAL, elevationEntries, opacityControl, colorRampControl, pick } from './common.js';
import { createS111Bridge } from '../ui/bridges/ControlBridges.js';
import {
    createVectorFieldLayer,
    gridFromValues,
    gridToValues,
    vectorFieldLayerOf,
} from '../layers/VectorFieldLayer.js';

/** 2-D vector field over time (IHO S-111, MEDSEA and streamed u/v currents). */
typeRegistry.register({
    id: 'vector-field',
    label: 'Vector Field',
    aliases: ['S-111 Current'],
    renderModes: [{ value: 'arrows', label: 'Vector Arrows' }],
    projections: PLANAR_SPHERICAL,
    supportsTimeline: true,
    hover: { priority: 10 },
    tick: true, // screen-space arrows, particle and smoke flow
    // On the grown globe: lifts and depths over the growth, drawn only inside the data viewport box
    grows: true,
    globeBox: true,
    // The ramp's stops travel with the dataset's source (s111Metadata).
    controls: () => [...elevationEntries(), colorRampControl(null), opacityControl(1.0)],
    bridge: createS111Bridge,
    createLayer: createVectorFieldLayer,
    save: saveVectorField,
    restore: restoreVectorField,
    // The layer's speed ramp (fields with a speed scale)
    loadGradient(app, ds) {
        const ramp = vectorFieldLayerOf(app, ds.id)?.gradient;
        if (!ramp || typeof app.loadGradientForDEM !== 'function') return false;
        app.loadGradientForDEM(ramp, ds);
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

// What a project file embeds per grid: its name and metadata, and its values
const gridMeta = (i) => `grid-${i}.json`;
const gridValues = (i) => `grid-${i}.bin`;

/**
 * Whether the grids travel in the project file: an import's always, a
 * stream's in a portable save; grid files are read again from where they are.
 */
function embedsGrids(ds, portable) {
    if (!ds._localData?.grids?.length) return false;
    return !ds.dataSource?.request || portable;
}

/** Saved source: grid files, service request or embedded grids; the hierarchy with its eyes; how it draws. */
function saveVectorField(ds, embed, { portable } = {}) {
    if (embedsGrids(ds, portable)) {
        ds._localData.grids.forEach((g, i) => {
            embed(gridMeta(i), new TextEncoder().encode(JSON.stringify({ name: g.name, meta: g.meta })));
            const values = gridToValues(g);
            embed(gridValues(i), new Uint8Array(values.buffer, values.byteOffset, values.byteLength));
        });
    }
    return {
        dataSource: { ...ds.dataSource },
        dataMetadata: pick(ds.dataMetadata, [
            'bounds',
            'description',
            ...GROUP_FIELDS,
            'unit',
            'remoteQuery',
            'currentsMode',
            'currentsDepthAxis',
        ]),
        s111Metadata: pick(ds.s111Metadata, [
            'hierarchy',
            'timeRange',
            'year',
            'org',
            'layerCount',
            'display',
            'speedScale',
            'gradientStops',
        ]),
    };
}

function restoreVectorField({ id, name, type, source, assets }) {
    const options = { id, name, dataSpec: type, ...source };
    const grids = [];
    for (let i = 0; assets?.[gridMeta(i)] && assets[gridValues(i)]; i++) {
        const { name: gridName, meta } = JSON.parse(new TextDecoder().decode(assets[gridMeta(i)]));
        const bytes = assets[gridValues(i)];
        const values = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
        grids.push(gridFromValues(gridName, meta, values));
    }
    if (grids.length) options.localData = { grids };
    return options;
}

/** Raw Data table: cells of the shown grids at their step (3-D: surface slice). */
function vectorFieldRawData(APP, dataset) {
    const layer = vectorFieldLayerOf(APP, dataset.id);
    const unit = dataset.dataMetadata?.unit;
    const columns = [
        { key: 'id', label: 'ID' },
        { key: 'lat', label: 'Lat (°)' },
        { key: 'lon', label: 'Lon (°)' },
        { key: 'speed', label: unit ? `Speed (${unit})` : 'Speed' },
        { key: 'direction', label: 'Direction (°)' },
    ];
    const rows = (layer?.cells() || []).map((cell, id) => ({
        id,
        _key: cell.key,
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
