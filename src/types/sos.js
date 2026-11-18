import { typeRegistry } from './TypeRegistry.js';
import { PLANAR_SPHERICAL, elevationEntries, opacityControl, placementControl, serviceEntry } from './common.js';
import { createSosBridge } from '../ui/bridges/ControlBridges.js';
import { createSosLayer, stationsPlacement } from '../layers/SosLayer.js';

/** OGC SOS sensor stations with per-station time series. */
typeRegistry.register({
    id: 'sos',
    label: 'SOS Stations',
    aliases: ['SOS Stations'],
    renderModes: [{ value: 'points', label: 'Station Points' }],
    projections: PLANAR_SPHERICAL,
    // On the grown globe: its lift and heights over the growth, drawn only inside the data viewport box
    grows: true,
    globeBox: true,
    supportsTimeline: true,
    // Stations are asked before vector features (16)
    hover: { priority: 15 },
    controls: (ds) => [
        ...elevationEntries(),
        placementControl(stationsPlacement(ds)),
        opacityControl(0.92),
        {
            id: 'sos_point_size',
            label: 'Point Size',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'sosMetadata.pointSize',
            options: { min: 2, max: 40, step: 1, unit: 'px' },
            lockable: true,
            default: 10,
        },
    ],
    bridge: createSosBridge,
    createLayer: createSosLayer,
    // Station series are fetched again on restore.
    ...serviceEntry(
        'sosMetadata',
        ['serverUrl', 'offeringId', 'observedProperty', 'version', 'responseFormats', 'bbox', 'stations'],
        (block) => ({ ...block, stations: (block.stations || []).map(({ timeseries, uom, ...station }) => station) })
    ),
});
