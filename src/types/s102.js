import { typeRegistry } from './TypeRegistry.js';
import { PLANAR_SPHERICAL, elevationEntries, colorRampControl } from './common.js';

/** IHO S-102 bathymetric surface (own entry until the 2-D field absorbs it). */
typeRegistry.register({
    id: 's102',
    label: 'S-102 Bathymetry',
    aliases: ['S-102 Bathymetry'],
    renderModes: [{ value: 'surface', label: 'Surface' }],
    projections: PLANAR_SPHERICAL,
    controls: () => [...elevationEntries(), colorRampControl('s102Metadata.gradientStops')],
});
