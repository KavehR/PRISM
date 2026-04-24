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
import { loadS111 } from '../../data/loaders/S111Loader.js';
import { PrismDialog } from '../components/PrismDialog.js';
import { detectTrackingColumns, DEFAULT_TRACKING_COLUMN_MAP } from '../../data/import/csvColumnDetect.js';

const log = createLogger('DataImportPanel');

// Bytes to read from the head of a CSV for header sniffing. Enough to
// cover a header line and 1-2 data rows even with wide schemas.
const CSV_SNIFF_BYTES = 4096;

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
     * XLS / XLSX — V2 only (needs SheetJS). Surface as disabled candidates
     * so the user sees the file was recognized but isn't yet importable.
     */
    xlsx: (fileMap) => {
        const candidates = [];
        for (const [path, file] of fileMap) {
            if (!/\.xlsx?$/i.test(path)) continue;
            candidates.push({
                id: 'xlsx:' + path,
                name: file.name,
                type: 'XLS/XLSX — V2',
                description: `${(file.size / 1024).toFixed(0)} KB — spreadsheet import lands in V2 (SheetJS)`,
                icon: '\u{1F4D1}', // 📑
                files: { xlsx: file },
                checked: false,
                format: 'xlsx',
                disabled: true,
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
        for (const c of this.candidates) {
            if (c.format === 'csv-pending') {
                await this._sniffCsvCandidate(c);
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

            if (detection.kind === 'tracking') {
                c.format = 'csv-tracking';
                c.type = 'CSV — Tracking';
                c.icon = '\u{1F426}'; // 🐦
                c.columnMap = detection.columnMap;
                c.checked = true;
                const sizeKB = (file.size / 1024).toFixed(0);
                const cols = detection.headers.length;
                c.description = `${sizeKB} KB, ${cols} columns, delimiter "${detection.delimiter}"`;
            } else {
                c.format = 'csv-other';
                c.type = 'CSV — manual binding (V2)';
                c.disabled = true;
                c.checked = false;
                c.description = detection.reason
                    ? `${detection.reason} — manual column binding lands in V2`
                    : 'No lat/lon/time detected — manual column binding lands in V2';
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

                // CSV column-mapping preview: shows the user which columns
                // were detected as lat/lon/time/device before they import.
                // Header line is truncated to keep the row compact.
                if (c.format === 'csv-tracking' && c.columnMap) {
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
                    });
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
