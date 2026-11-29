/**
 * ProjectManager.js - Core project state management singleton
 *
 * Manages project lifecycle: New, Load, Save
 * Handles multiple datasets with per-dataset history
 * Emits events for UI synchronization
 */

import { eventBus } from '../utils/EventBus.js';
import { Dataset, DataSpec } from './Dataset.js';
import { DatasetHistoryManager } from './DatasetHistoryManager.js';
import { createLogger } from '../utils/Logger.js';
import { serializeRecipes, classifyOrigin } from './RecipeSerializer.js';
import { packEntries, saveEntry, unpackEntries } from './DatasetEntries.js';
import { PRISM_VERSION, currentVersion } from '../app/version.js';
// ZipContainer (bare 'fflate') is imported on demand in save/load/merge:
// spin-off import maps do not map fflate, and they never save or open projects.

const log = createLogger('ProjectManager');

/**
 * Project Events
 */
export const ProjectEvents = {
    NEW_PROJECT: 'project:new',
    PROJECT_LOADED: 'project:loaded',
    DATASET_ADDED: 'project:dataset:added',
    DATASET_REMOVED: 'project:dataset:removed',
    ACTIVE_DATASET_CHANGED: 'project:activeDataset:changed',
    ACTIVE_GROUP_CHANGED: 'project:activeGroup:changed',
};

/**
 * Project file version & format
 */
const PROJECT_VERSION_V1 = '1.0.0';
const PROJECT_VERSION_V2 = '2.0.0';
// PRISM's version, MAJOR.MINOR: names its release (releases/<version>/, tools/make-release.mjs); a saved
// file records the whole version, MAJOR.MINOR.BUILD (src/app/version.js)
export { PRISM_VERSION };
const PROJECT_FORMAT_V1 = 'prism-project/v1';
const PROJECT_FORMAT_V2 = 'prism-project/v2';

// Keep backward compat aliases
const PROJECT_VERSION = PROJECT_VERSION_V1;
const PROJECT_FORMAT = PROJECT_FORMAT_V1;

/**
 * Files saved before datasets carried their group's icon and fold
 * (dataMetadata.groupIcon, groupFlatten): what the Outliner showed for their
 * group names then.
 */
const OLDER_GROUP_ICONS = Object.freeze({
    'CNES / NASA': 'satellite',
    'NASA GIBS (Global Imagery)': 'satellite',
    'CIESM C1': 'globe',
    'CIESM C2': 'globe',
    'CIESM HMS': 'bird',
    'IHO S-111': 'anchor',
    'IHO S-102': 'anchor',
    'IHO S-104': 'anchor',
    'CIESM Tropical Signals': 'palm',
    'CIESM Geosciences': 'globe',
    'Imported Shapefiles': 'globe',
    'Imported GeoPackages': 'globe',
    'CIESM Malo Rio': 'globe',
    'USGS Earthquake Hazards': 'globe',
    'Remote Streams': 'stream',
    'KEGG Metabolic Network': 'kegg',
    Metacube: 'metacube',
});
const OLDER_FOLDED_GROUPS = new Set(['IHO S-111', 'IHO S-102', 'IHO S-104']);

/** A project file's datasets and entries naming a group but no icon get the icon (and fold) it had then. */
function olderFileGroups(file) {
    const fill = (md) => {
        const icon = md?.group && !md.groupIcon && OLDER_GROUP_ICONS[md.group];
        if (!icon) return;
        md.groupIcon = icon;
        if (OLDER_FOLDED_GROUPS.has(md.group)) md.groupFlatten = true;
    };
    for (const dsData of file.datasets || []) fill(dsData.dataMetadata);
    for (const entry of file.entries || []) fill(entry.source?.dataMetadata);
}

/**
 * ProjectManager - Singleton managing project state
 */
class ProjectManager {
    constructor() {
        // Project metadata
        this.metadata = {
            name: 'Untitled Project',
            description: '',
            author: '',
            created: new Date().toISOString(),
            modified: new Date().toISOString(),
            thumbnail: null,
        };

        // Datasets (Map for O(1) lookup by ID)
        this.datasets = new Map();

        // Active dataset ID
        this.activeDatasetId = null;

        // Active group selection (mutually exclusive with activeDatasetId)
        this.activeGroupId = null;
        this.activeGroupChildren = [];

        // Project file path (null for unsaved projects)
        this.filePath = null;

        // Dirty flag (unsaved changes)
        this.isDirty = false;

        // The example the project is, when one was opened (Examples menu):
        // {file, data, baseline}; saving it again keeps it one (saveExample)
        this.example = null;

        // Global view settings (shared across datasets)
        this.view = {
            camera: {
                position: [2, 1.5, 2],
                target: [0, 0, 0],
                up: [0, 1, 0],
            },
            currentView: 'persp',
            isOrthographic: false,
            showCoastlines: true,
            showGrid: true,
        };

        // Callbacks for scene integration
        this._onClearScene = null;
        this._onLoadDataset = null;
        this._onSerializeView = null;
        this._onApplyView = null;

        // Extension hooks — external modules register (key, {serialize, deserialize})
        // pairs to contribute their own state to the project file (e.g., dock layout).
        this._extensions = new Map();
    }

    /**
     * Set callbacks for scene integration
     * @param {Object} callbacks - { onClearScene, onLoadDataset }
     */
    setCallbacks(callbacks) {
        this._onClearScene = callbacks.onClearScene;
        this._onLoadDataset = callbacks.onLoadDataset;
        if (callbacks.onSerializeView) this._onSerializeView = callbacks.onSerializeView;
        if (callbacks.onApplyView) this._onApplyView = callbacks.onApplyView;
    }

    /**
     * Create a new empty project
     * Clears all datasets and resets state
     */
    newProject() {
        log.info('Creating new project...');

        // Clear existing datasets
        this.datasets.forEach((dataset) => {
            dataset.dispose();
        });
        this.datasets.clear();

        // Reset state
        this.activeDatasetId = null;
        this.activeGroupId = null;
        this.activeGroupChildren = [];
        this.filePath = null;
        this.isDirty = false;
        this.example = null;

        // Reset metadata
        this.metadata = {
            name: 'Untitled Project',
            description: '',
            author: '',
            created: new Date().toISOString(),
            modified: new Date().toISOString(),
            thumbnail: null,
        };

        // Reset view
        this.view = {
            camera: {
                position: [2, 1.5, 2],
                target: [0, 0, 0],
                up: [0, 1, 0],
            },
            currentView: 'persp',
            isOrthographic: false,
            showCoastlines: true,
            showGrid: true,
        };

        // Clear scene via callback
        if (this._onClearScene) {
            this._onClearScene();
        }

        log.info('New project created');
        eventBus.emit(ProjectEvents.NEW_PROJECT);
    }

    /**
     * Add a dataset to the project
     * @param {Dataset|Object} datasetOrOptions - Dataset instance or options
     * @returns {Dataset} The added dataset
     */
    addDataset(datasetOrOptions) {
        const dataset = datasetOrOptions instanceof Dataset ? datasetOrOptions : new Dataset(datasetOrOptions);

        // Attach history manager if not present
        if (!dataset.historyManager) {
            dataset.historyManager = new DatasetHistoryManager(dataset.id);
        }

        // Restore serialized history if present
        if (dataset._serializedHistory) {
            dataset.historyManager.deserialize(dataset._serializedHistory);
            delete dataset._serializedHistory;
        }

        this.datasets.set(dataset.id, dataset);

        // If no active dataset, make this one active
        if (!this.activeDatasetId) {
            this.setActiveDataset(dataset.id);
        }

        this._markDirty();

        log.info(`Dataset added: ${dataset.name} (${dataset.id})`);
        eventBus.emit(ProjectEvents.DATASET_ADDED, { dataset });

        // Sync renderer visibility: if the dataset is visible, fire
        // VISIBILITY_CHANGED so the handler makes the renderer match.
        // This ensures any code path that adds a dataset (bundle loaders,
        // project load, merge) auto-syncs without scattered setVisible calls.
        if (dataset.visualization?.visible) {
            dataset.setVisible(true);
        }

        return dataset;
    }

    /**
     * Remove a dataset from the project
     * @param {string} datasetId - ID of the dataset to remove
     * @returns {boolean} Whether removal was successful
     */
    removeDataset(datasetId) {
        const dataset = this.datasets.get(datasetId);
        if (!dataset) {
            log.warn(`Dataset not found: ${datasetId}`);
            return false;
        }

        // Dispose resources
        dataset.dispose();
        this.datasets.delete(datasetId);

        // If removed dataset was active, select another
        if (this.activeDatasetId === datasetId) {
            const remaining = Array.from(this.datasets.keys());
            this.activeDatasetId = remaining.length > 0 ? remaining[0] : null;

            if (this.activeDatasetId) {
                eventBus.emit(ProjectEvents.ACTIVE_DATASET_CHANGED, {
                    datasetId: this.activeDatasetId,
                    previousDatasetId: datasetId,
                });
            }
        }

        this._markDirty();

        log.info(`Dataset removed: ${dataset.name}`);
        eventBus.emit(ProjectEvents.DATASET_REMOVED, { datasetId, dataset });

        return true;
    }

    /**
     * Get a dataset by ID
     * @param {string} datasetId - Dataset ID
     * @returns {Dataset|undefined}
     */
    getDataset(datasetId) {
        return this.datasets.get(datasetId);
    }

    /**
     * Get the currently active dataset
     * @returns {Dataset|null}
     */
    getActiveDataset() {
        return this.activeDatasetId ? this.datasets.get(this.activeDatasetId) : null;
    }

    /**
     * The selection's datasets still in the project: the active dataset, or the active group's children
     * @returns {Dataset[]}
     */
    getSelectedDatasets() {
        const ids = this.activeGroupId ? this.activeGroupChildren : [this.activeDatasetId];
        return ids.map((id) => this.datasets.get(id)).filter(Boolean);
    }

    /**
     * Set the active dataset
     * @param {string} datasetId - ID of the dataset to activate
     * @returns {boolean} Whether activation was successful
     */
    setActiveDataset(datasetId) {
        if (!this.datasets.has(datasetId)) {
            log.warn(`Cannot activate non-existent dataset: ${datasetId}`);
            return false;
        }

        const previousId = this.activeDatasetId;
        this.activeDatasetId = datasetId;

        // Clear group selection — dataset and group are mutually exclusive
        this.activeGroupId = null;
        this.activeGroupChildren = [];

        log.info(`Active dataset changed: ${datasetId}`);
        eventBus.emit(ProjectEvents.ACTIVE_DATASET_CHANGED, {
            datasetId,
            previousDatasetId: previousId,
        });

        return true;
    }

    /**
     * Set the active group (mutually exclusive with activeDatasetId)
     * @param {string} groupKey - Group identifier (e.g. "IHO S-111")
     * @param {string[]} childIds - Resolved dataset IDs in this group
     * @returns {boolean} Whether activation was successful
     */
    setActiveGroup(groupKey, childIds) {
        const previousGroupId = this.activeGroupId;
        const previousDatasetId = this.activeDatasetId;

        this.activeGroupId = groupKey;
        this.activeGroupChildren = childIds || [];
        this.activeDatasetId = null;

        log.info(`Active group changed: ${groupKey} (${this.activeGroupChildren.length} children)`);
        eventBus.emit(ProjectEvents.ACTIVE_GROUP_CHANGED, {
            groupKey,
            childIds: this.activeGroupChildren,
            previousGroupId,
            previousDatasetId,
        });

        return true;
    }

    /**
     * Get all datasets as an array
     * @returns {Dataset[]}
     */
    getAllDatasets() {
        return Array.from(this.datasets.values());
    }

    /**
     * Get dataset count
     * @returns {number}
     */
    getDatasetCount() {
        return this.datasets.size;
    }

    /**
     * Save project as a .prism v2 ZIP file (triggers download).
     * @param {string} fileName - File name (without extension)
     * @param {Object} [options]
     * @param {boolean} [options.portable=false] - Portable embeds remote
     *   data binary in assets/; Lightweight stores queries only.
     * @returns {Promise<void>}
     */
    async saveProject(fileName = null, options = {}) {
        const { createZip } = await import('./ZipContainer.js');
        const saveName = fileName || this.metadata.name || 'project';
        this.metadata.modified = new Date().toISOString();

        // Build recipes + collect binary assets
        const { recipes, assetEntries } = serializeRecipes(this, {
            portable: options.portable === true,
        });
        // Datasets whose type saves itself (DatasetEntries.js), embedded data as files.
        const portable = options.portable === true;
        const { entries, files: entryFiles } = packEntries(
            this.getAllDatasets()
                .map((ds) => saveEntry(ds, { portable }))
                .filter(Boolean)
        );

        // Capture live camera/projection state
        const liveView = typeof this._onSerializeView === 'function' ? this._onSerializeView() : null;
        const viewToSave = liveView ? { ...this.view, ...liveView } : { ...this.view };

        // Collect extension state
        const extensions = {};
        for (const [key, ext] of this._extensions) {
            if (typeof ext.serialize === 'function') {
                try {
                    const value = ext.serialize();
                    if (value !== undefined) extensions[key] = value;
                } catch (e) {
                    log.warn(`Extension ${key} serialize failed:`, e.message);
                }
            }
        }

        // Build manifest
        const manifest = {
            format: PROJECT_FORMAT_V2,
            version: PROJECT_VERSION_V2,
            prismVersion: currentVersion().version,
            metadata: { ...this.metadata },
            recipes,
            entries,
            datasets: this.getAllDatasets().map((ds) => ds.serialize()),
            view: viewToSave,
            activeDatasetId: this.activeDatasetId,
        };
        if (Object.keys(extensions).length > 0) manifest.extensions = extensions;

        // Build ZIP with assets
        const assetMap = { ...entryFiles };
        for (const { key, data } of assetEntries) {
            assetMap[key] = data;
        }
        const zipBytes = createZip(manifest, assetMap);

        const safeName = saveName.endsWith('.prism') ? saveName : `${saveName}.prism`;
        const blob = new Blob([zipBytes], { type: 'application/zip' });
        const written = await this._writeFile(safeName, blob, 'PRISM Project');
        if (!written) return;
        this.filePath = written;
        this.isDirty = false;
        log.info(`Project saved (v2 ZIP): ${written} (${(zipBytes.length / 1024).toFixed(1)} KB)`);
    }

    /**
     * Save the example the project is (this.example) again, still an
     * example (ExampleFile.js): its own file as read, with the view, the
     * selection and the settings changed since it opened. Written again
     * later, the settings saved now stay.
     * @param {string} [fileName] - Default: the example's file name
     * @param {{view?: Object, select?: string}} [shown] - The view (default:
     *   the live one) and the selected dataset's bundled key
     * @returns {Promise<boolean>} Whether it was written
     */
    async saveExample(fileName = null, { view = null, select = null } = {}) {
        if (!this.example) throw new Error('The project is not an example');
        const { exampleFile, exampleStates, formatJson } = await import('./ExampleFile.js');
        const live = view ?? (typeof this._onSerializeView === 'function' ? this._onSerializeView() : null);
        const now = exampleStates(this);
        const data = exampleFile(this.example, now, { view: live, select });
        const name = fileName || this.example.file;
        const safeName = name.endsWith('.prism') ? name : `${name}.prism`;
        const text = formatJson(data);
        const written = await this._writeFile(
            safeName,
            new Blob([text], { type: 'application/json' }),
            'PRISM Example'
        );
        if (!written) return false;
        // Saved again later: these settings stay, what changes after them is added
        this.example = { ...this.example, data, baseline: now };
        this.isDirty = false;
        log.info(`Example saved: ${written} (${(text.length / 1024).toFixed(1)} KB)`);
        return true;
    }

    /**
     * Write a file where the user says: the system's Save As window
     * (File System Access, Chrome and Edge), else a download.
     * @returns {Promise<string|null>} The name written, null when cancelled
     */
    async _writeFile(safeName, blob, description) {
        if (window.showSaveFilePicker) {
            try {
                const handle = await window.showSaveFilePicker({
                    suggestedName: safeName,
                    types: [{ description, accept: { 'application/octet-stream': ['.prism'] } }],
                });
                const writable = await handle.createWritable();
                await writable.write(blob);
                await writable.close();
                return handle.name;
            } catch (e) {
                if (e.name === 'AbortError') return null; // user cancelled picker
                log.warn('showSaveFilePicker failed, falling back to download:', e.message);
            }
        }

        // Fallback: anchor download (Firefox, older browsers)
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = safeName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        return safeName;
    }

    /**
     * Load project from a file. Detects format automatically:
     *   - ZIP (PK magic) → prism-project/v2 with manifest.json + assets
     *   - JSON text       → prism-project/v1 or prism-example/v1
     * @param {File} file
     * @returns {Promise<{recipes?: Array, assets?: Object}>} Parsed data
     */
    async loadProject(file) {
        log.info(`Loading project: ${file.name}`);

        const { isZipFile } = await import('./ZipContainer.js');
        const arrayBuffer = await file.arrayBuffer();
        const bytes = new Uint8Array(arrayBuffer);

        if (isZipFile(bytes)) {
            return this._loadProjectV2(file.name, bytes);
        }
        return this._loadProjectV1(file.name, arrayBuffer);
    }

    /**
     * Load a v2 ZIP project file.
     * @private
     */
    async _loadProjectV2(fileName, zipBytes) {
        const { readZip, bytesToFloat32 } = await import('./ZipContainer.js');
        const { manifest, assets } = readZip(zipBytes);

        const fmt = manifest.format;
        if (fmt && fmt !== PROJECT_FORMAT_V2 && fmt !== PROJECT_FORMAT_V1 && fmt !== 'prism-example/v1') {
            throw new Error(`Unsupported project format: ${fmt}`);
        }
        olderFileGroups(manifest);

        // Restore embedded binary assets into the manifest's recipe steps
        // so downstream hydration can pick them up.
        if (manifest.recipes && assets) {
            for (const step of manifest.recipes) {
                // GeoJSON assets are raw UTF-8 text (not Float32)
                if (step.step === 'file.geojson') {
                    if (step.assetKey && assets[step.assetKey]) {
                        step._assetData = assets[step.assetKey]; // Uint8Array
                    }
                }
                if (step.step === 'remote.restore' || step.step === 'import.restore') {
                    if (step.assetKey && assets[step.assetKey]) {
                        step._assetData = bytesToFloat32(assets[step.assetKey]);
                    }
                    if (step.assetFrames) {
                        step._assetFrameData = step.assetFrames.map((af) => ({
                            data: assets[af.key] ? bytesToFloat32(assets[af.key]) : null,
                            timeMs: af.timeMs,
                        }));
                    }
                }
            }
        }

        this.newProject();

        // Entries are restored by the host after the recipes run.
        manifest.entries = Array.isArray(manifest.entries) ? unpackEntries(manifest.entries, assets) : [];

        // For v2 files with recipes: pre-deserialize only non-bundle
        // datasets (remote + import) so restore steps can find them.
        // Bundle datasets are fully recreated by bundle.* recipe steps;
        // deserializing them too would create duplicates because bundle
        // loaders use guard flags (not dataset-ID dedup).
        if (manifest.datasets?.length > 0) {
            const hasRecipes = Array.isArray(manifest.recipes) && manifest.recipes.length > 0;
            if (hasRecipes) {
                const nonBundle = manifest.datasets.filter((dsData) => {
                    const tmp = Dataset.deserialize(dsData);
                    return classifyOrigin(tmp) !== 'bundle';
                });
                const rest = this._takeEntries(nonBundle, manifest.entries, recipeRestored(manifest.recipes));
                if (rest.length > 0) {
                    await this.deserialize({ ...manifest, datasets: rest });
                }
            } else {
                // No recipes — v1-style: deserialize everything
                await this.deserialize({
                    ...manifest,
                    datasets: this._takeEntries(manifest.datasets, manifest.entries),
                });
            }
        }

        this.filePath = fileName;
        this.isDirty = false;
        if (manifest.metadata?.name) this.metadata.name = manifest.metadata.name;
        if (manifest.metadata) {
            this.metadata = { ...this.metadata, ...manifest.metadata };
        }

        // Store view/extensions for post-recipe application
        manifest._pendingView = manifest.view;
        manifest._pendingExtensions = manifest.extensions;

        log.info(`Project loaded (v2 ZIP): ${fileName}`);
        eventBus.emit(ProjectEvents.PROJECT_LOADED, {
            filePath: fileName,
            project: this,
        });

        return manifest;
    }

    /**
     * Load a v1 JSON project file (backward compat).
     * @private
     */
    async _loadProjectV1(fileName, arrayBuffer) {
        const text = new TextDecoder().decode(arrayBuffer);
        const data = JSON.parse(text);

        const fmt = data.format;
        if (fmt && fmt !== PROJECT_FORMAT_V1 && fmt !== 'prism-example/v1') {
            throw new Error(`Unsupported project format: ${fmt}`);
        }
        if (!Array.isArray(data.datasets)) {
            throw new Error('Invalid project file: missing datasets array');
        }
        olderFileGroups(data);

        this.newProject();
        data.entries = [];
        await this.deserialize({ ...data, datasets: this._takeEntries(data.datasets, data.entries) });

        this.filePath = fileName;
        this.isDirty = false;
        if (data.metadata?.name) this.metadata.name = data.metadata.name;

        log.info(`Project loaded (v1 JSON): ${fileName}`);
        eventBus.emit(ProjectEvents.PROJECT_LOADED, {
            filePath: fileName,
            project: this,
        });

        return data;
    }

    /**
     * Merge datasets from a project file into the current project.
     * Additive — does NOT clear the scene or reset metadata.
     * @param {File} file - The .prism file to merge from
     * @returns {Promise<{merged: number, entries: Object[]}>} Count of merged
     *   datasets; entries for the host to restore (DatasetEntries.js)
     */
    async mergeProject(file) {
        log.info(`Merging project: ${file.name}`);

        const { isZipFile, readZip } = await import('./ZipContainer.js');
        const arrayBuffer = await file.arrayBuffer();
        const bytes = new Uint8Array(arrayBuffer);

        let data;
        let files = {};
        if (isZipFile(bytes)) {
            const { manifest, assets } = readZip(bytes);
            data = manifest;
            files = assets;
        } else {
            data = JSON.parse(new TextDecoder().decode(arrayBuffer));
        }

        if (data.format === 'prism-example/v1') {
            throw new Error('This is an example file, not a project file. Use the Examples menu to load examples.');
        }
        if (data.format && data.format !== PROJECT_FORMAT_V1 && data.format !== PROJECT_FORMAT_V2) {
            throw new Error(`Unsupported project format: ${data.format}`);
        }
        if (!data.datasets || !Array.isArray(data.datasets)) {
            throw new Error('Invalid project file: missing datasets array');
        }
        olderFileGroups(data);

        const entries = unpackEntries(data.entries || [], files);
        let merged = 0;
        for (const dsData of this._takeEntries(data.datasets, entries)) {
            if (this.datasets.has(dsData.id)) {
                log.info(`Skipping duplicate dataset: ${dsData.name || dsData.id}`);
                continue;
            }
            const dataset = Dataset.deserialize(dsData);
            this.addDataset(dataset);

            if (this._onLoadDataset) {
                try {
                    await this._onLoadDataset(dataset);
                } catch (error) {
                    log.error(`Failed to hydrate merged dataset: ${dataset.name}`, error);
                }
            }
            merged++;
        }

        this._markDirty();
        log.info(`Merged ${merged} dataset(s) from ${file.name}`);
        return { merged, entries: entries.filter((e) => !this.datasets.has(e.id)) };
    }

    /**
     * Datasets whose type saves itself join `entries` (older files keep them
     * only as serialized datasets); returns the others.
     * @private
     * @param {Object[]} datasets - Serialized datasets
     * @param {Object[]} entries - Entries already in the file; extended in place
     * @param {Set<string>} [keep] - Ids/names that stay datasets (an older
     *   file's recipe restores them with their data)
     * @returns {Object[]}
     */
    _takeEntries(datasets, entries, keep = new Set()) {
        const have = new Set(entries.map((e) => e.id));
        return datasets.filter((dsData) => {
            if (have.has(dsData.id)) return false;
            if (keep.has(dsData.id) || keep.has(dsData.name)) return true;
            const entry = saveEntry(Dataset.deserialize(dsData));
            if (entry) entries.push(entry);
            return !entry;
        });
    }

    /**
     * Register a serialization extension. Its `serialize()` output lands
     * under `data.extensions[key]` in the project file, and `deserialize(value)`
     * receives the stored value on load.
     * @param {string} key
     * @param {{serialize?: () => any, deserialize?: (value: any) => void}} extension
     */
    registerExtension(key, extension) {
        this._extensions.set(key, extension);
    }

    /**
     * Serialize project to JSON-compatible object
     * @param {Object} [options]
     * @param {boolean} [options.embedRemoteData=false]
     * @returns {Object}
     */
    serialize(options = {}) {
        const extensions = {};
        for (const [key, ext] of this._extensions) {
            if (typeof ext.serialize === 'function') {
                try {
                    const value = ext.serialize();
                    if (value !== undefined) extensions[key] = value;
                } catch (e) {
                    log.warn(`Extension ${key} serialize failed:`, e.message);
                }
            }
        }
        // Capture live camera/projection state if callback is wired
        const liveView = typeof this._onSerializeView === 'function' ? this._onSerializeView() : null;
        const viewToSave = liveView ? { ...this.view, ...liveView } : { ...this.view };

        const data = {
            format: PROJECT_FORMAT,
            version: PROJECT_VERSION,
            prismVersion: currentVersion().version,
            metadata: { ...this.metadata },
            datasets: this.getAllDatasets().map((ds) => ds.serialize(options)),
            view: viewToSave,
            activeDatasetId: this.activeDatasetId,
        };
        if (Object.keys(extensions).length > 0) data.extensions = extensions;
        return data;
    }

    /**
     * Deserialize project from JSON object
     * @param {Object} data - Project data
     */
    async deserialize(data) {
        // Restore metadata
        this.metadata = {
            name: 'Untitled Project',
            description: '',
            author: '',
            created: new Date().toISOString(),
            modified: new Date().toISOString(),
            thumbnail: null,
            ...data.metadata,
        };

        // Restore datasets
        if (data.datasets && Array.isArray(data.datasets)) {
            for (const dsData of data.datasets) {
                const dataset = Dataset.deserialize(dsData);

                // The host prepares the dataset BEFORE addDataset so the
                // VISIBILITY_CHANGED handler can find its renderer.
                if (this._onLoadDataset) {
                    try {
                        await this._onLoadDataset(dataset);
                    } catch (error) {
                        log.error(`Failed to load dataset data: ${dataset.name}`, error);
                    }
                }

                this.addDataset(dataset);
            }
        }

        // Restore view
        if (data.view) {
            this.view = { ...this.view, ...data.view };
        }

        // Restore active dataset
        if (data.activeDatasetId && this.datasets.has(data.activeDatasetId)) {
            this.setActiveDataset(data.activeDatasetId);
        } else if (this.datasets.size > 0) {
            // Default to first dataset
            this.setActiveDataset(Array.from(this.datasets.keys())[0]);
        }

        // Apply extension-contributed state (dock layout, etc.)
        if (data.extensions && typeof data.extensions === 'object') {
            for (const [key, ext] of this._extensions) {
                if (typeof ext.deserialize === 'function' && data.extensions[key] !== undefined) {
                    try {
                        ext.deserialize(data.extensions[key]);
                    } catch (e) {
                        log.warn(`Extension ${key} deserialize failed:`, e.message);
                    }
                }
            }
        }

        // Apply camera / projection after datasets are loaded
        if (data.view && typeof this._onApplyView === 'function') {
            try {
                this._onApplyView(data.view);
            } catch (e) {
                log.warn('View restore failed:', e.message);
            }
        }

        log.info('Project deserialized:', this.metadata.name);
    }

    /**
     * Set project name
     * @param {string} name - New project name
     */
    setProjectName(name) {
        this.metadata.name = name;
        this._markDirty();
    }

    /**
     * Get project name
     * @returns {string}
     */
    getProjectName() {
        return this.metadata.name;
    }

    /**
     * Check if project has unsaved changes
     * @returns {boolean}
     */
    hasUnsavedChanges() {
        return this.isDirty;
    }

    /**
     * Update view settings
     * @param {Object} viewSettings - View settings to update
     */
    updateView(viewSettings) {
        Object.assign(this.view, viewSettings);
        this._markDirty();
    }

    /**
     * Get the active dataset's history manager
     * @returns {DatasetHistoryManager|null}
     */
    getActiveHistoryManager() {
        const dataset = this.getActiveDataset();
        return dataset ? dataset.historyManager : null;
    }

    /**
     * Undo on the active dataset
     */
    undo() {
        const historyManager = this.getActiveHistoryManager();
        if (historyManager) {
            historyManager.undo();
        }
    }

    /**
     * Redo on the active dataset
     */
    redo() {
        const historyManager = this.getActiveHistoryManager();
        if (historyManager) {
            historyManager.redo();
        }
    }

    /**
     * Mark project as modified
     * @private
     */
    _markDirty() {
        if (!this.isDirty) {
            this.isDirty = true;
        }
    }
}

// Singleton instance
/**
 * Datasets an older file's recipe steps restore with their data (local
 * GeoJSON, embedded imports or streams): their ids and names.
 * @param {Object[]} [recipes]
 * @returns {Set<string>}
 */
function recipeRestored(recipes) {
    const keep = new Set();
    for (const step of recipes || []) {
        const withData =
            step.step === 'file.geojson' ||
            step.step === 'import.restore' ||
            (step.step === 'remote.restore' && (step.assetKey || step.assetFrames));
        if (!withData) continue;
        if (step.datasetId) keep.add(step.datasetId);
        if (step.name) keep.add(step.name);
    }
    return keep;
}

export const projectManager = new ProjectManager();

// Re-export DataSpec for convenience
export { DataSpec } from './Dataset.js';

// Export format constants for external validation
export { PROJECT_FORMAT, PROJECT_FORMAT_V2 };
