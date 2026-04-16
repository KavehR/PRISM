/**
 * SpinoffPanel.js - Create Spin-off dialog panel
 *
 * Presents all current project datasets with LIVE synced controls,
 * global settings, and checkboxes to include/exclude from a standalone
 * spin-off HTML export.
 *
 * Phase 1: UI enumeration of project state (DONE)
 * Phase 2: Live editing + scene mirroring (DONE)
 * Phase 2.5: Live preview — uncheck hides controls from Viz Controls (THIS FILE)
 * Phase 3: HTML generation engine
 *
 * @license MIT
 */

import { projectManager, ProjectEvents } from '../../project/ProjectManager.js';
import { DataSpec } from '../../project/Dataset.js';
import { createBridgeForDataset } from '../bridges/ControlBridges.js';
import { eventBus } from '../../utils/EventBus.js';
import { createLogger } from '../../utils/Logger.js';
import { SpinoffGenerator } from '../generators/SpinoffGenerator.js';
import { CLIP_CONTROL_LABELS } from '../../app/ClippingManager.js';
import { DEFAULT_MENUS } from '../components/MenuBar.js';
import { resolveFormatter } from '../Formatters.js';

const log = createLogger('SpinoffPanel');

/** Dataset type icon mapping (matches OutlinerPanel) */
const DATASET_ICONS = {
    [DataSpec.VOLUMETRIC_3D]: { char: '\u25A6', color: '#81d4fa', label: 'Volumetric' },
    [DataSpec.DEM_TILED]: { char: '\u2630', color: '#00d4ff', label: 'DEM Tiled' },
    [DataSpec.DEM_3D]: { char: '\u25B2', color: '#a5d6a7', label: 'DEM' },
    [DataSpec.TRACKING_DATA]: { char: '\u2708', color: '#ff9f43', label: 'Tracking' },
    [DataSpec.COASTLINES]: { char: '\u2307', color: '#ffcc80', label: 'Coastlines' },
    [DataSpec.OVERLAY_2D]: { char: '\u25A1', color: '#ce93d8', label: 'Overlay' },
    [DataSpec.S111_CURRENT]: { char: '\u2693', color: '#4fc3f7', label: 'S-111 Current' },
    [DataSpec.S102_BATHYMETRY]: { char: '\u2693', color: '#26c6da', label: 'S-102 Bathy' },
    [DataSpec.S104_WATER_LEVEL]: { char: '\u2693', color: '#29b6f6', label: 'S-104 Water' },
    [DataSpec.TS_WATER_COLUMN]: { char: '\u{1F334}', color: '#66bb6a', label: 'TS Water Column' },
};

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
            datasets: {}, // datasetId -> { included, controls: {}, groups: {} }
            global: {
                projection: true,
                clipping: true,
                camera: true,
            },
            about: {
                title: 'CIESM Prism 3D data visualization',
                credits: '',
            },
            sections: {
                menus: true,
                datasets: true,
                globalSettings: true,
                about: true,
            },
            panels: {
                dataAnalysis: true,
                history: true,
                perfMonitor: true,
            },
        };

        // Per-dataset bridges (created on refresh)
        this._bridges = new Map(); // datasetId -> bridge

        // DOM references for live controls (for sync loop)
        this._liveControls = new Map(); // "datasetId:controlId" -> { element, type, entry }
        this._globalControls = new Map(); // key -> { element, type }

        // Sync loop state
        this._syncRAF = null;

        // Phase 2.5: Live preview state
        this._previewActive = false;
        this._hiddenElements = new Set(); // tracks DOM elements we hid, for bulk restore
        this._savedVisibility = new Map(); // datasetId -> was-visible-before-preview
        this._greyedOutlinerNodes = new Set(); // Outliner DOM nodes we greyed out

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

        // Re-apply preview visibility after dataset switch rebuilds ControlFactory
        eventBus.on(ProjectEvents.ACTIVE_DATASET_CHANGED, () => {
            if (this._previewActive) {
                requestAnimationFrame(() => this._applyPreviewVisibility());
            }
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
        const titleSpan = document.createElement('span');
        titleSpan.textContent = 'Create Spin-off';
        header.appendChild(titleSpan);

        // Live mode indicator in title bar
        this._liveModeLabel = document.createElement('span');
        this._liveModeLabel.style.cssText = `
            font-size: 10px;
            margin-left: 8px;
            letter-spacing: 0.5px;
            font-weight: bold;
        `;
        this._updateLiveModeLabel();
        header.appendChild(this._liveModeLabel);

        // Spacer
        const spacer = document.createElement('span');
        spacer.style.flex = '1';
        header.appendChild(spacer);

        const closeBtn = document.createElement('button');
        closeBtn.className = 'outliner-close-btn';
        closeBtn.style.cssText = `
            background: none; border: none; color: #888;
            cursor: pointer; font-size: 14px; padding: 0 4px; line-height: 1;
        `;
        closeBtn.innerHTML = '&times;';
        closeBtn.addEventListener('click', () => this.hide());
        header.appendChild(closeBtn);

        this.panel.appendChild(header);
        this.headerElement = header;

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

        const generateBtn = document.createElement('button');
        generateBtn.textContent = 'Generate Spin-off';
        generateBtn.className = 'spinoff-btn spinoff-btn-primary';
        generateBtn.addEventListener('click', async () => {
            const config = this.getSpinoffConfig();
            const included = config.datasets.filter((d) => d.included).length;
            if (included === 0) {
                alert('No datasets selected for export. Check at least one dataset.');
                return;
            }

            const publishPath = config.about?.publishPath;
            if (!publishPath || !publishPath.startsWith('programs/') || !publishPath.endsWith('.html')) {
                alert('Publish path must start with "programs/" and end with ".html"');
                return;
            }

            generateBtn.disabled = true;
            generateBtn.textContent = 'Publishing...';

            try {
                const generator = new SpinoffGenerator();
                const html = generator.generate(config);

                // Publish to server
                const resp = await fetch('/prism/api/publish-spinoff.php', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ path: publishPath, html }),
                });
                const result = await resp.json();

                if (!result.ok) {
                    throw new Error(result.error || 'Server error');
                }

                log.info(`Spin-off published: ${result.url} (${included} datasets)`);

                // Open in new tab
                window.open(result.url, '_blank');
            } catch (e) {
                log.error('Spin-off publish failed:', e);
                alert('Publish failed: ' + e.message);
            } finally {
                generateBtn.disabled = false;
                generateBtn.textContent = 'Generate Spin-off';
            }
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
    _createExpandableSection(title, startExpanded = true, sectionKey = null) {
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

        // Section-level checkbox (optional)
        let sectionCb = null;
        if (sectionKey) {
            sectionCb = document.createElement('input');
            sectionCb.type = 'checkbox';
            sectionCb.checked = this._selections.sections?.[sectionKey] !== false;
            sectionCb.className = 'spinoff-checkbox spinoff-section-checkbox';
            sectionCb.style.cssText = 'margin-right: 6px; cursor: pointer;';
            sectionCb.addEventListener('click', (e) => e.stopPropagation());
            header.appendChild(sectionCb);
        }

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

        // Section checkbox cascade
        if (sectionCb && sectionKey) {
            sectionCb.addEventListener('change', () => {
                this._selections.sections[sectionKey] = sectionCb.checked;
                body.querySelectorAll('.spinoff-checkbox').forEach((cb) => {
                    cb.checked = sectionCb.checked;
                    cb.disabled = !sectionCb.checked;
                });
                body.style.opacity = sectionCb.checked ? '1' : '0.55';
                body.style.pointerEvents = sectionCb.checked ? 'auto' : 'none';
                if (this._previewActive) this._applyPreviewVisibility();
            });
        }

        header.addEventListener('click', (e) => {
            if (e.target === sectionCb) return;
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

    /**
     * Create an expandable group with a master checkbox.
     * Unchecking hides/disables all child controls. Re-checking restores them.
     * @param {HTMLElement} parent
     * @param {string} title - Group name (e.g. "Rendering", "Geographic Clipping")
     * @param {Object} sel - Dataset selection object (has .groups and .controls)
     * @param {string[]} childControlIds - IDs of controls in this group (for cascade)
     * @param {boolean} [startExpanded=true]
     * @returns {{ body: HTMLElement, checkbox: HTMLInputElement }}
     */
    _createGroupWithCheckbox(parent, title, sel, childControlIds = [], startExpanded = true) {
        if (!sel.groups) sel.groups = {};
        if (sel.groups[title] === undefined) sel.groups[title] = true;

        const wrapper = document.createElement('div');
        wrapper.style.cssText = 'margin-left: 12px;';

        const header = document.createElement('div');
        header.style.cssText = 'display:flex; align-items:center; cursor:pointer; user-select:none; padding:4px 0;';

        const arrow = document.createElement('span');
        arrow.textContent = '\u25B6';
        arrow.style.cssText = `color:#666; font-size:8px; margin-right:6px; display:inline-block;
            transition:transform 0.2s; transform:${startExpanded ? 'rotate(90deg)' : 'rotate(0deg)'};`;
        header.appendChild(arrow);

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = sel.groups[title] !== false;
        cb.className = 'spinoff-checkbox';
        cb.style.cssText = 'margin-right: 6px; cursor: pointer;';
        cb.addEventListener('click', (e) => e.stopPropagation());
        header.appendChild(cb);

        const label = document.createElement('span');
        label.style.cssText = 'color:#888; font-size:11px; text-transform:uppercase; letter-spacing:0.5px;';
        label.textContent = title;
        header.appendChild(label);

        wrapper.appendChild(header);

        const body = document.createElement('div');
        body.style.cssText = `overflow:hidden; transition:max-height 0.3s ease;
            max-height:${startExpanded ? 'none' : '0px'}; margin-left:8px;`;
        wrapper.appendChild(body);

        // Expand/collapse on header click (not on checkbox)
        header.addEventListener('click', (e) => {
            if (e.target === cb) return;
            const isCollapsed = body.style.maxHeight === '0px';
            if (isCollapsed) {
                body.style.maxHeight = body.scrollHeight + 'px';
                arrow.style.transform = 'rotate(90deg)';
                setTimeout(() => {
                    body.style.maxHeight = 'none';
                }, 310);
            } else {
                body.style.maxHeight = body.scrollHeight + 'px';
                requestAnimationFrame(() => {
                    body.style.maxHeight = '0px';
                    arrow.style.transform = 'rotate(0deg)';
                });
            }
        });

        // Group checkbox cascade
        cb.addEventListener('change', () => {
            sel.groups[title] = cb.checked;
            // Cascade to child controls
            for (const id of childControlIds) {
                sel.controls[id] = cb.checked;
            }
            // Update child checkbox DOM
            body.querySelectorAll('.spinoff-checkbox').forEach((childCb) => {
                childCb.checked = cb.checked;
                childCb.disabled = !cb.checked;
            });
            body.style.opacity = cb.checked ? '1' : '0.4';
            body.style.pointerEvents = cb.checked ? 'auto' : 'none';
            if (this._previewActive) this._applyPreviewVisibility();
        });

        // Apply initial state if group was previously unchecked
        if (!cb.checked) {
            body.style.opacity = '0.4';
            body.style.pointerEvents = 'none';
        }

        parent.appendChild(wrapper);
        return { body, checkbox: cb };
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

        this._buildLivePreviewToggle();
        this._buildMenusSection();
        this._buildDatasetsSection();
        this._buildPanelsSection();
        this._buildGlobalSettingsSection();
        this._buildAboutSection();

        // Re-apply dimming for any section that was previously unchecked
        this._applySectionStates();
    }

    /**
     * Apply visual state (opacity, disabled checkboxes) for unchecked sections.
     * Called after refresh() since section bodies are empty when the cascade is first wired.
     */
    _applySectionStates() {
        const sections = this._selections.sections;
        if (!sections) return;

        for (const cb of this.contentArea.querySelectorAll('.spinoff-section-checkbox')) {
            if (cb.checked) continue;
            const body = cb.closest('.spinoff-section-header')?.nextElementSibling;
            if (!body) continue;
            body.querySelectorAll('.spinoff-checkbox').forEach((c) => {
                c.checked = false;
                c.disabled = true;
            });
            body.style.opacity = '0.55';
            body.style.pointerEvents = 'none';
        }
    }

    // ========================================================================
    // LIVE PREVIEW TOGGLE (top of content)
    // ========================================================================

    _buildLivePreviewToggle() {
        const row = document.createElement('div');
        row.style.cssText = `
            display: flex; align-items: center; gap: 8px;
            padding: 10px 4px 10px 4px;
            border-bottom: 1px solid rgba(79, 195, 247, 0.15);
            margin-bottom: 6px;
        `;

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = this._previewActive;
        cb.style.cssText = 'accent-color: #4fc3f7; cursor: pointer; margin: 0; transform: scale(1.15);';
        cb.addEventListener('change', () => {
            this._previewActive = cb.checked;
            this._updateLiveModeLabel();
            if (this._previewActive) {
                this._applyPreviewVisibility();
            } else {
                this._restoreAllHidden();
                this._restoreDatasetVisibility();
                this._restoreOutlinerGreying();
            }
        });
        this._previewCheckbox = cb;
        row.appendChild(cb);

        const label = document.createElement('span');
        label.style.cssText = 'color: #ccc; font-size: 12px; cursor: pointer;';
        label.textContent = 'Live Preview';
        label.addEventListener('click', () => {
            cb.checked = !cb.checked;
            cb.dispatchEvent(new Event('change'));
        });
        row.appendChild(label);

        const hint = document.createElement('span');
        hint.style.cssText = 'color: #666; font-size: 10px; font-style: italic; margin-left: auto;';
        hint.textContent = 'Preview changes in real-time';
        row.appendChild(hint);

        this.contentArea.appendChild(row);
    }

    // ========================================================================
    // MENUS SECTION
    // ========================================================================

    _buildMenusSection() {
        const { body } = this._createExpandableSection('MENUS', false, 'menus');

        // Initialize menu selections if needed
        if (!this._selections.menus) {
            this._selections.menus = {};
        }

        // Use DEFAULT_MENUS definition (works in both main app and spin-offs)
        for (const [menuId, def] of Object.entries(DEFAULT_MENUS)) {
            if (def.isLogo) continue;
            const menuLabel = def.label || menuId;

            // Initialize selection for this menu
            if (!this._selections.menus[menuId]) {
                this._selections.menus[menuId] = { included: true, items: {} };
            }
            const menuSel = this._selections.menus[menuId];

            // Top-level menu row with checkbox
            const menuRow = document.createElement('div');
            menuRow.className = 'spinoff-dataset-row';
            menuRow.style.cssText += 'padding: 6px 4px;';

            // Expand arrow
            const arrow = document.createElement('span');
            arrow.className = 'spinoff-expand-arrow';
            arrow.textContent = '\u25B6';
            arrow.style.cssText =
                'color: #666; font-size: 10px; cursor: pointer; transition: transform 0.2s; margin-right: 4px;';
            menuRow.appendChild(arrow);

            // Checkbox for entire menu
            const menuCb = document.createElement('input');
            menuCb.type = 'checkbox';
            menuCb.checked = menuSel.included;
            menuCb.className = 'spinoff-checkbox';
            menuCb.title = `Include "${menuLabel}" menu in spin-off`;
            menuRow.appendChild(menuCb);

            // Menu icon
            const icon = document.createElement('span');
            icon.style.cssText = 'color: #4fc3f7; margin: 0 6px; font-size: 13px;';
            icon.textContent = '\u2630';
            menuRow.appendChild(icon);

            // Menu name
            const nameSpan = document.createElement('span');
            nameSpan.style.cssText = 'color: #ccc; flex: 1; font-size: 13px;';
            nameSpan.textContent = menuLabel;
            menuRow.appendChild(nameSpan);

            body.appendChild(menuRow);

            // Expandable items
            const itemsDiv = document.createElement('div');
            itemsDiv.style.cssText =
                'max-height: 0; overflow: hidden; transition: max-height 0.3s ease; margin-left: 24px;';

            // Build items from DEFAULT_MENUS definition
            for (const item of def.items || []) {
                if (item.type === 'separator' || !item.action) continue;

                if (menuSel.items[item.action] === undefined) {
                    menuSel.items[item.action] = true;
                }

                const itemRow = document.createElement('div');
                itemRow.className = 'spinoff-control-row';
                itemRow.style.cssText += 'padding-left: 8px;';

                const itemCb = document.createElement('input');
                itemCb.type = 'checkbox';
                itemCb.checked = menuSel.items[item.action] !== false;
                itemCb.className = 'spinoff-checkbox';
                itemCb.disabled = !menuSel.included;
                itemCb.addEventListener('change', () => {
                    menuSel.items[item.action] = itemCb.checked;
                    this._applyPreviewVisibility();
                });
                itemRow.appendChild(itemCb);

                const itemLabelSpan = document.createElement('span');
                itemLabelSpan.style.cssText = 'color: #aaa; font-size: 11px;';
                itemLabelSpan.textContent = item.label || item.action;
                itemRow.appendChild(itemLabelSpan);

                itemsDiv.appendChild(itemRow);
            }

            body.appendChild(itemsDiv);

            // Checkbox for entire menu — toggles children
            menuCb.addEventListener('change', () => {
                menuSel.included = menuCb.checked;
                itemsDiv.querySelectorAll('.spinoff-checkbox').forEach((cb) => {
                    cb.checked = menuCb.checked;
                    cb.disabled = !menuCb.checked;
                });
                for (const a of Object.keys(menuSel.items)) {
                    menuSel.items[a] = menuCb.checked;
                }
                itemsDiv.style.opacity = menuCb.checked ? '1' : '0.4';
                itemsDiv.style.pointerEvents = menuCb.checked ? 'auto' : 'none';
                this._applyPreviewVisibility();
            });

            // Expand/collapse
            menuRow.addEventListener('click', (e) => {
                if (e.target === menuCb) return;
                const isCollapsed = itemsDiv.style.maxHeight === '0px' || itemsDiv.style.maxHeight === '0';
                if (isCollapsed) {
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
    }

    // ========================================================================
    // PANELS SECTION (M2: opt-in panels for spin-offs)
    // ========================================================================

    _buildPanelsSection() {
        const { body } = this._createExpandableSection('PANELS', false);

        const panelDefs = [
            { key: 'dataAnalysis', label: 'Data Analysis', icon: '\u{1F4CA}', desc: 'Sting Ray-Probe depth profiler' },
            { key: 'history', label: 'History', icon: '\u23F3', desc: 'Undo/redo history panel' },
            { key: 'perfMonitor', label: 'Performance Monitor', icon: '\u{1F4C8}', desc: 'FPS, memory, GPU stats' },
        ];

        for (const def of panelDefs) {
            const row = document.createElement('div');
            row.className = 'spinoff-dataset-row';
            row.style.cssText += 'padding: 6px 4px;';

            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = this._selections.panels[def.key] !== false;
            cb.className = 'spinoff-checkbox';
            cb.title = `Include "${def.label}" panel in spin-off`;
            cb.addEventListener('change', () => {
                this._selections.panels[def.key] = cb.checked;
            });
            row.appendChild(cb);

            const icon = document.createElement('span');
            icon.style.cssText = 'margin: 0 6px; font-size: 13px;';
            icon.textContent = def.icon;
            row.appendChild(icon);

            const nameSpan = document.createElement('span');
            nameSpan.style.cssText = 'color: #ccc; font-size: 13px;';
            nameSpan.textContent = def.label;
            row.appendChild(nameSpan);

            const descSpan = document.createElement('span');
            descSpan.style.cssText = 'color: #666; font-size: 10px; margin-left: 8px; font-style: italic;';
            descSpan.textContent = def.desc;
            row.appendChild(descSpan);

            body.appendChild(row);
        }
    }

    // ========================================================================
    // DATASETS SECTION
    // ========================================================================

    _buildDatasetsSection() {
        const { body } = this._createExpandableSection('DATASETS', true, 'datasets');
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
            controlsDiv.style.opacity = checkbox.checked ? '1' : '0.55';
            controlsDiv.style.pointerEvents = checkbox.checked ? 'auto' : 'none';
            this._applyPreviewVisibility();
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

        // Eye toggle (synced with Outliner)
        const eyeBtn = document.createElement('span');
        eyeBtn.style.cssText = 'cursor: pointer; margin-left: 6px; font-size: 12px; opacity: 0.7;';
        eyeBtn.textContent = dataset.visualization.visible ? '\uD83D\uDC41' : '\uD83D\uDC41\u200D\uD83D\uDDE8';
        eyeBtn.title = 'Toggle visibility';
        eyeBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const newVisible = !dataset.visualization.visible;
            dataset.setVisible(newVisible);
            eyeBtn.style.opacity = newVisible ? '0.7' : '0.3';
        });
        // Keep in sync: listen for visibility changes from Outliner
        eventBus.on('dataset:visibility:changed', ({ datasetId, visible }) => {
            if (datasetId === dataset.id) {
                eyeBtn.style.opacity = visible ? '0.7' : '0.3';
            }
        });
        eyeBtn.style.opacity = dataset.visualization.visible ? '0.7' : '0.3';
        headerRow.appendChild(eyeBtn);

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
                const entryIds = entries.map((e) => e.id);
                const { body: groupBody } = this._createGroupWithCheckbox(controlsDiv, groupName, sel, entryIds, true);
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
            this._applyPreviewVisibility();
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
        btn.textContent = 'Gradient Editor';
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

        const clipIds = [
            `${dataset.id}_clip_sync`,
            `${dataset.id}_clip_west`,
            `${dataset.id}_clip_east`,
            `${dataset.id}_clip_south`,
            `${dataset.id}_clip_north`,
            `${dataset.id}_clip_top`,
            `${dataset.id}_clip_bottom`,
        ];
        const { body: groupBody } = this._createGroupWithCheckbox(parent, 'Geographic Clipping', sel, clipIds, false);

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
            if (this._previewActive) this._applyPreviewVisibility();
        });
        const syncLabel = document.createElement('span');
        syncLabel.style.cssText = 'color: #4fc3f7; font-size: 10px; font-style: italic;';
        syncLabel.textContent = 'Sync clipping across datasets';
        syncRow.appendChild(syncCb);
        syncRow.appendChild(syncLabel);
        groupBody.appendChild(syncRow);

        const isVolume = dataset.dataSpec === DataSpec.VOLUMETRIC_3D;

        // Use current viewport-synced bounds (clip.west), fallback to userWest
        const vpWest = clip.west ?? clip.userWest ?? -180;
        const vpEast = clip.east ?? clip.userEast ?? 180;
        const vpSouth = clip.south ?? clip.userSouth ?? -90;
        const vpNorth = clip.north ?? clip.userNorth ?? 90;

        // Define clipping sliders — read viewport-synced values
        const sliders = [
            {
                key: `${dataset.id}_clip_west`,
                label: 'West',
                min: -180,
                max: 180,
                step: 0.1,
                getValue: () => clip.west ?? clip.userWest ?? -180,
                unit: '°',
            },
            {
                key: `${dataset.id}_clip_east`,
                label: 'East',
                min: -180,
                max: 180,
                step: 0.1,
                getValue: () => clip.east ?? clip.userEast ?? 180,
                unit: '°',
            },
            {
                key: `${dataset.id}_clip_south`,
                label: 'South',
                min: -90,
                max: 90,
                step: 0.1,
                getValue: () => clip.south ?? clip.userSouth ?? -90,
                unit: '°',
            },
            {
                key: `${dataset.id}_clip_north`,
                label: 'North',
                min: -90,
                max: 90,
                step: 0.1,
                getValue: () => clip.north ?? clip.userNorth ?? 90,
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
                if (this._previewActive) this._applyPreviewVisibility();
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
        const { body } = this._createExpandableSection('GLOBAL SETTINGS', true, 'globalSettings');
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
            this._applyPreviewVisibility();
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
            {
                key: 'west',
                label: 'West',
                min: -180,
                max: 180,
                value: clip?.west ?? clip?.userWest ?? -180,
                unit: '\u00b0',
            },
            {
                key: 'east',
                label: 'East',
                min: -180,
                max: 180,
                value: clip?.east ?? clip?.userEast ?? 180,
                unit: '\u00b0',
            },
            {
                key: 'south',
                label: 'South',
                min: -90,
                max: 90,
                value: clip?.south ?? clip?.userSouth ?? -90,
                unit: '\u00b0',
            },
            {
                key: 'north',
                label: 'North',
                min: -90,
                max: 90,
                value: clip?.north ?? clip?.userNorth ?? 90,
                unit: '\u00b0',
            },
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
            this._applyPreviewVisibility();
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
        const { body } = this._createExpandableSection('ABOUT', false, 'about');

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

        // Publish path
        const pathLabel = document.createElement('div');
        pathLabel.style.cssText = 'color: #888; font-size: 11px; margin: 8px 0 4px; padding: 0 4px;';
        pathLabel.textContent = 'Publish Path (under /prism/)';
        body.appendChild(pathLabel);

        if (!this._selections.about.publishPath) {
            const safeName = (this._selections.about.title || 'Spinoff')
                .replace(/[^a-zA-Z0-9_\- ]/g, '')
                .replace(/\s+/g, '_')
                .substring(0, 60);
            this._selections.about.publishPath = `programs/HMS/${safeName}.html`;
        }

        const pathInput = document.createElement('input');
        pathInput.type = 'text';
        pathInput.className = 'spinoff-input';
        pathInput.value = this._selections.about.publishPath;
        pathInput.placeholder = 'programs/HMS/My_Spinoff.html';
        pathInput.addEventListener('input', () => {
            this._selections.about.publishPath = pathInput.value;
        });
        body.appendChild(pathInput);

        const pathHint = document.createElement('div');
        pathHint.style.cssText = 'color: #555; font-size: 10px; padding: 2px 4px; font-style: italic;';
        pathHint.textContent = 'File will be published at /prism/{path} and opened in a new tab';
        body.appendChild(pathHint);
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
                    if (Number(element.value) !== dsVal) {
                        element.value = dsVal;
                        if (valueSpan && formatter) {
                            valueSpan.textContent = formatter(dsVal);
                        } else if (valueSpan) {
                            valueSpan.textContent = dsVal.toFixed(2);
                        }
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
            if (Number(ctrl.element.value) !== value) {
                ctrl.element.value = value;
                if (ctrl.valueSpan) {
                    ctrl.valueSpan.textContent = value.toFixed(1) + '\u00b0';
                }
            }
        }

        // Per-dataset clipping sliders (those with getAppValue function)
        for (const [key, ctrl] of this._globalControls) {
            if (!ctrl.getAppValue) continue;
            if (ctrl.element === focused || ctrl.element === this._interactingControl) continue;
            const value = ctrl.getAppValue();
            if (value === undefined) continue;
            if (Number(ctrl.element.value) !== value) {
                ctrl.element.value = value;
                if (ctrl.valueSpan) {
                    ctrl.valueSpan.textContent = value.toFixed(ctrl.decimals ?? 1) + (ctrl.unit || '');
                }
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
                clippingExcluded: sel.groups?.['Geographic Clipping'] === false,
                excludedGroups: Object.entries(sel.groups || {})
                    .filter(([, v]) => !v)
                    .map(([k]) => k),
                controls: schema.map((c) => ({
                    id: c.id,
                    label: c.label,
                    type: c.type,
                    included: sel.controls[c.id] !== false,
                    value: readValue(ds, c.valueKey, c.default),
                })),
                excludedClipControls: ['west', 'east', 'south', 'north', 'top', 'bottom'].filter(
                    (dir) => sel.controls[`${ds.id}_clip_${dir}`] === false
                ),
                dataSource: ds.dataSource,
            };
        });

        const sectionOff = this._selections.sections?.globalSettings === false;
        const globalSel = this._selections.global;
        return {
            datasets,
            globalSettings: {
                projection:
                    !sectionOff && globalSel.projection ? this.appRef?.currentProjection || 'planar' : undefined,
                clipping: {
                    west: this.appRef?.clipping?.west ?? this.appRef?.clipping?.userWest ?? -180,
                    east: this.appRef?.clipping?.east ?? this.appRef?.clipping?.userEast ?? 180,
                    south: this.appRef?.clipping?.south ?? this.appRef?.clipping?.userSouth ?? -90,
                    north: this.appRef?.clipping?.north ?? this.appRef?.clipping?.userNorth ?? 90,
                },
                camera:
                    !sectionOff && globalSel.camera && this.appRef?.camera
                        ? {
                              x: this.appRef.camera.position.x,
                              y: this.appRef.camera.position.y,
                              z: this.appRef.camera.position.z,
                          }
                        : undefined,
            },
            about: { ...this._selections.about },
            menus: this._selections.menus || {},
            sections: { ...this._selections.sections },
            panels: { ...this._selections.panels },
            viewport: {
                offsetX: this.appRef?.sourceRegion?.offsetX || 0,
                offsetY: this.appRef?.sourceRegion?.offsetY || 0,
                sizeX: this.appRef?.viewportSize?.x || 720,
                sizeY: this.appRef?.viewportSize?.y || 360,
                sizeZ: this.appRef?.viewportSize?.z || this.appRef?.WORLD_SIZE?.z || 1,
                worldZ: this.appRef?.WORLD_SIZE?.z || 1,
                lonMin: this.appRef?.xToLon ? this.appRef.xToLon(this.appRef.sourceRegion?.offsetX || 0) : -180,
                lonMax: this.appRef?.xToLon
                    ? this.appRef.xToLon(
                          (this.appRef.sourceRegion?.offsetX || 0) + (this.appRef.viewportSize?.x || 720) - 1
                      )
                    : 180,
                latMin: this.appRef?.yToLat
                    ? this.appRef.yToLat(
                          (this.appRef.sourceRegion?.offsetY || 0) + (this.appRef.viewportSize?.y || 360) - 1
                      )
                    : -90,
                latMax: this.appRef?.yToLat ? this.appRef.yToLat(this.appRef.sourceRegion?.offsetY || 0) : 90,
            },
            gradientStops: this.appRef?.defaultVolumeGradient || this._getGradientStops(),
            volumeGradient: this.appRef?.defaultVolumeGradient || null,
            timeline: {
                duration: this.appRef?.timelineAnimator?.duration || 45,
            },
            dockLayout: this.appRef?.dockManager ? this.appRef.dockManager.exportLayout() : null,
        };
    }

    /**
     * Read current grapick gradient stops as a CSS gradient string.
     */
    _getGradientStops() {
        const grapick = this.appRef?.grapick;
        if (!grapick) return null;
        try {
            return grapick.getValue() || null;
        } catch {
            return null;
        }
    }

    /**
     * Sanitize the config title into a safe filename.
     */
    _sanitizeFilename(config) {
        const title = config.about?.title || 'PRISM_Spinoff';
        return title
            .replace(/[^a-zA-Z0-9_\- ]/g, '')
            .replace(/\s+/g, '_')
            .substring(0, 60);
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
                margin-left: 18px;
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
    // PHASE 2.5: LIVE PREVIEW — HIDE/SHOW CONTROLPANEL ELEMENTS
    // ========================================================================

    /**
     * Update the [Live Mode on/off] label in the title bar.
     */
    _updateLiveModeLabel() {
        if (!this._liveModeLabel) return;
        if (this._previewActive) {
            this._liveModeLabel.textContent = '[Live Mode on]';
            this._liveModeLabel.style.color = '#ff4444';
        } else {
            this._liveModeLabel.textContent = '[Live Mode off]';
            this._liveModeLabel.style.color = 'rgba(150, 150, 150, 0.4)';
        }
    }

    /**
     * Grey out excluded datasets in the Outliner panel.
     * Datasets remain visible but dimmed to show they won't be in the spin-off.
     */
    _applyOutlinerGreying() {
        // Access Fancytree via the OutlinerPanel
        const fancytree = this.appRef?.outlinerPanel?.fancytree;
        if (!fancytree) return;

        const sectionOff = this._selections.sections?.datasets === false;
        const allDatasets = projectManager.getAllDatasets();
        for (const dataset of allDatasets) {
            const sel = this._selections.datasets[dataset.id];
            const excluded = sectionOff || (sel && !sel.included);

            // Fancytree node key matches dataset.id
            const node = fancytree.getNodeByKey(dataset.id);
            if (!node || !node.li) continue;

            const el = node.li;
            if (excluded) {
                el.style.opacity = '0.3';
                el.style.filter = 'grayscale(80%)';
                if (!el._spinoffGreyed) {
                    el._spinoffGreyed = true;
                    this._greyedOutlinerNodes.add(el);
                }
            } else if (el._spinoffGreyed) {
                el.style.opacity = '';
                el.style.filter = '';
                delete el._spinoffGreyed;
                this._greyedOutlinerNodes.delete(el);
            }
        }
    }

    /**
     * Restore all greyed-out Outliner nodes to normal appearance.
     */
    _restoreOutlinerGreying() {
        for (const el of this._greyedOutlinerNodes) {
            el.style.opacity = '';
            el.style.filter = '';
            delete el._spinoffGreyed;
        }
        this._greyedOutlinerNodes.clear();
    }

    /**
     * Hide/show top menu bar items based on menu checkbox state.
     */
    _applyMenuVisibility() {
        if (!this._selections.menus) return;
        // Works with both main app (MenuBar class) and spin-off (raw HTML) menus
        const menuBarEl = this.appRef?.menuBar?.element || document.getElementById('menu-bar');
        if (!menuBarEl) return;

        // Find top-level menu elements (main app uses [data-menu-id], spin-off uses .menu-item)
        const menuEls = menuBarEl.querySelectorAll('[data-menu-id], .menu-item');

        for (const [menuId, menuSel] of Object.entries(this._selections.menus)) {
            const def = DEFAULT_MENUS[menuId];
            if (!def) continue;
            // Match by label text
            const menuEl = Array.from(menuEls).find((el) => {
                const trigger = el.querySelector('.prism-menu-trigger');
                const text = trigger ? trigger.textContent.trim() : el.childNodes[0]?.textContent?.trim();
                return text === def.label;
            });
            if (!menuEl) continue;

            if (!menuSel.included) {
                this._hideElement(menuEl);
            } else {
                // Hide individual items by data-action
                for (const [action, included] of Object.entries(menuSel.items)) {
                    if (included) continue;
                    const itemEl = menuEl.querySelector(`[data-action="${action}"]`);
                    if (itemEl) this._hideElement(itemEl);
                }
            }
        }
    }

    /**
     * Apply preview visibility: hide unchecked controls/folders from Visualization Controls.
     * Called whenever a checkbox changes or the active dataset switches.
     */
    _applyPreviewVisibility() {
        if (!this._previewActive) return;
        const cp = this.appRef?.controlPanel;
        if (!cp) return;

        // Restore all previously hidden DOM elements (clean slate for re-evaluation)
        this._restoreAllHidden();

        // 1. Dataset renderer visibility in 3D scene + Outliner greying
        this._applyDatasetRendererVisibility();
        this._applyOutlinerGreying();

        // 2. Menu bar items
        this._applyMenuVisibility();

        // 3. Section-level exclusions
        const sections = this._selections.sections;
        if (sections) {
            if (!sections.menus) {
                const menuBarEl = this.appRef?.menuBar?.element || document.getElementById('menu-bar');
                if (menuBarEl) this._hideElement(menuBarEl);
            }
            if (!sections.globalSettings) {
                this._hideCPFolder(cp, 'Projection');
                this._hideCPFolder(cp, 'Geographic Clipping');
                this._hideCPFolder(cp, 'View');
            }
            if (!sections.datasets) {
                // Hide all dataset-driven controls and gradient editor
                if (cp.datasetContentElement) this._hideElement(cp.datasetContentElement);
                this._hideGradientEditor();
            }
        }

        // 4. Global folders
        if (!this._selections.global.projection) {
            this._hideCPFolder(cp, 'Projection');
        }
        if (!this._selections.global.camera) {
            this._hideCPFolder(cp, 'View');
        }

        // 5. Per-dataset controls — only applies to the currently active dataset
        const activeId = projectManager.activeDatasetId;
        if (!activeId) return;

        const sel = this._selections.datasets[activeId];
        if (!sel) return;

        if (!sel.included) {
            // Entire dataset unchecked: hide all schema-driven folders
            if (cp.datasetContentElement) {
                this._hideElement(cp.datasetContentElement);
            }
            // Also hide gradient editor if open
            this._hideGradientEditor();
            return;
        }

        // Individual controls unchecked: hide their rows in ControlPanel
        const factory = this.appRef?.controlFactory;
        if (!factory) return;

        for (const [controlId, included] of Object.entries(sel.controls)) {
            if (included) continue;

            // Find the control's label from ControlFactory schema tracking
            const schemaInfo = factory._schemaControls?.get(controlId);
            if (!schemaInfo?.label) continue;

            this._hideCPControlRow(cp, schemaInfo.label);

            // If hiding color_ramp, also hide gradient editor
            if (controlId === 'color_ramp') {
                this._hideGradientEditor();
            }
        }

        // 6. Per-dataset clipping control exclusions
        this._applyClippingControlVisibility(cp, sel, activeId);

        // 7. Group-level exclusions: hide entire ControlPanel folders for unchecked groups
        if (sel.groups) {
            for (const [groupName, included] of Object.entries(sel.groups)) {
                if (!included) {
                    this._hideCPFolder(cp, groupName);
                    if (groupName === 'Appearance') this._hideGradientEditor();
                }
            }
        }

        // Check if any schema folder is now empty (all its controls hidden)
        this._hideEmptySchemaFolders(cp, factory);
    }

    /**
     * Toggle 3D renderer visibility based on dataset checkbox state.
     * Saves pre-preview visibility so it can be restored on panel close.
     */
    _applyDatasetRendererVisibility() {
        const sectionOff = this._selections.sections?.datasets === false;
        const allDatasets = projectManager.getAllDatasets();
        for (const dataset of allDatasets) {
            const sel = this._selections.datasets[dataset.id];
            if (!sel) continue;

            // Save original visibility on first encounter
            if (!this._savedVisibility.has(dataset.id)) {
                this._savedVisibility.set(dataset.id, dataset.visualization.visible);
            }

            const wasVisible = this._savedVisibility.get(dataset.id);

            if (sectionOff || !sel.included) {
                // Excluded from spin-off: hide it
                if (dataset.visualization.visible) {
                    dataset.setVisible(false);
                }
            } else {
                // Included: restore to pre-preview state (don't force-show if user had it hidden)
                if (dataset.visualization.visible !== wasVisible) {
                    dataset.setVisible(wasVisible);
                }
            }
        }
    }

    /**
     * Restore all dataset renderers to their pre-preview visibility state.
     */
    _restoreDatasetVisibility() {
        for (const [datasetId, wasVisible] of this._savedVisibility) {
            const dataset = projectManager.getDataset(datasetId);
            if (dataset && dataset.visualization.visible !== wasVisible) {
                dataset.setVisible(wasVisible);
            }
        }
        this._savedVisibility.clear();
    }

    /**
     * Hide a ControlPanel folder by title.
     */
    _hideCPFolder(cp, folderTitle) {
        const folder = cp.getFolder(folderTitle);
        if (folder?.element) {
            this._hideElement(folder.element);
        }
    }

    /**
     * Hide a single control row in ControlPanel by control label name.
     */
    _hideCPControlRow(cp, labelName) {
        const control = cp.controls.get(labelName);
        if (!control?.element) return;

        // Walk up to the .prism-control-row ancestor
        const row = control.element.closest('.prism-control-row');
        if (row) {
            this._hideElement(row);
        }
    }

    /**
     * Hide individual clipping controls in the Geographic Clipping folder
     * based on per-dataset checkbox state.
     */
    _applyClippingControlVisibility(cp, sel, datasetId) {
        for (const [dir, label] of Object.entries(CLIP_CONTROL_LABELS)) {
            if (sel.controls[`${datasetId}_clip_${dir}`] === false) {
                this._hideCPControlRow(cp, label);
            }
        }
    }

    /**
     * Check schema folders and hide any whose visible controls are all hidden.
     */
    _hideEmptySchemaFolders(cp, factory) {
        if (!factory._schemaFolders) return;

        for (const folderTitle of factory._schemaFolders) {
            const folder = cp.getFolder(folderTitle);
            if (!folder?.contentElement) continue;

            // Count visible control rows
            const rows = folder.contentElement.querySelectorAll('.prism-control-row');
            const visibleRows = Array.from(rows).filter((r) => r.style.display !== 'none');

            if (visibleRows.length === 0) {
                this._hideElement(folder.element);
            }
        }
    }

    /**
     * Hide the gradient editor container if it exists.
     */
    _hideGradientEditor() {
        const editor = document.getElementById('gradient-editor-container');
        if (editor && editor.style.display !== 'none') {
            this._hideElement(editor);
        }
    }

    /**
     * Hide a DOM element, tracking it for later restoration.
     */
    _hideElement(el) {
        if (!el || this._hiddenElements.has(el)) return;
        el._prevDisplay = el.style.display;
        el.style.display = 'none';
        this._hiddenElements.add(el);
    }

    /**
     * Restore all previously hidden elements to their original display state.
     */
    _restoreAllHidden() {
        for (const el of this._hiddenElements) {
            el.style.display = el._prevDisplay || '';
            delete el._prevDisplay;
        }
        this._hiddenElements.clear();
    }

    // ========================================================================
    // SHOW / HIDE
    // ========================================================================

    show() {
        this.refresh();
        this.panel.style.display = 'flex';
        this.visible = true;
        // Preview OFF by default — user opts in via checkbox
        this._previewActive = false;
        if (this._previewCheckbox) this._previewCheckbox.checked = false;
        this._updateLiveModeLabel();
        this._startSyncLoop();
        log.info('SpinoffPanel shown (live preview off by default)');
    }

    hide() {
        this._restoreAllHidden();
        this._restoreDatasetVisibility();
        this._restoreOutlinerGreying();
        this._previewActive = false;
        this._updateLiveModeLabel();
        this.panel.style.display = 'none';
        this.visible = false;
        this._stopSyncLoop();
        log.info('SpinoffPanel hidden (preview restored)');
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
        this._restoreAllHidden();
        this._restoreDatasetVisibility();
        this._restoreOutlinerGreying();
        this._previewActive = false;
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
