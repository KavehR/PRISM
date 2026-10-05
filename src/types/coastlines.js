import { typeRegistry } from './TypeRegistry.js';
import { PLANAR_SPHERICAL, elevationEntries, opacityControl } from './common.js';
import { createCoastlineBridge } from '../ui/bridges/ControlBridges.js';

/** Base-layer coastlines (overview file + HD tile pyramid). */
typeRegistry.register({
    id: 'coastlines',
    label: 'Coastlines',
    aliases: ['Coastlines'],
    renderModes: [{ value: 'lines', label: 'Lines' }],
    projections: PLANAR_SPHERICAL,
    controls: () => [...elevationEntries(), opacityControl(1.0)],
    bridge: createCoastlineBridge,
    outliner: { order: 0, icon: { char: '⌇', color: '#ffcc80' } },
});
