import { typeRegistry } from './TypeRegistry.js';
import { PLANAR_SPHERICAL, elevationEntries, opacityControl } from './common.js';

/** Base-layer coastlines (overview file + HD tile pyramid). */
typeRegistry.register({
    id: 'coastlines',
    label: 'Coastlines',
    aliases: ['Coastlines'],
    renderModes: [{ value: 'lines', label: 'Lines' }],
    projections: PLANAR_SPHERICAL,
    controls: () => [...elevationEntries(), opacityControl(1.0)],
});
