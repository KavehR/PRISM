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
    controls: vectorFeaturesControls,
});

function vectorFeaturesControls(ds) {
    const meta = ds.dataMetadata;
    // Color-quantified layers (seismicity) use per-vertex
    // coloring — a single color picker doesn't apply.
    if (meta.colorQuantified) return [];
    return [
        {
            id: 'layer_color',
            label: 'Color',
            type: 'color',
            group: 'Visualization',
            valueKey: 'visualization.layerColor',
            options: {},
            lockable: false,
            default: meta.layerColor || '#888888',
        },
    ];
}
