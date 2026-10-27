/**
 * Geo markers (docs/metacube-model-contract.md §8): where each sample's
 * species was found, on PRISM's map, linked to MetaCube's views. Inside
 * PRISM only (attach): MetaCube's own page has no map.
 *
 * A sample whose organism is known (sample.organism: its KEGG code, NCBI
 * taxon and species, GBIF and OBIS ids, as the Venn examples and MetaCube >
 * Create > Organism give it) brings its species' records that hold a
 * position, one PRISM row per species and source (Outliner group Metacube):
 * its NCBI sample records ("<species> — NCBI sampling sites",
 * mc-ncbi-sites.js), its OBIS and its GBIF records ("— OBIS records", "— GBIF
 * records", mc-occurrences.js: GBIF's without what OBIS holds, so OBIS's come
 * first). A point each, at its depth or altitude (Placement 'Data'; none: the
 * surface). The rows follow the samples: a row whose species no sample has
 * leaves; a PRISM project file brings its own rows back (nothing fetched).
 * Links, by the species' name: a sample clicked (one of its cubes, its
 * Outliner row) makes its species' points blink; a point clicked lights its
 * species' samples in MetaCube's view. A row carries its species' picture
 * (Wikipedia's, mc-pictures.js) for its points' tooltips.
 */
import { VECTOR_FEATURES_CLICKED, vectorFeaturesLayerOf } from '../../src/layers/VectorFeaturesLayer.js';
import { Dataset } from '../../src/project/Dataset.js';
import { eventBus } from '../../src/utils/EventBus.js';
import { MC } from './MGS.2.state.js';
import { mcInteraction } from './mc-interaction.js';
import { sitesOf } from './mc-ncbi-sites.js';
import { gbifOf, gbifTaxon, obisOf, obisTaxon } from './mc-occurrences.js';
import { speciesName } from './mc-organism-sources.js';
import { speciesPicture } from './mc-pictures.js';
import { RenderPanelManager } from './mc-render-panel.js';

// Each source's rows: dataSource.format, the row's name after the species, colour, description
const SOURCES = {
    ncbi: {
        format: 'ncbi-biosample',
        label: 'NCBI sampling sites',
        color: '#00e5ff',
        what: 'NCBI BioSample records with coordinates',
    },
    obis: { format: 'obis', label: 'OBIS records', color: '#ff9100', what: 'OBIS records with a position' },
    gbif: {
        format: 'gbif',
        label: 'GBIF records',
        color: '#ff4081',
        what: "GBIF records with a position (OBIS's left out)",
    },
};
const FORMATS = new Set(Object.values(SOURCES).map((s) => s.format));
const POINT_PX = 27;
const LIGHT_MS = 2000;

// PRISM's app while MetaCube runs in it (attach)
let host = null;
// Fetches under way, by source and species: {stop: AbortController, done: Promise}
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
            if (isMarkerRow(dataset)) lightSamples(dataset.dataMetadata.taxon.name);
        })
    );
    scope.dispose(() => {
        for (const { stop } of fetching.values()) stop.abort();
        host = null;
    });
}

/**
 * A row of a species' records added (plugin.js): one row per species and
 * source, a newer one (a project file merged in) replacing the older.
 */
export function rowAdded(app, dataset) {
    for (const row of markerRows(app)) {
        if (row !== dataset && sameRow(row, dataset)) app.projectManager.removeDataset(row.id);
    }
}

/** @returns {boolean} Whether a dataset is MetaCube's row of a species' records */
export function isMarkerRow(dataset) {
    return (
        dataset?.dataSpec === 'vector-features' &&
        FORMATS.has(dataset.dataSource?.format) &&
        typeof dataset.dataMetadata?.taxon?.name === 'string'
    );
}

/** @returns {Object[]} The app's rows of species' records */
export function markerRows(app) {
    return app.projectManager.getAllDatasets().filter(isMarkerRow);
}

/**
 * The project's samples opened, emptied, replaced or added to
 * (MGS.2.GUI.js): the rows of species no sample has leave; each species a
 * sample has gets its rows, unless the project came from a PRISM project
 * file (its rows come with it).
 * @param {Object} project - MC.data.currentProject
 * @param {{restored?: boolean}} [options]
 */
export function followSamples(project, { restored = false } = {}) {
    if (!host) return;
    const species = speciesOf(project);
    for (const [key, { stop }] of fetching) if (!species.has(key.split('|')[1])) stop.abort();
    for (const row of markerRows(host)) {
        if (!species.has(row.dataMetadata.taxon.name)) host.projectManager.removeDataset(row.id);
    }
    if (restored) return;
    for (const sp of species.values()) addRows(sp);
}

/**
 * A sample clicked, one of its cubes (MGS.2.geometry.js: its group's key) or
 * its Outliner row (open.js): the points of its species blink.
 */
export function sampleClicked(key) {
    blinkSpecies(speciesOfKey(key));
}

function sameRow(a, b) {
    return a.dataSource.format === b.dataSource.format && a.dataMetadata.taxon.name === b.dataMetadata.taxon.name;
}

function rowOf(source, name) {
    const format = SOURCES[source].format;
    return markerRows(host).find((row) => row.dataSource.format === format && row.dataMetadata.taxon.name === name);
}

/** A species' rows: NCBI's beside OBIS's, then GBIF's (without what OBIS holds) */
async function addRows(species) {
    if (species.ncbi) addRow(species, 'ncbi');
    await addRow(species, 'obis');
    addRow(species, 'gbif');
}

/**
 * A species' row of a source added once its records with a position are in
 * (none, or the source not knowing the species: no row): its layer made and
 * drawn first, as PRISM adds what a user imports.
 * @returns {Promise<void>} Settles once the row is in or given up (the same for a fetch under way)
 */
function addRow(species, source) {
    const key = `${source}|${species.name}`;
    if (fetching.has(key)) return fetching.get(key).done;
    if (rowOf(source, species.name)) return Promise.resolve();
    const stop = new AbortController();
    const done = (async () => {
        const gauge = progressGauge(`${species.name}: ${SOURCES[source].label}`, stop);
        try {
            const taxon = await taxonOf(species, source, stop.signal);
            if (!taxon) return;
            const features = await recordsOf(species, source, taxon, { signal: stop.signal, progress: gauge.set });
            if (stop.signal.aborted || !host || rowOf(source, species.name)) return;
            if (!features.length) {
                console.info(`[GeoMarkers] ${species.name}: no ${source.toUpperCase()} record with a position`);
                return;
            }
            const app = host;
            // Its species' picture for the tooltips (none: none shown)
            const picture = await speciesPicture(species.name, stop.signal).catch(() => null);
            if (stop.signal.aborted || host !== app || rowOf(source, species.name)) return;
            const dataset = markerDataset(species, source, taxon, features, app.currentProjection, picture);
            const layer = app.layers.create(dataset);
            const drawn = await (layer?.ready ?? true);
            if (!drawn || stop.signal.aborted || host !== app || rowOf(source, species.name)) {
                app.layers.remove(dataset.id);
                if (!drawn) console.warn(`[GeoMarkers] ${dataset.name}: its points could not be drawn`);
                return;
            }
            app.projectManager.addDataset(dataset);
        } catch (err) {
            if (!stop.signal.aborted)
                console.warn(`[GeoMarkers] ${species.name}, ${source.toUpperCase()}: ${err.message}`);
        } finally {
            gauge.remove();
            if (fetching.get(key)?.stop === stop) fetching.delete(key);
        }
    })();
    fetching.set(key, { stop, done });
    return done;
}

/** The species' id at a source: its organism's, else looked up by its name (OBIS, GBIF) */
async function taxonOf(species, source, signal) {
    if (source === 'ncbi') return species.ncbi;
    if (source === 'obis') return species.obis ?? (await obisTaxon(species.name, signal));
    return species.gbif ?? (await gbifTaxon(species.name, signal));
}

function recordsOf(species, source, taxon, options) {
    if (source === 'ncbi') return sitesOf({ id: taxon.id, name: species.name }, options);
    if (source === 'obis') return obisOf(taxon, options);
    return gbifOf(taxon, rowOf('obis', species.name)?._localData?.features ?? [], options);
}

/** A species' row of a source: its records as points at their own altitude, kept in project files */
function markerDataset(species, source, taxon, features, projection = 'planar', picture = null) {
    const { label, color, what } = SOURCES[source];
    const name = `${species.name} — ${label}`;
    return new Dataset({
        name,
        dataSpec: 'vector-features',
        dataSource: { type: 'file', format: SOURCES[source].format },
        dataMetadata: {
            group: 'Metacube',
            geoTectonicLayer: name,
            description: `${features.length} ${what}`,
            taxon: { source, id: taxon.id ?? taxon.key, name: species.name },
            ownHeights: true,
            pointSize: POINT_PX,
            layerColor: color,
            ...(picture && { picture }),
        },
        visualization: { projection, layerColor: color },
        localData: { geomType: 'Point', features },
    });
}

// ── The project's samples and their species ──────────────────────────────────

/** A project child's organism: on the sample holding its rows (Legionella's container), else its own */
function organismOf(child) {
    return child.children?.[0]?.organism ?? child.organism ?? null;
}

/**
 * @returns {Map<string, {name: string, ncbi?: {id}, obis?: {id}, gbif?: {key}}>} The
 *   species of the project's samples, by name, with the ids their organisms give
 */
function speciesOf(project) {
    const species = new Map();
    for (const child of project?.children || []) {
        const organism = organismOf(child);
        const name = speciesName(organism);
        if (!name) continue;
        const sp = species.get(name) ?? { name };
        if (!sp.ncbi && Number.isFinite(organism.ncbiSpecies?.id)) sp.ncbi = { id: organism.ncbiSpecies.id };
        if (!sp.obis && Number.isFinite(organism.obis?.id)) sp.obis = { id: organism.obis.id };
        if (!sp.gbif && Number.isFinite(organism.gbif?.key)) sp.gbif = { key: organism.gbif.key };
        species.set(name, sp);
    }
    return species;
}

/** The species' name of the sample a key names: its MetaDAG group (its container's key) or its Outliner row */
function speciesOfKey(key) {
    for (const child of MC.data.currentProject?.children || []) {
        const sample = child.children?.[0];
        const keys = [child.key, child.id, sample?.key, sample?.id, `${child.key || child.id}|${sample?.name}`];
        if (keys.includes(key)) return speciesName(organismOf(child));
    }
    return null;
}

/** The points of a species blink, in each of its rows */
function blinkSpecies(name) {
    if (!host || !name) return;
    for (const row of markerRows(host)) {
        if (row.dataMetadata.taxon.name === name) vectorFeaturesLayerOf(host, row.id)?.blink();
    }
}

/**
 * The samples of a species pulse a moment in MetaCube's MetaDAG view (a
 * group drawing several samples, Venn or Boolean, pulses with them).
 */
function lightSamples(name) {
    const children = MC.data.currentProject?.children || [];
    const keys = new Set(children.filter((c) => speciesName(organismOf(c)) === name).map((c) => c.key));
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

/** A line for one fetch in the gauges at the MetaDAG window's foot (made with the first, gone with the last) */
function progressGauge(text, stop) {
    const box = RenderPanelManager.get('metadag')?._contentEl;
    if (!box) return { set() {}, remove() {} };
    let gauges = box.querySelector('.mc-geo-progress');
    if (!gauges) {
        gauges = document.createElement('div');
        gauges.className = 'mc-geo-progress';
        Object.assign(gauges.style, {
            position: 'absolute',
            bottom: '8px',
            left: '8px',
            right: '8px',
            display: 'flex',
            flexDirection: 'column',
            gap: '4px',
            zIndex: '100',
        });
        box.appendChild(gauges);
    }
    const line = document.createElement('div');
    Object.assign(line.style, {
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        background: 'rgba(0,0,0,0.75)',
        borderRadius: '4px',
        padding: '6px 10px',
        color: '#bbb',
        fontSize: '11px',
    });
    const label = document.createElement('span');
    label.style.flex = '1';
    label.textContent = `${text}…`;
    const button = document.createElement('button');
    button.textContent = 'Stop';
    button.addEventListener('click', (e) => {
        e.stopPropagation();
        stop.abort();
    });
    line.append(label, button);
    gauges.appendChild(line);
    return {
        set(done, total) {
            label.textContent = `${text}, ${done.toLocaleString()} / ${total.toLocaleString()} records read`;
        },
        remove() {
            line.remove();
            if (!gauges.children.length) gauges.remove();
        },
    };
}
