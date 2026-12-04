/**
 * particles.js - Particles of a Lagrangian simulation (OceanParcels' Zarr
 * trajectories): each a dot moving with the timeline, coloured by a value
 * it carries, a cross where it died, a trail of its last hours; grouped by
 * their release table, an eye per group in the Outliner. A set of runs
 * (particleMetadata.runs) gives a dropdown per choice in Visualization
 * Controls (Simulation), the run they name drawn in the same row. Their
 * row on the timeline: the currents that moved them (when the dataset has
 * them), Size and Trail (Rendering's Point Size and Trail).
 */
import { typeRegistry } from './TypeRegistry.js';
import {
    GROUP_FIELDS,
    PLANAR_SPHERICAL,
    colorRampControl,
    controlFields,
    elevationEntries,
    opacityControl,
    pick,
    setField,
} from './common.js';
import {
    DEFAULT_DEAD_PX,
    DEFAULT_DENSITY_OPACITY,
    DEFAULT_POINT_PX,
    DEFAULT_TRAIL_HOURS,
    DEFAULT_TRAIL_WIDTH,
    createParticleLayer,
    particleLayerOf,
    particleTimeSpan,
    runName,
} from '../layers/ParticleLayer.js';
import { particleTimelineRow, syncParticleTimelineRow } from '../ui/components/ParticleTimelineRow.js';

const STORE_ASSET = 'store/'; // a local import's Zarr files travel in the project file under this prefix

typeRegistry.register({
    id: 'particles',
    label: 'Particle Trajectories',
    projections: PLANAR_SPHERICAL,
    // On the grown globe: lifts and heights over the growth, drawn only inside the data viewport box
    grows: true,
    globeBox: true,
    supportsTimeline: true,
    tick: true, // the currents' arrows keep their size on screen
    hover: { priority: 25 },
    controls: particleControls,
    bridge: createParticleBridge,
    createLayer: createParticleLayer,
    // The timeline's span for the dataset and how its clock reads (DatasetEventRouter)
    timeSpan: particleTimeSpan,
    // Its row on the timeline: Currents, Size, Trail (DatasetEventRouter shows it)
    timelineRow: (app, mount) =>
        particleTimelineRow(app, mount, { apply: (ds, controlId, value) => applyControl(app, ds, controlId, value) }),
    save: saveParticles,
    restore: restoreParticles,
    outliner: {
        order: 2,
        icon: { char: '⁂', color: '#f768a1' }, // ⁂
        // A row per group of release points, before the metadata rows
        tree(ds, rows) {
            const groups = ds.particleMetadata?.groups;
            if (!groups?.length) return null;
            return { children: [...groupNodes(ds, groups), ...rows], expanded: false };
        },
        rows: particleRows,
        toggle: toggleGroup,
    },
    infoRows: particleInfo,
});

function particleControls(ds) {
    const pm = ds.particleMetadata || {};
    const runs = pm.runs;
    return [
        ...elevationEntries(),
        // A dropdown per run choice (year, season, mode …)
        ...(runs?.choices || []).map((choice) => ({
            id: `run_${choice.key}`,
            label: choice.label || choice.key,
            type: 'dropdown',
            group: 'Simulation',
            valueKey: `particleMetadata.runs.pick.${choice.key}`,
            options: {
                choices: choice.values.map((v) => ({ value: String(v.value), label: v.label ?? String(v.value) })),
            },
            lockable: false,
            default: String(runs.pick?.[choice.key] ?? choice.values[0]?.value),
        })),
        {
            id: 'point_size',
            label: 'Point Size',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.pointSize',
            options: { min: 1, max: 90, step: 1, unit: 'px' },
            lockable: false,
            default: DEFAULT_POINT_PX,
        },
        {
            id: 'dead_size',
            label: 'Dead Size',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.deadSize',
            options: { min: 1, max: 90, step: 1, unit: 'px' },
            lockable: false,
            default: DEFAULT_DEAD_PX,
        },
        {
            id: 'trail_hours',
            label: 'Trail',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.trailHours',
            options: { min: 0, max: 240, step: 1, unit: 'h' },
            lockable: false,
            default: DEFAULT_TRAIL_HOURS,
        },
        {
            id: 'trail_width',
            label: 'Trail Width',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.trailWidth',
            options: { min: 1, max: 10, step: 0.5, unit: 'px' },
            lockable: false,
            default: DEFAULT_TRAIL_WIDTH,
        },
        // Its checkbox is on the timeline row (kept with the dataset, replayed by the bridge)
        ...(pm.currents
            ? [
                  {
                      id: 'currents',
                      label: pm.currents.label || 'Currents',
                      type: 'checkbox',
                      group: 'Simulation', // where the Create Spin-off dialog lists it
                      panel: 'timeline',
                      valueKey: 'visualization.currents',
                      lockable: false,
                      default: false,
                  },
              ]
            : []),
        { ...opacityControl(1.0), label: 'Individuals opacity' },
        // The currents' arrows apart from the particles
        ...(pm.currents
            ? [
                  {
                      id: 'currents_opacity',
                      label: 'Vectors opacity',
                      type: 'slider',
                      group: 'Rendering',
                      valueKey: 'visualization.currentsOpacity',
                      options: { min: 0, max: 1, step: 0.01, unit: '%' },
                      lockable: false,
                      default: 1,
                  },
              ]
            : []),
        // The accumulation map (particleMetadata.density): shown or not, its own opacity
        ...(pm.density
            ? [
                  {
                      id: 'density',
                      label: `${pm.density.label || 'Accumulation'} map`,
                      type: 'checkbox',
                      group: 'Rendering',
                      valueKey: 'visualization.density',
                      lockable: false,
                      default: true,
                  },
                  {
                      id: 'density_opacity',
                      label: 'Map opacity',
                      type: 'slider',
                      group: 'Rendering',
                      valueKey: 'visualization.densityOpacity',
                      options: { min: 0, max: 1, step: 0.01, unit: '%' },
                      lockable: false,
                      default: DEFAULT_DENSITY_OPACITY,
                  },
              ]
            : []),
        ...(pm.colorBy ? [colorRampControl(null)] : []),
    ];
}

/** Controls reach the dataset's layer; another run picked is read, its name and rows shown once it is. */
function createParticleBridge(app, datasetId) {
    return {
        applyValue(controlId, value) {
            const layer = particleLayerOf(app, datasetId);
            if (!layer) return;
            if (controlId.startsWith('run_')) {
                layer.reloadRun().then((drawn) => drawn && runShown(app, layer.dataset));
                return;
            }
            switch (controlId) {
                case 'point_size':
                    layer.setPointSize(value);
                    syncParticleTimelineRow(layer.dataset);
                    break;
                case 'dead_size':
                    layer.setDeadSize(value);
                    syncParticleTimelineRow(layer.dataset);
                    break;
                case 'trail_hours':
                    layer.setTrailHours(value);
                    syncParticleTimelineRow(layer.dataset);
                    break;
                case 'trail_width':
                    layer.setTrailWidth(value);
                    syncParticleTimelineRow(layer.dataset);
                    break;
                case 'currents':
                    layer.setCurrentsVisible(value);
                    syncParticleTimelineRow(layer.dataset);
                    break;
                case 'currents_opacity':
                    layer.setCurrentsOpacity(value);
                    break;
                case 'density':
                    layer.setDensityVisible(value);
                    break;
                case 'density_opacity':
                    layer.setDensityOpacity(value);
                    break;
                case 'opacity':
                    layer.setOpacity(value);
                    break;
                case 'color_ramp':
                    if (layer.gradient && typeof app.loadGradientForDEM === 'function') {
                        app.loadGradientForDEM(layer.gradient);
                    }
                    break;
            }
        },
    };
}

/**
 * A value set on the timeline row: kept on the dataset, applied to its layer,
 * shown by its Visualization Controls row (the selection's, when it has it).
 */
function applyControl(app, ds, controlId, value) {
    const entry = particleControls(ds).find((e) => e.id === controlId);
    const path = controlFields(typeRegistry.get('particles'), ds).get(controlId);
    if (path) setField(ds, path, value);
    createParticleBridge(app, ds.id).applyValue(controlId, value);
    const panel = app.controlPanel;
    if (entry?.label && (!entry.panel || entry.panel === 'controls') && panel?.controls?.has(entry.label)) {
        panel.setValue(entry.label, value);
    }
}

/** Another run drawn: the row takes its name and groups; if the dataset is selected, the timeline, bar and info follow. */
function runShown(app, ds) {
    const name = runName(ds);
    if (name && name !== ds.name) ds.setName(name);
    app.outlinerPanel?.refresh();
    if (app.projectManager?.activeDatasetId !== ds.id) return;
    app.datasetEventRouter?.syncTimelineForDataset(ds);
    app.navigationHelpers?.updateGoToBar();
    app.navigationHelpers?.updateDataInfo(ds);
}

/** Group rows: one per release zone, country …, with an eye. */
function groupNodes(ds, groups) {
    const layer = particleLayerOf(window.APP, ds.id);
    return groups.map((g) => ({
        title: `${g.label} (${g.count})`,
        key: `${ds.id}_group_${g.key}`,
        data: {
            datasetId: ds.id,
            groupKey: g.key,
            toggle: 'Toggle group', // eye → outliner.toggle
            visible: layer ? layer.groupVisible(g.key) : !(ds.particleMetadata.hiddenGroups || []).includes(g.key),
            treeIcon: { char: '●', color: '#f768a1' },
        },
    }));
}

/**
 * A group's eye: shows or hides its particles.
 * @returns {boolean|null} The group's new visibility (null: nothing drawn yet)
 */
function toggleGroup(d) {
    const layer = particleLayerOf(window.APP, d.datasetId);
    if (!layer) return null;
    const visible = !layer.groupVisible(d.groupKey);
    layer.setGroupVisible(d.groupKey, visible);
    return visible;
}

function particleRows(ds) {
    const pm = ds.particleMetadata || {};
    const rows = [];
    if (pm.count) rows.push(['Particles', pm.count]);
    if (pm.count && Number.isFinite(pm.died)) rows.push([pm.deadLabel || 'Died', pm.died]);
    return rows;
}

function particleInfo(ds) {
    const pm = ds.particleMetadata || {};
    const rows = [...particleRows(ds)];
    const range = pm.timeRange;
    if (range) {
        const day = (ms) => new Date(ms).toISOString().slice(0, 10);
        rows.push(['Period', `${day(range.min)} → ${day(range.max)}`]);
    }
    const d = pm.density;
    if (d?.max > 0) {
        const min = d.min > 0 ? d.min : d.max / 1000;
        rows.push([`${d.label || 'Accumulation'} map`, `${min} to ${d.max} ${d.unit || 'per km²'}, log scale`]);
    }
    if (ds.dataMetadata?.credits) rows.push(['Credits', ds.dataMetadata.credits]);
    return rows;
}

/** Saved source: where the runs are and how they read; a local import's store embedded. */
function saveParticles(ds, embed) {
    const store = ds._localData?.store;
    for (const [key, bytes] of Object.entries(store || {})) {
        embed(STORE_ASSET + key, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
    }
    return {
        dataSource: { ...ds.dataSource },
        dataMetadata: pick(ds.dataMetadata, ['bounds', 'description', 'credits', ...GROUP_FIELDS]),
        particleMetadata: pick(ds.particleMetadata, [
            'species',
            'individual',
            'variables',
            'fields',
            'currents',
            'density',
            'colorBy',
            'deadWhen',
            'deadLabel',
            'gradientStops',
            'release',
            'groupBy',
            'groupLabels',
            'groupNames',
            'clock',
            'releaseFields',
            'runs',
            'hiddenGroups',
        ]),
    };
}

function restoreParticles({ id, name, type, source, assets }) {
    // Drawn at full strength (a dataset's own default is 0.8); a saved opacity replaces it
    const options = { id, name, dataSpec: type, ...source, visualization: { opacity: 1 } };
    const files = Object.entries(assets || {}).filter(([key]) => key.startsWith(STORE_ASSET));
    if (files.length)
        options.localData = { store: Object.fromEntries(files.map(([k, b]) => [k.slice(STORE_ASSET.length), b])) };
    return options;
}
