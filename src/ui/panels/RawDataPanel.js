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
import { DataSpec } from '../../project/Dataset.js';
import { typeRegistry } from '../../types/TypeRegistry.js';
import { projectManager, ProjectEvents } from '../../project/ProjectManager.js';
import { PrismDialog } from '../components/PrismDialog.js';
import { depthLevelsKm, depthToTexFrac } from '../../utils/depthMapping.js';

const log = createLogger('RawDataPanel');

const ROW_HEIGHT = 26;       // px per row
const WINDOW_SIZE = 500;     // rows rendered in DOM at once
const HEADER_HEIGHT = 28;    // column header row height

// ============================================================================
// Data extraction — each type's registration provides rawData(APP, dataset)
// ============================================================================

/**
 * Dataset whose values the table shows: the active dataset, or the only
 * child of the active group. A group of 2+ layers has no single target.
 */
function _targetDatasetId(pm) {
    if (pm?.activeDatasetId) return pm.activeDatasetId;
    const children = pm?.activeGroupChildren || [];
    return children.length === 1 ? children[0] : null;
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
    return typeRegistry.get(ds.dataSpec)?.rawData?.(APP, ds) ?? null;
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
        this._tableId = null;           // dataset whose rows these are
        this._rowById = null;           // row id (a voxel's index) → row index, after any sort
        this._gridToRow = null;         // DEM grid cell → row index
        this._demSize = null;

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
            scrollbar-gutter: stable;
        `;
        tableArea.appendChild(this._colHeaderRow);

        // Scroll container
        this._scrollContainer = document.createElement('div');
        // The gutter on both keeps the column names over their columns at any horizontal scroll
        this._scrollContainer.style.cssText =
            'flex: 1; overflow-y: auto; position: relative; min-height: 0; scrollbar-gutter: stable;';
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
            if (this.visible) this._refresh();
        });
        eventBus.on(ProjectEvents.ACTIVE_GROUP_CHANGED, () => {
            if (this.visible) this._refresh();
        });
    }

    // ========================================================================
    // Data refresh
    // ========================================================================

    /**
     * Read the selected layer's table.
     * @param {boolean} [keep] - The same layer's values changed: keep its sort, columns and scroll
     */
    _refresh(keep = false) {
        const pm = this.APP.projectManager;
        const groupOfMany = !pm?.activeDatasetId && (pm?.activeGroupChildren?.length ?? 0) > 1;
        const result = groupOfMany ? null : extractDataForDataset(this.APP);
        if (!result) {
            this._columns = [];
            this._rows = [];
            this._threshold = null;
            this._tableId = null;
            this._rowById = null;
            this._gridToRow = null;
            this._renderEmpty(
                groupOfMany ? 'Select one layer of this group to see its values' : 'No data available for this dataset'
            );
            return;
        }

        const sort = keep ? { key: this._sortKey, dir: this._sortDir } : null;
        const checked = keep ? this._checkedCols : null;
        const scrollTop = keep ? this._scrollContainer.scrollTop : 0;
        this._columns = result.columns;
        this._rows = result.rows;
        this._threshold = result.threshold;
        this._sortKey = null;
        this._sortDir = 0;
        this._selectedRows.clear();
        this._hoverRow = -1;
        if (sort?.dir) {
            this._sortKey = sort.key;
            this._sortDir = sort.dir;
            this._sortRows();
        }

        // Where each row sits: hover and pins find their row after any sort
        this._demSize = result._demSize ?? null;
        this._tableId = _targetDatasetId(pm);
        this._indexRows();

        // Default: all columns checked
        const keys = this._columns.map((c) => c.key);
        this._checkedCols = new Set(checked ? keys.filter((k) => checked.has(k)) : keys);

        // Update title
        const targetId = _targetDatasetId(pm);
        const ds = targetId ? pm?.getDataset(targetId) : null;
        this._titleEl.textContent = ds ? `Raw Data \u2014 ${ds.name}` : 'Raw Data';

        this._rowCountEl.textContent = `${this._rows.length.toLocaleString()} rows`;
        this._statusBar.textContent = '';

        this._buildColumnHeaders();
        this._resetScroll(scrollTop);
    }

    _renderEmpty(msg) {
        this._titleEl.textContent = 'Raw Data';
        this._rowCountEl.textContent = '';
        this._colHeaderRow.innerHTML = '';
        // From the top: a table scrolled by a hover would draw the message out of sight
        this._scrollContainer.scrollTop = 0;
        this._startIdx = 0;
        this._hoverRow = -1;
        this._rowsContainer.style.top = '0px';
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
        this._headerColW = colW;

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
        this._colHeaderRow.scrollLeft = this._scrollContainer.scrollLeft;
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

        // The selection follows its rows to their new places
        const selected = [...this._selectedRows].map((i) => this._rows[i]?.id);
        this._sortRows();
        this._indexRows();
        this._selectedRows = new Set(selected.map((id) => this._rowById?.[id] ?? -1).filter((i) => i >= 0));
        this._hoverRow = -1;
        this._buildColumnHeaders();
        this._resetScroll();
    }

    /** Where the rows sit now (after a sort): by row id (a voxel's index) and by DEM grid cell. */
    _indexRows() {
        const rows = this._rows;
        let maxId = -1;
        for (const row of rows) if (row.id > maxId) maxId = row.id;
        this._rowById = new Int32Array(maxId + 1).fill(-1);
        for (let i = 0; i < rows.length; i++) this._rowById[rows[i].id] = i;
        this._gridToRow = null;
        if (this._demSize) {
            this._gridToRow = new Map();
            for (let i = 0; i < rows.length; i++) {
                if (rows[i]._gridIdx != null) this._gridToRow.set(rows[i]._gridIdx, i);
            }
        }
    }

    /** Order the rows by the sort key and direction (none: their original order). */
    _sortRows() {
        if (this._sortDir === 0) {
            this._rows.sort((a, b) => a.id - b.id);
            return;
        }
        const key = this._sortKey;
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

    // ========================================================================
    // Virtual scroll
    // ========================================================================

    _resetScroll(top = 0) {
        const totalH = this._rows.length * this._rowHeight;
        this._innerSpacer.style.height = totalH + 'px';
        this._scrollContainer.scrollTop = top;
        this._startIdx = Math.max(0, Math.floor(this._scrollContainer.scrollTop / this._rowHeight));
        this._renderVisibleRows();
    }

    _onScroll() {
        // The column names scroll sideways with the values
        this._colHeaderRow.scrollLeft = this._scrollContainer.scrollLeft;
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
        // The panel was resized: the column names take the new width too
        if (colW !== this._headerColW && this._columns.length) this._buildColumnHeaders();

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

        // The volume's own texture (a world grid: the cells in view), as extracted
        const layer = this.APP.layers?.get(ds.id);
        const volTex = layer?.planarTex;
        if (!volTex?.image?.data) return;
        const data = volTex.image.data;
        const W = volTex.image.width, H = volTex.image.height, D = volTex.image.depth;
        const meta = ds.dataMetadata || {};
        const box = layer.textureBox;
        // Its own value range; raw 0..1 without one
        const vr = meta.valueRange || { min: 0, max: 1 };

        if (key === 'value') {
            // Update the normalized value at the current grid position
            const norm = (parsed - vr.min) / (vr.max - vr.min);
            data[row.id] = Math.max(0, Math.min(1, norm));
        } else if (key === 'lat' || key === 'lon' || key === 'depth') {
            // Relocate voxel: compute new grid indices from edited coordinates
            const lonRange = box.east - box.west;
            const latRange = box.north - box.south;

            const nx = Math.max(0, Math.min(W - 1, Math.round((row.lon - box.west) / lonRange * (W - 1))));
            const ny = Math.max(0, Math.min(H - 1, Math.round((box.north - row.lat) / latRange * (H - 1))));
            // Altitude (m) → the slice of its depth level
            const nz = Math.round(depthToTexFrac(-row.depth / 1000, depthLevelsKm(ds)) * (D - 1));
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
    highlightVoxel(ix, iy, iz, W, H, datasetId = null) {
        if (!this.visible || !this._rows.length) return;
        // Only in the hovered volume's own table
        if (datasetId && datasetId !== this._tableId) return;
        const rowIdx = this._rowById?.[iz * W * H + iy * W + ix] ?? -1;
        if (rowIdx < 0 || rowIdx === this._hoverRow) return;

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
    pinVoxel(ix, iy, iz, W, H, datasetId = null) {
        if (!this._rows.length) return;
        if (datasetId && datasetId !== this._tableId) return;
        const rowIdx = this._rowById?.[iz * W * H + iy * W + ix] ?? -1;
        if (rowIdx < 0) return;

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

    /**
     * A layer's values changed (new tiles drawn, another volume window): the
     * table re-reads them when it shows that layer, keeping its sort.
     * @param {string} datasetId
     */
    dataChanged(datasetId) {
        if (!this.visible || datasetId !== _targetDatasetId(this.APP.projectManager)) return;
        clearTimeout(this._dataTimer);
        this._dataTimer = setTimeout(() => {
            if (this.visible) this._refresh(true);
        }, 300);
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
