import { typeRegistry } from './TypeRegistry.js';
import { PLANAR_SPHERICAL } from './common.js';

/** IHO S-104 water level over time (own entry until the 2-D field absorbs it). */
typeRegistry.register({
    id: 's104',
    label: 'S-104 Water Level',
    aliases: ['S-104 Water Level'],
    renderModes: [{ value: 'surface', label: 'Surface' }],
    projections: PLANAR_SPHERICAL,
    supportsTimeline: true,
});
