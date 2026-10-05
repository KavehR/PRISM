import { typeRegistry } from './TypeRegistry.js';

/** Vector features: points, lines, polygons (shapefile, GeoPackage, GeoJSON, REST). */
typeRegistry.register({
    id: 'vector-features',
    label: 'Vector Features',
    aliases: ['Geo-Tectonic'],
});
