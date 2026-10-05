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
    rawData: vectorFeaturesRawData,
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

/** Raw Data table: every feature of every loaded layer (lines/polygons at their centroid). */
function vectorFeaturesRawData(APP) {
    const gtr = APP.geoTectonicRenderer;
    if (!gtr?.layers?.size) return null;

    // Collect all property keys across all features
    const propKeys = new Set();
    const allFeatures = [];
    for (const layer of gtr.layers.values()) {
        if (!layer.data?.features) continue;
        for (const f of layer.data.features) {
            if (f.properties) Object.keys(f.properties).forEach((k) => propKeys.add(k));
            allFeatures.push({ feature: f, layerName: layer.name });
        }
    }

    const columns = [
        { key: 'id', label: 'ID' },
        { key: '_layer', label: 'Layer' },
        { key: 'lat', label: 'Lat (°)' },
        { key: 'lon', label: 'Lon (°)' },
        { key: 'depth', label: 'Depth (km)' },
    ];
    for (const k of propKeys) {
        columns.push({ key: `prop_${k}`, label: k });
    }

    const rows = [];
    let id = 0;
    for (const { feature, layerName } of allFeatures) {
        const coords = feature.geometry?.coordinates;
        let lon = NaN,
            lat = NaN,
            depth = NaN;
        if (Array.isArray(coords)) {
            if (typeof coords[0] === 'number') {
                lon = coords[0];
                lat = coords[1];
                depth = coords[2] ?? NaN;
            } else if (Array.isArray(coords[0])) {
                // Use centroid for lines/polygons
                let sLon = 0,
                    sLat = 0,
                    n = 0;
                const flat = coords.flat(Infinity);
                for (let i = 0; i < flat.length - 1; i += 2) {
                    sLon += flat[i];
                    sLat += flat[i + 1];
                    n++;
                }
                if (n) {
                    lon = sLon / n;
                    lat = sLat / n;
                }
            }
        }
        const row = {
            id: id++,
            _layer: layerName,
            lat: isNaN(lat) ? '' : +lat.toFixed(4),
            lon: isNaN(lon) ? '' : +lon.toFixed(4),
            depth: isNaN(depth) ? '' : +depth.toFixed(1),
        };
        if (feature.properties) {
            for (const k of propKeys) {
                row[`prop_${k}`] = feature.properties[k] ?? '';
            }
        }
        rows.push(row);
    }
    return { columns, rows, threshold: null };
}
