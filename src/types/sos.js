import { typeRegistry } from './TypeRegistry.js';
import { PLANAR_SPHERICAL } from './common.js';

/** OGC SOS sensor stations with per-station time series. */
typeRegistry.register({
    id: 'sos',
    label: 'SOS Stations',
    aliases: ['SOS Stations'],
    renderModes: [{ value: 'points', label: 'Station Points' }],
    projections: PLANAR_SPHERICAL,
    supportsTimeline: true,
});
