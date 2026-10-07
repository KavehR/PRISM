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

import * as THREE from 'three';
import { eventBus } from '../../utils/EventBus.js';
import { createLogger } from '../../utils/Logger.js';
import { ERDDAPAdapter } from '../../data/adapters/ERDDAPAdapter.js';
import { OPeNDAPAdapter } from '../../data/adapters/OPeNDAPAdapter.js';
import { THREDDSAdapter } from '../../data/adapters/THREDDSAdapter.js';
import { WMSAdapter } from '../../data/adapters/WMSAdapter.js';
import { WFSAdapter } from '../../data/adapters/WFSAdapter.js';
import { WCSAdapter } from '../../data/adapters/WCSAdapter.js';
import { SOSAdapter } from '../../data/adapters/SOSAdapter.js';
import { CMEMSAdapter } from '../../data/adapters/CMEMSAdapter.js';
import { RESTAdapter } from '../../data/adapters/RESTAdapter.js';
import { ERDDAPStreamLoader, runWithConcurrency } from '../../data/loaders/ERDDAPStreamLoader.js';
import { OPeNDAPStreamLoader } from '../../data/loaders/OPeNDAPStreamLoader.js';
import { fetchRemoteGrid } from '../../data/loaders/RemoteGridLoader.js';
import { Dataset, DataSpec } from '../../project/Dataset.js';
import { PrismDialog } from '../components/PrismDialog.js';
import { CredentialDialog } from '../components/CredentialDialog.js';
import { credentialManager } from '../../utils/CredentialManager.js';
import { syncGlobalControls } from '../bridges/ControlBridges.js';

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
    { id: 'opendap', label: 'OPeNDAP', factory: () => new OPeNDAPAdapter() },
    { id: 'thredds', label: 'THREDDS', factory: () => new THREDDSAdapter() },
    { id: 'wms', label: 'WMS / WMTS', factory: () => new WMSAdapter() },
    { id: 'wfs', label: 'WFS', factory: () => new WFSAdapter() },
    { id: 'wcs', label: 'WCS', factory: () => new WCSAdapter() },
    { id: 'sos', label: 'SOS', factory: () => new SOSAdapter() },
    { id: 'cmems', label: 'Copernicus Marine', factory: () => new CMEMSAdapter() },
    { id: 'rest', label: 'REST API', factory: () => new RESTAdapter() },
];

/**
 * Native grid-cell degree size used to size-estimate lat/lon strides when a
 * dataset's resolution isn't otherwise known. Matches NCOM / HYCOM; denser
 * grids give the caller fewer effective samples and sparser ones give more —
 * both are tolerable for coarse probe + voxel-count estimation.
 */
const NATIVE_GRID_DEG = 0.125;

/**
 * Phase C1 — paired-u/v currents rendering. When a dataset exposes BOTH
 * `water_u` and `water_v` (HYCOM convention), the parameter dropdown shows a
 * synthetic "Currents (u, v)" entry above the individual components. Selecting
 * it streams both components in a single griddap GET per time-frame, converts
 * (u, v) → (speed, direction) per cell, and hands off to S111Renderer for
 * arrow + motion-trail rendering (same screen-space pipeline as IHO S-111).
 *
 * Detection is name-based: case-insensitive match against the u/v pair below.
 * Extend this list if we add support for other velocity conventions (eo/no,
 * eastward/northward, uo/vo, etc.) in future phases.
 */
const CURRENTS_UV_PSEUDO_ID = '__currents_uv__';
const CURRENTS_U_NAMES = ['water_u', 'u', 'eastward_sea_water_velocity', 'uo'];
const CURRENTS_V_NAMES = ['water_v', 'v', 'northward_sea_water_velocity', 'vo'];

/**
 * Pick the right stream-loader class for the active adapter. Both loaders
 * implement the same duck-typed contract (stream, fetchCoordinate,
 * streamCurrentsSurface, fetchSurface, probeMinMax, abort, _ensureController),
 * so every call site in the panel is protocol-agnostic once it routes through
 * this helper.
 */
function _createStreamLoader(adapter, options) {
    return _streamLoaderKind(adapter) === 'opendap'
        ? new OPeNDAPStreamLoader(options)
        : new ERDDAPStreamLoader(options);
}

/** 'opendap' for DAP2 adapters (OPeNDAP, THREDDS), else 'erddap'. */
function _streamLoaderKind(adapter) {
    const ids = adapter?.protocols;
    const dap = Array.isArray(ids) && (ids.includes('opendap') || ids.includes('dap') || ids.includes('dap2'));
    return dap ? 'opendap' : 'erddap';
}

/** Units of heights in metres (a 2-D field of them gets relief). */
function _isMetres(unit) {
    return /^(m|meters?|metres?)$/i.test(String(unit || '').trim());
}

/**
 * Return {u, v} parameter descriptors when the given parameter list contains
 * a pairable set (e.g. water_u + water_v). Returns null otherwise. The
 * returned descriptors are the actual entries from `parameters` — callers
 * reuse their `range`, `units`, etc. for the synthetic entry.
 * @param {Array<{id: string, name?: string, units?: string}>} parameters
 * @returns {{u: Object, v: Object} | null}
 */
function _detectCurrentsPair(parameters) {
    if (!Array.isArray(parameters) || parameters.length < 2) return null;
    const byName = new Map();
    for (const p of parameters) {
        const id = (p.id || p.name || '').toLowerCase();
        if (id) byName.set(id, p);
    }
    for (const u of CURRENTS_U_NAMES) {
        for (const v of CURRENTS_V_NAMES) {
            if (byName.has(u) && byName.has(v)) {
                // Matched pair — return the originals in their native case.
                return { u: byName.get(u), v: byName.get(v) };
            }
        }
    }
    return null;
}

/**
 * Oceanographic fallback ranges for parameters missing actual_range metadata
 * when the coarse extent-probe also fails. Matched by parameter name + unit
 * string — conservative physical envelopes the user can narrow via the
 * sub-slider. Missing match returns null so the caller drops to the
 * manual-entry UX rather than silently inventing random bounds.
 */
const OCEANOGRAPHIC_HEURISTICS = [
    // Temperature (Celsius) — degC, degree_C, degrees C, °C, Celsius
    { nameRx: /temp|sst/i, unitRx: /deg(ree)?s?[\s_]*c|°c|celsius/i, range: [-2, 34] },
    // Temperature (Kelvin) — K, Kelvin, degK
    { nameRx: /temp|sst/i, unitRx: /^k$|kelvin|deg(ree)?s?[\s_]*k/i, range: [271, 307] },
    // Salinity — psu / PSS-78 / dimensionless
    { nameRx: /salin|salt/i, unitRx: /psu|pss|^1$|^$/i, range: [0, 42] },
    // Current velocity (m/s) — water_u, water_v, u, v, velocity, current
    {
        nameRx: /current|velocity|^water_[uvw]|^[uvw]$/i,
        unitRx: /m[\s./_-]?s[-^]?1|m\/s|meter.*sec/i,
        range: [-3, 3],
    },
    // Current velocity (cm/s)
    {
        nameRx: /current|velocity|^water_[uvw]|^[uvw]$/i,
        unitRx: /cm[\s./_-]?s[-^]?1|cm\/s/i,
        range: [-300, 300],
    },
    // Bathymetry / elevation (metres)
    { nameRx: /depth|elev|bathy|alt/i, unitRx: /^m$|meter/i, range: [-11000, 8900] },
];

/**
 * Match a parameter against `OCEANOGRAPHIC_HEURISTICS` and return the
 * physical envelope for its kind. Returns null when no entry matches —
 * callers must fall back to the manual-entry UX.
 * @param {{id?: string, name?: string, longName?: string, units?: string}} param
 * @returns {{min: number, max: number} | null}
 */
function _heuristicRangeForParam(param) {
    const name = [param?.id, param?.name, param?.longName].filter(Boolean).join(' ');
    const units = (param?.units || '').trim();
    for (const h of OCEANOGRAPHIC_HEURISTICS) {
        if (h.nameRx.test(name) && h.unitRx.test(units)) {
            return { min: h.range[0], max: h.range[1] };
        }
    }
    return null;
}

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
        this.dockWidth = 480;
        this.dockHeight = 620;
        this.minWidth = 420;
        this.minHeight = 340;

        // State
        this._adapter = null;
        this._servers = [];
        this._datasets = [];
        this._parameters = [];
        this._extents = {};
        this._canonicalInfo = null; // .das parse result: { axes: {lat,lon,depth,time}, variables, global }
        this._selectedServer = null;
        this._selectedDataset = null;
        this._selectedParameter = null;
        this._customServerUrl = '';
        this._authHeaders = null;

        // User-selected gradient-mapping sub-range for the active parameter.
        // Data is still quantized over the full `param.range` at stream
        // time, so widening the sub-range later never requires re-streaming.
        this._valueSubRange = null;

        // Panel-owned caches (Phase 3). Both survive parameter re-fetches
        // that rebuild `_parameters` from scratch — keys are strings, not
        // param-object identity. Flushed in `_resetFrom` on server change.
        //   _depthCoordCache: datasetId → number[] (depth axis samples)
        //   _probeCache:      "{server}|{dataset}|{paramId}"
        //                       → { range: [min,max], fromHeuristic, ts }
        this._depthCoordCache = new Map();
        this._probeCache = new Map();

        // Stride / streaming state
        this._strides = { lat: 4, lon: 4, depth: 1 };
        this._streamLoader = null;
        this._streaming = false;
        this._streamState = null; // { dataset, texture, array, dims }

        // Re-access mode (Outliner dblclick on a streamed dataset).
        // `_reaccessDataset` is the live Dataset being reconfigured;
        // `_reaccessOriginalQuery` is its stored cascade at open-time; the
        // user's new query is captured on Apply via `_buildRemoteQuery()`
        // and diffed against it. `_reaccessSeed` is a one-shot consumed by
        // `_buildExtentSliders` to seed extents + strides from the query
        // instead of the viewport ROI. `_reaccessSeeding` gates the
        // programmatic cascade-walk from the user's own dropdown nudges:
        // while true, `_onProtocolChanged` and friends do not bail out of
        // re-access mode; while false, a user-driven protocol change
        // cleanly exits. Cleared by `_exitReaccessMode`.
        this._reaccessDataset = null;
        this._reaccessOriginalQuery = null;
        this._reaccessSeed = null;
        this._reaccessSeeding = false;
        // Concurrency for multi-frame timelines. 4 × ~1.1 s post-fetch throttle
        // ≈ 1.1 req/s sustained — ceiling of NCEI's "2–4 concurrent OK, ~1 req/s".
        this._concurrentFrameRequests = 4;
        // S9: client-side progressive-upload chunk count for frame 0. 8 slices
        // per chunk → ~5 visual updates for a 40-depth NCOM volume (~80 ms),
        // matching pre-S9's perceived slice-by-slice UX.
        this._progressiveUploadChunks = 8;

        // Snap-to-viewport: when enabled, lat/lon extent sliders track
        // the 3D viewport's geographic bounds in real time during pan/zoom.
        this._snapToViewport = false;
        this._extentRefreshers = {};
        this._snapDebounce = null;

        this._createPanel();
        this._injectStyles();

        // Expose interface
        this.panelElement = this.panel;

        // Outliner double-click on a streamed dataset dispatches this event.
        // The handler pops the panel (if hidden), rehydrates the cascade
        // from the stored query, and swaps the action button to "Apply".
        this._reaccessUnsub = eventBus.on('remote:reconfigure', ({ dataset }) => {
            this.openForReconfigure(dataset);
        });

        // Generic remote queries (REST-API, etc.) that don't map to the
        // RDSP cascade. Show the panel with a read-only query summary.
        this._showQueryUnsub = eventBus.on('remote:show-query', ({ dataset }) => {
            this.showQueryInfo(dataset);
        });

        // Phase 4 round-trip: walk the REST cascade from a saved query.
        this._restReconfigureUnsub = eventBus.on('remote:rest-reconfigure', ({ dataset }) => {
            this.openForRestReconfigure(dataset);
        });

        // Live viewport tracking for extent sliders.
        this._viewportUnsub = eventBus.on('viewport:changed', () => {
            if (!this._snapToViewport) return;
            clearTimeout(this._snapDebounce);
            this._snapDebounce = setTimeout(() => this._onViewportSnap(), 100);
        });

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
            height: ${this.dockHeight}px;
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
        content.style.cssText = 'flex: 1; overflow-y: auto; padding: 16px 18px;';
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

        // ── Row 4b: Value Range (gradient-mapping sub-range) ──
        this._valueRangeContainer = document.createElement('div');
        this._valueRangeContainer.style.cssText = 'margin: 6px 0; display: none;';
        content.appendChild(this._valueRangeContainer);

        // ── Row 5: Geographic Extents (dynamic) ──
        this._extentsContainer = document.createElement('div');
        this._extentsContainer.style.cssText = 'margin: 6px 0; display: none;';
        content.appendChild(this._extentsContainer);

        // ── Row 6: Time Range (dynamic) ──
        this._timeContainer = document.createElement('div');
        this._timeContainer.style.cssText = 'margin: 10px 0; display: none;';
        content.appendChild(this._timeContainer);

        // ── Row 7: Voxel-count estimate ──
        this._voxelEstEl = document.createElement('div');
        this._voxelEstEl.style.cssText =
            'padding: 4px 6px; margin: 4px 0; font-size: 10px; color: #4fc3f7; ' +
            'background: rgba(79, 195, 247, 0.08); border-radius: 3px; display: none; font-family: monospace;';
        content.appendChild(this._voxelEstEl);

        // ── Status line ──
        this._statusEl = document.createElement('div');
        this._statusEl.style.cssText = 'padding: 6px 0; font-size: 10px; color: #888; min-height: 16px;';
        content.appendChild(this._statusEl);

        // ── Progress bar (streaming) ──
        this._progressContainer = document.createElement('div');
        this._progressContainer.style.cssText = 'margin: 4px 0; display: none;';
        const progressBg = document.createElement('div');
        progressBg.style.cssText =
            'width: 100%; height: 6px; background: #1a1a30; border-radius: 3px; overflow: hidden;';
        this._progressBar = document.createElement('div');
        this._progressBar.style.cssText =
            'width: 0%; height: 100%; background: linear-gradient(90deg, #4fc3f7, #29b6f6); transition: width 0.2s;';
        progressBg.appendChild(this._progressBar);
        this._progressContainer.appendChild(progressBg);
        content.appendChild(this._progressContainer);

        // ── Import / Stream button + Cancel button ──
        const btnRow = document.createElement('div');
        btnRow.style.cssText = 'display: flex; gap: 6px; margin-top: 6px;';
        this._importBtn = document.createElement('button');
        this._importBtn.className = 'prism-button primary';
        this._importBtn.textContent = 'Import Dataset';
        this._importBtn.style.cssText = 'flex: 1; display: none;';
        this._importBtn.addEventListener('click', () => this._onActionClicked());
        btnRow.appendChild(this._importBtn);

        this._cancelBtn = document.createElement('button');
        this._cancelBtn.className = 'prism-button';
        this._cancelBtn.textContent = 'Cancel';
        this._cancelBtn.style.cssText = 'flex: 0 0 auto; display: none;';
        this._cancelBtn.addEventListener('click', () => this._cancelStream());
        btnRow.appendChild(this._cancelBtn);
        content.appendChild(btnRow);

        this.container.appendChild(this.panel);
    }

    /**
     * Create a labeled cascade row (label + select + spinner).
     * @private
     */
    _createCascadeRow(parent, labelText, placeholder) {
        const container = document.createElement('div');
        container.style.cssText = 'margin-bottom: 14px;';

        const label = document.createElement('label');
        label.style.cssText = 'color: #aaaaff; font-size: 11px; text-transform: uppercase; letter-spacing: 1px;';
        label.textContent = labelText;
        container.appendChild(label);

        const row = document.createElement('div');
        row.style.cssText = 'display: flex; align-items: center; gap: 8px; margin-top: 6px;';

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
        // User-driven protocol change during an in-flight re-access walk
        // (or after the walk settled) tears the context out from under
        // `_reaccessDataset`. Exit the mode cleanly so subsequent cascade
        // interaction behaves as a fresh stream.
        if (!this._reaccessSeeding && this._reaccessDataset) {
            this._exitReaccessMode();
        }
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

        // Prompt for credentials when the selected server requires auth
        const preset = this._servers?.find((s) => s.url === val);
        if (preset?.status === 'auth') {
            const serviceId = preset.credentialServiceId || 'cmems';
            const authOk = await this._ensureAuthHeaders(serviceId);
            if (!authOk) {
                this._setStatus('Authentication cancelled', 'warn');
                return;
            }
        } else {
            // Clear auth headers when switching to a non-auth server
            this._authHeaders = null;
            if (this._adapter) this._adapter.authHeaders = null;
        }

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
        this._canonicalInfo = null;

        if (!id) {
            this._selectedDataset = null;
            return;
        }

        this._selectedDataset = this._datasets.find((d) => d.id === id) || { id, title: id };

        // THREDDS-style folder navigation: re-enter the catalog fetch at the
        // folder's URL (or the parent-catalog URL for the "⬆ Parent" entry)
        // instead of fetching parameters. The re-fetch repopulates the same
        // Dataset dropdown via `_fetchDatasets`, so the user stays in the
        // cascade without a second row. Non-folder entries fall through.
        if (this._selectedDataset.isFolder) {
            await this._fetchDatasets(this._selectedDataset.id);
            return;
        }

        this._showSpinner(this._paramSection, true);
        this._paramSection.select.disabled = true;
        this._setStatus(`Loading variables for ${id}...`, 'info');

        try {
            this._parameters = await this._adapter.fetchParameters(this._selectedServer, id);
            this._populateParameterDropdown();
            this._paramSection.select.disabled = false;
            this._setStatus(`${this._parameters.length} parameters available`, 'success');

            // Pre-flight canonical info (.das) for authoritative axis ranges +
            // native storage ordering. The .info/index.json extents are a
            // fallback if canonical fetch fails.
            let canonical = null;
            try {
                canonical = await this._adapter.fetchCanonicalInfo(this._selectedServer, id);
                this._canonicalInfo = canonical;
                log.info(
                    `Canonical axes: ${Object.keys(canonical.axes).join(', ')}` +
                        (canonical.axes.lat ? ` — lat ascending=${canonical.axes.lat.ascending}` : '') +
                        (canonical.axes.lon ? `, lon ascending=${canonical.axes.lon.ascending}` : '')
                );
            } catch (err) {
                log.warn('Canonical .das fetch failed; using .info fallback:', err.message);
            }

            // Extents: prefer canonical actual_range; fall back to .info extents.
            this._extents = this._mergeExtents(this._adapter.getExtents(), canonical);

            // Prefill the ROI with the caller's current viewport so the first
            // stream can target whatever region the user is already looking at
            // (e.g. Cyprus for UU-P07). Derived from viewportManager's source
            // region via xToLon/yToLat — same math updateMeshScale uses.
            this._viewportRoi = this._deriveViewportRoi();

            this._buildExtentSliders();
            this._buildTimeControls();
            this._updateVoxelEstimate();
        } catch (err) {
            this._setStatus(`Failed to load variables: ${err.message}`, 'error');
            log.error('Failed to fetch parameters:', err);
        }
        this._showSpinner(this._paramSection, false);
    }

    /**
     * Merge canonical .das axis ranges into the coarser .info-derived extents.
     * When both are present, canonical wins (it's parsed from the authoritative
     * actual_range tuple). Time bounds are serialized to ISO for consistency
     * with the .info fallback shape.
     * @private
     */
    _mergeExtents(fallbackExtents, canonical) {
        const out = { ...(fallbackExtents || {}) };
        if (!canonical || !canonical.axes) return out;

        if (canonical.axes.lat) {
            out.lat = { min: canonical.axes.lat.actual_range[0], max: canonical.axes.lat.actual_range[1] };
        }
        if (canonical.axes.lon) {
            out.lon = { min: canonical.axes.lon.actual_range[0], max: canonical.axes.lon.actual_range[1] };
        }
        if (canonical.axes.depth) {
            out.depth = { min: canonical.axes.depth.actual_range[0], max: canonical.axes.depth.actual_range[1] };
        }
        if (canonical.axes.time && Array.isArray(canonical.axes.time.actual_range)) {
            const t = canonical.axes.time;
            // Prefer the CF time-units anchors parsed by DASParser
            // (timeEpochMs + timeUnitMs from "<unit> since <epoch>"). Falls
            // back to a seconds-since-epoch heuristic for legacy ERDDAP
            // shapes where the loader pre-converted to numeric seconds.
            const toIso = (v) => {
                const n = Number(v);
                if (!Number.isFinite(n)) return String(v);
                let ms;
                if (Number.isFinite(t.timeEpochMs) && Number.isFinite(t.timeUnitMs)) {
                    ms = t.timeEpochMs + n * t.timeUnitMs;
                } else {
                    // Legacy heuristic: > 1e12 looks like ms; else assume seconds.
                    ms = Math.abs(n) > 1e12 ? n : n * 1000;
                }
                const d = new Date(ms);
                return Number.isFinite(d.getTime()) ? d.toISOString() : String(v);
            };
            out.time = { min: toIso(t.actual_range[0]), max: toIso(t.actual_range[1]) };
        }
        return out;
    }

    // ───────────────────────────────────────────────────────────────────
    // Parameter selection
    // ───────────────────────────────────────────────────────────────────

    _populateParameterDropdown() {
        const sel = this._paramSection.select;
        sel.innerHTML = '<option value="">Choose parameter...</option>';

        // Phase C1: surface "Currents (u, v)" pseudo-option above the
        // component variables when both are present. The synthetic entry
        // is stored on `this._currentsPair` so `_streamCurrentsDataset`
        // can look up the real u/v descriptors it needs to issue the
        // combined griddap request.
        this._currentsPair = _detectCurrentsPair(this._parameters);
        if (this._currentsPair) {
            const opt = document.createElement('option');
            opt.value = CURRENTS_UV_PSEUDO_ID;
            const unitStr = this._currentsPair.u.units ? ` (${this._currentsPair.u.units})` : '';
            opt.textContent = `Currents (${this._currentsPair.u.id}, ${this._currentsPair.v.id})${unitStr}`;
            opt.title = 'Stream both components in one request; render as S-111 arrows';
            sel.appendChild(opt);
            const separator = document.createElement('option');
            separator.disabled = true;
            separator.textContent = '───────────';
            sel.appendChild(separator);
        }

        for (const p of this._parameters) {
            const opt = document.createElement('option');
            opt.value = p.id;
            const unitStr = p.units ? ` (${p.units})` : '';
            opt.textContent = (p.longName || p.name) + unitStr;
            opt.title = `${p.name}${p.range ? ' [' + p.range.join(' .. ') + ']' : ''}`;
            sel.appendChild(opt);
        }
    }

    /**
     * Build a synthetic parameter descriptor for the Currents (u, v) pseudo-
     * option. Surface speed spans roughly 0..3 m/s in temperate seas (faster
     * in tidal choke-points); we seed the value sub-range at [0, 3] so the
     * Import gate doesn't stall on the "no actual_range" dead-end. The
     * rendered colour ramp is normalised to the data's own max speed at
     * visualise time, so this sub-range is cosmetic.
     * @private
     */
    _buildCurrentsPseudoParam() {
        if (!this._currentsPair) return null;
        const units = this._currentsPair.u.units || 'm/s';
        return {
            id: CURRENTS_UV_PSEUDO_ID,
            name: 'Currents (u, v)',
            longName: 'Surface currents (combined u, v)',
            units,
            range: [0, 3],
            dims: this._currentsPair.u.dims,
            isPseudo: true,
        };
    }

    _onParameterChanged() {
        const id = this._paramSection.select.value;
        // Cancel any in-flight probe from a prior parameter — the old result
        // would otherwise land on the new parameter's value-range row after
        // the user has already moved on.
        if (this._probeLoader) {
            this._probeLoader.abort();
            this._probeLoader = null;
        }
        this._probeState = null;

        if (!id) {
            this._selectedParameter = null;
            this._valueSubRange = null;
            this._valueRangeContainer.style.display = 'none';
            this._valueRangeContainer.innerHTML = '';
            this._importBtn.style.display = 'none';
            return;
        }

        // WMS branch: the "parameter" is a synthetic layer descriptor (no
        // numeric range). Skip the probe / value-range row entirely and seed
        // a dummy sub-range so `_updateImportGate` unblocks the Import button.
        if (this._isWmsAdapter()) {
            this._selectedParameter = this._parameters.find((p) => p.id === id) || null;
            this._valueSubRange = { min: 0, max: 1 };
            this._valueRangeContainer.innerHTML = '';
            this._valueRangeContainer.style.display = 'none';
            this._importBtn.style.display = 'block';
            this._importBtn.disabled = false;
            this._refreshActionLabel();
            return;
        }

        // WFS branch: same shape as WMS — the "parameter" wraps a feature
        // type, not a numeric variable. No probe, no value-range row.
        if (this._isWfsAdapter()) {
            this._selectedParameter = this._parameters.find((p) => p.id === id) || null;
            this._valueSubRange = { min: 0, max: 1 };
            this._valueRangeContainer.innerHTML = '';
            this._valueRangeContainer.style.display = 'none';
            this._importBtn.style.display = 'block';
            this._importBtn.disabled = false;
            this._refreshActionLabel();
            return;
        }

        // WCS branch: the "parameter" wraps a coverage. Value range is
        // unknown until GetCoverage + GeoTIFFDecoder complete, so seed a
        // dummy sub-range and unblock Import — the dataset's layer finds the
        // real range when it decodes the coverage.
        if (this._isWcsAdapter()) {
            this._selectedParameter = this._parameters.find((p) => p.id === id) || null;
            this._valueSubRange = { min: 0, max: 1 };
            this._valueRangeContainer.innerHTML = '';
            this._valueRangeContainer.style.display = 'none';
            this._importBtn.style.display = 'block';
            this._importBtn.disabled = false;
            this._refreshActionLabel();
            return;
        }

        // SOS branch: the "parameter" is an observed-property × station
        // bundle. Value range is unknown until the post-import
        // GetObservation fan-out completes; mirror the WCS branch and
        // seed a dummy sub-range so the Import gate unblocks.
        if (this._isSosAdapter()) {
            this._selectedParameter = this._parameters.find((p) => p.id === id) || null;
            this._valueSubRange = { min: 0, max: 1 };
            this._valueRangeContainer.innerHTML = '';
            this._valueRangeContainer.style.display = 'none';
            this._importBtn.style.display = 'block';
            this._importBtn.disabled = false;
            this._refreshActionLabel();
            return;
        }

        // CMEMS branch: the "parameter" wraps an STAC Item variable; v1
        // delegates rendering to the WMS overlay pipeline so the
        // value-range row is always suppressed. Seed the dummy range
        // like the WMS/WFS/WCS/SOS paths above.
        if (this._isCmemsAdapter()) {
            this._selectedParameter = this._parameters.find((p) => p.id === id) || null;
            this._valueSubRange = { min: 0, max: 1 };
            this._valueRangeContainer.innerHTML = '';
            this._valueRangeContainer.style.display = 'none';
            this._importBtn.style.display = 'block';
            this._importBtn.disabled = false;
            this._refreshActionLabel();
            return;
        }

        // REST API branch: preset queries import directly; custom shows
        // dynamic query fields. No value-range probe.
        if (this._isRestAdapter()) {
            this._selectedParameter = this._parameters.find((p) => p.id === id) || null;
            this._valueSubRange = { min: 0, max: 1 };
            this._valueRangeContainer.innerHTML = '';
            this._valueRangeContainer.style.display = 'none';
            this._restQueryContainer?.remove();
            this._restQueryContainer = null;

            if (this._selectedParameter?.isCustom) {
                this._buildRestQueryFields(this._selectedParameter.queryFields);
            }

            this._importBtn.style.display = 'block';
            this._importBtn.disabled = false;
            this._refreshActionLabel();
            return;
        }
        // Phase C1: the "Currents (u, v)" pseudo-option has no matching entry
        // in `this._parameters` — resolve it to the synthetic descriptor.
        this._selectedParameter =
            id === CURRENTS_UV_PSEUDO_ID
                ? this._buildCurrentsPseudoParam()
                : this._parameters.find((p) => p.id === id) || null;
        this._importBtn.style.display = 'block';

        // Kick the auto-probe when actual_range is missing AND we haven't
        // already resolved it on a prior visit to this parameter. Probe runs
        // async; the value-range row renders in a "probing" state in the
        // meantime, and `_importBtn` stays disabled via `_updateImportGate`.
        const param = this._selectedParameter;
        const ext = this._extents;
        const needsProbe =
            param &&
            !(param.range && param.range.length === 2) &&
            !this._getProbeCacheEntry(param) &&
            this._selectedServer &&
            this._selectedDataset &&
            !!ext?.lat &&
            !!ext?.lon;
        if (needsProbe) {
            this._probeState = 'probing';
        }

        this._buildValueRangeRow();
        this._updateImportGate();
        this._refreshActionLabel();
        this._updateVoxelEstimate();

        if (needsProbe) {
            void this._runProbeForParameter(param);
        }
    }

    /**
     * Fire a coarse-stride extent probe for `param` and, on success, seed
     * the panel's probe cache so `_buildValueRangeRow` renders a full
     * slider. On probe failure, falls through to `_heuristicRangeForParam`;
     * if that also returns null, leaves the row in manual-entry mode so
     * the user can type bounds themselves. The probe is abortable via the
     * shared `_probeLoader` — used to cancel when the user changes
     * parameter mid-flight.
     * @private
     */
    async _runProbeForParameter(param) {
        const paramId = param.id;
        // Snapshot the cache key at probe-fire time so a mid-flight server or
        // dataset switch can't land this probe's result under a sibling's
        // key. Same-paramId collisions across servers are common (water_temp,
        // salinity) — `_resetFrom` aborts the loader, but a probe that
        // resolves in the same tick as the abort could still reach the write
        // path. Keep the captured key as the only legal write target.
        const probeKey = this._probeCacheKey(param);
        const isStale = () =>
            !this._selectedParameter ||
            this._selectedParameter.id !== paramId ||
            this._probeCacheKey(param) !== probeKey;
        // Snapshot the loader set by _probeParameterExtents's sync prelude so
        // the finally block only clears `_probeLoader` if it's still ours — a
        // rapid param-switch could have already replaced it with a newer probe.
        const probePromise = this._probeParameterExtents(param);
        const ownLoader = this._probeLoader;
        try {
            const probed = await probePromise;
            if (isStale()) return;
            if (probed) {
                this._setProbeCacheEntry(param, {
                    range: [probed.min, probed.max],
                    fromHeuristic: false,
                    ts: Date.now(),
                });
                this._probeState = null;
                this._buildValueRangeRow();
                this._updateImportGate();
                this._setStatus(
                    `Probed extents: ${probed.min.toFixed(2)} .. ${probed.max.toFixed(2)}${
                        param.units ? ' ' + param.units : ''
                    }`,
                    'info'
                );
                return;
            }
            const heuristic = _heuristicRangeForParam(param);
            if (isStale()) return;
            if (heuristic) {
                this._setProbeCacheEntry(param, {
                    range: [heuristic.min, heuristic.max],
                    fromHeuristic: true,
                    ts: Date.now(),
                });
                this._probeState = null;
                this._buildValueRangeRow();
                this._updateImportGate();
                this._setStatus(
                    `Probe unavailable — using oceanographic heuristic [${heuristic.min}..${heuristic.max}]`,
                    'warn'
                );
                return;
            }
            this._probeState = null;
            this._buildValueRangeRow();
            this._updateImportGate();
        } catch (err) {
            if (err?.name === 'AbortError' || isStale()) return;
            log.warn(`Probe orchestration failed for ${paramId}: ${err?.message || err}`);
            const heuristic = _heuristicRangeForParam(param);
            if (isStale()) return;
            if (heuristic) {
                this._setProbeCacheEntry(param, {
                    range: [heuristic.min, heuristic.max],
                    fromHeuristic: true,
                    ts: Date.now(),
                });
            }
            this._probeState = null;
            this._buildValueRangeRow();
            this._updateImportGate();
            if (heuristic) {
                this._setStatus(
                    `Probe failed — using oceanographic heuristic [${heuristic.min}..${heuristic.max}]`,
                    'warn'
                );
            } else {
                this._setStatus(`Probe failed (${err?.message || err}) — enter min/max manually`, 'warn');
            }
        } finally {
            if (this._probeLoader === ownLoader) this._probeLoader = null;
        }
    }

    // ───────────────────────────────────────────────────────────────────
    // Phase 3 — shared cache helpers (depth-coord + probe results)
    // ───────────────────────────────────────────────────────────────────

    /**
     * Fetch the depth coordinate axis for `datasetId`, memoised per-panel
     * so that probe and stream paths don't each incur a `.json?depth` GET.
     * Takes the caller's loader so the fetch participates in the caller's
     * abort contract (probe aborts via `_probeLoader`, stream via
     * `_streamLoader`); the cache outlives the loader's disposal.
     * @param {string} datasetId
     * @param {ERDDAPStreamLoader} loader
     * @returns {Promise<number[]>}
     * @private
     */
    async _getDepthCoord(datasetId, loader) {
        if (this._depthCoordCache.has(datasetId)) {
            const cached = this._depthCoordCache.get(datasetId);
            log.info(`Depth coord cache hit for ${datasetId} (${cached.length} levels)`);
            return cached;
        }
        const values = await loader.fetchCoordinate(this._selectedServer, datasetId, 'depth');
        // Guard against poisoning the cache with a transient empty / null
        // response — the caller's error message ("No depth levels match")
        // still fires, but the next attempt gets a real retry.
        if (Array.isArray(values) && values.length > 0) {
            this._depthCoordCache.set(datasetId, values);
        }
        return values;
    }

    /**
     * Build the probe-cache key for the current server+dataset+param
     * triple, or null if any piece is missing. Callers treat null as
     * "no cache" — Map lookups with undefined keys are technically
     * legal but would collide across mis-configured states.
     * @private
     */
    _probeCacheKey(param) {
        if (!this._selectedServer || !this._selectedDataset?.id || !param?.id) return null;
        return `${this._selectedServer}|${this._selectedDataset.id}|${param.id}`;
    }

    /** @private */
    _getProbeCacheEntry(param) {
        const key = this._probeCacheKey(param);
        return key ? this._probeCache.get(key) || null : null;
    }

    /** @private */
    _setProbeCacheEntry(param, entry) {
        const key = this._probeCacheKey(param);
        if (!key) return;
        this._probeCache.set(key, entry);
    }

    /**
     * Issue the coarse-stride probe request itself. Picks 1 time slice (time-
     * axis midpoint), the surface depth level (index 0), and a ~30×30 sample
     * lat/lon stride so the response stays in the low-KB range. Requires
     * `_extents.lat` + `_extents.lon` — the caller (`_canProbeParameter`)
     * pre-checks this, so the function trusts the state.
     *
     * Returns null when the probe response is too sparse (<50 finite samples)
     * or when the finite-value span collapses (max <= min). Network / HTTP
     * errors propagate as rejections so the orchestrator can log + fall back
     * to the heuristic cleanly.
     *
     * @param {Object} param - Selected ERDDAP parameter descriptor.
     * @returns {Promise<{min: number, max: number} | null>}
     * @private
     */
    async _probeParameterExtents(param) {
        // Fast-fail retry budget — a probe is transparent background work, not
        // a user-initiated stream, so we prefer a 2-3 s failure that falls
        // through to the heuristic over the default 60 s exponential-backoff
        // loop in `_fetchWithRetry`.
        const loader = _createStreamLoader(this._adapter, this._loaderOptions({ maxRetries: 1, backoffBaseMs: 1000 }));
        this._probeLoader = loader;

        // Representative time: midpoint of the dataset's time axis, or the
        // min bound if midpoint isn't parseable, or "now" as last-ditch.
        let timeISO = this._extents.time?.min || new Date().toISOString();
        if (this._extents.time?.min && this._extents.time?.max) {
            const tMinMs = new Date(this._extents.time.min).getTime();
            const tMaxMs = new Date(this._extents.time.max).getTime();
            if (Number.isFinite(tMinMs) && Number.isFinite(tMaxMs) && tMaxMs >= tMinMs) {
                timeISO = new Date((tMinMs + tMaxMs) / 2).toISOString();
            }
        }

        const axes = this._canonicalInfo?.axes || {};
        const latAscending = axes.lat?.ascending ?? true;
        const lonAscending = axes.lon?.ascending ?? true;
        const depthAscending = axes.depth?.ascending ?? true;

        // Resolve surface depth when a depth axis exists. We fetch the
        // coordinate list so we can anchor `depthMin == depthMax == depth[0]`
        // (the true surface level). If the fetch fails, fall back to the
        // canonical extent's shallowest bound — not as precise but still
        // inside the axis range.
        let depthMin;
        let depthMax;
        if (this._extents.depth) {
            try {
                const depthValues = await this._getDepthCoord(this._selectedDataset.id, loader);
                const surface = depthValues?.[0];
                if (Number.isFinite(surface)) {
                    depthMin = surface;
                    depthMax = surface;
                }
            } catch (err) {
                if (err?.name === 'AbortError') throw err;
                log.warn(`Probe: depth coord fetch failed (${err.message}); using extent fallback`);
            }
            if (depthMin === undefined) {
                // Axis exists but coord fetch failed — pin both ends to
                // whichever bound is shallowest in the canonical extent.
                const dLo = Math.min(this._extents.depth.min, this._extents.depth.max);
                depthMin = dLo;
                depthMax = dLo;
            }
        }

        // Coarse lat/lon stride — aim for ~30×30 samples across the dataset's
        // native extent. Stays well under the 20 MB single-request budget.
        const latDeg = Math.abs(this._extents.lat.max - this._extents.lat.min) || NATIVE_GRID_DEG;
        const lonDeg = Math.abs(this._extents.lon.max - this._extents.lon.min) || NATIVE_GRID_DEG;
        const nLat = Math.max(1, Math.round(latDeg / NATIVE_GRID_DEG));
        const nLon = Math.max(1, Math.round(lonDeg / NATIVE_GRID_DEG));
        const latStride = Math.max(1, Math.floor(nLat / 30));
        const lonStride = Math.max(1, Math.floor(nLon / 30));

        const result = await loader.probeMinMax({
            serverUrl: this._selectedServer,
            datasetId: this._selectedDataset.id,
            variable: param.id,
            timeISO,
            depthMin,
            depthMax,
            depthStride: 1,
            latMin: this._extents.lat.min,
            latMax: this._extents.lat.max,
            lonMin: this._extents.lon.min,
            lonMax: this._extents.lon.max,
            latStride,
            lonStride,
            latAscending,
            lonAscending,
            depthAscending,
        });

        if (!result) return null;
        return { min: result.min, max: result.max };
    }

    /** Detect whether the current selection can be streamed as gridded data. */
    _isStreamable() {
        if (!this._selectedParameter || !this._extents) return false;
        // WMS imports a raster overlay — never streams numeric data.
        if (this._isWmsAdapter()) return false;
        // WFS imports a GeoJSON vector overlay — never streams either.
        if (this._isWfsAdapter()) return false;
        // WCS delivers one binary blob via GetCoverage + GeoTIFFDecoder,
        // bypassing the numeric stream loaders entirely.
        if (this._isWcsAdapter()) return false;
        // SOS delivers per-station timeseries via GetObservation,
        // bypassing the numeric stream loaders entirely.
        if (this._isSosAdapter()) return false;
        // CMEMS delegates to the WMS overlay pipeline — no numeric stream.
        if (this._isCmemsAdapter()) return false;
        // REST API fetches pre-built responses — no numeric streaming.
        if (this._isRestAdapter()) return false;
        const hasLat = !!this._extents.lat;
        const hasLon = !!this._extents.lon;
        if (!hasLat || !hasLon) return false;
        // Phase C1: the (u, v) pseudo-parameter always streams as surface
        // currents — S-111 renderer consumes one cell per surface point.
        if (this._selectedParameter.id === CURRENTS_UV_PSEUDO_ID) return 'currents';
        return this._extents.depth ? 'volume' : 'surface';
    }

    /**
     * Build the loader-options bag from the panel's current canonical info.
     * Time-axis epoch + unit anchors (parsed by DASParser from CF time-units
     * strings) are forwarded so the loader can convert raw numeric time
     * values to Unix ms — without them, HYCOM-style "hours since 2000-01-01"
     * coordinates collapse to 1970 and break both the time-density graph
     * and `_resolveTimeIndex`. Caller-supplied options merge on top.
     * @private
     */
    _loaderOptions(extra = {}) {
        const t = this._canonicalInfo?.axes?.time;
        const opts = { ...extra };
        if (t && Number.isFinite(t.timeEpochMs) && Number.isFinite(t.timeUnitMs)) {
            opts.timeAxis = { timeEpochMs: t.timeEpochMs, timeUnitMs: t.timeUnitMs };
        }
        if (this._authHeaders) opts.authHeaders = this._authHeaders;
        return opts;
    }

    /**
     * Prompt for credentials (or reuse cached ones) and wire auth headers
     * onto the adapter instance. Returns true when headers are ready.
     * @private
     */
    async _ensureAuthHeaders(serviceId) {
        if (!credentialManager.hasCredentials(serviceId)) {
            const creds = await credentialManager.promptForCredentials(serviceId, () =>
                CredentialDialog.show({
                    title: 'Sign in — Copernicus Marine',
                    message: 'Enter your Copernicus Marine Service credentials.',
                })
            );
            if (!creds) return false;
        }
        const authValue = credentialManager.buildBasicAuthHeader(serviceId);
        if (!authValue) return false;
        this._authHeaders = { Authorization: authValue };
        if (this._adapter) this._adapter.authHeaders = this._authHeaders;
        return true;
    }

    /** @private — true when the active protocol adapter is WMS. */
    _isWmsAdapter() {
        return this._adapter?.name === 'WMS';
    }

    /** @private — true when the active protocol adapter is WFS. */
    _isWfsAdapter() {
        return this._adapter?.name === 'WFS';
    }

    /** @private — true when the active protocol adapter is WCS. */
    _isWcsAdapter() {
        return this._adapter?.name === 'WCS';
    }

    /** @private — true when the active protocol adapter is SOS. */
    _isSosAdapter() {
        return this._adapter?.name === 'SOS';
    }

    /** @private — true when the active protocol adapter is CMEMS. */
    _isCmemsAdapter() {
        return this._adapter?.name === 'CMEMS';
    }

    /** @private — true when the active protocol adapter is REST API. */
    _isRestAdapter() {
        return this._adapter?.name === 'REST API';
    }

    /**
     * Update the action button label based on streamability and mode.
     * Re-access mode (Outliner dblclick on a streamed dataset) always
     * labels the button "Apply" — the subset/superset diff is deferred
     * until click so the user can freely modify cascade rows.
     */
    _refreshActionLabel() {
        if (this._reaccessDataset) {
            this._importBtn.textContent = 'Apply';
            return;
        }
        if (this._isWmsAdapter()) {
            this._importBtn.textContent = 'Import Overlay';
            return;
        }
        if (this._isWfsAdapter()) {
            this._importBtn.textContent = 'Import Features';
            return;
        }
        if (this._isWcsAdapter()) {
            this._importBtn.textContent = 'Import Coverage';
            return;
        }
        if (this._isSosAdapter()) {
            this._importBtn.textContent = 'Import Stations';
            return;
        }
        if (this._isCmemsAdapter()) {
            this._importBtn.textContent = 'Import';
            return;
        }
        if (this._isRestAdapter()) {
            this._importBtn.textContent = 'Fetch & Import';
            return;
        }
        const kind = this._isStreamable();
        if (kind === 'volume') this._importBtn.textContent = 'Stream Volume';
        else if (kind === 'surface') this._importBtn.textContent = 'Stream Surface';
        else if (kind === 'currents') this._importBtn.textContent = 'Stream Currents';
        else this._importBtn.textContent = 'Import Dataset';
    }

    // ───────────────────────────────────────────────────────────────────
    // Value Range Sub-Slider
    // ───────────────────────────────────────────────────────────────────

    /**
     * Build the Value Range row for the current parameter. Shows a paired
     * min/max slider over the parameter's actual_range, with text inputs
     * that allow manual entry. Selection is stored in `this._valueSubRange`
     * and written into dataMetadata.valueRange at import/stream time.
     *
     * Three render states:
     *   1. `_probeState === 'probing'` → spinner overlay, inputs disabled.
     *   2. Known range (from `param.range`, or the panel's probe cache
     *      seeded by a successful probe or heuristic fallback) → full
     *      slider UX.
     *   3. No range and no probe in flight → manual-entry inputs; Import
     *      stays disabled until the user types valid min/max.
     * @private
     */
    _buildValueRangeRow() {
        this._valueRangeContainer.innerHTML = '';
        const param = this._selectedParameter;
        if (!param) {
            this._valueSubRange = null;
            this._valueRangeContainer.style.display = 'none';
            return;
        }
        this._valueRangeContainer.style.display = 'block';

        // Probing state — show spinner overlay + title only, no slider.
        if (this._probeState === 'probing') {
            this._renderValueRangeProbingOverlay();
            return;
        }

        // Resolve effective range: explicit `param.range` wins, then the
        // cached probe/heuristic seed, else null (→ manual entry).
        const explicitRange =
            param.range &&
            param.range.length === 2 &&
            Number.isFinite(param.range[0]) &&
            Number.isFinite(param.range[1])
                ? param.range
                : null;
        const cached = !explicitRange ? this._getProbeCacheEntry(param) : null;
        const probedRange =
            cached &&
            Array.isArray(cached.range) &&
            cached.range.length === 2 &&
            Number.isFinite(cached.range[0]) &&
            Number.isFinite(cached.range[1])
                ? cached.range
                : null;
        const range = explicitRange || probedRange;
        const unit = param.units || '';
        // Initial selection — full actual_range when known, else null/null
        // and the caller must enter bounds manually.
        this._valueSubRange = range ? { min: range[0], max: range[1] } : { min: null, max: null };

        // ── Title: "Value Range (<units>)" + provenance badge ──
        const title = document.createElement('div');
        title.className = 'rds-value-range-title';
        title.textContent = `Value Range${unit ? ` (${unit})` : ''}`;
        if (probedRange) {
            const badge = document.createElement('span');
            badge.className = 'rds-value-range-source';
            badge.textContent = cached?.fromHeuristic ? ' — heuristic' : ' — probed';
            title.appendChild(badge);
        }
        this._valueRangeContainer.appendChild(title);

        const row = document.createElement('div');
        row.className = 'rds-extent-row';

        const header = document.createElement('div');
        header.className = 'rds-extent-header';
        const labelSpan = document.createElement('span');
        labelSpan.className = 'rds-extent-label';
        labelSpan.textContent = 'Selection';
        const valueSpan = document.createElement('span');
        valueSpan.className = 'rds-extent-value';
        header.appendChild(labelSpan);
        header.appendChild(valueSpan);
        row.appendChild(header);

        const controls = document.createElement('div');
        controls.className = 'rds-extent-controls';

        const minInput = document.createElement('input');
        minInput.type = 'text';
        minInput.className = 'rds-extent-input';
        controls.appendChild(minInput);

        const sliderWrap = document.createElement('div');
        sliderWrap.className = 'rds-extent-slider-wrap';
        const track = document.createElement('div');
        track.className = 'rds-extent-track';
        const rangeFill = document.createElement('div');
        rangeFill.className = 'rds-extent-range-fill';
        const minSlider = document.createElement('input');
        minSlider.type = 'range';
        minSlider.className = 'rds-extent-slider rds-slider-min';
        const maxSlider = document.createElement('input');
        maxSlider.type = 'range';
        maxSlider.className = 'rds-extent-slider rds-slider-max';
        sliderWrap.appendChild(track);
        sliderWrap.appendChild(rangeFill);
        sliderWrap.appendChild(minSlider);
        sliderWrap.appendChild(maxSlider);
        controls.appendChild(sliderWrap);

        const maxInput = document.createElement('input');
        maxInput.type = 'text';
        maxInput.className = 'rds-extent-input';
        controls.appendChild(maxInput);

        row.appendChild(controls);
        this._valueRangeContainer.appendChild(row);

        const fmt = (n) => {
            if (n == null || !Number.isFinite(n)) return '';
            const abs = Math.abs(n);
            const digits = abs >= 100 ? 2 : abs >= 10 ? 2 : 3;
            return parseFloat(n.toFixed(digits)).toString();
        };

        if (range) {
            // Known actual_range — full slider UX.
            const step = (range[1] - range[0]) / 500 || 0.01;
            for (const s of [minSlider, maxSlider]) {
                s.min = String(range[0]);
                s.max = String(range[1]);
                s.step = String(step);
            }
            minSlider.value = String(range[0]);
            maxSlider.value = String(range[1]);
            const minStep = step;

            const refresh = () => {
                const lo = this._valueSubRange.min;
                const hi = this._valueSubRange.max;
                const span = range[1] - range[0] || 1;
                const pctLo = ((lo - range[0]) / span) * 100;
                const pctHi = ((hi - range[0]) / span) * 100;
                rangeFill.style.left = pctLo + '%';
                rangeFill.style.width = pctHi - pctLo + '%';
                minSlider.value = String(lo);
                maxSlider.value = String(hi);
                minInput.value = fmt(lo);
                maxInput.value = fmt(hi);
                valueSpan.textContent = `${fmt(lo)}${unit} \u2013 ${fmt(hi)}${unit}`;
                this._onValueSubRangeChanged();
            };

            minSlider.addEventListener('input', () => {
                let v = parseFloat(minSlider.value);
                const hi = this._valueSubRange.max;
                if (v > hi - minStep) v = hi - minStep;
                this._valueSubRange.min = v;
                refresh();
            });
            maxSlider.addEventListener('input', () => {
                let v = parseFloat(maxSlider.value);
                const lo = this._valueSubRange.min;
                if (v < lo + minStep) v = lo + minStep;
                this._valueSubRange.max = v;
                refresh();
            });

            const commit = (which) => {
                const isMin = which === 'min';
                const input = isMin ? minInput : maxInput;
                const label = isMin ? 'Min' : 'Max';
                const raw = input.value.trim();
                const v = parseFloat(raw);
                if (!Number.isFinite(v)) {
                    PrismDialog.showWarning(
                        'Invalid Value',
                        `"${raw}" is not a number. Reverting ${label.toLowerCase()} to ` +
                            `${fmt(this._valueSubRange[which])}${unit}.`
                    );
                    refresh();
                    return;
                }
                if (v < range[0] || v > range[1]) {
                    PrismDialog.showWarning(
                        'Value Outside Parameter Range',
                        `${label} = ${fmt(v)}${unit} is outside ${param.id}'s actual range ` +
                            `[${fmt(range[0])}${unit}, ${fmt(range[1])}${unit}]. Reverting.`
                    );
                    refresh();
                    return;
                }
                const other = isMin ? this._valueSubRange.max : this._valueSubRange.min;
                const crosses = isMin ? v >= other : v <= other;
                if (crosses) {
                    const rel = isMin ? 'less than max' : 'greater than min';
                    PrismDialog.showWarning(
                        'Handles Cannot Cross',
                        `${label} (${fmt(v)}${unit}) must be ${rel} (${fmt(other)}${unit}). Reverting.`
                    );
                    refresh();
                    return;
                }
                this._valueSubRange[which] = v;
                refresh();
            };

            minInput.addEventListener('change', () => commit('min'));
            minInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') commit('min');
            });
            maxInput.addEventListener('change', () => commit('max'));
            maxInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') commit('max');
            });

            refresh();
        } else {
            // Missing actual_range — sliders hidden, inputs only.
            sliderWrap.style.display = 'none';
            minInput.placeholder = 'min';
            maxInput.placeholder = 'max';
            minInput.value = '';
            maxInput.value = '';
            valueSpan.textContent = 'manual entry required';
            valueSpan.style.color = '#f5a742';

            const commit = () => {
                const rawLo = minInput.value.trim();
                const rawHi = maxInput.value.trim();
                const vLo = parseFloat(rawLo);
                const vHi = parseFloat(rawHi);
                if (Number.isFinite(vLo)) this._valueSubRange.min = vLo;
                else this._valueSubRange.min = null;
                if (Number.isFinite(vHi)) this._valueSubRange.max = vHi;
                else this._valueSubRange.max = null;
                if (
                    Number.isFinite(this._valueSubRange.min) &&
                    Number.isFinite(this._valueSubRange.max) &&
                    this._valueSubRange.max > this._valueSubRange.min
                ) {
                    valueSpan.textContent = `${fmt(this._valueSubRange.min)}${unit} \u2013 ${fmt(
                        this._valueSubRange.max
                    )}${unit}`;
                    valueSpan.style.color = '';
                } else {
                    valueSpan.textContent = 'manual entry required';
                    valueSpan.style.color = '#f5a742';
                }
                this._onValueSubRangeChanged();
            };

            minInput.addEventListener('change', commit);
            minInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') commit();
            });
            maxInput.addEventListener('change', commit);
            maxInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') commit();
            });
        }
    }

    /**
     * Called whenever `_valueSubRange` changes via slider or text input.
     * Re-evaluates the Import-button gate.
     * @private
     */
    _onValueSubRangeChanged() {
        this._updateImportGate();
    }

    /**
     * Render the probing overlay — a spinner + "Probing extents…" message
     * shown while the auto-probe is in flight for a parameter missing
     * actual_range metadata.
     * @private
     */
    _renderValueRangeProbingOverlay() {
        const unit = this._selectedParameter?.units || '';
        const title = document.createElement('div');
        title.className = 'rds-value-range-title';
        title.textContent = `Value Range${unit ? ` (${unit})` : ''}`;
        this._valueRangeContainer.appendChild(title);

        const row = document.createElement('div');
        row.className = 'rds-extent-row rds-value-range-probing';
        row.style.cssText =
            'display: flex; align-items: center; gap: 8px; color: #8aa0c0; ' +
            'font-size: 11px; font-style: italic; padding: 6px 2px;';

        const spinner = document.createElement('div');
        spinner.style.cssText =
            'width: 12px; height: 12px; border: 2px solid #333; border-top-color: #4fc3f7; ' +
            'border-radius: 50%; flex-shrink: 0; animation: rds-spin 0.6s linear infinite;';
        row.appendChild(spinner);

        const label = document.createElement('span');
        label.textContent = 'Probing extents…';
        row.appendChild(label);

        this._valueRangeContainer.appendChild(row);
    }

    /**
     * Resolve the (actual) data range for the selected parameter. Preference
     * order:
     *   1. `param.range`     — ERDDAP-reported actual_range (authoritative).
     *   2. probe-cache entry — probe or heuristic seed (panel-owned Map).
     *   3. `_valueSubRange`  — user-entered manual bounds (only when both
     *                          metadata AND probe are absent).
     * Keeping (2) ahead of (3) preserves the actualRange/valueRange split:
     * narrowing the sub-slider shrinks the gradient window, not the
     * quantisation envelope.
     * @returns {{min: number, max: number} | null}
     * @private
     */
    _resolveActualRange() {
        const p = this._selectedParameter;
        if (!p) return null;
        if (p.range && p.range.length === 2 && Number.isFinite(p.range[0]) && Number.isFinite(p.range[1])) {
            return { min: p.range[0], max: p.range[1] };
        }
        const cached = this._getProbeCacheEntry(p);
        if (
            cached &&
            Array.isArray(cached.range) &&
            cached.range.length === 2 &&
            Number.isFinite(cached.range[0]) &&
            Number.isFinite(cached.range[1])
        ) {
            return { min: cached.range[0], max: cached.range[1] };
        }
        const sub = this._valueSubRange;
        if (sub && Number.isFinite(sub.min) && Number.isFinite(sub.max) && sub.max > sub.min) {
            return { min: sub.min, max: sub.max };
        }
        return null;
    }

    /**
     * Enable/disable the Import button based on whether a valid value range
     * is available (either from actual_range or from manual entry). Status
     * line echoes the reason when disabled.
     * @private
     */
    _updateImportGate() {
        if (!this._selectedParameter) return;
        const probing = this._probeState === 'probing';
        const sub = this._valueSubRange;
        const valid = !probing && sub && Number.isFinite(sub.min) && Number.isFinite(sub.max) && sub.max > sub.min;
        this._importBtn.disabled = !valid;
        if (probing) {
            this._setStatus('Probing parameter extents…', 'info');
        } else if (!valid && !this._selectedParameter.range && !this._getProbeCacheEntry(this._selectedParameter)) {
            this._setStatus('Parameter metadata lacks value extents — enter min/max manually', 'warn');
        }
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
            'color: #aaaaff; font-size: 11px; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 8px;';
        title.textContent = 'Geographic Extents / Strides';
        this._extentsContainer.appendChild(title);

        // "Snap to data viewport" checkbox — tracks the 3D viewport's
        // geographic bounds in real time during pan/zoom.
        if (ext.lat || ext.lon) {
            const snapRow = document.createElement('div');
            snapRow.style.cssText =
                'display: flex; align-items: center; gap: 6px; margin-bottom: 8px; user-select: none;';
            const snapCb = document.createElement('input');
            snapCb.type = 'checkbox';
            snapCb.checked = this._snapToViewport;
            snapCb.id = 'rds-snap-viewport';
            snapCb.style.cssText = 'accent-color: #6688ff; cursor: pointer; margin: 0;';
            const snapLabel = document.createElement('label');
            snapLabel.htmlFor = 'rds-snap-viewport';
            snapLabel.style.cssText = 'color: #c0c0c0; font-size: 11px; cursor: pointer;';
            snapLabel.textContent = 'Snap to data viewport';
            snapRow.appendChild(snapCb);
            snapRow.appendChild(snapLabel);
            this._extentsContainer.appendChild(snapRow);
            snapCb.addEventListener('change', () => {
                this._snapToViewport = snapCb.checked;
                if (this._snapToViewport) this._onViewportSnap();
            });
        }

        this._extentValues = {};
        this._extentRefreshers = {};

        // Re-access seed (consumed once, then cleared). When present, the
        // Outliner's dblclick flow has opened the panel to reconfigure a
        // streamed dataset — we prefill from its stored query instead of
        // the viewport ROI and skip stride auto-tuning so the user's prior
        // strides survive the rebuild. Depth is seeded too (ROI never
        // covers the depth axis).
        const seed = this._reaccessSeed;
        this._reaccessSeed = null;

        // Prefill lat/lon with the current viewport ROI (clipped to the
        // dataset's native extents). Depth stays at full extent — the user
        // picks a depth range independently of the 2D viewport. When the
        // viewport isn't available (e.g. headless boot), initMin/initMax
        // fall through to the dataset's full extent.
        const roiLat = seed?.extents?.lat
            ? [seed.extents.lat.min, seed.extents.lat.max]
            : this._clipRoi(this._viewportRoi?.lat, ext.lat);
        const roiLon = seed?.extents?.lon
            ? [seed.extents.lon.min, seed.extents.lon.max]
            : this._clipRoi(this._viewportRoi?.lon, ext.lon);
        const roiDepth = seed?.extents?.depth ? [seed.extents.depth.min, seed.extents.depth.max] : null;

        if (seed?.strides) {
            // Reuse the dataset's prior strides verbatim; skip auto-tune.
            this._strides = { ...this._strides, ...seed.strides };
        } else {
            // Auto-tune default strides based on ROI fraction of the full extent.
            // A tiny ROI (Cyprus ≈5° × 5°) deserves stride=1 (full res) so the
            // user doesn't get a coarse texture by default; a wide ROI keeps the
            // existing defaults (lat:4, lon:4). Hook runs BEFORE _addExtentRow
            // reads this._strides[key] for the stride-input initial value.
            this._autoTuneStrides(roiLat, ext.lat, 'lat');
            this._autoTuneStrides(roiLon, ext.lon, 'lon');
        }

        if (ext.lat) {
            this._addExtentRow(
                this._extentsContainer,
                'Latitude',
                'lat',
                ext.lat.min,
                ext.lat.max,
                '\u00b0',
                roiLat ? { initMin: roiLat[0], initMax: roiLat[1] } : null
            );
        }
        if (ext.lon) {
            this._addExtentRow(
                this._extentsContainer,
                'Longitude',
                'lon',
                ext.lon.min,
                ext.lon.max,
                '\u00b0',
                roiLon ? { initMin: roiLon[0], initMax: roiLon[1] } : null
            );
        }
        if (ext.depth) {
            this._addExtentRow(
                this._extentsContainer,
                'Depth',
                'depth',
                ext.depth.min,
                ext.depth.max,
                'm',
                roiDepth ? { initMin: roiDepth[0], initMax: roiDepth[1] } : null
            );
        }
    }

    /**
     * Read the caller's current viewport geographic bounds. Returns
     * `{ lon: [min,max], lat: [min,max] }` or null if the viewport isn't
     * available (e.g. panel opened before init completes).
     * @private
     */
    _deriveViewportRoi() {
        const vm = window.APP?.viewportManager;
        if (!vm?.sourceRegion || typeof vm.xToLon !== 'function') return null;
        const sr = vm.sourceRegion;
        if (!Number.isFinite(sr.sizeX) || !Number.isFinite(sr.sizeY)) return null;
        // Match updateMeshScale's convention: yToLat(offsetY) is the MAX lat.
        const lonMin = vm.xToLon(sr.offsetX);
        const lonMax = vm.xToLon(sr.offsetX + sr.sizeX - 1);
        const latMax = vm.yToLat(sr.offsetY);
        const latMin = vm.yToLat(sr.offsetY + sr.sizeY - 1);
        if (![lonMin, lonMax, latMin, latMax].every(Number.isFinite)) return null;
        return { lon: [lonMin, lonMax], lat: [latMin, latMax] };
    }

    /** Clip an ROI tuple to the dataset's extent; null if no overlap. */
    _clipRoi(roi, ext) {
        if (!roi || !ext) return null;
        const lo = Math.max(ext.min, Math.min(roi[0], roi[1]));
        const hi = Math.min(ext.max, Math.max(roi[0], roi[1]));
        if (hi <= lo) return null; // no overlap — let user pick from full extent
        return [lo, hi];
    }

    /**
     * Lower the default stride for a given axis when the ROI covers a small
     * fraction of the full extent. Rationale: the "4 4 1" defaults target a
     * full-world NCOM subset; requesting Cyprus at stride=4 would produce a
     * ~10×10 voxel slab which loses all fine structure. When the ROI is
     * <25% of the extent, we drop to stride=1 for that axis.
     * @private
     */
    _autoTuneStrides(roi, ext, key) {
        if (!roi || !ext) return;
        const roiSpan = Math.abs(roi[1] - roi[0]);
        const extSpan = Math.abs(ext.max - ext.min);
        if (extSpan <= 0) return;
        if (roiSpan / extSpan < 0.25) {
            this._strides[key] = 1;
        }
    }

    /**
     * Add one extent row: label + value readout + paired range slider
     * (two handles that cannot cross) + editable Min/Max text inputs bounded
     * by the dataset's native extent + an inline stride integer input.
     *
     * Out-of-extent typed values are rejected with a light-orange warning
     * dialog; handle-crossing is blocked with a hard clamp (no dialog).
     *
     * @private
     */
    _addExtentRow(parent, label, key, extentMin, extentMax, unit, initial) {
        const initMin = Number.isFinite(initial?.initMin) ? initial.initMin : extentMin;
        const initMax = Number.isFinite(initial?.initMax) ? initial.initMax : extentMax;
        this._extentValues[key] = { min: initMin, max: initMax };

        const row = document.createElement('div');
        row.className = 'rds-extent-row';

        // Header: label on the left, live "lo – hi" readout on the right.
        const header = document.createElement('div');
        header.className = 'rds-extent-header';
        const labelSpan = document.createElement('span');
        labelSpan.className = 'rds-extent-label';
        labelSpan.textContent = label;
        const valueSpan = document.createElement('span');
        valueSpan.className = 'rds-extent-value';
        header.appendChild(labelSpan);
        header.appendChild(valueSpan);
        row.appendChild(header);

        // Controls: Min input | dual-handle slider | Max input | Stride input
        const controls = document.createElement('div');
        controls.className = 'rds-extent-controls';

        const minInput = document.createElement('input');
        minInput.type = 'text';
        minInput.className = 'rds-extent-input';
        controls.appendChild(minInput);

        const sliderWrap = document.createElement('div');
        sliderWrap.className = 'rds-extent-slider-wrap';
        const track = document.createElement('div');
        track.className = 'rds-extent-track';
        const rangeFill = document.createElement('div');
        rangeFill.className = 'rds-extent-range-fill';
        const minSlider = document.createElement('input');
        minSlider.type = 'range';
        minSlider.className = 'rds-extent-slider rds-slider-min';
        const maxSlider = document.createElement('input');
        maxSlider.type = 'range';
        maxSlider.className = 'rds-extent-slider rds-slider-max';
        const step = (extentMax - extentMin) / 500 || 0.01;
        for (const s of [minSlider, maxSlider]) {
            s.min = String(extentMin);
            s.max = String(extentMax);
            s.step = String(step);
        }
        minSlider.value = String(initMin);
        maxSlider.value = String(initMax);
        sliderWrap.appendChild(track);
        sliderWrap.appendChild(rangeFill);
        sliderWrap.appendChild(minSlider);
        sliderWrap.appendChild(maxSlider);
        controls.appendChild(sliderWrap);

        const maxInput = document.createElement('input');
        maxInput.type = 'text';
        maxInput.className = 'rds-extent-input';
        controls.appendChild(maxInput);

        // Inline stride — integer only, 1..16, per-row (B3).
        const strideWrap = document.createElement('div');
        strideWrap.className = 'rds-stride-wrap';
        const strideLabel = document.createElement('span');
        strideLabel.className = 'rds-stride-label';
        strideLabel.textContent = 'Stride';
        const strideInput = document.createElement('input');
        strideInput.type = 'text';
        strideInput.className = 'rds-stride-input';
        strideInput.value = String(this._strides[key] ?? 1);
        strideInput.title = 'Integer 1–16. Voxel density; 1 = full resolution.';
        strideWrap.appendChild(strideLabel);
        strideWrap.appendChild(strideInput);
        controls.appendChild(strideWrap);

        row.appendChild(controls);
        parent.appendChild(row);

        // Formatters: compact number display (trim trailing zeros).
        const fmt = (n) => {
            const abs = Math.abs(n);
            const digits = abs >= 100 ? 2 : abs >= 10 ? 2 : 3;
            return parseFloat(n.toFixed(digits)).toString();
        };

        // Paint the slider fill + readouts + input values from current state.
        const refresh = () => {
            const lo = this._extentValues[key].min;
            const hi = this._extentValues[key].max;
            const span = extentMax - extentMin || 1;
            const pctLo = ((lo - extentMin) / span) * 100;
            const pctHi = ((hi - extentMin) / span) * 100;
            rangeFill.style.left = pctLo + '%';
            rangeFill.style.width = pctHi - pctLo + '%';
            minSlider.value = String(lo);
            maxSlider.value = String(hi);
            minInput.value = fmt(lo);
            maxInput.value = fmt(hi);
            valueSpan.textContent = `${fmt(lo)}${unit} \u2013 ${fmt(hi)}${unit}`;
            this._updateVoxelEstimate();
        };

        // Slider handles: block crossing with a hard clamp (no dialog — this
        // is a normal interaction, not a validation failure).
        const minStep = step;
        minSlider.addEventListener('input', () => {
            let v = parseFloat(minSlider.value);
            const hi = this._extentValues[key].max;
            if (v > hi - minStep) v = hi - minStep;
            this._extentValues[key].min = v;
            refresh();
        });
        maxSlider.addEventListener('input', () => {
            let v = parseFloat(maxSlider.value);
            const lo = this._extentValues[key].min;
            if (v < lo + minStep) v = lo + minStep;
            this._extentValues[key].max = v;
            refresh();
        });

        // Text inputs: validate on commit (blur + Enter). Out-of-extent or
        // non-numeric values fire the light-orange validation warning and
        // revert. Crossing the opposite handle also reverts + warns.
        const commitMin = () => {
            const raw = minInput.value.trim();
            const v = parseFloat(raw);
            if (!Number.isFinite(v)) {
                PrismDialog.showWarning(
                    'Invalid Value',
                    `"${raw}" is not a number. Reverting ${label} min to ${fmt(this._extentValues[key].min)}${unit}.`
                );
                refresh();
                return;
            }
            if (v < extentMin || v > extentMax) {
                PrismDialog.showWarning(
                    'Value Outside Dataset Extent',
                    `${label} min = ${fmt(v)}${unit} is outside the dataset's native range ` +
                        `[${fmt(extentMin)}${unit}, ${fmt(extentMax)}${unit}]. Reverting.`
                );
                refresh();
                return;
            }
            const hi = this._extentValues[key].max;
            if (v >= hi) {
                PrismDialog.showWarning(
                    'Handles Cannot Cross',
                    `${label} min (${fmt(v)}${unit}) must be less than max (${fmt(hi)}${unit}). Reverting.`
                );
                refresh();
                return;
            }
            this._extentValues[key].min = v;
            refresh();
        };
        const commitMax = () => {
            const raw = maxInput.value.trim();
            const v = parseFloat(raw);
            if (!Number.isFinite(v)) {
                PrismDialog.showWarning(
                    'Invalid Value',
                    `"${raw}" is not a number. Reverting ${label} max to ${fmt(this._extentValues[key].max)}${unit}.`
                );
                refresh();
                return;
            }
            if (v < extentMin || v > extentMax) {
                PrismDialog.showWarning(
                    'Value Outside Dataset Extent',
                    `${label} max = ${fmt(v)}${unit} is outside the dataset's native range ` +
                        `[${fmt(extentMin)}${unit}, ${fmt(extentMax)}${unit}]. Reverting.`
                );
                refresh();
                return;
            }
            const lo = this._extentValues[key].min;
            if (v <= lo) {
                PrismDialog.showWarning(
                    'Handles Cannot Cross',
                    `${label} max (${fmt(v)}${unit}) must be greater than min (${fmt(lo)}${unit}). Reverting.`
                );
                refresh();
                return;
            }
            this._extentValues[key].max = v;
            refresh();
        };

        minInput.addEventListener('change', commitMin);
        minInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') commitMin();
        });
        maxInput.addEventListener('change', commitMax);
        maxInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') commitMax();
        });

        // Stride input: integer 1..16, revert + warn on invalid.
        const commitStride = () => {
            const raw = strideInput.value.trim();
            const v = parseInt(raw, 10);
            if (!Number.isInteger(v) || v < 1 || v > 16 || String(v) !== raw) {
                PrismDialog.showWarning(
                    'Invalid Stride',
                    `"${raw}" is not a valid ${label.toLowerCase()} stride. ` +
                        `Please enter an integer between 1 and 16. Reverting.`
                );
                strideInput.value = String(this._strides[key] ?? 1);
                return;
            }
            this._strides[key] = v;
            this._updateVoxelEstimate();
        };
        strideInput.addEventListener('change', commitStride);
        strideInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') commitStride();
        });

        // Store the refresh function so _onViewportSnap can drive it.
        this._extentRefreshers[key] = refresh;
        refresh();
    }

    /**
     * Called when the 3D viewport changes while "Snap to data viewport" is
     * checked. Reads the current viewport geographic bounds, clips to the
     * dataset's native extents, and pushes the result into the lat/lon
     * sliders + text inputs.
     * @private
     */
    _onViewportSnap() {
        const roi = this._deriveViewportRoi();
        if (!roi) return;
        const ext = this._extents;
        for (const key of ['lat', 'lon']) {
            if (!ext[key] || !this._extentValues[key]) continue;
            const src = key === 'lat' ? roi.lat : roi.lon;
            const clipped = this._clipRoi(src, ext[key]);
            if (clipped) {
                this._extentValues[key].min = clipped[0];
                this._extentValues[key].max = clipped[1];
                if (this._extentRefreshers[key]) this._extentRefreshers[key]();
            }
        }
    }

    // ───────────────────────────────────────────────────────────────────
    // Time Range Controls
    // ───────────────────────────────────────────────────────────────────

    _buildTimeControls() {
        this._timeContainer.innerHTML = '';
        this._timeDensity = null;
        this._timeDensityWidget = null;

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

        // Rainbow density graph with draggable min/max handles — sits BETWEEN
        // the title and the Start/End calendars so the user sees where the
        // data actually lives before picking dates.
        this._timeDensityWidget = this._buildTimeDensityWidget();
        this._timeContainer.appendChild(this._timeDensityWidget.container);

        // Try to parse ERDDAP time values (could be ISO string or epoch)
        const parseTime = (v) => {
            const d = new Date(v);
            return isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
        };

        // Default to a SINGLE INSTANT at the MIDPOINT of [tMin..tMax].
        // The latest-date default biased every test stream toward the end of
        // the time axis, which on NCOM happens to fall in a sparse zone with
        // gappy timestamps. Midpoint is the safer "show me a representative
        // frame" pick — the user can drag handles to expand or relocate.
        const tMinMs = new Date(ext.time.min).getTime();
        const tMaxMs = new Date(ext.time.max).getTime();
        const tMidMs = Number.isFinite(tMinMs) && Number.isFinite(tMaxMs) ? (tMinMs + tMaxMs) / 2 : NaN;
        const midDate = Number.isFinite(tMidMs) ? parseTime(new Date(tMidMs)) : '';
        const startDate = midDate || parseTime(ext.time.max);
        const endDate = startDate;

        // Bounds for date validation (HTML5 min/max + explicit out-of-range warning).
        const minBound = parseTime(ext.time.min);
        const maxBound = parseTime(ext.time.max);

        this._timeStart = this._createDateInput('Start', startDate, { min: minBound, max: maxBound });
        this._timeContainer.appendChild(this._timeStart.container);

        this._timeEnd = this._createDateInput('End', endDate, { min: minBound, max: maxBound });
        this._timeContainer.appendChild(this._timeEnd.container);

        // Wire validation: any change that leaves the dataset's native time
        // range fires a light-orange warning and reverts to the bound.
        this._wireDateValidation(this._timeStart, 'Start', minBound, maxBound);
        this._wireDateValidation(this._timeEnd, 'End', minBound, maxBound);

        // Sync handles ↔ date inputs. Input 'change' → reposition handles.
        // Handle drag → updates inputs directly (wired inside the widget).
        const syncHandles = () => this._positionTimeHandles();
        this._timeStart.input.addEventListener('change', syncHandles);
        this._timeEnd.input.addEventListener('change', syncHandles);
        this._wireTimeDensityHandles();

        // Kick off async fetch of the actual time coordinate — the widget
        // shows a "Loading…" overlay until bins are computed.
        this._loadTimeCoordinateForGraph();
    }

    // ───────────────────────────────────────────────────────────────────
    // Time-Density Graph (zoom-through-time + draggable min/max handles)
    // ───────────────────────────────────────────────────────────────────

    /**
     * Create the DOM scaffold for the rainbow density graph:
     *   [canvas (bins)] + [min handle] + [max handle] + [status overlay]
     * Widget is self-contained — the caller just appends container into flow.
     * @private
     */
    _buildTimeDensityWidget() {
        const container = document.createElement('div');
        container.className = 'rds-tdg-container';

        const canvas = document.createElement('canvas');
        canvas.className = 'rds-tdg-canvas';
        container.appendChild(canvas);

        // Semi-transparent dark-purple overlays flanking the handles —
        // communicate "this portion of the time axis is outside your selection"
        // so the selected window stands out visually.
        const leftOverlay = document.createElement('div');
        leftOverlay.className = 'rds-tdg-overlay rds-tdg-overlay-left';
        container.appendChild(leftOverlay);

        const rightOverlay = document.createElement('div');
        rightOverlay.className = 'rds-tdg-overlay rds-tdg-overlay-right';
        container.appendChild(rightOverlay);

        const minHandle = document.createElement('div');
        minHandle.className = 'rds-tdg-handle rds-tdg-handle-min';
        minHandle.title = 'Drag to set start date';
        container.appendChild(minHandle);

        const maxHandle = document.createElement('div');
        maxHandle.className = 'rds-tdg-handle rds-tdg-handle-max';
        maxHandle.title = 'Drag to set end date';
        container.appendChild(maxHandle);

        const status = document.createElement('div');
        status.className = 'rds-tdg-status';
        status.textContent = 'Loading time axis…';
        container.appendChild(status);

        return { container, canvas, leftOverlay, rightOverlay, minHandle, maxHandle, status };
    }

    /**
     * Async fetch the dataset's full time coordinate and bin it into an array
     * of counts that drives the rainbow graph. Bins with count=0 are marked
     * as gaps (dark band); these trigger a warning in the stream-validator
     * path.
     * @private
     */
    async _loadTimeCoordinateForGraph() {
        const widget = this._timeDensityWidget;
        if (!widget || !this._selectedDataset || !this._selectedServer) return;

        const datasetId = this._selectedDataset.id;
        const serverUrl = this._selectedServer;

        widget.status.textContent = 'Loading time axis…';
        widget.status.style.display = 'flex';

        // Abort any prior in-flight time-coord fetch before starting a new one.
        if (this._timeCoordLoader) this._timeCoordLoader.abort();

        let timestamps;
        try {
            const loader = _createStreamLoader(this._adapter, this._loaderOptions());
            this._timeCoordLoader = loader;
            // Use the loader's own time-aware normalizer so DAP2 axes carrying
            // raw "hours since 2000-01-01" (HYCOM, plain THREDDS) come back as
            // proper Unix milliseconds — naive `new Date(rawNum)` would
            // collapse them all to 1970.
            timestamps = await loader.fetchTimestamps(serverUrl, datasetId);
        } catch (err) {
            if (err.name === 'AbortError') return; // cascade reset; stay silent
            log.warn('Time coordinate fetch failed:', err.message);
            widget.status.textContent = 'Full axis fetch not available on this dataset.';
            PrismDialog.showWarning(
                'Axis Fetch Unavailable',
                'Full axis fetch not available on this dataset. ' +
                    'The time-density graph cannot be drawn, but the start/end date ' +
                    'sliders still work using the dataset’s declared extents.'
            );
            return;
        } finally {
            if (this._timeCoordLoader && !this._timeCoordLoader._abortController) {
                this._timeCoordLoader = null;
            }
        }

        // Verify this fetch is still relevant (user might have changed dataset).
        if (this._timeDensityWidget !== widget) return;

        if (!timestamps.length) {
            widget.status.textContent = 'No timestamps returned by server';
            return;
        }

        const tMin = timestamps[0];
        const tMax = timestamps[timestamps.length - 1];
        if (!(tMax > tMin)) {
            widget.status.textContent = 'Single-timestamp dataset';
            return;
        }

        const nBins = 120;
        const bins = new Uint32Array(nBins);
        const span = tMax - tMin;
        for (const t of timestamps) {
            let b = Math.floor(((t - tMin) / span) * nBins);
            if (b < 0) b = 0;
            else if (b >= nBins) b = nBins - 1;
            bins[b]++;
        }

        this._timeDensity = { timestamps, tMin, tMax, bins, nBins, count: timestamps.length };
        widget.status.style.display = 'none';
        this._renderTimeDensityGraph();
        this._positionTimeHandles();
    }

    /**
     * Paint the canvas with one rainbow bar per bin — hue = density (violet at
     * rare, red at dense), height = density. Empty bins render as a darker
     * band so the user can see gaps at a glance.
     * @private
     */
    _renderTimeDensityGraph() {
        const widget = this._timeDensityWidget;
        const d = this._timeDensity;
        if (!widget || !d) return;

        const canvas = widget.canvas;
        const dpr = window.devicePixelRatio || 1;
        const cw = canvas.clientWidth || 400;
        const ch = canvas.clientHeight || 56;
        canvas.width = Math.round(cw * dpr);
        canvas.height = Math.round(ch * dpr);
        const ctx = canvas.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        ctx.fillStyle = '#141428';
        ctx.fillRect(0, 0, cw, ch);

        let maxCount = 0;
        for (let i = 0; i < d.bins.length; i++) {
            if (d.bins[i] > maxCount) maxCount = d.bins[i];
        }
        if (!maxCount) return;

        const binW = cw / d.nBins;
        for (let i = 0; i < d.nBins; i++) {
            const count = d.bins[i];
            const x = i * binW;
            if (count === 0) {
                // Genuine data gap — neutral grey bar, subtle so the violet
                // "out-of-selection" overlay stays the dominant signal.
                ctx.fillStyle = '#2a2a3a';
                ctx.fillRect(x, ch - 3, Math.max(1, binW), 3);
                continue;
            }
            // Log-scale normalization so a single sparse year doesn't wash out
            // the detail in a densely-packed decade.
            const norm = Math.log(1 + count) / Math.log(1 + maxCount);
            const barH = Math.max(2, norm * ch);
            // Rainbow: violet at low density, red at high density.
            const hue = 280 - norm * 280;
            ctx.fillStyle = `hsl(${hue.toFixed(0)}, 80%, 55%)`;
            ctx.fillRect(x, ch - barH, Math.max(1, binW), barH);
        }
    }

    /**
     * Position the draggable min/max handles to reflect the current date
     * input values. Called on every input change, rebuild, or drag-release.
     * @private
     */
    _positionTimeHandles() {
        const widget = this._timeDensityWidget;
        const d = this._timeDensity;
        if (!widget) return;

        // Need a valid time range to map dates → percent. When density data
        // hasn't loaded yet, fall back to the extent bounds.
        let tMin, tMax;
        if (d) {
            tMin = d.tMin;
            tMax = d.tMax;
        } else {
            const ext = this._extents.time;
            tMin = ext ? new Date(ext.min).getTime() : NaN;
            tMax = ext ? new Date(ext.max).getTime() : NaN;
        }
        if (!Number.isFinite(tMin) || !Number.isFinite(tMax) || tMax <= tMin) {
            widget.minHandle.style.left = '0%';
            widget.maxHandle.style.left = '100%';
            widget.leftOverlay.style.width = '0%';
            widget.rightOverlay.style.left = '100%';
            widget.rightOverlay.style.width = '0%';
            return;
        }

        // Compute each handle independently. An unset date defaults its handle
        // to the corresponding extreme so the OTHER handle still redraws at
        // its correct position. The old early-return on empty-input blanked
        // BOTH handles when only one side was set, which hid the effect of a
        // right-handle drag until a subsequent left-handle drag forced a full
        // redraw.
        const span = tMax - tMin;
        const minVal = this._timeStart?.input.value;
        const maxVal = this._timeEnd?.input.value;
        const pctMin = minVal ? Math.max(0, Math.min(1, (new Date(minVal + 'T00:00:00Z').getTime() - tMin) / span)) : 0;
        const pctMax = maxVal ? Math.max(0, Math.min(1, (new Date(maxVal + 'T23:59:59Z').getTime() - tMin) / span)) : 1;

        widget.minHandle.style.left = (pctMin * 100).toFixed(3) + '%';
        widget.maxHandle.style.left = (pctMax * 100).toFixed(3) + '%';

        // Overlays shade the portions OUTSIDE the [min, max] selection.
        widget.leftOverlay.style.width = (pctMin * 100).toFixed(3) + '%';
        widget.rightOverlay.style.left = (pctMax * 100).toFixed(3) + '%';
        widget.rightOverlay.style.width = ((1 - pctMax) * 100).toFixed(3) + '%';
    }

    /**
     * Wire up pointer-drag behavior on each handle. Drag updates the date
     * input in real time; handles cannot cross (hard clamp, no dialog —
     * matches the paired-slider UX for geographic extents).
     * @private
     */
    _wireTimeDensityHandles() {
        const widget = this._timeDensityWidget;
        if (!widget) return;

        const pxToISO = (clientX) => {
            const rect = widget.container.getBoundingClientRect();
            if (rect.width <= 0) return null;
            let pct = (clientX - rect.left) / rect.width;
            pct = Math.max(0, Math.min(1, pct));
            const d = this._timeDensity;
            const ext = this._extents.time;
            const tMin = d ? d.tMin : ext ? new Date(ext.min).getTime() : NaN;
            const tMax = d ? d.tMax : ext ? new Date(ext.max).getTime() : NaN;
            if (!Number.isFinite(tMin) || !Number.isFinite(tMax) || tMax <= tMin) return null;
            return new Date(tMin + pct * (tMax - tMin)).toISOString().slice(0, 10);
        };

        const makeDrag = (handle, isMin) => {
            handle.addEventListener('mousedown', (e) => {
                e.preventDefault();
                const onMove = (ev) => {
                    const iso = pxToISO(ev.clientX);
                    if (!iso) return;
                    if (isMin) {
                        const endVal = this._timeEnd?.input.value;
                        if (endVal && iso > endVal) return; // clamp: cannot cross max
                        this._timeStart.input.value = iso;
                    } else {
                        const startVal = this._timeStart?.input.value;
                        if (startVal && iso < startVal) return; // clamp: cannot cross min
                        this._timeEnd.input.value = iso;
                    }
                    this._positionTimeHandles();
                };
                const onUp = () => {
                    document.removeEventListener('mousemove', onMove);
                    document.removeEventListener('mouseup', onUp);
                };
                document.addEventListener('mousemove', onMove);
                document.addEventListener('mouseup', onUp);
            });
        };

        makeDrag(widget.minHandle, true);
        makeDrag(widget.maxHandle, false);
    }

    /**
     * Gap check — true if the selected [start, end] range overlaps at least
     * one bin with zero count. Returns `{ ok: boolean, reason?: string }`.
     * Safe to call before density data has loaded (ok=true fallback).
     * @private
     */
    _validateTimeRangeForStream() {
        const d = this._timeDensity;
        if (!d) return { ok: true };

        const startVal = this._timeStart?.input.value;
        const endVal = this._timeEnd?.input.value;
        if (!startVal || !endVal) return { ok: true };

        const tStart = new Date(startVal + 'T00:00:00Z').getTime();
        const tEnd = new Date(endVal + 'T23:59:59Z').getTime();
        if (!(tEnd > tStart)) return { ok: true };

        // Single-instant pick (start == end). Bin-checking a single day on a
        // sparse axis (e.g. monthly observations) can land on an empty bin
        // even though the dataset trivially has a nearest-neighbor timestamp;
        // accept any single-instant pick that lies inside the dataset's
        // overall time extent and let the loader's URL-build path snap to the
        // nearest available timestamp.
        if (startVal === endVal) {
            const inExtent = tStart >= d.tMin && tStart <= d.tMax;
            if (inExtent) return { ok: true };
        }

        const span = d.tMax - d.tMin || 1;
        const binStart = Math.max(0, Math.floor(((tStart - d.tMin) / span) * d.nBins));
        const binEnd = Math.min(d.nBins, Math.ceil(((tEnd - d.tMin) / span) * d.nBins));

        let anyFilled = false;
        for (let i = binStart; i < binEnd; i++) {
            if (d.bins[i] > 0) {
                anyFilled = true;
                break;
            }
        }

        if (!anyFilled) {
            return {
                ok: false,
                reason:
                    `Selected range ${startVal} → ${endVal} falls in a gap of the ` +
                    `dataset's time axis — no timestamps available in this window.`,
            };
        }
        return { ok: true };
    }

    /**
     * Attach change-time validation to a date input. Out-of-range values fire
     * a warning dialog and revert to the nearest bound. Invalid dates revert
     * to the dataset min.
     * @private
     */
    _wireDateValidation(dateEntry, label, minBound, maxBound) {
        const input = dateEntry.input;
        let lastGood = input.value;
        const check = () => {
            const v = input.value;
            if (!v) {
                lastGood = v;
                return;
            }
            // Skip validation entirely when bounds are unknown (canonical .das
            // parse miss). The old path produced "outside [, ]. Reverting to ."
            // dialogs that reverted good dates to empty. Let the server reject
            // downstream if the range is truly invalid.
            if (!minBound || !maxBound) {
                lastGood = v;
                return;
            }
            if (v < minBound || v > maxBound) {
                PrismDialog.showWarning(
                    'Date Outside Dataset Extent',
                    `${label} date ${v} is outside the dataset's native time range ` +
                        `[${minBound}, ${maxBound}]. Reverting to ${lastGood || minBound}.`
                );
                input.value = lastGood || minBound;
                return;
            }
            lastGood = v;
        };
        input.addEventListener('change', check);
        input.addEventListener('blur', check);
    }

    _createDateInput(label, value, bounds) {
        const container = document.createElement('div');
        container.style.cssText = 'display: flex; align-items: center; gap: 8px; margin: 4px 0;';

        const labelEl = document.createElement('span');
        labelEl.style.cssText = 'font-size: 11px; color: #ccc; width: 36px;';
        labelEl.textContent = label;
        container.appendChild(labelEl);

        const input = document.createElement('input');
        input.type = 'date';
        input.value = value;
        if (bounds?.min) input.min = bounds.min;
        if (bounds?.max) input.max = bounds.max;
        input.style.cssText = `
            flex: 1; padding: 4px 6px; background: #252540; border: 1px solid #333355;
            border-radius: 3px; color: #e0e0e0; font-family: monospace; font-size: 11px;
        `;
        container.appendChild(input);

        return { container, input };
    }

    // ───────────────────────────────────────────────────────────────────
    // Voxel-count estimate (strides are now inline in each extent row)
    // ───────────────────────────────────────────────────────────────────

    /**
     * Estimate the 3D-texture dimensions implied by the current extents +
     * strides + dataset native resolution. Updates the voxel-count display.
     */
    _updateVoxelEstimate() {
        if (!this._isStreamable()) {
            this._voxelEstEl.style.display = 'none';
            return;
        }

        const dims = this._estimateTextureDims();
        if (!dims) {
            this._voxelEstEl.style.display = 'none';
            return;
        }

        const total = dims.nLon * dims.nLat * Math.max(1, dims.nDepth);
        const fmt = (n) => (n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(n));

        const bytes = total * 4; // Float32
        const size = bytes >= 1e6 ? (bytes / 1e6).toFixed(1) + ' MB' : (bytes / 1024).toFixed(0) + ' KB';

        const depthStr = dims.nDepth > 1 ? ` × ${dims.nDepth}` : '';
        this._voxelEstEl.textContent = `Texture: ${dims.nLon} × ${dims.nLat}${depthStr} = ${fmt(total)} voxels (${size})`;
        this._voxelEstEl.style.display = 'block';
    }

    /**
     * Compute approximate 3D texture dimensions from the current geographic
     * extents + strides. The dataset's native cell size is inferred from the
     * full coordinate range and an assumed grid (defaults to 0.125° if unknown).
     */
    _estimateTextureDims() {
        const ev = this._extentValues || {};
        const ext = this._extents || {};
        if (!ext.lat || !ext.lon) return null;

        const latLo = ev.lat?.min ?? ext.lat.min;
        const latHi = ev.lat?.max ?? ext.lat.max;
        const lonLo = ev.lon?.min ?? ext.lon.min;
        const lonHi = ev.lon?.max ?? ext.lon.max;
        const dpLo = ev.depth?.min ?? ext.depth?.min ?? 0;
        const dpHi = ev.depth?.max ?? ext.depth?.max ?? 0;

        const nLat = Math.max(1, Math.round(Math.abs(latHi - latLo) / (NATIVE_GRID_DEG * this._strides.lat)));
        const nLon = Math.max(1, Math.round(Math.abs(lonHi - lonLo) / (NATIVE_GRID_DEG * this._strides.lon)));
        // Depth is intrinsically uneven — assume 40 levels native (NCOM).
        const nDepthRaw = ext.depth ? 40 : 0;
        const nDepth = nDepthRaw > 0 ? Math.max(1, Math.ceil(nDepthRaw / this._strides.depth)) : 0;

        return { nLat, nLon, nDepth, latLo, latHi, lonLo, lonHi, dpLo, dpHi };
    }

    // ───────────────────────────────────────────────────────────────────
    // Remote-query snapshot (Outliner double-click re-access — see roadmap)
    // ───────────────────────────────────────────────────────────────────

    /**
     * Capture a verbatim snapshot of the current cascade state so the
     * dataset being imported / streamed can be re-accessed later through
     * OutlinerPanel's double-click handler. Persisted on
     * `dataset.dataMetadata.remoteQuery`; its mere presence is the
     * remote-origin marker the Outliner checks.
     *
     * Canonical shape (extend here — and the subset/superset diff in
     * `_diffRemoteQuery` — whenever a new cascade axis is added):
     *   {
     *     protocolId, serverUrl, datasetId, datasetTitle,
     *     parameter: { id, name, longName, units },
     *     extents:   { lat, lon, depth }   // user-picked, NOT full native
     *     strides:   { lat, lon, depth },
     *     timeRange: { start, end } | null,
     *     valueSubRange: { min, max } | null,
     *     savedAt: epochMs,
     *   }
     * @private
     */
    _buildRemoteQuery() {
        const ds = this._selectedDataset;
        const param = this._selectedParameter;
        if (!ds || !param) return null;
        const protocolId = this._protocolSection?.select?.value || null;
        const ev = this._extentValues || {};
        const ext = this._extents || {};
        const copyRange = (src) =>
            src && Number.isFinite(src.min) && Number.isFinite(src.max) ? { min: src.min, max: src.max } : null;

        const startVal = this._timeStart?.input?.value || '';
        const endVal = this._timeEnd?.input?.value || '';
        const timeRange = ext.time ? { start: startVal, end: endVal } : null;

        const sub = this._valueSubRange;
        const valueSubRange =
            sub && Number.isFinite(sub.min) && Number.isFinite(sub.max) ? { min: sub.min, max: sub.max } : null;

        return {
            protocolId,
            serverUrl: this._selectedServer || null,
            datasetId: ds.id || null,
            datasetTitle: ds.title || null,
            parameter: {
                id: param.id || null,
                name: param.name || null,
                longName: param.longName || null,
                units: param.units || null,
            },
            extents: {
                lat: copyRange(ev.lat) || copyRange(ext.lat),
                lon: copyRange(ev.lon) || copyRange(ext.lon),
                depth: copyRange(ev.depth) || copyRange(ext.depth),
            },
            strides: { ...this._strides },
            timeRange,
            valueSubRange,
            savedAt: Date.now(),
        };
    }

    // ───────────────────────────────────────────────────────────────────
    // Streaming
    // ───────────────────────────────────────────────────────────────────

    /**
     * Stream the full 3D volume into a detached Float32Array / Data3DTexture,
     * without touching the currently-rendered volume. Only on _finalizeStream()
     * do we hand the completed texture over to the VolumeRenderer — so any
     * active dataset (e.g. Prof. Spakman's UU-P07) stays intact during the
     * stream and cannot be clobbered by a partially-filled blue texture.
     *
     * S7: a stream can now span multiple timestamps. Single-instant picks
     * (start === end) still produce one frame; ranges produce up to
     * MAX_TIME_FRAMES detached textures wired to a TimelineAnimator adapter
     * so the timeline panel can scrub through them.
     */
    async _streamVolumeDataset() {
        const APP = (typeof window !== 'undefined' && window.APP) || null;
        if (!APP || !APP.volumeRenderer) {
            this._setStatus('Volume renderer not available', 'error');
            return;
        }

        if (this._streaming) return;

        // Pre-flight gap check: if the selected time range falls entirely in
        // a gap of the dataset's time axis, refuse with a warning instead of
        // queuing 40 doomed slice GETs.
        const gapCheck = this._validateTimeRangeForStream();
        if (!gapCheck.ok) {
            PrismDialog.showWarning('Time Range in Gap', gapCheck.reason);
            this._setStatus('Stream aborted — time range in gap', 'error');
            return;
        }

        // Bounds that quantize the streamed Float32 voxels into [0,1].
        // The Import gate already ensured both are finite.
        const actualRange = this._resolveActualRange();
        if (!actualRange) {
            this._setStatus('Value range not set — cannot normalize stream', 'error');
            return;
        }

        this._streaming = true;
        this._showStreamingUI(true);

        const param = this._selectedParameter;
        const datasetId = this._selectedDataset.id;
        const serverUrl = this._selectedServer;
        const ev = this._extentValues || {};
        const lat = ev.lat || this._extents.lat;
        const lon = ev.lon || this._extents.lon;
        const depth = ev.depth || this._extents.depth;

        const loader = _createStreamLoader(this._adapter, this._loaderOptions());
        this._streamLoader = loader;

        try {
            // ── Discovery: get the actual depth values for this dataset ──
            // Hits the panel-owned depth-coord cache when a prior probe on
            // this dataset has already resolved it; otherwise the cache is
            // populated on this path for the next consumer.
            this._setStatus('Discovering depth coordinate...', 'info');
            const depthValues = await this._getDepthCoord(datasetId, loader);
            log.info(
                `Depth dimension has ${depthValues.length} levels: [${depthValues[0]}..${depthValues[depthValues.length - 1]}]`
            );

            // Pick depth indices that fall in [depth.min, depth.max] and respect stride
            const depthIndices = [];
            for (let i = 0; i < depthValues.length; i += this._strides.depth) {
                const v = depthValues[i];
                if (v >= depth.min && v <= depth.max) depthIndices.push(i);
            }
            if (depthIndices.length === 0) {
                throw new Error('No depth levels match the selected range');
            }

            // ── Resolve the timestamp list ─────────────────────────────────
            // Single-instant picks → 1 frame. Ranges → walk the dataset's
            // native time axis and pick all timestamps in [start, end],
            // capped at MAX_TIME_FRAMES (subsampled evenly when too many).
            const timeFrames = await this._resolveTimeFrameList(loader, serverUrl, datasetId);
            const frameCount = timeFrames.length;
            this._setStatus(`Streaming ${frameCount} frame(s)...`, 'info');

            // Axis storage ordering from canonical .das (defaults to ascending).
            const axes = this._canonicalInfo?.axes || {};
            const latAscending = axes.lat ? axes.lat.ascending : true;
            const lonAscending = axes.lon ? axes.lon.ascending : true;
            const depthAscending = axes.depth ? axes.depth.ascending : true;

            // ── Per-frame stream — runs 2-4 concurrent fetches ────────────
            // S9 commit 2: wraps the per-frame loop in runWithConcurrency so
            // up to `_concurrentFrameRequests` frames stream in parallel.
            // Throttling interaction: the per-instance ~1.1 s sleep inside
            // `loader.stream()` is the only cadence clock — 3 concurrent
            // runners each post-throttle, giving ~1.7-2 req/s sustained
            // plus overlap of CPU parsing with sibling network fetches.
            let sharedProgress = 0;
            const updateProgress = () => {
                const pct = Math.round((sharedProgress / Math.max(1, frameCount)) * 100);
                this._progressBar.style.width = `${pct}%`;
                this._setStatus(`Streaming ${sharedProgress}/${frameCount} frames...`, 'info');
            };
            const tasks = timeFrames.map(
                (tf, f) => () =>
                    this._streamOneFrame({
                        loader,
                        serverUrl,
                        datasetId,
                        param,
                        tf,
                        depthValues,
                        depthIndices,
                        depthStride: this._strides.depth,
                        latMin: lat.min,
                        latMax: lat.max,
                        lonMin: lon.min,
                        lonMax: lon.max,
                        latStride: this._strides.lat,
                        lonStride: this._strides.lon,
                        latAscending,
                        lonAscending,
                        depthAscending,
                        frameIndex: f,
                        frameCount,
                        normMin: actualRange.min,
                        normMax: actualRange.max,
                    }).then((frame) => {
                        sharedProgress++;
                        updateProgress();
                        return frame;
                    })
            );
            const concurrency = this._concurrentFrameRequests || 3;
            // Pre-seed the loader's shared controller so runWithConcurrency's
            // outer `signal?.aborted` gate reacts to Cancel before a runner
            // fires a yet-to-start task's fetch.
            const sharedSignal = loader._ensureController().signal;
            const results = await runWithConcurrency(tasks, concurrency, sharedSignal);
            // Unwrap — results may contain {error} tokens for individual
            // frame failures; surface the first real error so the UX matches
            // the pre-concurrent behaviour (one failure cancels the stream).
            const completedFrames = [];
            for (const r of results) {
                if (!r) continue;
                if (r.error) throw r.error;
                completedFrames.push(r);
            }
            // Preserve time-order (runWithConcurrency fills results positionally
            // so it's already time-ordered; guard against any missing slots).
            completedFrames.sort((a, b) => (a.timeMs || 0) - (b.timeMs || 0));

            if (!completedFrames.length) {
                // Aborted before any frame completed
                this._setStatus('Stream cancelled', 'info');
                return;
            }

            // ── Finalize: register dataset in ProjectManager ──
            this._finalizeStream(param, completedFrames);
            this._setStatus(`Stream complete: ${this._selectedDataset.title}`, 'success');
        } catch (err) {
            if (err.name === 'AbortError') {
                this._setStatus('Stream cancelled', 'info');
            } else if (err.budgetBytes && err.estimatedBytes) {
                // Size-budget rejection — surface as a friendly warning so the
                // user knows to narrow the extent, not a scary error dialog.
                this._setStatus('Stream aborted — volume too large', 'error');
                PrismDialog.showWarning('Volume Subset Too Large', err.message);
            } else {
                log.error('Stream failed:', err);
                this._setStatus(`Stream failed: ${err.message}`, 'error');
                PrismDialog.showError(
                    'ERDDAP Stream Error',
                    err.message || 'Stream failed with an unknown error.',
                    this._formatErrorDetails(err)
                );
            }
        } finally {
            this._streaming = false;
            this._streamLoader = null;
            this._showStreamingUI(false);
        }
    }

    /**
     * Stream one time-frame's whole volume in a single request (S9). Returns
     * a frame record whose `planarArray` holds the fully-processed (lat-flipped
     * + value-normalised) voxel data, and whose `planarTexture` is a detached
     * zero-filled Data3DTexture placeholder — the progressive-upload pass in
     * `_finalizeStream` chunks the data into the texture's `image.data`
     * after the dataset activates, giving the visible fill effect without
     * clobbering the active volume during the network fetch.
     *
     * Returns `null` if the stream aborted before the volume arrived.
     *
     * @private
     */
    async _streamOneFrame({
        loader,
        serverUrl,
        datasetId,
        param,
        tf,
        depthValues,
        depthIndices,
        depthStride,
        latMin,
        latMax,
        lonMin,
        lonMax,
        latStride,
        lonStride,
        latAscending,
        lonAscending,
        depthAscending,
        frameIndex,
        frameCount,
        normMin,
        normMax,
    }) {
        // Physical-value → [0,1] normalisation bounds, passed explicitly
        // by the caller. The panel resolves them from param.range (ERDDAP
        // actual_range) or from user-entered min/max when metadata is
        // absent; either way, Import is gated on finite bounds.
        const lo = normMin;
        const hi = normMax;
        const span = hi - lo > 1e-9 ? hi - lo : 1;

        let processedArray = null;
        let volumeInfo = null;

        await loader.stream({
            serverUrl,
            datasetId,
            variable: param.id,
            timeISO: tf.iso,
            depthValues,
            depthIndices,
            depthStride,
            latMin,
            latMax,
            lonMin,
            lonMax,
            latStride,
            lonStride,
            latAscending,
            lonAscending,
            depthAscending,
            onVolumeReady: (values, info) => {
                processedArray = this._processVolumeData(values, info, lo, span, latAscending);
                volumeInfo = info;
            },
            onProgress: (completed, total, msg) => {
                const frameFrac = completed / Math.max(1, total);
                const pct = Math.round(((frameIndex + frameFrac) / Math.max(1, frameCount)) * 100);
                this._progressBar.style.width = `${pct}%`;
                const prefix = frameCount > 1 ? `Frame ${frameIndex + 1}/${frameCount} — ` : '';
                this._setStatus(prefix + msg, 'info');
            },
        });

        if (!processedArray || !volumeInfo) {
            // Stream aborted before onVolumeReady fired
            return null;
        }

        const { nLon, nLat, nDepth, lats, lons, depths } = volumeInfo;

        // Build the detached Data3DTexture. Commit 1 fills it immediately;
        // commit 2's progressive-upload pass will swap in a zero-filled
        // placeholder for frame 0 and chunk-copy `processedArray` into it
        // over rAF for the visual-fill effect.
        const texture = new THREE.Data3DTexture(processedArray, nLon, nLat, nDepth);
        texture.format = THREE.RedFormat;
        texture.type = THREE.FloatType;
        texture.minFilter = THREE.LinearFilter;
        texture.magFilter = THREE.LinearFilter;
        texture.unpackAlignment = 1;
        texture.needsUpdate = true;

        return {
            planarTexture: texture,
            planarArray: processedArray,
            lats,
            lons,
            depths,
            nLon,
            nLat,
            nDepth,
            latAscending,
            timeMs: tf.ms,
            timeISO: tf.iso,
        };
    }

    // ───────────────────────────────────────────────────────────────────
    // Currents streaming (Phase C1 — paired water_u / water_v at surface)
    // ───────────────────────────────────────────────────────────────────

    /**
     * Stream surface currents (paired u + v) and hand off to S111Renderer
     * as animated arrows. One griddap GET per time-frame, combining both
     * variables. Multi-frame timelines scrub via S111Renderer's native
     * step-based animation (`layer.setStep`).
     *
     * Scope (C1): surface only (depth[0]), planar projection. Spherical and
     * full-column currents are deferred to later phases.
     * @private
     */
    /**
     * Stream a 2-D grid (lat × lon, one frame per time step of the range)
     * into a new 2-D field dataset. The dataset holds the grid and the
     * request that read it (a project saves the request; portable: the grid).
     * @private
     */
    async _streamSurfaceDataset() {
        const fetched = await this._fetchSurfaceGrid();
        if (!fetched) return; // status already set
        const { request, tile } = fetched;
        const param = this._selectedParameter;
        const unit = param.units || '';
        const { west, east, south, north } = tile.meta.bounds;
        const times = tile.meta.time?.times;
        const info = this._adapter.getLastDatasetInfo ? this._adapter.getLastDatasetInfo() : null;
        const dataset = new Dataset({
            name: this._selectedDataset.title || this._selectedDataset.id,
            dataSpec: DataSpec.OVERLAY_2D,
            dataSource: { type: 'remote', format: 'grid', request },
            dataMetadata: {
                description: info?.globalAttributes?.title || '',
                unit,
                group: 'Remote Streams',
                bounds: { lon: [west, east], lat: [south, north] },
                remoteQuery: this._buildRemoteQuery(),
            },
            fieldMetadata: {
                // Heights in metres follow the shared vertical rule; other values lie flat
                relief: _isMetres(unit) ? 'height' : 'flat',
                timeRange: times ? { min: times[0], max: times[times.length - 1] } : null,
            },
            visualization: {
                visible: true,
                projection: (typeof window !== 'undefined' && window.APP?.currentProjection) || 'planar',
                opacity: 1,
            },
            localData: { tiles: [tile] },
        });
        eventBus.emit(RemoteDataEvents.DATASET_IMPORTED, { dataset, schema: null });
        if (this.onImport) this.onImport(dataset, null);
        this._setStatus(`Surface stream complete: ${dataset.name}`, 'success');
    }

    /**
     * Read the selected 2-D variable over the extents, a frame per time step
     * of the range, through the request a dataset can keep (RemoteGridLoader).
     * Reports its own status; null when it failed or was cancelled.
     * @returns {Promise<{request: Object, tile: {meta: Object, data: Float32Array}}|null>}
     * @private
     */
    async _fetchSurfaceGrid() {
        if (this._streaming) return null;
        const gapCheck = this._validateTimeRangeForStream();
        if (!gapCheck.ok) {
            PrismDialog.showWarning('Time Range in Gap', gapCheck.reason);
            this._setStatus('Stream aborted — time range in gap', 'error');
            return null;
        }
        this._streaming = true;
        this._showStreamingUI(true);
        const controller = new AbortController();
        this._streamLoader = { abort: () => controller.abort() };
        try {
            const serverUrl = this._selectedServer;
            const datasetId = this._selectedDataset.id;
            const variable = this._selectedParameter.id;
            const ev = this._extentValues || {};
            const lat = ev.lat || this._extents.lat;
            const lon = ev.lon || this._extents.lon;
            const axes = this._canonicalInfo?.axes || {};
            const timeAxis = this._loaderOptions().timeAxis;
            const frames = this._extents.time
                ? await this._resolveTimeFrameList(
                      _createStreamLoader(this._adapter, this._loaderOptions()),
                      serverUrl,
                      datasetId
                  )
                : [{ iso: null }];
            const loader = _streamLoaderKind(this._adapter);
            const request = {
                loader,
                serverUrl,
                datasetId,
                variable,
                times: frames.map((f) => f.iso),
                lat: { min: lat.min, max: lat.max },
                lon: { min: lon.min, max: lon.max },
                strides: { lat: this._strides.lat, lon: this._strides.lon },
                latAscending: axes.lat ? axes.lat.ascending : true,
                lonAscending: axes.lon ? axes.lon.ascending : true,
                ...(timeAxis && { timeAxis }),
                // DAP2 serves packed values; ERDDAP unpacks them server-side
                ...(loader === 'opendap' && { cf: this._cfUnpack(variable) }),
            };
            this._setStatus(`Streaming ${frames.length} surface frame(s)...`, 'info');
            const tile = await fetchRemoteGrid(request, {
                signal: controller.signal,
                onFrame: (done, total) => {
                    this._progressBar.style.width = `${Math.round((done / total) * 100)}%`;
                    this._setStatus(`Streaming ${done}/${total} surface frame(s)...`, 'info');
                },
            });
            return { request, tile };
        } catch (err) {
            if (err.name === 'AbortError') {
                this._setStatus('Stream cancelled', 'info');
            } else if (err.budgetBytes && err.estimatedBytes) {
                this._setStatus('Stream aborted — extent too large', 'error');
                PrismDialog.showWarning('Surface Subset Too Large', err.message);
            } else {
                log.error('Surface stream failed:', err);
                this._setStatus(`Stream failed: ${err.message}`, 'error');
                PrismDialog.showError(
                    'Stream Error',
                    err.message || 'Stream failed with an unknown error.',
                    this._formatErrorDetails(err)
                );
            }
            return null;
        } finally {
            this._streaming = false;
            this._streamLoader = null;
            this._showStreamingUI(false);
        }
    }

    /**
     * Subset-apply path for a streamed 2-D field: the narrower query's grid
     * replaces the dataset's own (same id); its layer is made again.
     * @returns {Promise<boolean>} false when the fetch failed (status set)
     * @private
     */
    async _applyFieldSubsetInPlace(dataset, newQ) {
        const fetched = await this._fetchSurfaceGrid();
        if (!fetched) return false;
        const { request, tile } = fetched;
        const { west, east, south, north } = tile.meta.bounds;
        const times = tile.meta.time?.times;
        dataset._localData = { tiles: [tile] };
        dataset.dataSource = { ...dataset.dataSource, request };
        dataset.dataMetadata.remoteQuery = newQ;
        dataset.dataMetadata.bounds = { ...dataset.dataMetadata.bounds, lon: [west, east], lat: [south, north] };
        Object.assign(dataset.fieldMetadata, {
            timeRange: times ? { min: times[0], max: times[times.length - 1] } : null,
            valueRange: null,
            tiles: null,
        });
        eventBus.emit(RemoteDataEvents.DATASET_IMPORTED, { dataset, schema: null });
        return true;
    }

    async _streamCurrentsDataset() {
        const result = await this._fetchCurrentsFramesForStream();
        if (!result) return; // fetch aborted/failed — status already set
        this._finalizeCurrentsStream(result.frames, {
            latAscending: result.latAscending,
            is3D: !!result.is3D,
        });
        const modeSuffix = result.is3D ? ' (3D column)' : '';
        this._setStatus(`Currents stream complete: ${this._selectedDataset.title}${modeSuffix}`, 'success');
    }

    /**
     * Shared u/v fetch used by fresh-stream (`_streamCurrentsDataset`) and
     * re-access subset-apply (`_applyCurrentsSubsetInPlace`). Sets up the
     * ERDDAPStreamLoader, runs time-framed concurrent fetches with progress
     * reporting, and returns sorted completed frames. Routes all expected
     * errors (abort, budget, network) through the panel's status UI + dialogs
     * so callers only see success/null.
     *
     * @returns {Promise<{frames: Array<Object>, latAscending: boolean}|null>}
     *   null on failure, abort, or empty result (status already reported)
     * @private
     */
    async _fetchCurrentsFramesForStream() {
        const APP = (typeof window !== 'undefined' && window.APP) || null;
        if (!APP || !APP.s111Renderer) {
            this._setStatus('S-111 renderer not available', 'error');
            return null;
        }
        if (this._streaming) return null;
        if (!this._currentsPair) {
            this._setStatus('Currents pair not detected on this dataset', 'error');
            return null;
        }

        const gapCheck = this._validateTimeRangeForStream();
        if (!gapCheck.ok) {
            PrismDialog.showWarning('Time Range in Gap', gapCheck.reason);
            this._setStatus('Stream aborted — time range in gap', 'error');
            return null;
        }

        this._streaming = true;
        this._showStreamingUI(true);

        const datasetId = this._selectedDataset.id;
        const serverUrl = this._selectedServer;
        const ev = this._extentValues || {};
        const lat = ev.lat || this._extents.lat;
        const lon = ev.lon || this._extents.lon;
        const uName = this._currentsPair.u.id;
        const vName = this._currentsPair.v.id;

        const loader = _createStreamLoader(this._adapter, this._loaderOptions());
        this._streamLoader = loader;

        try {
            // Resolve depth selection — C3 routes 3D when the user's depth
            // extent spans > 1 level after striding. 2D-native datasets (no
            // depth axis) or single-level picks stay on the surface path.
            let surfaceDepth = null; // 2D path: pin depth (or null)
            let depthValues = null; // full server-side axis
            let depthIndices = null; // indices selected for 3D fetch
            let depthAscending = true;
            if (this._extents.depth) {
                depthValues = await this._getDepthCoord(datasetId, loader);
                surfaceDepth = Number.isFinite(depthValues?.[0]) ? depthValues[0] : null;
                depthAscending = this._canonicalInfo?.axes?.depth?.ascending ?? true;

                // Collect server indices inside the user's selected depth
                // range. Apply user's depth stride to the in-range list, and
                // always preserve the deepest endpoint so the returned column
                // spans the full selection (matches volume-stream semantics).
                const ev = this._extentValues || {};
                const userDepth = ev.depth || this._extents.depth;
                const dLo = Math.min(userDepth.min, userDepth.max);
                const dHi = Math.max(userDepth.min, userDepth.max);
                const inRange = [];
                for (let i = 0; i < depthValues.length; i++) {
                    const dv = depthValues[i];
                    if (Number.isFinite(dv) && dv >= dLo && dv <= dHi) inRange.push(i);
                }
                if (inRange.length > 1) {
                    const depthStride = Math.max(1, this._strides.depth || 1);
                    const picked = [];
                    for (let i = 0; i < inRange.length; i += depthStride) picked.push(inRange[i]);
                    const lastIn = inRange[inRange.length - 1];
                    if (picked[picked.length - 1] !== lastIn) picked.push(lastIn);
                    if (picked.length > 1) depthIndices = picked;
                }
            }
            const is3D = !!depthIndices;

            const timeFrames = await this._resolveTimeFrameList(loader, serverUrl, datasetId);
            const frameCount = timeFrames.length;
            const modeLabel = is3D ? `3D (${depthIndices.length} depths)` : '2D surface';
            this._setStatus(`Streaming ${frameCount} currents frame(s) — ${modeLabel}...`, 'info');

            const axes = this._canonicalInfo?.axes || {};
            const latAscending = axes.lat ? axes.lat.ascending : true;
            const lonAscending = axes.lon ? axes.lon.ascending : true;

            let sharedProgress = 0;
            const updateProgress = () => {
                const pct = Math.round((sharedProgress / Math.max(1, frameCount)) * 100);
                this._progressBar.style.width = `${pct}%`;
                this._setStatus(`Streaming ${sharedProgress}/${frameCount} currents frames — ${modeLabel}...`, 'info');
            };

            const tasks = timeFrames.map((tf) => async () => {
                let frame = null;
                if (is3D) {
                    await loader.streamCurrentsVolume({
                        serverUrl,
                        datasetId,
                        variables: [uName, vName],
                        timeISO: tf.iso,
                        depthValues,
                        depthIndices,
                        depthStride: Math.max(1, this._strides.depth || 1),
                        latMin: lat.min,
                        latMax: lat.max,
                        lonMin: lon.min,
                        lonMax: lon.max,
                        latStride: this._strides.lat,
                        lonStride: this._strides.lon,
                        latAscending,
                        lonAscending,
                        depthAscending,
                        onFrameReady: (parsed) => {
                            frame = { ...parsed, timeMs: tf.ms, timeISO: tf.iso };
                        },
                    });
                } else {
                    await loader.streamCurrentsSurface({
                        serverUrl,
                        datasetId,
                        variables: [uName, vName],
                        timeISO: tf.iso,
                        surfaceDepth,
                        latMin: lat.min,
                        latMax: lat.max,
                        lonMin: lon.min,
                        lonMax: lon.max,
                        latStride: this._strides.lat,
                        lonStride: this._strides.lon,
                        latAscending,
                        lonAscending,
                        onFrameReady: (parsed) => {
                            frame = { ...parsed, timeMs: tf.ms, timeISO: tf.iso };
                        },
                    });
                }
                sharedProgress++;
                updateProgress();
                return frame;
            });

            const concurrency = this._concurrentFrameRequests || 3;
            const sharedSignal = loader._ensureController().signal;
            const results = await runWithConcurrency(tasks, concurrency, sharedSignal);

            const completed = [];
            for (const r of results) {
                if (!r) continue;
                if (r.error) throw r.error;
                completed.push(r);
            }
            completed.sort((a, b) => (a.timeMs || 0) - (b.timeMs || 0));

            if (!completed.length) {
                this._setStatus('Stream cancelled', 'info');
                return null;
            }

            return { frames: completed, latAscending, is3D };
        } catch (err) {
            if (err.name === 'AbortError') {
                this._setStatus('Stream cancelled', 'info');
            } else if (err.budgetBytes && err.estimatedBytes) {
                this._setStatus('Stream aborted — extent too large', 'error');
                PrismDialog.showWarning('Currents Subset Too Large', err.message);
            } else {
                log.error('Currents stream failed:', err);
                this._setStatus(`Stream failed: ${err.message}`, 'error');
                PrismDialog.showError(
                    'ERDDAP Stream Error',
                    err.message || 'Stream failed with an unknown error.',
                    this._formatErrorDetails(err)
                );
            }
            return null;
        } finally {
            this._streaming = false;
            this._streamLoader = null;
            this._showStreamingUI(false);
        }
    }

    /**
     * Convert raw currents frames (paired u/v) into the speed/direction
     * arrays S111Renderer consumes. Shared by `_finalizeCurrentsStream`
     * (initial stream) and `_applyCurrentsSubsetInPlace` (re-access
     * subset), so both paths derive identical region labels, bounds, and
     * per-cell values from the same logic.
     *
     * Coordinate pipeline: lat rows may arrive ascending (NCOM/HYCOM) or
     * descending. S111Renderer computes `lat[r] = south + r*dLat`, so row
     * 0 is the southernmost latitude. Ascending-source rows line up;
     * descending sources need a per-row flip on write.
     * @param {Array<Object>} frames
     * @param {{latAscending: boolean}} opts
     * @param {{id: string, title?: string}} ds - the source dataset meta
     * @returns {Object} derived state consumed by `_renderCurrentsLayer`
     * @private
     */

    /**
     * Extract CF-convention scale_factor / add_offset / _FillValue for the
     * active currents pair from the DAS cache. ERDDAP applies these server-
     * side (returns physical values + NaN for fill), so the defaults
     * (scale=1, offset=0, fill=NaN) are identity. OPeNDAP/THREDDS returns
     * raw packed integers (e.g. HYCOM Int16 × 0.001, fill=-30000).
     * @private
     */
    _currentsCFUnpack() {
        return this._cfUnpack(this._currentsPair?.u?.id);
    }

    /** CF scale_factor / add_offset / _FillValue of a variable (identity when absent). @private */
    _cfUnpack(name) {
        const dasVars = this._canonicalInfo?.variables;
        const attrs = (name && dasVars?.[name]) || {};
        const scale = Number.isFinite(attrs.scale_factor) ? attrs.scale_factor : 1;
        const offset = Number.isFinite(attrs.add_offset) ? attrs.add_offset : 0;
        const fill = Number.isFinite(attrs._FillValue)
            ? attrs._FillValue
            : Number.isFinite(attrs.missing_value)
              ? attrs.missing_value
              : null;
        return { scale, offset, fill };
    }

    _buildCurrentsDerivedState(frames, opts, ds) {
        const frame0 = frames[0];
        const { nLat, nLon, lats, lons } = frame0;
        const cellCount = nLat * nLon;
        const steps = frames.length;

        // CF unpack: OPeNDAP/THREDDS returns raw packed integers (e.g.
        // HYCOM Int16 × 0.001). ERDDAP applies scale server-side so
        // scale=1/offset=0/fill=NaN. Reading from DAS attributes keeps
        // both paths correct without protocol branching.
        const { scale, offset, fill } = this._currentsCFUnpack();

        const speedAll = new Float32Array(cellCount * steps);
        const dirAll = new Float32Array(cellCount * steps);
        let maxSpeed = 0;

        const flipRows = !opts?.latAscending;

        for (let f = 0; f < steps; f++) {
            const fr = frames[f];
            const u = fr.u;
            const v = fr.v;
            const baseOut = f * cellCount;
            for (let r = 0; r < nLat; r++) {
                const srcRow = flipRows ? nLat - 1 - r : r;
                for (let c = 0; c < nLon; c++) {
                    const srcIdx = srcRow * nLon + c;
                    const rawU = u[srcIdx];
                    const rawV = v[srcIdx];
                    let spd, dir;
                    if (
                        rawU === fill ||
                        rawV === fill ||
                        rawU === -9999 ||
                        rawV === -9999 ||
                        !Number.isFinite(rawU) ||
                        !Number.isFinite(rawV)
                    ) {
                        spd = -9999;
                        dir = 0;
                    } else {
                        const uu = rawU * scale + offset;
                        const vv = rawV * scale + offset;
                        spd = Math.hypot(uu, vv);
                        let d = (Math.atan2(uu, vv) * 180) / Math.PI;
                        if (d < 0) d += 360;
                        dir = d;
                        if (spd > maxSpeed) maxSpeed = spd;
                    }
                    const dstIdx = baseOut + r * nLon + c;
                    speedAll[dstIdx] = spd;
                    dirAll[dstIdx] = dir;
                }
            }
        }

        // Bounds: lats arrive in server-native order; derive min/max regardless.
        const latMin = Math.min(lats[0], lats[nLat - 1]);
        const latMax = Math.max(lats[0], lats[nLat - 1]);
        const lonMin = Math.min(lons[0], lons[nLon - 1]);
        const lonMax = Math.max(lons[0], lons[nLon - 1]);

        const firstMs = frames[0].timeMs;
        const lastMs = frames[steps - 1].timeMs;
        const intervalSeconds = steps > 1 ? Math.max(1, Math.round((lastMs - firstMs) / 1000 / (steps - 1))) : 3600;
        const firstISOCompact = new Date(firstMs).toISOString().replace(/[-:]/g, '').replace(/\..+$/, '');
        const lastISOCompact = new Date(lastMs).toISOString().replace(/[-:]/g, '').replace(/\..+$/, '');

        const regionLabel =
            `${Math.abs(latMin).toFixed(1)}${latMin >= 0 ? 'N' : 'S'}-` +
            `${Math.abs(latMax).toFixed(1)}${latMax >= 0 ? 'N' : 'S'}_` +
            `${Math.abs(lonMin).toFixed(1)}${lonMin >= 0 ? 'E' : 'W'}-` +
            `${Math.abs(lonMax).toFixed(1)}${lonMax >= 0 ? 'E' : 'W'}`;
        const sourceName = `${ds.id}_${regionLabel}`;

        return {
            nLat,
            nLon,
            cellCount,
            steps,
            speedAll,
            dirAll,
            maxSpeed,
            latMin,
            latMax,
            lonMin,
            lonMax,
            firstMs,
            lastMs,
            intervalSeconds,
            firstISOCompact,
            lastISOCompact,
            regionLabel,
            sourceName,
        };
    }

    /**
     * Build derived state for a 3D currents stream — surface slab (for arrow
     * renderer compat) AND full volume (for S111ParticleLayer3D). Output
     * layout mirrors `_buildCurrentsDerivedState`, adding `speed3D`/
     * `direction3D` arrays sized `steps × nDepth × nLat × nLon` and a
     * non-uniform `depthAxis[]` for trilinear sampling.
     *
     * @param {Array<Object>} frames — each `{u, v, lats, lons, depths, nLat, nLon, nDepth, timeMs}`
     * @param {{latAscending: boolean}} opts
     * @param {{id: string, title?: string}} ds
     * @returns {Object}
     * @private
     */
    _buildCurrents3DDerivedState(frames, opts, ds) {
        const frame0 = frames[0];
        const { nLat, nLon, nDepth, lats, lons, depths } = frame0;
        const sliceSize = nLat * nLon;
        const volumeSize = nDepth * sliceSize;
        const steps = frames.length;

        const { scale, offset, fill } = this._currentsCFUnpack();

        const speedAll = new Float32Array(steps * sliceSize);
        const dirAll = new Float32Array(steps * sliceSize);
        const speed3D = new Float32Array(steps * volumeSize);
        const direction3D = new Float32Array(steps * volumeSize);
        let maxSpeed = 0;

        const flipRows = !opts?.latAscending;

        for (let f = 0; f < steps; f++) {
            const fr = frames[f];
            const u = fr.u;
            const v = fr.v;
            const baseSurface = f * sliceSize;
            const baseVolume = f * volumeSize;
            for (let z = 0; z < nDepth; z++) {
                const srcDepthOff = z * sliceSize;
                const dstDepthOff = z * sliceSize;
                for (let r = 0; r < nLat; r++) {
                    const srcRow = flipRows ? nLat - 1 - r : r;
                    for (let c = 0; c < nLon; c++) {
                        const srcIdx = srcDepthOff + srcRow * nLon + c;
                        const rawU = u[srcIdx];
                        const rawV = v[srcIdx];
                        let spd, dir;
                        if (
                            rawU === fill ||
                            rawV === fill ||
                            rawU === -9999 ||
                            rawV === -9999 ||
                            !Number.isFinite(rawU) ||
                            !Number.isFinite(rawV)
                        ) {
                            spd = -9999;
                            dir = 0;
                        } else {
                            const uu = rawU * scale + offset;
                            const vv = rawV * scale + offset;
                            spd = Math.hypot(uu, vv);
                            let d = (Math.atan2(uu, vv) * 180) / Math.PI;
                            if (d < 0) d += 360;
                            dir = d;
                            if (spd > maxSpeed) maxSpeed = spd;
                        }
                        const dstVol = baseVolume + dstDepthOff + r * nLon + c;
                        speed3D[dstVol] = spd;
                        direction3D[dstVol] = dir;
                        if (z === 0) {
                            const dstSurf = baseSurface + r * nLon + c;
                            speedAll[dstSurf] = spd;
                            dirAll[dstSurf] = dir;
                        }
                    }
                }
            }
        }

        const latMin = Math.min(lats[0], lats[nLat - 1]);
        const latMax = Math.max(lats[0], lats[nLat - 1]);
        const lonMin = Math.min(lons[0], lons[nLon - 1]);
        const lonMax = Math.max(lons[0], lons[nLon - 1]);

        const firstMs = frames[0].timeMs;
        const lastMs = frames[steps - 1].timeMs;
        const intervalSeconds = steps > 1 ? Math.max(1, Math.round((lastMs - firstMs) / 1000 / (steps - 1))) : 3600;
        const firstISOCompact = new Date(firstMs).toISOString().replace(/[-:]/g, '').replace(/\..+$/, '');
        const lastISOCompact = new Date(lastMs).toISOString().replace(/[-:]/g, '').replace(/\..+$/, '');

        const regionLabel =
            `${Math.abs(latMin).toFixed(1)}${latMin >= 0 ? 'N' : 'S'}-` +
            `${Math.abs(latMax).toFixed(1)}${latMax >= 0 ? 'N' : 'S'}_` +
            `${Math.abs(lonMin).toFixed(1)}${lonMin >= 0 ? 'E' : 'W'}-` +
            `${Math.abs(lonMax).toFixed(1)}${lonMax >= 0 ? 'E' : 'W'}`;
        const sourceName = `${ds.id}_${regionLabel}`;

        return {
            nLat,
            nLon,
            nDepth,
            cellCount: sliceSize,
            steps,
            speedAll,
            dirAll,
            speed3D,
            direction3D,
            depthAxis: depths.slice(),
            maxSpeed,
            latMin,
            latMax,
            lonMin,
            lonMax,
            firstMs,
            lastMs,
            intervalSeconds,
            firstISOCompact,
            lastISOCompact,
            regionLabel,
            sourceName,
            is3D: true,
        };
    }

    /**
     * Push an S-111 arrow layer for derived currents state.
     * @param {Object} derived - state from `_buildCurrentsDerivedState` or
     *   `_buildCurrents3DDerivedState`. When the 3D derived state is passed,
     *   `extras3D` is handed to `S111Renderer.visualize` so particle-mode
     *   can render a 3D sampler while arrows stay on the surface slab.
     * @returns {Object|null} the new layer, or null on failure
     * @private
     */
    _renderCurrentsLayer(derived) {
        const APP = window.APP;
        const s111Renderer = APP?.s111Renderer;
        if (!s111Renderer) return null;
        const {
            nLat,
            nLon,
            nDepth,
            steps,
            speedAll,
            dirAll,
            speed3D,
            direction3D,
            depthAxis,
            maxSpeed,
            latMin,
            latMax,
            lonMin,
            lonMax,
            firstISOCompact,
            lastISOCompact,
            intervalSeconds,
            sourceName,
            is3D,
        } = derived;
        const extras3D = is3D ? { speed3D, direction3D, depthAxis } : null;
        return s111Renderer.visualize(
            {
                grid: { nLon, nLat, nDepth: nDepth || 1 },
                is3D: !!is3D,
                depthAxis: depthAxis || null,
                time: {
                    steps,
                    first: firstISOCompact,
                    last: lastISOCompact,
                    intervalSeconds,
                },
                bounds: { west: lonMin, east: lonMax, south: latMin, north: latMax },
                speed: { max: maxSpeed || 1 },
                // S-111 renderer's no-data gate is `spd <= noData + 1`
                // (rejects the -9999 sentinel the derived-state builders
                // stamp on land / NaN cells) plus a sub-threshold floor
                // of 1e-4 m/s (0.1 mm/s) to catch the exact `u=v=0`
                // zeros NCOM ships for below-seabed cells. Real deep
                // thermohaline flow is ≥ 1 mm/s, so legitimate slow
                // currents stay visible.
                noDataValue: -9999,
            },
            speedAll,
            dirAll,
            sourceName,
            extras3D
        );
    }

    /**
     * Assemble a multi-frame currents stream into the speed/direction
     * arrays S111Renderer consumes, build a Dataset of dataSpec
     * S111_CURRENT under the "Remote Streams" group, and wire the
     * timeline adapter. The arrow mesh lives in APP.s111Renderer.layers
     * alongside any IHO S-111 layers; the Dataset owns a minimal
     * tier/period/layer hierarchy pointing at its own layerIndex so the
     * Outliner can render sub-nodes and visibility toggles.
     * @param {Array<Object>} frames
     * @param {{latAscending: boolean, is3D?: boolean}} opts
     * @private
     */
    _finalizeCurrentsStream(frames, opts) {
        const APP = window.APP;
        const s111Renderer = APP?.s111Renderer;
        if (!s111Renderer || !frames?.length) return;

        const param = this._selectedParameter;
        const ds = this._selectedDataset;
        const derived = opts?.is3D
            ? this._buildCurrents3DDerivedState(frames, opts, ds)
            : this._buildCurrentsDerivedState(frames, opts, ds);
        const {
            latMin,
            latMax,
            lonMin,
            lonMax,
            firstMs,
            lastMs,
            regionLabel,
            sourceName,
            nLat,
            nLon,
            steps,
            maxSpeed,
        } = derived;
        const newLayer = this._renderCurrentsLayer(derived);
        if (newLayer) s111Renderer._applyLayerVisibility(newLayer, true);

        // Minimal hierarchy so OutlinerPanel renders a sub-tree for this
        // dataset (same code path as IHO S-111). One tier → one period →
        // one layer, keyed by layerIndex so visibility toggles land on
        // the right mesh via the s111:visibility:changed handler.
        const tierKey = 'currents';
        const periodKey = 'stream';
        const timePeriodLabel =
            new Date(firstMs).toISOString().slice(0, 10) + ' → ' + new Date(lastMs).toISOString().slice(0, 10);
        const datasetName = `${ds.title || ds.id} — Currents (${regionLabel})`;

        const currentsDs = new Dataset({
            name: datasetName,
            dataSpec: DataSpec.S111_CURRENT,
            dataSource: {
                type: 'erddap-stream-currents',
                path: `${this._selectedServer}/griddap/${ds.id}`,
                format: 'erddap',
                serverUrl: this._selectedServer,
                datasetId: ds.id,
                parameter: CURRENTS_UV_PSEUDO_ID,
                variables: [this._currentsPair.u.id, this._currentsPair.v.id],
                extents: this._extentValues || {},
                strides: { ...this._strides },
            },
            dataMetadata: {
                group: 'Remote Streams',
                description: `Streamed currents from ${this._selectedServer}${derived.is3D ? ` (${derived.nDepth} depths)` : ''}`,
                bounds: { lon: [lonMin, lonMax], lat: [latMin, latMax] },
                unit: param.units || 'm/s',
                remoteQuery: this._buildRemoteQuery(),
                currentsMode: derived.is3D ? '3D' : 'surface',
                ...(derived.is3D ? { currentsDepthAxis: derived.depthAxis } : {}),
            },
            visualization: { visible: true, projection: 'planar' },
            s111Metadata: {
                hierarchy: {
                    [tierKey]: {
                        label: derived.is3D ? `Currents (3D, ${derived.nDepth} depths)` : 'Currents',
                        periods: {
                            [periodKey]: {
                                label: timePeriodLabel,
                                year: new Date(firstMs).getUTCFullYear().toString(),
                                org: 'Stream',
                                layers: [
                                    {
                                        layerIndex: newLayer?.layerIndex ?? 0,
                                        name: sourceName,
                                        areaCode: regionLabel,
                                        visible: true,
                                    },
                                ],
                            },
                        },
                    },
                },
                timeRange: { min: firstMs, max: lastMs },
                layerCount: 1,
                year: new Date(firstMs).getUTCFullYear().toString(),
                org: 'Stream',
            },
        });

        if (APP.projectManager) {
            APP.projectManager.addDataset(currentsDs);
        }

        // Track the streamed currents dataset on APP for cross-module access
        // (visibility handler, timeline sync). Multiple concurrent streams
        // can coexist — keep them in a Set.
        if (!APP._streamedCurrentsDatasetIds) {
            APP._streamedCurrentsDatasetIds = new Set();
        }
        APP._streamedCurrentsDatasetIds.add(currentsDs.id);

        // Timeline: register the S-111 adapter with TimelineAnimator if it
        // isn't already (IHO S-111 auto-load does this on finalize, but a
        // session with no IHO data reaches here without it). The adapter
        // scrubs ALL visible S-111 layers, so one registration covers both
        // IHO + streamed currents.
        if (APP.timelineAnimator && !APP._s111TimelineAdapter) {
            APP._s111TimelineAdapter = s111Renderer._createTimelineAdapter();
            APP.timelineAnimator.registerRenderer(APP._s111TimelineAdapter);
        }
        if (APP.timelinePanel && steps > 1) {
            APP.timelinePanel.setTimeRange({ min: firstMs, max: lastMs });
            APP.timelinePanel.setTitle(`Timeline: Currents — ${datasetName}`);
            APP.timelinePanel.show();
        }

        // Activate the new dataset (fires ACTIVE_DATASET_CHANGED → go-to bar,
        // gradient sync, etc.). Per-dataset volumetric texture swap doesn't
        // apply here because S111_CURRENT has no volumetric slot.
        if (APP.projectManager?.setActiveDataset) {
            APP.projectManager.setActiveDataset(currentsDs.id);
        }

        // Bring arrows into the current viewport — viewport may have moved
        // since visualize() first ran refreshScale() with stale bounds.
        s111Renderer.updatePositions();

        eventBus.emit(RemoteDataEvents.DATASET_IMPORTED, { dataset: currentsDs, schema: null });
        if (this.onImport) this.onImport(currentsDs, null);

        log.info(
            `Currents stream complete: ${steps} frames, ${nLat}×${nLon} grid, maxSpeed=${maxSpeed.toFixed(2)} m/s`
        );
    }

    /**
     * Resolve the list of timestamps to stream from the user's time pickers.
     *
     *   Single-instant pick (start === end)    → exactly 1 frame at start.
     *   Range pick (start < end)               → all native timestamps in
     *                                            [start, end], subsampled
     *                                            evenly to MAX_TIME_FRAMES.
     *
     * Reuses the time coordinate already cached by _loadTimeCoordinateForGraph
     * when present; otherwise fetches it on demand.
     *
     * @private
     * @returns {Promise<Array<{iso: string, ms: number}>>}
     */
    async _resolveTimeFrameList(loader, serverUrl, datasetId) {
        const MAX_TIME_FRAMES = 32;

        const startVal = this._timeStart?.input.value;
        const endVal = this._timeEnd?.input.value;

        // Defensive defaults — if neither input is set, fall back to the
        // dataset's earliest extent (matches pre-S7 behaviour).
        const startISO = startVal ? `${startVal}T00:00:00Z` : this._extents.time?.min || new Date().toISOString();
        const endISO = endVal ? `${endVal}T23:59:59Z` : startISO;

        const startMs = new Date(startISO).getTime();
        const endMs = new Date(endISO).getTime();

        // Single-instant pick → one frame at start.
        if (!startVal || !endVal || startVal === endVal || !(endMs > startMs)) {
            return [{ iso: startISO, ms: startMs }];
        }

        // Multi-frame: enumerate native timestamps in range. Reuse the cached
        // density-graph timestamps when available; otherwise fetch via the
        // loader's normalizer so DAP2 raw values get the CF-units conversion.
        let timestamps = this._timeDensity?.timestamps;
        if (!timestamps?.length) {
            try {
                timestamps = await loader.fetchTimestamps(serverUrl, datasetId);
            } catch (err) {
                log.warn('Time coordinate fetch failed mid-stream — falling back to single frame', err);
                return [{ iso: startISO, ms: startMs }];
            }
        }

        const inRange = [];
        for (const ms of timestamps) {
            if (ms >= startMs && ms <= endMs) inRange.push(ms);
        }
        if (inRange.length === 0) {
            return [{ iso: startISO, ms: startMs }];
        }

        // Subsample evenly when the range is huge — 32 keeps the GPU
        // texture pool + per-frame ingest cost manageable for an MVP.
        let picks = inRange;
        if (inRange.length > MAX_TIME_FRAMES) {
            picks = [];
            const stride = (inRange.length - 1) / (MAX_TIME_FRAMES - 1);
            for (let i = 0; i < MAX_TIME_FRAMES; i++) {
                picks.push(inRange[Math.round(i * stride)]);
            }
            log.info(`Time range yielded ${inRange.length} timestamps — subsampled to ${MAX_TIME_FRAMES}`);
        }

        return picks.map((ms) => ({ iso: new Date(ms).toISOString(), ms }));
    }

    /**
     * Build a detail payload for the error dialog from an enriched Error
     * (queryUrl / httpStatus / responseBody / responseBodyHTML attached by
     * ERDDAPStreamLoader). If the server returned HTML, render it in the
     * sandboxed iframe path; otherwise fall back to the plain-text block.
     *
     * @private
     * @returns {null | {text?: string, html?: string}}
     */
    _formatErrorDetails(err) {
        const textParts = [];
        if (err.queryUrl) textParts.push(`Query URL:\n${err.queryUrl}`);
        if (err.httpStatus) textParts.push(`HTTP Status: ${err.httpStatus}`);

        // HTML response: put the body in the iframe path, keep URL/status as text context.
        if (err.responseBodyHTML) {
            return {
                text: textParts.length ? textParts.join('\n\n') : undefined,
                html: String(err.responseBodyHTML),
            };
        }

        if (err.responseBody) {
            const body = String(err.responseBody).slice(0, 2000);
            textParts.push(`Server Response:\n${body}`);
        }
        return textParts.length ? { text: textParts.join('\n\n') } : null;
    }

    /**
     * Normalise a whole-volume buffer to shader [0,1] space and apply the
     * row-flip rule so `output[row=0]` is always the northernmost row,
     * regardless of the source server's storage order. Returns a fresh
     * `Float32Array` of the same length — does not mutate `values`.
     *
     * Row orientation: ERDDAP ascending-lat datasets (NCOM, HYCOM) return
     * row 0 = min lat (south). The PRISM volume mesh convention places
     * texture v=0 at the mesh's north edge (matches the `normY = (latMax -
     * lat) / latRange` inversion used by the planar coastline + S-111
     * renderers). Flip rows on write to align. Descending sources already
     * start with row 0 = north; write linearly.
     *
     * @private
     */
    _processVolumeData(values, info, lo, span, latAscending) {
        const { nLon, nLat, nDepth } = info;
        const total = nLon * nLat * nDepth;
        const out = new Float32Array(total);
        const sliceSize = nLon * nLat;
        const flipRows = !!latAscending;

        if (flipRows) {
            for (let z = 0; z < nDepth; z++) {
                const sliceOff = z * sliceSize;
                for (let row = 0; row < nLat; row++) {
                    const srcBase = sliceOff + (nLat - 1 - row) * nLon;
                    const dstBase = sliceOff + row * nLon;
                    for (let col = 0; col < nLon; col++) {
                        const v = values[srcBase + col];
                        const t = (v - lo) / span;
                        out[dstBase + col] = t < 0 ? 0 : t > 1 ? 1 : t;
                    }
                }
            }
        } else {
            for (let i = 0; i < total; i++) {
                const v = values[i];
                const t = (v - lo) / span;
                out[i] = t < 0 ? 0 : t > 1 ? 1 : t;
            }
        }
        return out;
    }

    /**
     * After streaming completes: attach the fully-populated planar + spherical
     * textures to a new Dataset, reposition the viewport/mesh onto the streamed
     * bounds, then register + activate the Dataset. The ACTIVE_DATASET_CHANGED
     * handler in prism-app.html performs the actual texture swap into
     * VolumeRenderer — _finalizeStream never touches the live renderer's
     * texture slots, so any previously-active dataset (e.g. Prof. Spakman's
     * UU-P07) keeps its own textures intact.
     *
     * S7: `frames` is always an array of length ≥ 1. Frame 0 supplies the
     * initial texture / data array binding; frames.length > 1 wires a
     * TimelineAnimator adapter that swaps planar textures via
     * VolumeRenderer.setVolumeTexture without rebuilding the renderer.
     *
     * @param {Object} param  — selected ERDDAP parameter descriptor
     * @param {Array<Object>} frames — output of _streamOneFrame, length ≥ 1
     */
    _finalizeStream(param, frames) {
        if (!frames?.length) return;
        const frame0 = frames[0];
        if (!frame0?.planarTexture) return;

        // Anchor _streamState on frame 0 for downstream helpers
        // (_buildSphericalTextureFromStream reads .array / .lats / .lons).
        this._streamState = {
            texture: frame0.planarTexture,
            array: frame0.planarArray,
            nLon: frame0.nLon,
            nLat: frame0.nLat,
            nDepth: frame0.nDepth,
            lats: frame0.lats,
            lons: frame0.lons,
            latAscending: frame0.latAscending,
            dimsLocked: true,
        };

        const s = this._streamState;
        const ds = this._selectedDataset;
        const actualRange = this._resolveActualRange();
        const sub = this._valueSubRange || { min: actualRange.min, max: actualRange.max };
        const selectedMin = Number.isFinite(sub.min) ? sub.min : actualRange.min;
        const selectedMax = Number.isFinite(sub.max) ? sub.max : actualRange.max;

        const lonMin = this._extentValues?.lon?.min ?? this._extents.lon.min;
        const lonMax = this._extentValues?.lon?.max ?? this._extents.lon.max;
        const latMin = this._extentValues?.lat?.min ?? this._extents.lat.min;
        const latMax = this._extentValues?.lat?.max ?? this._extents.lat.max;

        // Depth bounds — convert to signed altitude in METRES (Operation Sea
        // Level Datum, S8). ERDDAP depth axes are positive-downward (standard
        // oceanographic convention); altitude is positive-upward, so
        // altitude = -depth. Units in the source file may be metres (NCOM,
        // HYCOM) or already kilometres; normalise to metres before flipping
        // sign so ViewportManager places the mesh correctly against the
        // sea-level datum.
        const depthUnits = (this._canonicalInfo?.axes?.depth?.units || '').toLowerCase().trim();
        const depthMinRaw = this._extentValues?.depth?.min ?? this._extents.depth?.min ?? 0;
        const depthMaxRaw = this._extentValues?.depth?.max ?? this._extents.depth?.max ?? 0;
        const kmToM = depthUnits === 'km' || depthUnits === 'kilometers' || depthUnits === 'kilometer' ? 1000 : 1;
        // Altitude convention: top = shallowest (most negative depth flipped
        // → largest altitude); bottom = deepest (most positive depth flipped
        // → most negative altitude).
        const topAltM = -Math.min(depthMinRaw, depthMaxRaw) * kmToM;
        const bottomAltM = -Math.max(depthMinRaw, depthMaxRaw) * kmToM;

        const dataset = new Dataset({
            name: `${ds.title || ds.id} — ${param.longName || param.id}`,
            dataSpec: DataSpec.VOLUMETRIC_3D,
            dataSource: {
                type: 'erddap-stream',
                path: `${this._selectedServer}/griddap/${ds.id}`,
                format: 'erddap',
                serverUrl: this._selectedServer,
                datasetId: ds.id,
                parameter: param.id,
                extents: this._extentValues || {},
                strides: { ...this._strides },
            },
            dataMetadata: {
                dimensions: { x: s.nLon, y: s.nLat, z: s.nDepth },
                bounds: {
                    lon: [lonMin, lonMax],
                    lat: [latMin, latMax],
                    // Signed altitude in METRES, [topAltM, bottomAltM].
                    // For NCOM's 0..5 km depth: [0, -5000]. S8 convention.
                    depth: [topAltM, bottomAltM],
                },
                actualRange: { min: actualRange.min, max: actualRange.max },
                valueRange: { min: selectedMin, max: selectedMax },
                unit: param.units || '',
                description: `Streamed from ${this._selectedServer}`,
                group: 'Remote Streams',
                // Verbatim cascade snapshot — marks the dataset as
                // remote-origin + seeds OutlinerPanel's re-access path.
                remoteQuery: this._buildRemoteQuery(),
            },
            visualization: {
                visible: true,
                projection: 'planar',
                renderMode: 'iso',
                thresholdMin: 0.0,
                thresholdMax: 1.0,
                opacity: 0.8,
                lighting: 1.0,
                raySteps: 300,
            },
        });

        const APP = window.APP;

        // Build the spherical Data3DTexture by embedding the streamed region
        // into a full-world WORLD_SIZE grid. Cells outside the streamed box
        // stay zero (transparent in the DVR shader), so switching to spherical
        // projection shows the streamed region positioned on the globe rather
        // than the previous dataset's stale texture. Returns a detached
        // texture — we park it on the Dataset, not on the renderer.
        const sphericalTex = this._buildSphericalTextureFromStream();

        // S9 commit 2: swap frame 0's ready-filled texture for a ZERO-filled
        // placeholder. The dataset activates with the empty slab, then
        // _progressiveFillTexture copies `planarArray` into the placeholder's
        // image.data over rAF — the user sees the volume fill in ~80 ms,
        // matching pre-S9's perceived slice-by-slice UX without the 40×
        // HTTP overhead. Store the original filled texture in `_filledTexture`
        // so the timeline adapter can still route to it after the fill
        // completes (adapter uses `planarTexture`, so no change there for
        // frames 1..N which skip the placeholder swap).
        const zeroArr = new Float32Array(frame0.nLon * frame0.nLat * frame0.nDepth);
        const zeroTex = new THREE.Data3DTexture(zeroArr, frame0.nLon, frame0.nLat, frame0.nDepth);
        zeroTex.format = THREE.RedFormat;
        zeroTex.type = THREE.FloatType;
        zeroTex.minFilter = THREE.LinearFilter;
        zeroTex.magFilter = THREE.LinearFilter;
        zeroTex.unpackAlignment = 1;
        zeroTex.needsUpdate = true;
        const frame0FilledTexture = frame0.planarTexture; // original (data-filled)
        frame0.planarTexture = zeroTex;
        frame0._progressiveTarget = zeroTex;

        // Attach BOTH textures to the Dataset. The ACTIVE_DATASET_CHANGED
        // handler (prism-app.html) picks them up and swaps them into
        // VolumeRenderer's slots when the dataset activates below.
        if (typeof dataset.setVolumeData === 'function') {
            // Pass the ZERO placeholder — the mesh activates with an empty
            // slab and fills in progressively below.
            dataset.setVolumeData(s.array, zeroTex);
        }
        if (sphericalTex && typeof dataset.setSphericalVolumeTexture === 'function') {
            dataset.setSphericalVolumeTexture(sphericalTex);
        }

        // Remember the streamed dataset's viewport so that switching back
        // to it later (after e.g. activating UU-P07 in between) restores
        // the correct lon/lat window. Read by _swapVolumeTexturesForDataset
        // in prism-app.html — which handles the viewport reposition +
        // layer-sync chain + mesh scale itself.
        dataset._viewportGeo = { lon: [lonMin, lonMax], lat: [latMin, latMax] };
        if (frame0.depths?.length > 1) dataset._depthLevels = frame0.depths;

        if (APP.volumeRenderer?.root) APP.volumeRenderer.root.visible = true;

        // ── Multi-frame: wire timeline adapter for setProgress(0..1) ─────
        // Single-frame stays single-texture (no timeline). Multi-frame
        // attaches all per-frame planar textures + an adapter that swaps
        // VolumeRenderer.setVolumeTexture per scrub. Pattern mirrors
        // _createS104TimelineAdapter in prism-app.html. Spherical playback
        // is deferred — frame[0] is the displayed spherical texture.
        if (frames.length > 1 && typeof dataset.setStreamedFrames === 'function') {
            const tMin = frames[0].timeMs;
            const tMax = frames[frames.length - 1].timeMs;
            dataset.setStreamedFrames(
                frames,
                { min: tMin, max: tMax },
                this._createStreamedFrameAdapter(frames, dataset.id)
            );
            log.info(
                `Streamed timeline ready: ${frames.length} frames, ` +
                    `${new Date(tMin).toISOString()} → ${new Date(tMax).toISOString()}`
            );
        }

        if (APP.projectManager) {
            APP.projectManager.addDataset(dataset);
            // Do NOT reassign projectManager.volumeDatasetId — that slot is
            // the canonical pointer to the auto-loaded UU-P07 volume and is
            // used by five handlers in prism-app.html (go-to-layer center +
            // radius, setProjection visibility check, VISIBILITY_CHANGED
            // routing, dataset render-order map) as the identity test for
            // "the" primary volumetric dataset. With per-dataset textures
            // (S5), every streamed volumetric dataset coexists with UU-P07;
            // they're distinguished by dataSpec === VOLUMETRIC_3D, not by
            // this legacy ID slot. Hijacking it made those five handlers
            // misfire on UU-P07 after a stream — the "Spakman strike".
            // setActiveDataset fires ACTIVE_DATASET_CHANGED → the prism-app
            // handler swaps planar + spherical textures into VolumeRenderer,
            // re-scales the mesh for this dataset's depth bounds, and
            // (when present) registers the streamed timeline adapter with
            // TimelineAnimator.
            APP.projectManager.setActiveDataset(dataset.id);
        }

        // S9 commit 2: after activation (→ zero-placeholder bound to the
        // volume slot), progressively chunk-copy `planarArray` into the
        // placeholder's image.data. Each chunk flips `needsUpdate = true`
        // and awaits rAF — the user sees the slab fill in ~80 ms. Fire-and-
        // forget; cancellation is a no-op if the dataset is removed.
        void this._progressiveFillTexture(
            zeroTex,
            frame0.planarArray,
            frame0.nLon,
            frame0.nLat,
            frame0.nDepth,
            this._progressiveUploadChunks
        );
        // Once the placeholder fills in, frame 0's planarTexture is the
        // zeroTex (now filled). The original filled texture becomes redundant;
        // drop its backing array so it's GC'd. Skipped if the original is
        // already the same texture (defensive).
        if (frame0FilledTexture && frame0FilledTexture !== zeroTex) {
            frame0FilledTexture.dispose?.();
        }

        const schema = Dataset.inferControlSchema
            ? Dataset.inferControlSchema({
                  variables: [
                      {
                          name: param.id,
                          longName: param.longName,
                          units: param.units,
                          range: [actualRange.min, actualRange.max],
                      },
                  ],
                  dimensions: { x: true, y: true, z: true, time: true },
                  globalAttributes: {},
              })
            : null;

        eventBus.emit(RemoteDataEvents.DATASET_IMPORTED, { dataset, schema });
        if (this.onImport) this.onImport(dataset, schema);
    }

    /**
     * Copy `sourceArray` into `texture.image.data` in depth-slice chunks
     * spaced one rAF apart. Flips `needsUpdate = true` after each chunk so
     * Three.js re-uploads the texture to the GPU — the user sees the volume
     * fill progressively.
     *
     * Chunks are sized in depth slices so the visual progression is axis-
     * aligned (bottom→top fill). 8 slices/chunk on NCOM (40 depths) = 5
     * rAF ticks ≈ 80 ms at 60 fps. On larger volumes the chunk count
     * stays the same; each chunk is proportionally larger.
     *
     * @param {THREE.Data3DTexture} texture — the target texture (backing
     *   array must be pre-allocated and the same length as `sourceArray`)
     * @param {Float32Array} sourceArray — processed voxel data in layout
     *   `[z * nLon * nLat + y * nLon + x]`
     * @param {number} nLon
     * @param {number} nLat
     * @param {number} nDepth
     * @param {number} chunks — number of rAF-paced update passes
     * @private
     */
    async _progressiveFillTexture(texture, sourceArray, nLon, nLat, nDepth, chunks = 8) {
        const sliceSize = nLon * nLat;
        const target = texture?.image?.data;
        if (!target || target.length !== sourceArray.length) {
            // Dim mismatch — just snap the fill in one go.
            if (target && target.length === sourceArray.length) {
                target.set(sourceArray);
                texture.needsUpdate = true;
            }
            return;
        }
        const slicesPerChunk = Math.max(1, Math.ceil(nDepth / Math.max(1, chunks)));
        for (let zStart = 0; zStart < nDepth; zStart += slicesPerChunk) {
            const zEnd = Math.min(nDepth, zStart + slicesPerChunk);
            const srcOffset = zStart * sliceSize;
            const len = (zEnd - zStart) * sliceSize;
            target.set(sourceArray.subarray(srcOffset, srcOffset + len), srcOffset);
            texture.needsUpdate = true;
            // Yield to the renderer so the GPU sees the partial fill.
            await new Promise((resolve) => requestAnimationFrame(resolve));
        }
    }

    /**
     * Build the spherical Data3DTexture by embedding the streamed region into
     * a full-world WORLD_SIZE grid. The streamed region is nearest-neighbor
     * upsampled into the world grid's bounding box; cells outside stay 0.
     *
     * Depth mapping: streamed depth indices 0..nDepth-1 are stretched linearly
     * across all world z-slots, giving a radial band on the sphere that spans
     * the full depth range. Arguably the user's streamed depth range should
     * map to a proportional world-depth band, but WORLD_SIZE.z=29 is a soft
     * constant (UU-P07 fixture) rather than a physical depth axis, so stretch
     * is the cleaner default until we have a per-dataset world depth model.
     *
     * Session 5: returns the built Data3DTexture instead of binding it to
     * VolumeRenderer, so _finalizeStream can attach it to the new Dataset
     * without clobbering whatever texture the active dataset currently owns.
     *
     * @private
     * @returns {THREE.Data3DTexture|null}
     */
    _buildSphericalTextureFromStream() {
        const APP = window.APP;
        if (!APP?.WORLD_SIZE || !APP?.DATA_EXTENTS || !APP?.volumeRenderer) return null;

        const s = this._streamState;
        if (!s?.array || !s?.lats || !s?.lons) return null;

        const wW = APP.WORLD_SIZE.x;
        const wH = APP.WORLD_SIZE.y;
        const wD = APP.WORLD_SIZE.z;
        const { lonMin, lonMax, latMin, latMax } = APP.DATA_EXTENTS;
        const lonRange = lonMax - lonMin || 1;
        const latRange = latMax - latMin || 1;

        const { nLon, nLat, nDepth, array, lats, lons, latAscending } = s;
        if (nLon < 1 || nLat < 1 || nDepth < 1) return;

        const sphArray = new Float32Array(wW * wH * wD);
        const sliceSize = wW * wH;

        // ── Geographic bounds of the streamed region ──────────────────────
        // `lats` / `lons` come from the SERVER in native storage order; the
        // pixel order in `array` may differ for lat because _processVolumeData
        // flips ascending-lat datasets so that array row 0 = north (matches
        // PRISM's planar mesh convention). lon is never flipped — column 0
        // is always lons[0] regardless of ascending/descending.
        const sLatFirst = lats[0];
        const sLatLast = lats[nLat - 1];
        const sLonFirst = lons[0];
        const sLonLast = lons[nLon - 1];
        const sLatMin = Math.min(sLatFirst, sLatLast);
        const sLatMax = Math.max(sLatFirst, sLatLast);
        const sLonMin = Math.min(sLonFirst, sLonLast);
        const sLonMax = Math.max(sLonFirst, sLonLast);

        // The lat that lives at array row 0 (and at row nLat-1) — always
        // expressed as "the north edge of the array data" / "the south
        // edge", regardless of source ordering. Used to map world lat →
        // array sy. S6 fix: pre-S7 this read `lats[0]` directly which on
        // NCOM (ascending lat, rows flipped) inverted the sphere texture
        // — Mediterranean rendered with north and south swapped.
        const arrayLatNorth = latAscending ? sLatMax : sLatFirst;
        const arrayLatSouth = latAscending ? sLatMin : sLatLast;
        const arrayLatRange = arrayLatNorth - arrayLatSouth || 1; // > 0

        // World bounding-box cells that fall inside the streamed region.
        const wxStart = Math.max(0, Math.floor(((sLonMin - lonMin) / lonRange) * wW));
        const wxEnd = Math.min(wW, Math.ceil(((sLonMax - lonMin) / lonRange) * wW) + 1);
        const wyStart = Math.max(0, Math.floor(((latMax - sLatMax) / latRange) * wH));
        const wyEnd = Math.min(wH, Math.ceil(((latMax - sLatMin) / latRange) * wH) + 1);

        // Lon stays signed: lons[0] is always at column 0.
        const lonSpan = sLonLast - sLonFirst || 1;

        for (let wz = 0; wz < wD; wz++) {
            // Map world z [0..wD-1] linearly to streamed z [0..nDepth-1].
            let sz = Math.floor((wz / Math.max(1, wD - 1)) * (nDepth - 1));
            if (sz < 0) sz = 0;
            else if (sz >= nDepth) sz = nDepth - 1;
            const srcSlice = sz * nLon * nLat;
            const dstSlice = wz * sliceSize;

            for (let wy = wyStart; wy < wyEnd; wy++) {
                // Invert world y → lat. The world Y axis runs north (wy=0)
                // to south (wy=wH-1), so larger wy = lower lat.
                const lat = latMax - (wy + 0.5) * (latRange / wH);
                // Map lat → array sy: sy=0 lives at arrayLatNorth, sy=nLat-1
                // at arrayLatSouth, regardless of source storage order.
                let sy = Math.round(((arrayLatNorth - lat) / arrayLatRange) * (nLat - 1));
                if (sy < 0) sy = 0;
                else if (sy >= nLat) sy = nLat - 1;
                const srcRow = srcSlice + sy * nLon;
                const dstRow = dstSlice + wy * wW;

                for (let wx = wxStart; wx < wxEnd; wx++) {
                    const lon = lonMin + (wx + 0.5) * (lonRange / wW);
                    let sx = Math.round(((lon - sLonFirst) / lonSpan) * (nLon - 1));
                    if (sx < 0) sx = 0;
                    else if (sx >= nLon) sx = nLon - 1;
                    sphArray[dstRow + wx] = array[srcRow + sx];
                }
            }
        }

        // Build a detached Data3DTexture — do NOT bind it to the renderer.
        // The caller (usually _finalizeStream) attaches it to the new Dataset
        // and the ACTIVE_DATASET_CHANGED handler swaps it into the renderer
        // when the dataset becomes active.
        const tex = new THREE.Data3DTexture(sphArray, wW, wH, wD);
        tex.format = THREE.RedFormat;
        tex.type = THREE.FloatType;
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.unpackAlignment = 1;
        tex.needsUpdate = true;
        log.info(`Spherical texture built from streamed region: ${wW}×${wH}×${wD}`);
        return tex;
    }

    /** Cancel an in-flight stream. */
    _cancelStream() {
        if (this._streamLoader) this._streamLoader.abort();
        this._setStatus('Cancelling stream...', 'info');
    }

    /** Toggle the streaming UI (progress bar + cancel button). */
    _showStreamingUI(streaming) {
        this._progressContainer.style.display = streaming ? 'block' : 'none';
        this._cancelBtn.style.display = streaming ? 'block' : 'none';
        this._importBtn.disabled = streaming;
        if (!streaming) this._progressBar.style.width = '0%';
    }

    // ───────────────────────────────────────────────────────────────────
    // Re-access flow (Outliner dblclick → Apply)
    // ───────────────────────────────────────────────────────────────────

    /**
     * Open the panel pre-seeded with the dataset's stored cascade query.
     * Walks the cascade protocol → server → dataset → parameter, waits
     * for each async step, then seeds extents/strides/time/valueSubRange
     * and swaps the action button to "Apply".
     *
     * Silently returns when the dataset has no `remoteQuery` (non-remote
     * origin) — the Outliner already filters these, but we gate here too
     * so programmatic callers can't fall off the happy path.
     *
     * @param {Object} dataset — Dataset instance from ProjectManager
     */
    async openForReconfigure(dataset) {
        const q = dataset?.dataMetadata?.remoteQuery;
        if (!q || !q.protocolId || !q.serverUrl || !q.datasetId || !q.parameter?.id) {
            log.warn('openForReconfigure: dataset has no usable remoteQuery');
            return;
        }

        // Fresh start. `_resetFrom('server')` tears down every downstream
        // row and aborts in-flight loaders so we don't collide with a
        // cascade the user had half-configured before the dblclick fired.
        this._resetFrom('server');
        this._reaccessDataset = dataset;
        this._reaccessOriginalQuery = q;
        this._reaccessSeed = q;
        // Seeding flag gates `_onProtocolChanged`'s auto-exit so the
        // programmatic protocol/server/dataset nudges in the walk below
        // don't self-cancel the re-access mode.
        this._reaccessSeeding = true;
        if (!this.visible) this.show();

        try {
            // Protocol → triggers fetchServers
            this._protocolSection.select.value = q.protocolId;
            await this._onProtocolChanged();
            if (this._reaccessDataset !== dataset) return; // user bailed mid-flight

            // Server. Prefer a known-registered server; fall back to custom URL.
            const serverSel = this._serverSection.select;
            const known = Array.from(serverSel.options).some((o) => o.value === q.serverUrl);
            if (known) {
                serverSel.value = q.serverUrl;
                await this._onServerChanged();
            } else {
                serverSel.value = '__custom__';
                await this._onServerChanged();
                this._customUrlInput.value = q.serverUrl;
                await this._onCustomServerConfirmed();
            }
            if (this._reaccessDataset !== dataset) return;

            // Dataset — the dropdown only shows the first 200 datasets for
            // perf (the filter narrows it further). Consult the full list
            // `_datasets` for existence, then force-append a DOM option for
            // the seeded dataset if it isn't already there so `select.value=`
            // sticks. A provider that purged the dataset outright still fails
            // gracefully — we fall back to the filter + warn.
            const datasetSel = this._datasetSection.select;
            const datasetExists = this._datasets.some((d) => d.id === q.datasetId);
            if (!datasetExists) {
                this._setStatus(`Dataset "${q.datasetId}" not found on server — pick a replacement`, 'warn');
                return;
            }
            const hasOption = Array.from(datasetSel.options).some((o) => o.value === q.datasetId);
            if (!hasOption) {
                const opt = document.createElement('option');
                opt.value = q.datasetId;
                const meta = this._datasets.find((d) => d.id === q.datasetId);
                opt.textContent = meta?.title || q.datasetId;
                datasetSel.appendChild(opt);
            }
            datasetSel.value = q.datasetId;
            await this._onDatasetChanged();
            if (this._reaccessDataset !== dataset) return;

            // Parameter (sync — triggers probe async, but that races without
            // blocking us). `_buildExtentSliders` already ran inside
            // `_onDatasetChanged` and consumed `_reaccessSeed`, so extents +
            // strides are in place. We still need to seed time pickers + the
            // action-button label.
            const paramSel = this._paramSection.select;
            const hasParam = Array.from(paramSel.options).some((o) => o.value === q.parameter.id);
            if (!hasParam) {
                this._setStatus(`Parameter "${q.parameter.id}" not found — pick a replacement`, 'warn');
                return;
            }
            paramSel.value = q.parameter.id;
            if (this._reaccessDataset !== dataset) return;
            this._onParameterChanged();

            // Time pickers — override the midpoint defaults from the stored
            // cascade. The density widget below them reads input.value on
            // 'change', so fire the event after assignment.
            if (q.timeRange && this._timeStart?.input && this._timeEnd?.input) {
                if (q.timeRange.start) {
                    this._timeStart.input.value = q.timeRange.start;
                    this._timeStart.input.dispatchEvent(new Event('change'));
                }
                if (q.timeRange.end) {
                    this._timeEnd.input.value = q.timeRange.end;
                    this._timeEnd.input.dispatchEvent(new Event('change'));
                }
            }

            this._refreshActionLabel();
            this._setStatus(`Re-access: ${dataset.name}. Adjust and press Apply.`, 'info');
        } finally {
            this._reaccessSeeding = false;
        }
    }

    /**
     * Show stored query info for non-cascade remote datasets (REST-API).
     * Displays a dialog with a read-only summary of the query parameters.
     * @param {Object} dataset — Dataset instance
     */
    showQueryInfo(dataset) {
        const q = dataset?.dataMetadata?.remoteQuery;
        if (!q) return;

        // Build human-readable summary
        const parts = [];
        if (q.baseUrl) parts.push(`<b>Base URL:</b> <code>${q.baseUrl}</code>`);
        if (q.type) parts.push(`<b>Type:</b> ${q.type}`);
        if (q.mergeStrategy) parts.push(`<b>Merge:</b> ${q.mergeStrategy}`);
        if (q.requests?.length) {
            parts.push('<b>Requests:</b>');
            for (const req of q.requests) {
                parts.push(`&nbsp;&nbsp;\u2022 ${req.label || 'Request'}`);
                if (req.params) {
                    for (const [k, v] of Object.entries(req.params)) {
                        parts.push(`&nbsp;&nbsp;&nbsp;&nbsp;<code>${k}</code>: ${v}`);
                    }
                }
            }
        }
        if (q.savedAt) {
            parts.push(`<b>Fetched:</b> ${new Date(q.savedAt).toLocaleString()}`);
        }

        PrismDialog.show({
            title: `Remote Query \u2014 ${dataset.name}`,
            message: parts.join('<br>'),
            rawHtml: true,
            buttons: [{ label: 'Close', value: null, primary: true }],
        });
        log.info(`Showing query info for: ${dataset.name}`);
    }

    /**
     * Open the panel pre-populated for a REST-API dataset's stored query.
     * Walks the REST cascade: protocol → server → dataset → parameter,
     * matching the stored query to a preset or falling back to custom.
     * @param {Object} dataset — Dataset instance with dataMetadata.remoteQuery
     */
    async openForRestReconfigure(dataset) {
        const q = dataset?.dataMetadata?.remoteQuery;
        if (!q || q.type !== 'rest-api') {
            log.warn('openForRestReconfigure: not a REST-API query');
            return;
        }

        if (!this.visible) this.show();

        // Protocol → REST API
        this._protocolSection.select.value = 'rest';
        await this._onProtocolChanged();

        // Server → match baseUrl to a known server option
        const serverSel = this._serverSection.select;
        const known = Array.from(serverSel.options).some((o) => o.value === q.baseUrl);
        if (known) {
            serverSel.value = q.baseUrl;
        } else {
            // Fall back to custom URL
            serverSel.value = '__custom__';
        }
        await this._onServerChanged();
        if (serverSel.value === '__custom__' && this._customUrlInput) {
            this._customUrlInput.value = q.baseUrl;
            this._customUrlInput.dispatchEvent(new Event('change'));
            await this._onServerChanged();
        }

        // Dataset → select first endpoint (typically 'query')
        const dsSel = this._datasetSection.select;
        if (dsSel.options.length > 1) {
            dsSel.selectedIndex = 1; // first non-placeholder
            await this._onDatasetChanged();
        }

        // Parameter → try to match stored requests to a preset
        const paramSel = this._paramSection.select;
        if (this._parameters?.length && q.requests?.length) {
            let matched = false;
            for (const param of this._parameters) {
                if (!param.isPreset) continue;
                const cfg = param.presetConfig;
                // Match single-request presets
                if (!cfg.multi && q.requests.length === 1 && cfg.params) {
                    const storedQS = new URLSearchParams(q.requests[0].params).toString();
                    const presetQS = new URLSearchParams(cfg.params).toString();
                    if (storedQS === presetQS) {
                        paramSel.value = param.id;
                        matched = true;
                        break;
                    }
                }
                // Match multi-request presets
                if (cfg.multi && q.requests.length === cfg.multi.length) {
                    const allMatch = cfg.multi.every((mp, i) => {
                        const pQS = new URLSearchParams(mp).toString();
                        const sQS = new URLSearchParams(q.requests[i]?.params || {}).toString();
                        return pQS === sQS;
                    });
                    if (allMatch) {
                        paramSel.value = param.id;
                        matched = true;
                        break;
                    }
                }
            }
            if (!matched) {
                // Fall back to custom query, pre-fill fields from first request
                paramSel.value = '__custom__';
            }
            this._onParameterChanged();

            // If custom was selected, populate the query field inputs
            if (!matched && q.requests[0]?.params && this._restFieldInputs) {
                for (const [key, val] of Object.entries(q.requests[0].params)) {
                    if (key === 'format') continue; // implicit
                    const input = this._restFieldInputs[key];
                    if (input) input.value = val;
                }
            }
        }

        // Store reference so _importRestData can update instead of creating new
        this._restReconfigureDataset = dataset;

        this._setStatus(`Re-access: ${dataset.name}. Adjust parameters and press Fetch & Import.`, 'info');
        log.info(`REST reconfigure opened for: ${dataset.name}`);
    }

    /**
     * Programmatic restore: walk the cascade from a stored remoteQuery
     * and auto-trigger streaming. Used by RecipeRunner to re-stream
     * lightweight project datasets that weren't embedded as binary.
     *
     * Unlike openForReconfigure, this does NOT enter re-access mode —
     * it seeds the cascade, streams fresh, and resolves when the
     * DATASET_IMPORTED event fires (or on timeout/error).
     *
     * @param {Object} query — remoteQuery shape from RecipeSerializer
     * @returns {Promise<Dataset|null>} the imported dataset, or null on failure
     */
    async restoreFromQuery(query) {
        const q = query;
        if (!q?.protocolId || !q?.serverUrl || !q?.datasetId || !q?.parameter?.id) {
            log.warn('restoreFromQuery: incomplete query — skipping');
            return null;
        }

        this._resetFrom('server');
        this._reaccessSeed = q;
        this._reaccessSeeding = true;
        if (!this.visible) this.show();

        try {
            // ── Protocol ─────────────────────────────────────────────
            this._protocolSection.select.value = q.protocolId;
            await this._onProtocolChanged();

            // ── Server ───────────────────────────────────────────────
            const serverSel = this._serverSection.select;
            const known = Array.from(serverSel.options).some((o) => o.value === q.serverUrl);
            if (known) {
                serverSel.value = q.serverUrl;
                await this._onServerChanged();
            } else {
                serverSel.value = '__custom__';
                await this._onServerChanged();
                this._customUrlInput.value = q.serverUrl;
                await this._onCustomServerConfirmed();
            }

            // ── Dataset ──────────────────────────────────────────────
            const datasetSel = this._datasetSection.select;
            const datasetExists = this._datasets.some((d) => d.id === q.datasetId);
            if (!datasetExists) {
                log.warn(`restoreFromQuery: dataset "${q.datasetId}" not found on server`);
                return null;
            }
            const hasOption = Array.from(datasetSel.options).some((o) => o.value === q.datasetId);
            if (!hasOption) {
                const opt = document.createElement('option');
                opt.value = q.datasetId;
                const meta = this._datasets.find((d) => d.id === q.datasetId);
                opt.textContent = meta?.title || q.datasetId;
                datasetSel.appendChild(opt);
            }
            datasetSel.value = q.datasetId;
            await this._onDatasetChanged();

            // ── Parameter ────────────────────────────────────────────
            const paramSel = this._paramSection.select;
            const hasParam = Array.from(paramSel.options).some((o) => o.value === q.parameter.id);
            if (!hasParam) {
                log.warn(`restoreFromQuery: parameter "${q.parameter.id}" not found`);
                return null;
            }
            paramSel.value = q.parameter.id;
            this._onParameterChanged();

            // Wait for probe to resolve (async — may take a few seconds)
            const probeStart = Date.now();
            while (this._probeState === 'probing' && Date.now() - probeStart < 30000) {
                await new Promise((r) => setTimeout(r, 200));
            }

            // ── Time pickers ─────────────────────────────────────────
            if (q.timeRange && this._timeStart?.input && this._timeEnd?.input) {
                if (q.timeRange.start) {
                    this._timeStart.input.value = q.timeRange.start;
                    this._timeStart.input.dispatchEvent(new Event('change'));
                }
                if (q.timeRange.end) {
                    this._timeEnd.input.value = q.timeRange.end;
                    this._timeEnd.input.dispatchEvent(new Event('change'));
                }
            }
        } catch (err) {
            log.warn('restoreFromQuery: cascade walk failed:', err.message || err);
            return null;
        } finally {
            this._reaccessSeeding = false;
        }

        // Guard: cascade must have populated selection
        if (!this._selectedDataset || !this._selectedParameter) {
            log.warn('restoreFromQuery: cascade seeding incomplete');
            return null;
        }

        // Guard: import gate must be ready (probe resolved, value range available)
        if (this._importBtn.disabled) {
            log.warn('restoreFromQuery: import gate not ready — probe failed or value range missing');
            return null;
        }

        // ── Auto-trigger import, await DATASET_IMPORTED ──────────
        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                unsub();
                log.warn('restoreFromQuery: timed out (5 min) waiting for stream');
                resolve(null);
            }, 300000);

            const unsub = eventBus.on(RemoteDataEvents.DATASET_IMPORTED, ({ dataset }) => {
                clearTimeout(timer);
                unsub();
                resolve(dataset);
            });

            try {
                this._importDataset();
            } catch (err) {
                clearTimeout(timer);
                unsub();
                log.warn('restoreFromQuery: import trigger failed:', err.message || err);
                resolve(null);
            }
        });
    }

    /** Clear re-access mode state + restore stream-mode button label. */
    _exitReaccessMode() {
        this._reaccessDataset = null;
        this._reaccessOriginalQuery = null;
        this._reaccessSeed = null;
        this._reaccessSeeding = false;
        this._refreshActionLabel();
    }

    /**
     * Dispatch click on the primary action button. Reaccess → diff +
     * Apply; otherwise → normal import/stream path.
     * @private
     */
    _onActionClicked() {
        if (this._reaccessDataset) {
            void this._applyReconfigure();
        } else {
            this._importDataset();
        }
    }

    /**
     * Compare a new cascade snapshot against the original stored on the
     * reconfigured dataset. Returns `{ isSubset, reasons }`.
     *
     * Rule (per roadmap spec):
     *   • Parameter change → superset (can never reuse existing voxels).
     *   • Each extent axis: new bounds must be contained in (or equal to)
     *     the original's bounds → subset; otherwise superset.
     *   • Each stride axis: new stride ≥ original stride → subset;
     *     finer (smaller) stride → superset.
     *   • Time range: new [start, end] must be contained in original →
     *     subset; wider → superset.
     *
     * Value sub-range changes are NOT part of the diff: data is quantised
     * over `actualRange` at stream time, so changing the gradient mapping
     * window never forces a re-stream.
     *
     * @private
     */
    _diffRemoteQuery(newQ, origQ) {
        const reasons = [];
        if (!newQ || !origQ) return { isSubset: false, reasons: ['missing query'] };

        if ((newQ.parameter?.id || null) !== (origQ.parameter?.id || null)) {
            reasons.push('Parameter changed');
        }

        const contained = (nw, og) => {
            if (!og || !nw) return true;
            if (!Number.isFinite(nw.min) || !Number.isFinite(nw.max)) return false;
            if (!Number.isFinite(og.min) || !Number.isFinite(og.max)) return true;
            return nw.min >= og.min - 1e-9 && nw.max <= og.max + 1e-9;
        };
        const axisSuperset = (label, nw, og) => {
            if (!og) return; // original didn't constrain this axis — anything goes
            if (!nw || !contained(nw, og)) reasons.push(`${label} widened`);
        };
        axisSuperset('Latitude', newQ.extents?.lat, origQ.extents?.lat);
        axisSuperset('Longitude', newQ.extents?.lon, origQ.extents?.lon);
        axisSuperset('Depth', newQ.extents?.depth, origQ.extents?.depth);

        for (const key of ['lat', 'lon', 'depth']) {
            const n = newQ.strides?.[key];
            const o = origQ.strides?.[key];
            if (Number.isFinite(n) && Number.isFinite(o) && n < o) {
                reasons.push(`${key} stride finer (${n} < ${o})`);
            }
        }

        const tNew = newQ.timeRange,
            tOrig = origQ.timeRange;
        if (tOrig && tNew && tOrig.start && tOrig.end && tNew.start && tNew.end) {
            const nStart = new Date(tNew.start).getTime();
            const nEnd = new Date(tNew.end).getTime();
            const oStart = new Date(tOrig.start).getTime();
            const oEnd = new Date(tOrig.end).getTime();
            if (Number.isFinite(nStart) && Number.isFinite(oStart) && nStart < oStart) {
                reasons.push('Time start earlier');
            }
            if (Number.isFinite(nEnd) && Number.isFinite(oEnd) && nEnd > oEnd) {
                reasons.push('Time end later');
            }
        }

        return { isSubset: reasons.length === 0, reasons };
    }

    /**
     * Fired by the "Apply" button in re-access mode. Builds a new query
     * from the current cascade state and dispatches to either the in-place
     * subset update path (subset: no dialog; for volumes no re-stream, for
     * currents a quiet re-stream into the same dataset) or the superset
     * path (confirmation dialog → re-stream + replace, which creates a new
     * dataset and removes the old on success).
     * @private
     */
    async _applyReconfigure() {
        const dataset = this._reaccessDataset;
        const origQ = this._reaccessOriginalQuery;
        if (!dataset || !origQ) {
            log.warn('_applyReconfigure called without active reaccess dataset');
            return;
        }
        const newQ = this._buildRemoteQuery();
        if (!newQ) {
            this._setStatus('Cannot read new query — parameter missing', 'error');
            return;
        }

        const diff = this._diffRemoteQuery(newQ, origQ);
        const isCurrents = dataset.dataSpec === DataSpec.S111_CURRENT;

        if (diff.isSubset && dataset.dataSpec === DataSpec.OVERLAY_2D) {
            // A 2-D field holds its grids: fetch the narrower query into the same dataset
            if (await this._applyFieldSubsetInPlace(dataset, newQ)) {
                this._setStatus(`Applied subset to ${dataset.name}`, 'success');
                this._exitReaccessMode();
                this.hide();
            }
            return;
        }
        if (diff.isSubset) {
            if (isCurrents) {
                // Currents can't narrow Float32Array frames in place (arrays
                // live in S111Renderer's visualize closure and are not
                // indexable post-hoc), so we re-stream the narrower query
                // quietly into the SAME Dataset instance — no dialog, same
                // ID, Outliner tree stays put.
                const ok = await this._applyCurrentsSubsetInPlace(dataset, newQ);
                if (ok) {
                    this._setStatus(`Applied subset to ${dataset.name}`, 'success');
                    this._exitReaccessMode();
                    this.hide();
                }
                return;
            }
            this._applySubsetInPlace(dataset, newQ);
            this._setStatus(`Applied subset to ${dataset.name}`, 'success');
            this._exitReaccessMode();
            this.hide();
            return;
        }

        // Superset path — confirm before issuing a new stream.
        const reasonList = diff.reasons.length ? diff.reasons.map((r) => `• ${r}`).join('\n') : '(no details)';
        const choice = await PrismDialog.show({
            title: 'More Data Required',
            message:
                'The requested change widens the original query and must be re-streamed. ' +
                'This will replace the current dataset with a progressively-refilled new stream.',
            details: reasonList,
            buttons: [
                { label: 'Stream New Subset', value: 'confirm', primary: true },
                { label: 'Cancel', value: null },
            ],
        });
        if (choice !== 'confirm') {
            this._setStatus('Apply cancelled', 'info');
            return;
        }

        // We exit re-access mode FIRST so the downstream stream path's
        // `_buildRemoteQuery` + finalize fall into their "fresh stream"
        // branches with no stale reaccess state. The old dataset is
        // removed only AFTER the new stream succeeds — if the network
        // fails, the user still has the original.
        const oldId = dataset.id;
        const APP = typeof window !== 'undefined' ? window.APP : null;
        const preCount = APP?.projectManager?.datasets?.size ?? 0;
        this._exitReaccessMode();
        try {
            // Route by the CURRENT cascade selection, not the old dataset's
            // dataSpec — a superset diff may include a parameter swap
            // (e.g. `__currents_uv__` → `water_temp`), which flips the
            // stream path from currents arrows to a volume.
            const streamKind = this._isStreamable();
            if (streamKind === 'currents') {
                await this._streamCurrentsDataset();
            } else if (streamKind === 'surface') {
                await this._streamSurfaceDataset();
            } else {
                await this._streamVolumeDataset();
            }
        } catch (err) {
            log.warn('Re-stream failed during reconfigure; leaving original dataset in place:', err);
            return;
        }
        const postCount = APP?.projectManager?.datasets?.size ?? 0;
        if (APP?.projectManager?.removeDataset && postCount > preCount) {
            // Only remove the old if the new one actually registered.
            try {
                APP.projectManager.removeDataset(oldId);
            } catch (err) {
                log.warn('Failed to remove old reconfigured dataset:', err);
            }
        }
    }

    /**
     * Subset-apply path for streamed S-111 currents. Re-streams u/v for the
     * narrowed query, then replaces the existing Dataset's arrow layer,
     * bounds, and timeline in place — Dataset ID stays the same so the
     * Outliner tree, any external references, and APP-level tracking Sets
     * are untouched.
     *
     * We re-stream (not narrow in-place) because the renderer's per-cell
     * Float32Arrays live inside `visualize()`'s closure and aren't
     * addressable post-hoc. The re-stream is cheap: every frame typically
     * hits the ERDDAP response cache (~65 ms) after the first pass.
     *
     * @param {import('../../project/Dataset.js').Dataset} dataset
     * @param {Object} newQ
     * @returns {Promise<boolean>} true on success; false when fetch failed
     *   (status already set by `_fetchCurrentsFramesForStream`)
     * @private
     */
    async _applyCurrentsSubsetInPlace(dataset, newQ) {
        const APP = typeof window !== 'undefined' ? window.APP : null;
        const s111Renderer = APP?.s111Renderer;
        if (!s111Renderer) {
            this._setStatus('S-111 renderer not available', 'error');
            return false;
        }

        const result = await this._fetchCurrentsFramesForStream();
        if (!result) return false; // fetch failed — status already set

        const ds = this._selectedDataset;
        const derived = result.is3D
            ? this._buildCurrents3DDerivedState(result.frames, { latAscending: result.latAscending }, ds)
            : this._buildCurrentsDerivedState(result.frames, { latAscending: result.latAscending }, ds);

        // Capture existing layer indices before pushing the new layer so we
        // can remove them cleanly afterwards (and no collision — the new
        // layer gets a fresh monotonic layerIndex from S111Renderer).
        const oldLayerIndices = [];
        const hier = dataset.s111Metadata?.hierarchy;
        if (hier) {
            for (const tk in hier) {
                for (const pk in hier[tk].periods) {
                    for (const li of hier[tk].periods[pk].layers) {
                        if (Number.isFinite(li.layerIndex)) oldLayerIndices.push(li.layerIndex);
                    }
                }
            }
        }

        const newLayer = this._renderCurrentsLayer(derived);
        if (!newLayer) {
            this._setStatus('Currents render failed', 'error');
            return false;
        }
        s111Renderer._applyLayerVisibility(newLayer, true);

        // Retire the old layer(s) AFTER the new one is mounted so the
        // scene never has zero S-111 meshes mid-swap.
        for (const idx of oldLayerIndices) s111Renderer.removeLayerByIndex(idx);

        // Update dataset metadata in place — same ID, new underlying data.
        const { latMin, latMax, lonMin, lonMax, firstMs, lastMs, regionLabel, sourceName } = derived;

        const tierKey = 'currents';
        const periodKey = 'stream';
        const timePeriodLabel =
            new Date(firstMs).toISOString().slice(0, 10) + ' → ' + new Date(lastMs).toISOString().slice(0, 10);

        // Preserve the "Prefix — Currents (...)" naming convention from
        // _finalizeCurrentsStream; re-derive from the fresh region label.
        dataset.name = `${ds.title || ds.id} — Currents (${regionLabel})`;

        dataset.dataMetadata = {
            ...(dataset.dataMetadata || {}),
            bounds: { lon: [lonMin, lonMax], lat: [latMin, latMax] },
            remoteQuery: newQ,
            currentsMode: derived.is3D ? '3D' : 'surface',
            ...(derived.is3D ? { currentsDepthAxis: derived.depthAxis } : { currentsDepthAxis: undefined }),
        };

        dataset.s111Metadata = {
            ...(dataset.s111Metadata || {}),
            hierarchy: {
                [tierKey]: {
                    label: derived.is3D ? `Currents (3D, ${derived.nDepth} depths)` : 'Currents',
                    periods: {
                        [periodKey]: {
                            label: timePeriodLabel,
                            year: new Date(firstMs).getUTCFullYear().toString(),
                            org: 'Stream',
                            layers: [
                                {
                                    layerIndex: newLayer.layerIndex,
                                    name: sourceName,
                                    areaCode: regionLabel,
                                    visible: true,
                                },
                            ],
                        },
                    },
                },
            },
            timeRange: { min: firstMs, max: lastMs },
            layerCount: 1,
            year: new Date(firstMs).getUTCFullYear().toString(),
            org: 'Stream',
        };

        // Keep clipping bounds in sync with the new geographic extent.
        if (!dataset.clipping) dataset.clipping = {};
        dataset.clipping.geo = { west: lonMin, east: lonMax, south: latMin, north: latMax };

        // Refresh UI: Outliner tree, timeline range + title, any downstream
        // global-control bridges for the active dataset.
        try {
            dataset.updateVisualization?.({});
        } catch (_) {
            /* swallow */
        }
        if (APP.projectManager?.activeDatasetId === dataset.id) {
            try {
                syncGlobalControls(APP, dataset);
            } catch (err) {
                log.warn('syncGlobalControls after currents subset apply failed:', err);
            }
        }

        // Eagerly re-sync viewport so arrows mount at the correct pos.
        s111Renderer.updatePositions();

        log.info(`Currents subset applied in place: ${dataset.name}`);
        return true;
    }

    /**
     * Build the streamed-frame timeline adapter used by both
     * `_finalizeStream` and `_applySubsetInPlace`. The adapter swaps the
     * dataset's own volume slot (`VolumeRenderer.setDatasetTexture`) to
     * the frame whose index lands at `floor(progress * frames.length)`,
     * clamped to bounds. Never the active slot: group-sibling sync drives
     * several streams' adapters at once.
     *
     * @param {Array<{planarTexture: THREE.Data3DTexture}>} frames
     * @param {string} datasetId
     * @returns {{setProgress: (p:number)=>void}}
     * @private
     */
    _createStreamedFrameAdapter(frames, datasetId) {
        return {
            setProgress(progress) {
                const APP = typeof window !== 'undefined' ? window.APP : null;
                if (!APP?.volumeRenderer?.setDatasetTexture) return;
                let idx = Math.floor(progress * frames.length);
                if (idx < 0) idx = 0;
                else if (idx >= frames.length) idx = frames.length - 1;
                const frame = frames[idx];
                if (frame?.planarTexture) {
                    APP.volumeRenderer.setDatasetTexture(datasetId, frame.planarTexture);
                }
            },
        };
    }

    /**
     * In-place subset update: no network traffic, no texture rebuild. We
     * update the dataset's stored cascade, narrow clipping windows to the
     * new lat/lon/depth, update the gradient mapping window, and — for
     * multi-frame streams — drop frames outside the narrowed time range.
     * Downstream UI (gradient editor, clipping sliders, control bridges,
     * data analysis probe) resyncs by re-routing through syncGlobalControls.
     *
     * Depth mapping: `dataset.clipping.depth.top|bottom` are in
     * POSITIVE-DOWN KILOMETRES (see `ClippingManager._datasetDepthBounds`:
     * `d = -altitudeMetres / 1000`). The query's `extents.depth` is in
     * the ERDDAP native unit (typically positive-down metres; rarely km).
     * Rather than sniffing the unit, we scale proportionally: position the
     * new depth range as a fraction of the ORIGINAL query's range, then
     * map that fraction onto the dataset's current km bucket derived from
     * `bounds.depth`. This works for any unit and any altitude convention.
     * @private
     */
    _applySubsetInPlace(dataset, newQ) {
        const APP = typeof window !== 'undefined' ? window.APP : null;
        const origQ = this._reaccessOriginalQuery;
        const md = dataset.dataMetadata || (dataset.dataMetadata = {});
        md.remoteQuery = newQ;

        // Gradient mapping — adopt the new value sub-range (if provided).
        // `actualRange` stays put; widening it would require a re-stream.
        if (newQ.valueSubRange && Number.isFinite(newQ.valueSubRange.min) && Number.isFinite(newQ.valueSubRange.max)) {
            md.valueRange = { min: newQ.valueSubRange.min, max: newQ.valueSubRange.max };
        }

        // Clipping sliders. Initialise buckets only if missing; do NOT
        // stamp the UU-P07-flavoured {top:0, bottom:2815} default here —
        // a streamed dataset always has `bounds.depth`, so we derive from
        // there. For the rare case where it doesn't, leave clipping alone.
        const ext = newQ.extents || {};
        if (!dataset.clipping) dataset.clipping = {};
        if (!dataset.clipping.geo) dataset.clipping.geo = { west: -180, east: 180, south: -90, north: 90 };

        if (ext.lat && Number.isFinite(ext.lat.min) && Number.isFinite(ext.lat.max)) {
            dataset.clipping.geo.south = Math.min(ext.lat.min, ext.lat.max);
            dataset.clipping.geo.north = Math.max(ext.lat.min, ext.lat.max);
        }
        if (ext.lon && Number.isFinite(ext.lon.min) && Number.isFinite(ext.lon.max)) {
            dataset.clipping.geo.west = Math.min(ext.lon.min, ext.lon.max);
            dataset.clipping.geo.east = Math.max(ext.lon.min, ext.lon.max);
        }

        // Depth — proportional mapping onto the dataset's km bucket.
        const bd = md.bounds?.depth;
        if (
            ext.depth &&
            Number.isFinite(ext.depth.min) &&
            Number.isFinite(ext.depth.max) &&
            origQ?.extents?.depth &&
            Array.isArray(bd) &&
            bd.length === 2 &&
            Number.isFinite(bd[0]) &&
            Number.isFinite(bd[1])
        ) {
            const bucketMinKm = -Math.max(bd[0], bd[1]) / 1000; // shallowest → small km
            const bucketMaxKm = -Math.min(bd[0], bd[1]) / 1000; // deepest → large km
            const bucketSpan = bucketMaxKm - bucketMinKm || 1;
            const oLo = Math.min(origQ.extents.depth.min, origQ.extents.depth.max);
            const oHi = Math.max(origQ.extents.depth.min, origQ.extents.depth.max);
            const nLo = Math.min(ext.depth.min, ext.depth.max);
            const nHi = Math.max(ext.depth.min, ext.depth.max);
            const oSpan = oHi - oLo || 1;
            const fLo = Math.max(0, Math.min(1, (nLo - oLo) / oSpan));
            const fHi = Math.max(0, Math.min(1, (nHi - oLo) / oSpan));
            if (!dataset.clipping.depth) dataset.clipping.depth = { top: bucketMinKm, bottom: bucketMaxKm };
            dataset.clipping.depth.top = bucketMinKm + fLo * bucketSpan;
            dataset.clipping.depth.bottom = bucketMinKm + fHi * bucketSpan;
        }

        // Multi-frame streams: narrow the frame list to the new time
        // window. Before disposing dropped textures we rebind the renderer
        // to the first kept frame so we never `dispose()` a Data3DTexture
        // that's still a live material uniform (would nuke the volume).
        const frames = dataset.getStreamedFrames?.();
        if (frames?.length && newQ.timeRange?.start && newQ.timeRange?.end) {
            const nStart = new Date(newQ.timeRange.start).getTime();
            const rawEnd = new Date(newQ.timeRange.end).getTime();
            const nEnd = Number.isFinite(rawEnd) ? rawEnd + 86400000 - 1 : rawEnd; // end-of-day inclusive
            if (Number.isFinite(nStart) && Number.isFinite(nEnd) && nEnd >= nStart) {
                const keep = [];
                const drop = [];
                for (const f of frames) {
                    if (f.timeMs >= nStart && f.timeMs <= nEnd) keep.push(f);
                    else drop.push(f);
                }
                if (keep.length && keep.length !== frames.length) {
                    // Defensive rebind: any texture still bound on the
                    // renderer's material is swapped to `keep[0]` before
                    // the dispose loop touches it.
                    if (APP?.volumeRenderer?.setDatasetTexture && keep[0].planarTexture) {
                        try {
                            APP.volumeRenderer.setDatasetTexture(dataset.id, keep[0].planarTexture);
                        } catch (err) {
                            log.warn('Rebind before dispose failed:', err);
                        }
                    }
                    for (const f of drop) {
                        try {
                            f.planarTexture?.dispose?.();
                        } catch (_) {
                            /* swallow */
                        }
                    }
                    const tMin = keep[0].timeMs;
                    const tMax = keep[keep.length - 1].timeMs;
                    dataset.setStreamedFrames?.(
                        keep,
                        { min: tMin, max: tMax },
                        this._createStreamedFrameAdapter(keep, dataset.id)
                    );
                }
            }
        }

        // Re-route through syncGlobalControls so the gradient editor
        // (valueRange), clipping folder (geo + depth sliders), and curtain
        // toggle all pick up the mutated state. VISUALIZATION_CHANGED is
        // fired first so any DatasetEvents listeners rebind too.
        try {
            dataset.updateVisualization?.({});
        } catch (_) {
            /* swallow */
        }
        if (APP && APP.projectManager?.activeDatasetId === dataset.id) {
            try {
                syncGlobalControls(APP, dataset);
            } catch (err) {
                log.warn('syncGlobalControls after subset apply failed:', err);
            }
        }
    }

    // ───────────────────────────────────────────────────────────────────
    // Import
    // ───────────────────────────────────────────────────────────────────

    _importDataset() {
        if (!this._selectedDataset || !this._selectedParameter) return;

        // WMS branch: raster overlay — no streaming, no value range, no .dds.
        if (this._isWmsAdapter()) {
            void this._importWmsDataset();
            return;
        }

        // WFS branch: vector overlay — GeoJSON feature collection, no
        // numeric streaming. Sibling path to the WMS branch above.
        if (this._isWfsAdapter()) {
            this._importWfsDataset();
            return;
        }

        // WCS branch: binary coverage — GetCoverage (GeoTIFF) decoded
        // client-side. Sibling of the WMS / WFS paths.
        if (this._isWcsAdapter()) {
            this._importWcsDataset();
            return;
        }

        // SOS branch: station points + per-station timeseries. The
        // DATASET_IMPORTED handler fires GetObservation for each station
        // post-import. Sibling of the WMS / WFS / WCS paths.
        if (this._isSosAdapter()) {
            this._importSosDataset();
            return;
        }

        // CMEMS branch: STAC-browsed Copernicus Marine dataset. v1
        // delegates rendering to the WMS overlay pipeline — we build a
        // DataSpec.WMS_OVERLAY Dataset with an authContext flag the
        // renderer reads to inject HTTP Basic auth on GetMap fetches.
        if (this._isCmemsAdapter()) {
            void this._importCmemsDataset();
            return;
        }

        // REST API branch: fetch GeoJSON from the REST endpoint, create
        // a GEO_TECTONIC dataset, and emit DATASET_IMPORTED.
        if (this._isRestAdapter()) {
            void this._importRestDataset();
            return;
        }

        const streamKind = this._isStreamable();

        // Pseudo-parameters (currents pair) MUST take a stream path.
        // The generic tabledap fallback below filters by single-variable
        // name and produces an empty-variables Dataset that corrupts
        // shared volume slots downstream. Refuse with a diagnostic
        // before falling through.
        if (this._selectedParameter.isPseudo) {
            if (streamKind === 'currents') {
                void this._streamCurrentsDataset();
                return;
            }
            const reason =
                !this._extents.lat || !this._extents.lon
                    ? 'lat/lon extents unavailable — adapter could not derive coord ranges'
                    : `pseudo-parameter "${this._selectedParameter.name}" has no streaming route ` +
                      `for the current adapter (${this._adapter?.name || 'unknown'})`;
            this._setStatus(`Cannot import: ${reason}`, 'error');
            log.warn(`Refused pseudo-param import (${this._selectedParameter.id}): ${reason}`);
            return;
        }

        // Defence-in-depth: the button is also `disabled` when this fails.
        if (!this._resolveActualRange()) {
            this._setStatus('Parameter metadata lacks value extents — enter min/max manually', 'warn');
            return;
        }

        // Streamable griddap → progressive 3D volume fill
        if (streamKind === 'volume') {
            this._streamVolumeDataset();
            return;
        }
        if (streamKind === 'currents') {
            void this._streamCurrentsDataset();
            return;
        }
        // 2-D grid (lat × lon, frames over time) → 2-D field
        if (streamKind === 'surface') {
            void this._streamSurfaceDataset();
            return;
        }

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

        const actualRange = this._resolveActualRange();
        const sub = this._valueSubRange;
        const valueRange =
            sub && Number.isFinite(sub.min) && Number.isFinite(sub.max)
                ? { min: sub.min, max: sub.max }
                : actualRange
                  ? { min: actualRange.min, max: actualRange.max }
                  : null;

        // Determine DataSpec from dimensions
        const dims = info.dimensions;
        let dataSpec = DataSpec.OVERLAY_2D;
        if (dims.z || dims.depth || dims.level || dims.lev) {
            dataSpec = DataSpec.VOLUMETRIC_3D;
        } else if (dims.time) {
            dataSpec = DataSpec.TRACKING_DATA;
        }

        // Defence-in-depth: a VOLUMETRIC_3D Dataset without spatial bounds
        // forces _swapVolumeTexturesForDataset (prism-app.html) to fall back
        // to UU-P07's hardcoded altBounds, producing an empty blue volume
        // shaped like Spakman's. We reach this path only when extent
        // enrichment failed upstream — refuse the emit so the user sees a
        // clear error instead of silent state corruption.
        const hasGeoExtents = !!(this._extents.lat && this._extents.lon);
        if (dataSpec === DataSpec.VOLUMETRIC_3D && (!hasGeoExtents || !this._extents.depth)) {
            const missing = [];
            if (!this._extents.lat) missing.push('lat');
            if (!this._extents.lon) missing.push('lon');
            if (!this._extents.depth) missing.push('depth');
            this._setStatus(
                `Cannot import: 3D dataset is missing axis extents (${missing.join(', ')}). ` +
                    `Adapter could not derive ranges from the server.`,
                'error'
            );
            log.warn(
                `Refused VOLUMETRIC_3D import (${this._selectedDataset.id}/${this._selectedParameter.id}): ` +
                    `missing extents ${missing.join(', ')}`
            );
            return;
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
                actualRange: actualRange ? { min: actualRange.min, max: actualRange.max } : null,
                valueRange,
                remoteQuery: this._buildRemoteQuery(),
                // Populate spatial bounds from canonical extents so
                // VOLUMETRIC_3D datasets land in the correct volume slot
                // instead of the UU-P07 altBounds fallback. The
                // VOLUMETRIC_3D refusal above guarantees these are present
                // when dataSpec demands them.
                bounds:
                    this._extents.lat && this._extents.lon
                        ? {
                              lon: [this._extents.lon.min, this._extents.lon.max],
                              lat: [this._extents.lat.min, this._extents.lat.max],
                              depth: this._extents.depth ? [this._extents.depth.min, this._extents.depth.max] : [0, 0],
                          }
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

    /**
     * Import a WMS layer as a raster overlay Dataset. Bypasses the numeric
     * stream path — no value range, no .dds/.das, no voxel allocation. The
     * renderer (WMSOverlayRenderer) is spawned by prism-app.html's
     * DATASET_IMPORTED handler against the active projection + viewport.
     * @private
     */
    async _importWmsDataset() {
        const param = this._selectedParameter;
        if (!param?.wmsLayer) {
            this._setStatus('WMS layer metadata missing — cannot import', 'error');
            return;
        }
        const layer = param.wmsLayer;
        const bbox = layer.bbox || { west: -180, east: 180, south: -90, north: 90 };

        // Ask the user how to render the WMS overlay.
        const hasDEM = !!(window.APP?.demRendererGEBCO || window.APP?.demRendererVGG);
        let drapeOnTerrain = false;
        if (hasDEM) {
            const choice = await PrismDialog.show({
                title: 'Import WMS Layer',
                message: `<b>${layer.title || param.id}</b><br><br>` + 'How should this layer be rendered?',
                buttons: [
                    { label: 'Drape on terrain (GEBCO)', value: 'drape' },
                    { label: 'Independent overlay grid', value: 'independent' },
                ],
                defaultValue: 'drape',
            });
            if (!choice) return; // cancelled
            drapeOnTerrain = choice === 'drape';
        }

        const defaultStyle = (layer.styles && layer.styles[0]?.name) || '';
        const defaultTime = layer.dimensions?.time?.default || layer.dimensions?.time?.values?.[0] || '';
        const defaultElev = layer.dimensions?.elevation?.default || layer.dimensions?.elevation?.values?.[0] || '';

        const dataset = new Dataset({
            name: layer.title || param.id,
            dataSpec: DataSpec.WMS_OVERLAY,
            dataSource: {
                type: 'wms',
                path: param.wmsServerUrl || this._selectedServer || '',
                format: 'wms',
                serverUrl: param.wmsServerUrl || this._selectedServer || '',
                layerName: param.id,
                version: param.wmsVersion || '1.3.0',
            },
            dataMetadata: {
                description: layer.abstract || '',
                bounds: {
                    lon: [bbox.west, bbox.east],
                    lat: [bbox.south, bbox.north],
                    depth: [0, 0],
                },
                unit: '',
                group: 'Remote Streams',
            },
            wmsMetadata: {
                serverUrl: param.wmsServerUrl || this._selectedServer || '',
                layerName: param.id,
                version: param.wmsVersion || '1.3.0',
                styles: layer.styles || [],
                dimensions: layer.dimensions || {},
                formats: param.wmsFormats || [],
                activeStyle: defaultStyle,
                activeTime: defaultTime,
                activeElevation: defaultElev,
                tileMode: true, // viewport-tracking tiled fetching with cache
                drapeOnTerrain,
            },
            visualization: {
                visible: true,
                projection: (typeof window !== 'undefined' && window.APP?.currentProjection) || 'planar',
                opacity: 1.0,
            },
        });

        log.info(`Importing WMS overlay: ${dataset.name} (layer=${param.id}, drape=${drapeOnTerrain})`);

        eventBus.emit(RemoteDataEvents.DATASET_IMPORTED, { dataset, schema: null });
        if (this.onImport) this.onImport(dataset, null);

        this._setStatus(`Imported: ${dataset.name}`, 'success');
    }

    /**
     * Import a WFS feature type as a vector-features Dataset. Sibling to
     * `_importWmsDataset` — bypasses the numeric stream path. Its layer
     * (VectorFeaturesLayer, created by prism-app.html's DATASET_IMPORTED
     * handler) runs the GetFeature fetch itself.
     * @private
     */
    _importWfsDataset() {
        const param = this._selectedParameter;
        if (!param?.wfsFeatureType) {
            this._setStatus('WFS feature type metadata missing — cannot import', 'error');
            return;
        }
        const ft = param.wfsFeatureType;
        const bbox = ft.bbox || { west: -180, east: 180, south: -90, north: 90 };

        const dataset = new Dataset({
            name: ft.title || param.id,
            dataSpec: DataSpec.GEO_TECTONIC,
            dataSource: {
                type: 'wfs',
                path: param.wfsServerUrl || this._selectedServer || '',
                format: 'wfs',
                serverUrl: param.wfsServerUrl || this._selectedServer || '',
                typeName: param.id,
                version: param.wfsVersion || '2.0.0',
            },
            dataMetadata: {
                description: ft.abstract || '',
                bounds: {
                    lon: [bbox.west, bbox.east],
                    lat: [bbox.south, bbox.north],
                    depth: [0, 0],
                },
                unit: '',
                group: 'Remote Streams',
            },
            wfsMetadata: {
                serverUrl: param.wfsServerUrl || this._selectedServer || '',
                typeName: param.id,
                version: param.wfsVersion || '2.0.0',
                outputFormats: param.wfsOutputFormats || [],
                featureCount: 0,
                truncated: false,
            },
            visualization: {
                visible: true,
                projection: (typeof window !== 'undefined' && window.APP?.currentProjection) || 'planar',
                opacity: 1.0,
            },
        });

        log.info(`Importing WFS overlay: ${dataset.name} (typeName=${param.id})`);

        eventBus.emit(RemoteDataEvents.DATASET_IMPORTED, { dataset, schema: null });
        if (this.onImport) this.onImport(dataset, null);

        this._setStatus(`Imported: ${dataset.name}`, 'success');
    }

    /**
     * Build dynamic query field controls for REST API "Custom query".
     * @param {Array} fields — query field descriptors from the adapter
     * @private
     */
    _buildRestQueryFields(fields) {
        if (!fields?.length) return;

        const container = document.createElement('div');
        container.className = 'rest-query-fields';
        container.style.cssText = 'margin-top: 8px; display: flex; flex-direction: column; gap: 4px;';

        const heading = document.createElement('div');
        heading.textContent = 'Query Parameters';
        heading.style.cssText = 'font-size: 12px; color: #4fc3f7; margin-bottom: 2px;';
        container.appendChild(heading);

        this._restFieldInputs = {};

        for (const field of fields) {
            const row = document.createElement('div');
            row.style.cssText = 'display: flex; align-items: center; gap: 6px;';

            const label = document.createElement('label');
            label.textContent = field.label || field.id;
            label.style.cssText = 'flex: 0 0 120px; font-size: 11px; color: #aaa;';
            row.appendChild(label);

            const input = document.createElement('input');
            input.type = field.type === 'date' ? 'date' : 'number';
            input.style.cssText =
                'flex: 1; background: #1a1a30; border: 1px solid #333; color: #ccc; ' +
                'padding: 3px 6px; border-radius: 3px; font-size: 11px;';
            if (field.default !== '' && field.default != null) input.value = field.default;
            if (field.min != null) input.min = field.min;
            if (field.max != null) input.max = field.max;
            if (field.step != null) input.step = field.step;
            if (field.type === 'date') input.placeholder = 'YYYY-MM-DD';
            row.appendChild(input);

            this._restFieldInputs[field.id] = input;
            container.appendChild(row);
        }

        // Insert before the import button's parent row
        this._importBtn.parentElement.before(container);
        this._restQueryContainer = container;
    }

    /**
     * Collect custom query field values from the dynamic REST controls.
     * @returns {Object} — key/value pairs of non-empty fields
     * @private
     */
    _collectRestQueryValues() {
        const values = {};
        if (!this._restFieldInputs) return values;
        for (const [id, input] of Object.entries(this._restFieldInputs)) {
            if (input.value !== '') values[id] = input.value;
        }
        return values;
    }

    /**
     * Import a REST API dataset. Fetches data from the endpoint, creates
     * a GEO_TECTONIC dataset, and emits DATASET_IMPORTED.
     * @private
     */
    async _importRestDataset() {
        const param = this._selectedParameter;
        const adapter = this._adapter;
        if (!param || !adapter?.fetchData) {
            this._setStatus('REST parameter not selected', 'error');
            return;
        }

        const serverUrl = this._selectedServer;
        const endpointId = this._selectedDataset?.id || 'query';

        // Build query config from preset or custom fields
        let queryConfigs;
        let mergeStrategy;

        if (param.isPreset) {
            const cfg = param.presetConfig;
            if (cfg.multi) {
                queryConfigs = cfg.multi;
                mergeStrategy = cfg.mergeStrategy;
            } else {
                queryConfigs = [cfg.params];
            }
        } else if (param.isCustom) {
            const values = this._collectRestQueryValues();
            queryConfigs = [{ format: 'geojson', ...values }];
        } else {
            this._setStatus('Unknown REST parameter type', 'error');
            return;
        }

        this._importBtn.disabled = true;
        this._setStatus('Fetching data from REST API...', 'info');

        try {
            const result = await adapter.fetchData(serverUrl, endpointId, queryConfigs, mergeStrategy);
            const features = result.features;

            if (!features?.length) {
                this._setStatus('No features returned from API', 'warn');
                this._importBtn.disabled = false;
                return;
            }

            const remoteQuery = adapter.buildRemoteQuery(param, param.isCustom ? this._collectRestQueryValues() : null);
            // The layer fetches `${baseUrl}/${endpoint}` again when a project reopens.
            remoteQuery.endpoint = endpointId;

            // Reconfigure path: update the existing dataset in-place
            const reconfDs = this._restReconfigureDataset;
            if (reconfDs) {
                this._restReconfigureDataset = null;
                reconfDs.name = `REST: ${param.name} (${features.length} features)`;
                reconfDs.dataSource = { type: 'remote' };
                reconfDs.dataMetadata.description = `${features.length} features from ${serverUrl}`;
                reconfDs.dataMetadata.remoteQuery = remoteQuery;
                reconfDs._geoJsonFeatures = features;
                reconfDs._isReconfigure = true;

                eventBus.emit(RemoteDataEvents.DATASET_IMPORTED, { dataset: reconfDs, schema: null });
                if (this.onImport) this.onImport(reconfDs, null);
            } else {
                const dataset = new Dataset({
                    name: `REST: ${param.name} (${features.length} features)`,
                    dataSpec: DataSpec.GEO_TECTONIC,
                    dataSource: { type: 'remote' },
                    dataMetadata: {
                        group: 'Remote Streams',
                        description: `${features.length} features from ${serverUrl}`,
                        layerColor: '#ff4400',
                        colorQuantified: true,
                        remoteQuery,
                    },
                });

                // The dataset's layer draws these; Convert-to-Static exports them.
                dataset._geoJsonFeatures = features;

                eventBus.emit(RemoteDataEvents.DATASET_IMPORTED, { dataset, schema: null });
                if (this.onImport) this.onImport(dataset, null);
            }

            this._setStatus(`Imported: ${features.length} features`, 'success');
            log.info(`REST import: ${features.length} features from ${serverUrl}/${endpointId}`);
        } catch (err) {
            if (err.name === 'AbortError') {
                this._setStatus('Fetch cancelled', 'info');
            } else {
                this._setStatus(`REST fetch failed: ${err.message}`, 'error');
                log.warn('REST import error:', err);
            }
        } finally {
            this._importBtn.disabled = false;
        }
    }

    /**
     * Import a WCS coverage as a 2-D field Dataset. The GetCoverage fetch +
     * GeoTIFF decode happen in the dataset's layer (src/layers/FieldLayer.js),
     * created by prism-app.html's DATASET_IMPORTED handler; this method only
     * constructs the Dataset shell + emits the event. Relief starts as
     * heights in metres (elevation coverages).
     * Sibling of `_importWmsDataset` / `_importWfsDataset` — bypasses the
     * numeric stream path.
     * @private
     */
    _importWcsDataset() {
        const param = this._selectedParameter;
        if (!param?.wcsCoverage) {
            this._setStatus('WCS coverage metadata missing — cannot import', 'error');
            return;
        }
        const cov = param.wcsCoverage;
        const bbox = cov.bbox || { west: -180, east: 180, south: -90, north: 90 };

        const dataset = new Dataset({
            name: cov.title || param.id,
            dataSpec: DataSpec.OVERLAY_2D,
            dataSource: {
                type: 'wcs',
                path: param.wcsServerUrl || this._selectedServer || '',
                format: 'wcs',
                serverUrl: param.wcsServerUrl || this._selectedServer || '',
                coverageId: param.id,
                version: param.wcsVersion || '2.0.1',
            },
            dataMetadata: {
                description: cov.abstract || '',
                bounds: {
                    lon: [bbox.west, bbox.east],
                    lat: [bbox.south, bbox.north],
                    depth: [0, 0],
                },
                unit: '',
                group: 'Remote Streams',
            },
            wcsMetadata: {
                serverUrl: param.wcsServerUrl || this._selectedServer || '',
                coverageId: param.id,
                version: param.wcsVersion || '2.0.1',
                formats: param.wcsFormats || [],
                bbox: { ...bbox },
            },
            fieldMetadata: { relief: 'height' },
            visualization: {
                visible: true,
                projection: (typeof window !== 'undefined' && window.APP?.currentProjection) || 'planar',
                opacity: 0.95,
            },
        });

        log.info(`Importing WCS coverage: ${dataset.name} (coverageId=${param.id})`);

        eventBus.emit(RemoteDataEvents.DATASET_IMPORTED, { dataset, schema: null });
        if (this.onImport) this.onImport(dataset, null);

        this._setStatus(`Importing coverage: ${dataset.name}...`, 'info');
    }

    /**
     * Import an SOS offering as a station-points Dataset. The actual
     * GetObservation fan-out (one request per station) happens in
     * the dataset's layer (src/layers/SosLayer.js), created by
     * prism-app.html's DATASET_IMPORTED handler. This method only
     * constructs the Dataset shell + emits the event. Sibling of
     * `_importWcsDataset` — bypasses the numeric stream path.
     * @private
     */
    _importSosDataset() {
        const param = this._selectedParameter;
        if (!param?.sosOffering) {
            this._setStatus('SOS offering metadata missing — cannot import', 'error');
            return;
        }
        const offering = param.sosOffering;
        const stations = param.sosStations || [];
        const bbox =
            offering.bbox ||
            (() => {
                if (stations.length === 0) {
                    return { west: -180, east: 180, south: -90, north: 90 };
                }
                let w = Infinity,
                    e = -Infinity,
                    s = Infinity,
                    n = -Infinity;
                for (const st of stations) {
                    if (st.lon < w) w = st.lon;
                    if (st.lon > e) e = st.lon;
                    if (st.lat < s) s = st.lat;
                    if (st.lat > n) n = st.lat;
                }
                if (!Number.isFinite(w)) return { west: -180, east: 180, south: -90, north: 90 };
                return { west: w, east: e, south: s, north: n };
            })();

        // Offering's advertised phenomenonTime → ms-epoch window, when
        // available. Fed to the renderer via setTimeRange after the
        // DATASET_IMPORTED fan-out finishes.
        let timeRange = { min: 0, max: 0 };
        if (offering.phenomenonTime) {
            const minMs = Date.parse(offering.phenomenonTime.min || '');
            const maxMs = Date.parse(offering.phenomenonTime.max || '');
            if (Number.isFinite(minMs) && Number.isFinite(maxMs)) {
                timeRange = { min: minMs, max: maxMs };
            }
        }

        const dataset = new Dataset({
            name: `${offering.name || offering.id} — ${param.name}`,
            dataSpec: DataSpec.SOS_STATIONS,
            dataSource: {
                type: 'sos',
                path: param.sosServerUrl || this._selectedServer || '',
                format: 'sos',
                serverUrl: param.sosServerUrl || this._selectedServer || '',
                offeringId: offering.id,
                observedProperty: param.sosObservedProperty,
                version: param.sosVersion || '2.0.0',
            },
            dataMetadata: {
                description: offering.description || '',
                bounds: {
                    lon: [bbox.west, bbox.east],
                    lat: [bbox.south, bbox.north],
                    depth: [0, 0],
                },
                unit: '',
                group: 'Remote Streams',
            },
            sosMetadata: {
                serverUrl: param.sosServerUrl || this._selectedServer || '',
                offeringId: offering.id,
                observedProperty: param.sosObservedProperty,
                version: param.sosVersion || '2.0.0',
                responseFormats: param.sosResponseFormats || [],
                stations: stations.map((s) => ({ ...s, timeseries: [], uom: '' })),
                bbox: { ...bbox },
                timeRange,
                valueRange: null,
                decodedAt: 0,
            },
            visualization: {
                visible: true,
                projection: (typeof window !== 'undefined' && window.APP?.currentProjection) || 'planar',
                opacity: 0.92,
            },
        });

        log.info(
            `Importing SOS stations: ${dataset.name} (offering=${offering.id}, property=${param.sosObservedProperty}, stations=${stations.length})`
        );

        eventBus.emit(RemoteDataEvents.DATASET_IMPORTED, { dataset, schema: null });
        if (this.onImport) this.onImport(dataset, null);

        this._setStatus(`Importing SOS: ${dataset.name}...`, 'info');
    }

    /**
     * Import a Copernicus Marine (CMEMS) STAC Item as a WMS_OVERLAY
     * Dataset. Prompts for credentials when none are cached; routes the
     * credentials through `CredentialManager` so they ride in the
     * `Authorization` header, never in a URL query string. Sibling of
     * `_importWmsDataset` — deliberately skips the numeric stream path.
     *
     * v1 scope = WMS delegation. ARCO / Subset / OPeNDAP access methods
     * are surfaced in the param descriptor for later sessions.
     * @private
     */
    async _importCmemsDataset() {
        const param = this._selectedParameter;
        if (!param?.cmemsItem) {
            this._setStatus('CMEMS item metadata missing — cannot import', 'error');
            return;
        }
        const item = param.cmemsItem;
        const methods = param.cmemsAccessMethods || [];
        const wmsPick = this._adapter?.pickWmsAsset?.() || null;
        if (!wmsPick) {
            const available = methods.length ? methods.join(', ') : 'none advertised';
            await PrismDialog.show({
                title: 'CMEMS: No WMS Service',
                message:
                    `This dataset doesn't advertise a WMS layer. ` +
                    `Other access methods (${available}) will be wired in a future session.`,
                buttons: [{ label: 'OK', value: null, primary: true }],
            });
            this._setStatus('Import cancelled — no WMS asset on this dataset', 'warn');
            return;
        }

        // Prompt for credentials when none cached. CredentialManager
        // dedupes concurrent prompts so rapid imports don't stack.
        if (!credentialManager.hasCredentials('cmems')) {
            const creds = await credentialManager.promptForCredentials('cmems', () =>
                CredentialDialog.show({
                    title: 'Copernicus Marine Credentials',
                    message: 'Enter your Copernicus Marine Service credentials to access data layers.',
                    usernameLabel: 'Username',
                    secretLabel: 'Password',
                })
            );
            if (!creds) {
                this._setStatus('Import cancelled — credentials required', 'warn');
                return;
            }
        }

        const bbox = item.bbox || { west: -180, east: 180, south: -90, north: 90 };

        const dataset = new Dataset({
            name: item.title || item.id || param.name,
            dataSpec: DataSpec.WMS_OVERLAY,
            dataSource: {
                type: 'cmems',
                path: wmsPick.href,
                format: 'wms',
                serverUrl: wmsPick.href,
                layerName: wmsPick.layerName,
                version: '1.3.0',
                authContext: { serviceId: 'cmems' },
                stacItemUrl: param.cmemsServerUrl || '',
            },
            dataMetadata: {
                description: item.description || '',
                bounds: {
                    lon: [bbox.west, bbox.east],
                    lat: [bbox.south, bbox.north],
                    depth: [0, 0],
                },
                unit: '',
                group: 'Remote Streams',
            },
            wmsMetadata: {
                serverUrl: wmsPick.href,
                layerName: wmsPick.layerName,
                version: '1.3.0',
                styles: [],
                dimensions: {},
                formats: [],
                activeStyle: '',
                activeTime: '',
                activeElevation: '',
            },
            visualization: {
                visible: true,
                projection: (typeof window !== 'undefined' && window.APP?.currentProjection) || 'planar',
                opacity: 1.0,
            },
        });

        log.info(`Importing CMEMS overlay: ${dataset.name} (layer=${wmsPick.layerName})`);

        eventBus.emit(RemoteDataEvents.DATASET_IMPORTED, { dataset, schema: null });
        if (this.onImport) this.onImport(dataset, null);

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

        // Phase 3: any reset that tears down the dataset context (protocol
        // change → idx=0, server change → idx=1) invalidates both caches.
        // Dataset hops (idx=2) keep them — the probe cache is keyed by
        // server|dataset|param, so returning to a prior parameter re-seeds
        // the sub-slider without a re-probe.
        if (idx <= 1) {
            this._depthCoordCache.clear();
            this._probeCache.clear();
            // Adapters with catalog hierarchies (THREDDS) need their nav
            // stack dropped when the cascade rewinds to the server level.
            if (this._adapter?.resetNavigation) this._adapter.resetNavigation();
        }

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
            // Phase C1: detected currents pair belongs to the dropped
            // parameter list. Clear it so the next dataset's lookup isn't
            // polluted by stale u/v descriptors from a prior dataset.
            this._currentsPair = null;
        }
        // Always reset extents + time + import from parameter level down
        this._snapToViewport = false;
        this._extentRefreshers = {};
        this._extentsContainer.innerHTML = '';
        this._extentsContainer.style.display = 'none';
        this._valueRangeContainer.innerHTML = '';
        this._valueRangeContainer.style.display = 'none';
        this._valueSubRange = null;
        this._timeContainer.innerHTML = '';
        this._timeContainer.style.display = 'none';
        this._voxelEstEl.style.display = 'none';
        this._importBtn.style.display = 'none';
        this._importBtn.disabled = false;
        // Preserve the "Apply" label when a re-access walk is seeding the
        // cascade — `_refreshActionLabel` will overwrite it anyway at
        // walk-end, but leaving "Import Dataset" here flashes the wrong
        // label if the user clicks between reset and refresh.
        if (!this._reaccessDataset) this._importBtn.textContent = 'Import Dataset';
        this._extentValues = {};
        this._extents = {};
        // Cancel any in-flight stream, time-coord, or probe fetch when the
        // cascade resets — stale responses landing on a new parameter's row
        // would silently corrupt the sub-slider seed.
        if (this._streamLoader) this._streamLoader.abort();
        if (this._timeCoordLoader) this._timeCoordLoader.abort();
        if (this._probeLoader) {
            this._probeLoader.abort();
            this._probeLoader = null;
        }
        this._probeState = null;
    }

    _showSpinner(section, show) {
        section.spinner.style.display = show ? 'block' : 'none';
        if (show) {
            // CSS animation for spinner
            section.spinner.style.animation = 'rds-spin 0.6s linear infinite';
        }
    }

    _setStatus(text, type = 'info') {
        const colors = { info: '#888', success: '#4caf50', error: '#f44336', warn: '#f5a742' };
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
        // Leaving the panel exits re-access mode so the next reopen starts
        // in normal stream flow — and the action-button label resets.
        if (this._reaccessDataset) this._exitReaccessMode();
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

            /* Paired range slider rows (Geographic Extents / Strides) */
            .erddap-connector-panel .rds-extent-row {
                margin-bottom: 12px;
            }
            .erddap-connector-panel .rds-extent-header {
                display: flex; justify-content: space-between; align-items: baseline;
                font-size: 11px; color: #ccc; margin-bottom: 4px;
            }
            .erddap-connector-panel .rds-extent-label {
                font-weight: 500;
            }
            .erddap-connector-panel .rds-extent-value {
                color: #4fc3f7; font-family: 'Consolas', 'Monaco', monospace; font-size: 10px;
            }
            .erddap-connector-panel .rds-extent-controls {
                display: flex; align-items: center; gap: 8px;
            }
            .erddap-connector-panel .rds-extent-input {
                width: 56px; box-sizing: border-box;
                padding: 4px 6px;
                background: #252540; border: 1px solid #333355; border-radius: 3px;
                color: #e0e0e0; font-family: 'Consolas', 'Monaco', monospace; font-size: 11px;
                text-align: center;
            }
            .erddap-connector-panel .rds-extent-slider-wrap {
                position: relative; flex: 1; height: 22px;
            }
            .erddap-connector-panel .rds-extent-track {
                position: absolute; top: 10px; left: 0; right: 0; height: 3px;
                background: #1a1a30; border-radius: 2px;
            }
            .erddap-connector-panel .rds-extent-range-fill {
                position: absolute; top: 10px; height: 3px;
                background: #4fc3f7; border-radius: 2px;
                pointer-events: none;
            }
            .erddap-connector-panel .rds-extent-slider {
                position: absolute; top: 0; left: 0; width: 100%; height: 22px;
                background: transparent; appearance: none; -webkit-appearance: none;
                margin: 0; padding: 0; pointer-events: none;
            }
            .erddap-connector-panel .rds-extent-slider::-webkit-slider-thumb {
                appearance: none; -webkit-appearance: none;
                width: 14px; height: 14px; border-radius: 50%;
                background: #4fc3f7; border: 2px solid #0a0a1a;
                cursor: grab; pointer-events: auto;
                box-shadow: 0 1px 3px rgba(0, 0, 0, 0.6);
            }
            .erddap-connector-panel .rds-extent-slider::-moz-range-thumb {
                width: 14px; height: 14px; border-radius: 50%;
                background: #4fc3f7; border: 2px solid #0a0a1a;
                cursor: grab; pointer-events: auto;
                box-shadow: 0 1px 3px rgba(0, 0, 0, 0.6);
            }
            .erddap-connector-panel .rds-extent-slider::-webkit-slider-runnable-track {
                background: transparent; height: 3px; border: none;
            }
            .erddap-connector-panel .rds-extent-slider::-moz-range-track {
                background: transparent; height: 3px; border: none;
            }
            .erddap-connector-panel .rds-slider-max::-webkit-slider-thumb {
                background: #29b6f6;
            }
            .erddap-connector-panel .rds-slider-max::-moz-range-thumb {
                background: #29b6f6;
            }

            /* Value-range row title */
            .erddap-connector-panel .rds-value-range-title {
                color: #aaaaff; font-size: 11px; text-transform: uppercase;
                letter-spacing: 1px; margin-bottom: 6px;
            }
            .erddap-connector-panel .rds-value-range-source {
                color: #f5a742; font-size: 10px; font-style: italic;
                text-transform: none; letter-spacing: 0.5px; margin-left: 4px;
            }

            /* Import button disabled state */
            .erddap-connector-panel .prism-button.primary:disabled {
                opacity: 0.5;
                cursor: not-allowed;
            }

            /* Time-density graph (rainbow bars + draggable min/max handles) */
            .erddap-connector-panel .rds-tdg-container {
                position: relative; width: 100%; height: 56px;
                background: #141428; border: 1px solid #333355; border-radius: 3px;
                margin: 4px 0 10px; overflow: hidden;
                user-select: none;
            }
            .erddap-connector-panel .rds-tdg-canvas {
                position: absolute; inset: 0; width: 100%; height: 100%;
                display: block; pointer-events: none;
            }
            .erddap-connector-panel .rds-tdg-overlay {
                position: absolute; top: 0; bottom: 0;
                background: rgba(35, 21, 48, 0.6);
                pointer-events: none;
                z-index: 1;
            }
            .erddap-connector-panel .rds-tdg-overlay-left {
                left: 0; width: 0;
            }
            .erddap-connector-panel .rds-tdg-overlay-right {
                left: 100%; width: 0;
            }
            .erddap-connector-panel .rds-tdg-handle {
                position: absolute; top: -2px; bottom: -2px; width: 2px;
                background: #4fc3f7; cursor: ew-resize;
                box-shadow: 0 0 4px rgba(79, 195, 247, 0.6);
                transform: translateX(-1px);
                z-index: 2;
            }
            .erddap-connector-panel .rds-tdg-handle::before {
                content: ''; position: absolute; top: 0; bottom: 0;
                left: -5px; right: -5px; /* enlarge hit area */
            }
            .erddap-connector-panel .rds-tdg-handle::after {
                content: ''; position: absolute; left: -4px; right: -4px;
                top: 50%; height: 10px; transform: translateY(-50%);
                background: #4fc3f7; border-radius: 2px;
                box-shadow: 0 1px 3px rgba(0,0,0,0.6);
            }
            .erddap-connector-panel .rds-tdg-handle-max {
                background: #29b6f6;
            }
            .erddap-connector-panel .rds-tdg-handle-max::after {
                background: #29b6f6;
            }
            .erddap-connector-panel .rds-tdg-status {
                position: absolute; inset: 0; display: flex;
                align-items: center; justify-content: center;
                font-size: 10px; color: #8a8ab0; font-style: italic;
                pointer-events: none;
                background: rgba(20, 20, 40, 0.75);
            }

            /* Inline stride control (one per extent row) */
            .erddap-connector-panel .rds-stride-wrap {
                display: flex; align-items: center; gap: 4px; flex-shrink: 0;
                padding-left: 8px; border-left: 1px solid #333355;
            }
            .erddap-connector-panel .rds-stride-label {
                font-size: 10px; color: #888; text-transform: uppercase; letter-spacing: 0.5px;
            }
            .erddap-connector-panel .rds-stride-input {
                width: 34px; box-sizing: border-box;
                padding: 4px 4px;
                background: #252540; border: 1px solid #333355; border-radius: 3px;
                color: #e0e0e0; font-family: 'Consolas', 'Monaco', monospace; font-size: 11px;
                text-align: center;
            }
        `;
        document.head.appendChild(style);
    }

    // ───────────────────────────────────────────────────────────────────
    // Dispose
    // ───────────────────────────────────────────────────────────────────

    dispose() {
        if (this._adapter) this._adapter.abort();
        for (const key of ['_reaccessUnsub', '_showQueryUnsub', '_restReconfigureUnsub']) {
            if (this[key]) {
                try {
                    this[key]();
                } catch (_) {
                    /* swallow */
                }
                this[key] = null;
            }
        }
        if (this.panel && this.panel.parentNode) {
            this.panel.parentNode.removeChild(this.panel);
        }
    }
}

export default RemoteDataPanel;
