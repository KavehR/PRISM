import { typeRegistry } from './TypeRegistry.js';
import { GROUP_FIELDS, PLANAR_SPHERICAL, elevationEntries, opacityControl, pick, placementControl } from './common.js';
import { createGeoTectonicBridge } from '../ui/bridges/ControlBridges.js';
import {
    createVectorFeaturesLayer,
    featuresPlacement,
    hasPoints,
    onUserDisk,
    ownHeights,
    vectorFeaturesLayerOf,
} from '../layers/VectorFeaturesLayer.js';
import { createLogger } from '../utils/Logger.js';

const log = createLogger('VectorImport');

/** Vector features: points, lines, polygons (shapefile, GeoPackage, GeoJSON, REST, OGC WFS). */
typeRegistry.register({
    id: 'vector-features',
    label: 'Vector Features',
    aliases: ['Geo-Tectonic', 'wfs', 'WFS Vector'],
    projections: PLANAR_SPHERICAL,
    // On the grown globe: lifts and heights over the growth, drawn only inside the data viewport box
    grows: true,
    globeBox: true,
    // Colour-quantified layers (seismicity) reveal over time.
    supportsTimeline: (ds) => !!ds.dataMetadata?.colorQuantified,
    hover: { priority: 16 },
    controls: vectorFeaturesControls,
    bridge: createGeoTectonicBridge,
    createLayer: createVectorFeaturesLayer,
    save: saveVectorFeatures,
    restore: restoreVectorFeatures,
    // A GeoJSON saved to the user's disk: only the app reads it (spin-offs leave it out)
    onUserDisk,
    // Colour-quantified layers (earthquakes) show their own magnitude ramp.
    loadGradient(app, ds) {
        const ramp = ds.dataMetadata?.colorQuantified && app.layers?.get(ds.id)?.gradient;
        if (!ramp || typeof app.loadGradientForDEM !== 'function') return false;
        app.loadGradientForDEM(ramp, ds);
        return true;
    },
    rawData: vectorFeaturesRawData,
    outliner: { icon: (ds) => (isWfs(ds) ? WFS_ICON : undefined) },
});

const WFS_ICON = { char: '□', color: '#ce93d8' };

/** A dataset read from an OGC WFS feature type. */
function isWfs(ds) {
    return !!(ds?.wfsMetadata?.serverUrl && ds.wfsMetadata.typeName);
}

// What a project file embeds: an imported shapefile's own files, else the features.
const SHP = 'layer.shp';
const DBF = 'layer.dbf';
const PRJ = 'layer.prj';
const FEATURES = 'features.json';

/**
 * Whether the dataset's features travel in the project file: imports and
 * static copies always, remote data in a portable save; bundled files and a
 * GeoJSON saved to the user's disk are read again from where they are.
 */
function embedsFeatures(ds, portable) {
    const src = ds.dataSource || {};
    if (src.type === 'remote') return portable;
    if (src.type === 'file') return src.format !== 'geojson' || !!src.embedded;
    return false;
}

/** Saved source: data location (or embedded data), the metadata drawn from it and its query. */
function saveVectorFeatures(ds, embed, { portable } = {}) {
    if (embedsFeatures(ds, portable)) {
        const local = ds._localData;
        if (local?.shp) {
            embed(SHP, new Uint8Array(local.shp));
            if (local.dbf) embed(DBF, new Uint8Array(local.dbf));
            if (local.prj) embed(PRJ, new TextEncoder().encode(local.prj));
        } else {
            const features = local?.features || ds._geoJsonFeatures;
            const json = features && JSON.stringify({ geomType: local?.geomType, features });
            if (json) embed(FEATURES, new TextEncoder().encode(json));
        }
    }
    return {
        dataSource: { ...ds.dataSource },
        ...(isWfs(ds) && {
            wfsMetadata: pick(ds.wfsMetadata, ['serverUrl', 'typeName', 'version', 'outputFormats']),
        }),
        dataMetadata: pick(ds.dataMetadata, [
            ...GROUP_FIELDS,
            'subgroup',
            'description',
            'bounds',
            'layerColor',
            'colorQuantified',
            'gradientStops',
            'geoTectonicLayer',
            'timeRange',
            'remoteQuery',
            'ownHeights',
            'pointSize',
            'lineStyle',
            'taxon',
            'picture',
            'infoRows',
            'references',
        ]),
    };
}

function restoreVectorFeatures({ id, name, type, source, assets }) {
    const options = { id, name, dataSpec: type, ...source };
    const text = (bytes) => new TextDecoder().decode(bytes);
    const buffer = (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    if (assets?.[SHP]) {
        options.localData = {
            shp: buffer(assets[SHP]),
            dbf: assets[DBF] ? buffer(assets[DBF]) : null,
            prj: assets[PRJ] ? text(assets[PRJ]) : null,
        };
    } else if (assets?.[FEATURES]) {
        options.localData = JSON.parse(text(assets[FEATURES]));
    }
    return options;
}

function vectorFeaturesControls(ds) {
    // Earthquakes carry their own depths, points with altitudes their own heights
    const placement = placementControl(featuresPlacement(ds), ownHeights(ds));
    if (isWfs(ds)) return wfsControls(placement);
    const meta = ds.dataMetadata;
    // Color-quantified layers (seismicity) use per-vertex
    // coloring — a single color picker doesn't apply.
    if (meta.colorQuantified) return [placement];
    return [
        placement,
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
        ...(hasPoints(ds)
            ? [
                  {
                      id: 'point_size',
                      label: 'Point Size',
                      type: 'slider',
                      group: 'Visualization',
                      valueKey: 'dataMetadata.pointSize',
                      options: { min: 1, max: 100, step: 1, unit: 'px' },
                      lockable: false,
                      // The renderer's own size when the dataset sets none
                      default: meta.pointSize ?? 3,
                  },
              ]
            : []),
    ];
}

/** A WFS feature type keeps the controls it had as its own type, with its placement. */
function wfsControls(placement) {
    return [
        ...elevationEntries(),
        placement,
        opacityControl(1.0),
        {
            id: 'wfs_color',
            label: 'Color',
            type: 'color',
            group: 'Rendering',
            valueKey: 'wfsMetadata.color',
            options: {},
            lockable: true,
            default: 0xffd95a,
        },
        {
            id: 'wfs_point_size',
            label: 'Point Size',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'wfsMetadata.pointSize',
            options: { min: 1, max: 30, step: 1, unit: 'px' },
            lockable: true,
            default: 6,
        },
    ];
}

/** Raw Data table: every feature of the dataset (lines/polygons at their centroid). */
function vectorFeaturesRawData(APP, ds) {
    const gtr = vectorFeaturesLayerOf(APP, ds?.id)?.renderer;
    if (!gtr?.layers?.size) return null;

    // Collect all property keys across all features
    const propKeys = new Set();
    const allFeatures = [];
    for (const layer of gtr.layers.values()) {
        if (!layer.data?.features) continue;
        for (const [i, f] of layer.data.features.entries()) {
            // Fields starting with "_" (a record's photo) are not columns
            if (f.properties) Object.keys(f.properties).forEach((k) => k.startsWith('_') || propKeys.add(k));
            // Key: its layer and place there (as its hover)
            allFeatures.push({ feature: f, layerName: layer.name, key: `${layer.name}:${i}` });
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
    for (const { feature, layerName, key } of allFeatures) {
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
            _key: key,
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

// ============================================================================
// Import formats: ESRI Shapefile, OGC GeoPackage
// ============================================================================

/**
 * ESRI Shapefile (.shp + .dbf + .prj) — vector geoscience data.
 * Groups companion files (.dbf, .prj) with the main .shp.
 */
typeRegistry.registerImporter({
    id: 'shapefile',
    order: 4,
    scan(fileMap) {
        const candidates = [];
        for (const [path, file] of fileMap) {
            if (!/\.shp$/i.test(path)) continue;
            const basePath = path.replace(/\.shp$/i, '');
            const baseName = file.name.replace(/\.shp$/i, '');
            const dbf = fileMap.get(basePath + '.dbf') || fileMap.get(basePath + '.DBF');
            const prj = fileMap.get(basePath + '.prj') || fileMap.get(basePath + '.PRJ');
            candidates.push({
                id: 'shp:' + path,
                name: baseName,
                type: 'Shapefile' + (prj ? '' : ' (no .prj)'),
                description: `${(file.size / 1024).toFixed(0)} KB` + (dbf ? ' + .dbf' : '') + (prj ? ' + .prj' : ''),
                icon: '\u{1F5FA}', // world map emoji
                files: { shp: file, dbf: dbf || null, prj: prj || null },
                checked: true,
                format: 'shapefile',
            });
        }
        return candidates;
    },
    // The dataset holds the files (its layer parses them; saving embeds them).
    async load(c) {
        const { shp, dbf, prj } = c.files;
        const localData = {
            shp: await shp.arrayBuffer(),
            dbf: dbf ? await dbf.arrayBuffer() : null,
            prj: prj ? await prj.text() : null,
        };
        // A .prj whose system is not read is refused here, saying why (its layer would draw nothing)
        if (localData.prj?.trim()) (await import('../data/projections.js')).coordinateSystem(localData.prj);
        const source = { type: 'file', format: 'shapefile', path: shp.name };
        return {
            candidate: c,
            format: 'shapefile',
            dataset: importedFeatures(c.name, source, localData, 'Imported Shapefiles'),
        };
    },
});

/** Dataset options of an imported vector layer (in a globe group); the dataset holds its data (`localData`). */
function importedFeatures(name, dataSource, localData, group) {
    return {
        name,
        dataSpec: 'vector-features',
        dataSource,
        dataMetadata: { group, groupIcon: 'globe', geoTectonicLayer: name },
        localData,
    };
}

/**
 * OGC GeoPackage (.gpkg) — SQLite-based vector/raster container.
 * One `gpkg-pending` stub per file; sniff() reads its layers and fans out
 * one candidate per layer.
 */
typeRegistry.registerImporter({
    id: 'geopackage',
    order: 5,
    scan(fileMap) {
        const candidates = [];
        for (const [path, file] of fileMap) {
            if (!/\.gpkg$/i.test(path)) continue;
            candidates.push({
                id: 'gpkg:' + path,
                name: file.name,
                type: 'GeoPackage — scanning…',
                description: `${(file.size / (1024 * 1024)).toFixed(1)} MB`,
                icon: '\u{1F4E6}', // package emoji
                files: { gpkg: file },
                checked: false,
                format: 'gpkg-pending',
            });
        }
        return candidates;
    },
    async sniff(c, ctx) {
        try {
            const { listGpkgLayers } = await import('../data/loaders/GeoPackageLoader.js');
            const layers = await listGpkgLayers(c.files.gpkg);
            if (layers.length === 0) {
                c.type = 'GeoPackage (no vector layers)';
                c.disabled = true;
                return;
            }
            // Replace stub with first layer, add rest to appendAfter
            const first = layers[0];
            c.format = 'geopackage';
            c.type = `GeoPackage — ${first.geomType}`;
            c.name = first.name;
            c.description = `${first.featureCount} features, SRS ${first.srsId}`;
            c.checked = true;
            c._gpkgLayerName = first.name;
            c.id = `gpkg:${c.files.gpkg.name}#${first.name}`;

            for (let i = 1; i < layers.length; i++) {
                const l = layers[i];
                ctx.appendAfter.push({
                    id: `gpkg:${c.files.gpkg.name}#${l.name}`,
                    name: l.name,
                    type: `GeoPackage — ${l.geomType}`,
                    description: `${l.featureCount} features, SRS ${l.srsId}`,
                    icon: '\u{1F4E6}',
                    files: { gpkg: c.files.gpkg },
                    checked: false,
                    format: 'geopackage',
                    _gpkgLayerName: l.name,
                });
            }
            log.info(`GeoPackage "${c.files.gpkg.name}": ${layers.length} layers found`);
        } catch (err) {
            log.warn(`GeoPackage sniff failed for ${c.name}:`, err.message);
            c.type = 'GeoPackage (error)';
            c.disabled = true;
        }
    },
    // The dataset holds the layer's features (parsed here; saving embeds them).
    async load(c) {
        if (c.format !== 'geopackage') return null;
        const layerName = c._gpkgLayerName || c.name;
        const { loadGpkgLayer } = await import('../data/loaders/GeoPackageLoader.js');
        const data = await loadGpkgLayer(c.files.gpkg, layerName);
        const source = { type: 'file', format: 'geopackage', file: c.files.gpkg.name, layer: layerName };
        return {
            candidate: c,
            format: 'geopackage',
            dataset: importedFeatures(layerName, source, data, 'Imported GeoPackages'),
        };
    },
});
