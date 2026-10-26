/**
 * Geo markers (docs/metacube-model-contract.md §8): where each sample's
 * species was sampled, on PRISM's map, linked to MetaCube's views. Inside
 * PRISM only (attach): MetaCube's own page has no map.
 *
 * A sample whose organism is known (sample.organism: its KEGG code, NCBI taxon
 * and species, as the Venn examples give it) brings its species' NCBI sample
 * records that hold a latitude/longitude (mc-ncbi-sites.js): a point each, at
 * its sampling depth (Placement 'Data'; no depth: the surface), in one PRISM
 * row per species, "<species> — NCBI sampling sites" (Outliner group
 * Metacube). The rows follow the samples: a row whose species no sample has
 * leaves; a PRISM project file brings its own rows back (nothing fetched).
 * Links: a sample clicked (one of its cubes, its Outliner row) makes its
 * species' points blink; a point clicked lights its species' samples in
 * MetaCube's view.
 */
import { VECTOR_FEATURES_CLICKED, vectorFeaturesLayerOf } from '../../src/layers/VectorFeaturesLayer.js';
import { Dataset } from '../../src/project/Dataset.js';
import { eventBus } from '../../src/utils/EventBus.js';
import { MC } from './MGS.2.state.js';
import { mcInteraction } from './mc-interaction.js';
import { sitesOf } from './mc-ncbi-sites.js';
import { RenderPanelManager } from './mc-render-panel.js';

const FORMAT = 'ncbi-biosample'; // a marker row's dataSource.format
const COLOR = '#00e5ff';
const POINT_PX = 10;
const LIGHT_MS = 2000;

// PRISM's app while MetaCube runs in it (attach)
let host = null;
// Fetches under way, by species id: each stops with its AbortController
const fetching = new Map();
let lightTimer = null;

/**
 * MetaCube inside PRISM (plugin.js): its rows follow the samples and a point
 * clicked lights its species' samples, through this load's scope.
 * @param {Object} app - PRISM's app
 * @param {Object} scope - PRISM's scope for this load
 */
export function attach(app, scope) {
    host = app;
    scope.dispose(
        eventBus.on(VECTOR_FEATURES_CLICKED, ({ datasetId }) => {
            const dataset = host?.projectManager.getDataset(datasetId);
            if (isMarkerRow(dataset)) lightSamples(dataset.dataMetadata.taxon.id);
        })
    );
    scope.dispose(() => {
        for (const stop of fetching.values()) stop.abort();
        host = null;
    });
}

/**
 * A row of sampling sites added (plugin.js): one row per species, a newer one
 * (a project file merged in) replacing the older.
 */
export function rowAdded(app, dataset) {
    for (const row of markerRows(app)) {
        if (row !== dataset && row.dataMetadata.taxon.id === dataset.dataMetadata.taxon.id) {
            app.projectManager.removeDataset(row.id);
        }
    }
}

/** @returns {boolean} Whether a dataset is MetaCube's row of a species' sampling sites */
export function isMarkerRow(dataset) {
    return (
        dataset?.dataSpec === 'vector-features' &&
        dataset.dataSource?.format === FORMAT &&
        Number.isFinite(dataset.dataMetadata?.taxon?.id)
    );
}

/** @returns {Object[]} The app's rows of sampling sites */
export function markerRows(app) {
    return app.projectManager.getAllDatasets().filter(isMarkerRow);
}

/**
 * The project's samples opened, emptied or replaced (MGS.2.GUI.js): the rows
 * of species no sample has leave; each species a sample has gets its row,
 * unless the project came from a PRISM project file (its rows come with it).
 * @param {Object} project - MC.data.currentProject
 * @param {{restored?: boolean}} [options]
 */
export function followSamples(project, { restored = false } = {}) {
    if (!host) return;
    const species = speciesOf(project);
    for (const [id, stop] of fetching) if (!species.has(id)) stop.abort();
    for (const row of markerRows(host)) {
        if (!species.has(row.dataMetadata.taxon.id)) host.projectManager.removeDataset(row.id);
    }
    if (restored) return;
    for (const sp of species.values()) {
        if (!fetching.has(sp.id) && !hasRow(sp.id)) addRow(sp);
    }
}

/**
 * A sample clicked, one of its cubes (MGS.2.geometry.js: its group's key) or
 * its Outliner row (open.js): the points of its species blink.
 */
export function sampleClicked(key) {
    blinkSpecies(speciesOfKey(key));
}

function hasRow(speciesId) {
    return markerRows(host).some((row) => row.dataMetadata.taxon.id === speciesId);
}

/**
 * A species' row added once its records with coordinates are in (none: no
 * row): its layer made and drawn first, as PRISM adds what a user imports.
 */
async function addRow(species) {
    const stop = new AbortController();
    fetching.set(species.id, stop);
    const gauge = progressGauge(species, stop);
    try {
        const features = await sitesOf(species, { signal: stop.signal, progress: gauge.set });
        if (stop.signal.aborted || !host || hasRow(species.id)) return;
        if (!features.length) {
            console.info(`[GeoMarkers] ${species.name}: no NCBI record with coordinates`);
            return;
        }
        const app = host;
        const dataset = markerDataset(species, features, app.currentProjection);
        const layer = app.layers.create(dataset);
        const drawn = await (layer?.ready ?? true);
        if (!drawn || stop.signal.aborted || host !== app || hasRow(species.id)) {
            app.layers.remove(dataset.id);
            if (!drawn) console.warn(`[GeoMarkers] ${species.name}: its points could not be drawn`);
            return;
        }
        app.projectManager.addDataset(dataset);
    } catch (err) {
        if (!stop.signal.aborted) console.warn(`[GeoMarkers] ${species.name}: ${err.message}`);
    } finally {
        gauge.remove();
        if (fetching.get(species.id) === stop) fetching.delete(species.id);
    }
}

/** A species' row: its records as points at their own altitude, kept in project files */
function markerDataset(species, features, projection = 'planar') {
    const name = `${species.name} — NCBI sampling sites`;
    return new Dataset({
        name,
        dataSpec: 'vector-features',
        dataSource: { type: 'file', format: FORMAT },
        dataMetadata: {
            group: 'Metacube',
            geoTectonicLayer: name,
            description: `${features.length} NCBI BioSample records with coordinates`,
            taxon: { source: 'ncbi', id: species.id, name: species.name },
            ownHeights: true,
            pointSize: POINT_PX,
            layerColor: COLOR,
        },
        visualization: { projection, layerColor: COLOR },
        localData: { geomType: 'Point', features },
    });
}

// ── The project's samples and their species ──────────────────────────────────

/** A project child's organism: on the sample holding its rows (Legionella's container), else its own */
function organismOf(child) {
    return child.children?.[0]?.organism ?? child.organism ?? null;
}

/** @returns {Map<number, {id: number, name: string}>} The species of the project's samples, by id */
function speciesOf(project) {
    const species = new Map();
    for (const child of project?.children || []) {
        const sp = organismOf(child)?.ncbiSpecies;
        if (Number.isFinite(sp?.id) && sp.name) species.set(sp.id, sp);
    }
    return species;
}

/** The species of the sample a key names: its MetaDAG group (its container's key) or its Outliner row */
function speciesOfKey(key) {
    for (const child of MC.data.currentProject?.children || []) {
        const sample = child.children?.[0];
        const keys = [child.key, child.id, sample?.key, sample?.id, `${child.key || child.id}|${sample?.name}`];
        if (keys.includes(key)) return organismOf(child)?.ncbiSpecies ?? null;
    }
    return null;
}

/** The points of a species blink */
function blinkSpecies(species) {
    if (!host || !species) return;
    for (const row of markerRows(host)) {
        if (row.dataMetadata.taxon.id === species.id) vectorFeaturesLayerOf(host, row.id)?.blink();
    }
}

/**
 * The samples of a species pulse a moment in MetaCube's MetaDAG view (a
 * group drawing several samples, Venn or Boolean, pulses with them).
 */
function lightSamples(speciesId) {
    const children = MC.data.currentProject?.children || [];
    const keys = new Set(children.filter((c) => organismOf(c)?.ncbiSpecies?.id === speciesId).map((c) => c.key));
    if (!keys.size) return;
    const own = new Set(children.map((c) => c.key));
    const targets = [];
    for (const group of MC.scene?.allReactionsInstancesMeshes?.children || []) {
        if (own.has(group.name) && !keys.has(group.name)) continue;
        group.traverse((o) => {
            if (o.isInstancedMesh) for (let i = 0; i < o.count; i++) targets.push({ mesh: o, id: i });
        });
    }
    if (!targets.length) return;
    mcInteraction.setBreatheTargets(targets);
    clearTimeout(lightTimer);
    lightTimer = setTimeout(() => {
        // Unless the pointer gave the view other targets since
        if (mcInteraction._targets[0]?.mesh === targets[0].mesh) mcInteraction.clearBreathe();
    }, LIGHT_MS);
}

// ── Progress, with Stop, at the foot of the MetaDAG window ───────────────────

function progressGauge(species, stop) {
    const box = RenderPanelManager.get('metadag')?._contentEl;
    if (!box) return { set() {}, remove() {} };
    const wrap = document.createElement('div');
    wrap.className = 'mc-geo-progress';
    Object.assign(wrap.style, {
        position: 'absolute',
        bottom: '8px',
        left: '8px',
        right: '8px',
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        background: 'rgba(0,0,0,0.75)',
        borderRadius: '4px',
        padding: '6px 10px',
        color: '#bbb',
        fontSize: '11px',
        zIndex: '100',
    });
    const label = document.createElement('span');
    label.style.flex = '1';
    label.textContent = `${species.name}: NCBI sampling sites…`;
    const button = document.createElement('button');
    button.textContent = 'Stop';
    button.addEventListener('click', (e) => {
        e.stopPropagation();
        stop.abort();
    });
    wrap.append(label, button);
    box.appendChild(wrap);
    return {
        set(done, total) {
            label.textContent = `${species.name}: NCBI sampling sites, ${done.toLocaleString()} / ${total.toLocaleString()} records read`;
        },
        remove() {
            wrap.remove();
        },
    };
}
