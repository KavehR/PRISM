/**
 * Tsunami module (C6 World Tsunami Risk; Kaveh 2026-11-11). Types:
 * `wave-fans`, each tsunami's fronts from its moved plate to the coasts it
 * floods worst at a long wave's speed (2026-11-12, "C: real wave speed"), red
 * bands reddening toward those coasts, the plate pulsing, arrows flashing in
 * turn (WaveFansLayer.js; tools/tsunami/origins.mjs and fronts.mjs:
 * waves.json, fronts.bin); and
 * `flood-outlines`, the edges of the flood map's bands as lines of constant
 * screen width, loaded by view (FloodOutlinesLayer.js, line tiles of
 * tools/tsunami/outlines.mjs). Bundle: data/bundles/tsunami.json, dataSource
 * {type, path}.
 */
import { typeRegistry } from '../../types/TypeRegistry.js';
import { GROUP_FIELDS, PLANAR_SPHERICAL, opacityControl, pick } from '../../types/common.js';
import { createWaveFansLayer } from './WaveFansLayer.js';
import { DEFAULT_WIDTH, createFloodOutlinesLayer } from './FloodOutlinesLayer.js';

// Saved source: the file or folder it reads (bundled data, never embedded)
const save = (ds) => ({
    dataSource: { ...ds.dataSource },
    dataMetadata: pick(ds.dataMetadata, [...GROUP_FIELDS, 'description', 'infoRows', 'references', 'years']),
});

/** The years its earthquakes were recorded, first and last (dataMetadata.years; negative: BC): a row, or none. */
function recordedRows(ds) {
    const years = ds.dataMetadata?.years;
    if (!Array.isArray(years) || years.length !== 2) return [];
    const year = (y) => (y < 0 ? `${-y} BC` : String(y));
    return [['Recorded', `${year(years[0])} – ${year(years[1])}`]];
}
const restore = ({ id, name, type, source }) => ({ id, name, dataSpec: type, ...source });
const bridges = {
    bridge: (app, datasetId) => ({ applyValue: (controlId, value) => apply(app, [datasetId], controlId, value) }),
    groupBridge: (app, children) => {
        const ids = children.map((d) => d.id);
        return { applyValue: (controlId, value) => apply(app, ids, controlId, value) };
    },
};

typeRegistry.register({
    id: 'wave-fans',
    label: 'Tsunami waves',
    projections: PLANAR_SPHERICAL,
    // On the grown globe: its lift over the growth, drawn only inside the data viewport box
    grows: true,
    globeBox: true,
    controls: () => [opacityControl(1)],
    ...bridges,
    createLayer: createWaveFansLayer,
    save,
    restore,
    // Per frame: the bands and arrows move
    tick: true,
    // Asked after the faults (16) and the other points and lines: the waves lie under them
    hover: { priority: 30 },
    // Kaveh 2026-11-11: "include the min / max periods they were recorded" in the expanded row and Data Info
    outliner: { rows: recordedRows },
    infoRows: (ds) => [...(ds._fanCount ? [['Waves', ds._fanCount.toLocaleString('en-US')]] : []), ...recordedRows(ds)],
});

typeRegistry.register({
    id: 'flood-outlines',
    label: 'Flood outlines',
    projections: PLANAR_SPHERICAL,
    // On the grown globe: heights over the growth, drawn only inside the data viewport box (its tiles)
    grows: true,
    globeBox: true,
    controls: () => [
        opacityControl(1),
        {
            id: 'lineWidth',
            label: 'Line Width',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.lineWidth',
            options: { min: 1, max: 8, step: 0.5, unit: 'px' },
            lockable: false,
            default: DEFAULT_WIDTH,
        },
    ],
    ...bridges,
    createLayer: createFloodOutlinesLayer,
    save,
    restore,
    // Per rendered frame: the globe's horizon follows the camera
    tick: true,
    infoRows: (ds) => {
        const km = ds._outlineKm;
        if (!km) return [];
        const f = (v) => `${Math.round(v).toLocaleString('en-US')} km`;
        return [['Outlines', `red ${f(km[2])}, yellow ${f(km[1])}, green ${f(km[0])}`]];
    },
});

/** A control's value on the datasets' layers and on the datasets. */
function apply(app, ids, controlId, value) {
    const set = { opacity: 'setOpacity', lineWidth: 'setLineWidth' }[controlId];
    if (!set) return;
    for (const id of ids) {
        const ds = app.projectManager?.getDataset(id);
        if (ds) ds.visualization[controlId] = value;
        app.layers?.get(id)?.[set]?.(value);
    }
}
