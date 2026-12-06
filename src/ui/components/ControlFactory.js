/**
 * ControlFactory.js - Schema-driven control generation
 *
 * Reads a control schema (from Dataset.getControlSchema()) and auto-generates
 * ControlPanel folders/widgets. Bridges connect control value changes to
 * app-specific logic (renderers, uniforms, etc.). Places the registered
 * control sections under them (showSections).
 *
 * @license MIT
 */

import { projectHistory, rowOf, rowsLabel } from '../../history/ProjectHistory.js';
import { typeRegistry } from '../../types/TypeRegistry.js';
import { createLogger } from '../../utils/Logger.js';
import { FORMATTERS, resolveFormatter, resolveDisplayParser } from '../Formatters.js';

const log = createLogger('ControlFactory');

/** A schema colour (THREE-style 0x number) as the colour widget takes it ('#ffd95a') */
const toHexString = (v) => {
    if (typeof v === 'string') return v.startsWith('#') ? v : `#${v}`;
    const n = Number(v);
    if (!Number.isFinite(n)) return '#ffffff';
    return '#' + (n & 0xffffff).toString(16).padStart(6, '0');
};

/** The widget's colour as the bridge takes it (a number) */
const colorValue = (hex) => {
    const n = parseInt(String(hex).replace('#', ''), 16);
    return Number.isFinite(n) ? n : hex;
};

export class ControlFactory {
    /**
     * @param {import('./ControlPanel.js').ControlPanel} panel
     */
    constructor(panel) {
        this.panel = panel;
        /** @type {Set<string>} Folder titles created by schema (for selective clearing) */
        this._schemaFolders = new Set();
        /** @type {Map<string, any>} controlId → widget reference */
        this._schemaControls = new Map();
        /** @type {Array<{id: string, row: HTMLElement, rules: Object}>} */
        this._visibilityRules = [];
        /** @type {Map<string, Object>} control section id → the section as built */
        this._sections = new Map();
    }

    /**
     * Build UI controls from a schema array.
     * @param {Array<Object>} schema - From Dataset.getControlSchema()
     * @param {Object} dataset - The Dataset instance (for reading initial values)
     * @param {Object} bridge - { applyValue(controlId, value) }
     * @param {Object[]} [rows] - The datasets its controls set (a group's children; default the dataset): a user's
     *   change of one is a step of the project's history on them (ProjectHistory.js, kind 'control')
     * @returns {Map<string, any>} controlId → widget map
     */
    buildFromSchema(schema, dataset, bridge, rows = [dataset]) {
        if (!schema || schema.length === 0) return this._schemaControls;

        // R5: skip entries routed to other panels (e.g., 'analysis' → DataAnalysisPanel).
        // Default routing (no `panel` field, or `panel: 'controls'`) lands here.
        const filtered = schema.filter((e) => !e.panel || e.panel === 'controls');

        // Group entries by group name
        const groups = new Map();
        for (const entry of filtered) {
            if (!groups.has(entry.group)) {
                groups.set(entry.group, []);
            }
            groups.get(entry.group).push(entry);
        }

        // Build a DocumentFragment first to minimize reflows
        const fragment = document.createDocumentFragment();

        for (const [groupName, entries] of groups) {
            // Create folder in the dataset content zone, open when an entry asks (folderOpen)
            const folder = this.panel.addDatasetFolder(
                groupName,
                entries.some((e) => e.folderOpen)
            );
            this._schemaFolders.add(groupName);

            for (const entry of entries) {
                this._buildControl(folder, entry, dataset, bridge, rows);
            }
        }

        // Apply initial visibility for all dropdown drivers
        for (const entry of filtered) {
            if (entry.type === 'dropdown') {
                const val = this._readValue(dataset, entry.valueKey, entry.default);
                this._updateDependentVisibility(entry.id, val);
            }
        }

        // Hydrate: push saved visualization values into the renderer via
        // the bridge so the renderer state matches the UI after .prism load.
        // Use `undefined` as fallback so only *actually stored* dataset
        // values are pushed — schema defaults are NOT applied here.  This
        // prevents routine Outliner clicks from resetting renderer state
        // (e.g. elevation exaggeration → 1.0) when no value was saved.
        if (bridge?.applyValue) {
            for (const entry of filtered) {
                const val = this._readValue(dataset, entry.valueKey, undefined);
                if (val !== undefined) bridge.applyValue(entry.id, val);
            }
        }

        log.info(
            `Built ${filtered.length} controls in ${groups.size} folders from schema (${schema.length - filtered.length} routed elsewhere)`
        );
        return this._schemaControls;
    }

    /**
     * Build a list of schema entries into an externally-owned folder.
     * Used by panels (e.g., DataAnalysisPanel) that own their own folder
     * lifecycle but still want native widgets backed by the same bridge
     * dispatch + VALUE_CHANGE event stream.
     *
     * @param {Array<Object>} entries - Schema entries (already filtered by caller)
     * @param {Object} dataset - The Dataset instance
     * @param {Object} bridge - { applyValue(controlId, value) }
     * @param {import('./ControlPanel.js').ControlFolder} folder - Target folder
     */
    buildIntoFolder(entries, dataset, bridge, folder) {
        if (!Array.isArray(entries) || !folder) return;
        for (const entry of entries) {
            this._buildControl(folder, entry, dataset, bridge);
        }
    }

    /**
     * Remove all schema-generated folders from the panel.
     */
    clearSchemaFolders() {
        for (const title of this._schemaFolders) {
            const folder = this.panel.getFolder(title);
            if (folder && folder.element && folder.element.parentNode) {
                folder.element.parentNode.removeChild(folder.element);
                this.panel.folders.delete(title);
            }
        }
        // Remove schema controls from panel's controls map (registered under label names)
        for (const [controlId, info] of this._schemaControls) {
            if (info.label) {
                this.panel.controls.delete(info.label);
                delete this.panel.values[info.label];
            }
            // Also remove vec2Slider sub-controls
            if (info.type === 'vec2Slider' || info.type === 'dateRange') {
                this.panel.controls.delete(`${controlId}_0`);
                this.panel.controls.delete(`${controlId}_1`);
                delete this.panel.values[`${controlId}_0`];
                delete this.panel.values[`${controlId}_1`];
            }
        }
        this._schemaFolders.clear();
        this._schemaControls.clear();
        this._visibilityRules = [];
        log.info('Schema folders cleared');
    }

    /**
     * The registered control sections (typeRegistry.registerControlSection)
     * under the selection's folders: each built at the first selection it
     * applies to and kept, taken out while it does not apply, put back and
     * refreshed when it does.
     * @param {Object[]} datasets - The selection: one dataset, a group's children, or none
     * @param {Object} app - Handed to the sections
     */
    showSections(datasets, app) {
        for (const def of typeRegistry.controlSections()) {
            let section = this._sections.get(def.id);
            if (!def.applies(datasets, app)) {
                section?.element.remove();
                continue;
            }
            if (!section) {
                section = def.build(app);
                this._sections.set(def.id, section);
            }
            this.panel.datasetContentElement.appendChild(section.element);
            def.refresh?.(section, datasets, app);
        }
    }

    /**
     * Build a single control into a folder.
     * @private
     */
    _buildControl(folder, entry, dataset, bridge, rows = [dataset]) {
        const { id, label, type, options = {} } = entry;
        const stepRows = rows.filter(Boolean).map(rowOf);

        // Read initial value: bridge live state → dataset dot-path → schema default.
        // bridge.getInitialValue lets the bridge pull live renderer state (e.g.
        // DEM opacity set by a recipe step) instead of always using the static
        // schema default, which goes stale after programmatic changes.
        let initialValue;
        const bridgeVal = bridge?.getInitialValue?.(id);
        if (bridgeVal !== undefined) {
            initialValue = bridgeVal;
        } else {
            initialValue = this._readValue(dataset, entry.valueKey, entry.default);
        }

        // Resolve formatter
        const formatter = this._resolveFormatter(options.unit, options.step, options.valueRange);

        // onChange dispatches to bridge + updates dependent visibility
        const onChange = (value) => {
            if (bridge && bridge.applyValue) {
                bridge.applyValue(id, value);
            }
            this._updateDependentVisibility(id, value);
        };
        // A user's change, at its gesture's end: a step of the project's history on these rows
        const onCommit = (before, after, shown = String) => {
            if (!stepRows.length) return;
            projectHistory.record({
                kind: 'control',
                control: id,
                label: `${label || id}: ${shown(before)} → ${shown(after)} (${rowsLabel(stepRows)})`,
                rows: stepRows,
                before,
                after,
                merge: `control:${stepRows.map((r) => r.id).join(',')}:${id}`,
            });
        };

        switch (type) {
            case 'slider':
                this._buildSlider(folder, id, label, options, initialValue, onChange, formatter, onCommit);
                break;
            case 'checkbox':
                this._buildCheckbox(folder, id, label, initialValue, onChange, onCommit);
                break;
            case 'dropdown':
                this._buildDropdown(folder, id, label, options, initialValue, onChange, onCommit);
                break;
            case 'colorRamp':
                this._buildColorRamp(folder, id, label, onChange);
                break;
            case 'dateRange':
                this._buildDateRange(folder, id, label, options, initialValue, onChange, onCommit);
                break;
            case 'vec2Slider':
                this._buildVec2Slider(folder, id, label, options, initialValue, onChange, formatter, onCommit);
                break;
            case 'color':
                this._buildColor(folder, id, label, initialValue, onChange, onCommit);
                break;
            default:
                log.warn(`Unknown control type: ${type} for ${id}`);
        }

        // Which rows its widget shows (showValue)
        const built = this._schemaControls.get(id);
        if (built) built.rows = stepRows.map((r) => r.id);

        // Register visibility rule if this entry has visibleWhen
        if (entry.visibleWhen) {
            const row = folder.contentElement.lastElementChild;
            if (row) {
                this._visibilityRules.push({ id, row, rules: entry.visibleWhen });
            }
        }
    }

    /**
     * @private
     */
    _buildSlider(folder, id, label, options, initialValue, onChange, formatter, onCommit) {
        const { min = 0, max = 1, step = 0.01 } = options;
        // Use label for display, register under both label and id
        const displayParser = resolveDisplayParser(options.unit, options.valueRange);
        folder.addSlider(label, min, max, step, initialValue, onChange, formatter, {
            onCommit,
            displayParser,
        });
        this._schemaControls.set(id, { type: 'slider', folderId: folder.title, label });
    }

    /**
     * @private
     */
    _buildCheckbox(folder, id, label, initialValue, onChange, onCommit) {
        folder.addToggle(label, !!initialValue, onChange, { onCommit });
        this._schemaControls.set(id, { type: 'checkbox', folderId: folder.title, label });
    }

    /**
     * @private
     */
    _buildDropdown(folder, id, label, options, initialValue, onChange, onCommit) {
        const choices = options.choices || [];
        const dropdownOptions = choices.map((c) => (typeof c === 'object' ? c : { value: c, label: c }));
        folder.addDropdown(label, dropdownOptions, initialValue, onChange, { onCommit });
        this._schemaControls.set(id, { type: 'dropdown', folderId: folder.title, label });
    }

    /**
     * @private
     */
    _buildColorRamp(folder, id, label, onChange) {
        folder.addButton(label || 'Gradient Editor', () => {
            onChange('open_editor');
        });
        this._schemaControls.set(id, { type: 'colorRamp', folderId: folder.title, label });
    }

    /**
     * @private
     */
    _buildDateRange(folder, id, label, options, initialValue, onChange, onCommit) {
        const { min = 0, max = Date.now() } = options;
        const vals = Array.isArray(initialValue) ? initialValue : [min, max];

        const dateFormatter = (v) => {
            const d = new Date(v);
            return d.toISOString().slice(0, 10);
        };

        folder.addVec2Slider(
            id,
            label,
            min,
            max,
            86400000,
            vals,
            (values) => {
                onChange(values);
            },
            { formatter: dateFormatter, labels: ['Start', 'End'], onCommit }
        );

        this._schemaControls.set(id, { type: 'dateRange', folderId: folder.title, label });
    }

    /**
     * @private
     */
    _buildColor(folder, id, label, initialValue, onChange, onCommit) {
        // addColor expects a CSS hex string (e.g. '#ffd95a'). Schemas
        // store numeric THREE-style 0x hex — convert both directions.
        folder.addColor(label, toHexString(initialValue), (hex) => onChange(colorValue(hex)), {
            // The step keeps what the bridge takes (a number), shown as the widget shows it
            onCommit: (before, after) => onCommit(colorValue(before), colorValue(after), toHexString),
        });
        this._schemaControls.set(id, { type: 'color', folderId: folder.title, label });
    }

    _buildVec2Slider(folder, id, label, options, initialValue, onChange, formatter, onCommit) {
        const { min = -180, max = 180, step = 0.1 } = options;
        const vals = Array.isArray(initialValue) ? initialValue : [min, max];

        folder.addVec2Slider(
            id,
            label,
            min,
            max,
            step,
            vals,
            (values) => {
                onChange(values);
            },
            { formatter, onCommit }
        );

        this._schemaControls.set(id, { type: 'vec2Slider', folderId: folder.title, label });
    }

    /**
     * Shows a value code set on rows (an undo or redo: ProjectHistory.js kind
     * 'control') in its widget, when the panel shows those rows' controls;
     * else they show it when built again (their value kept on the dataset).
     * @param {string} id - The control's id
     * @param {*} value - As the bridge takes it
     * @param {string[]} rowIds - The rows set
     */
    showValue(id, value, rowIds) {
        const built = this._schemaControls.get(id);
        if (!built || !built.rows || built.rows.join() !== rowIds.join()) return;
        if (built.type === 'vec2Slider' || built.type === 'dateRange') {
            [].concat(value).forEach((v, i) => this.panel.setValue(`${id}_${i}`, v));
        } else if (built.type === 'color') {
            this.panel.setValue(built.label, toHexString(value));
        } else if (built.type !== 'colorRamp') {
            this.panel.setValue(built.label, value);
        }
        this._updateDependentVisibility(id, value);
    }

    /**
     * A control's widget as the panel shows it now, and its folder: where a tutorial's pointer goes
     * (src/tutorial/TutorialPlayer.js); a pair of sliders, its first.
     * @param {string} id - The control's id
     * @returns {{element: HTMLElement, folder: Object|null}|null} null when the panel does not show it
     */
    widgetOf(id) {
        const built = this._schemaControls.get(id);
        if (!built) return null;
        const name = built.type === 'vec2Slider' || built.type === 'dateRange' ? `${id}_0` : built.label;
        const element = this.panel.controls.get(name)?.element ?? null;
        return element ? { element, folder: this.panel.getFolder(built.folderId) ?? null } : null;
    }

    /**
     * Show/hide controls whose visibleWhen rules reference the given driver.
     * @param {string} driverId - The control whose value changed
     * @param {*} value - New value of the driver
     * @private
     */
    _updateDependentVisibility(driverId, value) {
        const strVal = String(value);
        for (const rule of this._visibilityRules) {
            if (rule.rules[driverId]) {
                const allowed = rule.rules[driverId];
                rule.row.style.display = allowed.includes(strVal) ? '' : 'none';
            }
        }
    }

    /**
     * Read a value from dataset using a dot-path.
     * Supports comma-separated paths for vec2 (returns array).
     * @private
     */
    _readValue(dataset, valueKey, defaultValue) {
        if (!valueKey || !dataset) return defaultValue;

        // Handle comma-separated paths (vec2Slider, dateRange)
        if (valueKey.includes(',')) {
            const paths = valueKey.split(',');
            const values = paths.map((p) => this._resolveDotPath(dataset, p.trim()));
            // If any value is undefined, use default
            if (values.some((v) => v === undefined)) return defaultValue;
            return values;
        }

        const val = this._resolveDotPath(dataset, valueKey);
        return val !== undefined ? val : defaultValue;
    }

    /**
     * Resolve a dot-notation path on an object.
     * @private
     */
    _resolveDotPath(obj, path) {
        const parts = path.split('.');
        let current = obj;
        for (const part of parts) {
            if (current == null) return undefined;
            current = current[part];
        }
        return current;
    }

    /**
     * Resolve a formatter from unit string.
     * @private
     */
    _resolveFormatter(unit, step, valueRange) {
        return resolveFormatter(unit, step, valueRange);
    }
}

export default ControlFactory;
