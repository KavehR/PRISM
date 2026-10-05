import { typeRegistry } from './TypeRegistry.js';

/** 2-D scalar field (lat × lon grid, optional time frames). */
typeRegistry.register({
    id: '2d-field',
    label: '2-D Field',
    aliases: ['2D Overlay'],
});
