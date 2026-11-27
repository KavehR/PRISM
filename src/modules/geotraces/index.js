/**
 * GEOTRACES module: the stations of GEOTRACES sections (trace elements and
 * isotopes in the ocean), one layer per station (GeotracesLayer.js): its
 * water column, coloured by the parameter chosen, filling as it was sampled
 * on the timeline. Outliner: GEOTRACES › the section › its legs › stations.
 */
import { typeRegistry } from '../../types/TypeRegistry.js';
import { DataSpec } from '../../project/Dataset.js';
import { GROUP_FIELDS, PLANAR, elevationEntries, pick } from '../../types/common.js';
import { SCREEN_SIZE_PX, SHARED, createGeotracesLayer, geotracesLayerOf } from './GeotracesLayer.js';
import { stationListEntries } from './stations.js';

const INTERPOLATION = [
    { value: 'linear', label: 'Linear' },
    { value: 'nearest', label: 'Nearest' },
];

const SCALES = [
    // Each parameter's own: logarithmic over more than two decades
    { value: 'auto', label: 'Auto' },
    { value: 'linear', label: 'Linear' },
    { value: 'log', label: 'Logarithmic' },
];

const SECTION_ICON = { char: '\u{1F30A}', color: 'inherit' };
const LEG_ICON = { char: '\u{1F6A2}', color: 'inherit' };

// The controls every station of the page shares (visualization key)
const SHARED_CONTROLS = {
    geotraces_parameter: 'parameter',
    geotraces_scale: 'scale',
    geotraces_render_mode: 'renderMode',
    geotraces_screen_size: 'screenSize',
};

typeRegistry.register({
    id: DataSpec.GEOTRACES_STATION,
    label: 'GEOTRACES Station',
    aliases: ['GEOTRACES Station'],
    renderModes: INTERPOLATION,
    projections: PLANAR,
    supportsTimeline: true,
    // A volume (its water column): the Data Centre orbit turns about the barycenter of the shown volumes and grids
    dataCentre: true,
    controls: (ds) => [
        ...elevationEntries(),
        {
            id: 'geotraces_parameter',
            label: 'Parameter',
            type: 'dropdown',
            group: 'Rendering',
            valueKey: 'visualization.parameter',
            options: {
                choices: (ds?.geotracesMetadata?.parameters || []).map((p) => ({
                    value: p.id,
                    label: p.unit ? `${p.label} (${p.unit})` : p.label,
                })),
            },
            lockable: true,
            default: SHARED.parameter,
        },
        {
            id: 'geotraces_scale',
            label: 'Colour scale',
            type: 'dropdown',
            group: 'Rendering',
            valueKey: 'visualization.scale',
            options: { choices: [...SCALES] },
            lockable: true,
            default: SHARED.scale,
        },
        {
            id: 'geotraces_render_mode',
            label: 'Interpolation',
            type: 'dropdown',
            group: 'Rendering',
            valueKey: 'visualization.renderMode',
            options: { choices: [...INTERPOLATION] },
            lockable: true,
            default: SHARED.renderMode,
        },
        {
            id: 'geotraces_opacity',
            label: 'Opacity',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.opacity',
            options: { min: 0, max: 1, step: 0.01, unit: '%' },
            lockable: true,
            default: 1.0,
        },
        {
            // One size for every station: their bridges set them all
            id: 'geotraces_screen_size',
            label: 'Size on screen',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.screenSize',
            options: { min: 1, max: 2000, step: 1, unit: 'px' },
            lockable: true,
            default: SCREEN_SIZE_PX,
        },
    ],
    bridge: createStationBridge,
    groupBridge: createGroupBridge,
    createLayer: createGeotracesLayer,
    save: saveStation,
    restore: restoreStation,
    // A bundle's section file as entries, one per station
    listEntries: stationListEntries,
    // The whole section's span: the stations fill on one timeline
    timeSpan: (ds) => {
        const tr = ds.dataMetadata?.timeRange;
        return tr?.max > tr?.min ? { range: { min: tr.min, max: tr.max }, options: { snapToHour: true } } : null;
    },
    // Sting Ray-Probe depth profiles
    probe: true,
    // The station and the shown parameter at the depth pointed at
    hover: { priority: 18 },
    // Per frame: columns keep their size on screen
    tick: true,
    outliner: {
        icon: { char: '▥', color: '#4dd0e1' },
        // Stations group by section (sub-group) and leg (folder)
        tree(ds, rows) {
            const { subgroup, leg } = ds.dataMetadata || {};
            return {
                children: rows,
                expanded: false,
                subgroup,
                subgroupIcon: subgroup ? SECTION_ICON : undefined,
                subgroupExpanded: !!subgroup,
                country: leg,
                countryIcon: leg ? LEG_ICON : undefined,
            };
        },
    },
});

/** Saved source: the section file and station it reads (bundled data, never embedded) and its metadata. */
function saveStation(ds) {
    return {
        dataSource: { ...ds.dataSource },
        dataMetadata: pick(ds.dataMetadata, [
            ...GROUP_FIELDS,
            'subgroup',
            'leg',
            'description',
            'credits',
            'timeRange',
            'valueRange',
            'unit',
        ]),
        geotracesMetadata: pick(ds.geotracesMetadata, ['section', 'station', 'parameters']),
    };
}

function restoreStation({ id, name, type, source }) {
    return { id, name, dataSpec: type, ...source };
}

/** The project's GEOTRACES station datasets. */
function stations(app) {
    return (app.projectManager?.getAllDatasets?.() ?? []).filter((ds) => ds.dataSpec === DataSpec.GEOTRACES_STATION);
}

/** A shared control on every station of the project, layers and datasets alike. */
function applyShared(app, controlId, value) {
    const key = SHARED_CONTROLS[controlId];
    for (const ds of stations(app)) {
        const layer = geotracesLayerOf(app, ds.id);
        if (!layer) {
            (ds.visualization ??= {})[key] = value;
            continue;
        }
        if (controlId === 'geotraces_parameter') layer.setParameter(value);
        else if (controlId === 'geotraces_scale') layer.setScale(value);
        else if (controlId === 'geotraces_render_mode') layer.setInterpolation(value);
        else layer.setScreenSize(value);
    }
}

/** One station's opacity on its layer and dataset. */
function applyOpacity(app, datasetId, value) {
    const ds = app.projectManager?.getDataset(datasetId);
    if (ds) ds.visualization.opacity = value;
    geotracesLayerOf(app, datasetId)?.setOpacity(value);
}

/** Controls of a station: its opacity on its layer; parameter, scale, interpolation and size on every station. */
function createStationBridge(app, datasetId) {
    return {
        applyValue(controlId, value) {
            if (controlId in SHARED_CONTROLS) return applyShared(app, controlId, value);
            if (controlId === 'geotraces_opacity') applyOpacity(app, datasetId, value);
        },
    };
}

/** A group of stations: each control reaches every station. */
function createGroupBridge(app, childDatasets) {
    const ids = childDatasets.map((d) => d.id);
    return {
        applyValue(controlId, value) {
            if (controlId in SHARED_CONTROLS) return applyShared(app, controlId, value);
            if (controlId === 'geotraces_opacity') for (const id of ids) applyOpacity(app, id, value);
        },
    };
}
