import { typeRegistry } from './TypeRegistry.js';
import { PLANAR_SPHERICAL } from './common.js';

/** Gridded 3-D volume (lon × lat × depth, optional time frames) from any source. */
typeRegistry.register({
    id: 'volume',
    label: '3D Volumetric',
    aliases: ['3D Volumetric'],
    renderModes: [
        { value: 'iso', label: 'ISO Surface' },
        { value: 'mip', label: 'MIP' },
        { value: 'mip_lit', label: 'MIP Lit' },
        { value: 'mip_ao', label: 'MIP AO' },
        { value: 'mida', label: 'MIDA' },
    ],
    projections: PLANAR_SPHERICAL,
    supportsClipping: true,
    supportsLasso: true,
    // Streamed volumes with more than one time frame (RemoteDataPanel._finalizeStream).
    supportsTimeline: (ds) => !!ds._streamedTimeRange,
});
