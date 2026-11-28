import { typeRegistry } from './TypeRegistry.js';
import { PLANAR_SPHERICAL, colorRampControl, elevationEntries, opacityControl, serviceEntry } from './common.js';
import { createWmsBridge } from '../ui/bridges/ControlBridges.js';
import { createWmsLayer } from '../layers/WmsLayer.js';

const WMS_ICON = { char: '□', color: '#ce93d8' };

const service = serviceEntry('wmsMetadata', [
    'serverUrl',
    'layerName',
    'version',
    'styles',
    'dimensions',
    'formats',
    'tileMode',
    'drapeOnTerrain',
    'wmts',
    // A tile pyramid of PRISM's data (WmsLayer.js)
    'tiles',
    'tileIndex',
    'maxZoom',
    'transparent',
    // A tile set kept on another grid (its tiles.json: NASA's Blue Marble, tileGrid.js)
    'tileGrid',
    // Drawn on its terrain's land only (Kaveh 2026-11-24, "On land only")
    'landOnly',
    // The legend its data declares (PRISM's own tiles: Kaveh 2026-11-28, "Its own legend"): its Server Bitmap
    'legend',
]);

/** OGC WMS raster overlay (server-rendered map tiles; or a picture imported from a file). */
typeRegistry.register({
    id: 'wms',
    label: 'WMS Overlay',
    aliases: ['WMS Overlay'],
    renderModes: [{ value: 'overlay', label: 'Raster Overlay' }],
    projections: PLANAR_SPHERICAL,
    // On the grown globe: its sphere segment's lift over the growth, drawn only inside the data viewport box
    grows: true,
    globeBox: true,
    // A grid (a picture's pixels): the Data Centre orbit turns about the barycenter of the shown volumes and grids
    // (Kaveh 2026-11-27)
    dataCentre: true,
    controls: wmsControls,
    bridge: createWmsBridge,
    createLayer: createWmsLayer,
    save: saveWms,
    restore: restoreWms,
    // Data Resolution also sets the WMS tile zoom.
    globalControls: ['Data Resolution'],
    // Its colours in the Gradient Editor (Kaveh 2026-11-28, "Server Bitmap"): its server's, its legend's colours as
    // stops (read now: the editor shows them once read), or recoloured on another ramp
    loadGradient(app, ds) {
        const ramp = app.layers?.get(ds.id)?.gradient;
        if (!ramp || typeof app.loadGradientForDEM !== 'function') return false;
        app.loadGradientForDEM(ramp, ds);
        ramp.read?.();
        return true;
    },
    // A source may name its own icon (dataMetadata.icon: a picture's).
    outliner: { icon: (ds) => ds?.dataMetadata?.icon || WMS_ICON },
});

// What a project file embeds of a picture imported from a file: its size and box, its pixels
const PICTURE_META = 'picture.json';
const PICTURE_PIXELS = 'picture.rgba';

/** Saved source: the service's location; a picture imported from a file embedded whole (RGBA). */
function saveWms(ds, embed, options) {
    const picture = ds._localData?.picture;
    if (picture) {
        const { pixels, ...meta } = picture;
        embed(PICTURE_META, new TextEncoder().encode(JSON.stringify(meta)));
        embed(PICTURE_PIXELS, new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength));
    }
    return service.save(ds, embed, options);
}

function restoreWms(entry) {
    const options = service.restore(entry);
    const meta = entry.assets?.[PICTURE_META];
    const bytes = entry.assets?.[PICTURE_PIXELS];
    if (meta && bytes) {
        const pixels = new Uint8ClampedArray(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
        options.localData = { picture: { ...JSON.parse(new TextDecoder().decode(meta)), pixels } };
    }
    return options;
}

/** An elevation as its menu shows it: 4 significant digits, whole from 1000 (the value sent stays exact) */
function elevationLabel(v) {
    const n = Number(v);
    if (v === '' || !Number.isFinite(n)) return v;
    return String(Math.abs(n) >= 1000 ? Math.round(n) : Number(n.toPrecision(4)));
}

function wmsControls(ds) {
    const wm = ds.wmsMetadata || {};
    const styleChoices = (wm.styles || []).map((s) => ({
        value: s.name,
        label: s.title || s.name,
    }));
    // The drawn time is one of the choices (projects saved before the parser listed it)
    const listed = wm.dimensions?.time?.values || [];
    const timeVals =
        wm.activeTime && listed.length && !listed.includes(wm.activeTime) ? [...listed, wm.activeTime] : listed;
    const elevVals = wm.dimensions?.elevation?.values || [];
    const isDraped = !!wm.drapeOnTerrain;
    // Appearance › Gradient Editor: its colours (Server Bitmap, or another ramp)
    const schema = [...elevationEntries(), opacityControl(1.0), colorRampControl(null)];
    // Draped WMS overlays reuse the DEM mesh so the user can
    // control shading on the host surface.
    if (isDraped) {
        schema.push(
            {
                id: 'shading_model',
                label: 'Shading',
                type: 'dropdown',
                group: 'Rendering',
                valueKey: 'wmsMetadata.shadingModel',
                options: {
                    choices: [
                        { value: 'unlit', label: 'Unlit' },
                        { value: 'lambert', label: 'Lambert' },
                        { value: 'blinn-phong', label: 'Blinn-Phong' },
                    ],
                },
                lockable: false,
                default: 'blinn-phong',
            },
            {
                id: 'diffuse_intensity',
                label: 'Diffuse',
                type: 'slider',
                group: 'Rendering',
                valueKey: 'wmsMetadata.diffuseIntensity',
                options: { min: 0, max: 1.5, step: 0.01 },
                lockable: true,
                default: 1.0,
            },
            {
                id: 'ambient',
                label: 'Ambient',
                type: 'slider',
                group: 'Rendering',
                valueKey: 'wmsMetadata.ambient',
                options: { min: 0, max: 1, step: 0.01 },
                lockable: true,
                default: 0.25,
            },
            // Over land only, the sea in the terrain's depth colours (Kaveh 2026-11-24, "On land only")
            {
                id: 'land_only',
                label: 'On land only',
                type: 'checkbox',
                group: 'Rendering',
                valueKey: 'wmsMetadata.landOnly',
                options: {},
                lockable: false,
                default: false,
            }
        );
    }
    if (styleChoices.length > 0) {
        schema.push({
            id: 'wms_style',
            label: 'Style',
            type: 'dropdown',
            group: 'Rendering',
            valueKey: 'wmsMetadata.activeStyle',
            options: { choices: styleChoices },
            lockable: false,
            default: styleChoices[0].value,
        });
    }
    if (timeVals.length > 0) {
        schema.push({
            id: 'wms_time',
            label: 'Time',
            type: 'dropdown',
            group: 'Rendering',
            valueKey: 'wmsMetadata.activeTime',
            options: { choices: timeVals.map((v) => ({ value: v, label: v })) },
            lockable: false,
            default: wm.dimensions?.time?.default || timeVals[0],
        });
    }
    if (elevVals.length > 0) {
        schema.push({
            id: 'wms_elevation',
            label: 'Elevation',
            type: 'dropdown',
            group: 'Rendering',
            valueKey: 'wmsMetadata.activeElevation',
            options: {
                choices: elevVals.map((v) => ({
                    value: v,
                    label: wm.dimensions?.elevation?.units
                        ? `${elevationLabel(v)} ${wm.dimensions.elevation.units}`
                        : elevationLabel(v),
                })),
            },
            lockable: false,
            default: wm.dimensions?.elevation?.default || elevVals[0],
        });
    }
    return schema;
}
