import { typeRegistry } from './TypeRegistry.js';
import { PLANAR_SPHERICAL, elevationEntries, opacityControl, serviceEntry } from './common.js';
import { createWfsBridge } from '../ui/bridges/ControlBridges.js';
import { createWfsLayer } from '../layers/WfsLayer.js';

/** OGC WFS vector features (own entry until vector features absorb it). */
typeRegistry.register({
    id: 'wfs',
    label: 'WFS Vector',
    aliases: ['WFS Vector'],
    renderModes: [{ value: 'vector', label: 'Vector Overlay' }],
    projections: PLANAR_SPHERICAL,
    controls: () => [
        ...elevationEntries(),
        opacityControl(1.0),
        {
            id: 'wfs_color',
            label: 'Color',
            type: 'color',
            group: 'Rendering',
            valueKey: 'wfsMetadata.color',
            options: {},
            lockable: true,
            default: 0xffd95a,
        },
        {
            id: 'wfs_point_size',
            label: 'Point Size',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'wfsMetadata.pointSize',
            options: { min: 1, max: 30, step: 1, unit: 'px' },
            lockable: true,
            default: 6,
        },
    ],
    bridge: createWfsBridge,
    createLayer: createWfsLayer,
    ...serviceEntry('wfsMetadata', ['serverUrl', 'typeName', 'version', 'outputFormats']),
    outliner: { icon: { char: '□', color: '#ce93d8' } },
});
