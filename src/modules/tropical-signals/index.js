/**
 * Tropical Signals module: CIESM coastal water-column temperature stations.
 */
import { typeRegistry } from '../../types/TypeRegistry.js';
import { PLANAR } from '../../types/common.js';

typeRegistry.register({
    id: 'ts-water-column',
    label: 'TS Water Column',
    aliases: ['TS Water Column'],
    renderModes: [
        { value: 'nearest', label: 'Nearest' },
        { value: 'linear', label: 'Linear' },
    ],
    projections: PLANAR,
    supportsTimeline: true,
});
