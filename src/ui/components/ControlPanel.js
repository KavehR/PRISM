/**
 * @module ControlPanel
 * @description PRISM-styled control panel replacing lil-gui
 *
 * Features:
 * - Collapsible folders/sections
 * - Sliders, dropdowns, toggles, buttons
 * - Real-time value updates
 * - Event-driven value changes
 *
 * @example
 * import { ControlPanel } from './ControlPanel.js';
 *
 * const panel = new ControlPanel({ title: 'Controls', width: 320 });
 *
 * const vizFolder = panel.addFolder('Visualization');
 * vizFolder.addDropdown('mode', ['Planar', 'Spherical'], 'Planar', (v) => console.log(v));
 * vizFolder.addSlider('opacity', 0, 1, 0.01, 1.0, (v) => console.log(v));
 * vizFolder.addToggle('coastlines', true, (v) => console.log(v));
 *
 * panel.mount(document.body);
 *
 * @license MIT
 */

import { eventBus } from '../../utils/EventBus.js';
import { createLogger } from '../../utils/Logger.js';
import { historyManager } from '../../history/HistoryManager.js';
import { SliderCommand } from '../../history/commands/SliderCommand.js';
import { ToggleCommand } from '../../history/commands/ToggleCommand.js';
import { stripFormattedDisplay } from '../Formatters.js';
import { DropdownCommand } from '../../history/commands/DropdownCommand.js';

const log = createLogger('ControlPanel');

// ============================================================================
// CONTROL PANEL EVENTS
// ============================================================================

export const ControlPanelEvents = {
    VALUE_CHANGE: 'controlpanel:valueChange',
    FOLDER_TOGGLE: 'controlpanel:folderToggle',
};

// ============================================================================
// CONTROL PANEL CLASS
// ============================================================================

export class ControlPanel {
    /**
     * Create a ControlPanel
     * @param {Object} [options={}]
     * @param {string} [options.title='Controls'] - Panel title
     * @param {number} [options.width=300] - Panel width
     * @param {string} [options.position='right'] - 'left' or 'right'
     */
    constructor(options = {}) {
        this.options = {
            title: options.title || 'Controls',
            width: options.width || 300,
            position: options.position || 'right',
        };

        this.element = null;
        this.contentElement = null;
        this.folders = new Map();
        this.controls = new Map();
        this.values = {};

        // Dockable panel interface
        this.panelId = 'control-panel';
        this.dockWidth = this.options.width;
        this.dockHeight = 300;
        this.minWidth = 220;
        this.minHeight = 150;

        this._createElement();

        // Expose interface
        this.panelElement = this.element;
    }

    /**
     * Create panel DOM
     * @private
     */
    _createElement() {
        this.element = document.createElement('div');
        this.element.className = 'prism-control-panel';
        this.element.style.cssText = `
            position: fixed;
            top: 28px;
            ${this.options.position}: 0;
            width: ${this.options.width}px;
            height: calc(100vh - 52px);
            background: rgba(20, 20, 35, 0.95);
            border: 1px solid #333355;
            overflow-y: auto;
            overflow-x: hidden;
            font-family: 'Play', sans-serif;
            font-size: 12px;
            color: #e0e0e0;
            z-index: 1000;
            backdrop-filter: blur(10px);
            will-change: transform;
            transform: translateZ(0);
            isolation: isolate;
            box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4);
        `;

        // Header (draggable title bar)
        const header = document.createElement('div');
        header.className = 'prism-panel-header';
        header.style.cssText = `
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
        `;
        header.innerHTML = `<span>${this.options.title}</span>`;
        this.element.appendChild(header);
        this.headerElement = header;

        // Content area — global (always visible) controls go here
        this.contentElement = document.createElement('div');
        this.contentElement.className = 'prism-panel-content';
        this.contentElement.style.cssText = `padding: 0;`;
        this.element.appendChild(this.contentElement);

        // Dataset content area — schema-driven per-dataset controls go here
        this.datasetContentElement = document.createElement('div');
        this.datasetContentElement.className = 'prism-panel-dataset-content';
        this.datasetContentElement.style.cssText = `padding: 0;`;
        this.element.appendChild(this.datasetContentElement);

        // Add CSS for controls
        this._injectStyles();
    }

    /**
     * Inject CSS styles
     * @private
     */
    _injectStyles() {
        if (document.getElementById('prism-control-panel-styles')) return;

        const style = document.createElement('style');
        style.id = 'prism-control-panel-styles';
        style.textContent = `
            .prism-panel-folder {
                border-bottom: 1px solid #252540;
            }
            .prism-folder-header {
                display: flex;
                align-items: center;
                padding: 10px 15px;
                background: rgba(40, 40, 60, 0.5);
                cursor: pointer;
                user-select: none;
                transition: background 0.15s;
            }
            .prism-folder-header:hover {
                background: rgba(50, 50, 70, 0.7);
            }
            .prism-folder-arrow {
                margin-right: 8px;
                font-size: 10px;
                transition: transform 0.2s;
                color: #888;
            }
            .prism-folder-header.open .prism-folder-arrow {
                transform: rotate(90deg);
            }
            .prism-folder-title {
                flex: 1;
                color: #aaaaff;
            }
            .prism-folder-content {
                max-height: 0;
                overflow: hidden;
                transition: max-height 0.3s ease;
                background: rgba(25, 25, 40, 0.5);
            }
            .prism-folder-content.open {
                max-height: 2000px;
                overflow: visible;
            }
            .prism-control-row {
                display: flex;
                align-items: center;
                padding: 8px 20px 8px 10px; /* extra right padding keeps values from scrollbar */
                border-bottom: 1px solid rgba(50, 50, 70, 0.5);
            }
            .prism-control-row:last-child {
                border-bottom: none;
            }
            .prism-control-label {
                flex: 0 0 auto;
                min-width: 80px;
                max-width: 120px;
                margin-right: 8px;
                color: #b0b0c0;
                font-size: 11px;
            }
            .prism-control-widget {
                flex: 1;
                display: flex;
                align-items: center;
                gap: 8px;
            }
            .prism-slider {
                flex: 1;
                -webkit-appearance: none;
                height: 4px;
                background: #333355;
                border-radius: 2px;
                outline: none;
            }
            .prism-slider::-webkit-slider-thumb {
                -webkit-appearance: none;
                width: 14px;
                height: 14px;
                background: #4fc3f7;
                border-radius: 50%;
                cursor: pointer;
                transition: background 0.15s;
            }
            .prism-slider::-webkit-slider-thumb:hover {
                background: #81d4fa;
            }
            .prism-slider-value {
                min-width: 40px;
                flex-shrink: 0;
                text-align: right;
                font-family: monospace;
                font-size: 11px;
                color: #4fc3f7;
            }
            .prism-dropdown {
                flex: 1;
                padding: 5px 8px;
                background: #252540;
                border: 1px solid #333355;
                border-radius: 3px;
                color: #e0e0e0;
                font-family: 'Play', sans-serif;
                font-size: 11px;
                cursor: pointer;
                outline: none;
            }
            .prism-dropdown:hover {
                border-color: #4fc3f7;
            }
            .prism-dropdown:focus {
                border-color: #4fc3f7;
                box-shadow: 0 0 0 2px rgba(79, 195, 247, 0.2);
            }
            .prism-toggle {
                position: relative;
                width: 36px;
                height: 18px;
                background: #333355;
                border-radius: 9px;
                cursor: pointer;
                transition: background 0.2s;
            }
            .prism-toggle.active {
                background: #4fc3f7;
            }
            .prism-toggle-knob {
                position: absolute;
                top: 2px;
                left: 2px;
                width: 14px;
                height: 14px;
                background: #fff;
                border-radius: 50%;
                transition: left 0.2s;
            }
            .prism-toggle.active .prism-toggle-knob {
                left: 20px;
            }
            .prism-button {
                flex: 1;
                padding: 6px 12px;
                background: #3a3a5c;
                border: 1px solid #4a4a6a;
                border-radius: 3px;
                color: #e0e0e0;
                font-family: 'Play', sans-serif;
                font-size: 11px;
                cursor: pointer;
                transition: all 0.15s;
            }
            .prism-button:hover {
                background: #4a4a6a;
                border-color: #5a5a7a;
            }
            .prism-button:active {
                background: #5a5a7a;
            }
            .prism-button.primary {
                background: #0288d1;
                border-color: #0288d1;
            }
            .prism-button.primary:hover {
                background: #039be5;
            }
            .prism-color-input {
                width: 40px;
                height: 24px;
                padding: 0;
                border: 1px solid #333355;
                border-radius: 3px;
                cursor: pointer;
            }
            .prism-number-input {
                width: 60px;
                padding: 4px 6px;
                background: #252540;
                border: 1px solid #333355;
                border-radius: 3px;
                color: #e0e0e0;
                font-family: monospace;
                font-size: 11px;
                text-align: right;
            }
            .prism-number-input:focus {
                outline: none;
                border-color: #4fc3f7;
            }
        `;
        document.head.appendChild(style);
    }

    /**
     * Add a folder/section
     * @param {string} title - Folder title
     * @param {boolean} [open=true] - Initially open
     * @returns {ControlFolder}
     */
    addFolder(title, open = false) {
        const folder = new ControlFolder(this, title, open);
        this.contentElement.appendChild(folder.element);
        this.folders.set(title, folder);
        return folder;
    }

    /**
     * Add a folder to the dataset content zone (below global controls).
     * Used by ControlFactory for schema-driven controls.
     * @param {string} title - Folder title
     * @param {boolean} [open=true] - Initially open
     * @returns {ControlFolder}
     */
    addDatasetFolder(title, open = false) {
        const folder = new ControlFolder(this, title, open);
        this.datasetContentElement.appendChild(folder.element);
        this.folders.set(title, folder);
        return folder;
    }

    /**
     * Get a folder by title
     * @param {string} title
     * @returns {ControlFolder|undefined}
     */
    getFolder(title) {
        return this.folders.get(title);
    }

    /**
     * Get all current values
     * @returns {Object}
     */
    getValues() {
        return { ...this.values };
    }

    /**
     * Set a value programmatically
     * @param {string} name - Control name
     * @param {any} value - New value
     */
    setValue(name, value) {
        this.values[name] = value;
        const control = this.controls.get(name);
        if (control && control.update) {
            control.update(value);
        }
    }

    /**
     * Set slider range (min/max) dynamically
     * @param {string} name - Slider name
     * @param {number} min - New minimum value
     * @param {number} max - New maximum value
     * @param {number} [value] - Optional new value (clamped to range)
     */
    setSliderRange(name, min, max, value) {
        const control = this.controls.get(name);
        if (control && control.type === 'slider' && control.element) {
            const slider = control.element;
            slider.min = min;
            slider.max = max;
            // Adapt step to fit the new range (~100 positions minimum)
            const range = max - min;
            if (range > 0 && parseFloat(slider.step) > range / 10) {
                slider.step = range / 100;
            }

            // Update current value if provided, or clamp existing value
            if (value !== undefined) {
                slider.value = Math.max(min, Math.min(max, value));
                this.values[name] = parseFloat(slider.value);
                if (control.update) control.update(parseFloat(slider.value));
            } else {
                // Clamp current value to new range
                const currentValue = parseFloat(slider.value);
                const clampedValue = Math.max(min, Math.min(max, currentValue));
                if (clampedValue !== currentValue) {
                    slider.value = clampedValue;
                    this.values[name] = clampedValue;
                    if (control.update) control.update(clampedValue);
                }
            }
        }
    }

    /**
     * Mount panel to DOM
     * @param {HTMLElement} container
     */
    mount(container) {
        container.appendChild(this.element);
        log.info('ControlPanel mounted');
    }

    /**
     * Show panel
     */
    show() {
        this.element.style.display = 'block';
    }

    /**
     * Hide panel
     */
    hide() {
        this.element.style.display = 'none';
    }

    /**
     * Toggle visibility
     */
    toggle() {
        if (this.element.style.display === 'none') {
            this.show();
        } else {
            this.hide();
        }
    }

    /**
     * Dispose
     */
    dispose() {
        if (this.element && this.element.parentNode) {
            this.element.parentNode.removeChild(this.element);
        }
        this.folders.clear();
        this.controls.clear();
        log.info('ControlPanel disposed');
    }

    /**
     * Update controls based on dataset visualization settings and aptitudes
     * @param {Object} dataset - The Dataset object to sync with
     */
    updateForDataset(dataset) {
        if (!dataset) {
            log.warn('updateForDataset called with null dataset');
            return;
        }

        log.info(`Updating controls for dataset: ${dataset.name}`);

        const aptitudes = dataset.getVisualizationAptitudes();

        // Update dropdown options that depend on aptitudes
        this._updateDropdownOptions('Render Mode', aptitudes.renderModes);
        this._updateDropdownOptions('Projection', aptitudes.projections);

        // Schema-driven sync: iterate the dataset's control schema and
        // push every saved value into the matching UI control via setValue.
        // This replaces the old manual list (which went stale whenever a
        // control was added) and guarantees ALL controls — including new
        // ones like Interpolation, Resolution, etc. — round-trip correctly.
        const schema = dataset.getControlSchema();
        for (const entry of schema) {
            if (!entry.valueKey || !entry.label) continue;
            const val = this._resolveSchemaValue(dataset, entry.valueKey, entry.default);
            if (val !== undefined && this.controls.has(entry.label)) {
                this.setValue(entry.label, val);
            }
        }

        // Global controls (Projection mode)
        const viz = dataset.visualization;
        if (viz.projection) {
            this.setValue('Projection', viz.projection);
        }

        // Show/hide folders based on aptitudes
        const lassoFolder = this.getFolder('Lasso Tool');
        if (lassoFolder) {
            lassoFolder.element.style.display = aptitudes.supportsLasso ? '' : 'none';
        }

        // Sync clipping values if supported
        if (aptitudes.supportsClipping && dataset.clipping) {
            const clip = dataset.clipping;
            if (clip.geo) {
                this.setValue('West (°)', clip.geo.west);
                this.setValue('East (°)', clip.geo.east);
                this.setValue('South (°)', clip.geo.south);
                this.setValue('North (°)', clip.geo.north);
            }
            if (clip.depth) {
                this.setValue('Top Depth (km)', clip.depth.top);
                this.setValue('Bottom Depth (km)', clip.depth.bottom);
            }
        }

        log.info(`Controls updated for dataset: ${dataset.name} (${dataset.dataSpec})`);
    }

    /**
     * Read a value from a dataset using a dot-path valueKey (e.g. 'visualization.interpolation').
     * Used by the schema-driven updateForDataset sync.
     * @private
     */
    _resolveSchemaValue(dataset, valueKey, defaultValue) {
        if (!valueKey || !dataset) return defaultValue;
        if (valueKey.includes(',')) return defaultValue; // skip vec2 paths
        const parts = valueKey.split('.');
        let obj = dataset;
        for (const p of parts) {
            if (obj == null) return defaultValue;
            obj = obj[p];
        }
        return obj !== undefined ? obj : defaultValue;
    }

    /**
     * Update dropdown options dynamically
     * @param {string} name - Control name
     * @param {Array<string|{value:string,label:string}>} options - New options
     * @private
     */
    _updateDropdownOptions(name, options) {
        const control = this.controls.get(name);
        if (!control || control.type !== 'dropdown') return;

        const select = control.element;
        const currentValue = select.value;

        // Clear existing options
        select.innerHTML = '';

        // Add new options — accept both {value,label} objects and plain strings
        const values = [];
        options.forEach((opt) => {
            const option = document.createElement('option');
            if (typeof opt === 'object' && opt.value !== undefined) {
                option.value = opt.value;
                option.textContent = opt.label || opt.value;
                values.push(opt.value);
            } else {
                option.value = opt;
                option.textContent = opt;
                values.push(opt);
            }
            if (option.value === currentValue) {
                option.selected = true;
            }
            select.appendChild(option);
        });

        // If current value no longer exists, select first option
        if (!values.includes(currentValue) && values.length > 0) {
            select.value = values[0];
        }
    }

    /**
     * Enable or disable a control: a disabled one is greyed and not editable
     * (its value box included), `reason` shows on hovering its row
     * @param {string} name - Control name
     * @param {boolean} enabled - Whether the control should be enabled
     * @param {string} [reason] - Why it is disabled
     */
    setControlEnabled(name, enabled, reason = '') {
        const control = this.controls.get(name);
        const element = control?.element;
        if (!element) return;

        element.disabled = !enabled;
        const row = element.closest?.('.prism-control-row') ?? element;
        const widget = row.querySelector?.('.prism-control-widget') ?? row;
        row.style.opacity = enabled ? '' : '0.5';
        widget.style.pointerEvents = enabled ? '' : 'none';
        if (enabled) row.removeAttribute('title');
        else if (reason) row.title = reason;
    }
}

// ============================================================================
// CONTROL FOLDER CLASS
// ============================================================================

export class ControlFolder {
    constructor(panel, title, open = true) {
        this.panel = panel;
        this.title = title;
        this.isOpen = open;
        this.controls = [];

        this._createElement();
    }

    _createElement() {
        this.element = document.createElement('div');
        this.element.className = 'prism-panel-folder';

        // Header
        this.headerElement = document.createElement('div');
        this.headerElement.className = `prism-folder-header ${this.isOpen ? 'open' : ''}`;
        this.headerElement.innerHTML = `
            <span class="prism-folder-arrow">▶</span>
            <span class="prism-folder-title">${this.title}</span>
        `;
        this.headerElement.addEventListener('click', () => this.toggle());
        this.element.appendChild(this.headerElement);

        this._headerCheckbox = null;
        this._onHeaderCheckboxChange = null;

        // Content
        this.contentElement = document.createElement('div');
        this.contentElement.className = `prism-folder-content ${this.isOpen ? 'open' : ''}`;
        this.element.appendChild(this.contentElement);
    }

    toggle() {
        this.isOpen = !this.isOpen;
        this.headerElement.classList.toggle('open', this.isOpen);
        this.contentElement.classList.toggle('open', this.isOpen);
        eventBus.emit(ControlPanelEvents.FOLDER_TOGGLE, { folder: this.title, open: this.isOpen });
    }

    open() {
        this.isOpen = true;
        this.headerElement.classList.add('open');
        this.contentElement.classList.add('open');
    }

    close() {
        this.isOpen = false;
        this.headerElement.classList.remove('open');
        this.contentElement.classList.remove('open');
    }

    /**
     * Add an enable/disable checkbox to the folder header.
     * @param {boolean} checked - Initial checked state
     * @param {Function} onChange - Callback(checked)
     * @param {Object} [options]
     * @param {string} [options.label] — small prefix label rendered just before the checkbox
     * @param {string} [options.title] — tooltip text for both label + checkbox
     */
    setHeaderCheckbox(checked, onChange, options = {}) {
        if (this._headerCheckbox) return; // already added
        this.headerElement.style.display = 'flex';
        this.headerElement.style.alignItems = 'center';

        // Optional prefix label. Hosts the `margin-left: auto` so the
        // label + checkbox group floats to the right edge of the header.
        if (options.label) {
            const lbl = document.createElement('span');
            lbl.className = 'prism-folder-header-label';
            lbl.textContent = options.label;
            lbl.style.cssText =
                'margin-left: auto; margin-right: 4px; font-size: 11px; color: #9ab; user-select: none;';
            if (options.title) lbl.title = options.title;
            lbl.addEventListener('click', (e) => e.stopPropagation());
            this.headerElement.appendChild(lbl);
            this._headerCheckboxLabel = lbl;
        }

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = checked;
        // Only push the checkbox to the far right when there's no label doing it.
        const cbMarginLeft = options.label ? '0' : 'auto';
        cb.style.cssText = `margin-left: ${cbMarginLeft}; margin-right: 4px; cursor: pointer; accent-color: #4af;`;
        if (options.title) cb.title = options.title;
        cb.addEventListener('click', (e) => e.stopPropagation()); // don't toggle folder
        cb.addEventListener('change', () => {
            if (this._onHeaderCheckboxChange) this._onHeaderCheckboxChange(cb.checked);
        });
        this.headerElement.appendChild(cb);
        this._headerCheckbox = cb;
        this._onHeaderCheckboxChange = onChange;
    }

    /**
     * Update the header checkbox state programmatically (e.g. when switching datasets).
     * @param {boolean} checked
     */
    setHeaderCheckboxValue(checked) {
        if (this._headerCheckbox) this._headerCheckbox.checked = checked;
    }

    /**
     * Add a slider control with history tracking
     */
    addSlider(name, min, max, step, initialValue, onChange, formatter = null, options = {}) {
        const row = this._createRow(name);
        const widget = row.querySelector('.prism-control-widget');

        const slider = document.createElement('input');
        slider.type = 'range';
        slider.className = 'prism-slider';
        slider.min = min;
        slider.max = max;
        slider.step = step;
        slider.value = initialValue;

        // Use custom formatter if provided, otherwise default format
        const formatFn = formatter || ((v) => this._formatValue(v, step));

        const valueDisplay = document.createElement('span');
        valueDisplay.className = 'prism-slider-value';
        valueDisplay.textContent = formatFn(initialValue);
        valueDisplay.title = 'Click to edit value';
        valueDisplay.style.cursor = 'pointer';

        // Click-to-edit: replace span with input on click.
        // If the control has a display parser (e.g. Kelvin/percent), the input
        // accepts the user-visible units and converts back to the raw slider
        // range. Otherwise the input edits the raw slider value directly.
        const displayParser = options.displayParser || null;
        valueDisplay.addEventListener('dblclick', () => {
            const input = document.createElement('input');
            input.type = 'text';
            if (displayParser) {
                input.value = stripFormattedDisplay(formatFn(parseFloat(slider.value)));
            } else {
                input.value = parseFloat(slider.value);
            }
            input.style.cssText = `
                width: 60px; padding: 1px 4px; font-size: 11px;
                background: #252540; border: 1px solid #4fc3f7; border-radius: 2px;
                color: #4fc3f7; font-family: 'Play', monospace; outline: none;
            `;
            valueDisplay.style.display = 'none';
            valueDisplay.parentNode.insertBefore(input, valueDisplay.nextSibling);
            input.focus();
            input.select();

            let editDone = false;

            const applyEdit = () => {
                if (editDone) return;
                editDone = true;
                let v;
                if (displayParser) {
                    v = displayParser(input.value);
                    if (v == null || isNaN(v)) v = parseFloat(slider.value);
                } else {
                    v = parseFloat(input.value);
                    if (isNaN(v)) v = parseFloat(slider.value);
                }
                v = Math.max(min, Math.min(max, v));
                slider.value = v;
                valueDisplay.textContent = formatFn(v);
                valueDisplay.style.display = '';
                if (input.parentNode) input.parentNode.removeChild(input);
                this.panel.values[name] = v;
                if (onChange) onChange(v);
            };

            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') applyEdit();
                if (e.key === 'Escape') {
                    editDone = true;
                    valueDisplay.style.display = '';
                    if (input.parentNode) input.parentNode.removeChild(input);
                }
            });
            input.addEventListener('blur', applyEdit);
        });

        // History tracking state
        let previousValue = initialValue;
        let dragStartValue = initialValue;
        let isDragging = false;

        // Skip history for certain controls (opt-out)
        const skipHistory = options.skipHistory === true;

        slider.addEventListener('mousedown', () => {
            isDragging = true;
            dragStartValue = parseFloat(slider.value);
            if (!skipHistory) {
                historyManager.beginGroup(name);
            }
        });

        slider.addEventListener('input', () => {
            const value = parseFloat(slider.value);
            valueDisplay.textContent = formatFn(value);
            this.panel.values[name] = value;

            // During drag, create individual commands that will be grouped
            if (!skipHistory && isDragging && value !== previousValue) {
                const oldVal = previousValue;
                const newVal = value;
                const cmd = new SliderCommand(
                    `${name}: ${formatFn(oldVal)} -> ${formatFn(newVal)}`,
                    oldVal,
                    newVal,
                    (v) => {
                        slider.value = v;
                        valueDisplay.textContent = formatFn(v);
                        this.panel.values[name] = v;
                        if (onChange) onChange(v);
                    }
                );
                historyManager.execute(cmd);
            } else {
                if (onChange) onChange(value);
            }

            previousValue = value;
            eventBus.emit(ControlPanelEvents.VALUE_CHANGE, { name, value });
        });

        slider.addEventListener('mouseup', () => {
            if (isDragging && !skipHistory) {
                historyManager.endGroup();
            }
            isDragging = false;
        });

        // Handle case where mouse leaves slider while dragging
        slider.addEventListener('mouseleave', (e) => {
            if (e.buttons === 1 && isDragging) {
                const handleGlobalMouseUp = () => {
                    if (!skipHistory) {
                        historyManager.endGroup();
                    }
                    isDragging = false;
                    document.removeEventListener('mouseup', handleGlobalMouseUp);
                };
                document.addEventListener('mouseup', handleGlobalMouseUp);
            }
        });

        widget.appendChild(slider);
        widget.appendChild(valueDisplay);
        this.contentElement.appendChild(row);

        this.panel.values[name] = initialValue;
        this.panel.controls.set(name, {
            type: 'slider',
            element: slider,
            update: (v) => {
                slider.value = v;
                valueDisplay.textContent = formatFn(v);
                previousValue = v; // Update tracking
            },
        });

        return this;
    }

    /**
     * Add a slider with editable number input and history tracking
     * @param {string} name - Control label
     * @param {number} min - Minimum value
     * @param {number} max - Maximum value
     * @param {number} step - Step increment
     * @param {number} initialValue - Initial value
     * @param {Function} onChange - Callback when value changes
     * @param {Object} [options] - Optional callbacks
     * @param {Function} [options.onDragStart] - Called when slider drag starts
     * @param {Function} [options.onDragEnd] - Called when slider drag ends
     * @param {boolean} [options.skipHistory] - Skip history tracking
     * @returns {ControlFolder} this for chaining
     */
    addEditableSlider(name, min, max, step, initialValue, onChange, options = {}) {
        const row = this._createRow(name);
        const widget = row.querySelector('.prism-control-widget');
        widget.style.gap = '4px'; // Reduce gap for editable slider

        const slider = document.createElement('input');
        slider.type = 'range';
        slider.className = 'prism-slider';
        slider.min = min;
        slider.max = max;
        slider.step = step;
        slider.value = initialValue;

        const numberInput = document.createElement('input');
        numberInput.type = 'number';
        numberInput.className = 'prism-number-input';
        numberInput.min = min;
        numberInput.max = max;
        numberInput.step = step;
        numberInput.value = initialValue;
        numberInput.style.cssText =
            'width: 32px; text-align: center; padding: 1px 2px; flex-shrink: 0; font-size: 10px;';

        // History tracking state
        let previousValue = initialValue;
        let isDragging = false;
        const skipHistory = options.skipHistory === true;

        const updateValue = (value, fromSlider = false) => {
            const parsed = parseFloat(value);
            const safe = isNaN(parsed) ? previousValue : parsed;
            value = Math.max(min, Math.min(max, safe));
            slider.value = value;
            numberInput.value = value;
            this.panel.values[name] = value;
            if (onChange) onChange(value);
            eventBus.emit(ControlPanelEvents.VALUE_CHANGE, { name, value });
        };

        // Slider mousedown - start grouping
        slider.addEventListener('mousedown', () => {
            isDragging = true;
            if (!skipHistory) {
                historyManager.beginGroup(name);
            }
            if (options.onDragStart) options.onDragStart();
        });

        slider.addEventListener('input', () => {
            const value = parseFloat(slider.value);
            numberInput.value = value;
            this.panel.values[name] = value;

            // Create command during drag (will be grouped)
            if (!skipHistory && isDragging && value !== previousValue) {
                const oldVal = previousValue;
                const newVal = value;
                const cmd = new SliderCommand(`${name}: ${oldVal} -> ${newVal}`, oldVal, newVal, (v) => {
                    slider.value = v;
                    numberInput.value = v;
                    this.panel.values[name] = v;
                    if (onChange) onChange(v);
                });
                historyManager.execute(cmd);
            } else {
                if (onChange) onChange(value);
            }

            previousValue = value;
            eventBus.emit(ControlPanelEvents.VALUE_CHANGE, { name, value });
        });

        slider.addEventListener('mouseup', () => {
            if (isDragging) {
                if (!skipHistory) historyManager.endGroup();
                if (options.onDragEnd) options.onDragEnd();
            }
            isDragging = false;
        });

        // Handle mouse leaving slider while dragging
        slider.addEventListener('mouseleave', (e) => {
            if (e.buttons === 1 && isDragging) {
                const handleGlobalMouseUp = () => {
                    if (!skipHistory) historyManager.endGroup();
                    if (options.onDragEnd) options.onDragEnd();
                    isDragging = false;
                    document.removeEventListener('mouseup', handleGlobalMouseUp);
                };
                document.addEventListener('mouseup', handleGlobalMouseUp);
            }
        });

        // Number input change - single command (no grouping)
        numberInput.addEventListener('change', () => {
            const parsed = parseFloat(numberInput.value);
            const safe = isNaN(parsed) ? previousValue : parsed;
            const value = Math.max(min, Math.min(max, safe));
            if (!skipHistory && value !== previousValue) {
                const oldVal = previousValue;
                const cmd = new SliderCommand(`${name}: ${oldVal} -> ${value}`, oldVal, value, (v) => {
                    slider.value = v;
                    numberInput.value = v;
                    this.panel.values[name] = v;
                    if (onChange) onChange(v);
                });
                historyManager.execute(cmd);
                previousValue = value;
            } else {
                updateValue(value);
                previousValue = value;
            }
        });

        numberInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                numberInput.blur();
            }
        });

        widget.appendChild(slider);
        widget.appendChild(numberInput);
        this.contentElement.appendChild(row);

        this.panel.values[name] = initialValue;
        this.panel.controls.set(name, {
            type: 'editableSlider',
            element: slider,
            update: (v) => {
                slider.value = v;
                numberInput.value = v;
                previousValue = v;
            },
        });

        return this;
    }

    /**
     * Add a dropdown control with history tracking
     * @param {string} name - Control label
     * @param {Array} options - Dropdown options
     * @param {string} initialValue - Initial selection
     * @param {Function} onChange - Callback when value changes
     * @param {Object} [opts] - Additional options
     * @param {boolean} [opts.skipHistory] - Skip history tracking
     */
    addDropdown(name, options, initialValue, onChange, opts = {}) {
        const row = this._createRow(name);
        const widget = row.querySelector('.prism-control-widget');

        const select = document.createElement('select');
        select.className = 'prism-dropdown';

        options.forEach((opt) => {
            const option = document.createElement('option');
            if (typeof opt === 'object') {
                option.value = opt.value;
                option.textContent = opt.label;
            } else {
                option.value = opt;
                option.textContent = opt;
            }
            if (option.value === initialValue || opt === initialValue) {
                option.selected = true;
            }
            select.appendChild(option);
        });

        // History tracking
        let previousValue = initialValue;
        const skipHistory = opts.skipHistory === true;

        select.addEventListener('change', () => {
            const value = select.value;
            this.panel.values[name] = value;

            if (!skipHistory && value !== previousValue) {
                const oldVal = previousValue;
                const cmd = new DropdownCommand(`${name}: ${oldVal} -> ${value}`, oldVal, value, (v) => {
                    select.value = v;
                    this.panel.values[name] = v;
                    if (onChange) onChange(v);
                });
                historyManager.execute(cmd);
            } else {
                if (onChange) onChange(value);
            }

            previousValue = value;
            eventBus.emit(ControlPanelEvents.VALUE_CHANGE, { name, value });
        });

        widget.appendChild(select);
        this.contentElement.appendChild(row);

        this.panel.values[name] = initialValue;
        this.panel.controls.set(name, {
            type: 'dropdown',
            element: select,
            update: (v) => {
                select.value = v;
                previousValue = v;
            },
        });

        return this;
    }

    /**
     * Add a toggle control with history tracking
     * @param {string} name - Control label
     * @param {boolean} initialValue - Initial state
     * @param {Function} onChange - Callback when value changes
     * @param {Object} [opts] - Additional options
     * @param {boolean} [opts.skipHistory] - Skip history tracking
     */
    addToggle(name, initialValue, onChange, opts = {}) {
        const row = this._createRow(name);
        const widget = row.querySelector('.prism-control-widget');

        const toggle = document.createElement('div');
        toggle.className = `prism-toggle ${initialValue ? 'active' : ''}`;
        toggle.innerHTML = '<div class="prism-toggle-knob"></div>';

        // History tracking
        let previousValue = initialValue;
        const skipHistory = opts.skipHistory === true;

        toggle.addEventListener('click', () => {
            const active = toggle.classList.toggle('active');
            this.panel.values[name] = active;

            if (!skipHistory) {
                const oldVal = previousValue;
                const cmd = new ToggleCommand(`${name}: ${active ? 'ON' : 'OFF'}`, oldVal, active, (v) => {
                    toggle.classList.toggle('active', v);
                    this.panel.values[name] = v;
                    if (onChange) onChange(v);
                });
                historyManager.execute(cmd);
            } else {
                if (onChange) onChange(active);
            }

            previousValue = active;
            eventBus.emit(ControlPanelEvents.VALUE_CHANGE, { name, value: active });
        });

        widget.appendChild(toggle);

        // Make the label clickable to toggle as well
        const label = row.querySelector('.prism-control-label');
        if (label) {
            label.style.cursor = 'pointer';
            label.addEventListener('click', () => toggle.click());
        }

        this.contentElement.appendChild(row);

        this.panel.values[name] = initialValue;
        this.panel.controls.set(name, {
            type: 'toggle',
            element: toggle,
            update: (v) => {
                toggle.classList.toggle('active', v);
                previousValue = v;
            },
        });

        return this;
    }

    /**
     * Add a button
     */
    addButton(label, onClick, primary = false) {
        const row = document.createElement('div');
        row.className = 'prism-control-row';
        row.style.justifyContent = 'center';

        const button = document.createElement('button');
        button.className = `prism-button ${primary ? 'primary' : ''}`;
        button.textContent = label;
        button.addEventListener('click', onClick);

        row.appendChild(button);
        this.contentElement.appendChild(row);

        return this;
    }

    /**
     * Add a color picker
     */
    addColor(name, initialValue, onChange) {
        const row = this._createRow(name);
        const widget = row.querySelector('.prism-control-widget');

        const input = document.createElement('input');
        input.type = 'color';
        input.className = 'prism-color-input';
        input.value = initialValue;

        input.addEventListener('input', () => {
            const value = input.value;
            this.panel.values[name] = value;
            if (onChange) onChange(value);
            eventBus.emit(ControlPanelEvents.VALUE_CHANGE, { name, value });
        });

        widget.appendChild(input);
        this.contentElement.appendChild(row);

        this.panel.values[name] = initialValue;
        this.panel.controls.set(name, {
            type: 'color',
            element: input,
            update: (v) => {
                input.value = v;
            },
        });

        return this;
    }

    /**
     * Add a number input
     */
    addNumber(name, min, max, step, initialValue, onChange) {
        const row = this._createRow(name);
        const widget = row.querySelector('.prism-control-widget');

        const input = document.createElement('input');
        input.type = 'number';
        input.className = 'prism-number-input';
        input.min = min;
        input.max = max;
        input.step = step;
        input.value = initialValue;

        input.addEventListener('change', () => {
            let value = parseFloat(input.value);
            value = Math.max(min, Math.min(max, value));
            input.value = value;
            this.panel.values[name] = value;
            if (onChange) onChange(value);
            eventBus.emit(ControlPanelEvents.VALUE_CHANGE, { name, value });
        });

        widget.appendChild(input);
        this.contentElement.appendChild(row);

        this.panel.values[name] = initialValue;
        this.panel.controls.set(name, {
            type: 'number',
            element: input,
            update: (v) => {
                input.value = v;
            },
        });

        return this;
    }

    /**
     * Add a vec2 slider (two sliders for min/max or west/east etc.)
     * @param {string} name - Control ID
     * @param {string} label - Display label
     * @param {number} min - Range minimum
     * @param {number} max - Range maximum
     * @param {number} step - Step increment
     * @param {Array<number>} initialValues - [minVal, maxVal]
     * @param {Function} onChange - Callback([minVal, maxVal])
     * @param {Object} [opts] - { formatter, labels: [string, string] }
     * @returns {ControlFolder} this
     */
    addVec2Slider(name, label, min, max, step, initialValues, onChange, opts = {}) {
        const formatFn = opts.formatter || ((v) => this._formatValue(v, step));
        const labels = opts.labels || ['Min', 'Max'];
        const values = [...initialValues];

        // Create a sub-label row
        const headerRow = document.createElement('div');
        headerRow.className = 'prism-control-row';
        headerRow.style.paddingBottom = '2px';
        const headerLabel = document.createElement('div');
        headerLabel.className = 'prism-control-label';
        headerLabel.textContent = label;
        headerLabel.style.fontWeight = 'bold';
        headerLabel.style.color = '#aaaaff';
        headerLabel.style.fontSize = '10px';
        headerRow.appendChild(headerLabel);
        this.contentElement.appendChild(headerRow);

        const createSliderRow = (subLabel, idx) => {
            const row = this._createRow(subLabel);
            const widget = row.querySelector('.prism-control-widget');

            const slider = document.createElement('input');
            slider.type = 'range';
            slider.className = 'prism-slider';
            slider.min = min;
            slider.max = max;
            slider.step = step;
            slider.value = values[idx];

            const valueDisplay = document.createElement('span');
            valueDisplay.className = 'prism-slider-value';
            valueDisplay.textContent = formatFn(values[idx]);

            slider.addEventListener('input', () => {
                values[idx] = parseFloat(slider.value);
                valueDisplay.textContent = formatFn(values[idx]);
                this.panel.values[`${name}_${idx}`] = values[idx];
                if (onChange) onChange([...values]);
            });

            widget.appendChild(slider);
            widget.appendChild(valueDisplay);
            this.contentElement.appendChild(row);

            // Register control for programmatic updates
            this.panel.controls.set(`${name}_${idx}`, {
                type: 'slider',
                element: slider,
                update: (v) => {
                    slider.value = v;
                    values[idx] = v;
                    valueDisplay.textContent = formatFn(v);
                },
            });
            this.panel.values[`${name}_${idx}`] = values[idx];
        };

        createSliderRow(labels[0], 0);
        createSliderRow(labels[1], 1);

        return this;
    }

    /**
     * Add a separator
     */
    addSeparator() {
        const sep = document.createElement('div');
        sep.style.cssText = 'height: 1px; background: #333355; margin: 8px 15px;';
        this.contentElement.appendChild(sep);
        return this;
    }

    /**
     * Add a label/text
     */
    addLabel(text) {
        const label = document.createElement('div');
        label.style.cssText =
            'padding: 8px 15px; color: #888; font-size: 10px; text-transform: uppercase; letter-spacing: 1px;';
        label.textContent = text;
        this.contentElement.appendChild(label);
        return this;
    }

    _createRow(name) {
        const row = document.createElement('div');
        row.className = 'prism-control-row';

        const label = document.createElement('div');
        label.className = 'prism-control-label';
        label.textContent = name;

        const widget = document.createElement('div');
        widget.className = 'prism-control-widget';

        row.appendChild(label);
        row.appendChild(widget);

        return row;
    }

    _formatValue(value, step) {
        if (step >= 1) {
            return Math.round(value).toString();
        }
        const decimals = step.toString().split('.')[1]?.length || 0;
        return value.toFixed(decimals);
    }
}

export default ControlPanel;
