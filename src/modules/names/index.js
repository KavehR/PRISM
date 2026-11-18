/**
 * Names module (Kaveh 2026-11-10): names over the 3-D view, one dataset per
 * row, each with its eye: Countries, Capitals and Cities (Natural Earth), and
 * nine families of named seafloor features (GEBCO Gazetteer, EMODnet mud
 * volcanoes): families.js. The labels are the Bathymetric Flight's
 * (src/ui/labels/LabelBoard.js), placed on PRISM's plane and globe
 * (NamesBoard.js). Bundle: data/bundles/names.json.
 */
import { typeRegistry } from '../../types/TypeRegistry.js';
import { GROUP_FIELDS, PLANAR_SPHERICAL, opacityControl, pick } from '../../types/common.js';
import { createNamesLayer } from './NamesLayer.js';
import { rowOf } from './families.js';

typeRegistry.register({
    id: 'names',
    label: 'Names',
    projections: PLANAR_SPHERICAL,
    // On the grown globe: heights over the growth, names only inside the data viewport box
    grows: true,
    globeBox: true,
    controls: () => [
        opacityControl(1),
        {
            id: 'names_text_size',
            label: 'Text size',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.textScale',
            options: { min: 0.5, max: 2, step: 0.05, unit: '×' },
            lockable: true,
            default: 1,
        },
    ],
    bridge: (app, datasetId) => ({ applyValue: (controlId, value) => apply(app, [datasetId], controlId, value) }),
    groupBridge: (app, children) => {
        const ids = children.map((d) => d.id);
        return { applyValue: (controlId, value) => apply(app, ids, controlId, value) };
    },
    createLayer: createNamesLayer,
    // Saved source: the names file and row it reads (bundled data, never embedded)
    save: (ds) => ({
        dataSource: { ...ds.dataSource },
        dataMetadata: pick(ds.dataMetadata, [...GROUP_FIELDS, 'description']),
    }),
    restore: ({ id, name, type, source }) => ({ id, name, dataSpec: type, ...source }),
    // The name under the pointer, asked before the points below it
    hover: { priority: 12 },
    // Per frame: names follow the camera
    tick: true,
    infoRows: (ds) => (ds._namesCount ? [['Names', ds._namesCount.toLocaleString('en-US')]] : []),
    outliner: {
        icon: (ds) => {
            const row = rowOf(ds.dataSource);
            return row ? { char: row.icon, color: row.color } : undefined;
        },
    },
});

/** A control's value on the datasets' layers and on the datasets. */
function apply(app, ids, controlId, value) {
    for (const id of ids) {
        const ds = app.projectManager?.getDataset(id);
        const layer = app.layers?.get(id);
        if (controlId === 'opacity') {
            if (ds) ds.visualization.opacity = value;
            layer?.setOpacity(value);
        } else if (controlId === 'names_text_size') {
            if (ds) ds.visualization.textScale = value;
            layer?.setTextScale?.(value);
        }
    }
}
