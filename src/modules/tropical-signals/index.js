/**
 * Tropical Signals module: CIESM coastal water-column temperature stations,
 * one layer per station (TSLayer.js), loaded by stations.js.
 */
import { typeRegistry } from '../../types/TypeRegistry.js';
import { GROUP_FIELDS, PLANAR, elevationEntries, pick } from '../../types/common.js';
import { SCREEN_SIZE_PX, createTSLayer, tsLayerOf } from './TSLayer.js';
import { stationListEntries } from './stations.js';

const INTERPOLATION = [
    { value: 'nearest', label: 'Nearest' },
    { value: 'linear', label: 'Linear' },
];

// Country folders show the country's flag (ISO 3166 alpha-2 codes).
const COUNTRY_CODES = {
    Italy: 'it',
    Malta: 'mt',
    Cyprus: 'cy',
    Turkey: 'tr',
    Spain: 'es',
    France: 'fr',
    Croatia: 'hr',
    Greece: 'gr',
    Egypt: 'eg',
    Romania: 'ro',
    Bulgaria: 'bg',
    Lebanon: 'lb',
    Israel: 'il',
    Palestine: 'ps',
    Libya: 'ly',
    Tunisia: 'tn',
    Algeria: 'dz',
    Morocco: 'ma',
    Albania: 'al',
    Georgia: 'ge',
    Russia: 'ru',
    Ukraine: 'ua',
};

// The "Projections" ribbon sub-group.
const RIBBON_ICON = { char: '\u{1F380}', color: '#ab47bc' };

/** Flag emoji of a country (regional indicator pair), or undefined. */
function flagIcon(country) {
    const code = COUNTRY_CODES[country];
    if (!code) return undefined;
    const flag = String.fromCodePoint(...[...code.toUpperCase()].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
    return { char: flag, color: 'inherit' };
}

typeRegistry.register({
    id: 'ts-water-column',
    label: 'TS Water Column',
    aliases: ['TS Water Column'],
    renderModes: INTERPOLATION,
    projections: PLANAR,
    supportsTimeline: true,
    // A volume (its water column): the Data Centre orbit turns about the barycenter of the shown volumes and grids
    dataCentre: true,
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
            // One size for every station: their bridges set them all
            id: 'ts_screen_size',
            label: 'Size on screen',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.screenSize',
            options: { min: 1, max: 2000, step: 1, unit: 'px' },
            lockable: true,
            default: SCREEN_SIZE_PX,
        },
    ],
    bridge: createTSBridge,
    groupBridge: createTSGroupBridge,
    createLayer: createTSLayer,
    save: saveStation,
    restore: restoreStation,
    // A bundle's station list (ribbon_manifest.json) as entries
    listEntries: stationListEntries,
    // Sting Ray-Probe depth profiles
    probe: true,
    // Per frame: columns keep their size on screen
    tick: true,
    outliner: {
        icon: { char: '▥', color: '#ff7043' },
        // Period entries; stations group by subgroup and country.
        tree(ds, rows) {
            if (!ds.tsMetadata?.hierarchy) return null;
            const { country, subgroup } = ds.dataMetadata || {};
            return {
                children: [...periodChildren(ds), ...rows],
                expanded: !ds.dataMetadata?.ribbonStation,
                country,
                countryIcon: flagIcon(country),
                subgroup,
                subgroupIcon: subgroup ? RIBBON_ICON : undefined,
            };
        },
        // A period clicked: the timeline shows that period
        activate(d) {
            const APP = window.APP;
            if (!d.isTSPeriod || !APP) return;
            const period = APP.projectManager?.getDataset(d.datasetId)?.tsMetadata?.hierarchy?.[d.periodCode];
            if (!period || !APP.timelinePanel) return;
            APP.timelinePanel.setTimeRange(
                { min: period.firstEpoch * 1000, max: period.lastEpoch * 1000 },
                { snapToHour: true }
            );
            APP.timelinePanel.setTitle(`Timeline: TS – ${period.label}`);
            APP.timelinePanel.show();
        },
    },
});

/** Saved source: the station file it reads (bundled data, never embedded) and its metadata. */
function saveStation(ds) {
    return {
        dataSource: { ...ds.dataSource },
        dataMetadata: pick(ds.dataMetadata, [
            ...GROUP_FIELDS,
            'subgroup',
            'country',
            'ribbonStation',
            'description',
            'valueRange',
            'unit',
            'marineHeatwave',
        ]),
        tsMetadata: pick(ds.tsMetadata, ['station', 'depths', 'temperature', 'hierarchy', 'periodCount', 'timeRange']),
    };
}

function restoreStation({ id, name, type, source }) {
    return { id, name, dataSpec: type, ...source };
}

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

/** One station's control value on its layer and dataset. */
function applyToStation(app, datasetId, controlId, value) {
    const ds = app.projectManager?.getDataset(datasetId);
    const layer = tsLayerOf(app, datasetId);
    switch (controlId) {
        case 'ts_render_mode':
            if (ds) ds.visualization.renderMode = value;
            layer?.setInterpolation(value);
            break;
        case 'ts_opacity':
            if (ds) ds.visualization.opacity = value;
            layer?.setOpacity(value);
            break;
    }
}

/** Every station of the project at one size on screen (px). */
function setStationsSize(app, px) {
    for (const ds of app.projectManager?.getAllDatasets?.() ?? []) {
        if (ds.dataSpec !== 'ts-water-column') continue;
        const layer = tsLayerOf(app, ds.id);
        if (layer?._sizePx === px && ds.visualization?.screenSize === px) continue;
        if (layer) layer.setScreenSize(px);
        else (ds.visualization ??= {}).screenSize = px;
    }
}

/** Controls of a station: interpolation and opacity act on its layer, its size on every station. */
function createTSBridge(app, datasetId) {
    return {
        applyValue(controlId, value) {
            if (controlId === 'ts_screen_size') return setStationsSize(app, value);
            applyToStation(app, datasetId, controlId, value);
            // The probe graph steps between depths unless linear
            if (controlId === 'ts_render_mode') app.dataAnalysisPanel?.setStationInterpolation(value);
        },
    };
}

/** A group of stations: each control reaches every station. */
function createTSGroupBridge(app, childDatasets) {
    const ids = childDatasets.map((d) => d.id);
    return {
        applyValue(controlId, value) {
            if (controlId === 'ts_screen_size') return setStationsSize(app, value);
            for (const id of ids) applyToStation(app, id, controlId, value);
            if (controlId === 'ts_render_mode') app.dataAnalysisPanel?.setStationInterpolation(value);
        },
    };
}
