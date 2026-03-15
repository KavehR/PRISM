/**
 * ERDDAPConnectorPanel.js - Dockable ERDDAP server browser panel
 *
 * Allows connecting to ERDDAP servers, browsing datasets,
 * inspecting variables, and importing datasets into PRISM.
 *
 * @license MIT
 */

import { eventBus } from '../../utils/EventBus.js';
import { createLogger } from '../../utils/Logger.js';
import { ERDDAPLoader, ERDDAP_PRESETS } from '../../data/loaders/ERDDAPLoader.js';
import { Dataset, DataSpec } from '../../project/Dataset.js';

const log = createLogger('ERDDAPConnectorPanel');

export const ERDDAPConnectorEvents = {
    DATASET_IMPORTED: 'erddap:dataset:imported'
};

export class ERDDAPConnectorPanel {
    /**
     * @param {HTMLElement} container - DOM container to append to
     * @param {Object} [options]
     * @param {Function} [options.onImport] - Callback(dataset) when a dataset is imported
     */
    constructor(container, options = {}) {
        this.container = container;
        this.onImport = options.onImport || null;
        this.visible = false;

        // Dockable panel interface
        this.panelId = 'erddap-connector';
        this.dockWidth = 350;
        this.dockHeight = 400;
        this.minWidth = 280;
        this.minHeight = 200;

        // State
        this.loader = new ERDDAPLoader();
        this.catalogDatasets = [];
        this.selectedDataset = null;
        this.datasetInfo = null;

        this._createPanel();
        this._injectStyles();

        // Expose interface
        this.panelElement = this.panel;

        log.info('ERDDAPConnectorPanel created');
    }

    /**
     * Create panel DOM
     * @private
     */
    _createPanel() {
        this.panel = document.createElement('div');
        this.panel.className = 'erddap-connector-panel';
        this.panel.id = 'erddap-connector-panel';
        this.panel.style.cssText = `
            position: fixed;
            top: 100px;
            left: 100px;
            width: ${this.dockWidth}px;
            height: 500px;
            background: rgba(20, 20, 35, 0.95);
            border: 1px solid #333355;
            border-radius: 4px;
            display: none;
            flex-direction: column;
            font-family: 'Play', sans-serif;
            font-size: 12px;
            color: #e0e0e0;
            z-index: 1100;
            backdrop-filter: blur(10px);
            box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4);
            overflow: hidden;
        `;

        // Header
        this.headerElement = document.createElement('div');
        this.headerElement.className = 'erddap-panel-header';
        this.headerElement.style.cssText = `
            display: flex;
            justify-content: space-between;
            align-items: center;
            padding: 12px 15px;
            background: rgba(30, 30, 50, 0.8);
            border-bottom: 1px solid #333355;
            font-size: 14px;
            font-weight: normal;
            color: #4fc3f7;
            letter-spacing: 1px;
            line-height: 1;
            cursor: move;
            user-select: none;
            flex-shrink: 0;
        `;
        this.headerElement.innerHTML = `<span>ERDDAP Connector</span>`;
        this.panel.appendChild(this.headerElement);

        // Content area
        const content = document.createElement('div');
        content.style.cssText = `flex: 1; overflow-y: auto; padding: 10px;`;
        this.panel.appendChild(content);

        // Server URL section
        const serverSection = document.createElement('div');
        serverSection.style.cssText = 'margin-bottom: 12px;';
        serverSection.innerHTML = `
            <label style="color: #aaaaff; font-size: 10px; text-transform: uppercase; letter-spacing: 1px;">Server</label>
        `;

        // Preset dropdown
        const presetSelect = document.createElement('select');
        presetSelect.className = 'prism-dropdown';
        presetSelect.style.cssText = 'width: 100%; margin: 4px 0;';
        presetSelect.innerHTML = `<option value="">Custom URL...</option>` +
            ERDDAP_PRESETS.map(p => `<option value="${p.url}">${p.name}</option>`).join('');
        presetSelect.addEventListener('change', () => {
            if (presetSelect.value) {
                this._urlInput.value = presetSelect.value;
            }
        });
        serverSection.appendChild(presetSelect);

        // URL input
        this._urlInput = document.createElement('input');
        this._urlInput.type = 'text';
        this._urlInput.placeholder = 'https://server.example.org/erddap';
        this._urlInput.style.cssText = `
            width: 100%; box-sizing: border-box; margin: 4px 0; padding: 6px 8px;
            background: #252540; border: 1px solid #333355; border-radius: 3px;
            color: #e0e0e0; font-family: monospace; font-size: 11px;
        `;
        this._urlInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') this._connect();
        });
        serverSection.appendChild(this._urlInput);

        // Connect button
        const connectBtn = document.createElement('button');
        connectBtn.className = 'prism-button primary';
        connectBtn.textContent = 'Connect';
        connectBtn.style.cssText = 'width: 100%; margin-top: 4px;';
        connectBtn.addEventListener('click', () => this._connect());
        serverSection.appendChild(connectBtn);
        this._connectBtn = connectBtn;

        content.appendChild(serverSection);

        // Status
        this._statusEl = document.createElement('div');
        this._statusEl.style.cssText = 'padding: 4px 0; font-size: 10px; color: #888;';
        content.appendChild(this._statusEl);

        // Dataset list
        this._datasetListEl = document.createElement('div');
        this._datasetListEl.style.cssText = 'margin: 8px 0; max-height: 200px; overflow-y: auto; border: 1px solid #252540; border-radius: 3px;';
        content.appendChild(this._datasetListEl);

        // Variable inspector
        this._varInspector = document.createElement('div');
        this._varInspector.style.cssText = 'margin: 8px 0; display: none;';
        content.appendChild(this._varInspector);

        // Import button
        this._importBtn = document.createElement('button');
        this._importBtn.className = 'prism-button primary';
        this._importBtn.textContent = 'Import Dataset';
        this._importBtn.style.cssText = 'width: 100%; display: none;';
        this._importBtn.addEventListener('click', () => this._importDataset());
        content.appendChild(this._importBtn);

        this.container.appendChild(this.panel);
    }

    /**
     * Connect to ERDDAP server and fetch catalog.
     * @private
     */
    async _connect() {
        const url = this._urlInput.value.trim();
        if (!url) {
            this._setStatus('Please enter a server URL', 'error');
            return;
        }

        this._connectBtn.disabled = true;
        this._connectBtn.textContent = 'Connecting...';
        this._setStatus('Connecting to server...', 'info');
        this._datasetListEl.innerHTML = '';
        this._varInspector.style.display = 'none';
        this._importBtn.style.display = 'none';

        try {
            this.catalogDatasets = await this.loader.fetchCatalog(url);
            this._setStatus(`Found ${this.catalogDatasets.length} datasets`, 'success');
            this._renderDatasetList();
        } catch (err) {
            this._setStatus(`Connection failed: ${err.message}`, 'error');
            log.error('ERDDAP connection failed:', err);
        } finally {
            this._connectBtn.disabled = false;
            this._connectBtn.textContent = 'Connect';
        }
    }

    /**
     * Render the dataset list.
     * @private
     */
    _renderDatasetList() {
        this._datasetListEl.innerHTML = '';

        if (this.catalogDatasets.length === 0) {
            this._datasetListEl.innerHTML = '<div style="padding: 8px; color: #666;">No datasets found</div>';
            return;
        }

        // Search filter
        const searchInput = document.createElement('input');
        searchInput.type = 'text';
        searchInput.placeholder = 'Filter datasets...';
        searchInput.style.cssText = `
            width: 100%; box-sizing: border-box; padding: 5px 8px;
            background: #1a1a30; border: none; border-bottom: 1px solid #333355;
            color: #e0e0e0; font-size: 11px; outline: none;
        `;
        this._datasetListEl.appendChild(searchInput);

        const listContainer = document.createElement('div');
        this._datasetListEl.appendChild(listContainer);

        const renderFiltered = (filter) => {
            listContainer.innerHTML = '';
            const lowerFilter = (filter || '').toLowerCase();
            const filtered = lowerFilter
                ? this.catalogDatasets.filter(d =>
                    d.id.toLowerCase().includes(lowerFilter) ||
                    d.title.toLowerCase().includes(lowerFilter))
                : this.catalogDatasets;

            // Limit display to 100 for performance
            const shown = filtered.slice(0, 100);
            for (const ds of shown) {
                const item = document.createElement('div');
                item.style.cssText = `
                    padding: 6px 8px; cursor: pointer; border-bottom: 1px solid rgba(50,50,70,0.3);
                    transition: background 0.1s;
                `;
                item.innerHTML = `
                    <div style="font-size: 11px; color: #e0e0e0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${ds.title}</div>
                    <div style="font-size: 9px; color: #666; font-family: monospace;">${ds.id}</div>
                `;
                item.addEventListener('mouseenter', () => item.style.background = 'rgba(79,195,247,0.1)');
                item.addEventListener('mouseleave', () => {
                    if (this.selectedDataset?.id !== ds.id) item.style.background = '';
                });
                item.addEventListener('click', () => {
                    // Deselect previous
                    listContainer.querySelectorAll('div[data-selected]').forEach(el => {
                        el.style.background = '';
                        el.removeAttribute('data-selected');
                    });
                    item.style.background = 'rgba(79,195,247,0.2)';
                    item.setAttribute('data-selected', '1');
                    this._selectDataset(ds);
                });
                listContainer.appendChild(item);
            }

            if (filtered.length > 100) {
                const more = document.createElement('div');
                more.style.cssText = 'padding: 6px 8px; color: #666; font-size: 10px; text-align: center;';
                more.textContent = `... and ${filtered.length - 100} more (refine your search)`;
                listContainer.appendChild(more);
            }
        };

        searchInput.addEventListener('input', () => renderFiltered(searchInput.value));
        renderFiltered('');
    }

    /**
     * Select a dataset and fetch its info.
     * @private
     */
    async _selectDataset(ds) {
        this.selectedDataset = ds;
        this._setStatus(`Loading info for ${ds.id}...`, 'info');
        this._varInspector.style.display = 'none';
        this._importBtn.style.display = 'none';

        try {
            const url = this._urlInput.value.trim();
            this.datasetInfo = await this.loader.fetchDatasetInfo(url, ds.id);
            if (this.datasetInfo) {
                this._renderVariableInspector();
                this._setStatus(`${ds.id}: ${this.datasetInfo.variables.length} variables`, 'success');
            }
        } catch (err) {
            this._setStatus(`Failed to load info: ${err.message}`, 'error');
        }
    }

    /**
     * Render the variable inspector with checkboxes.
     * @private
     */
    _renderVariableInspector() {
        this._varInspector.innerHTML = '';
        this._varInspector.style.display = 'block';

        const title = document.createElement('div');
        title.style.cssText = 'color: #aaaaff; font-size: 10px; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 6px;';
        title.textContent = 'Variables';
        this._varInspector.appendChild(title);

        this._selectedVars = new Set();

        for (const v of this.datasetInfo.variables) {
            const row = document.createElement('label');
            row.style.cssText = 'display: flex; align-items: center; padding: 3px 0; cursor: pointer; gap: 6px;';

            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.style.cssText = 'accent-color: #4af; flex-shrink: 0;';
            cb.addEventListener('change', () => {
                if (cb.checked) {
                    this._selectedVars.add(v.name);
                } else {
                    this._selectedVars.delete(v.name);
                }
                this._importBtn.style.display = this._selectedVars.size > 0 ? 'block' : 'none';
            });

            const info = document.createElement('div');
            info.style.cssText = 'flex: 1; min-width: 0;';
            const displayName = v.longName || v.name;
            const unitStr = v.units ? ` (${v.units})` : '';
            const rangeStr = v.range ? ` [${v.range[0]} .. ${v.range[1]}]` : '';
            info.innerHTML = `
                <div style="font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${displayName}${unitStr}</div>
                <div style="font-size: 9px; color: #666; font-family: monospace;">${v.name}${rangeStr}</div>
            `;

            row.appendChild(cb);
            row.appendChild(info);
            this._varInspector.appendChild(row);
        }

        // Show import button if any var is checkable
        this._importBtn.style.display = 'none';
    }

    /**
     * Import the selected dataset into PRISM.
     * @private
     */
    _importDataset() {
        if (!this.selectedDataset || !this.datasetInfo) return;

        const serverUrl = this._urlInput.value.trim();

        // Filter to selected variables
        const selectedVarNames = this._selectedVars;
        const filteredInfo = {
            ...this.datasetInfo,
            variables: this.datasetInfo.variables.filter(v => selectedVarNames.has(v.name))
        };

        // Infer control schema from metadata
        const schema = Dataset.inferControlSchema(filteredInfo);

        // Determine DataSpec from dimensions
        const dims = this.datasetInfo.dimensions;
        let dataSpec = DataSpec.OVERLAY_2D;
        if (dims.z || dims.depth || dims.level || dims.lev) {
            dataSpec = DataSpec.VOLUMETRIC_3D;
        } else if (dims.time) {
            dataSpec = DataSpec.TRACKING_DATA;
        }

        // Create dataset
        const dataset = new Dataset({
            name: this.selectedDataset.title || this.selectedDataset.id,
            dataSpec,
            dataSource: {
                type: 'erddap',
                path: `${serverUrl}/griddap/${this.selectedDataset.id}`,
                format: 'erddap',
                serverUrl,
                datasetId: this.selectedDataset.id
            },
            dataMetadata: {
                description: this.datasetInfo.globalAttributes.title || '',
                unit: filteredInfo.variables[0]?.units || '',
                valueRange: filteredInfo.variables[0]?.range
                    ? { min: filteredInfo.variables[0].range[0], max: filteredInfo.variables[0].range[1] }
                    : null
            }
        });

        // Store the inferred schema on the dataset for later use
        dataset._inferredSchema = schema;

        log.info(`Importing ERDDAP dataset: ${dataset.name} (${dataSpec})`);

        // Emit event
        eventBus.emit(ERDDAPConnectorEvents.DATASET_IMPORTED, { dataset, schema });

        // Call import callback if provided
        if (this.onImport) {
            this.onImport(dataset, schema);
        }

        this._setStatus(`Imported: ${dataset.name}`, 'success');
    }

    /**
     * Set status message.
     * @private
     */
    _setStatus(text, type = 'info') {
        const colors = { info: '#888', success: '#4caf50', error: '#f44336' };
        this._statusEl.style.color = colors[type] || '#888';
        this._statusEl.textContent = text;
    }

    /**
     * Show panel
     */
    show() {
        this.panel.style.display = 'flex';
        this.visible = true;
    }

    /**
     * Hide panel
     */
    hide() {
        this.panel.style.display = 'none';
        this.visible = false;
        this.loader.abort();
    }

    /**
     * Toggle visibility
     */
    toggle() {
        if (this.visible) {
            this.hide();
        } else {
            this.show();
        }
    }

    /**
     * Inject styles
     * @private
     */
    _injectStyles() {
        if (document.getElementById('erddap-connector-styles')) return;
        const style = document.createElement('style');
        style.id = 'erddap-connector-styles';
        style.textContent = `
            .erddap-connector-panel input[type="text"]:focus {
                border-color: #4fc3f7;
                outline: none;
            }
        `;
        document.head.appendChild(style);
    }

    /**
     * Dispose
     */
    dispose() {
        this.loader.abort();
        if (this.panel && this.panel.parentNode) {
            this.panel.parentNode.removeChild(this.panel);
        }
    }
}

export default ERDDAPConnectorPanel;
