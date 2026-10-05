import { typeRegistry } from './TypeRegistry.js';
import { PLANAR_SPHERICAL } from './common.js';
import { createGeoTectonicBridge } from '../ui/bridges/ControlBridges.js';

/** Vector features: points, lines, polygons (shapefile, GeoPackage, GeoJSON, REST). */
typeRegistry.register({
    id: 'vector-features',
    label: 'Vector Features',
    aliases: ['Geo-Tectonic'],
    projections: PLANAR_SPHERICAL,
    // Colour-quantified layers (seismicity) reveal over time.
    supportsTimeline: (ds) => !!ds.dataMetadata?.colorQuantified,
    controls: vectorFeaturesControls,
    bridge: createGeoTectonicBridge,
    // Colour-quantified layers show the seismicity ramp.
    loadGradient(app, ds) {
        if (!ds.dataMetadata?.colorQuantified) return false;
        if (app.seismicityGradientAdapter && typeof app.loadGradientForDEM === 'function') {
            app.loadGradientForDEM(app.seismicityGradientAdapter);
        }
        return true;
    },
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
