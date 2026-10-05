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
    outliner: {
        order: 3,
        icon: { char: '▦', color: '#81d4fa' },
        rows(ds) {
            const meta = ds.dataMetadata;
            const rows = [];
            const dims = meta?.dimensions;
            if (dims) rows.push(['Grid', `${dims.x} × ${dims.y} × ${dims.z}`]);
            const bounds = meta?.bounds;
            if (bounds?.depth) rows.push(['Depth', formatDepthRange(bounds.depth[0], bounds.depth[1])]);
            if (meta?.unit) rows.push(['Unit', meta.unit]);
            return rows;
        },
    },
});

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
