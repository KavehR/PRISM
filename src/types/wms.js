import { typeRegistry } from './TypeRegistry.js';

/** OGC WMS raster overlay (server-rendered map tiles). */
typeRegistry.register({
    id: 'wms',
    label: 'WMS Overlay',
    aliases: ['WMS Overlay'],
});
