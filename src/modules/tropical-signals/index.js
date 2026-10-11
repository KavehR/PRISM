/**
 * Tropical Signals module: CIESM coastal water-column temperature stations,
 * one layer per station (TSLayer.js), loaded by stations.js.
 */
import { typeRegistry } from '../../types/TypeRegistry.js';
import { GROUP_FIELDS, PLANAR, elevationEntries, pick } from '../../types/common.js';
import { createTSLayer, tsLayerOf } from './TSLayer.js';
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
            // A spin-off page plays one station period at a time (its TS renderer)
            if (!APP.layers) return APP.setTSActivePeriod?.(d.datasetId, d.periodIdx);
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

/** One station's control value on its layer (a spin-off page: its TS renderer) and dataset. */
function applyToStation(app, datasetId, controlId, value) {
    const ds = app.projectManager?.getDataset(datasetId);
    const layer = tsLayerOf(app, datasetId);
    switch (controlId) {
        case 'ts_render_mode':
            if (ds) ds.visualization.renderMode = value;
            if (app.layers) layer?.setInterpolation(value);
            else app.setTSInterpolation?.(value);
            break;
        case 'ts_opacity':
            if (ds) ds.visualization.opacity = value;
            if (app.layers) layer?.setOpacity(value);
            else if (app._tsMaterial) app._tsMaterial.uniforms.opacity.value = value;
            break;
    }
}

/** Controls of a station: interpolation and opacity act on its layer. */
function createTSBridge(app, datasetId) {
    return {
        applyValue(controlId, value) {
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
            // A spin-off page: its TS renderer reaches the stations
            if (!app.layers && app.applyTSValueAll) return app.applyTSValueAll(ids, controlId, value);
            for (const id of ids) applyToStation(app, id, controlId, value);
            if (controlId === 'ts_render_mode') app.dataAnalysisPanel?.setStationInterpolation(value);
        },
    };
}
