import { typeRegistry } from './TypeRegistry.js';
import { GROUP_FIELDS, PLANAR_SPHERICAL, elevationEntries, opacityControl, colorRampControl, pick } from './common.js';
import { createDEMBridge } from '../ui/bridges/ControlBridges.js';
import { createDemLayer, demLayerOf } from '../layers/DemLayer.js';

const RENDER_MODES = [
    { value: 'surface', label: 'Surface' },
    { value: 'wireframe', label: 'Wireframe' },
];

const LIT = ['lambert', 'phong', 'blinn-phong', 'anisotropic'];

/** Tiled elevation pyramid (GEBCO, VGG). */
typeRegistry.register({
    id: 'dem',
    label: 'Tiled DEM',
    aliases: ['Tiled DEM'],
    renderModes: RENDER_MODES,
    projections: PLANAR_SPHERICAL,
    supportsClipping: true,
    // Its light on the globe comes from the data viewport centre's sky (Kaveh 2026-11-14)
    sunlit: true,
    // Its relief keeps the plane's scale as the globe grows (Kaveh 2026-11-15)
    grows: true,
    // On the globe it draws the data viewport's box with the plane's engine (Kaveh 2026-11-15, "A: patch over the box")
    globeBox: true,
    // There, only what the camera sees: its level and mesh follow the camera's distance (Kaveh 2026-11-18)
    globeView: true,
    // On the plane its quadtree's nodes by their distance from the plane's camera (Kaveh 2026-11-20, phase 5)
    planeView: true,
    // A grid: the Data Centre orbit turns about the barycenter of the shown volumes and grids (Kaveh 2026-11-27)
    dataCentre: true,
    controls: demControls,
    bridge: createDEMBridge,
    createLayer: createDemLayer,
    // The pyramid it is read from; its look travels in the entry's state, its ramp here
    save: (ds) => ({
        dataSource: { ...ds.dataSource },
        dataMetadata: pick(ds.dataMetadata, ['description', ...GROUP_FIELDS]),
        tileMetadata: pick(ds.tileMetadata, ['alignment', 'gradientStops']),
    }),
    restore: ({ id, name, type, source }) => ({ id, name, dataSpec: type, ...source }),
    // The Acceleration Structure (Kaveh 2026-11-20): Visible Patch or Quadtree, each projection its own (the plane's
    // from phase 5)
    globalControls: ['Data Resolution', 'Planar Detail', 'Sphere Detail', 'GPU Atlas', 'Acceleration Structure'],
    // Each DEM layer carries its own ramp
    loadGradient(app, ds) {
        const gradient = app.layers?.get(ds.id)?.gradient;
        if (!gradient || typeof app.loadGradientForDEM !== 'function') return false;
        app.loadGradientForDEM(gradient, ds);
        return true;
    },
    outliner: { order: 1, icon: { char: '☰', color: '#00d4ff' } },
    // Grid and value range, in its own unit (written by its layer once the pyramid is read)
    infoRows(ds) {
        const tm = ds.tileMetadata;
        const rows = [];
        const unit = tm?.unit ? ` ${tm.unit}` : '';
        if (tm?.width && tm?.height) rows.push(['Grid', `${tm.width} × ${tm.height}`]);
        if (tm?.statistics) {
            rows.push(['Min', `${tm.statistics.min?.toFixed(1)}${unit}`]);
            rows.push(['Max', `${tm.statistics.max?.toFixed(1)}${unit}`]);
        }
        return rows;
    },
    rawData: demRawData,
});

/** Raw Data table: elevation grid of the current viewport. */
function demRawData(APP, ds) {
    const layer = demLayerOf(APP, ds.id);
    const dem = layer?.renderer;
    if (!dem) return null;

    // Geo bounds from viewport source region
    const vm = APP.viewportManager;
    const sr = vm?.sourceRegion;
    let bounds;
    if (sr && APP.xToLon) {
        bounds = {
            west: APP.xToLon(sr.offsetX),
            east: APP.xToLon(sr.offsetX + sr.sizeX - 1),
            north: APP.yToLat(sr.offsetY),
            south: APP.yToLat(sr.offsetY + sr.sizeY - 1),
        };
    } else {
        bounds = { west: -180, east: 180, south: -90, north: 90 };
    }
    const lonRange = bounds.east - bounds.west;
    const latRange = bounds.north - bounds.south;

    // Metres read as depth; other values by their unit
    const unit = layer.unit;
    const valueLabel = layer.isElevation ? 'Depth (m)' : unit ? `Value (${unit})` : 'Value';
    const columns = [
        { key: 'id', label: 'ID' },
        { key: 'lat', label: 'Lat (°)' },
        { key: 'lon', label: 'Lon (°)' },
        { key: 'depth', label: valueLabel },
    ];

    // The quadtree (the globe's, or laid flat on the plane: Kaveh 2026-11-20): no plane mosaic; each point read at the
    // level drawn there (its layer's elevationAt), as hover and the probe read it
    if (dem._quadtree) {
        const GRID = 256;
        const rows = [];
        let id = 0;
        for (let y = 0; y < GRID; y++) {
            const lat = bounds.north - (y / (GRID - 1)) * latRange;
            for (let x = 0; x < GRID; x++) {
                const lon = bounds.west + (x / (GRID - 1)) * lonRange;
                const val = layer.elevationAt(lon, lat);
                if (!Number.isFinite(val)) continue;
                rows.push({
                    id: id++,
                    _key: y * GRID + x, // its grid cell
                    lat: +lat.toFixed(4),
                    lon: +lon.toFixed(4),
                    depth: +val.toFixed(1),
                });
            }
        }
        return { columns, rows, threshold: null };
    }

    // CPU-assembled path (currentAssembledData)
    const cpuData = dem.currentAssembledData;
    const cpuSize = dem.currentAssembledSize;
    if (cpuData && cpuSize) {
        const rows = [];
        let id = 0;
        for (let y = 0; y < cpuSize; y++) {
            const lat = bounds.north - (y / (cpuSize - 1)) * latRange;
            for (let x = 0; x < cpuSize; x++) {
                const lon = bounds.west + (x / (cpuSize - 1)) * lonRange;
                const val = cpuData[y * cpuSize + x];
                if (isNaN(val)) continue;
                rows.push({
                    id: id++,
                    _key: y * cpuSize + x, // its grid cell
                    lat: +lat.toFixed(4),
                    lon: +lon.toFixed(4),
                    depth: +val.toFixed(1),
                });
            }
        }
        return { columns, rows, threshold: null };
    }

    // GPU atlas path — sample a grid via sampleAtMosaic
    if (dem.sampleAtMosaic && dem.planeMaterial?.uniforms?.mosaicOrigin) {
        const mu = dem.planeMaterial.uniforms;
        const ps = mu.planeSize.value;
        const ox = mu.mosaicOrigin.value.x;
        const oy = mu.mosaicOrigin.value.y;
        const GRID = 256; // sample 256×256 grid
        const rows = [];
        let id = 0;
        for (let y = 0; y < GRID; y++) {
            const v = y / (GRID - 1);
            const lat = bounds.north - v * latRange;
            const my = oy + (1.0 - v) * ps; // flip Y: UV v=0 is south on DEM
            for (let x = 0; x < GRID; x++) {
                const u = x / (GRID - 1);
                const lon = bounds.west + u * lonRange;
                const mx = ox + u * ps;
                const val = dem.sampleAtMosaic(mx, my);
                if (val == null || isNaN(val)) continue;
                rows.push({
                    id: id++,
                    _key: y * GRID + x, // its grid cell
                    lat: +lat.toFixed(4),
                    lon: +lon.toFixed(4),
                    depth: +val.toFixed(1),
                });
            }
        }
        return { columns, rows, threshold: null };
    }

    return null;
}

function demControls() {
    return [
        // --- Rendering ---
        {
            id: 'render_mode',
            label: 'Render Mode',
            type: 'dropdown',
            group: 'Rendering',
            valueKey: 'visualization.renderMode',
            options: { choices: [...RENDER_MODES] },
            lockable: false,
            default: 'surface',
        },
        {
            id: 'shading_model',
            label: 'Shading',
            type: 'dropdown',
            group: 'Rendering',
            valueKey: 'visualization.shadingModel',
            options: {
                choices: [
                    { value: 'unlit', label: 'Unlit' },
                    { value: 'lambert', label: 'Lambert' },
                    { value: 'phong', label: 'Phong' },
                    { value: 'blinn-phong', label: 'Blinn-Phong' },
                    { value: 'anisotropic', label: 'Anisotropic' },
                ],
            },
            lockable: false,
            default: 'unlit',
        },
        {
            id: 'sampling_mode',
            label: 'Sampling',
            type: 'dropdown',
            group: 'Rendering',
            valueKey: 'visualization.samplingMode',
            options: {
                choices: [
                    { value: '0', label: 'Per vertex (Gouraud)' },
                    { value: '1', label: 'Per fragment (Pixel)' },
                ],
            },
            default: '0',
            visibleWhen: { shading_model: [...LIT] },
        },
        {
            id: 'diffuse_intensity',
            label: 'Diffuse',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.diffuseIntensity',
            options: { min: 0, max: 1, step: 0.01 },
            lockable: true,
            default: 0.85,
            visibleWhen: { shading_model: [...LIT] },
        },
        {
            id: 'specular_intensity',
            label: 'Specular',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.specularIntensity',
            options: { min: 0, max: 1, step: 0.01 },
            lockable: true,
            default: 0.6,
            visibleWhen: { shading_model: ['phong', 'blinn-phong', 'anisotropic'] },
        },
        {
            id: 'specular_color',
            label: 'Specular Color',
            type: 'color',
            group: 'Rendering',
            valueKey: 'visualization.specularColor',
            default: 0xffffff,
            visibleWhen: { shading_model: ['phong', 'blinn-phong', 'anisotropic'] },
        },
        {
            id: 'shininess',
            label: 'Shininess',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.shininess',
            options: { min: 1, max: 128, step: 1 },
            lockable: true,
            default: 55,
            visibleWhen: { shading_model: ['phong'] },
        },
        {
            id: 'glossiness',
            label: 'Glossiness',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.glossiness',
            options: { min: 0, max: 1, step: 0.01 },
            lockable: true,
            default: 0.43,
            visibleWhen: { shading_model: ['blinn-phong'] },
        },
        {
            id: 'fresnel_boost',
            label: 'Fresnel Boost',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.fresnelBoost',
            options: { min: 0, max: 1, step: 0.01 },
            lockable: true,
            default: 0.5,
            visibleWhen: { shading_model: ['blinn-phong'] },
        },
        {
            id: 'roughness',
            label: 'Roughness',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.roughness',
            options: { min: 0.01, max: 1, step: 0.01 },
            lockable: true,
            default: 0.4,
            visibleWhen: { shading_model: ['anisotropic'] },
        },
        {
            id: 'anisotropy',
            label: 'Anisotropy',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.anisotropy',
            options: { min: 0, max: 1, step: 0.01 },
            lockable: true,
            default: 0.5,
            visibleWhen: { shading_model: ['anisotropic'] },
        },
        {
            id: 'aniso_rotation',
            label: 'Rotation',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.anisoRotation',
            options: { min: 0, max: 180, step: 1, unit: 'deg' },
            lockable: true,
            default: 0,
            visibleWhen: { shading_model: ['anisotropic'] },
        },
        {
            id: 'ambient',
            label: 'Ambient',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.ambient',
            options: { min: 0, max: 1, step: 0.01 },
            lockable: true,
            default: 0.25,
            visibleWhen: { shading_model: [...LIT] },
        },
        {
            id: 'ao_intensity',
            label: 'Ambient Occlusion',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.aoIntensity',
            options: { min: 0, max: 1, step: 0.01 },
            lockable: true,
            default: 0.25,
            visibleWhen: { shading_model: [...LIT] },
        },
        {
            // Kaveh 2026-11-16 ("a Lighting Mode drop-down in the rendering section", "Both projections"): From
            // Camera, the light riding with the camera, tilted off the line of sight by Light Azimuth (on screen) and
            // Elevation; Sun, from Light Azimuth and Elevation above the data viewport centre
            id: 'lighting_mode',
            label: 'Lighting Mode',
            type: 'dropdown',
            group: 'Rendering',
            valueKey: 'visualization.lightingMode',
            options: {
                choices: [
                    { value: 'camera', label: 'From Camera' },
                    { value: 'sun', label: 'Sun' },
                ],
            },
            lockable: false,
            default: 'camera',
            visibleWhen: { shading_model: [...LIT] },
        },
        {
            id: 'light_azimuth',
            label: 'Light Azimuth',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.lightAzimuth',
            options: { min: 0, max: 360, step: 1, unit: 'deg' },
            lockable: true,
            default: 315,
            visibleWhen: { shading_model: [...LIT] },
        },
        {
            id: 'light_elevation',
            label: 'Light Elevation',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.lightElevation',
            options: { min: 0, max: 90, step: 1, unit: 'deg' },
            lockable: true,
            default: 45,
            visibleWhen: { shading_model: [...LIT] },
        },
        opacityControl(1.0),
        // --- Elevation (global, split surface/depth) ---
        ...elevationEntries(),
        // --- Appearance (the ramp travels with the dataset, not as a control value) ---
        colorRampControl(null),
    ];
}
