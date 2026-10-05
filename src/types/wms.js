import { typeRegistry } from './TypeRegistry.js';
import { PLANAR_SPHERICAL } from './common.js';

/** OGC WMS raster overlay (server-rendered map tiles). */
typeRegistry.register({
    id: 'wms',
    label: 'WMS Overlay',
    aliases: ['WMS Overlay'],
    renderModes: [{ value: 'overlay', label: 'Raster Overlay' }],
    projections: PLANAR_SPHERICAL,
    // Layers advertising a time dimension.
    supportsTimeline: (ds) => !!ds.wmsMetadata?.dimensions?.time?.values?.length,
});
