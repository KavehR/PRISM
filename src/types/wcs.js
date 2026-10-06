import { typeRegistry } from './TypeRegistry.js';
import { PLANAR_SPHERICAL, elevationEntries, opacityControl, serviceEntry } from './common.js';
import { createWcsBridge } from '../ui/bridges/ControlBridges.js';
import { createWcsLayer } from '../layers/WcsLayer.js';

/** OGC WCS gridded coverage (own entry until the 2-D field absorbs it). */
typeRegistry.register({
    id: 'wcs',
    label: 'WCS Coverage',
    aliases: ['WCS Coverage'],
    renderModes: [{ value: 'coverage', label: 'Gridded Coverage' }],
    projections: PLANAR_SPHERICAL,
    controls: () => [
        ...elevationEntries(),
        opacityControl(0.95),
        {
            id: 'wcs_elevation_exaggeration',
            label: 'Elevation Exaggeration',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'wcsMetadata.elevationExaggeration',
            options: { min: 0.1, max: 20, step: 0.1, unit: '×' },
            lockable: true,
            default: 1.0,
        },
    ],
    bridge: createWcsBridge,
    createLayer: createWcsLayer,
    ...serviceEntry('wcsMetadata', ['serverUrl', 'coverageId', 'version', 'formats', 'bbox']),
});
