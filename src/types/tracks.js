import { typeRegistry } from './TypeRegistry.js';
import { PLANAR_SPHERICAL } from './common.js';

/** Timed trajectories of tracked individuals. */
typeRegistry.register({
    id: 'tracks',
    label: 'Tracking Data',
    aliases: ['Tracking Data'],
    renderModes: [
        { value: 'lines', label: 'Trajectory Lines' },
        { value: 'points', label: 'Points Only' },
        { value: 'fatlines', label: 'Fat Lines' },
    ],
    projections: PLANAR_SPHERICAL,
    supportsTimeline: true,
});
