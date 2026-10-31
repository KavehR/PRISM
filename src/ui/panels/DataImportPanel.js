/**
 * DataImportPanel.js — Folder-based data import with format discovery.
 *
 * Scans a user-selected folder with every registered importer
 * (typeRegistry.registerImporter: core types and modules), presents the
 * candidates with checkboxes, and hands the selected, loaded datasets to the
 * host (onImport).
 *
 * @license MIT
 */

import { createLogger } from '../../utils/Logger.js';
import { typeRegistry } from '../../types/TypeRegistry.js';
import { PrismDialog } from '../components/PrismDialog.js';
import { ColumnBindingDialog } from '../components/ColumnBindingDialog.js';
import { detectTrackingColumnsFromHeaders } from '../../data/import/csvColumnDetect.js';
import { listTrackProfiles } from '../../data/import/trackProfiles.js';

const log = createLogger('DataImportPanel');

/** A button at the end of a row (Columns & profile…, Subset…) */
const ROW_BUTTON =
    'padding:3px 8px;background:rgba(79,195,247,0.15);border:1px solid #4fc3f7;' +
    'border-radius:3px;color:#4fc3f7;cursor:pointer;font-size:11px;white-space:nowrap;flex-shrink:0;';

/** What each toolbar button opens: a line under it, and its tooltip */
const OPENS = {
    folder: {
        line: 'Zarr stores (.zarr folders), shapefiles, whole folders',
        tip:
            'A folder: every dataset in it is listed. A Zarr store is a folder: pick the .zarr folder itself, ' +
            'or one holding several. Shapefiles with their .dbf and .prj, GeoPackage, IHO files; ' +
            'NetCDF, GeoTIFF, CSV and Excel files too.',
    },
    file: {
        line: 'CSV, Excel, NetCDF, GeoTIFF, zipped Zarr (.zip)',
        tip:
            'One file: CSV, Excel, NetCDF, GeoTIFF, a PRISM volume (.bin), or a Zarr store zipped (.zip), ' +
            'read in place without unzipping it.',
    },
};

/** The data viewport's area (Subset… "Use the view"); null without one */
function viewArea() {
    const r = window.APP?.viewportManager?.getEffectiveLatLonRange?.();
    if (!r || ![r.lonMin, r.lonMax, r.latMin, r.latMax].every(Number.isFinite)) return null;
    return { west: r.lonMin, east: r.lonMax, south: r.latMin, north: r.latMax };
}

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
        this._scanSeq = 0; // the latest folder / file scan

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

        // What each button opens, under it
        browseBtn.title = OPENS.folder.tip;
        fileBtn.title = OPENS.file.tip;
        const opensRow = document.createElement('div');
        opensRow.className = 'data-import-opens';
        opensRow.style.cssText = 'display:flex;gap:8px;margin-top:4px;color:#888;font-size:11px;text-align:center;';
        for (const text of [OPENS.folder.line, OPENS.file.line]) {
            const line = document.createElement('div');
            line.style.flex = '1';
            line.textContent = text;
            opensRow.appendChild(line);
        }
        toolbar.appendChild(opensRow);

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

        // Single-file picker (Select File... button): CSV, XLSX, NetCDF, GeoTIFF, PRISM volumes, zipped Zarr stores
        this.singleFileInput = document.createElement('input');
        this.singleFileInput.type = 'file';
        this.singleFileInput.accept =
            '.csv,.xlsx,.xls,.nc,.nc3,.nc4,.netcdf,.cdf,.grd,.tif,.tiff,.gtif,.gtiff,.bin,.json,.zip';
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
            let dirHandle;
            try {
                dirHandle = await window.showDirectoryPicker({ mode: 'read' });
            } catch (err) {
                // Dismissed: the list stays as it was
                if (err.name !== 'AbortError') this._listError('Folder selection failed', err);
                return;
            }
            // A later pick supersedes this one; the list says it is reading
            const scan = ++this._scanSeq;
            this._listMessage(`Reading ${dirHandle.name}…`);
            try {
                const fileMap = new Map();
                // Paths start inside the folder: its name for a store picked itself (zarrStores)
                fileMap.folder = dirHandle.name;
                await this._readDirHandle(dirHandle, '', fileMap);
                if (scan === this._scanSeq) this._scanFiles(fileMap, scan);
            } catch (err) {
                if (scan === this._scanSeq) this._listError(`Could not read ${dirHandle.name}`, err);
            }
        } else {
            // Firefox fallback — only used when modern API is unavailable;
            // reset so picking the same folder again fires 'change'
            this.fileInput.value = '';
            this.fileInput.click();
        }
    }

    /**
     * Pick a single file (CSV, XLSX, NetCDF, GeoTIFF, a PRISM volume, a zipped Zarr store) and route
     * through the same scanner pipeline as a folder. Used by the "Select File..." toolbar button.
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

    /**
     * List the datasets the files hold.
     * @param {Map<string, File>} fileMap
     * @param {number} [scan] - This scan's number: a later one supersedes it
     * @returns {Promise<void>} Settles once the importers have read the files and the list is drawn
     */
    _scanFiles(fileMap, scan = ++this._scanSeq) {
        // Every registered importer scans the files (in importer order)
        this.candidates = [];
        const importers = typeRegistry.importers().sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
        for (const importer of importers) {
            try {
                const found = importer.scan(fileMap);
                for (const c of found) c.importer = importer.id;
                this.candidates.push(...found);
            } catch (err) {
                log.warn(`Scanner ${importer.id} failed:`, err);
            }
        }

        // Async: importers read the files to refine their candidates
        const candidates = this.candidates;
        if (candidates.length) this._listMessage(`Reading ${candidates.length} datasets…`);
        const reading = this._validateCandidates(candidates)
            .then(() => {
                if (scan === this._scanSeq) this._renderCandidates();
            })
            .catch((err) => {
                if (scan === this._scanSeq) this._listError('Could not read these files', err);
            });

        log.info(`Scanned ${fileMap.size} files, found ${this.candidates.length} candidates`);
        return reading;
    }

    async _validateCandidates(candidates = this.candidates) {
        // Two-phase so siblings (one per extra sheet / layer) can join the
        // list without invalidating the primary pass's iterator.
        const appendAfter = [];
        const ctx = { appendAfter, xlsx: () => this._ensureXLSX() };
        for (const c of candidates) {
            const importer = typeRegistry.importer(c.importer);
            if (!importer?.sniff) continue;
            const before = appendAfter.length;
            await importer.sniff(c, ctx);
            for (let i = before; i < appendAfter.length; i++) appendAfter[i].importer = importer.id;
        }

        // A file its importer found not to be its format leaves the list (candidate.drop)
        for (let i = candidates.length - 1; i >= 0; i--) if (candidates[i].drop) candidates.splice(i, 1);

        if (appendAfter.length > 0) {
            candidates.push(...appendAfter);
        }
    }

    /** A line in the list in place of the candidates (nothing to import meanwhile). */
    _listMessage(text, color = '#888') {
        this.listEl.innerHTML = '';
        const line = document.createElement('div');
        line.style.cssText = `padding:15px;color:${color};text-align:center;`;
        line.textContent = text;
        this.listEl.appendChild(line);
        this.importBtn.disabled = true;
    }

    _listError(what, err) {
        log.warn(`${what}:`, err);
        this._listMessage(`${what}: ${err?.message || err}`, '#ef5350');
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

                // Columns & import profile of a tracks table (ColumnBindingDialog):
                // required for one the detector could not classify, open to a recognised one
                if (c.needsBinding || isTrackingBind) {
                    const bindBtn = document.createElement('button');
                    bindBtn.textContent = '🔧 Columns & profile…'; // 🔧
                    bindBtn.style.cssText = ROW_BUTTON;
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

                // A GeoTIFF picture drapes on the reference terrain (ticked while there is one), else
                // lies on its own plane at sea level (Kaveh, GeoTIFF step 6 [4/8])
                const terrain =
                    c.format === 'geotiff' &&
                    c._geotiff?.row.kind === 'picture' &&
                    window.APP?.layers?.terrain?.layer();
                if (terrain) {
                    const drapeWrap = document.createElement('label');
                    drapeWrap.title = `Drape on terrain (${terrain.dataset.name}); unticked: its own plane at sea level`;
                    drapeWrap.style.cssText =
                        'display:flex;align-items:center;gap:3px;color:#cc9;font-size:10px;cursor:pointer;flex-shrink:0;';
                    const drapeCb = document.createElement('input');
                    drapeCb.type = 'checkbox';
                    drapeCb.checked = c.drape !== false;
                    c.drape = drapeCb.checked;
                    drapeCb.addEventListener('change', () => {
                        c.drape = drapeCb.checked;
                    });
                    drapeWrap.appendChild(drapeCb);
                    drapeWrap.appendChild(document.createTextNode('Drape'));
                    row.appendChild(drapeWrap);
                }

                // Area, levels, times and step of a NetCDF or Zarr row (NetcdfSubsetDialog); area,
                // copy and step of a GeoTIFF row (GeotiffSubsetDialog)
                if (
                    ((c.format === 'netcdf' || c.format === 'zarr') && c._netcdf?.row.kind) ||
                    (c.format === 'geotiff' && c._geotiff?.row.kind)
                ) {
                    const subsetBtn = document.createElement('button');
                    subsetBtn.textContent = 'Subset…';
                    subsetBtn.style.cssText = ROW_BUTTON;
                    subsetBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        this._openSubsetDialog(c).then((applied) => {
                            if (!applied) return;
                            info.children[1].textContent = c.description;
                            cb.checked = true;
                            cb.dispatchEvent(new Event('change')); // the group's tick and the Import button follow
                        });
                    });
                    row.appendChild(subsetBtn);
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
            detection: c.columnMap ? { ...detection, columnMap: c.columnMap } : detection,
            profiles: await listTrackProfiles(),
            profile: c.profile,
        });
        if (!result) return false;
        return this._applyBindingResult(c, result);
    }

    /**
     * Promote a bindable candidate to a tracking-ready state using the
     * user's dialog result. Split from _openBindingDialog so tests can
     * drive the state-transition path without spinning up the dialog DOM.
     * @param {Object} c - Candidate to promote (mutated in place)
     * @param {{columnMap: Object, qualityFlagColumns?: string[], qualityFilterEnabled?: boolean, profile?: Object}} result
     * @returns {boolean} true once applied
     * @private
     */
    _applyBindingResult(c, result) {
        const isXlsx = c.format === 'xlsx-bindable' || c.format === 'xlsx-pending' || c.format === 'xlsx-tracking';
        c.format = isXlsx ? 'xlsx-tracking' : 'csv-tracking';
        c.type = isXlsx ? 'XLSX — Tracking (bound)' : 'CSV — Tracking (bound)';
        // Read by the picked import profile (neutral by default)
        if (result.profile) c.profile = result.profile;
        c.icon = c.profile?.words?.icon || c.icon;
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
        if (c.columnMap.dataset) bits.push(`group→${c.columnMap.dataset}`);
        if (c.profile) bits.push(`profile ${c.profile.label}`);
        c.description = `Bound: ${bits.join(' · ')}`;
        return true;
    }

    /**
     * Open Subset… for a NetCDF row (the area, levels, times and step it
     * reads) or a GeoTIFF row (its area, the file's copy and the step).
     * Resolves to `true` once applied, `false` on cancel.
     * @private
     */
    async _openSubsetDialog(c) {
        let choice;
        if (c.format === 'geotiff') {
            const { GeotiffSubsetDialog } = await import('../components/GeotiffSubsetDialog.js');
            choice = await GeotiffSubsetDialog.show({
                fileName: c.files.tif.name,
                row: c._geotiff.row,
                view: viewArea,
            });
        } else {
            const { NetcdfSubsetDialog } = await import('../components/NetcdfSubsetDialog.js');
            const fileName = c.format === 'zarr' ? c._store : c.files.nc.name;
            choice = await NetcdfSubsetDialog.show({ fileName, row: c._netcdf.row, view: viewArea });
        }
        if (!choice) return false;
        return this._applySubsetResult(c, choice);
    }

    /**
     * Read a NetCDF or GeoTIFF row as a Subset… choice: its plan and
     * description rewritten, the row ticked. Split from _openSubsetDialog so
     * tests can drive it without the dialog.
     * @param {Object} c - A NetCDF or GeoTIFF row's candidate (mutated in place)
     * @param {Object} choice - The dialog's (netcdfImport.js subsetRow, geotiffImport.js subsetGeotiff)
     * @returns {Promise<boolean>} true once applied
     * @private
     */
    async _applySubsetResult(c, choice) {
        if (c.format === 'geotiff') {
            const { subsetGeotiff } = await import('../../data/import/geotiffImport.js');
            c._geotiff.row = subsetGeotiff(c._geotiff.row, choice);
            c.description = c._geotiff.row.description;
        } else {
            const { subsetRow } = await import('../../data/import/netcdfImport.js');
            c._netcdf.row = subsetRow(c._netcdf.row, choice);
            c.description = c._netcdf.row.description;
        }
        c.checked = true;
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
        // Each importer loads its candidates; null = not importable as it stands.
        const ctx = { xlsx: () => this._ensureXLSX() };
        for (const c of selected) {
            try {
                const result = await typeRegistry.importer(c.importer)?.load?.(c, ctx);
                if (!result) {
                    // Never skip a ticked candidate silently.
                    throw new Error(
                        c.needsBinding
                            ? 'columns not bound yet (use "Bind columns…" first)'
                            : `no importer for format "${c.format}" yet`
                    );
                }
                results.push(result);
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
            await this.onImport(combineResults(results));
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

/** Results as their importers combine them (registration `combine`); the others unchanged. */
function combineResults(results) {
    const out = results.filter((r) => !typeRegistry.importer(r.candidate?.importer)?.combine);
    for (const importer of typeRegistry.importers()) {
        if (!importer.combine) continue;
        const own = results.filter((r) => r.candidate?.importer === importer.id);
        if (own.length) out.push(...importer.combine(own));
    }
    return out;
}

export default DataImportPanel;
