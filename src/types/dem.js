import { typeRegistry } from './TypeRegistry.js';
import { PLANAR_SPHERICAL, elevationEntries, opacityControl, colorRampControl } from './common.js';
import { createDEMBridge } from '../ui/bridges/ControlBridges.js';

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
    controls: demControls,
    bridge: createDEMBridge,
    globalControls: ['Data Resolution', 'Planar Detail', 'Sphere Detail', 'GPU Atlas'],
    // GEBCO and VGG renderer slots each carry their own ramp.
    loadGradient(app, ds) {
        const pm = app.projectManager;
        const dem =
            ds.id === pm?.gebcoDatasetId
                ? app.demRendererGEBCO
                : ds.id === pm?.vggDatasetId
                  ? app.demRendererVGG
                  : null;
        if (!dem) return false;
        if (typeof app.loadGradientForDEM === 'function') app.loadGradientForDEM(dem);
        return true;
    },
    outliner: { order: 1, icon: { char: '☰', color: '#00d4ff' } },
});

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
        // --- Appearance ---
        colorRampControl('tileMetadata.gradientStops'),
    ];
}
