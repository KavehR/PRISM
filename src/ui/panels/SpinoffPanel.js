/**
 * SpinoffPanel.js - Create Spin-off dialog panel
 *
 * Presents all current project datasets, controls, and global settings
 * with checkboxes to include/exclude from a standalone spin-off HTML export.
 *
 * Phase 1: UI enumeration of project state
 * Phase 2: Live editing + scene mirroring
 * Phase 3: HTML generation engine
 *
 * @license MIT
 */

import { projectManager, ProjectEvents } from '../../project/ProjectManager.js';
import { DataSpec } from '../../project/Dataset.js';
import { eventBus } from '../../utils/EventBus.js';
import { createLogger } from '../../utils/Logger.js';

const log = createLogger('SpinoffPanel');

/** Dataset type icon mapping (matches OutlinerPanel) */
const DATASET_ICONS = {
    [DataSpec.VOLUMETRIC_3D]: { char: '\u25A6', color: '#81d4fa', label: 'Volumetric' },
    [DataSpec.DEM_TILED]: { char: '\u2630', color: '#00d4ff', label: 'DEM Tiled' },
    [DataSpec.DEM_3D]: { char: '\u25B2', color: '#a5d6a7', label: 'DEM' },
    [DataSpec.TRACKING_DATA]: { char: '\u2708', color: '#ff9f43', label: 'Tracking' },
    [DataSpec.COASTLINES]: { char: '\u2307', color: '#ffcc80', label: 'Coastlines' },
    [DataSpec.OVERLAY_2D]: { char: '\u25A1', color: '#ce93d8', label: 'Overlay' },
};

/**
 * SpinoffPanel - Create Spin-off configuration dialog
 */
export class SpinoffPanel {
    /**
     * @param {HTMLElement} container - Container to append panel to
     * @param {Object} [options] - Configuration options
     * @param {Object} [options.appRef] - Reference to APP global object
     */
    constructor(container, options = {}) {
        this.container = container;
        this.appRef = options.appRef || window.APP;
        this.visible = false;

        // Dockable panel interface
        this.panelId = 'spinoff-panel';
        this.dockWidth = 420;
        this.dockHeight = 600;
        this.minWidth = 350;
        this.minHeight = 400;

        // State: track checkbox selections
        this._selections = {
            datasets: {}, // datasetId → { included, controls: { controlId → included } }
            global: {
                projection: true,
                clipping: true,
                camera: true,
            },
            about: {
                title: 'CIESM Prism 3D data visualization',
                credits: '',
            },
        };

        this._createPanel();
        this._injectStyles();

        // Expose dockable interface
        this.panelElement = this.panel;

        // Auto-refresh when datasets change
        eventBus.on(ProjectEvents.DATASET_ADDED, () => {
            if (this.visible) this.refresh();
        });
        eventBus.on(ProjectEvents.DATASET_REMOVED, () => {
            if (this.visible) this.refresh();
        });

        log.info('SpinoffPanel created');
    }

    // ========================================================================
    // DOM CREATION
    // ========================================================================

    _createPanel() {
        this.panel = document.createElement('div');
        this.panel.className = 'spinoff-panel';
        this.panel.id = 'spinoff-panel';
        this.panel.style.cssText = `
            position: fixed;
            right: 320px;
            top: 40px;
            width: 420px;
            min-height: 400px;
            max-height: 80vh;
            background: rgba(20, 20, 35, 0.96);
            border: 1px solid #333355;
            border-radius: 4px;
            display: none;
            flex-direction: column;
            z-index: 1001;
            box-shadow: 0 4px 16px rgba(0, 0, 0, 0.5);
            backdrop-filter: blur(10px);
            font-family: 'Play', sans-serif;
            font-size: 12px;
        `;

        // Header
        const header = document.createElement('div');
        header.className = 'spinoff-panel-header';
        header.style.cssText = `
            display: flex;
            justify-content: space-between;
            align-items: center;
            padding: 12px 15px;
            background: rgba(30, 30, 50, 0.8);
            border-bottom: 1px solid #333355;
            border-radius: 4px 4px 0 0;
            font-size: 14px;
            font-weight: normal;
            color: #4fc3f7;
            letter-spacing: 1px;
            line-height: 1;
            cursor: move;
            user-select: none;
        `;
        header.innerHTML = `
            <span>Create Spin-off</span>
            <button class="spinoff-close-btn" style="
                background: none; border: none; color: #888;
                cursor: pointer; font-size: 14px; padding: 0 4px; line-height: 1;
            ">&times;</button>
        `;
        this.panel.appendChild(header);
        this.headerElement = header;

        header.querySelector('.spinoff-close-btn').addEventListener('click', () => this.hide());

        // Scrollable content area
        this.contentArea = document.createElement('div');
        this.contentArea.className = 'spinoff-content';
        this.contentArea.style.cssText = `
            flex: 1;
            overflow-y: auto;
            padding: 10px 12px;
        `;
        this.panel.appendChild(this.contentArea);

        // Footer with buttons
        this._buildFooter();

        this.container.appendChild(this.panel);
    }

    _buildFooter() {
        const footer = document.createElement('div');
        footer.className = 'spinoff-footer';
        footer.style.cssText = `
            display: flex;
            gap: 8px;
            padding: 10px 12px;
            border-top: 1px solid #333355;
            background: rgba(25, 25, 40, 0.5);
            border-radius: 0 0 4px 4px;
        `;

        const previewBtn = document.createElement('button');
        previewBtn.textContent = 'Preview';
        previewBtn.className = 'spinoff-btn spinoff-btn-secondary';
        previewBtn.addEventListener('click', () => {
            alert('Preview coming in Phase 2');
        });
        footer.appendChild(previewBtn);

        const generateBtn = document.createElement('button');
        generateBtn.textContent = 'Generate Spin-off';
        generateBtn.className = 'spinoff-btn spinoff-btn-primary';
        generateBtn.addEventListener('click', () => {
            const config = this.getSpinoffConfig();
            const included = config.datasets.filter((d) => d.included).length;
            alert(`Spin-off generation coming in Phase 3.\n\n${included} dataset(s) selected for export.`);
            log.info('Spin-off config:', config);
        });
        footer.appendChild(generateBtn);

        this.panel.appendChild(footer);
    }

    // ========================================================================
    // CONTENT BUILDING
    // ========================================================================

    /**
     * Rebuild all content sections from current project state
     */
    refresh() {
        this.contentArea.innerHTML = '';
        this._buildDatasetsSection();
        this._buildGlobalSettingsSection();
        this._buildAboutSection();
    }

    _buildDatasetsSection() {
        const section = this._createSection('DATASETS');
        const datasets = projectManager.getAllDatasets();

        if (datasets.length === 0) {
            const empty = document.createElement('div');
            empty.style.cssText = 'color: #666; font-style: italic; padding: 10px 0;';
            empty.textContent = 'No datasets loaded';
            section.appendChild(empty);
            return;
        }

        datasets.forEach((dataset) => {
            const row = this._createDatasetRow(dataset);
            section.appendChild(row);
        });
    }

    _createDatasetRow(dataset) {
        const wrapper = document.createElement('div');
        wrapper.className = 'spinoff-dataset-wrapper';

        // Ensure selection state exists
        if (!this._selections.datasets[dataset.id]) {
            this._selections.datasets[dataset.id] = { included: true, controls: {} };
        }
        const sel = this._selections.datasets[dataset.id];

        // Header row: [checkbox] [icon] name [expand arrow]
        const headerRow = document.createElement('div');
        headerRow.className = 'spinoff-dataset-row';

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = sel.included;
        checkbox.className = 'spinoff-checkbox';
        checkbox.title = 'Include in spin-off';
        checkbox.addEventListener('change', () => {
            sel.included = checkbox.checked;
            // Toggle all child checkboxes
            controlsDiv.querySelectorAll('.spinoff-checkbox').forEach((cb) => {
                cb.checked = checkbox.checked;
                cb.disabled = !checkbox.checked;
            });
            controlsDiv.style.opacity = checkbox.checked ? '1' : '0.4';
        });
        headerRow.appendChild(checkbox);

        // Icon
        const iconInfo = DATASET_ICONS[dataset.dataSpec] || { char: '\u25CF', color: '#888', label: 'Unknown' };
        const icon = document.createElement('span');
        icon.style.cssText = `color: ${iconInfo.color}; margin: 0 6px; font-size: 14px;`;
        icon.textContent = iconInfo.char;
        icon.title = iconInfo.label;
        headerRow.appendChild(icon);

        // Name
        const name = document.createElement('span');
        name.style.cssText = 'color: #ccc; flex: 1; font-size: 13px;';
        name.textContent = dataset.name;
        headerRow.appendChild(name);

        // Type badge
        const badge = document.createElement('span');
        badge.style.cssText = `
            font-size: 9px; color: ${iconInfo.color}; opacity: 0.7;
            padding: 1px 5px; border: 1px solid ${iconInfo.color}40;
            border-radius: 3px; margin-right: 6px;
        `;
        badge.textContent = iconInfo.label;
        headerRow.appendChild(badge);

        // Expand arrow
        const arrow = document.createElement('span');
        arrow.className = 'spinoff-expand-arrow';
        arrow.textContent = '\u25B6';
        arrow.style.cssText = 'color: #666; font-size: 10px; cursor: pointer; transition: transform 0.2s;';
        headerRow.appendChild(arrow);

        wrapper.appendChild(headerRow);

        // Expandable controls section
        const controlsDiv = document.createElement('div');
        controlsDiv.className = 'spinoff-dataset-controls';
        controlsDiv.style.cssText = 'max-height: 0; overflow: hidden; transition: max-height 0.3s ease;';

        // Populate controls from schema
        const schema = dataset.getControlSchema();
        if (schema && schema.length > 0) {
            schema.forEach((control) => {
                if (!sel.controls[control.id]) {
                    sel.controls[control.id] = true;
                }
                const controlRow = this._createControlRow(dataset, control, sel);
                controlsDiv.appendChild(controlRow);
            });
        }

        // Add metadata info
        const metaRow = document.createElement('div');
        metaRow.style.cssText = 'padding: 4px 0 6px 24px; color: #555; font-size: 10px; font-style: italic;';
        const src = dataset.dataSource?.path || dataset.dataSource?.metadataPath || 'N/A';
        metaRow.textContent = `Source: ${src}`;
        controlsDiv.appendChild(metaRow);

        wrapper.appendChild(controlsDiv);

        // Toggle expand/collapse
        headerRow.addEventListener('click', (e) => {
            if (e.target === checkbox) return; // don't toggle on checkbox click
            const expanded = controlsDiv.style.maxHeight !== '0px';
            if (expanded) {
                controlsDiv.style.maxHeight = '0px';
                arrow.style.transform = 'rotate(0deg)';
            } else {
                controlsDiv.style.maxHeight = controlsDiv.scrollHeight + 'px';
                arrow.style.transform = 'rotate(90deg)';
            }
        });

        return wrapper;
    }

    _createControlRow(dataset, control, sel) {
        const row = document.createElement('div');
        row.className = 'spinoff-control-row';

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = sel.controls[control.id] !== false;
        cb.className = 'spinoff-checkbox';
        cb.addEventListener('change', () => {
            sel.controls[control.id] = cb.checked;
        });
        row.appendChild(cb);

        const label = document.createElement('span');
        label.style.cssText = 'color: #aaa; min-width: 100px;';
        label.textContent = control.label;
        row.appendChild(label);

        // Current value display
        const valueSpan = document.createElement('span');
        valueSpan.style.cssText = 'color: #4fc3f7; font-size: 11px; margin-left: auto;';
        valueSpan.textContent = this._formatControlValue(dataset, control);
        row.appendChild(valueSpan);

        return row;
    }

    _formatControlValue(dataset, control) {
        const value = this._resolveDotPath(dataset, control.valueKey);
        if (value === undefined || value === null) return '—';

        switch (control.type) {
            case 'slider':
                if (control.options?.formatter === 'K') {
                    return (value * 800 - 400).toFixed(0) + 'K';
                }
                return typeof value === 'number' ? value.toFixed(2) : String(value);
            case 'dropdown':
                return String(value);
            case 'checkbox':
                return value ? 'On' : 'Off';
            case 'colorRamp':
                return 'Custom ramp';
            case 'dateRange':
                if (Array.isArray(value)) {
                    return `${new Date(value[0]).toLocaleDateString()} – ${new Date(value[1]).toLocaleDateString()}`;
                }
                return '—';
            default:
                return String(value);
        }
    }

    _resolveDotPath(obj, path) {
        if (!path || !obj) return undefined;
        return path.split('.').reduce((o, key) => (o && o[key] !== undefined ? o[key] : undefined), obj);
    }

    _buildGlobalSettingsSection() {
        const section = this._createSection('GLOBAL SETTINGS');
        const app = this.appRef;

        // Projection
        this._addGlobalRow(section, 'projection', 'Projection', app?.currentProjection || 'planar');

        // Geographic Clipping
        const clip = app?.clipping;
        if (clip) {
            const clipStr = `W:${(clip.userWest || -180).toFixed(1)}° E:${(clip.userEast || 180).toFixed(1)}° S:${(clip.userSouth || -90).toFixed(1)}° N:${(clip.userNorth || 90).toFixed(1)}°`;
            this._addGlobalRow(section, 'clipping', 'Geographic Clipping', clipStr);
        }

        // Camera
        if (app?.camera) {
            const p = app.camera.position;
            this._addGlobalRow(
                section,
                'camera',
                'Camera Position',
                `x:${p.x.toFixed(2)} y:${p.y.toFixed(2)} z:${p.z.toFixed(2)}`
            );
        }
    }

    _addGlobalRow(container, key, label, value) {
        const row = document.createElement('div');
        row.className = 'spinoff-control-row';

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = this._selections.global[key] !== false;
        cb.className = 'spinoff-checkbox';
        cb.addEventListener('change', () => {
            this._selections.global[key] = cb.checked;
        });
        row.appendChild(cb);

        const labelEl = document.createElement('span');
        labelEl.style.cssText = 'color: #aaa; min-width: 120px;';
        labelEl.textContent = label;
        row.appendChild(labelEl);

        const valueEl = document.createElement('span');
        valueEl.style.cssText = 'color: #4fc3f7; font-size: 11px; margin-left: auto;';
        valueEl.textContent = value;
        row.appendChild(valueEl);

        container.appendChild(row);
    }

    _buildAboutSection() {
        const section = this._createSection('ABOUT');

        // Title input
        const titleLabel = document.createElement('div');
        titleLabel.style.cssText = 'color: #888; font-size: 11px; margin-bottom: 4px;';
        titleLabel.textContent = 'Spin-off Title';
        section.appendChild(titleLabel);

        const titleInput = document.createElement('input');
        titleInput.type = 'text';
        titleInput.className = 'spinoff-input';
        titleInput.value = this._selections.about.title;
        titleInput.placeholder = 'Enter spin-off title...';
        titleInput.addEventListener('input', () => {
            this._selections.about.title = titleInput.value;
        });
        section.appendChild(titleInput);

        // Credits textarea
        const creditsLabel = document.createElement('div');
        creditsLabel.style.cssText = 'color: #888; font-size: 11px; margin: 8px 0 4px;';
        creditsLabel.textContent = 'Credits / About Text';
        section.appendChild(creditsLabel);

        const creditsArea = document.createElement('textarea');
        creditsArea.className = 'spinoff-textarea';
        creditsArea.rows = 4;
        creditsArea.value = this._selections.about.credits;
        creditsArea.placeholder = 'Enter credits, authors, acknowledgments...';
        creditsArea.addEventListener('input', () => {
            this._selections.about.credits = creditsArea.value;
        });
        section.appendChild(creditsArea);
    }

    _createSection(title) {
        const section = document.createElement('div');
        section.style.cssText = 'margin-bottom: 12px;';

        const label = document.createElement('div');
        label.className = 'spinoff-section-label';
        label.textContent = title;
        section.appendChild(label);

        this.contentArea.appendChild(section);
        return section;
    }

    // ========================================================================
    // CONFIG OUTPUT
    // ========================================================================

    /**
     * Get the current spin-off configuration
     * @returns {Object} Structured config for Phase 2/3 generation
     */
    getSpinoffConfig() {
        const datasets = projectManager.getAllDatasets().map((ds) => {
            const sel = this._selections.datasets[ds.id] || { included: true, controls: {} };
            const schema = ds.getControlSchema() || [];
            return {
                id: ds.id,
                name: ds.name,
                dataSpec: ds.dataSpec,
                included: sel.included,
                controls: schema.map((c) => ({
                    id: c.id,
                    label: c.label,
                    type: c.type,
                    included: sel.controls[c.id] !== false,
                    value: this._resolveDotPath(ds, c.valueKey),
                })),
                dataSource: ds.dataSource,
            };
        });

        return {
            datasets,
            globalSettings: { ...this._selections.global },
            about: { ...this._selections.about },
        };
    }

    // ========================================================================
    // STYLES
    // ========================================================================

    _injectStyles() {
        if (document.getElementById('spinoff-panel-styles')) return;

        const style = document.createElement('style');
        style.id = 'spinoff-panel-styles';
        style.textContent = `
            .spinoff-section-label {
                text-transform: uppercase;
                color: #aaaaff;
                font-size: 10px;
                letter-spacing: 1px;
                padding: 8px 0 6px;
                border-bottom: 1px solid rgba(79, 195, 247, 0.15);
                margin-bottom: 6px;
            }

            .spinoff-dataset-row {
                display: flex;
                align-items: center;
                padding: 8px 4px;
                cursor: pointer;
                border-radius: 3px;
                transition: background 0.15s;
            }

            .spinoff-dataset-row:hover {
                background: rgba(79, 195, 247, 0.08);
            }

            .spinoff-dataset-wrapper {
                border-bottom: 1px solid rgba(50, 50, 70, 0.3);
            }

            .spinoff-dataset-wrapper:last-child {
                border-bottom: none;
            }

            .spinoff-control-row {
                display: flex;
                align-items: center;
                padding: 3px 4px 3px 24px;
                gap: 6px;
                font-size: 11px;
            }

            .spinoff-checkbox {
                accent-color: #4fc3f7;
                cursor: pointer;
                margin: 0;
            }

            .spinoff-expand-arrow {
                transition: transform 0.2s;
            }

            .spinoff-input, .spinoff-textarea {
                width: 100%;
                padding: 6px 10px;
                background: #252540;
                border: 1px solid #333355;
                border-radius: 3px;
                color: #ccc;
                font-family: 'Play', monospace;
                font-size: 12px;
                outline: none;
            }

            .spinoff-input:focus, .spinoff-textarea:focus {
                border-color: #4fc3f7;
            }

            .spinoff-textarea {
                resize: vertical;
                min-height: 60px;
            }

            .spinoff-btn {
                flex: 1;
                padding: 8px 16px;
                border: none;
                border-radius: 4px;
                cursor: pointer;
                font-family: 'Play', sans-serif;
                font-size: 12px;
                transition: background 0.2s;
            }

            .spinoff-btn-primary {
                background: #4fc3f7;
                color: #0a0a15;
                font-weight: bold;
            }

            .spinoff-btn-primary:hover {
                background: #81d4fa;
            }

            .spinoff-btn-secondary {
                background: #333355;
                color: #ccc;
            }

            .spinoff-btn-secondary:hover {
                background: #444466;
            }
        `;
        document.head.appendChild(style);
    }

    // ========================================================================
    // SHOW / HIDE
    // ========================================================================

    show() {
        this.refresh();
        this.panel.style.display = 'flex';
        this.visible = true;
        log.info('SpinoffPanel shown');
    }

    hide() {
        this.panel.style.display = 'none';
        this.visible = false;
        log.info('SpinoffPanel hidden');
    }

    toggle() {
        if (this.visible) this.hide();
        else this.show();
        return this.visible;
    }

    isVisible() {
        return this.visible;
    }

    dispose() {
        if (this.panel && this.panel.parentNode) {
            this.panel.parentNode.removeChild(this.panel);
        }
        log.info('SpinoffPanel disposed');
    }
}

export default SpinoffPanel;
