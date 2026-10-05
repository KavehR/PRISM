import { typeRegistry } from './TypeRegistry.js';
import { PLANAR_SPHERICAL, elevationEntries, opacityControl, colorRampControl } from './common.js';
import { createVolumeBridge } from '../ui/bridges/ControlBridges.js';
import { formatDepthRange } from '../utils/altitude.js';

const RENDER_MODES = [
    { value: 'iso', label: 'ISO Surface' },
    { value: 'mip', label: 'MIP' },
    { value: 'mip_lit', label: 'MIP Lit' },
    { value: 'mip_ao', label: 'MIP AO' },
    { value: 'mida', label: 'MIDA' },
];

/** Gridded 3-D volume (lon × lat × depth, optional time frames) from any source. */
typeRegistry.register({
    id: 'volume',
    label: '3D Volumetric',
    aliases: ['3D Volumetric'],
    renderModes: RENDER_MODES,
    projections: PLANAR_SPHERICAL,
    supportsClipping: true,
    supportsLasso: true,
    // Streamed volumes with more than one time frame (RemoteDataPanel._finalizeStream).
    supportsTimeline: (ds) => !!ds._streamedTimeRange,
    controls: volumeControls,
    bridge: createVolumeBridge,
    // The gradient editor shows this volume's own ramp.
    loadGradient(app, ds) {
        if (typeof app.switchVolumeGradient === 'function') app.switchVolumeGradient(ds);
        return true;
    },
    outliner: { order: 3, icon: { char: '▦', color: '#81d4fa' }, rows: volumeRows },
    infoRows: volumeRows,
    rawData: volumeRawData,
    // Sting Ray-Probe depth profiles
    probe: true,
});

function volumeRows(ds) {
    const meta = ds.dataMetadata;
    const rows = [];
    const dims = meta?.dimensions;
    if (dims) rows.push(['Grid', `${dims.x} × ${dims.y} × ${dims.z}`]);
    const bounds = meta?.bounds;
    if (bounds?.depth) rows.push(['Depth', formatDepthRange(bounds.depth[0], bounds.depth[1])]);
    if (meta?.unit) rows.push(['Unit', meta.unit]);
    return rows;
}

/** Raw Data table: one row per voxel of the dataset's planar texture. */
function volumeRawData(APP, dataset) {
    const vr = APP.volumeRenderer;
    // Use renderer texture when renderer is tracking THIS dataset (has
    // current viewport data). Otherwise use dataset's own stored texture.
    // Never fall back to a renderer alias that belongs to another dataset.
    const volTex = vr?._activeDatasetId === dataset.id ? vr.volumeTexture : dataset.getPlanarVolumeTexture?.();
    if (!volTex?.image?.data) return null;
    const data = volTex.image.data;
    const W = volTex.image.width;
    const H = volTex.image.height;
    const D = volTex.image.depth;
    const meta = dataset.dataMetadata || {};
    const bounds = meta.bounds || { lon: [-180, 180], lat: [-90, 90], depth: [0, 2815] };
    const valRange = meta.valueRange || { min: -400, max: 400 };
    const unit = meta.unit || 'K';

    const lonRange = bounds.lon[1] - bounds.lon[0];
    const latRange = bounds.lat[1] - bounds.lat[0];
    const depthRange = bounds.depth[1] - bounds.depth[0];

    const columns = [
        { key: 'id', label: 'ID' },
        { key: 'lat', label: 'Lat (°)' },
        { key: 'lon', label: 'Lon (°)' },
        { key: 'depth', label: 'Depth (m)' },
        { key: 'value', label: `Value (${unit})` },
    ];

    const rows = [];
    let id = 0;
    for (let z = 0; z < D; z++) {
        const depth = bounds.depth[0] + (z / (D - 1)) * depthRange;
        for (let y = 0; y < H; y++) {
            const lat = bounds.lat[1] - (y / (H - 1)) * latRange;
            for (let x = 0; x < W; x++) {
                const lon = bounds.lon[0] + (x / (W - 1)) * lonRange;
                const norm = data[z * W * H + y * W + x];
                const value = valRange.min + norm * (valRange.max - valRange.min);
                rows.push({
                    id: id++,
                    lat: +lat.toFixed(4),
                    lon: +lon.toFixed(4),
                    depth: +depth.toFixed(1),
                    value: +value.toFixed(2),
                });
            }
        }
    }

    // Threshold: use renderer material only when it belongs to this dataset
    const mat = vr?._activeDatasetId === dataset.id ? vr.materialPlanar || vr.material : null;
    const rangeMin = mat?.uniforms?.rangeMin?.value ?? dataset.visualization?.thresholdMin ?? 0;
    const rangeMax = mat?.uniforms?.rangeMax?.value ?? dataset.visualization?.thresholdMax ?? 1;

    return { columns, rows, threshold: { min: rangeMin, max: rangeMax, key: 'value', vr: valRange } };
}

function volumeControls(ds) {
    const meta = ds.dataMetadata;
    const schema = [
        ...elevationEntries(),
        // --- Rendering ---
        {
            id: 'render_mode',
            label: 'Render Mode',
            type: 'dropdown',
            group: 'Rendering',
            valueKey: 'visualization.renderMode',
            options: { choices: [...RENDER_MODES] },
            lockable: false,
            default: 'iso',
        },
        {
            id: 'interpolation',
            label: 'Interpolation',
            type: 'dropdown',
            group: 'Rendering',
            valueKey: 'visualization.interpolation',
            options: {
                choices: [
                    { value: 'nearest', label: 'Nearest' },
                    { value: 'bilinear', label: 'Bilinear' },
                    { value: 'trilinear', label: 'Trilinear' },
                    { value: 'tricubic', label: 'Tricubic (B-spline)' },
                ],
            },
            lockable: false,
            default: 'bilinear',
        },
        // --- Resolution (per-axis texture resampling) ---
        {
            id: 'resolution_lon',
            label: 'Lon Samples',
            type: 'slider',
            group: 'Resolution',
            valueKey: 'visualization.resolutionLon',
            options: { min: 1, max: meta.dimensions?.x || 720, step: 1, unit: '' },
            lockable: false,
            default: meta.dimensions?.x || 720,
        },
        {
            id: 'resolution_lat',
            label: 'Lat Samples',
            type: 'slider',
            group: 'Resolution',
            valueKey: 'visualization.resolutionLat',
            options: { min: 1, max: meta.dimensions?.y || 360, step: 1, unit: '' },
            lockable: false,
            default: meta.dimensions?.y || 360,
        },
        {
            id: 'resolution_depth',
            label: 'Depth Levels',
            type: 'slider',
            group: 'Resolution',
            valueKey: 'visualization.resolutionDepth',
            options: { min: 1, max: meta.dimensions?.z || 29, step: 1, unit: '' },
            lockable: false,
            default: meta.dimensions?.z || 29,
        },
        {
            id: 'threshold_min',
            label: 'Threshold Min',
            type: 'slider',
            group: 'Threshold',
            panel: 'analysis', // R5: routed to Data Analysis panel
            valueKey: 'visualization.thresholdMin',
            options: { min: 0, max: 1, step: 0.001, unit: meta.unit || 'K', valueRange: meta.valueRange },
            lockable: true,
            default: 0.1,
        },
        {
            id: 'threshold_max',
            label: 'Threshold Max',
            type: 'slider',
            group: 'Threshold',
            panel: 'analysis', // R5: routed to Data Analysis panel
            valueKey: 'visualization.thresholdMax',
            options: { min: 0, max: 1, step: 0.001, unit: meta.unit || 'K', valueRange: meta.valueRange },
            lockable: true,
            default: 0.9,
        },
        {
            id: 'threshold_to_material',
            label: 'Threshold to Material',
            type: 'checkbox',
            group: 'Threshold',
            panel: 'analysis', // R5: routed to Data Analysis panel
            valueKey: 'visualization.thresholdToMaterial',
            options: {},
            lockable: false,
            default: false,
        },
        opacityControl(0.8),
        {
            id: 'ray_steps',
            label: 'Ray Steps',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.raySteps',
            options: { min: 50, max: 1000, step: 10, unit: '' },
            lockable: false,
            default: 300,
        },
        {
            id: 'lighting',
            label: 'Lighting',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.lighting',
            options: { min: 0, max: 2, step: 0.01, unit: '' },
            lockable: true,
            default: 1.0,
            visibleWhen: { render_mode: ['iso', 'mip_lit', 'mip_ao', 'mida'] },
        },
        // --- Appearance ---
        colorRampControl('visualization.gradientStops'),
    ];

    // Deep-Earth volumes show a depth ruler toggle
    const depth = meta.bounds?.depth;
    const isDeep =
        Array.isArray(depth) &&
        depth.length === 2 &&
        Math.max(Math.abs(depth[0] || 0), Math.abs(depth[1] || 0)) >= 50_000;
    if (isDeep) {
        schema.push({
            id: 'depth_ruler',
            label: 'Depth Ruler',
            type: 'checkbox',
            group: 'Rendering',
            valueKey: 'visualization.depthRuler',
            options: {},
            lockable: false,
            default: false,
        });
    }
    return schema;
}
