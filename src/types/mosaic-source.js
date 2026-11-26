import { typeRegistry } from './TypeRegistry.js';
import { GROUP_FIELDS, PLANAR_SPHERICAL, pick } from './common.js';
import { createMosaicSourceLayer } from '../layers/MosaicSourceLayer.js';

/**
 * A finer elevation source of the terrain's mosaic (Kaveh 2026-11-24, "Multi-source Bathymetry Mosaic", "One surface,
 * finest wins": EMODnet's DTM, an Ifremer survey): no surface of its own, drawn by the reference terrain over its own
 * pyramid where it has data (MosaicSourceLayer.js); its Outliner eye shows and hides it there.
 */
typeRegistry.register({
    id: 'mosaic-source',
    label: 'Terrain Mosaic Source',
    aliases: ['Terrain Mosaic Source'],
    renderModes: [{ value: 'surface', label: 'Surface' }],
    projections: PLANAR_SPHERICAL,
    // Its look is the terrain's (its ramp, shading, exaggeration)
    controls: () => [],
    bridge: () => ({ applyValue() {} }),
    createLayer: createMosaicSourceLayer,
    // Its footprint's outline while its Outliner row is hovered (Kaveh 2026-11-26, "Its data footprint"): on the
    // ground of both projections, pulsing each frame
    highlights: true,
    grows: true,
    globeBox: true,
    tick: true,
    // The pyramid it is read from
    save: (ds) => ({
        dataSource: { ...ds.dataSource },
        dataMetadata: pick(ds.dataMetadata, ['description', 'references', ...GROUP_FIELDS]),
    }),
    restore: ({ id, name, type, source }) => ({ id, name, dataSpec: type, ...source }),
    outliner: { order: 1, icon: { char: '☰', color: '#4dd0e1' } },
    // Its resolution, its levels drawn and its value range (written by its layer once its pyramid is read)
    infoRows(ds) {
        const tm = ds.tileMetadata;
        const rows = [];
        const unit = tm?.unit ? ` ${tm.unit}` : '';
        if (tm?.resolution) rows.push(['Resolution', tm.resolution]);
        if (tm?.levels) rows.push(['Levels', `${tm.levels[0]}–${tm.levels[1]}`]);
        if (tm?.statistics) {
            rows.push(['Min', `${tm.statistics.min?.toFixed(1)}${unit}`]);
            rows.push(['Max', `${tm.statistics.max?.toFixed(1)}${unit}`]);
        }
        return rows;
    },
});
