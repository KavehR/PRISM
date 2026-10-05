import { typeRegistry } from './TypeRegistry.js';

/** Gridded 3-D volume (lon × lat × depth, optional time frames) from any source. */
typeRegistry.register({
    id: 'volume',
    label: '3D Volumetric',
    aliases: ['3D Volumetric'],
});
