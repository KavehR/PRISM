/**
 * SpinoffPanel.js - Create Spin-off dialog panel
 *
 * Presents all current project datasets with LIVE synced controls,
 * global settings, and checkboxes to include/exclude from a standalone
 * spin-off HTML export.
 *
 * Phase 1: UI enumeration of project state (DONE)
 * Phase 2: Live editing + scene mirroring (THIS FILE)
 * Phase 3: HTML generation engine
 *
 * @license MIT
 */

import { projectManager, ProjectEvents } from '../../project/ProjectManager.js';
import { DataSpec } from '../../project/Dataset.js';
import { createBridgeForDataset } from '../bridges/ControlBridges.js';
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

/** Built-in formatter functions keyed by unit string (same as ControlFactory) */
const FORMATTERS = {
    K: (v) => {
        const kelvin = -400 + v * 800;
        return `${kelvin >= 0 ? '+' : ''}${Math.round(kelvin)}K`;
    },
    '\u00b0': (v) => v.toFixed(2) + '\u00b0',
    '\u00b0N': (v) => v.toFixed(2) + '\u00b0N',
    '\u00b0E': (v) => v.toFixed(2) + '\u00b0E',
    x: (v) => v.toFixed(1) + 'x',
    km: (v) => v.toFixed(0) + ' km',
    m: (v) => v.toFixed(1) + ' m',
    '%': (v) => (v * 100).toFixed(0) + '%',
};

/**
 * Resolve a formatter from unit string.
 */
function resolveFormatter(unit, step) {
    if (!unit) return null;
    if (FORMATTERS[unit]) return FORMATTERS[unit];
    return (v) => {
        const decimals = step ? step.toString().split('.')[1]?.length || 0 : 2;
        return v.toFixed(decimals) + ' ' + unit;
    };
}

/**
 * Resolve a dot-notation path on an object.
 */
function resolveDotPath(obj, path) {
    if (!path || !obj) return undefined;
    return path.split('.').reduce((o, key) => (o && o[key] !== undefined ? o[key] : undefined), obj);
}

/**
 * Read a value from dataset using a dot-path.
 * Supports comma-separated paths for vec2 (returns array).
 */
function readValue(dataset, valueKey, defaultValue) {
    if (!valueKey || !dataset) return defaultValue;
    if (valueKey.includes(',')) {
        const paths = valueKey.split(',');
        const values = paths.map((p) => resolveDotPath(dataset, p.trim()));
        if (values.some((v) => v === undefined)) return defaultValue;
        return values;
    }
    const val = resolveDotPath(dataset, valueKey);
    return val !== undefined ? val : defaultValue;
}

/**
 * SpinoffPanel - Create Spin-off configuration dialog with live synced controls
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
            datasets: {}, // datasetId -> { included, controls: { controlId -> included } }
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

        // Per-dataset bridges (created on refresh)
        this._bridges = new Map(); // datasetId -> bridge

        // DOM references for live controls (for sync loop)
        this._liveControls = new Map(); // "datasetId:controlId" -> { element, type, entry }
        this._globalControls = new Map(); // key -> { element, type }

        // Sync loop state
        this._syncRAF = null;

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
            padding: 10px 22px 10px 12px;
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
            alert('Preview coming in Phase 3');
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
    // EXPANDABLE SECTION HELPERS
    // ========================================================================

    /**
     * Create a collapsible section with arrow toggle.
     * @param {string} title - Section header text
     * @param {boolean} [startExpanded=true] - Whether to start expanded
     * @returns {{ header: HTMLElement, body: HTMLElement, section: HTMLElement }}
     */
    _createExpandableSection(title, startExpanded = true) {
        const section = document.createElement('div');
        section.className = 'spinoff-expandable-section';
        section.style.cssText = 'margin-bottom: 8px;';

        const header = document.createElement('div');
        header.className = 'spinoff-section-header';
        header.style.cssText = `
            display: flex;
            align-items: center;
            cursor: pointer;
            user-select: none;
            padding: 8px 4px;
            border-bottom: 1px solid rgba(79, 195, 247, 0.15);
            margin-bottom: 2px;
        `;

        const arrow = document.createElement('span');
        arrow.className = 'spinoff-section-arrow';
        arrow.textContent = '\u25B6';
        arrow.style.cssText = `
            color: #4fc3f7;
            font-size: 9px;
            margin-right: 8px;
            display: inline-block;
            transition: transform 0.2s;
            transform: ${startExpanded ? 'rotate(90deg)' : 'rotate(0deg)'};
        `;
        header.appendChild(arrow);

        const label = document.createElement('span');
        label.className = 'spinoff-section-label';
        label.style.cssText = `
            text-transform: uppercase;
            color: #aaaaff;
            font-size: 10px;
            letter-spacing: 1px;
        `;
        label.textContent = title;
        header.appendChild(label);

        section.appendChild(header);

        const body = document.createElement('div');
        body.className = 'spinoff-section-body';
        body.style.cssText = `
            overflow: hidden;
            transition: max-height 0.3s ease;
            max-height: ${startExpanded ? '2000px' : '0px'};
        `;
        section.appendChild(body);

        header.addEventListener('click', () => {
            const expanded = body.style.maxHeight !== '0px';
            if (expanded) {
                body.style.maxHeight = '0px';
                arrow.style.transform = 'rotate(0deg)';
            } else {
                body.style.maxHeight = body.scrollHeight + 'px';
                arrow.style.transform = 'rotate(90deg)';
            }
        });

        this.contentArea.appendChild(section);
        return { header, body, section };
    }

    /**
     * Create a collapsible sub-group inside a parent container.
     * @param {HTMLElement} parent - Parent element to append to
     * @param {string} title - Group header text
     * @param {boolean} [startExpanded=true]
     * @returns {HTMLElement} The body element to add controls into
     */
    _createExpandableGroup(parent, title, startExpanded = true) {
        const wrapper = document.createElement('div');
        wrapper.style.cssText = 'margin-left: 12px;';

        const header = document.createElement('div');
        header.style.cssText = `
            display: flex;
            align-items: center;
            cursor: pointer;
            user-select: none;
            padding: 4px 0;
        `;

        const arrow = document.createElement('span');
        arrow.textContent = '\u25B6';
        arrow.style.cssText = `
            color: #666;
            font-size: 8px;
            margin-right: 6px;
            display: inline-block;
            transition: transform 0.2s;
            transform: ${startExpanded ? 'rotate(90deg)' : 'rotate(0deg)'};
        `;
        header.appendChild(arrow);

        const label = document.createElement('span');
        label.style.cssText = 'color: #888; font-size: 11px; text-transform: uppercase; letter-spacing: 0.5px;';
        label.textContent = title;
        header.appendChild(label);

        wrapper.appendChild(header);

        const body = document.createElement('div');
        body.style.cssText = `
            overflow: hidden;
            transition: max-height 0.3s ease;
            max-height: ${startExpanded ? 'none' : '0px'};
            margin-left: 8px;
        `;
        wrapper.appendChild(body);

        header.addEventListener('click', () => {
            const isCollapsed = body.style.maxHeight === '0px';
            if (isCollapsed) {
                // Expand: first set to scrollHeight for animation, then switch to none
                body.style.maxHeight = body.scrollHeight + 'px';
                arrow.style.transform = 'rotate(90deg)';
                setTimeout(() => {
                    body.style.maxHeight = 'none';
                }, 310);
            } else {
                // Collapse: set explicit height first for animation, then 0
                body.style.maxHeight = body.scrollHeight + 'px';
                requestAnimationFrame(() => {
                    body.style.maxHeight = '0px';
                    arrow.style.transform = 'rotate(0deg)';
                });
            }
        });

        parent.appendChild(wrapper);
        return body;
    }

    // ========================================================================
    // CONTENT BUILDING
    // ========================================================================

    /**
     * Rebuild all content sections from current project state
     */
    refresh() {
        this.contentArea.innerHTML = '';
        this._liveControls.clear();
        this._globalControls.clear();
        this._bridges.clear();

        this._buildDatasetsSection();
        this._buildGlobalSettingsSection();
        this._buildAboutSection();
    }

    // ========================================================================
    // DATASETS SECTION
    // ========================================================================

    _buildDatasetsSection() {
        const { body } = this._createExpandableSection('DATASETS', true);
        const datasets = projectManager.getAllDatasets();

        if (datasets.length === 0) {
            const empty = document.createElement('div');
            empty.style.cssText = 'color: #666; font-style: italic; padding: 10px 0;';
            empty.textContent = 'No datasets loaded';
            body.appendChild(empty);
            return;
        }

        datasets.forEach((dataset) => {
            const row = this._createDatasetRow(dataset);
            body.appendChild(row);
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

        // Create bridge for this dataset
        const bridge = createBridgeForDataset(this.appRef, dataset);
        this._bridges.set(dataset.id, bridge);

        // Header row: [checkbox] [icon] name [badge] [expand arrow]
        const headerRow = document.createElement('div');
        headerRow.className = 'spinoff-dataset-row';

        // Expand arrow (first, left-justified)
        const arrow = document.createElement('span');
        arrow.className = 'spinoff-expand-arrow';
        arrow.textContent = '\u25B6';
        arrow.style.cssText =
            'color: #666; font-size: 10px; cursor: pointer; transition: transform 0.2s; margin-right: 4px;';
        headerRow.appendChild(arrow);

        // Include checkbox
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = sel.included;
        checkbox.className = 'spinoff-checkbox';
        checkbox.title = 'Include in spin-off';
        checkbox.addEventListener('change', () => {
            sel.included = checkbox.checked;
            controlsDiv.querySelectorAll('.spinoff-checkbox').forEach((cb) => {
                cb.checked = checkbox.checked;
                cb.disabled = !checkbox.checked;
            });
            controlsDiv.style.opacity = checkbox.checked ? '1' : '0.4';
            controlsDiv.style.pointerEvents = checkbox.checked ? 'auto' : 'none';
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
            border-radius: 3px;
        `;
        badge.textContent = iconInfo.label;
        headerRow.appendChild(badge);

        wrapper.appendChild(headerRow);

        // Expandable controls section
        const controlsDiv = document.createElement('div');
        controlsDiv.className = 'spinoff-dataset-controls';
        controlsDiv.style.cssText = 'max-height: 0; overflow: hidden; transition: max-height 0.3s ease;';

        // Populate controls from schema, grouped
        const schema = dataset.getControlSchema();
        if (schema && schema.length > 0) {
            // Group by schema group name
            const groups = new Map();
            for (const entry of schema) {
                if (!groups.has(entry.group)) groups.set(entry.group, []);
                groups.get(entry.group).push(entry);
            }

            for (const [groupName, entries] of groups) {
                const groupBody = this._createExpandableGroup(controlsDiv, groupName, true);
                for (const entry of entries) {
                    if (sel.controls[entry.id] === undefined) {
                        sel.controls[entry.id] = true;
                    }
                    const controlRow = this._createLiveControlRow(dataset, entry, sel, bridge);
                    groupBody.appendChild(controlRow);
                }
            }
        }

        // Per-dataset Geographic Clipping (if dataset supports it)
        const aptitudes = dataset.getVisualizationAptitudes();
        if (aptitudes.supportsClipping) {
            this._buildDatasetClipping(controlsDiv, dataset, sel);
        }

        // Metadata info
        const metaRow = document.createElement('div');
        metaRow.style.cssText = 'padding: 4px 0 6px 24px; color: #555; font-size: 10px; font-style: italic;';
        const src = dataset.dataSource?.path || dataset.dataSource?.metadataPath || 'N/A';
        metaRow.textContent = `Source: ${src}`;
        controlsDiv.appendChild(metaRow);

        wrapper.appendChild(controlsDiv);

        // Toggle expand/collapse
        headerRow.addEventListener('click', (e) => {
            if (e.target === checkbox) return;
            const isCollapsed = controlsDiv.style.maxHeight === '0px';
            if (isCollapsed) {
                controlsDiv.style.maxHeight = controlsDiv.scrollHeight + 'px';
                arrow.style.transform = 'rotate(90deg)';
                setTimeout(() => {
                    controlsDiv.style.maxHeight = 'none';
                }, 310);
            } else {
                controlsDiv.style.maxHeight = controlsDiv.scrollHeight + 'px';
                requestAnimationFrame(() => {
                    controlsDiv.style.maxHeight = '0px';
                    arrow.style.transform = 'rotate(0deg)';
                });
            }
        });

        return wrapper;
    }

    // ========================================================================
    // LIVE CONTROL CREATION (per-dataset)
    // ========================================================================

    /**
     * Create a single live control row with checkbox, label, and interactive control.
     */
    _createLiveControlRow(dataset, entry, sel, bridge) {
        const row = document.createElement('div');
        row.className = 'spinoff-control-row';

        // Include checkbox
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = sel.controls[entry.id] !== false;
        cb.className = 'spinoff-checkbox';
        cb.addEventListener('change', () => {
            sel.controls[entry.id] = cb.checked;
            controlWrap.style.opacity = cb.checked ? '1' : '0.4';
            controlWrap.style.pointerEvents = cb.checked ? 'auto' : 'none';
        });
        row.appendChild(cb);

        // Label
        const label = document.createElement('span');
        label.className = 'spinoff-control-label';
        label.style.cssText = 'color: #aaa; min-width: 100px; font-size: 11px;';
        label.textContent = entry.label;
        row.appendChild(label);

        // Control wrapper (for greying out)
        const controlWrap = document.createElement('span');
        controlWrap.style.cssText = 'flex: 1; display: flex; align-items: center; justify-content: flex-end; gap: 4px;';

        const initialValue = readValue(dataset, entry.valueKey, entry.default);
        const controlKey = `${dataset.id}:${entry.id}`;

        switch (entry.type) {
            case 'slider':
                this._buildLiveSlider(controlWrap, controlKey, entry, initialValue, dataset, bridge);
                break;
            case 'dropdown':
                this._buildLiveDropdown(controlWrap, controlKey, entry, initialValue, dataset, bridge);
                break;
            case 'checkbox':
                this._buildLiveCheckbox(controlWrap, controlKey, entry, initialValue, dataset, bridge);
                break;
            case 'colorRamp':
                this._buildLiveColorRamp(controlWrap, controlKey, entry, dataset, bridge);
                break;
            case 'dateRange':
                this._buildLiveDateRange(controlWrap, controlKey, entry, initialValue, dataset);
                break;
            default:
                controlWrap.textContent = String(initialValue ?? '\u2014');
                controlWrap.style.color = '#4fc3f7';
                controlWrap.style.fontSize = '11px';
        }

        row.appendChild(controlWrap);
        return row;
    }

    /**
     * Build a live range slider.
     */
    _buildLiveSlider(container, controlKey, entry, initialValue, dataset, bridge) {
        const { min = 0, max = 1, step = 0.01, unit } = entry.options || {};
        const formatter = resolveFormatter(unit, step);

        const slider = document.createElement('input');
        slider.type = 'range';
        slider.className = 'spinoff-slider';
        slider.min = min;
        slider.max = max;
        slider.step = step;
        slider.value = initialValue ?? entry.default ?? min;
        slider.style.cssText = 'flex: 1; max-width: 120px; accent-color: #4fc3f7; cursor: pointer;';

        const valueSpan = document.createElement('span');
        valueSpan.className = 'spinoff-slider-value';
        valueSpan.style.cssText = 'color: #4fc3f7; font-size: 10px; min-width: 50px; text-align: right;';
        const displayVal = parseFloat(slider.value);
        valueSpan.textContent = formatter ? formatter(displayVal) : displayVal.toFixed(2);

        slider.addEventListener('input', () => {
            const v = parseFloat(slider.value);
            valueSpan.textContent = formatter ? formatter(v) : v.toFixed(2);
            this._interactingControl = slider; // prevent sync loop overwrite
            // Apply via bridge
            if (bridge && bridge.applyValue) {
                bridge.applyValue(entry.id, v);
            }
            // Sync to ControlPanel
            this._syncToControlPanel(entry.label, v);
        });
        slider.addEventListener('pointerup', () => {
            this._interactingControl = null;
        });
        slider.addEventListener('mouseleave', () => {
            this._interactingControl = null;
        });

        container.appendChild(slider);
        container.appendChild(valueSpan);

        this._liveControls.set(controlKey, {
            element: slider,
            valueSpan,
            type: 'slider',
            entry,
            dataset,
            formatter,
        });
    }

    /**
     * Build a live dropdown (select).
     */
    _buildLiveDropdown(container, controlKey, entry, initialValue, dataset, bridge) {
        const choices = entry.options?.choices || [];
        const select = document.createElement('select');
        select.className = 'spinoff-select';
        select.style.cssText = `
            background: #252540;
            border: 1px solid #444;
            color: #ccc;
            font-family: 'Play', sans-serif;
            font-size: 11px;
            padding: 2px 4px;
            border-radius: 3px;
            cursor: pointer;
            max-width: 140px;
        `;

        for (const c of choices) {
            const opt = document.createElement('option');
            if (typeof c === 'object') {
                opt.value = c.value;
                opt.textContent = c.label;
            } else {
                opt.value = c;
                opt.textContent = c;
            }
            select.appendChild(opt);
        }
        select.value = initialValue ?? entry.default ?? '';

        select.addEventListener('change', () => {
            if (bridge && bridge.applyValue) {
                bridge.applyValue(entry.id, select.value);
            }
            this._syncToControlPanel(entry.label, select.value);
        });

        container.appendChild(select);

        this._liveControls.set(controlKey, {
            element: select,
            type: 'dropdown',
            entry,
            dataset,
        });
    }

    /**
     * Build a live checkbox toggle.
     */
    _buildLiveCheckbox(container, controlKey, entry, initialValue, dataset, bridge) {
        const toggle = document.createElement('input');
        toggle.type = 'checkbox';
        toggle.checked = !!initialValue;
        toggle.className = 'spinoff-checkbox';
        toggle.style.cssText = 'accent-color: #4fc3f7; cursor: pointer;';

        const statusSpan = document.createElement('span');
        statusSpan.style.cssText = 'color: #4fc3f7; font-size: 10px; margin-left: 4px;';
        statusSpan.textContent = toggle.checked ? 'On' : 'Off';

        toggle.addEventListener('change', () => {
            statusSpan.textContent = toggle.checked ? 'On' : 'Off';
            if (bridge && bridge.applyValue) {
                bridge.applyValue(entry.id, toggle.checked);
            }
            this._syncToControlPanel(entry.label, toggle.checked);
        });

        container.appendChild(toggle);
        container.appendChild(statusSpan);

        this._liveControls.set(controlKey, {
            element: toggle,
            type: 'checkbox',
            entry,
            dataset,
        });
    }

    /**
     * Build a color ramp button (opens gradient editor).
     */
    _buildLiveColorRamp(container, controlKey, entry, dataset, bridge) {
        const btn = document.createElement('button');
        btn.className = 'spinoff-btn spinoff-btn-secondary';
        btn.textContent = 'Color Ramp';
        btn.style.cssText = `
            padding: 3px 10px;
            font-size: 10px;
            border-radius: 3px;
            cursor: pointer;
            background: #333355;
            border: 1px solid #444;
            color: #ccc;
            font-family: 'Play', sans-serif;
        `;
        btn.addEventListener('click', () => {
            if (bridge && bridge.applyValue) {
                bridge.applyValue(entry.id, 'open_editor');
            }
        });
        container.appendChild(btn);

        this._liveControls.set(controlKey, {
            element: btn,
            type: 'colorRamp',
            entry,
            dataset,
        });
    }

    /**
     * Build a date range display (read-only for now).
     */
    _buildLiveDateRange(container, controlKey, entry, initialValue, dataset) {
        const span = document.createElement('span');
        span.style.cssText = 'color: #4fc3f7; font-size: 10px;';

        const formatDate = (v) => {
            if (!v) return '\u2014';
            const d = new Date(v);
            return d.toISOString().slice(0, 10);
        };

        if (Array.isArray(initialValue)) {
            span.textContent = `${formatDate(initialValue[0])} \u2013 ${formatDate(initialValue[1])}`;
        } else {
            span.textContent = '\u2014';
        }

        container.appendChild(span);

        this._liveControls.set(controlKey, {
            element: span,
            type: 'dateRange',
            entry,
            dataset,
            formatDate,
        });
    }

    // ========================================================================
    // GLOBAL SETTINGS SECTION
    // ========================================================================

    /**
     * Build per-dataset Geographic Clipping controls (W/E/S/N + optional depth).
     */
    _buildDatasetClipping(parent, dataset, sel) {
        const app = this.appRef;
        const clip = app?.clipping;
        if (!clip) return;

        const groupBody = this._createExpandableGroup(parent, 'Geographic Clipping', false);

        // Sync checkbox — when checked, clipping values are shared across all clipping-enabled datasets
        const syncRow = document.createElement('div');
        syncRow.className = 'spinoff-control-row';
        syncRow.style.cssText +=
            'padding-bottom: 4px; border-bottom: 1px solid rgba(79,195,247,0.1); margin-bottom: 4px;';
        const syncCb = document.createElement('input');
        syncCb.type = 'checkbox';
        syncCb.className = 'spinoff-checkbox';
        if (sel.controls[`${dataset.id}_clip_sync`] === undefined) sel.controls[`${dataset.id}_clip_sync`] = true;
        syncCb.checked = sel.controls[`${dataset.id}_clip_sync`] !== false;
        syncCb.addEventListener('change', () => {
            sel.controls[`${dataset.id}_clip_sync`] = syncCb.checked;
        });
        const syncLabel = document.createElement('span');
        syncLabel.style.cssText = 'color: #4fc3f7; font-size: 10px; font-style: italic;';
        syncLabel.textContent = 'Sync clipping across datasets';
        syncRow.appendChild(syncCb);
        syncRow.appendChild(syncLabel);
        groupBody.appendChild(syncRow);

        const isVolume = dataset.dataSpec === DataSpec.VOLUMETRIC_3D;

        // Use current viewport bounds for the slider range (not fixed -180/180)
        const vpWest = clip.userWest ?? clip.west ?? -180;
        const vpEast = clip.userEast ?? clip.east ?? 180;
        const vpSouth = clip.userSouth ?? clip.south ?? -90;
        const vpNorth = clip.userNorth ?? clip.north ?? 90;

        // Define clipping sliders
        const sliders = [
            {
                key: `${dataset.id}_clip_west`,
                label: 'West',
                min: -180,
                max: 180,
                step: 0.1,
                getValue: () => clip.userWest ?? -180,
                unit: '°',
            },
            {
                key: `${dataset.id}_clip_east`,
                label: 'East',
                min: -180,
                max: 180,
                step: 0.1,
                getValue: () => clip.userEast ?? 180,
                unit: '°',
            },
            {
                key: `${dataset.id}_clip_south`,
                label: 'South',
                min: -90,
                max: 90,
                step: 0.1,
                getValue: () => clip.userSouth ?? -90,
                unit: '°',
            },
            {
                key: `${dataset.id}_clip_north`,
                label: 'North',
                min: -90,
                max: 90,
                step: 0.1,
                getValue: () => clip.userNorth ?? 90,
                unit: '°',
            },
        ];

        // Add depth sliders for volumetric datasets
        if (isVolume) {
            sliders.push(
                {
                    key: `${dataset.id}_clip_top`,
                    label: 'Top Depth',
                    min: -5,
                    max: 2815,
                    step: 1,
                    getValue: () => clip.topDepth ?? -5,
                    unit: ' km',
                },
                {
                    key: `${dataset.id}_clip_bottom`,
                    label: 'Bottom Depth',
                    min: -5,
                    max: 2815,
                    step: 1,
                    getValue: () => clip.bottomDepth ?? 2815,
                    unit: ' km',
                }
            );
        }

        for (const s of sliders) {
            if (sel.controls[s.key] === undefined) sel.controls[s.key] = true;

            const row = document.createElement('div');
            row.className = 'spinoff-control-row';

            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = sel.controls[s.key] !== false;
            cb.className = 'spinoff-checkbox';
            cb.addEventListener('change', () => {
                sel.controls[s.key] = cb.checked;
            });
            row.appendChild(cb);

            const label = document.createElement('span');
            label.style.cssText = 'color: #aaa; min-width: 80px; font-size: 11px;';
            label.textContent = s.label;
            row.appendChild(label);

            const slider = document.createElement('input');
            slider.type = 'range';
            slider.min = s.min;
            slider.max = s.max;
            slider.step = s.step;
            slider.value = s.getValue();
            slider.className = 'spinoff-slider';
            slider.style.cssText = 'flex: 1; height: 4px; accent-color: #4fc3f7; cursor: pointer;';

            const valSpan = document.createElement('span');
            valSpan.style.cssText = 'color: #4fc3f7; font-size: 10px; min-width: 55px; text-align: right;';
            valSpan.textContent = parseFloat(slider.value).toFixed(s.step >= 1 ? 0 : 1) + s.unit;

            slider.addEventListener('input', () => {
                const v = parseFloat(slider.value);
                valSpan.textContent = v.toFixed(s.step >= 1 ? 0 : 1) + s.unit;
                this._interactingControl = slider;

                // Apply to APP.clipping
                if (s.label === 'West') {
                    clip.userWest = v;
                    this._syncClipToControlPanel('West (°)', v);
                } else if (s.label === 'East') {
                    clip.userEast = v;
                    this._syncClipToControlPanel('East (°)', v);
                } else if (s.label === 'South') {
                    clip.userSouth = v;
                    this._syncClipToControlPanel('South (°)', v);
                } else if (s.label === 'North') {
                    clip.userNorth = v;
                    this._syncClipToControlPanel('North (°)', v);
                } else if (s.label === 'Top Depth') {
                    clip.topDepth = v;
                    this._syncClipToControlPanel('Top Depth (km)', v);
                } else if (s.label === 'Bottom Depth') {
                    clip.bottomDepth = v;
                    this._syncClipToControlPanel('Bottom Depth (km)', v);
                }

                // Recompute normalized clipping values for volume renderer
                this._recomputeClippingValues(app);
                if (typeof app.updateClippingUniforms === 'function') app.updateClippingUniforms();
            });
            slider.addEventListener('pointerup', () => {
                this._interactingControl = null;
            });
            slider.addEventListener('mouseleave', () => {
                this._interactingControl = null;
            });

            row.appendChild(slider);
            row.appendChild(valSpan);
            groupBody.appendChild(row);

            // Register for sync
            this._globalControls.set(s.key, {
                element: slider,
                valueSpan: valSpan,
                type: 'slider',
                getAppValue: s.getValue,
                unit: s.unit,
                decimals: s.step >= 1 ? 0 : 1,
            });
        }
    }

    /**
     * Recompute APP.clipping.values[] from geographic degrees (same logic as updateClippingFromGeo in prism-app.html).
     */
    _recomputeClippingValues(app) {
        if (!app?.clipping) return;
        const clip = app.clipping;
        const vals = clip.values;

        if (app.currentProjection === 'planar' && app.sourceRegion) {
            // Import coordinate functions from app scope
            const xToLon = app.xToLon || ((x) => -179.75 + (x + 0.5) * 0.5);
            const yToLat = app.yToLat || ((y) => 89.75 - (y + 0.5) * 0.5);

            const lonMin = xToLon(app.sourceRegion.offsetX);
            const lonMax = xToLon(app.sourceRegion.offsetX + app.sourceRegion.sizeX - 1);
            const latMax = yToLat(app.sourceRegion.offsetY);
            const latMin = yToLat(app.sourceRegion.offsetY + app.sourceRegion.sizeY - 1);

            vals[0] = Math.max(0, Math.min(1, ((clip.userWest ?? -180) - lonMin) / (lonMax - lonMin)));
            vals[3] = Math.max(0, Math.min(1, ((clip.userEast ?? 180) - lonMin) / (lonMax - lonMin)));
            vals[1] = Math.max(0, Math.min(1, (latMax - (clip.userNorth ?? 90)) / (latMax - latMin)));
            vals[4] = Math.max(0, Math.min(1, (latMax - (clip.userSouth ?? -90)) / (latMax - latMin)));
        } else {
            // Spherical: normalize to global extents
            vals[0] = ((clip.userWest ?? -180) + 180) / 360;
            vals[3] = ((clip.userEast ?? 180) + 180) / 360;
            vals[1] = (90 - (clip.userNorth ?? 90)) / 180;
            vals[4] = (90 - (clip.userSouth ?? -90)) / 180;
        }

        // Depth
        vals[2] = ((clip.topDepth ?? -5) + 5) / 2820;
        vals[5] = ((clip.bottomDepth ?? 2815) + 5) / 2820;
    }

    _syncClipToControlPanel(label, value) {
        const app = this.appRef;
        if (app?.controlPanel) {
            app.controlPanel.setValue(label, value);
        }
    }

    _buildGlobalSettingsSection() {
        const { body } = this._createExpandableSection('GLOBAL SETTINGS', true);
        const app = this.appRef;

        // Projection dropdown
        this._buildGlobalProjection(body, app);

        // Geographic Clipping (sub-group with 4 sliders)
        // Geographic Clipping is now per-dataset (in _buildDatasetClipping)
        // this._buildGlobalClipping(body, app);

        // Camera (read-only)
        this._buildGlobalCamera(body, app);
    }

    _buildGlobalProjection(parent, app) {
        const row = document.createElement('div');
        row.className = 'spinoff-control-row';

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = this._selections.global.projection;
        cb.className = 'spinoff-checkbox';
        cb.addEventListener('change', () => {
            this._selections.global.projection = cb.checked;
            selectWrap.style.opacity = cb.checked ? '1' : '0.4';
            selectWrap.style.pointerEvents = cb.checked ? 'auto' : 'none';
        });
        row.appendChild(cb);

        const label = document.createElement('span');
        label.style.cssText = 'color: #aaa; min-width: 100px; font-size: 11px;';
        label.textContent = 'Projection';
        row.appendChild(label);

        const selectWrap = document.createElement('span');
        selectWrap.style.cssText = 'flex: 1; display: flex; justify-content: flex-end;';

        const select = document.createElement('select');
        select.className = 'spinoff-select';
        select.style.cssText = `
            background: #252540; border: 1px solid #444; color: #ccc;
            font-family: 'Play', sans-serif; font-size: 11px;
            padding: 2px 4px; border-radius: 3px; cursor: pointer;
        `;
        ['Planar', 'Spherical'].forEach((p) => {
            const opt = document.createElement('option');
            opt.value = p.toLowerCase();
            opt.textContent = p;
            select.appendChild(opt);
        });
        select.value = app?.currentProjection || 'planar';

        select.addEventListener('change', () => {
            // Fire projection change by dispatching a native change event on the
            // ControlPanel's Projection dropdown — this triggers its onChange callback
            // which contains the full projection switch logic in prism-app.html
            if (app?.controlPanel) {
                const projControl = app.controlPanel.controls.get('Projection');
                if (projControl && projControl.element) {
                    const cpSelect = projControl.element;
                    cpSelect.value = select.value === 'planar' ? 'Planar' : 'Spherical';
                    cpSelect.dispatchEvent(new Event('change'));
                }
            }
        });

        selectWrap.appendChild(select);
        row.appendChild(selectWrap);
        parent.appendChild(row);

        this._globalControls.set('projection', { element: select, type: 'dropdown' });
    }

    _buildGlobalClipping(parent, app) {
        const clipGroup = this._createExpandableGroup(parent, 'Geographic Clipping', true);

        const clip = app?.clipping;
        const sliders = [
            { key: 'west', label: 'West', min: -180, max: 180, value: clip?.userWest ?? -180, unit: '\u00b0' },
            { key: 'east', label: 'East', min: -180, max: 180, value: clip?.userEast ?? 180, unit: '\u00b0' },
            { key: 'south', label: 'South', min: -90, max: 90, value: clip?.userSouth ?? -90, unit: '\u00b0' },
            { key: 'north', label: 'North', min: -90, max: 90, value: clip?.userNorth ?? 90, unit: '\u00b0' },
        ];

        for (const s of sliders) {
            const row = document.createElement('div');
            row.className = 'spinoff-control-row';

            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = this._selections.global.clipping;
            cb.className = 'spinoff-checkbox';
            row.appendChild(cb);

            const label = document.createElement('span');
            label.style.cssText = 'color: #aaa; min-width: 50px; font-size: 11px;';
            label.textContent = s.label;
            row.appendChild(label);

            const sliderEl = document.createElement('input');
            sliderEl.type = 'range';
            sliderEl.className = 'spinoff-slider';
            sliderEl.min = s.min;
            sliderEl.max = s.max;
            sliderEl.step = 0.1;
            sliderEl.value = s.value;
            sliderEl.style.cssText = 'flex: 1; max-width: 120px; accent-color: #4fc3f7; cursor: pointer;';

            const valSpan = document.createElement('span');
            valSpan.style.cssText = 'color: #4fc3f7; font-size: 10px; min-width: 55px; text-align: right;';
            valSpan.textContent = parseFloat(sliderEl.value).toFixed(1) + '\u00b0';

            sliderEl.addEventListener('input', () => {
                const v = parseFloat(sliderEl.value);
                valSpan.textContent = v.toFixed(1) + '\u00b0';
                this._interactingControl = sliderEl;
                this._applyClippingValue(s.key, v);
            });
            sliderEl.addEventListener('pointerup', () => {
                this._interactingControl = null;
            });
            sliderEl.addEventListener('mouseleave', () => {
                this._interactingControl = null;
            });

            row.appendChild(sliderEl);
            row.appendChild(valSpan);
            clipGroup.appendChild(row);

            this._globalControls.set(`clip_${s.key}`, {
                element: sliderEl,
                valueSpan: valSpan,
                type: 'slider',
                clipKey: s.key,
            });
        }
    }

    /**
     * Apply a clipping value change to APP.clipping and update uniforms.
     */
    _applyClippingValue(key, value) {
        const app = this.appRef;
        if (!app?.clipping) return;

        switch (key) {
            case 'west':
                app.clipping.userWest = value;
                break;
            case 'east':
                app.clipping.userEast = value;
                break;
            case 'south':
                app.clipping.userSouth = value;
                break;
            case 'north':
                app.clipping.userNorth = value;
                break;
        }

        // Sync to ControlPanel sliders
        const cpLabels = {
            west: 'West (\u00b0)',
            east: 'East (\u00b0)',
            south: 'South (\u00b0)',
            north: 'North (\u00b0)',
        };
        if (app.controlPanel && cpLabels[key]) {
            app.controlPanel.setValue(cpLabels[key], value);
        }

        // Update clipping uniforms if the function exists
        if (typeof app.updateClippingUniforms === 'function') {
            app.updateClippingUniforms();
        }
    }

    _buildGlobalCamera(parent, app) {
        const row = document.createElement('div');
        row.className = 'spinoff-control-row';

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = this._selections.global.camera;
        cb.className = 'spinoff-checkbox';
        cb.addEventListener('change', () => {
            this._selections.global.camera = cb.checked;
        });
        row.appendChild(cb);

        const label = document.createElement('span');
        label.style.cssText = 'color: #aaa; min-width: 100px; font-size: 11px;';
        label.textContent = 'Camera';
        row.appendChild(label);

        const valSpan = document.createElement('span');
        valSpan.style.cssText = 'color: #4fc3f7; font-size: 10px; margin-left: auto;';
        if (app?.camera) {
            const p = app.camera.position;
            valSpan.textContent = `x:${p.x.toFixed(2)} y:${p.y.toFixed(2)} z:${p.z.toFixed(2)}`;
        } else {
            valSpan.textContent = '\u2014';
        }
        row.appendChild(valSpan);
        parent.appendChild(row);

        this._globalControls.set('camera', { element: valSpan, type: 'camera' });
    }

    // ========================================================================
    // ABOUT SECTION
    // ========================================================================

    _buildAboutSection() {
        const { body } = this._createExpandableSection('ABOUT', false);

        // Title input
        const titleLabel = document.createElement('div');
        titleLabel.style.cssText = 'color: #888; font-size: 11px; margin-bottom: 4px; padding: 0 4px;';
        titleLabel.textContent = 'Spin-off Title';
        body.appendChild(titleLabel);

        const titleInput = document.createElement('input');
        titleInput.type = 'text';
        titleInput.className = 'spinoff-input';
        titleInput.value = this._selections.about.title;
        titleInput.placeholder = 'Enter spin-off title...';
        titleInput.addEventListener('input', () => {
            this._selections.about.title = titleInput.value;
        });
        body.appendChild(titleInput);

        // Credits textarea
        const creditsLabel = document.createElement('div');
        creditsLabel.style.cssText = 'color: #888; font-size: 11px; margin: 8px 0 4px; padding: 0 4px;';
        creditsLabel.textContent = 'Credits / About Text';
        body.appendChild(creditsLabel);

        const creditsArea = document.createElement('textarea');
        creditsArea.className = 'spinoff-textarea';
        creditsArea.rows = 4;
        creditsArea.value = this._selections.about.credits;
        creditsArea.placeholder = 'Enter credits, authors, acknowledgments...';
        creditsArea.addEventListener('input', () => {
            this._selections.about.credits = creditsArea.value;
        });
        body.appendChild(creditsArea);
    }

    // ========================================================================
    // BIDIRECTIONAL SYNC LOOP
    // ========================================================================

    /**
     * Start the rAF sync loop that reads back values from datasets and APP
     * and updates SpinoffPanel controls when they differ from DOM state.
     */
    _startSyncLoop() {
        if (this._syncRAF) return; // already running

        const tick = () => {
            if (!this.visible) {
                this._syncRAF = null;
                return;
            }

            this._syncFromDatasets();
            this._syncFromGlobals();

            this._syncRAF = requestAnimationFrame(tick);
        };

        this._syncRAF = requestAnimationFrame(tick);
    }

    /**
     * Stop the sync loop.
     */
    _stopSyncLoop() {
        if (this._syncRAF) {
            cancelAnimationFrame(this._syncRAF);
            this._syncRAF = null;
        }
    }

    /**
     * Read current values from each dataset's visualization and update DOM controls.
     */
    _syncFromDatasets() {
        const focused = document.activeElement;

        for (const [controlKey, ctrl] of this._liveControls) {
            const { element, type, entry, dataset, formatter, valueSpan, formatDate } = ctrl;
            if (!dataset || !entry) continue;

            // Skip syncing if the user is actively interacting with this control
            if (element === focused || element === this._interactingControl) continue;

            const currentValue = readValue(dataset, entry.valueKey, entry.default);

            switch (type) {
                case 'slider': {
                    const dsVal = typeof currentValue === 'number' ? currentValue : parseFloat(currentValue);
                    if (isNaN(dsVal)) break;
                    element.value = dsVal;
                    if (valueSpan && formatter) {
                        valueSpan.textContent = formatter(dsVal);
                    } else if (valueSpan) {
                        valueSpan.textContent = dsVal.toFixed(2);
                    }
                    break;
                }
                case 'dropdown': {
                    if (element.value !== String(currentValue)) {
                        element.value = String(currentValue);
                    }
                    break;
                }
                case 'checkbox': {
                    const expected = !!currentValue;
                    if (element.checked !== expected) {
                        element.checked = expected;
                        // Update the status span sibling
                        const statusSpan = element.nextElementSibling;
                        if (statusSpan) statusSpan.textContent = expected ? 'On' : 'Off';
                    }
                    break;
                }
                case 'dateRange': {
                    if (Array.isArray(currentValue) && formatDate) {
                        const text = `${formatDate(currentValue[0])} \u2013 ${formatDate(currentValue[1])}`;
                        if (element.textContent !== text) {
                            element.textContent = text;
                        }
                    }
                    break;
                }
                // colorRamp: nothing to sync (button only)
            }
        }
    }

    /**
     * Read current global state (projection, clipping, camera) and update DOM.
     */
    _syncFromGlobals() {
        const app = this.appRef;
        if (!app) return;
        const focused = document.activeElement;

        // Projection
        const projCtrl = this._globalControls.get('projection');
        if (projCtrl && projCtrl.element && projCtrl.element !== focused) {
            const current = app.currentProjection || 'planar';
            if (projCtrl.element.value !== current) {
                projCtrl.element.value = current;
            }
        }

        // Clipping sliders
        const clipMap = {
            clip_west: app.clipping?.userWest,
            clip_east: app.clipping?.userEast,
            clip_south: app.clipping?.userSouth,
            clip_north: app.clipping?.userNorth,
        };
        for (const [key, value] of Object.entries(clipMap)) {
            const ctrl = this._globalControls.get(key);
            if (!ctrl || value === undefined) continue;
            // Skip if user is interacting with this slider
            if (ctrl.element === focused || ctrl.element === this._interactingControl) continue;
            ctrl.element.value = value;
            if (ctrl.valueSpan) {
                ctrl.valueSpan.textContent = value.toFixed(1) + '\u00b0';
            }
        }

        // Per-dataset clipping sliders (those with getAppValue function)
        for (const [key, ctrl] of this._globalControls) {
            if (!ctrl.getAppValue) continue;
            if (ctrl.element === focused || ctrl.element === this._interactingControl) continue;
            const value = ctrl.getAppValue();
            if (value === undefined) continue;
            ctrl.element.value = value;
            if (ctrl.valueSpan) {
                ctrl.valueSpan.textContent = value.toFixed(ctrl.decimals ?? 1) + (ctrl.unit || '');
            }
        }

        // Camera position (read-only)
        const camCtrl = this._globalControls.get('camera');
        if (camCtrl && app.camera) {
            const p = app.camera.position;
            camCtrl.element.textContent = `x:${p.x.toFixed(2)} y:${p.y.toFixed(2)} z:${p.z.toFixed(2)}`;
        }
    }

    /**
     * Push a value change from SpinoffPanel into the ControlPanel's matching control.
     */
    _syncToControlPanel(labelName, value) {
        const app = this.appRef;
        if (!app?.controlPanel) return;
        app.controlPanel.setValue(labelName, value);
    }

    // ========================================================================
    // CONFIG OUTPUT
    // ========================================================================

    /**
     * Get the current spin-off configuration
     * @returns {Object} Structured config for Phase 3 generation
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
                    value: readValue(ds, c.valueKey, c.default),
                })),
                dataSource: ds.dataSource,
            };
        });

        return {
            datasets,
            globalSettings: {
                ...this._selections.global,
                projection: this.appRef?.currentProjection || 'planar',
                clipping: {
                    west: this.appRef?.clipping?.userWest ?? -180,
                    east: this.appRef?.clipping?.userEast ?? 180,
                    south: this.appRef?.clipping?.userSouth ?? -90,
                    north: this.appRef?.clipping?.userNorth ?? 90,
                },
                camera: this.appRef?.camera
                    ? {
                          x: this.appRef.camera.position.x,
                          y: this.appRef.camera.position.y,
                          z: this.appRef.camera.position.z,
                      }
                    : null,
            },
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
            .spinoff-section-header:hover {
                background: rgba(79, 195, 247, 0.05);
                border-radius: 3px;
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
                flex-shrink: 0;
            }

            .spinoff-expand-arrow {
                transition: transform 0.2s;
            }

            .spinoff-slider {
                -webkit-appearance: auto;
                height: 4px;
            }

            .spinoff-slider::-webkit-slider-thumb {
                cursor: pointer;
            }

            .spinoff-select:focus {
                outline: none;
                border-color: #4fc3f7;
            }

            .spinoff-input, .spinoff-textarea {
                width: calc(100% - 8px);
                padding: 6px 10px;
                margin: 0 4px;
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

            .spinoff-control-label {
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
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
        this._startSyncLoop();
        log.info('SpinoffPanel shown');
    }

    hide() {
        this.panel.style.display = 'none';
        this.visible = false;
        this._stopSyncLoop();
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
        this._stopSyncLoop();
        this._liveControls.clear();
        this._globalControls.clear();
        this._bridges.clear();
        if (this.panel && this.panel.parentNode) {
            this.panel.parentNode.removeChild(this.panel);
        }
        log.info('SpinoffPanel disposed');
    }
}

export default SpinoffPanel;
