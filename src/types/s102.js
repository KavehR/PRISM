import { typeRegistry } from './TypeRegistry.js';
import { PLANAR_SPHERICAL, elevationEntries, colorRampControl } from './common.js';
import { createIHOSurfaceBridge } from '../ui/bridges/ControlBridges.js';

/** IHO S-102 bathymetric surface (own entry until the 2-D field absorbs it). */
typeRegistry.register({
    id: 's102',
    label: 'S-102 Bathymetry',
    aliases: ['S-102 Bathymetry'],
    renderModes: [{ value: 'surface', label: 'Surface' }],
    projections: PLANAR_SPHERICAL,
    controls: () => [...elevationEntries(), colorRampControl('s102Metadata.gradientStops')],
    bridge: createIHOSurfaceBridge,
    // The S-102 slot's ramp.
    loadGradient(app, ds) {
        if (ds.id !== app.s102DatasetId || !app.s102GradientAdapter) return false;
        if (typeof app.loadGradientForDEM === 'function') app.loadGradientForDEM(app.s102GradientAdapter);
        return true;
    },
    outliner: { icon: { char: '⚓', color: '#4fc3f7' } },
});
