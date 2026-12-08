/**
 * OutlinerPanel.js - Hierarchical dataset browser panel
 *
 * Uses Fancytree for dataset management with:
 * - Dataset selection triggering active dataset change
 * - Drag-to-reorder support
 * - Search/filter functionality
 * - Dark theme styling matching Prism design
 * - Dockable/floating panel via jQuery UI
 *
 * @license MIT
 */

import { eventBus } from '../../utils/EventBus.js';
import { projectManager, ProjectEvents } from '../../project/ProjectManager.js';
import { DatasetEvents } from '../../project/Dataset.js';
import { saveEntry } from '../../project/DatasetEntries.js';
import { projectHistory, rowOf, rowsLabel } from '../../history/ProjectHistory.js';
import { typeRegistry } from '../../types/TypeRegistry.js';
import { outlinerIcon } from '../../types/common.js';
import { createLogger } from '../../utils/Logger.js';
import { ContextMenu } from '../components/ContextMenu.js';

const log = createLogger('OutlinerPanel');

/** The group icons a dataset's metadata may name (dataMetadata.groupIcon; CSS .dataspec-group-<name>). */
const GROUP_ICONS = new Set(['satellite', 'globe', 'bird', 'palm', 'stream', 'anchor', 'kegg', 'metacube', 'flask']);

/** Icon of a dataset's type (registration outliner.icon), else a grey dot. */
function typeIcon(dataSpec, dataset) {
    return outlinerIcon(typeRegistry.get(dataSpec), dataset);
}

/**
 * OutlinerPanel - Hierarchical dataset browser
 */
export class OutlinerPanel {
    /**
     * @param {HTMLElement} container - Container to append panel to
     */
    constructor(container) {
        this.container = container;
        this.visible = false;
        this.fancytree = null;
        this.searchTimeout = null;

        // Dockable panel interface
        this.panelId = 'outliner-panel';
        this.dockWidth = 280;
        this.dockHeight = 250;
        this.minWidth = 200;
        this.minHeight = 150;

        this._contextMenu = new ContextMenu();
        /** The reference terrain (Terrain.js) its DEM menu picks; set by the host */
        this.terrain = null;
        /** Whether the page answers a stream's query items and double-click (its Remote Data panel); set by the host */
        this.remoteQueries = false;
        /** The "On select go to" box (offerGoTo), null until the host offers it */
        this.goToBox = null;

        this._createPanel();
        this._injectStyles();
        this._bindEvents();

        // Expose interface
        this.panelElement = this.panel;

        log.info('OutlinerPanel created');
    }

    /**
     * Create panel DOM structure
     * @private
     */
    _createPanel() {
        this.panel = document.createElement('div');
        this.panel.className = 'outliner-panel';
        this.panel.id = 'outliner-panel';
        this.panel.style.cssText = `
            position: fixed;
            left: 10px;
            top: 40px;
            width: 280px;
            min-height: 200px;
            max-height: 80vh;
            background: rgba(20, 20, 35, 0.95);
            border: 1px solid #333355;
            border-radius: 4px;
            display: none;
            flex-direction: column;
            z-index: 1001;
            box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4);
            backdrop-filter: blur(10px);
            font-family: 'Play', sans-serif;
            font-size: 12px;
        `;

        // Header with title and close button
        const header = document.createElement('div');
        header.className = 'outliner-panel-header';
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
            <span>Outliner</span>
            <button class="outliner-close-btn" style="
                background: none;
                border: none;
                color: #888;
                cursor: pointer;
                font-size: 14px;
                padding: 0 4px;
                line-height: 1;
            ">&times;</button>
        `;
        this.panel.appendChild(header);
        this.headerElement = header;

        // Close button handler
        header.querySelector('.outliner-close-btn').addEventListener('click', () => this.hide());

        // Toolbar with search (and "On select go to" on a line of its own, where the host offers it)
        const toolbar = document.createElement('div');
        toolbar.className = 'outliner-toolbar';
        toolbar.style.cssText = `
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            padding: 8px;
            background: rgba(25, 25, 40, 0.5);
            border-bottom: 1px solid #333355;
            gap: 6px;
        `;
        this.toolbar = toolbar;

        // Search input
        this.searchInput = document.createElement('input');
        this.searchInput.type = 'text';
        this.searchInput.placeholder = 'Search datasets...';
        this.searchInput.style.cssText = `
            flex: 1;
            min-width: 0;
            padding: 6px 10px;
            background: rgba(15, 15, 25, 0.8);
            border: 1px solid #333355;
            border-radius: 3px;
            color: #b0b0c0;
            font-size: 11px;
            outline: none;
        `;
        this.searchInput.addEventListener('input', () => this._onSearch());
        this.searchInput.addEventListener('dragover', (e) => e.preventDefault());
        this.searchInput.addEventListener('drop', (e) => {
            e.preventDefault();
            e.stopPropagation();
        });
        this.searchInput.addEventListener('focus', () => {
            this.searchInput.style.borderColor = '#4fc3f7';
        });
        this.searchInput.addEventListener('blur', () => {
            this.searchInput.style.borderColor = '#333355';
        });
        toolbar.appendChild(this.searchInput);

        // Clear search button
        const clearBtn = document.createElement('button');
        clearBtn.innerHTML = '&times;';
        clearBtn.title = 'Clear search';
        clearBtn.style.cssText = `
            background: none;
            border: none;
            color: #666;
            cursor: pointer;
            font-size: 14px;
            padding: 4px 6px;
        `;
        clearBtn.addEventListener('click', () => {
            this.searchInput.value = '';
            this._onSearch();
        });
        toolbar.appendChild(clearBtn);

        this.panel.appendChild(toolbar);

        // Tree container
        this.treeContainer = document.createElement('div');
        this.treeContainer.className = 'outliner-tree-container';
        this.treeContainer.style.cssText = `
            flex: 1;
            overflow-y: auto;
            padding: 8px;
            min-height: 120px;
        `;

        // Tree element (Fancytree will attach here)
        this.treeElement = document.createElement('div');
        this.treeElement.id = 'outliner-tree';
        this.treeContainer.appendChild(this.treeElement);

        this.panel.appendChild(this.treeContainer);

        // Footer with dataset count
        this.footer = document.createElement('div');
        this.footer.style.cssText = `
            padding: 8px 12px;
            border-top: 1px solid #333355;
            font-size: 10px;
            color: #666;
            background: rgba(25, 25, 40, 0.5);
            border-radius: 0 0 4px 4px;
        `;
        this.footer.textContent = '0 datasets';
        this.panel.appendChild(this.footer);

        this.container.appendChild(this.panel);
    }

    /**
     * "On select go to" under the search, unticked: offered by a host whose camera flies back to the view a row was
     * left with (the Data Centre orbit, DataCentre.js, which reads goToOnSelect at each selection). Unticked, selecting
     * a row never moves the camera; every new project unticks it again.
     */
    offerGoTo() {
        if (this.goToBox) return;
        const label = document.createElement('label');
        label.className = 'outliner-go-to';
        label.title =
            'When ticked, selecting a row flies the camera back to the view it was left with (Orbit Mode Data Centre)';
        label.style.cssText = `
            flex: 0 0 100%;
            display: flex;
            align-items: center;
            gap: 6px;
            color: #9a9ab0;
            font-size: 11px;
            cursor: pointer;
            user-select: none;
        `;
        this.goToBox = document.createElement('input');
        this.goToBox.type = 'checkbox';
        this.goToBox.style.cssText = 'accent-color: #4fc3f7; cursor: pointer; margin: 0;';
        label.append(this.goToBox, 'On select go to');
        this.toolbar.appendChild(label);
    }

    /** Whether selecting a row flies back to the view it was left with ("On select go to" ticked) */
    get goToOnSelect() {
        return this.goToBox?.checked === true;
    }

    set goToOnSelect(on) {
        if (this.goToBox) this.goToBox.checked = !!on;
    }

    /**
     * Inject CSS styles for Fancytree dark theme
     * @private
     */
    _injectStyles() {
        // Check if styles already injected
        if (document.getElementById('outliner-panel-styles')) return;

        const style = document.createElement('style');
        style.id = 'outliner-panel-styles';
        style.textContent = `
            /* Fancytree Dark Theme for Prism */
            #outliner-tree {
                background: transparent;
                border: none;
            }

            #outliner-tree .fancytree-container {
                background: transparent;
                border: none;
            }

            #outliner-tree ul.fancytree-container {
                padding: 0;
                margin: 0;
            }

            #outliner-tree ul.fancytree-container ul {
                padding: 0 0 0 16px;
                margin: 0;
            }

            #outliner-tree li {
                list-style: none;
                margin: 0;
            }

            #outliner-tree .fancytree-node {
                display: flex;
                align-items: center;
                padding: 4px 8px;
                margin: 1px 0;
                border-radius: 3px;
                cursor: pointer;
                transition: background 0.15s;
            }

            #outliner-tree .fancytree-node:hover {
                background: rgba(60, 60, 90, 0.3);
            }

            #outliner-tree .fancytree-active {
                background: rgba(79, 195, 247, 0.2) !important;
                border-left: 3px solid #4fc3f7;
                padding-left: 5px;
            }

            #outliner-tree .fancytree-selected {
                background: rgba(100, 100, 150, 0.3);
            }

            #outliner-tree .fancytree-focused {
                outline: none;
            }

            #outliner-tree .fancytree-title {
                color: #b0b0c0;
                font-size: 14px;
                margin-left: 6px;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                flex: 1;
                min-width: 0;
            }

            #outliner-tree .fancytree-active .fancytree-title {
                color: #4fc3f7;
            }

            #outliner-tree .fancytree-expander {
                color: #666;
                font-size: 12px;
                width: 16px;
                height: 16px;
                min-width: 16px;
                flex-shrink: 0;
                text-align: center;
                cursor: pointer;
            }

            #outliner-tree .fancytree-icon,
            #outliner-tree .fancytree-custom-icon {
                width: 16px;
                height: 16px;
                min-width: 16px;
                flex-shrink: 0;
                margin-right: 4px;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                font-size: 14px;
            }

            /* Group icons (dataset, child-node and country icons come from the type registrations) */
            #outliner-tree .dataspec-group::before {
                content: '\\1F4C2';
                color: #b0b0c0;
            }

            #outliner-tree .dataspec-group-satellite::before {
                content: '\\1F6F0';
                color: #81d4fa;
            }

            #outliner-tree .dataspec-group-globe::before {
                content: '\\1F30D';
                color: #a5d6a7;
            }

            #outliner-tree .dataspec-group-bird::before {
                content: '\\1F985';
                color: #ff9f43;
            }

            #outliner-tree .dataspec-group-palm::before {
                content: '\\1F334';
                color: #66bb6a;
            }

            #outliner-tree .dataspec-group-stream::before {
                content: '\\1F4E1';
                color: #4fc3f7;
            }

            #outliner-tree .dataspec-group-anchor::before {
                content: '\\2693';
                color: #4fc3f7;
            }

            #outliner-tree .dataspec-group-flask::before {
                content: '\\1F9EA';
                color: #4dd0e1;
            }

            #outliner-tree .dataspec-group-kegg::before {
                content: '\\1F9EC';
                color: #80cbc4;
            }

            #outliner-tree .dataspec-group-metacube::before {
                content: '\\1F9EC';
                color: #ce93d8;
            }

            /* RDS badge — small antenna icon after the tree icon */
            .outliner-rds-badge {
                display: inline-block;
                font-size: 9px;
                margin-left: -4px;
                margin-right: 2px;
                vertical-align: super;
                opacity: 0.8;
                cursor: default;
            }

            /* Metadata info nodes — dimmer, smaller, word-wrap for readability */
            #outliner-tree .fancytree-node[data-is-metadata="true"] .fancytree-title,
            #outliner-tree .outliner-metadata-node .fancytree-title {
                color: #666;
                font-size: 11px;
                font-style: italic;
                cursor: default;
                white-space: normal;
                word-wrap: break-word;
                overflow-wrap: break-word;
                line-height: 1.4;
            }

            /* Delete button (🗑) */
            .outliner-delete-btn {
                flex-shrink: 0;
                margin-left: auto;
                cursor: pointer;
                font-size: 12px;
                opacity: 0.5;
                transition: opacity 0.15s;
                line-height: 1;
            }

            .outliner-delete-btn:hover {
                opacity: 1;
            }

            /* Visibility toggle (👁 / 👁‍🗨) */
            .outliner-visibility-toggle {
                flex-shrink: 0;
                margin-left: 4px;
                cursor: pointer;
                font-size: 12px;
                opacity: 0.7;
                transition: opacity 0.15s;
                line-height: 1;
            }

            .outliner-visibility-toggle:hover {
                opacity: 1;
            }

            .outliner-visibility-toggle.visible {
                opacity: 1.0;
                /* The open eye (U+FE0F): the system's colour emoji (Chrome keeps PRISM Symbols for it without this family) */
                font-family: emoji;
            }

            /* Drag and drop indicators */
            #outliner-tree .fancytree-drag-helper {
                background: rgba(79, 195, 247, 0.2);
                border: 1px dashed #4fc3f7;
                border-radius: 3px;
                padding: 4px 8px;
            }

            #outliner-tree .fancytree-drop-target {
                background: rgba(79, 195, 247, 0.1);
            }

            /* A child row dropped inside another (registration outliner.dropModes 'over') */
            #outliner-tree .fancytree-drop-over > .fancytree-title {
                outline: 1px dashed #4fc3f7;
                background: rgba(79, 195, 247, 0.25);
            }

            #outliner-tree li {
                position: relative;
            }

            #outliner-tree .fancytree-drop-before::before {
                content: '';
                position: absolute;
                left: 0;
                right: 0;
                top: 0;
                height: 2px;
                background: #4fc3f7;
                z-index: 10;
                pointer-events: none;
            }

            #outliner-tree .fancytree-drop-after::after {
                content: '';
                position: absolute;
                left: 0;
                right: 0;
                bottom: 0;
                height: 2px;
                background: #4fc3f7;
                z-index: 10;
                pointer-events: none;
            }

            /* Match indicator for search */
            #outliner-tree .fancytree-match {
                background: rgba(255, 235, 59, 0.2);
            }

            #outliner-tree .fancytree-submatch {
                opacity: 0.7;
            }

            /* Hide filtered nodes */
            #outliner-tree .fancytree-hide {
                display: none;
            }

            /* Header button hover — handled by DockManager styles */
        `;
        document.head.appendChild(style);
    }

    /**
     * Initialize Fancytree (called after jQuery and Fancytree are loaded)
     * @private
     */
    _initFancytree() {
        if (!window.jQuery || !window.jQuery.fn.fancytree) {
            log.warn('jQuery or Fancytree not loaded, using fallback tree');
            this._createFallbackTree();
            return;
        }

        const $ = window.jQuery;
        const self = this;

        // Build initial tree data from ProjectManager
        const treeData = this._buildTreeData();

        // Initialize Fancytree
        $(this.treeElement).fancytree({
            source: treeData,
            selectMode: 1, // Single selection
            // clickFolderMode 1 = activate only. Clicking a group/folder row
            // selects it (fires activate → ACTIVE_GROUP_CHANGED) without
            // expanding. Only the ▶ expander arrow toggles expansion.
            clickFolderMode: 1,
            icon: (event, data) => {
                const d = data.node.data;
                if (d.isMetadata) return false; // no icon for metadata lines
                if (d.isGroup) return GROUP_ICONS.has(d.groupIcon) ? `dataspec-group-${d.groupIcon}` : 'dataspec-group';
                // Sub-group / country folders: the icon their type's tree gave, else a folder
                if ((d.isSubgroup || d.isCountryFolder) && !d.treeIcon) return 'dataspec-group';
                // Child nodes carry their icon; dataset nodes show their type's.
                const icon = d.treeIcon || typeIcon(d.dataSpec, projectManager.getDataset(d.datasetId));
                return { html: `<span style="color: ${icon.color}">${icon.char}</span>` };
            },
            activate: (event, data) => {
                const node = data.node;
                const d = node.data;
                if (d.isGroup || d.isSubgroup || d.isCountryFolder) {
                    // Group, sub-group, or country folder clicked — activate with resolved children
                    const childIds = self._resolveChildDatasetIds(node);
                    const groupKey = d.groupKey || d.subgroupKey || node.title;
                    projectManager.setActiveGroup(groupKey, childIds);
                } else if (d.datasetId && d.dataSpec) {
                    // Dataset node
                    self._onDatasetSelected(d.datasetId);
                } else if (d.datasetId) {
                    // Child node of a dataset (a bird, a country): its type may react
                    // (registration outliner.activate, with the click's event), else it selects its dataset
                    const type = typeRegistry.get(projectManager.getDataset(d.datasetId)?.dataSpec);
                    if (type?.outliner?.activate) type.outliner.activate(d, node, event);
                    else self._onDatasetSelected(d.datasetId);
                }
            },
            dblclick: (event, data) => {
                // Re-open RemoteDataPanel for a streamed dataset, pre-seeded
                // with its stored cascade query. Non-remote datasets pass
                // through untouched so the default Fancytree dblclick
                // behaviour (expand/collapse) still works for group rows.
                const d = data.node.data;
                if (d?.datasetId && !d.isGroup && !d.isSubgroup && !d.isCountryFolder && !d.isMetadata) {
                    return self._onDatasetDoubleClicked(d.datasetId);
                }
                return undefined;
            },
            renderNode: (event, data) => {
                const node = data.node;
                const $span = $(node.span);
                const d = node.data;

                // ── Clean up ALL custom buttons to prevent duplication on re-render ──
                $span.find('.outliner-visibility-toggle, .outliner-delete-btn').remove();

                // ── Metadata nodes: style only, no buttons ──
                if (d.isMetadata) {
                    $span.addClass('outliner-metadata-node');
                    return;
                }

                // ── Helper: create eye toggle ──
                const makeEye = (visible, title, onClick) => {
                    // The open eye in the system's colours (U+FE0F, and .visible's font-family emoji); the hidden one PRISM
                    // Symbols' slashed eye
                    const icon = visible ? '\uD83D\uDC41\uFE0F' : '\uD83D\uDC41\u200D\uD83D\uDDE8';
                    const $el = $(
                        `<span class="outliner-visibility-toggle ${visible ? 'visible' : ''}" title="${title}">${icon}</span>`
                    );
                    $el.on('click', (e) => {
                        e.stopPropagation();
                        onClick();
                    });
                    return $el;
                };

                // ── Helper: create trash button ──
                const makeTrash = (onClick) => {
                    const $el = $(`<span class="outliner-delete-btn" title="Remove dataset">\uD83D\uDDD1</span>`);
                    $el.on('click', (e) => {
                        e.stopPropagation();
                        onClick();
                    });
                    return $el;
                };

                // ── Determine node type and add appropriate buttons ──
                const $title = $span.find('.fancytree-title');

                if (d.isGroup || d.isSubgroup || d.isCountryFolder) {
                    const vis = self._getGroupVisibility(node);
                    $title.after(makeEye(vis, 'Toggle group visibility', () => self._toggleGroupVisibility(node)));
                } else if (d.toggle && d.datasetId) {
                    // Child node its type shows and hides (registration outliner.toggle)
                    $title.after(makeEye(d.visible !== false, d.toggle, () => self._toggleChildNode(node)));
                    if (d.color) $span.find('.fancytree-icon').css('color', d.color);
                } else if (d.isTSPeriod) {
                    // TS period — clickable only, no toggle buttons
                } else if (d.isMetaDAGSample || d.isMetaDAGPathway) {
                    const vis = d.visible !== false;
                    $title.after(
                        makeEye(vis, `Toggle ${d.metadagType}`, () =>
                            self._toggleMetaDAGVisibility(d.datasetId, d.metadagKey, d.metadagType, node)
                        )
                    );
                } else if (d.isKEGGCategory) {
                    const vis = d.visible !== false;
                    $title.after(
                        makeEye(vis, 'Toggle category', () =>
                            self._toggleKEGGCategoryVisibility(d.datasetId, d.keggId)
                        )
                    );
                } else if (d.isKEGGPathway) {
                    const vis = d.visible !== false;
                    $title.after(
                        makeEye(vis, 'Toggle pathway', () =>
                            self._toggleKEGGPathwayVisibility(d.datasetId, d.categoryId, d.keggId)
                        )
                    );
                } else if (d.isKEGGCompound) {
                    // Compound leaves — selectable only, no visibility toggle
                } else if (d.noButtons) {
                    // A child row its type gives no buttons: the dataset's own would act on the whole dataset
                } else if (d.datasetId) {
                    // Dataset-level node (root folder): trash + eye
                    const dataset = projectManager.getDataset(d.datasetId);
                    const vis = dataset ? dataset.visualization.visible : true;
                    const $eye = makeEye(vis, 'Toggle visibility', () => self._toggleDatasetVisibility(d.datasetId));
                    const $trash = makeTrash(() => self._removeDataset(d.datasetId));
                    // Order: title → trash → eye (right-aligned via CSS margin-left:auto on trash)
                    $title.after($eye).after($trash);
                }

                // ── RDS badge for remote-origin datasets ──
                // Only shown when the dataset is currently remote (not converted to static).
                // Datasets converted to static keep remoteQuery for Phase 4 round-trip
                // but lose the badge.
                $span.find('.outliner-rds-badge').remove();
                if (d.datasetId) {
                    const ds = projectManager.getDataset(d.datasetId);
                    if (ds?.dataSource?.type === 'remote') {
                        const $badge = $(
                            '<span class="outliner-rds-badge" title="Remote Data Stream">\uD83D\uDCE1</span>'
                        );
                        $span.find('.fancytree-custom-icon, .fancytree-icon').first().after($badge);
                    }
                }
            },
            extensions: ['filter', 'dnd5'],
            filter: {
                autoApply: true,
                autoExpand: true,
                counter: false,
                fuzzy: true,
                highlight: true,
                mode: 'hide',
            },
            dnd5: {
                autoExpandMS: 400,
                preventForeignNodes: true,
                preventNonNodes: true,
                preventRecursion: true,
                preventVoidMoves: true,
                dragStart: (node) => {
                    // Allow dragging top-level nodes (groups or root datasets) for render order
                    if (node.data.isMetadata) return false;
                    if (node.getLevel() === 1) return true; // top-level tree nodes
                    // A dataset's child row, when its type moves it (registration outliner.drag)
                    return !!self._typeOutliner(node)?.drag?.(node.data, node);
                },
                dragEnter: (node, data) => {
                    const dragged = data.otherNode;
                    if (dragged && dragged.getLevel() > 1) {
                        // A child row: inside its own dataset, where its type says (registration
                        // outliner.dropModes: 'over', 'before', 'after', or false)
                        if (node.data?.datasetId !== dragged.data.datasetId) return false;
                        return self._typeOutliner(dragged)?.dropModes?.(dragged.data, node) || false;
                    }
                    if (node.getLevel() !== 1) return false;
                    if (node.data.isMetadata) return false;
                    if (data.otherNode === node) return false;
                    return ['before', 'after'];
                },
                dragOver: () => {
                    // Clear stale indicators from ALL nodes, fancytree re-applies to current target
                    self._clearDropClasses();
                },
                dragEnd: () => {
                    self._clearDropClasses();
                },
                dragDrop: (node, data) => {
                    self._clearDropClasses();
                    // A child row: its type moves it (registration outliner.drop), then shows its tree again
                    if (data.otherNode && data.otherNode.getLevel() > 1) {
                        self._typeOutliner(data.otherNode)?.drop?.(data.otherNode.data, node, data.hitMode);
                        return;
                    }
                    // Handle reorder
                    self._onDatasetReorder(data.otherNode, node, data.hitMode);
                },
            },
        });

        this.fancytree = $.ui.fancytree.getTree(this.treeElement);

        // Resize is now handled by DockablePanelMixin

        // ── Context menu on right-click ──
        $(this.treeElement).on('contextmenu', '.fancytree-node', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const node = $.ui.fancytree.getNode(e.target);
            if (node) this._showNodeContextMenu(e.pageX, e.pageY, node);
        });

        // ── Hover: a dataset's child row tells its type (registration outliner.hover(d, node, entering)); a dataset's
        // own row, its layer (`dataset:outliner-hover`: Kaveh 2026-11-26, "highlight the extents of a layer when I
        // hover it in the Outliner") ──
        let hovered = null;
        const hover = (node, entering) => {
            const d = node?.data;
            if (!d?.datasetId) return;
            if (d.dataSpec) {
                eventBus.emit('dataset:outliner-hover', { datasetId: d.datasetId, entering });
                return;
            }
            typeRegistry.get(projectManager.getDataset(d.datasetId)?.dataSpec)?.outliner?.hover?.(d, node, entering);
        };
        $(this.treeElement).on('mouseover', '.fancytree-node', (e) => {
            const node = $.ui.fancytree.getNode(e.target);
            if (node === hovered) return;
            if (hovered) hover(hovered, false);
            hovered = node;
            hover(node, true);
        });
        $(this.treeElement).on('mouseleave', () => {
            if (hovered) hover(hovered, false);
            hovered = null;
        });

        log.info('Fancytree initialized');
    }

    /**
     * Create fallback tree without Fancytree (vanilla JS)
     * @private
     */
    _createFallbackTree() {
        this.treeElement.innerHTML = '';
        this.treeElement.className = 'outliner-fallback-tree';

        // Create simple list
        const list = document.createElement('ul');
        list.style.cssText = `
            list-style: none;
            padding: 0;
            margin: 0;
        `;

        const datasets = projectManager.getAllDatasets();
        const activeId = projectManager.activeDatasetId;

        if (datasets.length === 0) {
            const emptyItem = document.createElement('li');
            emptyItem.style.cssText = `
                padding: 20px;
                text-align: center;
                color: #666;
                font-style: italic;
            `;
            emptyItem.textContent = 'No datasets loaded';
            list.appendChild(emptyItem);
        } else {
            datasets.forEach((dataset) => {
                const item = document.createElement('li');
                const isActive = dataset.id === activeId;
                item.style.cssText = `
                    display: flex;
                    align-items: center;
                    padding: 6px 10px;
                    margin: 2px 0;
                    border-radius: 3px;
                    cursor: pointer;
                    background: ${isActive ? 'rgba(79, 195, 247, 0.2)' : 'transparent'};
                    border-left: ${isActive ? '3px solid #4fc3f7' : '3px solid transparent'};
                `;
                item.dataset.id = dataset.id;

                // Icon of the dataset's type
                const icon = document.createElement('span');
                const { char: iconChar, color: iconColor } = typeIcon(dataset.dataSpec, dataset);

                icon.style.cssText = `
                    width: 16px;
                    margin-right: 8px;
                    color: ${iconColor};
                `;
                icon.textContent = iconChar;
                item.appendChild(icon);

                // Name
                const name = document.createElement('span');
                name.style.cssText = `
                    flex: 1;
                    color: ${isActive ? '#4fc3f7' : '#b0b0c0'};
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                `;
                name.textContent = dataset.name;
                name.title = dataset.name;
                item.appendChild(name);

                // Visibility toggle
                const toggle = document.createElement('span');
                toggle.className = 'outliner-visibility-toggle' + (dataset.visualization.visible ? ' visible' : '');
                toggle.style.cssText = `
                    margin-left: auto;
                    cursor: pointer;
                    color: ${dataset.visualization.visible ? '#4fc3f7' : '#666'};
                `;
                toggle.textContent = dataset.visualization.visible
                    ? '\uD83D\uDC41\uFE0F'
                    : '\uD83D\uDC41\u200D\uD83D\uDDE8';
                toggle.title = 'Toggle visibility';
                toggle.addEventListener('click', (e) => {
                    e.stopPropagation();
                    this._toggleDatasetVisibility(dataset.id);
                });

                // Delete button (fallback tree)
                const deleteBtn = document.createElement('span');
                deleteBtn.className = 'outliner-delete-btn';
                deleteBtn.style.cssText = `
                    cursor: pointer;
                    margin-left: auto;
                    font-size: 12px;
                    opacity: 0.5;
                `;
                deleteBtn.textContent = '\uD83D\uDDD1';
                deleteBtn.title = 'Remove dataset';
                deleteBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    this._removeDataset(dataset.id);
                });

                item.appendChild(deleteBtn);
                item.appendChild(toggle);

                // Click to select
                item.addEventListener('click', () => {
                    this._onDatasetSelected(dataset.id);
                });

                // Double-click to re-open RemoteDataPanel for remote-origin datasets
                item.addEventListener('dblclick', () => {
                    this._onDatasetDoubleClicked(dataset.id);
                });

                // Hover effect
                item.addEventListener('mouseenter', () => {
                    if (!isActive) {
                        item.style.background = 'rgba(60, 60, 90, 0.3)';
                    }
                });
                item.addEventListener('mouseleave', () => {
                    if (!isActive) {
                        item.style.background = 'transparent';
                    }
                });

                list.appendChild(item);
            });
        }

        this.treeElement.appendChild(list);
        this._updateFooter();
    }

    /**
     * Build tree data structure from ProjectManager.
     * Each dataset is a root-level folder with its type's icon, ordered by
     * the type's outliner order (registration), then by name. A type's
     * outliner.tree adds its own child folders (else metadata rows only).
     * @returns {Array} Tree data for Fancytree (flat list of root folders)
     * @private
     */
    _buildTreeData() {
        const datasets = projectManager.getAllDatasets();
        const activeId = projectManager.activeDatasetId;
        const outlinerOf = (ds) => typeRegistry.get(ds.dataSpec)?.outliner || {};

        const sorted = [...datasets].sort((a, b) => {
            const pa = outlinerOf(a).order ?? 5;
            const pb = outlinerOf(b).order ?? 5;
            return pa !== pb ? pa - pb : a.name.localeCompare(b.name);
        });

        const flatNodes = sorted.map((dataset) => {
            const metaChildren = this._buildMetadataChildren(dataset);
            const tree = outlinerOf(dataset).tree?.(dataset, metaChildren);
            const node = {
                title: dataset.name,
                key: dataset.id,
                active: dataset.id === activeId,
                expanded: !!tree?.expanded,
                folder: true,
                data: {
                    datasetId: dataset.id,
                    dataSpec: dataset.dataSpec,
                    visible: dataset.visualization.visible,
                },
                children: tree ? tree.children : metaChildren,
                _group: dataset.dataMetadata?.group || null,
                // Its group's icon and fold, as its data gives them
                _groupIcon: dataset.dataMetadata?.groupIcon || null,
                _groupFlatten: !!dataset.dataMetadata?.groupFlatten,
            };
            // Types that pivot their datasets into sub-group / country folders; else the dataset's own
            // sub-folder (dataMetadata.subgroup: a bundle's rows shown and hidden by one eye)
            if (tree && 'subgroup' in tree) node._subgroup = tree.subgroup || null;
            else if (dataset.dataMetadata?.subgroup) node._subgroup = dataset.dataMetadata.subgroup;
            if (tree && 'country' in tree) node._country = tree.country || null;
            if (tree?.subgroupIcon) node._subgroupIcon = tree.subgroupIcon;
            if (tree?.subgroupExpanded) node._subgroupExpanded = true;
            if (tree?.countryIcon) node._countryIcon = tree.countryIcon;
            return node;
        });

        // Wrap nodes with the same _group into a group folder; its icon (an
        // icon class, else a plain folder) and fold come from its datasets
        const grouped = [];
        const groupMap = {};
        for (const node of flatNodes) {
            const g = node._group;
            const { _groupIcon: icon, _groupFlatten: flatten } = node;
            delete node._group;
            delete node._groupIcon;
            delete node._groupFlatten;
            if (g) {
                if (!groupMap[g]) {
                    groupMap[g] = {
                        title: g,
                        key: `_group_${g}`,
                        expanded: true,
                        folder: true,
                        data: { isGroup: true, groupKey: g, groupIcon: null, groupFlatten: false },
                        children: [],
                    };
                    grouped.push(groupMap[g]);
                }
                const data = groupMap[g].data;
                data.groupIcon ||= icon;
                data.groupFlatten ||= flatten;
                groupMap[g].children.push(node);
            } else {
                grouped.push(node);
            }
        }

        // Sub-group by subgroup (e.g. "Projections" ribbon within CIESM TS)
        // — done before country pivoting so ribbon stations get their own
        // country folders under the Projections sub-group rather than mixing
        // with real-data stations.
        for (const grp of grouped) {
            if (!grp.data?.isGroup || !grp.children?.length) continue;
            const hasSubgroup = grp.children.some((c) => c._subgroup);
            if (!hasSubgroup) continue;

            const subgroupMap = {};
            const newChildren = [];
            for (const child of grp.children) {
                const sg = child._subgroup;
                const sgIcon = child._subgroupIcon;
                const sgOpen = !!child._subgroupExpanded;
                delete child._subgroup;
                delete child._subgroupIcon;
                delete child._subgroupExpanded;
                if (sg) {
                    if (!subgroupMap[sg]) {
                        subgroupMap[sg] = {
                            title: sg,
                            key: `${grp.key}_sub_${sg}`,
                            // Closed unless its datasets' type says so (e.g. a GEOTRACES section)
                            expanded: sgOpen,
                            folder: true,
                            data: {
                                isSubgroup: true,
                                subgroupKey: `${grp.data.groupKey}/${sg}`,
                                treeIcon: sgIcon,
                            },
                            children: [],
                        };
                        newChildren.push(subgroupMap[sg]);
                    }
                    subgroupMap[sg].children.push(child);
                } else {
                    newChildren.push(child);
                }
            }
            grp.children = newChildren;
        }

        // Sub-group by country within groups that have country-tagged datasets
        const pivotCountries = (parent) => {
            if (!parent.children?.length) return;
            const hasCountry = parent.children.some((c) => c._country);
            if (!hasCountry) return;

            const countryMap = {};
            const newChildren = [];
            for (const child of parent.children) {
                const country = child._country;
                const countryIcon = child._countryIcon;
                delete child._country;
                delete child._countryIcon;
                if (country) {
                    if (!countryMap[country]) {
                        countryMap[country] = {
                            title: country,
                            key: `${parent.key}_country_${country}`,
                            expanded: !parent.data?.isSubgroup,
                            folder: true,
                            data: {
                                isCountryFolder: true,
                                treeIcon: countryIcon,
                                groupKey: `${parent.data.groupKey || parent.data.subgroupKey || parent.key}/${country}`,
                            },
                            children: [],
                        };
                        newChildren.push(countryMap[country]);
                    }
                    countryMap[country].children.push(child);
                } else {
                    newChildren.push(child);
                }
            }
            parent.children = newChildren;
        };

        for (const grp of grouped) {
            if (!grp.data?.isGroup || !grp.children?.length) continue;
            // First pivot countries inside any subgroup folders (e.g. Projections)
            for (const child of grp.children) {
                if (child.data?.isSubgroup) pivotCountries(child);
            }
            // Then pivot countries among remaining direct children of the group
            pivotCountries(grp);
        }

        // Fold a group whose datasets say so (dataMetadata.groupFlatten, e.g.
        // the IHO S-100 products) into its only dataset: group → dataset →
        // periods would add a useless middle layer. Groups that do not say so
        // keep their dataset folder even when reduced to a single child.
        for (const grp of grouped) {
            if (!grp.data?.isGroup || !grp.data.groupFlatten) continue;
            if (grp.children?.length !== 1) continue;
            const only = grp.children[0];
            if (!only.data?.datasetId || only.data.isCountryFolder) continue;
            grp.data.datasetId = only.data.datasetId;
            grp.data.dataSpec = only.data.dataSpec;
            grp.data.visible = only.data.visible;
            grp.children = only.children || [];
            grp.expanded = true;
        }

        return grouped;
    }

    /**
     * Resolve all dataset IDs under a tree node (recursively)
     * @param {Object} node - Fancytree node
     * @returns {string[]} Deduplicated dataset IDs
     * @private
     */
    _resolveChildDatasetIds(node) {
        const ids = new Set();
        if (node.data?.datasetId) ids.add(node.data.datasetId);
        const collect = (n) => {
            if (n.children) {
                for (const child of n.children) {
                    if (child.data.datasetId) ids.add(child.data.datasetId);
                    collect(child);
                }
            }
        };
        collect(node);
        return [...ids];
    }

    /**
     * Determine tri-state visibility for a group/sub-group node.
     * Returns true if all children visible, false if all hidden.
     * @param {Object} node - Fancytree group node
     * @returns {boolean} true = all visible, false = any hidden
     * @private
     */
    _getGroupVisibility(node) {
        const childIds = this._resolveChildDatasetIds(node);
        if (childIds.length === 0) return false;
        return childIds.every((id) => {
            const ds = projectManager.getDataset(id);
            return ds ? ds.visualization.visible : false;
        });
    }

    /**
     * Toggle visibility for all datasets under a group/sub-group node.
     * Tri-state: mixed → all ON, all ON → all OFF, all OFF → all ON.
     * @param {Object} node - Fancytree group node
     * @private
     */
    _toggleGroupVisibility(node) {
        const childIds = this._resolveChildDatasetIds(node);
        if (childIds.length === 0) return;

        // Tri-state: mixed/all-off → all ON, all ON → all OFF
        const newVisible = !this._getGroupVisibility(node);
        const rows = [];
        const before = {};
        const after = {};

        for (const id of childIds) {
            const ds = projectManager.getDataset(id);
            if (!ds) continue;
            rows.push(rowOf(ds));
            before[id] = ds.visualization.visible !== false;
            after[id] = newVisible;
            if (ds.visualization.visible !== newVisible) {
                ds.setVisible(newVisible);
            }
        }
        // One step of the project's history; its rows come back as they were, a mixed group too
        projectHistory.record({
            kind: 'eye',
            label: `${newVisible ? 'Show' : 'Hide'} ${node.title} (${rowsLabel(rows)})`,
            rows,
            before,
            after,
        });

        // Re-render group + children to update eye icons
        node.render(true);
        node.visit((child) => child.render(true));
        // The user's eye click (the Data Centre orbit glides its pivot: Kaveh 2026-11-27)
        eventBus.emit('dataset:outliner-eye', { datasetIds: childIds, visible: newVisible });

        log.info(`Group visibility toggled: ${node.title} → ${newVisible} (${childIds.length} datasets)`);
    }

    /**
     * Build metadata info children for a dataset
     * @param {Object} dataset
     * @returns {Array} Tree node children with metadata
     * @private
     */
    _buildMetadataChildren(dataset) {
        const meta = [];
        const addMeta = (label, value) => {
            if (value !== undefined && value !== null && value !== '') {
                meta.push({
                    title: `${label}: ${value}`,
                    key: `${dataset.id}_meta_${label}`,
                    icon: false,
                    data: { isMetadata: true },
                });
            }
        };

        // Description
        const desc = dataset.dataMetadata?.description;
        if (desc) addMeta('Info', desc);

        // Data source
        const src = dataset.dataSource;
        if (src?.path) addMeta('Source', src.path);
        else if (src?.metadataPath) addMeta('Source', src.metadataPath);

        // Type-specific rows (registration outliner.rows)
        const rows = typeRegistry.get(dataset.dataSpec)?.outliner?.rows?.(dataset) || [];
        for (const [label, value] of rows) addMeta(label, value);

        addMeta('Projection', dataset.visualization?.projection);

        return meta;
    }

    /**
     * Toggle visibility for a KEGG category (all pathways & compounds within)
     * @param {string} datasetId
     * @param {string} categoryId
     * @private
     */
    _toggleKEGGCategoryVisibility(datasetId, categoryId) {
        const dataset = projectManager.getDataset(datasetId);
        if (!dataset?.keggMetadata?.hierarchy) return;

        const cat = dataset.keggMetadata.hierarchy.find(c => c.id === categoryId);
        if (!cat) return;

        const newVisible = cat.visible === false;
        cat.visible = newVisible;
        for (const pw of cat.pathways) pw.visible = newVisible;

        eventBus.emit('kegg:visibility:changed', {
            datasetId, categoryId, visible: newVisible,
        });

        // Update tree nodes
        const catNode = this.fancytree?.getNodeByKey(`${datasetId}_kegg_cat_${categoryId}`);
        if (catNode) {
            catNode.data.visible = newVisible;
            catNode.visit(child => { child.data.visible = newVisible; });
            catNode.render(true);
            catNode.visit(child => child.render(true));
        }
    }

    /**
     * Toggle visibility for a KEGG pathway
     * @param {string} datasetId
     * @param {string} categoryId
     * @param {string} pathwayId
     * @private
     */
    _toggleKEGGPathwayVisibility(datasetId, categoryId, pathwayId) {
        const dataset = projectManager.getDataset(datasetId);
        if (!dataset?.keggMetadata?.hierarchy) return;

        const cat = dataset.keggMetadata.hierarchy.find(c => c.id === categoryId);
        if (!cat) return;
        const pw = cat.pathways.find(p => p.id === pathwayId);
        if (!pw) return;

        const newVisible = pw.visible === false;
        pw.visible = newVisible;

        eventBus.emit('kegg:visibility:changed', {
            datasetId, categoryId, pathwayId, visible: newVisible,
        });

        const pwNode = this.fancytree?.getNodeByKey(`${datasetId}_kegg_pw_${pathwayId}`);
        if (pwNode) {
            pwNode.data.visible = newVisible;
            pwNode.render(true);
            // Update parent category eye
            const catNode = this.fancytree?.getNodeByKey(`${datasetId}_kegg_cat_${categoryId}`);
            if (catNode) catNode.render(true);
        }
    }

    /**
     * Toggle visibility for a MetaDAG tree node (sample or pathway).
     * Cascades to children and emits event for 3D renderer.
     * @private
     */
    _toggleMetaDAGVisibility(datasetId, nodeKey, nodeType, treeNode) {
        const newVisible = treeNode.data.visible === false;
        treeNode.data.visible = newVisible;
        // Cascade to children
        treeNode.visit(child => { child.data.visible = newVisible; });
        treeNode.render(true);
        treeNode.visit(child => child.render(true));

        eventBus.emit('metadag:visibility:changed', {
            datasetId, nodeKey, nodeType, visible: newVisible,
        });
    }

    /**
     * Bind event handlers
     * @private
     */
    _bindEvents() {
        // Store unsubscribe handles for cleanup in dispose()
        this._unsubs = [];

        // Project events; every new project (File > New, each example or project opened) unticks "On select go to"
        this._unsubs.push(
            eventBus.on(ProjectEvents.NEW_PROJECT, () => {
                this.goToOnSelect = false;
                this._refreshTree();
            })
        );
        this._unsubs.push(eventBus.on(ProjectEvents.PROJECT_LOADED, () => this._refreshTree()));
        this._unsubs.push(eventBus.on(ProjectEvents.DATASET_ADDED, () => this._refreshTree()));
        this._unsubs.push(eventBus.on(ProjectEvents.DATASET_REMOVED, () => this._refreshTree()));
        this._unsubs.push(
            eventBus.on(ProjectEvents.ACTIVE_DATASET_CHANGED, ({ datasetId }) => {
                this._setActiveNode(datasetId);
            })
        );
        this._unsubs.push(
            eventBus.on(ProjectEvents.ACTIVE_GROUP_CHANGED, ({ groupKey }) => {
                // Set group node as active (highlight) — key format: _group_<name>
                if (this.fancytree) {
                    const node = this.fancytree.getNodeByKey(`_group_${groupKey}`);
                    if (node) {
                        node.setActive(true);
                    } else {
                        // Try country-folder key format for sub-groups
                        this.fancytree.visit((n) => {
                            if (n.data.groupKey === groupKey) {
                                n.setActive(true);
                                return false; // stop
                            }
                        });
                    }
                }
            })
        );

        // Re-render a node's eye icon when its dataset's visibility flips from
        // outside the Outliner (e.g. "Go to layer" auto-unhiding a hidden layer).
        this._unsubs.push(
            eventBus.on(DatasetEvents.VISIBILITY_CHANGED, ({ datasetId }) => {
                if (!this.fancytree) return;
                const node = this.fancytree.getNodeByKey(datasetId);
                if (node) node.render(true);
                // Also refresh ancestor group/country nodes so tri-state eyes stay accurate
                this.fancytree.visit((n) => {
                    if (
                        (n.data.isGroup || n.data.isCountryFolder) &&
                        this._resolveChildDatasetIds(n).includes(datasetId)
                    ) {
                        n.render(true);
                    }
                });
            })
        );

        // Keyboard shortcut for filtering (when panel is visible)
        this.searchInput.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                this.searchInput.value = '';
                this._onSearch();
                this.searchInput.blur();
            }
        });
    }

    /**
     * Handle search input
     * @private
     */
    _onSearch() {
        clearTimeout(this.searchTimeout);
        this.searchTimeout = setTimeout(() => {
            const query = this.searchInput.value.trim();

            if (this.fancytree) {
                // Use Fancytree filter extension
                if (query) {
                    this.fancytree.filterNodes(query, { autoExpand: true });
                } else {
                    this.fancytree.clearFilter();
                }
            } else {
                // Fallback: simple filter
                this._filterFallbackTree(query);
            }
        }, 200);
    }

    /**
     * Filter fallback tree by search query
     * @param {string} query
     * @private
     */
    _filterFallbackTree(query) {
        const items = this.treeElement.querySelectorAll('li[data-id]');
        const lowerQuery = query.toLowerCase();

        items.forEach((item) => {
            const dataset = projectManager.getDataset(item.dataset.id);
            if (dataset) {
                const matches = !query || dataset.name.toLowerCase().includes(lowerQuery);
                item.style.display = matches ? '' : 'none';
            }
        });
    }

    /**
     * Handle dataset selection
     * @param {string} datasetId
     * @private
     */
    _onDatasetSelected(datasetId) {
        // Always fire setActiveDataset — even if already active — so the
        // ACTIVE_DATASET_CHANGED handler rebuilds per-dataset controls.
        // This handles the case where a dataset was auto-activated during
        // init (before the handler was registered) and never got controls.
        projectManager.setActiveDataset(datasetId);
        log.info('Dataset selected:', datasetId);
    }

    /**
     * Handle double-click on a dataset row. Remote-origin datasets re-open
     * the Remote Data Stream panel, where the page has it. RDSP cascade
     * queries (protocolId set) use the existing reconfigure flow; generic
     * REST-API queries open the panel with query info display.
     * @param {string} datasetId
     * @returns {boolean|undefined} false when handled
     * @private
     */
    _onDatasetDoubleClicked(datasetId) {
        const dataset = projectManager.getDataset(datasetId);
        if (!dataset) return undefined;
        const query = dataset.dataMetadata?.remoteQuery;
        if (!query || !this.remoteQueries) return undefined;

        if (query.protocolId) {
            // RDSP cascade query (ERDDAP, OPeNDAP, etc.)
            eventBus.emit('remote:reconfigure', { dataset });
            log.info(`Remote dataset dblclick → reconfigure: ${dataset.name}`);
        } else {
            // Generic remote query (REST-API, etc.)
            eventBus.emit('remote:show-query', { dataset });
            log.info(`Remote dataset dblclick → show query: ${dataset.name}`);
        }
        return false;
    }

    /**
     * Show context menu for a Fancytree node.
     * @param {number} x — pageX
     * @param {number} y — pageY
     * @param {Object} node — Fancytree node
     * @private
     */
    /**
     * The outliner hooks of a row's type (its dataset's registration `outliner`)
     * @param {Object} node - A Fancytree node
     * @returns {Object|null}
     * @private
     */
    _typeOutliner(node) {
        const dataset = node?.data?.datasetId ? projectManager.getDataset(node.data.datasetId) : null;
        return (dataset && typeRegistry.get(dataset.dataSpec)?.outliner) || null;
    }

    _showNodeContextMenu(x, y, node) {
        const d = node.data;
        if (!d?.datasetId || d.isMetadata) return;

        const dataset = projectManager.getDataset(d.datasetId);
        if (!dataset) return;

        // A stream's items, where the page answers them (its Remote Data panel)
        const query = this.remoteQueries ? dataset.dataMetadata?.remoteQuery : null;
        const isCurrentlyRemote = this.remoteQueries && dataset.dataSource?.type === 'remote';
        const hasQuery = !!query;

        const items = [];

        // "View remote query" — any dataset with stored query (remote or converted)
        items.push({
            label: 'View remote query...',
            icon: '\uD83D\uDCE1',
            visible: hasQuery,
            action: () => {
                if (query?.protocolId) {
                    eventBus.emit('remote:reconfigure', { dataset });
                } else {
                    eventBus.emit('remote:show-query', { dataset });
                }
            },
        });

        // "Convert to static" — only for currently-remote datasets
        items.push({
            label: 'Convert to static...',
            icon: '\uD83D\uDCBE',
            visible: isCurrentlyRemote,
            action: () => eventBus.emit('dataset:convert-to-static', { dataset }),
        });

        // "Switch to remote" — only for static datasets with saved query
        items.push({
            label: 'Switch to remote...',
            icon: '\uD83D\uDD04',
            visible: !isCurrentlyRemote && hasQuery,
            action: () => eventBus.emit('dataset:switch-to-remote', { dataset }),
        });

        // The reference terrain: the elevation DEM drapes, seabed culling and placement read
        const terrain = this.terrain;
        const holds = terrain?.datasetId === dataset.id;
        items.push({
            label: holds ? 'Reference terrain' : 'Use as reference terrain',
            icon: holds ? '\u2713' : '\u26F0',
            visible: !!terrain?.accepts(dataset.id),
            enabled: !holds,
            action: () => terrain.use(dataset.id),
        });

        // The row's own items, as its type gives them (registration outliner.menu(d, node): a child row's)
        for (const item of this._typeOutliner(node)?.menu?.(d, node) || []) items.push(item);

        // Only show if there are visible items
        const visibleItems = items.filter((i) => i.visible !== false);
        if (visibleItems.length) this._contextMenu.show(x, y, items);
    }

    /**
     * Toggle dataset visibility
     * @param {string} datasetId
     * @private
     */
    _toggleDatasetVisibility(datasetId) {
        const dataset = projectManager.getDataset(datasetId);
        if (dataset) {
            const newVisible = !dataset.visualization.visible;
            dataset.setVisible(newVisible);
            projectHistory.record({
                kind: 'eye',
                label: `${newVisible ? 'Show' : 'Hide'} ${dataset.name}`,
                rows: [rowOf(dataset)],
                before: { [datasetId]: !newVisible },
                after: { [datasetId]: newVisible },
            });

            // Update UI
            if (this.fancytree) {
                const node = this.fancytree.getNodeByKey(datasetId);
                if (node) {
                    node.render(true);
                    // Re-render parent group/countryFolder nodes so tri-state eye icon updates
                    let parent = node.parent;
                    while (parent && !parent.isRootNode()) {
                        if (parent.data.isGroup || parent.data.isCountryFolder) {
                            parent.render(true);
                        }
                        parent = parent.parent;
                    }
                }
            } else {
                this._refreshTree();
            }
            // The user's eye click (the Data Centre orbit glides its pivot: Kaveh 2026-11-27)
            eventBus.emit('dataset:outliner-eye', { datasetIds: [datasetId], visible: newVisible });

            log.info(`Dataset visibility toggled: ${dataset.name} -> ${newVisible}`);
        }
    }

    /**
     * Shows rows' eyes as code set them (an undo or redo): their rows and every
     * folder above them (groups, sub-folders, countries: their tri-state eyes).
     * @param {string[]} datasetIds
     */
    showVisibility(datasetIds) {
        if (!this.fancytree) {
            this._refreshTree();
            return;
        }
        const seen = new Set();
        for (const id of datasetIds) {
            for (let node = this.fancytree.getNodeByKey(id); node && !node.isRootNode(); node = node.parent) {
                if (seen.has(node)) break;
                seen.add(node);
                node.render(true);
            }
        }
    }

    /**
     * Remove a dataset from the project after confirmation
     * @param {string} datasetId
     * @private
     */
    _removeDataset(datasetId) {
        const dataset = projectManager.getDataset(datasetId);
        if (!dataset) return;

        const confirmed = confirm(`Remove dataset "${dataset.name}" from the project?`);
        if (!confirmed) return;

        // What brings it back (Edit > Undo), taken before it is hidden: its entry as a portable save writes it
        const entry = saveEntry(dataset, { portable: true });
        const selected = projectManager.activeDatasetId === datasetId;

        // Hide the dataset first
        dataset.setVisible(false);

        // Remove from ProjectManager (the host disposes its layer)
        projectManager.removeDataset(datasetId);
        if (entry) {
            projectHistory.record({
                kind: 'remove',
                label: `Remove ${dataset.name}`,
                rows: [rowOf(dataset)],
                before: { entry, selected },
                after: null,
            });
        }

        log.info(`Dataset removed: ${dataset.name} (${datasetId})`);
    }

    /**
     * Eye of a dataset's child node: its type shows or hides what the node
     * stands for (registration outliner.toggle) and returns the new state,
     * which the node and its children take.
     * @param {Object} node - Fancytree node
     * @private
     */
    _toggleChildNode(node) {
        const d = node.data;
        const type = typeRegistry.get(projectManager.getDataset(d.datasetId)?.dataSpec);
        const visible = type?.outliner?.toggle?.(d);
        if (typeof visible !== 'boolean') return;
        node.visit((n) => {
            n.data.visible = visible;
        }, true);
        node.visit((n) => n.render(true), true);
        log.info(`${node.title} visibility toggled: ${visible}`);
    }

    /**
     * Handle dataset reorder via drag and drop
     * @param {Object} sourceNode - Dragged node
     * @param {Object} targetNode - Target node
     * @param {string} hitMode - 'before', 'after', or 'over'
     * @private
     */
    _clearDropClasses() {
        const tree = this.panel?.querySelector('#outliner-tree');
        if (!tree) return;
        tree.querySelectorAll(
            '.fancytree-drop-before, .fancytree-drop-after, .fancytree-drop-target, .fancytree-drop-over'
        ).forEach((el) => {
            el.classList.remove('fancytree-drop-before', 'fancytree-drop-after', 'fancytree-drop-target', 'fancytree-drop-over');
        });
    }

    _onDatasetReorder(sourceNode, targetNode, hitMode) {
        log.info('Dataset reorder:', {
            source: sourceNode.title,
            target: targetNode.title,
            hitMode: hitMode,
        });

        // Move the node in the tree
        if (hitMode === 'over') {
            sourceNode.moveTo(targetNode, 'child');
        } else {
            sourceNode.moveTo(targetNode, hitMode);
        }

        // Gather new render order: collect dataset IDs per top-level node (top to bottom)
        const tree = this.fancytree;
        if (!tree) return;
        const orderedIds = [];
        for (const topNode of tree.getRootNode().children || []) {
            // Collect all datasetIds under this top-level node
            if (topNode.data.datasetId) {
                orderedIds.push(topNode.data.datasetId);
            }
            topNode.visit((child) => {
                if (child.data.datasetId) orderedIds.push(child.data.datasetId);
            });
        }
        log.info('New render order (top→bottom):', orderedIds.length, 'datasets');
        eventBus.emit('dataset:render-order', { orderedIds });
    }

    /**
     * Set active node in tree
     * @param {string} datasetId
     * @private
     */
    _setActiveNode(datasetId) {
        if (this.fancytree) {
            const node = this.fancytree.getNodeByKey(datasetId);
            if (node) {
                node.setActive(true);
            }
        } else {
            // Fallback: refresh to update styling
            this._refreshTree();
        }
    }

    /**
     * Refresh the entire tree
     * @private
     */
    /** Public refresh — rebuilds the tree from current dataset state. */
    refresh() {
        this._refreshTree();
    }

    _refreshTree() {
        if (this.fancytree) {
            // Rebuild entire tree from flat dataset list
            this.fancytree.reload(this._buildTreeData());
        } else {
            // Fallback tree
            this._createFallbackTree();
        }

        this._updateFooter();
    }

    /**
     * Update footer with dataset count
     * @private
     */
    _updateFooter() {
        const count = projectManager.getDatasetCount();
        this.footer.textContent = `${count} dataset${count !== 1 ? 's' : ''}`;
    }

    /**
     * Show the panel
     */
    show() {
        this.panel.style.display = 'flex';
        this.visible = true;

        // Initialize Fancytree on first show (after jQuery is loaded)
        if (!this.fancytree) {
            // Clear any fallback content from _refreshTree calls during init
            this.treeElement.innerHTML = '';
            this._initFancytree();
        } else {
            this._refreshTree();
        }

        // Recalculate dock layout if docked
        if (this._dockMixin && this._dockMixin.dockState !== 'floating') {
            // DockManager will be set externally
        }

        log.info('OutlinerPanel shown');
    }

    /**
     * Hide the panel
     */
    hide() {
        this.panel.style.display = 'none';
        this.visible = false;
        log.info('OutlinerPanel hidden');
    }

    /**
     * Toggle panel visibility
     * @returns {boolean} New visibility state
     */
    toggle() {
        if (this.visible) {
            this.hide();
        } else {
            this.show();
        }
        return this.visible;
    }

    /**
     * Check if panel is visible
     * @returns {boolean}
     */
    isVisible() {
        return this.visible;
    }

    /**
     * Dispose of resources
     */
    dispose() {
        // Unsubscribe all EventBus listeners
        if (this._unsubs) {
            this._unsubs.forEach((unsub) => unsub());
            this._unsubs = null;
        }

        if (this.fancytree) {
            this.fancytree.destroy();
            this.fancytree = null;
        }

        if (this.panel && this.panel.parentNode) {
            this.panel.parentNode.removeChild(this.panel);
        }

        log.info('OutlinerPanel disposed');
    }
}
