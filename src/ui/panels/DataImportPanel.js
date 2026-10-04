/**
 * DataImportPanel.js — Folder-based data import with format discovery.
 *
 * Scans a user-selected folder for recognized geospatial file formats,
 * presents candidates with checkboxes, and imports selected datasets
 * into the PRISM scene.
 *
 * Supported formats (extensible via SCANNERS):
 *   - S-102 Bathymetric Surface (.json + .bin pair from s102_convert.py)
 *   - HDF5 (.h5, .H5) — S-100 family raw files
 *   - NetCDF (.nc, .grd)
 *   - NRRD (.nrrd)
 *   - GeoTIFF (.tif, .tiff)
 *   - CSV trajectories (tracking binding)
 *
 * @license MIT
 */

import { createLogger } from '../../utils/Logger.js';
import { loadS102 } from '../../data/loaders/S102Loader.js';
import { loadS104 } from '../../data/loaders/S104Loader.js';
import { loadS111 } from '../../data/loaders/S111Loader.js';
import { listGpkgLayers } from '../../data/loaders/GeoPackageLoader.js';
import { PrismDialog } from '../components/PrismDialog.js';
import { ColumnBindingDialog } from '../components/ColumnBindingDialog.js';
import {
    detectTrackingColumns,
    detectTrackingColumnsFromHeaders,
    DEFAULT_TRACKING_COLUMN_MAP,
} from '../../data/import/csvColumnDetect.js';

const log = createLogger('DataImportPanel');

// Bytes to read from the head of a CSV for header sniffing. Enough to
// cover a header line and 1-2 data rows even with wide schemas.
const CSV_SNIFF_BYTES = 4096;

// XLSX files above this threshold get a warning log before being parsed —
// SheetJS fully reads into memory, so very large workbooks can OOM the tab.
const XLSX_SIZE_WARN_BYTES = 20 * 1024 * 1024;

// How many rows to pull into the preview table shown in the binding dialog.
const PREVIEW_ROWS = 5;

/**
 * Format scanners: each returns an array of candidate objects from a FileList.
 * A candidate: { id, name, type, description, files: {}, checked: true }
 */
const SCANNERS = {
    /**
     * PRISM intermediate format: .json (with format field) + paired .bin
     * Detects S-102, S-111, S-104 converted datasets.
     */
    prism: (fileMap) => {
        const FORMAT_INFO = {
            s102: { type: 'S-102 Bathymetry', icon: '\u{1F30A}' }, // 🌊
            s111: { type: 'S-111 Surface Current', icon: '\u{1F300}' }, // 🌀
            s104: { type: 'S-104 Water Level', icon: '\u{1F30A}' }, // 🌊
        };
        const candidates = [];
        for (const [path, file] of fileMap) {
            if (!path.endsWith('.json')) continue;
            const binPath = path.replace('.json', '.bin');
            const binFile = fileMap.get(binPath);
            if (!binFile) continue;
            // Format will be validated async; use filename hint for initial type
            const name = file.name.replace('.json', '');
            let hintFormat = 's102';
            if (name.startsWith('s111')) hintFormat = 's111';
            else if (name.startsWith('s104')) hintFormat = 's104';
            const info = FORMAT_INFO[hintFormat] || { type: 'Unknown', icon: '\u{1F4C4}' };
            candidates.push({
                id: hintFormat + ':' + path,
                name,
                type: info.type,
                description: `${file.name} + .bin`,
                icon: info.icon,
                files: { json: file, bin: binFile },
                checked: hintFormat === 's102', // S-102 auto-checked, others unchecked
                format: hintFormat,
            });
        }
        return candidates;
    },

    /**
     * Raw HDF5 files (S-100 family: S-102, S-104, S-111)
     */
    hdf5: (fileMap) => {
        const candidates = [];
        for (const [path, file] of fileMap) {
            if (!/\.h5$/i.test(path)) continue;
            let type = 'HDF5 Data';
            const name = file.name;
            if (/^102/.test(name)) type = 'S-102 Bathymetry (HDF5)';
            else if (/^104/.test(name)) type = 'S-104 Water Level (HDF5)';
            else if (/^111/.test(name)) type = 'S-111 Surface Current (HDF5)';
            candidates.push({
                id: 'hdf5:' + path,
                name,
                type,
                description: `${(file.size / 1024).toFixed(0)} KB \u2014 requires conversion (use tools/s102_convert.py)`,
                icon: '\u{1F4CA}', // 📊
                files: { h5: file },
                checked: false,
                format: 'hdf5',
                disabled: true, // not yet importable — needs h5wasm or server-side conversion
            });
        }
        return candidates;
    },

    /**
     * NetCDF (.nc, .grd)
     */
    netcdf: (fileMap) => {
        const candidates = [];
        for (const [path, file] of fileMap) {
            if (!/\.(nc|grd)$/i.test(path)) continue;
            candidates.push({
                id: 'nc:' + path,
                name: file.name,
                type: 'NetCDF',
                description: `${(file.size / 1024).toFixed(0)} KB`,
                icon: '\u{1F310}', // 🌐
                files: { nc: file },
                checked: false,
                format: 'netcdf',
                disabled: true,
            });
        }
        return candidates;
    },

    /**
     * CSV — tracking trajectory binding (V1).
     * Stub candidates only; _validateCandidates() reads the header + first
     * row and runs detectTrackingColumns() to classify each file.
     */
    csv: (fileMap) => {
        const candidates = [];
        for (const [path, file] of fileMap) {
            if (!/\.csv$/i.test(path)) continue;
            candidates.push({
                id: 'csv:' + path,
                name: file.name,
                type: 'CSV — sniffing…',
                description: `${(file.size / 1024).toFixed(0)} KB`,
                icon: '\u{1F4C4}', // 📄
                files: { csv: file },
                checked: false,
                format: 'csv-pending',
            });
        }
        return candidates;
    },

    /**
     * ESRI Shapefile (.shp + .dbf + .prj) — vector geoscience data.
     * Groups companion files (.dbf, .prj, .shx) with the main .shp.
     */
    shapefile: (fileMap) => {
        const candidates = [];
        for (const [path, file] of fileMap) {
            if (!/\.shp$/i.test(path)) continue;
            const basePath = path.replace(/\.shp$/i, '');
            const baseName = file.name.replace(/\.shp$/i, '');
            const dbf = fileMap.get(basePath + '.dbf') || fileMap.get(basePath + '.DBF');
            const prj = fileMap.get(basePath + '.prj') || fileMap.get(basePath + '.PRJ');
            candidates.push({
                id: 'shp:' + path,
                name: baseName,
                type: 'Shapefile' + (prj ? '' : ' (no .prj)'),
                description: `${(file.size / 1024).toFixed(0)} KB` + (dbf ? ' + .dbf' : '') + (prj ? ' + .prj' : ''),
                icon: '\u{1F5FA}', // world map emoji
                files: { shp: file, dbf: dbf || null, prj: prj || null },
                checked: true,
                format: 'shapefile',
            });
        }
        return candidates;
    },

    /**
     * OGC GeoPackage (.gpkg) — SQLite-based vector/raster container.
     * Emits one `gpkg-pending` stub per file; the validation pass reads
     * layers via listGpkgLayers() and fans out one candidate per layer.
     */
    geopackage: (fileMap) => {
        const candidates = [];
        for (const [path, file] of fileMap) {
            if (!/\.gpkg$/i.test(path)) continue;
            candidates.push({
                id: 'gpkg:' + path,
                name: file.name,
                type: 'GeoPackage — scanning\u2026',
                description: `${(file.size / (1024 * 1024)).toFixed(1)} MB`,
                icon: '\u{1F4E6}', // package emoji
                files: { gpkg: file },
                checked: false,
                format: 'gpkg-pending',
            });
        }
        return candidates;
    },

    /**
     * XLS / XLSX — V2: real scanner. Emits one `xlsx-pending` stub per
     * file; the validation pass reads the workbook via SheetJS and fans
     * each sheet out into its own candidate (id: `xlsx:file.xlsx#SheetName`).
     */
    xlsx: (fileMap) => {
        const candidates = [];
        for (const [path, file] of fileMap) {
            if (!/\.xlsx?$/i.test(path)) continue;
            candidates.push({
                id: 'xlsx:' + path,
                name: file.name,
                type: 'XLSX — sniffing…',
                description: `${(file.size / 1024).toFixed(0)} KB`,
                icon: '\u{1F4D1}', // 📑
                files: { xlsx: file },
                checked: false,
                format: 'xlsx-pending',
            });
        }
        return candidates;
    },
};

export class DataImportPanel {
    /**
     * @param {HTMLElement} container - Parent element to append panel to
     * @param {Object} [options]
     * @param {Function} [options.onImport] - Callback with imported datasets
     */
    constructor(container, options = {}) {
        this.container = container;
        this.onImport = options.onImport || null;
        this.visible = false;
        this.candidates = [];

        this._createPanel();
        this._createFileInput();

        // Dockable panel interface
        this.panelId = 'data-import-panel';
        this.panelElement = this.panel;
        // headerElement set in _createPanel
        this.dockWidth = 420;
        this.dockHeight = 400;
        this.minWidth = 320;
        this.minHeight = 200;

        log.info('DataImportPanel created');
    }

    _createPanel() {
        this.panel = document.createElement('div');
        this.panel.className = 'data-import-panel';
        this.panel.id = 'data-import-panel';
        this.panel.style.cssText = `
            position: fixed;
            top: 80px;
            left: 50%;
            transform: translateX(-50%);
            width: 500px;
            max-height: 70vh;
            background: rgba(20, 20, 35, 0.95);
            border: 1px solid #333355;
            border-radius: 4px;
            display: none;
            flex-direction: column;
            z-index: 1001;
            box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4);
            backdrop-filter: blur(10px);
            font-family: 'Play', sans-serif;
            font-size: 13px;
        `;

        // Header
        const header = document.createElement('div');
        header.style.cssText = `
            display: flex;
            align-items: center;
            padding: 12px 15px;
            background: rgba(30, 30, 50, 0.8);
            border-bottom: 1px solid #333355;
            font-size: 14px;
            color: #4fc3f7;
            cursor: move;
            user-select: none;
            flex-shrink: 0;
        `;
        header.innerHTML = '<span style="flex:1">Import Data</span>';

        const closeBtn = document.createElement('button');
        closeBtn.className = 'outliner-close-btn';
        closeBtn.innerHTML = '&times;';
        closeBtn.title = 'Close';
        closeBtn.style.cssText =
            'background:none;border:none;color:#888;cursor:pointer;font-size:16px;padding:0 4px;line-height:1;';
        closeBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.hide();
        });
        header.appendChild(closeBtn);
        this.panel.appendChild(header);
        this.headerElement = header;
        this._closeBtn = closeBtn;

        // Toolbar: folder select button
        const toolbar = document.createElement('div');
        toolbar.style.cssText = 'padding: 10px 15px; border-bottom: 1px solid #252540; flex-shrink: 0;';

        const browseBtn = document.createElement('button');
        browseBtn.textContent = '\uD83D\uDCC2 Select Folder...'; // 📂
        browseBtn.style.cssText = `
            padding: 8px 16px;
            background: rgba(79, 195, 247, 0.15);
            border: 1px solid #4fc3f7;
            border-radius: 4px;
            color: #4fc3f7;
            cursor: pointer;
            font-size: 13px;
            flex: 1;
        `;
        browseBtn.addEventListener('click', () => this._browseFolder());

        const fileBtn = document.createElement('button');
        fileBtn.textContent = '📄 Select File...'; // 📄
        fileBtn.style.cssText = browseBtn.style.cssText;
        fileBtn.addEventListener('click', () => this._browseFile());

        const btnRow = document.createElement('div');
        btnRow.style.cssText = 'display:flex;gap:8px;';
        btnRow.appendChild(browseBtn);
        btnRow.appendChild(fileBtn);
        toolbar.appendChild(btnRow);

        const notice = document.createElement('div');
        notice.style.cssText = 'margin-top:8px;color:#666;font-size:11px;text-align:center;';
        notice.textContent = '\uD83D\uDD12 Your data stays on your computer \u2014 nothing is uploaded to any server.';
        toolbar.appendChild(notice);

        this.panel.appendChild(toolbar);

        // Candidates list (scrollable)
        this.listEl = document.createElement('div');
        this.listEl.style.cssText = `
            flex: 1;
            overflow-y: auto;
            padding: 8px 0;
            min-height: 60px;
        `;
        this.listEl.innerHTML = '<div style="padding:15px;color:#666;text-align:center;">No folder selected</div>';
        this.panel.appendChild(this.listEl);

        // Import button
        const footer = document.createElement('div');
        footer.style.cssText = `
            padding: 10px 15px;
            border-top: 1px solid #252540;
            display: flex;
            justify-content: flex-end;
            flex-shrink: 0;
        `;

        this.importBtn = document.createElement('button');
        this.importBtn.textContent = 'Import Selected';
        this.importBtn.disabled = true;
        this.importBtn.style.cssText = `
            padding: 8px 20px;
            background: #4CAF50;
            border: none;
            border-radius: 4px;
            color: white;
            cursor: pointer;
            font-size: 13px;
        `;
        this.importBtn.addEventListener('click', () => this._importSelected());
        footer.appendChild(this.importBtn);
        this.panel.appendChild(footer);

        this.container.appendChild(this.panel);
    }

    _createFileInput() {
        // Fallback input for browsers without showDirectoryPicker
        this.fileInput = document.createElement('input');
        this.fileInput.type = 'file';
        this.fileInput.webkitdirectory = true;
        this.fileInput.style.display = 'none';
        this.fileInput.addEventListener('change', (e) => {
            const files = Array.from(e.target.files);
            if (!files.length) return;
            const fileMap = new Map();
            for (const file of files) {
                fileMap.set(file.webkitRelativePath || file.name, file);
            }
            this._scanFiles(fileMap);
        });
        document.body.appendChild(this.fileInput);

        // Single-file picker (Select File... button) — accepts CSV + XLSX.
        // XLSX lands as a disabled candidate with a V2 note.
        this.singleFileInput = document.createElement('input');
        this.singleFileInput.type = 'file';
        this.singleFileInput.accept = '.csv,.xlsx,.xls';
        this.singleFileInput.style.display = 'none';
        this.singleFileInput.addEventListener('change', (e) => {
            const files = Array.from(e.target.files);
            if (!files.length) return;
            const fileMap = new Map();
            for (const file of files) {
                fileMap.set(file.name, file);
            }
            this._scanFiles(fileMap);
        });
        document.body.appendChild(this.singleFileInput);
    }

    async _browseFolder() {
        if (window.showDirectoryPicker) {
            // Modern API — single dialog, no scary "upload" wording
            try {
                const dirHandle = await window.showDirectoryPicker({ mode: 'read' });
                const fileMap = new Map();
                await this._readDirHandle(dirHandle, '', fileMap);
                this._scanFiles(fileMap);
            } catch (err) {
                if (err.name !== 'AbortError') log.warn('Folder selection failed:', err);
            }
        } else {
            // Firefox fallback — only used when modern API is unavailable
            this.fileInput.click();
        }
    }

    /**
     * Pick a single file (CSV / XLSX) and route through the same scanner
     * pipeline as a folder. Used by the "Select File..." toolbar button.
     */
    _browseFile() {
        // Reset .value so re-selecting the same file fires the change event
        this.singleFileInput.value = '';
        this.singleFileInput.click();
    }

    async _readDirHandle(dirHandle, prefix, fileMap) {
        for await (const [name, handle] of dirHandle.entries()) {
            const path = prefix ? `${prefix}/${name}` : name;
            if (handle.kind === 'file') {
                const file = await handle.getFile();
                fileMap.set(path, file);
            } else if (handle.kind === 'directory') {
                await this._readDirHandle(handle, path, fileMap);
            }
        }
    }

    _scanFiles(fileMap) {
        // Run all scanners
        this.candidates = [];
        for (const [scannerName, scanner] of Object.entries(SCANNERS)) {
            try {
                const found = scanner(fileMap);
                this.candidates.push(...found);
            } catch (err) {
                log.warn(`Scanner ${scannerName} failed:`, err);
            }
        }

        // Async: validate S-102 JSON files (check format field)
        this._validateCandidates().then(() => this._renderCandidates());

        log.info(`Scanned ${fileMap.size} files, found ${this.candidates.length} candidates`);
    }

    async _validateCandidates() {
        // Two-phase so xlsx siblings (one per extra sheet) can join the list
        // without invalidating the primary pass's iterator.
        const appendAfter = [];
        for (const c of this.candidates) {
            if (c.format === 'csv-pending') {
                await this._sniffCsvCandidate(c);
                continue;
            }
            if (c.format === 'xlsx-pending') {
                await this._sniffXlsxCandidate(c, appendAfter);
                continue;
            }
            if (c.format === 'gpkg-pending') {
                await this._sniffGpkgCandidate(c, appendAfter);
                continue;
            }
            if (!c.files.json) continue;
            try {
                const text = await c.files.json.text();
                const meta = JSON.parse(text);
                if (!meta.format) {
                    c.disabled = true;
                    c.type = 'JSON (unknown)';
                    continue;
                }

                c.format = meta.format;
                c._meta = meta;

                if (meta.format === 's102') {
                    c.type = 'S-102 Bathymetry';
                    c.description =
                        `${meta.grid.nLon}x${meta.grid.nLat}, ` +
                        `depth [${meta.depth.min.toFixed(1)}, ${meta.depth.max.toFixed(1)}]m, ` +
                        `${(meta.depth.coverage * 100).toFixed(0)}% coverage`;
                    c.checked = true;
                } else if (meta.format === 's111') {
                    c.type = 'S-111 Surface Current';
                    c.icon = '\u{1F300}';
                    c.description =
                        `${meta.grid.nLon}x${meta.grid.nLat}, ${meta.time.steps} steps, ` +
                        `max ${meta.speed.max.toFixed(1)} m/s`;
                } else if (meta.format === 's104') {
                    c.type = 'S-104 Water Level';
                    c.description =
                        `${meta.grid.nLon}x${meta.grid.nLat}, ${meta.time.steps} steps, ` +
                        `height [${meta.height.min.toFixed(1)}, ${meta.height.max.toFixed(1)}]m`;
                }
            } catch {
                c.checked = false;
                c.disabled = true;
            }
        }

        if (appendAfter.length > 0) {
            this.candidates.push(...appendAfter);
        }
    }

    /**
     * Lazy-load SheetJS. Resolved via the `xlsx` importmap entry so the
     * 930 KB library only enters the bundle graph when the user actually
     * picks an XLSX file. Cached on the panel for the rest of the session.
     * @returns {Promise<*>} SheetJS module namespace (XLSX.read, XLSX.utils, …)
     * @private
     */
    async _ensureXLSX() {
        if (!this._xlsxMod) {
            this._xlsxMod = await import('xlsx');
        }
        return this._xlsxMod;
    }

    /**
     * Sniff an XLSX candidate: parse the workbook, fan out one candidate
     * per sheet. Each sheet runs through detectTrackingColumnsFromHeaders;
     * recognized sheets become `xlsx-tracking`, others land as bindable
     * (manual column picker) unless the header row is missing entirely.
     *
     * The original `xlsx-pending` candidate is mutated to represent the
     * first sheet. Additional sheets are pushed to `appendAfter`.
     * @private
     */
    async _sniffGpkgCandidate(c, appendAfter) {
        try {
            const layers = await listGpkgLayers(c.files.gpkg);
            if (layers.length === 0) {
                c.type = 'GeoPackage (no vector layers)';
                c.disabled = true;
                return;
            }
            // Replace stub with first layer, add rest to appendAfter
            const first = layers[0];
            c.format = 'geopackage';
            c.type = `GeoPackage \u2014 ${first.geomType}`;
            c.name = first.name;
            c.description = `${first.featureCount} features, SRS ${first.srsId}`;
            c.checked = true;
            c._gpkgLayerName = first.name;
            c.id = `gpkg:${c.files.gpkg.name}#${first.name}`;

            for (let i = 1; i < layers.length; i++) {
                const l = layers[i];
                appendAfter.push({
                    id: `gpkg:${c.files.gpkg.name}#${l.name}`,
                    name: l.name,
                    type: `GeoPackage \u2014 ${l.geomType}`,
                    description: `${l.featureCount} features, SRS ${l.srsId}`,
                    icon: '\u{1F4E6}',
                    files: { gpkg: c.files.gpkg },
                    checked: false,
                    format: 'geopackage',
                    _gpkgLayerName: l.name,
                });
            }
            log.info(`GeoPackage "${c.files.gpkg.name}": ${layers.length} layers found`);
        } catch (err) {
            log.warn(`GeoPackage sniff failed for ${c.name}:`, err.message);
            c.type = 'GeoPackage (error)';
            c.disabled = true;
        }
    }

    async _sniffXlsxCandidate(c, appendAfter) {
        try {
            const file = c.files.xlsx;
            if (file.size > XLSX_SIZE_WARN_BYTES) {
                log.warn(
                    `Large XLSX file (${(file.size / 1024 / 1024).toFixed(1)} MB) — ` +
                        `parsing into memory; watch for tab OOM on low-memory machines.`
                );
            }
            const XLSX = await this._ensureXLSX();
            const buf = await file.arrayBuffer();
            const wb = XLSX.read(buf, { type: 'array', cellDates: true });
            const sheetNames = wb.SheetNames || [];
            if (sheetNames.length === 0) {
                c.format = 'xlsx-other';
                c.type = 'XLSX (empty workbook)';
                c.disabled = true;
                c.checked = false;
                c.description = 'No sheets found in workbook';
                return;
            }
            for (let i = 0; i < sheetNames.length; i++) {
                const sheetName = sheetNames[i];
                const sheet = wb.Sheets[sheetName];
                const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', blankrows: false });
                // Target candidate: mutate the first one in-place, create
                // siblings for sheets 2..N.
                const target =
                    i === 0
                        ? c
                        : {
                              id: `${c.id}#${sheetName}`,
                              name: `${c.name} (${sheetName})`,
                              files: { xlsx: file },
                              icon: '\u{1F4D1}',
                              checked: false,
                          };
                target._sheetName = sheetName;
                target._sheetRows = rows; // cached for import — avoids re-parse
                this._applyXlsxSheetDetection(target, rows, sheetName);
                if (i > 0) appendAfter.push(target);
            }
        } catch (err) {
            log.warn(`XLSX sniff failed for ${c.name}:`, err);
            c.format = 'xlsx-other';
            c.type = 'XLSX (unreadable)';
            c.disabled = true;
            c.checked = false;
            c.description = err.message ? `Parse error: ${err.message}` : 'Could not read workbook';
        }
    }

    /**
     * Populate detection fields on a per-sheet candidate. Shared by
     * _sniffXlsxCandidate for both sheet 0 (in-place) and sibling sheets.
     * @private
     */
    _applyXlsxSheetDetection(target, rows, sheetName) {
        if (!rows || rows.length === 0) {
            target.format = 'xlsx-other';
            target.type = `XLSX — ${sheetName} (empty)`;
            target.disabled = true;
            target.checked = false;
            target.description = 'Sheet has no rows';
            return;
        }
        const rawHeaders = rows[0].map((h) => String(h ?? '').trim());
        const headers = rawHeaders.filter((h) => h.length > 0);
        if (headers.length < 2) {
            target.format = 'xlsx-bindable';
            target.needsBinding = true;
            target.type = `XLSX — ${sheetName}`;
            target.disabled = false;
            target.checked = false;
            target.headerPreview = headers;
            target._previewRows = rows.slice(1, 1 + PREVIEW_ROWS);
            target.description = 'No header row detected — click "Bind columns…" to pick manually';
            target._detection = { kind: 'unknown', reason: 'No header row', qualityFlagColumns: [] };
            return;
        }

        const detection = detectTrackingColumnsFromHeaders(headers);
        target._detection = detection;
        target.headerPreview = headers;
        target._previewRows = rows.slice(1, 1 + PREVIEW_ROWS);
        target.qualityFlagColumns = detection.qualityFlagColumns || [];

        const dataRowCount = rows.length - 1;
        if (detection.kind === 'tracking') {
            target.format = 'xlsx-tracking';
            target.type = 'XLSX — Tracking';
            target.icon = '\u{1F426}'; // 🐦
            target.columnMap = detection.columnMap;
            target.qualityFilterEnabled = target.qualityFlagColumns.length > 0;
            target.checked = true;
            target.disabled = false;
            const qfBit = target.qualityFlagColumns.length
                ? `, QF: ${target.qualityFlagColumns.slice(0, 3).join('/')}`
                : '';
            target.description = `${sheetName}: ${dataRowCount} rows, ${headers.length} columns${qfBit}`;
        } else {
            target.format = 'xlsx-bindable';
            target.needsBinding = true;
            target.type = `XLSX — ${sheetName} (bind columns)`;
            target.disabled = false;
            target.checked = false;
            target.description = detection.reason
                ? `${detection.reason} — click "Bind columns…" to pick manually`
                : 'Schema unrecognized — click "Bind columns…" to pick manually';
        }
    }

    /**
     * Sniff a CSV candidate: read the head, run column detection, fill in
     * type / description / columnMap / preview. Tracking-eligible CSVs
     * become enabled candidates with format='csv-tracking'; unrecognized
     * schemas land disabled with a V2 manual-binding note.
     * @private
     */
    async _sniffCsvCandidate(c) {
        try {
            const file = c.files.csv;
            const head = await file.slice(0, CSV_SNIFF_BYTES).text();
            const detection = detectTrackingColumns(head);

            c._detection = detection;
            c.headerPreview = detection.headers || [];
            c.qualityFlagColumns = detection.qualityFlagColumns || [];

            // Grab a preview slice — first 5 data rows after header — for
            // the binding dialog's preview table. Keeps parsing trivial
            // (reuse the same delimiter + splitter the loader uses).
            c._previewRows = this._extractCsvPreview(head, detection);

            if (detection.kind === 'tracking') {
                c.format = 'csv-tracking';
                c.type = 'CSV — Tracking';
                c.icon = '\u{1F426}'; // 🐦
                c.columnMap = detection.columnMap;
                c.checked = true;
                c.qualityFilterEnabled = c.qualityFlagColumns.length > 0;
                const sizeKB = (file.size / 1024).toFixed(0);
                const cols = detection.headers.length;
                const qfBit = c.qualityFlagColumns.length ? `, QF: ${c.qualityFlagColumns.slice(0, 3).join('/')}` : '';
                c.description = `${sizeKB} KB, ${cols} columns, delimiter "${detection.delimiter}"${qfBit}`;
            } else {
                c.format = 'csv-bindable';
                c.needsBinding = true;
                c.type = 'CSV — bind columns';
                c.disabled = false;
                c.checked = false;
                c.description = detection.reason
                    ? `${detection.reason} — click "Bind columns…" to pick manually`
                    : 'Schema unrecognized — click "Bind columns…" to pick manually';
            }
        } catch (err) {
            log.warn(`CSV sniff failed for ${c.name}:`, err);
            c.format = 'csv-other';
            c.type = 'CSV (unreadable)';
            c.disabled = true;
            c.checked = false;
            c.description = 'Could not read CSV header';
        }
    }

    /**
     * Pull the first 5 non-header rows out of the CSV head for the binding
     * dialog's preview table. Uses the same delimiter the detector picked,
     * and the same simple `split` scheme as TrackingDataLoader — good
     * enough for preview, not a full RFC 4180 parser.
     * @private
     */
    _extractCsvPreview(csvHead, detection) {
        if (!detection || !detection.delimiter) return [];
        const lines = csvHead.split(/\r?\n/).filter((l) => l.trim().length > 0);
        return lines
            .slice(1, 1 + PREVIEW_ROWS)
            .map((ln) => ln.split(detection.delimiter).map((v) => v.replace(/^"|"$/g, '').trim()));
    }

    _renderCandidates() {
        this.listEl.innerHTML = '';

        if (this.candidates.length === 0) {
            this.listEl.innerHTML =
                '<div style="padding:15px;color:#666;text-align:center;">No recognized datasets found</div>';
            this.importBtn.disabled = true;
            return;
        }

        // Group by type
        const groups = {};
        for (const c of this.candidates) {
            if (!groups[c.type]) groups[c.type] = [];
            groups[c.type].push(c);
        }

        for (const [type, items] of Object.entries(groups)) {
            const allDisabled = items.every((c) => c.disabled);
            const childCheckboxes = []; // track child CBs for group toggle

            // Group header (collapsible + group checkbox)
            const groupHeader = document.createElement('div');
            groupHeader.style.cssText =
                'display:flex;align-items:center;padding:8px 15px;color:#4fc3f7;font-size:12px;' +
                'background:rgba(30,30,50,0.5);cursor:pointer;user-select:none;border-bottom:1px solid #252540;';

            const arrow = document.createElement('span');
            arrow.textContent = '\u25B6';
            arrow.style.cssText = 'font-size:10px;margin-right:8px;transition:transform 0.2s;color:#666;';
            groupHeader.appendChild(arrow);

            // Group checkbox — selects/deselects all children
            const groupCb = document.createElement('input');
            groupCb.type = 'checkbox';
            groupCb.checked = items.some((c) => c.checked);
            groupCb.disabled = allDisabled;
            groupCb.style.marginRight = '8px';
            groupHeader.appendChild(groupCb);

            const label = document.createElement('span');
            label.style.flex = '1';
            label.textContent = `${type} (${items.length})`;
            if (allDisabled) label.style.opacity = '0.5';
            groupHeader.appendChild(label);

            this.listEl.appendChild(groupHeader);

            // Items container (collapsed by default)
            const itemsDiv = document.createElement('div');
            itemsDiv.style.cssText = 'max-height:0;overflow:hidden;transition:max-height 0.3s ease;';

            for (const c of items) {
                const row = document.createElement('div');
                row.style.cssText =
                    'display:flex;align-items:center;padding:6px 15px 6px 30px;' +
                    'border-bottom:1px solid rgba(50,50,70,0.3);gap:8px;';
                if (c.disabled) row.style.opacity = '0.5';

                const cb = document.createElement('input');
                cb.type = 'checkbox';
                cb.checked = c.checked;
                cb.disabled = c.disabled || false;
                cb.addEventListener('change', () => {
                    c.checked = cb.checked;
                    // Sync group checkbox (indeterminate if partial)
                    const checked = items.filter((x) => x.checked && !x.disabled);
                    const enabled = items.filter((x) => !x.disabled);
                    groupCb.checked = checked.length > 0;
                    groupCb.indeterminate = checked.length > 0 && checked.length < enabled.length;
                    this._updateImportBtn();
                });
                childCheckboxes.push({ cb, candidate: c });
                row.appendChild(cb);

                const icon = document.createElement('span');
                icon.textContent = c.icon || '\uD83D\uDCC4';
                icon.style.fontSize = '14px';
                row.appendChild(icon);

                const info = document.createElement('div');
                info.style.cssText = 'flex:1;min-width:0;';
                let infoHtml =
                    `<div style="color:#e0e0e0;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${c.name}</div>` +
                    `<div style="color:#888;font-size:10px;">${c.description}</div>`;

                // Tracking binding preview (CSV + XLSX share the same shape):
                // show the detected lat/lon/time/device mapping in-line so
                // the user sees what will be imported before clicking.
                const isTrackingBind = (c.format === 'csv-tracking' || c.format === 'xlsx-tracking') && c.columnMap;
                if (isTrackingBind) {
                    const headerLine = (c.headerPreview || []).slice(0, 10).join(', ');
                    const headerStr = c.headerPreview && c.headerPreview.length > 10 ? `${headerLine}, …` : headerLine;
                    const mapBits = [];
                    if (c.columnMap.latitude) mapBits.push(`lat→${c.columnMap.latitude}`);
                    if (c.columnMap.longitude) mapBits.push(`lon→${c.columnMap.longitude}`);
                    if (c.columnMap.datetime) mapBits.push(`time→${c.columnMap.datetime}`);
                    if (c.columnMap.deviceId) mapBits.push(`track→${c.columnMap.deviceId}`);
                    infoHtml +=
                        `<div style="color:#666;font-size:10px;margin-top:2px;` +
                        `white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${headerStr}">` +
                        `headers: ${headerStr}</div>` +
                        `<div style="color:#7fc97f;font-size:10px;">${mapBits.join(' · ')}</div>`;
                }
                info.innerHTML = infoHtml;
                row.appendChild(info);

                // V2: per-candidate QF filter toggle when QF columns exist.
                // Defaults to enabled for tracking candidates; wired through
                // to importOptions.qualityFilterEnabled at import time.
                if (isTrackingBind && c.qualityFlagColumns && c.qualityFlagColumns.length > 0) {
                    const qfWrap = document.createElement('label');
                    qfWrap.title = `Drop rows whose QF cells are non-good.\nColumns: ${c.qualityFlagColumns.join(', ')}`;
                    qfWrap.style.cssText =
                        'display:flex;align-items:center;gap:3px;color:#cc9;font-size:10px;cursor:pointer;flex-shrink:0;';
                    const qfCb = document.createElement('input');
                    qfCb.type = 'checkbox';
                    qfCb.checked = c.qualityFilterEnabled !== false;
                    qfCb.addEventListener('change', () => {
                        c.qualityFilterEnabled = qfCb.checked;
                    });
                    qfWrap.appendChild(qfCb);
                    qfWrap.appendChild(document.createTextNode('QF'));
                    row.appendChild(qfWrap);
                }

                // V2: "Bind columns…" button for candidates the detector
                // couldn't fully classify. Opens ColumnBindingDialog.
                if (c.needsBinding) {
                    const bindBtn = document.createElement('button');
                    bindBtn.textContent = '🔧 Bind columns…'; // 🔧
                    bindBtn.style.cssText =
                        'padding:3px 8px;background:rgba(79,195,247,0.15);border:1px solid #4fc3f7;' +
                        'border-radius:3px;color:#4fc3f7;cursor:pointer;font-size:11px;white-space:nowrap;flex-shrink:0;';
                    bindBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        this._openBindingDialog(c).then((applied) => {
                            if (applied) {
                                // Re-sync the group checkbox so the group header
                                // reflects the newly-checkable row.
                                cb.checked = c.checked;
                                cb.disabled = !!c.disabled;
                                this._renderCandidates();
                            }
                        });
                    });
                    row.appendChild(bindBtn);
                }

                itemsDiv.appendChild(row);
            }

            this.listEl.appendChild(itemsDiv);

            // Group checkbox toggles all children
            groupCb.addEventListener('change', (e) => {
                e.stopPropagation(); // don't toggle collapse
                const checked = groupCb.checked;
                groupCb.indeterminate = false;
                for (const { cb, candidate } of childCheckboxes) {
                    if (!candidate.disabled) {
                        cb.checked = checked;
                        candidate.checked = checked;
                    }
                }
                this._updateImportBtn();
            });
            // Prevent checkbox click from toggling collapse
            groupCb.addEventListener('click', (e) => e.stopPropagation());

            // Toggle expand/collapse (click anywhere on header except checkbox)
            groupHeader.addEventListener('click', (e) => {
                if (e.target === groupCb) return;
                const collapsed = itemsDiv.style.maxHeight === '0px' || itemsDiv.style.maxHeight === '0';
                if (collapsed) {
                    itemsDiv.style.maxHeight = 'none';
                    itemsDiv.style.overflow = 'visible';
                    arrow.style.transform = 'rotate(90deg)';
                } else {
                    itemsDiv.style.maxHeight = '0px';
                    itemsDiv.style.overflow = 'hidden';
                    arrow.style.transform = 'rotate(0deg)';
                }
            });
        }

        this._updateImportBtn();
    }

    _updateImportBtn() {
        const selected = this.candidates.filter((c) => c.checked && !c.disabled);
        this.importBtn.disabled = selected.length === 0;
        this.importBtn.textContent = selected.length > 0 ? `Import Selected (${selected.length})` : 'Import Selected';
    }

    /**
     * Read an XLSX sheet on demand. Fallback for the rare case where the
     * sniff pass didn't cache _sheetRows (e.g. a bound candidate that was
     * manually promoted from a format we didn't pre-read). Uses the same
     * SheetJS options as the sniff path.
     * @private
     */
    async _readXlsxSheet(c) {
        const file = c.files.xlsx;
        const XLSX = await this._ensureXLSX();
        const buf = await file.arrayBuffer();
        const wb = XLSX.read(buf, { type: 'array', cellDates: true });
        const sheetName = c._sheetName || wb.SheetNames[0];
        const sheet = wb.Sheets[sheetName];
        return XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', blankrows: false });
    }

    /**
     * Open the Column Binding dialog for a candidate whose schema the
     * detector couldn't auto-recognize. Resolves to `true` if the user
     * confirmed (candidate is promoted to a tracking-ready state) or
     * `false` on cancel.
     *
     * Input surface: `c.headerPreview` (string[]) + `c._previewRows`
     * (string[][]) + `c._detection` (auto-detect pre-fill).
     *
     * @private
     */
    async _openBindingDialog(c) {
        const headers = c.headerPreview || [];
        if (headers.length === 0) {
            log.warn('Cannot open binding dialog — no headers on candidate');
            return false;
        }
        const detection = c._detection || { columnMap: {}, qualityFlagColumns: c.qualityFlagColumns || [] };
        // detection.columnMap may not exist if kind was 'unknown' — fall back
        // to a partial pre-fill by re-running matchers over headers.
        if (!detection.columnMap) {
            detection.columnMap = detectTrackingColumnsFromHeaders(headers).columnMap || {};
        }
        const result = await ColumnBindingDialog.show({
            fileName: c.name,
            headers,
            preview: c._previewRows || [],
            detection,
        });
        if (!result) return false;
        return this._applyBindingResult(c, result);
    }

    /**
     * Promote a bindable candidate to a tracking-ready state using the
     * user's dialog result. Split from _openBindingDialog so tests can
     * drive the state-transition path without spinning up the dialog DOM.
     * @param {Object} c - Candidate to promote (mutated in place)
     * @param {{columnMap: Object, qualityFlagColumns?: string[], qualityFilterEnabled?: boolean}} result
     * @returns {boolean} true once applied
     * @private
     */
    _applyBindingResult(c, result) {
        const isXlsx = c.format === 'xlsx-bindable' || c.format === 'xlsx-pending' || c.format === 'xlsx-tracking';
        c.format = isXlsx ? 'xlsx-tracking' : 'csv-tracking';
        c.type = isXlsx ? 'XLSX — Tracking (bound)' : 'CSV — Tracking (bound)';
        c.icon = '\u{1F426}';
        c.columnMap = result.columnMap;
        c.qualityFlagColumns = result.qualityFlagColumns || [];
        c.qualityFilterEnabled = !!result.qualityFilterEnabled && c.qualityFlagColumns.length > 0;
        c.needsBinding = false;
        c.disabled = false;
        c.checked = true;
        const bits = [];
        if (c.columnMap.latitude) bits.push(`lat→${c.columnMap.latitude}`);
        if (c.columnMap.longitude) bits.push(`lon→${c.columnMap.longitude}`);
        if (c.columnMap.datetime) bits.push(`time→${c.columnMap.datetime}`);
        if (c.columnMap.deviceId) bits.push(`track→${c.columnMap.deviceId}`);
        c.description = `Bound: ${bits.join(' · ')}`;
        return true;
    }

    async _importSelected() {
        const selected = this.candidates.filter((c) => c.checked && !c.disabled);
        if (!selected.length) return;

        this.importBtn.disabled = true;
        this.importBtn.textContent = 'Importing...';
        if (window.APP?.loading) APP.loading.show('Importing datasets...');

        const results = [];
        const errors = [];
        for (const c of selected) {
            try {
                if (c.format === 's102') {
                    const result = await loadS102({ jsonFile: c.files.json, binFile: c.files.bin });
                    results.push({ candidate: c, ...result });
                } else if (c.format === 's104') {
                    const result = await loadS104({ jsonFile: c.files.json, binFile: c.files.bin });
                    results.push({ candidate: c, ...result });
                } else if (c.format === 's111') {
                    const result = await loadS111({ jsonFile: c.files.json, binFile: c.files.bin });
                    results.push({ candidate: c, ...result });
                } else if (c.format === 'csv-tracking') {
                    // CSV-tracking is loaded by the host app (needs APP.trackingRenderer +
                    // projectManager). Pass the file + detected column map through to
                    // onImport, which routes it to TrackingDataLoader.loadFromFile().
                    const columnMap = { ...DEFAULT_TRACKING_COLUMN_MAP, ...c.columnMap };
                    results.push({
                        candidate: c,
                        format: 'csv-tracking',
                        file: c.files.csv,
                        columnMap,
                        qualityFlagColumns: c.qualityFlagColumns || [],
                        qualityFilterEnabled: !!c.qualityFilterEnabled,
                    });
                } else if (c.format === 'shapefile') {
                    results.push({
                        candidate: c,
                        format: 'shapefile',
                        name: c.name,
                        files: c.files,
                    });
                } else if (c.format === 'geopackage') {
                    results.push({
                        candidate: c,
                        format: 'geopackage',
                        name: c._gpkgLayerName || c.name,
                        file: c.files.gpkg,
                        layerName: c._gpkgLayerName || c.name,
                    });
                } else if (c.format === 'xlsx-tracking') {
                    // XLSX-tracking: read the sheet's rows via SheetJS (cached on
                    // c._sheetRows from the sniff pass so we don't re-parse), then
                    // hand rows+headers to the host. Host will call
                    // TrackingRenderer.loadFromRows(rows, headers, columnMap, options).
                    const rowsRaw = c._sheetRows || (await this._readXlsxSheet(c));
                    if (!rowsRaw || rowsRaw.length < 2) {
                        throw new Error(`Sheet "${c._sheetName}" has no data rows`);
                    }
                    const headers = rowsRaw[0].map((h) => String(h ?? '').trim());
                    const dataRows = rowsRaw.slice(1);
                    const columnMap = { ...DEFAULT_TRACKING_COLUMN_MAP, ...c.columnMap };
                    results.push({
                        candidate: c,
                        format: 'xlsx-tracking',
                        rows: dataRows,
                        headers,
                        columnMap,
                        sheetName: c._sheetName,
                        file: c.files.xlsx,
                        qualityFlagColumns: c.qualityFlagColumns || [],
                        qualityFilterEnabled: !!c.qualityFilterEnabled,
                    });
                } else {
                    // Never skip a ticked candidate silently.
                    throw new Error(
                        c.needsBinding
                            ? 'columns not bound yet (use "Bind columns…" first)'
                            : `no importer for format "${c.format}" yet`
                    );
                }
                log.info(`Imported: ${c.name}`);
            } catch (err) {
                log.error(`Failed to import ${c.name}:`, err);
                errors.push({ name: c.name, message: err.message || String(err) });
            }
        }

        if (window.APP?.loading) APP.loading.hide();

        if (errors.length > 0) {
            const summary = errors.map((e) => `\u2022 ${e.name}: ${e.message}`).join('\n');
            PrismDialog.show({
                title: 'Import Error',
                message:
                    errors.length === 1
                        ? `Failed to import "${errors[0].name}": ${errors[0].message}`
                        : `${errors.length} dataset(s) failed to import:\n${summary}`,
                buttons: [{ label: 'OK', value: 'ok', primary: true }],
            });
        }

        this.importBtn.textContent = results.length > 0 ? `Imported ${results.length} dataset(s)` : 'Import failed';
        setTimeout(() => this._updateImportBtn(), 2000);

        if (this.onImport && results.length > 0) {
            // Await so callers (and tests) can rely on post-import state
            await this.onImport(results);
        }
    }

    // ========================================================================
    // VISIBILITY
    // ========================================================================

    show() {
        this.panel.style.display = 'flex';
        this.visible = true;
        if (window.APP && APP.dockManager) APP.dockManager.recalculateLayout();
    }

    hide() {
        this.panel.style.display = 'none';
        this.visible = false;
        if (window.APP && APP.dockManager) APP.dockManager.recalculateLayout();
    }

    toggle() {
        if (this.visible) this.hide();
        else this.show();
        return this.visible;
    }
}

export default DataImportPanel;
