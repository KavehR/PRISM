import { typeRegistry } from './TypeRegistry.js';

/** OGC WFS vector features (own entry until vector features absorb it). */
typeRegistry.register({
    id: 'wfs',
    label: 'WFS Vector',
    aliases: ['WFS Vector'],
});
