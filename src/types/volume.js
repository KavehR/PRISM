import { typeRegistry } from './TypeRegistry.js';
import { GROUP_FIELDS, PLANAR_SPHERICAL, elevationEntries, opacityControl, colorRampControl, pick } from './common.js';
import { createVolumeBridge } from '../ui/bridges/ControlBridges.js';
import { createVolumeLayer, isTimed, normalisedValues, volumeLayerOf } from '../layers/VolumeLayer.js';
import { formatDepthRange } from '../utils/altitude.js';
import { volumeDepthKm } from '../utils/depthMapping.js';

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
    // On the grown globe its shell takes the plane's depth scale once it is the shallower (Kaveh 2026-11-16)
    grows: true,
    // Top / Bottom cut it (km down), not only West / East / South / North
    clipsDepth: true,
    // A volume: the Data Centre orbit turns about the barycenter of the shown volumes and grids (Kaveh 2026-11-27)
    dataCentre: true,
    supportsLasso: true,
    // Frames over a time span (streams, MEDSEA series)
    supportsTimeline: isTimed,
    controls: volumeControls,
    bridge: createVolumeBridge,
    createLayer: createVolumeLayer,
    save: saveVolume,
    restore: restoreVolume,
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

// What a project file embeds: each frame's values and the frames' times
const FRAME_TIMES = 'frames.json';
const frameValues = (i) => `frame-${i}.bin`;

/**
 * Whether the frames travel in the project file: a local import's always,
 * a stream's in a portable save; files and service requests are read again.
 */
function embedsFrames(ds, portable) {
    if (!ds._localData?.frames?.length) return false;
    return !ds.dataSource?.request || portable;
}

/** Saved source: where the grid comes from (files, a service request) or its embedded frames; its metadata and ramp. */
function saveVolume(ds, embed, { portable } = {}) {
    if (embedsFrames(ds, portable)) {
        const frames = ds._localData.frames;
        embed(FRAME_TIMES, new TextEncoder().encode(JSON.stringify(frames.map((f) => f.timeMs ?? null))));
        frames.forEach((f, i) =>
            embed(frameValues(i), new Uint8Array(f.data.buffer, f.data.byteOffset, f.data.byteLength))
        );
    }
    return {
        dataSource: { ...ds.dataSource },
        dataMetadata: pick(ds.dataMetadata, [
            'dimensions',
            'bounds',
            'depthLevels',
            'depthMarks',
            'valueRange',
            'actualRange',
            'unit',
            'description',
            ...GROUP_FIELDS,
            'timeRange',
            'remoteQuery',
            'marineHeatwave',
        ]),
        gradientCss: ds.getGradientStopsCss() || null,
    };
}

function restoreVolume({ id, name, type, source, assets }) {
    const options = { id, name, dataSpec: type, ...source };
    const times = assets?.[FRAME_TIMES] ? JSON.parse(new TextDecoder().decode(assets[FRAME_TIMES])) : [];
    const frames = [];
    for (let i = 0; i < times.length && assets[frameValues(i)]; i++) {
        const bytes = assets[frameValues(i)];
        const data = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
        frames.push(Number.isFinite(times[i]) ? { data, timeMs: times[i] } : { data });
    }
    if (frames.length && frames.length === times.length) options.localData = { frames };
    return options;
}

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

/** Raw Data table: one row per voxel of the dataset's planar texture (a world grid: the cells in view). */
function volumeRawData(APP, dataset) {
    const layer = volumeLayerOf(APP, dataset.id);
    const volTex = layer?.planarTex;
    if (!volTex?.image?.data) return null;
    const data = volTex.image.data;
    const W = volTex.image.width;
    const H = volTex.image.height;
    const D = volTex.image.depth;
    const meta = dataset.dataMetadata || {};
    const box = layer.textureBox;
    // Its own value range and unit; raw 0..1 without them
    const valRange = meta.valueRange || { min: 0, max: 1 };
    const unit = meta.unit || '';

    const lonRange = box.east - box.west;
    const latRange = box.north - box.south;

    const columns = [
        { key: 'id', label: 'ID' },
        { key: 'lat', label: 'Lat (°)' },
        { key: 'lon', label: 'Lon (°)' },
        { key: 'depth', label: 'Depth (m)' },
        { key: 'value', label: unit ? `Value (${unit})` : 'Value' },
    ];

    // Id and key = the voxel's index; lon / lat at the cell's centre, depth at
    // its level (as VolumeLayer.geoAtVoxel, the voxel tooltip)
    const rows = [];
    for (let z = 0; z < D; z++) {
        // Altitude of the slice's own depth level (m)
        const depth = -volumeDepthKm(dataset, D > 1 ? z / (D - 1) : 0) * 1000;
        for (let y = 0; y < H; y++) {
            const lat = box.north - ((y + 0.5) / H) * latRange;
            for (let x = 0; x < W; x++) {
                const lon = box.west + ((x + 0.5) / W) * lonRange;
                const i = z * W * H + y * W + x;
                const norm = data[i];
                const value = valRange.min + norm * (valRange.max - valRange.min);
                rows.push({
                    id: i,
                    _key: i,
                    lat: +lat.toFixed(4),
                    lon: +lon.toFixed(4),
                    depth: +depth.toFixed(1),
                    value: +value.toFixed(2),
                });
            }
        }
    }

    // Threshold: this dataset's own material
    const mat = layer.slot.materialPlanar;
    const rangeMin = mat.uniforms.rangeMin.value ?? dataset.visualization?.thresholdMin ?? 0;
    const rangeMax = mat.uniforms.rangeMax.value ?? dataset.visualization?.thresholdMax ?? 1;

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
            options: { min: 0, max: 1, step: 0.001, unit: meta.unit || '', valueRange: meta.valueRange },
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
            options: { min: 0, max: 1, step: 0.001, unit: meta.unit || '', valueRange: meta.valueRange },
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
        // The ramp's stops travel with the dataset's source (gradientCss).
        colorRampControl(null),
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

// ============================================================================
// Import format: PRISM's own volume files
// ============================================================================

/** The value count a PRISM .bin holds (its first 4 bytes, then Float32 values); -1: no such file */
async function binValueCount(file) {
    if (file.size < 4) return -1;
    const count = new DataView(await file.slice(0, 4).arrayBuffer()).getUint32(0, true);
    return count * 4 + 4 === file.size ? count : -1;
}

/**
 * PRISM's own volume files (VolumetricDataLoader): a .bin, its grid told by
 * its size (sat_world.bin), and a .json picked alone (an array of values, or
 * {data, dimensions, bounds…}). A .bin beside a .json of its name is IHO's;
 * a folder's other .json files are no volumes.
 */
typeRegistry.registerImporter({
    id: 'volume-file',
    order: 7,
    scan(fileMap) {
        const candidates = [];
        for (const [path, file] of fileMap) {
            const bin = /\.bin$/i.test(path);
            const json = fileMap.size === 1 && /\.json$/i.test(path);
            if (!(bin || json) || (bin && fileMap.has(path.replace(/\.bin$/i, '.json')))) continue;
            candidates.push({
                id: 'volume:' + path,
                name: file.name,
                type: 'Volume — reading…',
                description: `${(file.size / 1024).toFixed(0)} KB`,
                icon: '▦',
                files: { volume: file },
                checked: false,
                format: 'volume-pending',
            });
        }
        return candidates;
    },
    // The grid: a .json's own dimensions, else from the value count; none: not a volume (off the list)
    async sniff(c) {
        const file = c.files.volume;
        const { inferVolumeDimensions } = await import('../data/loaders/VolumetricDataLoader.js');
        let count = -1;
        let dims = null;
        try {
            if (/\.bin$/i.test(file.name)) {
                count = await binValueCount(file);
            } else {
                const json = JSON.parse(await file.text());
                const values = Array.isArray(json) ? json : json?.data;
                if (Array.isArray(values)) count = values.length;
                dims = json?.dimensions || null;
            }
        } catch {
            count = -1;
        }
        dims = count > 0 ? dims || inferVolumeDimensions(count) : null;
        if (!dims) {
            c.drop = true;
            return;
        }
        Object.assign(c, {
            format: 'volume-file',
            type: 'Volume — PRISM file',
            description: `${dims.x} × ${dims.y} × ${dims.z}, ${c.description}`,
            checked: true,
        });
    },
    // A world volume unless the file says otherwise; values as texels over their own range
    async load(c) {
        if (c.format !== 'volume-file') return null;
        const file = c.files.volume;
        const { VolumetricDataLoader } = await import('../data/loaders/VolumetricDataLoader.js');
        const volume = await new VolumetricDataLoader().loadFromFile(file);
        const { x, y, z } = volume.dimensions;
        // The file's own extent; the loader fills what it leaves out (depths km down)
        const b = volume.bounds;
        const { values, min, max } = normalisedValues(volume.data);
        const dataset = {
            name: file.name.replace(/\.[^/.]+$/, ''),
            dataSpec: 'volume',
            dataSource: { type: 'file', path: file.name, format: /\.bin$/i.test(file.name) ? 'binary' : 'json' },
            dataMetadata: {
                dimensions: { x, y, z },
                bounds: {
                    lon: b.lon || [-180, 180],
                    lat: b.lat || [-90, 90],
                    depth: [0 - b.depth[0] * 1000, 0 - b.depth[1] * 1000],
                },
                valueRange: max > min ? { min, max } : volume.valueRange || null,
                unit: volume.unit || '',
                description: `Loaded from ${file.name}`,
            },
            visualization: {
                visible: true,
                renderMode: 'iso',
                thresholdMin: 0.1,
                thresholdMax: 0.9,
                opacity: 0.8,
                lighting: 1.0,
                raySteps: 300,
            },
            localData: { frames: [{ data: values }] },
        };
        return { candidate: c, format: 'volume-file', dataset };
    },
});
