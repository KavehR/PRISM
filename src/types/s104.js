import { typeRegistry } from './TypeRegistry.js';
import { PLANAR_SPHERICAL, elevationEntries, colorRampControl } from './common.js';
import { createIHOSurfaceBridge } from '../ui/bridges/ControlBridges.js';

/** IHO S-104 water level over time (own entry until the 2-D field absorbs it). */
typeRegistry.register({
    id: 's104',
    label: 'S-104 Water Level',
    aliases: ['S-104 Water Level'],
    renderModes: [{ value: 'surface', label: 'Surface' }],
    projections: PLANAR_SPHERICAL,
    supportsTimeline: true,
    controls: () => [...elevationEntries(), colorRampControl('s104Metadata.gradientStops')],
    bridge: createIHOSurfaceBridge,
    // The S-104 slot's ramp.
    loadGradient(app, ds) {
        if (ds.id !== app.s104DatasetId || !app.s104GradientAdapter) return false;
        if (typeof app.loadGradientForDEM === 'function') app.loadGradientForDEM(app.s104GradientAdapter);
        return true;
    },
    outliner: { icon: { char: '⚓', color: '#81d4fa' } },
});
