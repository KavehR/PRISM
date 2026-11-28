import { typeRegistry } from './TypeRegistry.js';
import { GROUP_FIELDS, PLANAR_SPHERICAL, colorRampControl, elevationEntries, opacityControl, pick } from './common.js';
import { createFieldBridge } from '../ui/bridges/ControlBridges.js';
import { createFieldLayer, fieldLayerOf, isTimed } from '../layers/FieldLayer.js';

const FIELD_ICON = { char: '□', color: '#ce93d8' };

const RELIEF_CHOICES = [
    { value: 'height', label: 'Height (m)' },
    { value: 'depth', label: 'Depth (m)' },
    { value: 'flat', label: 'Flat' },
];

/** 2-D scalar field: lat × lon grids (one or several tiles), optional frames over time (IHO S-102/S-104, OGC WCS, imports). */
typeRegistry.register({
    id: '2d-field',
    label: '2-D Field',
    aliases: ['2D Overlay', 's102', 'S-102 Bathymetry', 's104', 'S-104 Water Level', 'wcs', 'WCS Coverage'],
    renderModes: [{ value: 'surface', label: 'Surface' }],
    projections: PLANAR_SPHERICAL,
    supportsTimeline: isTimed,
    // Its light on the globe comes from the data viewport centre's sky (Kaveh 2026-11-14)
    sunlit: true,
    // On the grown globe: its lift and relief over the growth, drawn only inside the data viewport box
    grows: true,
    globeBox: true,
    // A grid: the Data Centre orbit turns about the barycenter of the shown volumes and grids (Kaveh 2026-11-27)
    dataCentre: true,
    controls: fieldControls,
    bridge: createFieldBridge,
    createLayer: createFieldLayer,
    save: saveField,
    restore: restoreField,
    // The layer's ramp.
    loadGradient(app, ds) {
        const layer = fieldLayerOf(app, ds.id);
        if (!layer || typeof app.loadGradientForDEM !== 'function') return false;
        app.loadGradientForDEM(layer.gradient, ds);
        return true;
    },
    outliner: {
        order: 4,
        // A source may name its own icon (dataMetadata.icon).
        icon: (ds) => ds?.dataMetadata?.icon || FIELD_ICON,
        // Several grids: one node each, in folders by their group (e.g. a period).
        tree(ds, rows) {
            const tiles = ds.fieldMetadata?.tiles;
            if (!(tiles?.length > 1)) return null;
            return { children: [...tileNodes(ds, tiles), ...rows], expanded: false };
        },
        toggle: toggleTiles,
    },
});

/** Outliner nodes of a dataset's grids, grouped by `group`. */
function tileNodes(ds, tiles) {
    const leaf = (t, i) => ({
        title: t.name || `Grid ${i + 1}`,
        key: `${ds.id}_tile_${i}`,
        data: {
            datasetId: ds.id,
            tileIndex: i,
            toggle: 'Toggle grid', // eye → outliner.toggle
            visible: t.visible !== false,
            treeIcon: { char: '▦', color: 'inherit' },
        },
    });
    const groups = new Map();
    const loose = [];
    tiles.forEach((t, i) => {
        if (t.group === undefined) return loose.push(leaf(t, i));
        if (!groups.has(t.group)) groups.set(t.group, []);
        groups.get(t.group).push(leaf(t, i));
    });
    const folders = [...groups].map(([group, children]) => ({
        title: `${group} (${children.length})`,
        key: `${ds.id}_tiles_${group}`,
        folder: true,
        expanded: false,
        data: {
            datasetId: ds.id,
            tileGroup: group,
            toggle: 'Toggle group',
            visible: children.some((c) => c.data.visible),
            treeIcon: { char: '\u{1F4C1}', color: '#81d4fa' },
        },
        children,
    }));
    return [...folders, ...loose];
}

/**
 * Eye of a grid or of a group of grids: flips them on the dataset's layer.
 * @returns {boolean|null} The node's new visibility (null: nothing drawn yet)
 */
function toggleTiles(d) {
    const layer = fieldLayerOf(window.APP, d.datasetId);
    const tiles = layer?.dataset.fieldMetadata.tiles;
    if (!tiles?.length) return null;
    const indices =
        d.tileGroup === undefined ? [d.tileIndex] : tiles.flatMap((t, i) => (t.group === d.tileGroup ? [i] : []));
    const visible = !indices.some((i) => tiles[i].visible !== false);
    for (const i of indices) layer.setTileVisible(i, visible);
    return visible;
}

function fieldControls() {
    return [
        ...elevationEntries(),
        opacityControl(1.0),
        {
            id: 'relief',
            label: 'Relief',
            type: 'dropdown',
            group: 'Rendering',
            valueKey: 'fieldMetadata.relief',
            options: { choices: [...RELIEF_CHOICES] },
            lockable: true,
            default: 'flat',
        },
        // The ramp's stops travel with the dataset's source (fieldMetadata).
        colorRampControl(null),
    ];
}

// What a project file embeds per grid: its metadata and values.
const gridMeta = (i) => `grid-${i}.json`;
const gridValues = (i) => `grid-${i}.bin`;

/**
 * Whether the grids travel in the project file: a local import's always,
 * remote data in a portable save; grid files are read again from where they are.
 */
function embedsGrids(ds, portable) {
    if (!ds._localData?.tiles?.length) return false;
    return ds.dataSource?.type !== 'remote' || portable;
}

/**
 * Saved source: data location (grid files, WCS coverage) or embedded grids,
 * relief, ramp and what the layer drew from the data.
 */
function saveField(ds, embed, { portable } = {}) {
    if (embedsGrids(ds, portable)) {
        ds._localData.tiles.forEach((t, i) => {
            embed(gridMeta(i), new TextEncoder().encode(JSON.stringify(t.meta)));
            embed(gridValues(i), new Uint8Array(t.data.buffer, t.data.byteOffset, t.data.byteLength));
        });
    }
    const wm = ds.wcsMetadata;
    return {
        dataSource: { ...ds.dataSource },
        ...(wm?.serverUrl && { wcsMetadata: pick(wm, ['serverUrl', 'coverageId', 'version', 'formats', 'bbox']) }),
        dataMetadata: pick(ds.dataMetadata, ['bounds', 'description', ...GROUP_FIELDS, 'unit', 'icon', 'remoteQuery']),
        fieldMetadata: pick(ds.fieldMetadata, ['relief', 'gradientStops', 'valueRange', 'timeRange', 'tiles']),
    };
}

function restoreField({ id, name, type, source, assets }) {
    const options = { id, name, dataSpec: type, ...source };
    const tiles = [];
    for (let i = 0; assets?.[gridMeta(i)] && assets[gridValues(i)]; i++) {
        const bytes = assets[gridValues(i)];
        tiles.push({
            meta: JSON.parse(new TextDecoder().decode(assets[gridMeta(i)])),
            data: new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)),
        });
    }
    if (tiles.length) options.localData = { tiles };
    return options;
}
