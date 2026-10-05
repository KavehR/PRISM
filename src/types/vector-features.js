import { typeRegistry } from './TypeRegistry.js';
import { PLANAR_SPHERICAL } from './common.js';

/** Vector features: points, lines, polygons (shapefile, GeoPackage, GeoJSON, REST). */
typeRegistry.register({
    id: 'vector-features',
    label: 'Vector Features',
    aliases: ['Geo-Tectonic'],
    projections: PLANAR_SPHERICAL,
    // Colour-quantified layers (seismicity) reveal over time.
    supportsTimeline: (ds) => !!ds.dataMetadata?.colorQuantified,
});
