import { typeRegistry } from './TypeRegistry.js';
import { PLANAR_SPHERICAL } from './common.js';

/** OGC WCS gridded coverage (own entry until the 2-D field absorbs it). */
typeRegistry.register({
    id: 'wcs',
    label: 'WCS Coverage',
    aliases: ['WCS Coverage'],
    renderModes: [{ value: 'coverage', label: 'Gridded Coverage' }],
    projections: PLANAR_SPHERICAL,
});
