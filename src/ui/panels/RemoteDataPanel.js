/**
 * RemoteDataPanel.js - Multi-protocol remote data streaming panel
 *
 * Cascading dropdown UI: Protocol → Server → Dataset → Parameter → Extents → Time
 * First protocol adapter: ERDDAP. Extensible to OPeNDAP, THREDDS, WMS, etc.
 *
 * Replaces ERDDAPConnectorPanel with a generalized interface.
 *
 * @license MIT
 */

import { eventBus } from '../../utils/EventBus.js';
import { createLogger } from '../../utils/Logger.js';
import { ERDDAPAdapter } from '../../data/adapters/ERDDAPAdapter.js';
import { Dataset, DataSpec } from '../../project/Dataset.js';

const log = createLogger('RemoteDataPanel');

/** Events emitted by this panel */
export const RemoteDataEvents = {
    DATASET_IMPORTED: 'erddap:dataset:imported', // backward compat event name
};

// Re-export for backward compat with code referencing ERDDAPConnectorEvents
export const ERDDAPConnectorEvents = RemoteDataEvents;

/** Registry of available protocol adapters */
const PROTOCOL_REGISTRY = [
    { id: 'erddap', label: 'ERDDAP', factory: () => new ERDDAPAdapter() },
    { id: 'opendap', label: 'OPeNDAP', factory: null },
    { id: 'thredds', label: 'THREDDS', factory: null },
    { id: 'wms', label: 'WMS / WMTS', factory: null },
    { id: 'wfs', label: 'WFS', factory: null },
    { id: 'wcs', label: 'WCS', factory: null },
    { id: 'sos', label: 'SOS', factory: null },
    { id: 'cmems', label: 'Copernicus Marine', factory: null },
];

export class RemoteDataPanel {
    /**
     * @param {HTMLElement} container - DOM container to append to
     * @param {Object} [options]
     * @param {Function} [options.onImport] - Callback(dataset, schema) when a dataset is imported
     */
    constructor(container, options = {}) {
        this.container = container;
        this.onImport = options.onImport || null;
        this.visible = false;

        // Dockable panel interface
        this.panelId = 'erddap-connector'; // keep for backward compat with tests + DockManager
        this.dockWidth = 370;
        this.dockHeight = 500;
        this.minWidth = 300;
        this.minHeight = 250;

        // State
        this._adapter = null;
        this._servers = [];
        this._datasets = [];
        this._parameters = [];
        this._extents = {};
        this._selectedServer = null;
        this._selectedDataset = null;
        this._selectedParameter = null;
        this._customServerUrl = '';

        this._createPanel();
        this._injectStyles();

        // Expose interface
        this.panelElement = this.panel;

        log.info('RemoteDataPanel created');
    }

    // ───────────────────────────────────────────────────────────────────
    // Panel DOM
    // ───────────────────────────────────────────────────────────────────

    _createPanel() {
        this.panel = document.createElement('div');
        this.panel.className = 'erddap-connector-panel';
        this.panel.id = 'erddap-connector-panel';
        this.panel.style.cssText = `
            position: fixed;
            top: 100px;
            left: 100px;
            width: ${this.dockWidth}px;
            height: 560px;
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

        // ── Header ──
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
        this.headerElement.innerHTML = '<span>Remote Data Stream</span>';
        this.panel.appendChild(this.headerElement);

        // ── Content area (scrollable) ──
        const content = document.createElement('div');
        content.style.cssText = 'flex: 1; overflow-y: auto; padding: 12px;';
        this.panel.appendChild(content);
        this._content = content;

        // ── Row 1: Protocol ──
        this._protocolSection = this._createCascadeRow(content, 'Protocol', 'Choose protocol...');
        this._populateProtocolDropdown();
        this._protocolSection.select.addEventListener('change', () => this._onProtocolChanged());

        // ── Row 2: Server ──
        this._serverSection = this._createCascadeRow(content, 'Server', 'Choose server...');
        this._serverSection.select.disabled = true;
        this._serverSection.select.addEventListener('change', () => this._onServerChanged());
        // Custom URL input (hidden until "Custom URL..." selected)
        this._customUrlInput = document.createElement('input');
        this._customUrlInput.type = 'text';
        this._customUrlInput.placeholder = 'https://server.example.org/erddap';
        this._customUrlInput.style.cssText = `
            width: 100%; box-sizing: border-box; margin: 4px 0; padding: 6px 8px;
            background: #252540; border: 1px solid #333355; border-radius: 3px;
            color: #e0e0e0; font-family: monospace; font-size: 11px; display: none;
        `;
        this._customUrlInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') this._onCustomServerConfirmed();
        });
        this._serverSection.container.appendChild(this._customUrlInput);
        // Connect button for custom URL
        this._connectBtn = document.createElement('button');
        this._connectBtn.className = 'prism-button primary';
        this._connectBtn.textContent = 'Connect';
        this._connectBtn.style.cssText = 'width: 100%; margin-top: 4px; display: none;';
        this._connectBtn.addEventListener('click', () => this._onCustomServerConfirmed());
        this._serverSection.container.appendChild(this._connectBtn);

        // ── Row 3: Dataset (with search filter) ──
        this._datasetSection = this._createCascadeRow(content, 'Dataset', 'Choose dataset...');
        this._datasetSection.select.disabled = true;
        this._datasetSection.select.addEventListener('change', () => this._onDatasetChanged());
        // Search filter
        this._datasetFilter = document.createElement('input');
        this._datasetFilter.type = 'text';
        this._datasetFilter.placeholder = 'Filter datasets...';
        this._datasetFilter.style.cssText = `
            width: 100%; box-sizing: border-box; margin: 4px 0 0; padding: 5px 8px;
            background: #1a1a30; border: 1px solid #333355; border-radius: 3px;
            color: #e0e0e0; font-size: 11px; outline: none; display: none;
        `;
        this._datasetFilter.addEventListener('input', () => this._filterDatasets());
        this._datasetSection.container.appendChild(this._datasetFilter);

        // ── Row 4: Parameter ──
        this._paramSection = this._createCascadeRow(content, 'Parameter', 'Choose parameter...');
        this._paramSection.select.disabled = true;
        this._paramSection.select.addEventListener('change', () => this._onParameterChanged());

        // ── Row 5: Geographic Extents (dynamic) ──
        this._extentsContainer = document.createElement('div');
        this._extentsContainer.style.cssText = 'margin: 6px 0; display: none;';
        content.appendChild(this._extentsContainer);

        // ── Row 6: Time Range (dynamic) ──
        this._timeContainer = document.createElement('div');
        this._timeContainer.style.cssText = 'margin: 6px 0; display: none;';
        content.appendChild(this._timeContainer);

        // ── Status line ──
        this._statusEl = document.createElement('div');
        this._statusEl.style.cssText = 'padding: 6px 0; font-size: 10px; color: #888; min-height: 16px;';
        content.appendChild(this._statusEl);

        // ── Import button ──
        this._importBtn = document.createElement('button');
        this._importBtn.className = 'prism-button primary';
        this._importBtn.textContent = 'Import Dataset';
        this._importBtn.style.cssText = 'width: 100%; margin-top: 6px; display: none;';
        this._importBtn.addEventListener('click', () => this._importDataset());
        content.appendChild(this._importBtn);

        this.container.appendChild(this.panel);
    }

    /**
     * Create a labeled cascade row (label + select + spinner).
     * @private
     */
    _createCascadeRow(parent, labelText, placeholder) {
        const container = document.createElement('div');
        container.style.cssText = 'margin-bottom: 10px;';

        const label = document.createElement('label');
        label.style.cssText = 'color: #aaaaff; font-size: 10px; text-transform: uppercase; letter-spacing: 1px;';
        label.textContent = labelText;
        container.appendChild(label);

        const row = document.createElement('div');
        row.style.cssText = 'display: flex; align-items: center; gap: 6px; margin-top: 4px;';

        const select = document.createElement('select');
        select.className = 'prism-dropdown';
        select.style.cssText = 'flex: 1; min-width: 0;';
        select.innerHTML = `<option value="">${placeholder}</option>`;
        row.appendChild(select);

        // Spinner (hidden by default)
        const spinner = document.createElement('div');
        spinner.className = 'rds-spinner';
        spinner.style.cssText = `
            width: 16px; height: 16px; border: 2px solid #333; border-top-color: #4fc3f7;
            border-radius: 50%; display: none; flex-shrink: 0;
        `;
        row.appendChild(spinner);

        container.appendChild(row);
        parent.appendChild(container);

        return { container, select, spinner, label };
    }

    // ───────────────────────────────────────────────────────────────────
    // Protocol selection
    // ───────────────────────────────────────────────────────────────────

    _populateProtocolDropdown() {
        const sel = this._protocolSection.select;
        sel.innerHTML = '<option value="">Choose protocol...</option>';
        for (const p of PROTOCOL_REGISTRY) {
            const opt = document.createElement('option');
            opt.value = p.id;
            opt.textContent = p.label;
            opt.disabled = !p.factory;
            if (!p.factory) opt.textContent += ' (coming soon)';
            sel.appendChild(opt);
        }
    }

    async _onProtocolChanged() {
        const id = this._protocolSection.select.value;
        this._resetFrom('server');

        if (!id) {
            this._adapter = null;
            return;
        }

        const entry = PROTOCOL_REGISTRY.find((p) => p.id === id);
        if (!entry || !entry.factory) return;

        this._adapter = entry.factory();

        // Fetch servers
        this._showSpinner(this._serverSection, true);
        this._serverSection.select.disabled = true;
        try {
            this._servers = await this._adapter.fetchServers();
            this._populateServerDropdown();
            this._serverSection.select.disabled = false;
        } catch (err) {
            this._setStatus(`Failed to load servers: ${err.message}`, 'error');
        }
        this._showSpinner(this._serverSection, false);
    }

    // ───────────────────────────────────────────────────────────────────
    // Server selection
    // ───────────────────────────────────────────────────────────────────

    _populateServerDropdown() {
        const sel = this._serverSection.select;
        sel.innerHTML = '<option value="">Choose server...</option>';
        for (const s of this._servers) {
            const opt = document.createElement('option');
            opt.value = s.url;
            opt.textContent = s.name;
            sel.appendChild(opt);
        }
        // Custom URL option
        const custom = document.createElement('option');
        custom.value = '__custom__';
        custom.textContent = 'Custom URL...';
        sel.appendChild(custom);
    }

    async _onServerChanged() {
        const val = this._serverSection.select.value;
        this._resetFrom('dataset');

        // Toggle custom URL input
        const isCustom = val === '__custom__';
        this._customUrlInput.style.display = isCustom ? 'block' : 'none';
        this._connectBtn.style.display = isCustom ? 'block' : 'none';

        if (isCustom) {
            this._customUrlInput.focus();
            return;
        }

        if (!val) return;
        this._selectedServer = val;
        await this._fetchDatasets(val);
    }

    async _onCustomServerConfirmed() {
        const url = this._customUrlInput.value.trim();
        if (!url) {
            this._setStatus('Please enter a server URL', 'error');
            return;
        }
        this._selectedServer = url;
        this._connectBtn.disabled = true;
        this._connectBtn.textContent = 'Connecting...';
        await this._fetchDatasets(url);
        this._connectBtn.disabled = false;
        this._connectBtn.textContent = 'Connect';
    }

    async _fetchDatasets(serverUrl) {
        this._showSpinner(this._datasetSection, true);
        this._datasetSection.select.disabled = true;
        this._setStatus(`Connecting to ${serverUrl}...`, 'info');

        try {
            this._datasets = await this._adapter.fetchDatasets(serverUrl);
            this._setStatus(`Found ${this._datasets.length} datasets`, 'success');
            this._populateDatasetDropdown(this._datasets);
            this._datasetSection.select.disabled = false;
            this._datasetFilter.style.display = this._datasets.length > 10 ? 'block' : 'none';
        } catch (err) {
            this._setStatus(`Connection failed: ${err.message}`, 'error');
            log.error('Failed to fetch datasets:', err);
        }
        this._showSpinner(this._datasetSection, false);
    }

    // ───────────────────────────────────────────────────────────────────
    // Dataset selection
    // ───────────────────────────────────────────────────────────────────

    _populateDatasetDropdown(datasets) {
        const sel = this._datasetSection.select;
        sel.innerHTML = '<option value="">Choose dataset...</option>';
        // Limit to 200 for dropdown performance; filter narrows it
        const shown = datasets.slice(0, 200);
        for (const ds of shown) {
            const opt = document.createElement('option');
            opt.value = ds.id;
            opt.textContent = ds.title || ds.id;
            opt.title = `${ds.id}${ds.institution ? ' — ' + ds.institution : ''}`;
            sel.appendChild(opt);
        }
        if (datasets.length > 200) {
            const opt = document.createElement('option');
            opt.disabled = true;
            opt.textContent = `... ${datasets.length - 200} more — use filter`;
            sel.appendChild(opt);
        }
    }

    _filterDatasets() {
        const term = this._datasetFilter.value.toLowerCase();
        if (!term) {
            this._populateDatasetDropdown(this._datasets);
            return;
        }
        const filtered = this._datasets.filter(
            (ds) =>
                ds.id.toLowerCase().includes(term) ||
                (ds.title && ds.title.toLowerCase().includes(term)) ||
                (ds.institution && ds.institution.toLowerCase().includes(term))
        );
        this._populateDatasetDropdown(filtered);
        this._setStatus(`${filtered.length} of ${this._datasets.length} datasets match`, 'info');
    }

    async _onDatasetChanged() {
        const id = this._datasetSection.select.value;
        this._resetFrom('parameter');

        if (!id) {
            this._selectedDataset = null;
            return;
        }

        this._selectedDataset = this._datasets.find((d) => d.id === id) || { id, title: id };
        this._showSpinner(this._paramSection, true);
        this._paramSection.select.disabled = true;
        this._setStatus(`Loading variables for ${id}...`, 'info');

        try {
            this._parameters = await this._adapter.fetchParameters(this._selectedServer, id);
            this._populateParameterDropdown();
            this._paramSection.select.disabled = false;
            this._setStatus(`${this._parameters.length} parameters available`, 'success');

            // Also extract extents now (they apply to the dataset, not a specific parameter)
            this._extents = this._adapter.getExtents();
            this._buildExtentSliders();
            this._buildTimeControls();
        } catch (err) {
            this._setStatus(`Failed to load variables: ${err.message}`, 'error');
            log.error('Failed to fetch parameters:', err);
        }
        this._showSpinner(this._paramSection, false);
    }

    // ───────────────────────────────────────────────────────────────────
    // Parameter selection
    // ───────────────────────────────────────────────────────────────────

    _populateParameterDropdown() {
        const sel = this._paramSection.select;
        sel.innerHTML = '<option value="">Choose parameter...</option>';
        for (const p of this._parameters) {
            const opt = document.createElement('option');
            opt.value = p.id;
            const unitStr = p.units ? ` (${p.units})` : '';
            opt.textContent = (p.longName || p.name) + unitStr;
            opt.title = `${p.name}${p.range ? ' [' + p.range.join(' .. ') + ']' : ''}`;
            sel.appendChild(opt);
        }
    }

    _onParameterChanged() {
        const id = this._paramSection.select.value;
        if (!id) {
            this._selectedParameter = null;
            this._importBtn.style.display = 'none';
            return;
        }
        this._selectedParameter = this._parameters.find((p) => p.id === id) || null;
        this._importBtn.style.display = 'block';
    }

    // ───────────────────────────────────────────────────────────────────
    // Geographic Extent Sliders
    // ───────────────────────────────────────────────────────────────────

    _buildExtentSliders() {
        this._extentsContainer.innerHTML = '';
        const ext = this._extents;
        if (!ext.lat && !ext.lon && !ext.depth) {
            this._extentsContainer.style.display = 'none';
            return;
        }

        this._extentsContainer.style.display = 'block';
        const title = document.createElement('div');
        title.style.cssText =
            'color: #aaaaff; font-size: 10px; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 6px;';
        title.textContent = 'Geographic Extents';
        this._extentsContainer.appendChild(title);

        this._extentValues = {};

        if (ext.lat)
            this._addRangeSlider(this._extentsContainer, 'Latitude', 'lat', ext.lat.min, ext.lat.max, '\u00b0');
        if (ext.lon)
            this._addRangeSlider(this._extentsContainer, 'Longitude', 'lon', ext.lon.min, ext.lon.max, '\u00b0');
        if (ext.depth)
            this._addRangeSlider(this._extentsContainer, 'Depth', 'depth', ext.depth.min, ext.depth.max, 'm');
    }

    /**
     * Add a min/max range slider pair.
     * @private
     */
    _addRangeSlider(parent, label, key, min, max, unit) {
        const row = document.createElement('div');
        row.style.cssText = 'margin-bottom: 8px;';

        const header = document.createElement('div');
        header.style.cssText =
            'display: flex; justify-content: space-between; font-size: 11px; color: #ccc; margin-bottom: 2px;';

        const labelSpan = document.createElement('span');
        labelSpan.textContent = label;
        header.appendChild(labelSpan);

        const valueSpan = document.createElement('span');
        valueSpan.style.cssText = 'color: #4fc3f7; font-family: monospace; font-size: 10px;';
        header.appendChild(valueSpan);
        row.appendChild(header);

        // Min slider
        const minSlider = this._createSlider(min, max, min, unit);
        row.appendChild(minSlider.container);

        // Max slider
        const maxSlider = this._createSlider(min, max, max, unit);
        row.appendChild(maxSlider.container);

        // Store values and wire update
        this._extentValues[key] = { min, max };
        const updateLabel = () => {
            const lo = parseFloat(minSlider.input.value);
            const hi = parseFloat(maxSlider.input.value);
            this._extentValues[key] = { min: lo, max: hi };
            valueSpan.textContent = `${lo.toFixed(2)}${unit} \u2013 ${hi.toFixed(2)}${unit}`;
        };
        minSlider.input.addEventListener('input', updateLabel);
        maxSlider.input.addEventListener('input', updateLabel);
        updateLabel();

        parent.appendChild(row);
    }

    _createSlider(min, max, value, unit) {
        const container = document.createElement('div');
        container.style.cssText = 'display: flex; align-items: center; gap: 4px; margin: 2px 0;';

        const input = document.createElement('input');
        input.type = 'range';
        input.min = min;
        input.max = max;
        input.value = value;
        input.step = (max - min) / 500 || 0.01;
        input.style.cssText = 'flex: 1; accent-color: #4fc3f7;';
        container.appendChild(input);

        return { container, input };
    }

    // ───────────────────────────────────────────────────────────────────
    // Time Range Controls
    // ───────────────────────────────────────────────────────────────────

    _buildTimeControls() {
        this._timeContainer.innerHTML = '';
        const ext = this._extents;
        if (!ext.time) {
            this._timeContainer.style.display = 'none';
            return;
        }

        this._timeContainer.style.display = 'block';
        const title = document.createElement('div');
        title.style.cssText =
            'color: #aaaaff; font-size: 10px; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 6px;';
        title.textContent = 'Time Range';
        this._timeContainer.appendChild(title);

        // Try to parse ERDDAP time values (could be ISO string or epoch)
        const parseTime = (v) => {
            const d = new Date(v);
            return isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
        };

        const startDate = parseTime(ext.time.min);
        const endDate = parseTime(ext.time.max);

        this._timeStart = this._createDateInput('Start', startDate);
        this._timeContainer.appendChild(this._timeStart.container);

        this._timeEnd = this._createDateInput('End', endDate);
        this._timeContainer.appendChild(this._timeEnd.container);
    }

    _createDateInput(label, value) {
        const container = document.createElement('div');
        container.style.cssText = 'display: flex; align-items: center; gap: 8px; margin: 4px 0;';

        const labelEl = document.createElement('span');
        labelEl.style.cssText = 'font-size: 11px; color: #ccc; width: 36px;';
        labelEl.textContent = label;
        container.appendChild(labelEl);

        const input = document.createElement('input');
        input.type = 'date';
        input.value = value;
        input.style.cssText = `
            flex: 1; padding: 4px 6px; background: #252540; border: 1px solid #333355;
            border-radius: 3px; color: #e0e0e0; font-family: monospace; font-size: 11px;
        `;
        container.appendChild(input);

        return { container, input };
    }

    // ───────────────────────────────────────────────────────────────────
    // Import
    // ───────────────────────────────────────────────────────────────────

    _importDataset() {
        if (!this._selectedDataset || !this._selectedParameter) return;

        const info = this._adapter.getLastDatasetInfo ? this._adapter.getLastDatasetInfo() : null;
        if (!info) {
            this._setStatus('No dataset metadata available', 'error');
            return;
        }

        // Filter to selected parameter
        const filteredInfo = {
            ...info,
            variables: info.variables.filter((v) => v.name === this._selectedParameter.id),
        };

        const schema = Dataset.inferControlSchema(filteredInfo);

        // Determine DataSpec from dimensions
        const dims = info.dimensions;
        let dataSpec = DataSpec.OVERLAY_2D;
        if (dims.z || dims.depth || dims.level || dims.lev) {
            dataSpec = DataSpec.VOLUMETRIC_3D;
        } else if (dims.time) {
            dataSpec = DataSpec.TRACKING_DATA;
        }

        const dataset = new Dataset({
            name: this._selectedDataset.title || this._selectedDataset.id,
            dataSpec,
            dataSource: {
                type: 'erddap',
                path: `${this._selectedServer}/griddap/${this._selectedDataset.id}`,
                format: 'erddap',
                serverUrl: this._selectedServer,
                datasetId: this._selectedDataset.id,
                parameter: this._selectedParameter.id,
                extents: this._extentValues || {},
                timeRange: this._extents.time
                    ? {
                          start: this._timeStart?.input.value || '',
                          end: this._timeEnd?.input.value || '',
                      }
                    : null,
            },
            dataMetadata: {
                description: info.globalAttributes?.title || '',
                unit: this._selectedParameter.units || '',
                valueRange: this._selectedParameter.range
                    ? { min: this._selectedParameter.range[0], max: this._selectedParameter.range[1] }
                    : null,
            },
        });

        dataset._inferredSchema = schema;

        log.info(`Importing: ${dataset.name} (${dataSpec}), param=${this._selectedParameter.id}`);

        eventBus.emit(RemoteDataEvents.DATASET_IMPORTED, { dataset, schema });

        if (this.onImport) {
            this.onImport(dataset, schema);
        }

        this._setStatus(`Imported: ${dataset.name}`, 'success');
    }

    // ───────────────────────────────────────────────────────────────────
    // Cascade reset & utilities
    // ───────────────────────────────────────────────────────────────────

    /**
     * Reset all cascade rows from a given level downward.
     * @param {'server'|'dataset'|'parameter'|'extents'} from
     * @private
     */
    _resetFrom(from) {
        const levels = ['server', 'dataset', 'parameter', 'extents'];
        const idx = levels.indexOf(from);

        if (idx <= 0) {
            this._serverSection.select.innerHTML = '<option value="">Choose server...</option>';
            this._serverSection.select.disabled = true;
            this._customUrlInput.style.display = 'none';
            this._connectBtn.style.display = 'none';
            this._selectedServer = null;
            this._servers = [];
        }
        if (idx <= 1) {
            this._datasetSection.select.innerHTML = '<option value="">Choose dataset...</option>';
            this._datasetSection.select.disabled = true;
            this._datasetFilter.style.display = 'none';
            this._datasetFilter.value = '';
            this._selectedDataset = null;
            this._datasets = [];
        }
        if (idx <= 2) {
            this._paramSection.select.innerHTML = '<option value="">Choose parameter...</option>';
            this._paramSection.select.disabled = true;
            this._selectedParameter = null;
            this._parameters = [];
        }
        // Always reset extents + time + import from parameter level down
        this._extentsContainer.innerHTML = '';
        this._extentsContainer.style.display = 'none';
        this._timeContainer.innerHTML = '';
        this._timeContainer.style.display = 'none';
        this._importBtn.style.display = 'none';
        this._extentValues = {};
        this._extents = {};
    }

    _showSpinner(section, show) {
        section.spinner.style.display = show ? 'block' : 'none';
        if (show) {
            // CSS animation for spinner
            section.spinner.style.animation = 'rds-spin 0.6s linear infinite';
        }
    }

    _setStatus(text, type = 'info') {
        const colors = { info: '#888', success: '#4caf50', error: '#f44336' };
        this._statusEl.style.color = colors[type] || '#888';
        this._statusEl.textContent = text;
    }

    // ───────────────────────────────────────────────────────────────────
    // Show / Hide / Toggle
    // ───────────────────────────────────────────────────────────────────

    show() {
        this.panel.style.display = 'flex';
        this.visible = true;
    }

    hide() {
        this.panel.style.display = 'none';
        this.visible = false;
        if (this._adapter) this._adapter.abort();
    }

    toggle() {
        if (this.visible) this.hide();
        else this.show();
    }

    // ───────────────────────────────────────────────────────────────────
    // Styles
    // ───────────────────────────────────────────────────────────────────

    _injectStyles() {
        if (document.getElementById('remote-data-panel-styles')) return;
        const style = document.createElement('style');
        style.id = 'remote-data-panel-styles';
        style.textContent = `
            @keyframes rds-spin {
                to { transform: rotate(360deg); }
            }
            .erddap-connector-panel input[type="text"]:focus,
            .erddap-connector-panel input[type="date"]:focus {
                border-color: #4fc3f7;
                outline: none;
            }
            .erddap-connector-panel select:disabled {
                opacity: 0.5;
                cursor: not-allowed;
            }
            .erddap-connector-panel input[type="range"] {
                height: 4px;
            }
        `;
        document.head.appendChild(style);
    }

    // ───────────────────────────────────────────────────────────────────
    // Dispose
    // ───────────────────────────────────────────────────────────────────

    dispose() {
        if (this._adapter) this._adapter.abort();
        if (this.panel && this.panel.parentNode) {
            this.panel.parentNode.removeChild(this.panel);
        }
    }
}

export default RemoteDataPanel;
