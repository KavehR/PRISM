/**
 * Tropical Signals module: CIESM coastal water-column temperature stations.
 */
import { typeRegistry } from '../../types/TypeRegistry.js';
import { PLANAR, elevationEntries } from '../../types/common.js';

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
        // Period entry clicked — switch active period (pass datasetId for multi-station)
        activate(d) {
            if (d.isTSPeriod && d.periodIdx != null && window.APP?.setTSActivePeriod) {
                window.APP.setTSActivePeriod(d.datasetId, d.periodIdx);
            }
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

/**
 * Create a bridge for TS_WATER_COLUMN datasets (Tropical Signals).
 */
function createTSBridge(app, datasetId) {
    return {
        applyValue(controlId, value) {
            switch (controlId) {
                case 'ts_render_mode':
                    if (app.setTSInterpolation) app.setTSInterpolation(value);
                    break;
                case 'ts_opacity':
                    if (app._tsMaterial) app._tsMaterial.uniforms.opacity.value = value;
                    break;
                case 'ts_height_exag':
                    if (app.setTSHeightExaggeration) app.setTSHeightExaggeration(value);
                    break;
            }
        },
    };
}

/**
 * Fan-out bridge for a group of TS stations: the station registry is
 * iterated directly via APP.applyTSValueAll.
 */
function createTSGroupBridge(app, childDatasets) {
    const childIds = childDatasets.map((d) => d.id);
    return {
        applyValue(controlId, value) {
            if (typeof app.applyTSValueAll === 'function') {
                app.applyTSValueAll(childIds, controlId, value);
            }
        },
    };
}
