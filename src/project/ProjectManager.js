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
const PROJECT_VERSION = '1.0.0';
const PRISM_VERSION = '1.0.0';
const PROJECT_FORMAT = 'prism-project/v1';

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

        // Well-known dataset IDs (set once during init, cleared on newProject)
        this.volumeDatasetId = null;
        this.coastlineDatasetId = null;
        this.gebcoDatasetId = null;
        this.vggDatasetId = null;
        this.trackingDatasetId = null;

        // Project file path (null for unsaved projects)
        this.filePath = null;

        // Dirty flag (unsaved changes)
        this.isDirty = false;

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
        this.volumeDatasetId = null;
        this.coastlineDatasetId = null;
        this.gebcoDatasetId = null;
        this.vggDatasetId = null;
        this.trackingDatasetId = null;
        this.filePath = null;
        this.isDirty = false;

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
     * Save project to a file (triggers download in browser).
     * @param {string} fileName - File name (without extension)
     * @param {Object} [options]
     * @param {boolean} [options.embedRemoteData=false] - If true, base64-encode
     *   binary payloads from remote-origin datasets into the file so they can
     *   be restored without re-streaming. When false (default), only the
     *   `remoteQuery` is saved and data must be re-streamed on open.
     * @returns {Promise<void>}
     */
    async saveProject(fileName = null, options = {}) {
        const saveName = fileName || this.metadata.name || 'project';

        // Update modification time
        this.metadata.modified = new Date().toISOString();

        // Serialize project (pass embed flag down to Dataset.serialize)
        const projectData = this.serialize(options);
        const json = JSON.stringify(projectData, null, 2);

        // Trigger download
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = saveName.endsWith('.prism') ? saveName : `${saveName}.prism`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);

        this.filePath = a.download;
        this.isDirty = false;

        log.info(`Project saved: ${a.download}`);
    }

    /**
     * Load project from a file. Accepts both `prism-project/v1` and
     * legacy `prism-example/v1` files (unified format since S9).
     * @param {File|{name: string, text: () => Promise<string>}} file
     * @returns {Promise<{recipes?: Array}>} Parsed data (caller can run recipes)
     */
    async loadProject(file) {
        log.info(`Loading project: ${file.name}`);

        return new Promise((resolve, reject) => {
            const reader = new FileReader();

            reader.onload = async (e) => {
                try {
                    const data = JSON.parse(e.target.result);

                    // Accept prism-project/v1, prism-example/v1, or legacy
                    // (no format field) files that have a datasets array.
                    const fmt = data.format;
                    if (fmt && fmt !== PROJECT_FORMAT && fmt !== 'prism-example/v1') {
                        throw new Error(`Unsupported project format: ${fmt}`);
                    }
                    if (!Array.isArray(data.datasets)) {
                        throw new Error('Invalid project file: missing datasets array');
                    }

                    // Clear current project
                    this.newProject();

                    // Deserialize datasets, view, extensions
                    await this.deserialize(data);

                    this.filePath = file.name;
                    this.isDirty = false;

                    if (data.metadata?.name) {
                        this.metadata.name = data.metadata.name;
                    }

                    log.info(`Project loaded: ${file.name}`);
                    eventBus.emit(ProjectEvents.PROJECT_LOADED, {
                        filePath: file.name,
                        project: this,
                    });

                    // Return parsed data so caller can run recipes if present
                    resolve(data);
                } catch (error) {
                    log.error('Failed to load project:', error);
                    reject(error);
                }
            };

            reader.onerror = () => {
                log.error('File read error:', reader.error);
                reject(reader.error);
            };

            reader.readAsText(file);
        });
    }

    /**
     * Merge datasets from a project file into the current project.
     * Additive — does NOT clear the scene or reset metadata.
     * @param {File} file - The .prism file to merge from
     * @returns {Promise<{merged: number}>} Count of merged datasets
     */
    async mergeProject(file) {
        log.info(`Merging project: ${file.name}`);

        return new Promise((resolve, reject) => {
            const reader = new FileReader();

            reader.onload = async (e) => {
                try {
                    const data = JSON.parse(e.target.result);

                    // Reject example files
                    if (data.format === 'prism-example/v1') {
                        throw new Error(
                            'This is an example file, not a project file. ' + 'Use the Examples menu to load examples.'
                        );
                    }

                    // Validate
                    if (data.format && data.format !== PROJECT_FORMAT) {
                        throw new Error(`Unsupported project format: ${data.format}`);
                    }
                    if (!data.datasets || !Array.isArray(data.datasets)) {
                        throw new Error('Invalid project file: missing datasets array');
                    }

                    let merged = 0;
                    for (const dsData of data.datasets) {
                        // Skip datasets whose ID already exists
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
                    resolve({ merged });
                } catch (error) {
                    log.error('Failed to merge project:', error);
                    reject(error);
                }
            };

            reader.onerror = () => {
                log.error('File read error:', reader.error);
                reject(reader.error);
            };

            reader.readAsText(file);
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
            prismVersion: PRISM_VERSION,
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

                // Wire well-known IDs BEFORE addDataset so the
                // VISIBILITY_CHANGED handler can find the renderer.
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
export const projectManager = new ProjectManager();

// Re-export DataSpec for convenience
export { DataSpec } from './Dataset.js';

// Export format constant for external validation
export { PROJECT_FORMAT };
