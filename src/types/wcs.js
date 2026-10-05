import { typeRegistry } from './TypeRegistry.js';

/** OGC WCS gridded coverage (own entry until the 2-D field absorbs it). */
typeRegistry.register({
    id: 'wcs',
    label: 'WCS Coverage',
    aliases: ['WCS Coverage'],
});
