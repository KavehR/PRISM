/**
 * RawDataPanel.js — Excel-like dataset viewer/editor with virtual scroll.
 *
 * Exposes raw data of the Outliner-selected dataset in an editable, sortable,
 * exportable table. 500-row sliding window in DOM; full dataset in RAM.
 *
 * Dockable panel: Windows > "Raw Data" (shortcut 8 or Ctrl+Shift+8).
 *
 * @license MIT
 */

import { createLogger } from '../../utils/Logger.js';
import { eventBus } from '../../utils/EventBus.js';
import { DataSpec, DatasetEvents } from '../../project/Dataset.js';
import { projectManager, ProjectEvents } from '../../project/ProjectManager.js';
import { PrismDialog } from '../components/PrismDialog.js';

const log = createLogger('RawDataPanel');

const ROW_HEIGHT = 26;       // px per row
const WINDOW_SIZE = 500;     // rows rendered in DOM at once
const HEADER_HEIGHT = 28;    // column header row height

// ============================================================================
// Data extraction helpers — one per DataSpec
// ============================================================================

function _extractVolumeData(APP, dataset) {
    const vr = APP.volumeRenderer;
    // Use renderer texture when renderer is tracking THIS dataset (has
    // current viewport data). Otherwise use dataset's own stored texture.
    // Never fall back to a renderer alias that belongs to another dataset.
    const volTex = (vr?._activeDatasetId === dataset.id)
        ? vr.volumeTexture
        : dataset.getPlanarVolumeTexture?.();
    if (!volTex?.image?.data) return null;
    const data = volTex.image.data;
    const W = volTex.image.width;
    const H = volTex.image.height;
    const D = volTex.image.depth;
    const meta = dataset.dataMetadata || {};
    const bounds = meta.bounds || { lon: [-180, 180], lat: [-90, 90], depth: [0, 2815] };
    const valRange = meta.valueRange || { min: -400, max: 400 };
    const unit = meta.unit || 'K';

    const lonRange = bounds.lon[1] - bounds.lon[0];
    const latRange = bounds.lat[1] - bounds.lat[0];
    const depthRange = bounds.depth[1] - bounds.depth[0];

    const columns = [
        { key: 'id', label: 'ID' },
        { key: 'lat', label: 'Lat (\u00b0)' },
        { key: 'lon', label: 'Lon (\u00b0)' },
        { key: 'depth', label: 'Depth (m)' },
        { key: 'value', label: `Value (${unit})` },
    ];

    const rows = [];
    let id = 0;
    for (let z = 0; z < D; z++) {
        const depth = bounds.depth[0] + (z / (D - 1)) * depthRange;
        for (let y = 0; y < H; y++) {
            const lat = bounds.lat[1] - (y / (H - 1)) * latRange;
            for (let x = 0; x < W; x++) {
                const lon = bounds.lon[0] + (x / (W - 1)) * lonRange;
                const norm = data[z * W * H + y * W + x];
                const value = valRange.min + norm * (valRange.max - valRange.min);
                rows.push({ id: id++, lat: +lat.toFixed(4), lon: +lon.toFixed(4), depth: +depth.toFixed(1), value: +value.toFixed(2) });
            }
        }
    }

    // Threshold: use renderer material only when it belongs to this dataset
    const mat = (vr?._activeDatasetId === dataset.id)
        ? (vr.materialPlanar || vr.material) : null;
    const rangeMin = mat?.uniforms?.rangeMin?.value ?? dataset.visualization?.thresholdMin ?? 0;
    const rangeMax = mat?.uniforms?.rangeMax?.value ?? dataset.visualization?.thresholdMax ?? 1;

    return { columns, rows, threshold: { min: rangeMin, max: rangeMax, key: 'value', vr: valRange } };
}

/**
 * Dataset whose values the table shows: the active dataset, or the only
 * child of the active group. A group of 2+ layers has no single target.
 */
function _targetDatasetId(pm) {
    if (pm?.activeDatasetId) return pm.activeDatasetId;
    const children = pm?.activeGroupChildren || [];
    return children.length === 1 ? children[0] : null;
}

function _getActiveDEM(APP) {
    const pm = APP.projectManager;
    const id = _targetDatasetId(pm);
    if (id === pm?.gebcoDatasetId) return APP.demRendererGEBCO;
    if (id === pm?.vggDatasetId) return APP.demRendererVGG;
    // Fallback: any available DEM renderer
    if (APP.demRendererGEBCO) return APP.demRendererGEBCO;
    if (APP.demRendererVGG) return APP.demRendererVGG;
    return null;
}

function _extractDEMData(APP) {
    const dem = _getActiveDEM(APP);
    if (!dem) return null;

    // Geo bounds from viewport source region
    const vm = APP.viewportManager;
    const sr = vm?.sourceRegion;
    let bounds;
    if (sr && APP.xToLon) {
        bounds = {
            west: APP.xToLon(sr.offsetX),
            east: APP.xToLon(sr.offsetX + sr.sizeX - 1),
            north: APP.yToLat(sr.offsetY),
            south: APP.yToLat(sr.offsetY + sr.sizeY - 1),
        };
    } else {
        bounds = { west: -180, east: 180, south: -90, north: 90 };
    }
    const lonRange = bounds.east - bounds.west;
    const latRange = bounds.north - bounds.south;

    const columns = [
        { key: 'id', label: 'ID' },
        { key: 'lat', label: 'Lat (\u00b0)' },
        { key: 'lon', label: 'Lon (\u00b0)' },
        { key: 'depth', label: 'Depth (m)' },
    ];

    // CPU-assembled path (currentAssembledData)
    const cpuData = dem.currentAssembledData;
    const cpuSize = dem.currentAssembledSize;
    if (cpuData && cpuSize) {
        const rows = [];
        let id = 0;
        for (let y = 0; y < cpuSize; y++) {
            const lat = bounds.north - (y / (cpuSize - 1)) * latRange;
            for (let x = 0; x < cpuSize; x++) {
                const lon = bounds.west + (x / (cpuSize - 1)) * lonRange;
                const val = cpuData[y * cpuSize + x];
                if (isNaN(val)) continue;
                rows.push({ id: id++, _gridIdx: y * cpuSize + x, lat: +lat.toFixed(4), lon: +lon.toFixed(4), depth: +val.toFixed(1) });
            }
        }
        return { columns, rows, threshold: null, _demSize: cpuSize };
    }

    // GPU atlas path — sample a grid via sampleAtMosaic
    if (dem.sampleAtMosaic && dem.planeMaterial?.uniforms?.mosaicOrigin) {
        const mu = dem.planeMaterial.uniforms;
        const ps = mu.planeSize.value;
        const ox = mu.mosaicOrigin.value.x;
        const oy = mu.mosaicOrigin.value.y;
        const GRID = 256; // sample 256×256 grid
        const rows = [];
        let id = 0;
        for (let y = 0; y < GRID; y++) {
            const v = y / (GRID - 1);
            const lat = bounds.north - v * latRange;
            const my = oy + (1.0 - v) * ps; // flip Y: UV v=0 is south on DEM
            for (let x = 0; x < GRID; x++) {
                const u = x / (GRID - 1);
                const lon = bounds.west + u * lonRange;
                const mx = ox + u * ps;
                const val = dem.sampleAtMosaic(mx, my);
                if (val == null || isNaN(val)) continue;
                rows.push({ id: id++, _gridIdx: y * GRID + x, lat: +lat.toFixed(4), lon: +lon.toFixed(4), depth: +val.toFixed(1) });
            }
        }
        return { columns, rows, threshold: null, _demSize: GRID };
    }

    return null;
}

function _extractGeoTectonicData(APP) {
    const gtr = APP.geoTectonicRenderer;
    if (!gtr?.layers?.size) return null;

    // Collect all property keys across all features
    const propKeys = new Set();
    const allFeatures = [];
    for (const layer of gtr.layers.values()) {
        if (!layer.data?.features) continue;
        for (const f of layer.data.features) {
            if (f.properties) Object.keys(f.properties).forEach(k => propKeys.add(k));
            allFeatures.push({ feature: f, layerName: layer.name });
        }
    }

    const columns = [
        { key: 'id', label: 'ID' },
        { key: '_layer', label: 'Layer' },
        { key: 'lat', label: 'Lat (\u00b0)' },
        { key: 'lon', label: 'Lon (\u00b0)' },
        { key: 'depth', label: 'Depth (km)' },
    ];
    for (const k of propKeys) {
        columns.push({ key: `prop_${k}`, label: k });
    }

    const rows = [];
    let id = 0;
    for (const { feature, layerName } of allFeatures) {
        const coords = feature.geometry?.coordinates;
        let lon = NaN, lat = NaN, depth = NaN;
        if (Array.isArray(coords)) {
            if (typeof coords[0] === 'number') {
                lon = coords[0]; lat = coords[1]; depth = coords[2] ?? NaN;
            } else if (Array.isArray(coords[0])) {
                // Use centroid for lines/polygons
                let sLon = 0, sLat = 0, n = 0;
                const flat = coords.flat(Infinity);
                for (let i = 0; i < flat.length - 1; i += 2) {
                    sLon += flat[i]; sLat += flat[i + 1]; n++;
                }
                if (n) { lon = sLon / n; lat = sLat / n; }
            }
        }
        const row = {
            id: id++,
            _layer: layerName,
            lat: isNaN(lat) ? '' : +lat.toFixed(4),
            lon: isNaN(lon) ? '' : +lon.toFixed(4),
            depth: isNaN(depth) ? '' : +depth.toFixed(1),
        };
        if (feature.properties) {
            for (const k of propKeys) {
                row[`prop_${k}`] = feature.properties[k] ?? '';
            }
        }
        rows.push(row);
    }
    return { columns, rows, threshold: null };
}

function _extractTrackingData(APP) {
    const tr = APP.trackingRenderer;
    if (!tr?.dataLoader?.dataByIndividual) return null;
    const individuals = tr.dataLoader.dataByIndividual;

    const columns = [
        { key: 'id', label: 'ID' },
        { key: 'bird', label: 'Individual' },
        { key: 'datetime', label: 'Date/Time' },
        { key: 'lat', label: 'Lat (\u00b0)' },
        { key: 'lon', label: 'Lon (\u00b0)' },
        { key: 'alt', label: 'Alt (m)' },
        { key: 'speed', label: 'Speed' },
        { key: 'direction', label: 'Direction (\u00b0)' },
    ];

    const rows = [];
    let id = 0;
    for (const [key, indiv] of Object.entries(individuals)) {
        for (const rec of indiv.records) {
            rows.push({
                id: id++,
                bird: key,
                datetime: rec.datetime || '',
                lat: +rec.lat.toFixed(4),
                lon: +rec.lon.toFixed(4),
                alt: +(rec.alt || 0).toFixed(1),
                speed: +(rec.speed || 0).toFixed(1),
                direction: +(rec.direction || 0).toFixed(1),
            });
        }
    }
    return { columns, rows, threshold: null };
}

function _extractS111Data(APP, dataset) {
    // Visible layers of this dataset, current step, surface slice for 3-D
    const layers = APP.s111Renderer?.layersForDataset(dataset).filter((l) => l._userVisible) || [];

    const columns = [
        { key: 'id', label: 'ID' },
        { key: 'lat', label: 'Lat (\u00b0)' },
        { key: 'lon', label: 'Lon (\u00b0)' },
        { key: 'speed', label: 'Speed (m/s)' },
        { key: 'direction', label: 'Direction (\u00b0)' },
    ];

    const rows = [];
    let id = 0;
    for (const layer of layers) {
        for (const cell of layer.getCells()) {
            rows.push({
                id: id++,
                lat: +cell.lat.toFixed(4),
                lon: +cell.lon.toFixed(4),
                speed: +cell.speed.toFixed(3),
                direction: +(cell.direction || 0).toFixed(1),
            });
        }
    }
    if (!rows.length) return null;
    return { columns, rows, threshold: null };
}

function _extractMetaCubeData(APP) {
    const mc = APP.mcState;
    const proj = mc?.data?.currentProject;
    if (!proj?.children?.length) return null;

    const rxDesc = mc.data.reactionsDescription || {};

    const columns = [
        { key: 'sample',      label: 'Sample' },
        { key: 'pathway',     label: 'Pathway' },
        { key: 'reaction',    label: 'Reaction' },
        { key: 'ec',          label: 'EC' },
        { key: 'description', label: 'Description' },
    ];

    const rows = [];
    let id = 0;

    for (const metagenome of proj.children) {
        if (!metagenome?.children?.length) continue;
        for (const sample of metagenome.children) {
            const sampleName = sample.name || sample.title
                || metagenome.title || metagenome.name || 'Unknown';
            const data = sample.data;
            if (!Array.isArray(data)) continue;
            for (const row of data) {
                const pathwayName = row[0] || '';
                const ec          = row[1] || '';
                const reactionId  = row[2] || '';
                const cleanId = reactionId.match?.(/^(R\d{5})/)?.[1] || reactionId.slice(0, 6);
                const desc = rxDesc[cleanId] || '';
                rows.push({
                    id: id++,
                    sample:      sampleName,
                    pathway:     pathwayName,
                    reaction:    reactionId,
                    ec:          ec,
                    description: desc,
                });
            }
        }
    }

    if (!rows.length) return null;
    return { columns, rows, threshold: null };
}

/**
 * Extract data from the currently active dataset.
 * Returns { columns, rows, threshold } or null.
 */
function extractDataForDataset(APP) {
    const pm = APP.projectManager;
    const id = _targetDatasetId(pm);
    const ds = id ? pm.getDataset(id) : null;
    if (!ds) return null;

    switch (ds.dataSpec) {
        case DataSpec.VOLUMETRIC_3D:   return _extractVolumeData(APP, ds);
        case DataSpec.DEM_TILED:       return _extractDEMData(APP);
        case DataSpec.GEO_TECTONIC:    return _extractGeoTectonicData(APP);
        case DataSpec.TRACKING_DATA:   return _extractTrackingData(APP);
        case DataSpec.S111_CURRENT:    return _extractS111Data(APP, ds);
        case DataSpec.METAGENOME:      return _extractMetaCubeData(APP);
        default: return null;
    }
}

// ============================================================================
// Panel
// ============================================================================

export class RawDataPanel {
    constructor(container, opts = {}) {
        this.APP = opts.APP;
        this.container = container;
        this.visible = false;

        // Data state
        this._columns = [];
        this._rows = [];
        this._threshold = null;         // { min, max, key, vr }
        this._sortKey = null;
        this._sortDir = 0;              // 0=none, 1=asc, -1=desc
        this._checkedCols = new Set();  // column keys selected for export
        this._selectedRows = new Set(); // row indices selected for export
        this._lastRefreshedId = null;   // guards DATA_LOADED from disrupting table
        this._lastDataRef = null;       // texture data reference for drift detection

        // Virtual scroll state
        this._startIdx = 0;
        this._rowHeight = ROW_HEIGHT;
        this._hoverRow = -1;          // transient hover highlight (voxel mouseover)

        this._createPanel();
        this._bindEvents();

        // Dockable panel interface
        this.panelId = 'raw-data-panel';
        this.panelElement = this.panel;
        this.dockWidth = 700;
        this.dockHeight = 500;
        this.minWidth = 400;
        this.minHeight = 150;

        log.info('RawDataPanel created');
    }

    // ========================================================================
    // DOM
    // ========================================================================

    _createPanel() {
        this.panel = document.createElement('div');
        this.panel.id = 'raw-data-panel';
        this.panel.className = 'prism-panel raw-data-panel';
        this.panel.style.cssText = `
            position: fixed; top: 80px; left: 340px;
            width: 720px; height: 500px;
            background: rgba(12, 12, 24, 0.96);
            border: 1px solid #2a2a44;
            border-radius: 6px;
            display: none; flex-direction: column;
            z-index: 1001;
            box-shadow: 0 6px 24px rgba(0, 0, 0, 0.5);
            backdrop-filter: blur(12px);
            font-family: 'Play', sans-serif;
            font-size: 13px;
            overflow: hidden;
        `;

        // Header
        const header = document.createElement('div');
        header.style.cssText = `
            display: flex; align-items: center; justify-content: space-between;
            padding: 10px 14px;
            background: rgba(20, 20, 40, 0.9);
            border-bottom: 1px solid #2a2a44;
            cursor: move; flex-shrink: 0;
        `;

        this._titleEl = document.createElement('span');
        this._titleEl.style.cssText = 'color:#80cbc4; font-size:15px; font-weight:600; letter-spacing:0.5px;';
        this._titleEl.textContent = 'Raw Data';
        header.appendChild(this._titleEl);

        const closeBtn = document.createElement('span');
        closeBtn.textContent = '\u00d7';
        closeBtn.className = 'outliner-close-btn';
        closeBtn.style.cssText = 'color:#888; font-size:18px; cursor:pointer; padding:0 4px;';
        closeBtn.addEventListener('click', () => this.hide());
        header.appendChild(closeBtn);
        this.headerElement = header;
        this.panel.appendChild(header);

        // Toolbar (row count + export buttons)
        const toolbar = document.createElement('div');
        toolbar.style.cssText = `
            display: flex; align-items: center; gap: 8px;
            padding: 6px 14px;
            border-bottom: 1px solid #1a1a33;
            flex-shrink: 0;
        `;

        this._rowCountEl = document.createElement('span');
        this._rowCountEl.style.cssText = 'color: #889; font-size: 12px; flex: 1;';
        toolbar.appendChild(this._rowCountEl);

        for (const fmt of ['CSV', 'XLS', 'XLSX']) {
            const btn = document.createElement('button');
            btn.textContent = fmt;
            btn.style.cssText = `
                background: rgba(40, 40, 70, 0.8);
                border: 1px solid #3a3a5a;
                color: #aab;
                padding: 3px 10px;
                border-radius: 3px;
                cursor: pointer;
                font-size: 11px;
                font-family: inherit;
            `;
            btn.addEventListener('mouseenter', () => { btn.style.background = 'rgba(60, 60, 100, 0.9)'; });
            btn.addEventListener('mouseleave', () => { btn.style.background = 'rgba(40, 40, 70, 0.8)'; });
            btn.addEventListener('click', () => this._export(fmt.toLowerCase()));
            toolbar.appendChild(btn);
        }
        this.panel.appendChild(toolbar);

        // Table area (column header + virtual scroll body)
        const tableArea = document.createElement('div');
        tableArea.style.cssText = 'flex: 1; display: flex; flex-direction: column; overflow: hidden; min-height: 0;';

        // Column header row
        this._colHeaderRow = document.createElement('div');
        this._colHeaderRow.style.cssText = `
            display: flex; flex-shrink: 0;
            height: ${HEADER_HEIGHT}px;
            background: rgba(25, 25, 50, 0.95);
            border-bottom: 1px solid #2a2a44;
            overflow: hidden;
        `;
        tableArea.appendChild(this._colHeaderRow);

        // Scroll container
        this._scrollContainer = document.createElement('div');
        this._scrollContainer.style.cssText = 'flex: 1; overflow-y: auto; position: relative; min-height: 0;';
        this._scrollContainer.addEventListener('scroll', () => this._onScroll());

        // Inner spacer (gives full-height scrollbar)
        this._innerSpacer = document.createElement('div');
        this._innerSpacer.style.cssText = 'position: relative; width: 100%;';
        this._scrollContainer.appendChild(this._innerSpacer);

        // Visible rows container (positioned absolutely within spacer)
        this._rowsContainer = document.createElement('div');
        this._rowsContainer.style.cssText = 'position: absolute; left: 0; right: 0;';
        this._innerSpacer.appendChild(this._rowsContainer);

        tableArea.appendChild(this._scrollContainer);
        this.panel.appendChild(tableArea);

        // Status bar
        this._statusBar = document.createElement('div');
        this._statusBar.style.cssText = `
            padding: 4px 14px;
            border-top: 1px solid #1a1a33;
            color: #556;
            font-size: 11px;
            flex-shrink: 0;
        `;
        this.panel.appendChild(this._statusBar);

        this.container.appendChild(this.panel);
    }

    // ========================================================================
    // Events
    // ========================================================================

    _bindEvents() {
        eventBus.on(ProjectEvents.ACTIVE_DATASET_CHANGED, () => {
            this._lastRefreshedId = null; // new selection — allow full refresh
            this._lastDataRef = null;
            if (this.visible) this._refresh();
        });
        eventBus.on(ProjectEvents.ACTIVE_GROUP_CHANGED, () => {
            this._lastRefreshedId = null;
            this._lastDataRef = null;
            if (this.visible) this._refresh();
        });
        // Deferred refresh: data may arrive after selection (async loads,
        // texture swap by DatasetEventRouter). Skips only when the same
        // dataset has rows AND the underlying data source is unchanged —
        // avoids disrupting sort/selection on true no-op duplicates while
        // allowing refresh when setVolumeData replaces the texture.
        eventBus.on(DatasetEvents.DATA_LOADED, ({ datasetId }) => {
            if (!this.visible) return;
            const pm = this.APP.projectManager;
            if (datasetId !== _targetDatasetId(pm)) return;
            if (this._lastRefreshedId === datasetId && this._rows.length > 0) {
                const ds = pm.getDataset(datasetId);
                const texData = ds?.getPlanarVolumeTexture?.()?.image?.data;
                if (texData && texData === this._lastDataRef) return;
            }
            this._refresh();
        });
    }

    // ========================================================================
    // Data refresh
    // ========================================================================

    _refresh() {
        const pm = this.APP.projectManager;
        const groupOfMany = !pm?.activeDatasetId && (pm?.activeGroupChildren?.length ?? 0) > 1;
        const result = groupOfMany ? null : extractDataForDataset(this.APP);
        if (!result) {
            this._columns = [];
            this._rows = [];
            this._threshold = null;
            this._lastRefreshedId = null;
            this._lastDataRef = null;
            this._renderEmpty(
                groupOfMany ? 'Select one layer of this group to see its values' : 'No data available for this dataset'
            );
            return;
        }
        this._lastRefreshedId = _targetDatasetId(pm);
        // Capture texture data reference for drift detection on next DATA_LOADED
        const ds = this._lastRefreshedId ? pm?.getDataset(this._lastRefreshedId) : null;
        this._lastDataRef = ds?.getPlanarVolumeTexture?.()?.image?.data ?? null;

        this._columns = result.columns;
        this._rows = result.rows;
        this._threshold = result.threshold;
        this._sortKey = null;
        this._sortDir = 0;
        this._selectedRows.clear();

        // Build grid-index → row-index map for DEM hover lookup
        this._gridToRow = null;
        if (result._demSize) {
            this._gridToRow = new Map();
            for (let i = 0; i < this._rows.length; i++) {
                if (this._rows[i]._gridIdx != null) this._gridToRow.set(this._rows[i]._gridIdx, i);
            }
        }

        // Default: all columns checked
        this._checkedCols = new Set(this._columns.map(c => c.key));

        // Update title
        this._titleEl.textContent = ds ? `Raw Data \u2014 ${ds.name}` : 'Raw Data';

        this._rowCountEl.textContent = `${this._rows.length.toLocaleString()} rows`;
        this._statusBar.textContent = '';

        this._buildColumnHeaders();
        this._resetScroll();
    }

    _renderEmpty(msg) {
        this._titleEl.textContent = 'Raw Data';
        this._rowCountEl.textContent = '';
        this._colHeaderRow.innerHTML = '';
        this._rowsContainer.innerHTML = `<div style="padding:30px; color:#667; text-align:center;">${msg}</div>`;
        this._innerSpacer.style.height = '100px';
        this._statusBar.textContent = '';
    }

    // ========================================================================
    // Column headers
    // ========================================================================

    _buildColumnHeaders() {
        this._colHeaderRow.innerHTML = '';
        const colW = this._colWidth();

        for (const col of this._columns) {
            const cell = document.createElement('div');
            cell.style.cssText = `
                display: flex; align-items: center; gap: 4px;
                width: ${colW}px; min-width: ${colW}px;
                padding: 0 6px;
                height: ${HEADER_HEIGHT}px;
                color: #aab;
                font-size: 11px;
                font-weight: 600;
                cursor: pointer;
                user-select: none;
                border-right: 1px solid #1a1a33;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            `;
            cell.title = col.label;

            // Checkbox
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = this._checkedCols.has(col.key);
            cb.style.cssText = 'margin:0; cursor:pointer; flex-shrink:0;';
            cb.addEventListener('change', (e) => {
                e.stopPropagation();
                if (cb.checked) this._checkedCols.add(col.key);
                else this._checkedCols.delete(col.key);
            });
            cell.appendChild(cb);

            // Label
            const lbl = document.createElement('span');
            lbl.textContent = col.label;
            lbl.style.cssText = 'flex: 1; overflow: hidden; text-overflow: ellipsis;';
            cell.appendChild(lbl);

            // Sort indicator
            const sortInd = document.createElement('span');
            sortInd.style.cssText = 'font-size: 10px; color: #556; flex-shrink: 0;';
            if (this._sortKey === col.key) {
                sortInd.textContent = this._sortDir === 1 ? '\u25b2' : '\u25bc';
                sortInd.style.color = '#80cbc4';
            }
            cell.appendChild(sortInd);

            cell.addEventListener('click', (e) => {
                if (e.target === cb) return;
                this._toggleSort(col.key);
            });

            this._colHeaderRow.appendChild(cell);
        }
    }

    _colWidth() {
        const panelW = this.panel.offsetWidth || 720;
        const n = this._columns.length || 1;
        return Math.max(90, Math.floor((panelW - 20) / n));
    }

    // ========================================================================
    // Sorting
    // ========================================================================

    _toggleSort(key) {
        if (this._sortKey === key) {
            this._sortDir = this._sortDir === 1 ? -1 : this._sortDir === -1 ? 0 : 1;
        } else {
            this._sortKey = key;
            this._sortDir = 1;
        }

        if (this._sortDir === 0) {
            // Restore original order
            this._rows.sort((a, b) => a.id - b.id);
        } else {
            const dir = this._sortDir;
            this._rows.sort((a, b) => {
                const va = a[key], vb = b[key];
                if (va === vb) return 0;
                if (va === '' || va == null) return 1;
                if (vb === '' || vb == null) return -1;
                if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dir;
                return String(va).localeCompare(String(vb)) * dir;
            });
        }

        this._buildColumnHeaders();
        this._resetScroll();
    }

    // ========================================================================
    // Virtual scroll
    // ========================================================================

    _resetScroll() {
        const totalH = this._rows.length * this._rowHeight;
        this._innerSpacer.style.height = totalH + 'px';
        this._scrollContainer.scrollTop = 0;
        this._startIdx = 0;
        this._renderVisibleRows();
    }

    _onScroll() {
        const scrollTop = this._scrollContainer.scrollTop;
        const newStart = Math.max(0, Math.floor(scrollTop / this._rowHeight));
        if (newStart !== this._startIdx) {
            this._startIdx = newStart;
            this._renderVisibleRows();
        }
    }

    _renderVisibleRows() {
        const start = this._startIdx;
        const end = Math.min(start + WINDOW_SIZE, this._rows.length);
        const colW = this._colWidth();

        this._rowsContainer.innerHTML = '';
        this._rowsContainer.style.top = (start * this._rowHeight) + 'px';

        for (let i = start; i < end; i++) {
            const row = this._rows[i];
            const rowEl = document.createElement('div');

            const isGreyed = this._isOutOfThreshold(row);
            const isSelected = this._selectedRows.has(i);
            const isHover = i === this._hoverRow;

            rowEl.style.cssText = `
                display: flex;
                height: ${this._rowHeight}px;
                border-bottom: 1px solid #111122;
                ${isGreyed ? 'opacity: 0.35;' : ''}
                ${isSelected ? 'background: rgba(80, 180, 220, 0.25);' : isHover ? 'background: rgba(80, 130, 170, 0.12);' : ''}
                cursor: default;
            `;
            rowEl.dataset.rowIdx = i;

            rowEl.addEventListener('click', (e) => {
                if (e.target.tagName === 'INPUT' || e.target.isContentEditable) return;
                this._handleRowClick(i, e);
            });

            for (const col of this._columns) {
                const cell = document.createElement('div');
                cell.style.cssText = `
                    width: ${colW}px; min-width: ${colW}px;
                    padding: 0 6px;
                    display: flex; align-items: center;
                    color: #ccd;
                    font-size: 12px;
                    border-right: 1px solid #111122;
                    overflow: hidden;
                    white-space: nowrap;
                    text-overflow: ellipsis;
                `;

                const val = row[col.key];
                cell.textContent = val != null ? String(val) : '';
                cell.contentEditable = col.key !== 'id';
                cell.spellcheck = false;
                if (col.key !== 'id') {
                    cell.style.cursor = 'text';
                    cell.addEventListener('blur', () => {
                        this._onCellEdit(row, col.key, cell.textContent.trim());
                    });
                    cell.addEventListener('keydown', (e) => {
                        if (e.key === 'Enter') { e.preventDefault(); cell.blur(); }
                        if (e.key === 'Tab') {
                            e.preventDefault();
                            const next = e.shiftKey ? cell.previousElementSibling : cell.nextElementSibling;
                            if (next?.isContentEditable) { cell.blur(); next.focus(); }
                        }
                    });
                }

                rowEl.appendChild(cell);
            }
            this._rowsContainer.appendChild(rowEl);
        }

        this._statusBar.textContent = `Showing rows ${start + 1}\u2013${end} of ${this._rows.length.toLocaleString()}`;
    }

    // ========================================================================
    // Threshold (grey out-of-range rows)
    // ========================================================================

    _isOutOfThreshold(row) {
        if (!this._threshold) return false;
        const { min, max, key, vr } = this._threshold;
        const val = row[key];
        if (val == null || val === '') return false;
        // Normalize value back to 0-1
        const norm = (val - vr.min) / (vr.max - vr.min);
        return norm < min || norm > max;
    }

    // ========================================================================
    // Row selection
    // ========================================================================

    _handleRowClick(idx, e) {
        if (e.shiftKey && this._lastClickedRow != null) {
            const from = Math.min(this._lastClickedRow, idx);
            const to = Math.max(this._lastClickedRow, idx);
            for (let i = from; i <= to; i++) this._selectedRows.add(i);
        } else if (e.ctrlKey || e.metaKey) {
            if (this._selectedRows.has(idx)) this._selectedRows.delete(idx);
            else this._selectedRows.add(idx);
        } else {
            // Plain click: toggle if already sole selection, else select
            if (this._selectedRows.size === 1 && this._selectedRows.has(idx)) {
                this._selectedRows.clear();
            } else {
                this._selectedRows.clear();
                this._selectedRows.add(idx);
            }
        }
        this._lastClickedRow = idx;
        this._renderVisibleRows();
    }

    // ========================================================================
    // Cell editing → 3D update
    // ========================================================================

    _onCellEdit(row, key, newValue) {
        const parsed = isNaN(+newValue) ? newValue : +newValue;
        if (row[key] === parsed) return;
        row[key] = parsed;

        // Update 3D volume texture — target the same representation as extraction
        const pm = this.APP.projectManager;
        const targetId = _targetDatasetId(pm);
        const ds = targetId ? pm.getDataset(targetId) : null;
        if (!ds || ds.dataSpec !== DataSpec.VOLUMETRIC_3D) return;

        const volR = this.APP.volumeRenderer;
        const volTex = (volR?._activeDatasetId === ds.id)
            ? volR.volumeTexture
            : ds.getPlanarVolumeTexture?.();
        if (!volTex?.image?.data) return;
        const data = volTex.image.data;
        const W = volTex.image.width, H = volTex.image.height, D = volTex.image.depth;
        const meta = ds.dataMetadata || {};
        const bounds = meta.bounds || { lon: [-180, 180], lat: [-90, 90], depth: [0, 2815] };
        const vr = meta.valueRange || { min: -400, max: 400 };

        if (key === 'value') {
            // Update the normalized value at the current grid position
            const norm = (parsed - vr.min) / (vr.max - vr.min);
            data[row.id] = Math.max(0, Math.min(1, norm));
        } else if (key === 'lat' || key === 'lon' || key === 'depth') {
            // Relocate voxel: compute new grid indices from edited coordinates
            const lonRange = bounds.lon[1] - bounds.lon[0];
            const latRange = bounds.lat[1] - bounds.lat[0];
            const depthRange = bounds.depth[1] - bounds.depth[0];

            const nx = Math.max(0, Math.min(W - 1, Math.round((row.lon - bounds.lon[0]) / lonRange * (W - 1))));
            const ny = Math.max(0, Math.min(H - 1, Math.round((bounds.lat[1] - row.lat) / latRange * (H - 1))));
            const nz = Math.max(0, Math.min(D - 1, Math.round((row.depth - bounds.depth[0]) / depthRange * (D - 1))));
            const newIdx = nz * W * H + ny * W + nx;

            if (newIdx !== row.id) {
                const val = data[row.id];
                data[row.id] = 0;       // clear old position
                data[newIdx] = val;      // write at new position
                const oldId = row.id;
                row.id = newIdx;
                eventBus.emit('rawdata:voxel:moved', { oldId, newId: newIdx, row });
            }
        }

        volTex.needsUpdate = true;
        this.APP.requestRender?.(5);
    }

    // ========================================================================
    // Export
    // ========================================================================

    _getExportData() {
        const cols = this._columns.filter(c => this._checkedCols.has(c.key));
        const rowIndices = this._selectedRows.size > 0
            ? [...this._selectedRows].sort((a, b) => a - b)
            : this._rows.map((_, i) => i);
        const rows = rowIndices.map(i => this._rows[i]).filter(Boolean);
        return { cols, rows };
    }

    async _export(format) {
        const hasSelection = this._selectedRows.size > 0;
        const allCols = this._columns.filter(c => this._checkedCols.has(c.key));
        if (!allCols.length || !this._rows.length) return;

        let exportAll = true;

        if (hasSelection) {
            const nSel = this._selectedRows.size;
            const nTotal = this._rows.length;
            const choice = await PrismDialog.show({
                title: 'Export Data',
                message: `${nSel} row${nSel > 1 ? 's' : ''} selected out of ${nTotal.toLocaleString()}. What would you like to export?`,
                buttons: [
                    { label: `Selected (${nSel})`, value: 'selected', primary: true },
                    { label: `All (${nTotal.toLocaleString()})`, value: 'all' },
                    { label: 'Cancel', value: null },
                ],
            });
            if (choice === null) return;
            exportAll = choice === 'all';
        }

        const cols = allCols;
        const rows = exportAll
            ? this._rows
            : [...this._selectedRows].sort((a, b) => a - b).map(i => this._rows[i]).filter(Boolean);

        const dsName = this._titleEl.textContent.replace('Raw Data', '').replace(/\s*\u2014\s*/, '').trim() || 'data';
        const safeFilename = dsName.replace(/[^a-zA-Z0-9_-]/g, '_');

        if (format === 'csv') {
            this._exportCSV(cols, rows, safeFilename);
        } else {
            this._exportXLSX(cols, rows, safeFilename, format);
        }
    }

    _exportCSV(cols, rows, filename) {
        const header = cols.map(c => `"${c.label}"`).join(',');
        const lines = rows.map(r =>
            cols.map(c => {
                const v = r[c.key];
                return v != null ? `"${String(v).replace(/"/g, '""')}"` : '""';
            }).join(',')
        );
        const csv = header + '\n' + lines.join('\n');
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        this._downloadBlob(blob, `${filename}.csv`);
    }

    async _exportXLSX(cols, rows, filename, format) {
        try {
            const XLSX = await import('xlsx');
            const aoaData = [cols.map(c => c.label)];
            for (const r of rows) {
                aoaData.push(cols.map(c => r[c.key] ?? ''));
            }
            const ws = XLSX.utils.aoa_to_sheet(aoaData);
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, ws, 'Data');
            const ext = format === 'xls' ? 'xls' : 'xlsx';
            const bookType = format === 'xls' ? 'biff8' : 'xlsx';
            XLSX.writeFile(wb, `${filename}.${ext}`, { bookType });
        } catch (err) {
            log.error('Export failed:', err);
            this._statusBar.textContent = `Export failed: ${err.message}`;
        }
    }

    _downloadBlob(blob, filename) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();
        URL.revokeObjectURL(url);
    }

    // ========================================================================
    // Public API
    // ========================================================================

    /**
     * Scroll to and highlight the row corresponding to a hovered volume voxel.
     * This is a transient highlight — does not affect persistent selection.
     */
    highlightVoxel(ix, iy, iz, W, H) {
        if (!this.visible || !this._rows.length) return;
        const rowIdx = iz * W * H + iy * W + ix;
        if (rowIdx < 0 || rowIdx >= this._rows.length) return;
        if (rowIdx === this._hoverRow) return;

        this._hoverRow = rowIdx;

        // Scroll so the row is centered in the viewport
        const containerH = this._scrollContainer.clientHeight;
        const targetTop = rowIdx * this._rowHeight - containerH / 2 + this._rowHeight / 2;
        this._scrollContainer.scrollTop = Math.max(0, targetTop);
        this._onScroll();
        this._renderVisibleRows();
    }

    /**
     * Scroll to and highlight the row corresponding to a DEM grid cell.
     * @param {number} col - grid column (x)
     * @param {number} row - grid row (y)
     * @param {number} size - grid side length
     */
    highlightDEM(col, row, size) {
        if (!this.visible || !this._rows.length) return;
        const gridIdx = row * size + col;
        const rowIdx = this._gridToRow?.get(gridIdx);
        if (rowIdx == null) return;
        if (rowIdx === this._hoverRow) return;

        this._hoverRow = rowIdx;
        const containerH = this._scrollContainer.clientHeight;
        const targetTop = rowIdx * this._rowHeight - containerH / 2 + this._rowHeight / 2;
        this._scrollContainer.scrollTop = Math.max(0, targetTop);
        this._onScroll();
        this._renderVisibleRows();
    }

    /**
     * Clear transient hover highlight.
     */
    clearHighlight() {
        if (!this.visible || this._hoverRow < 0) return;
        this._hoverRow = -1;
        this._renderVisibleRows();
    }

    /**
     * Persistently select (pin) a voxel row. Additive — click again to unpin.
     */
    pinVoxel(ix, iy, iz, W, H) {
        if (!this._rows.length) return;
        const rowIdx = iz * W * H + iy * W + ix;
        if (rowIdx < 0 || rowIdx >= this._rows.length) return;

        if (this._selectedRows.has(rowIdx)) {
            this._selectedRows.delete(rowIdx);
        } else {
            this._selectedRows.add(rowIdx);
        }
        this._updateSelectionStatus();
        if (this.visible) this._renderVisibleRows();
    }

    _updateSelectionStatus() {
        const n = this._selectedRows.size;
        this._statusBar.textContent = n > 0 ? `${n} voxel(s) selected for export` : '';
    }

    show() {
        this.panel.style.display = 'flex';
        this.visible = true;
        this._refresh();
    }

    hide() {
        this.panel.style.display = 'none';
        this.visible = false;
    }

    toggle() {
        if (this.visible) this.hide();
        else this.show();
    }
}
