import { typeRegistry } from './TypeRegistry.js';
import { PLANAR_SPHERICAL } from './common.js';

/** 2-D scalar field (lat × lon grid, optional time frames). */
typeRegistry.register({
    id: '2d-field',
    label: '2-D Field',
    aliases: ['2D Overlay'],
    projections: PLANAR_SPHERICAL,
    outliner: { order: 4, icon: { char: '□', color: '#ce93d8' } },
});
