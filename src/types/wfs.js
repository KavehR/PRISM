import { typeRegistry } from './TypeRegistry.js';
import { PLANAR_SPHERICAL } from './common.js';

/** OGC WFS vector features (own entry until vector features absorb it). */
typeRegistry.register({
    id: 'wfs',
    label: 'WFS Vector',
    aliases: ['WFS Vector'],
    renderModes: [{ value: 'vector', label: 'Vector Overlay' }],
    projections: PLANAR_SPHERICAL,
});
