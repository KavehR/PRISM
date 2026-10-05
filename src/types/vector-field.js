import { typeRegistry } from './TypeRegistry.js';
import { PLANAR_SPHERICAL, elevationEntries, opacityControl, colorRampControl } from './common.js';
import { createS111Bridge } from '../ui/bridges/ControlBridges.js';

/** 2-D vector field over time (IHO S-111, MEDSEA and streamed u/v currents). */
typeRegistry.register({
    id: 'vector-field',
    label: 'Vector Field',
    aliases: ['S-111 Current'],
    renderModes: [{ value: 'arrows', label: 'Vector Arrows' }],
    projections: PLANAR_SPHERICAL,
    supportsTimeline: true,
    controls: () => [...elevationEntries(), colorRampControl('s111Metadata.gradientStops'), opacityControl(1.0)],
    bridge: createS111Bridge,
});
