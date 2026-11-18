import { typeRegistry } from './TypeRegistry.js';
import { GROUP_FIELDS, PLANAR_SPHERICAL, elevationEntries, opacityControl, pick } from './common.js';
import { createCoastlineBridge } from '../ui/bridges/ControlBridges.js';
import { createCoastlineLayer } from '../layers/CoastlineLayer.js';

/** Base-layer coastlines (overview file + HD tile pyramid). */
typeRegistry.register({
    id: 'coastlines',
    label: 'Coastlines',
    aliases: ['Coastlines'],
    renderModes: [{ value: 'lines', label: 'Lines' }],
    projections: PLANAR_SPHERICAL,
    // On the grown globe: its lift over the growth, drawn only inside the data viewport box
    grows: true,
    globeBox: true,
    controls: () => [...elevationEntries(), opacityControl(1.0)],
    bridge: createCoastlineBridge,
    createLayer: createCoastlineLayer,
    // The file or tile folder they are read from
    save: (ds) => ({
        dataSource: { ...ds.dataSource },
        dataMetadata: pick(ds.dataMetadata, ['description', ...GROUP_FIELDS]),
    }),
    restore: ({ id, name, type, source }) => ({ id, name, dataSpec: type, ...source }),
    outliner: { order: 0, icon: { char: '⌇', color: '#ffcc80' } },
});
