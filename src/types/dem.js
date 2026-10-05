import { typeRegistry } from './TypeRegistry.js';
import { PLANAR_SPHERICAL } from './common.js';

/** Tiled elevation pyramid (GEBCO, VGG). */
typeRegistry.register({
    id: 'dem',
    label: 'Tiled DEM',
    aliases: ['Tiled DEM'],
    renderModes: [
        { value: 'surface', label: 'Surface' },
        { value: 'wireframe', label: 'Wireframe' },
    ],
    projections: PLANAR_SPHERICAL,
    supportsClipping: true,
});
