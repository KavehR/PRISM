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
import { DataSpec, DatasetEvents } from '../../project/Dataset.js';
import { createLogger } from '../../utils/Logger.js';
import { ContextMenu } from '../components/ContextMenu.js';
import { formatDepthRange } from '../../utils/altitude.js';

const log = createLogger('OutlinerPanel');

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

        // Toolbar with search
        const toolbar = document.createElement('div');
        toolbar.className = 'outliner-toolbar';
        toolbar.style.cssText = `
            display: flex;
            align-items: center;
            padding: 8px;
            background: rgba(25, 25, 40, 0.5);
            border-bottom: 1px solid #333355;
            gap: 6px;
        `;

        // Search input
        this.searchInput = document.createElement('input');
        this.searchInput.type = 'text';
        this.searchInput.placeholder = 'Search datasets...';
        this.searchInput.style.cssText = `
            flex: 1;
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

            /* Custom icons for data types (both .fancytree-icon and .fancytree-custom-icon) */
            #outliner-tree .dataspec-volumetric::before {
                content: '\\25A6';
                color: #81d4fa;
            }

            #outliner-tree .dataspec-dem::before {
                content: '\\25B2';
                color: #a5d6a7;
            }

            #outliner-tree .dataspec-dem-tiled::before {
                content: '\\2630';
                color: #00d4ff;
            }

            #outliner-tree .dataspec-tracking::before {
                content: '\\2708';
                color: #ff9f43;
            }

            #outliner-tree .dataspec-individual::before {
                content: '\\25CF';
                color: inherit;
            }

            #outliner-tree .dataspec-country::before {
                content: '\\1F4C1';
                color: #ff9f43;
            }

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

            #outliner-tree .dataspec-group-ribbon::before {
                content: '\\1F380';
                color: #ab47bc;
            }

            #outliner-tree .dataspec-group-stream::before {
                content: '\\1F4E1';
                color: #4fc3f7;
            }

            #outliner-tree .dataspec-group-anchor::before,
            #outliner-tree .dataspec-s102::before,
            #outliner-tree .dataspec-s111::before {
                content: '\\2693';
                color: #4fc3f7;
            }

            #outliner-tree .dataspec-s104::before {
                content: '\\2693';
                color: #81d4fa;
            }

            #outliner-tree .dataspec-s111-tier::before {
                content: '\\1F4C1';
                color: #4fc3f7;
            }

            #outliner-tree .dataspec-s111-period::before {
                content: '\\1F4C5';
                color: #81d4fa;
            }

            #outliner-tree .dataspec-s111-layer::before {
                content: '\\2192';
                color: inherit;
            }

            #outliner-tree .dataspec-ts::before {
                content: '\\25A5';
                color: #ff7043;
            }

            #outliner-tree .dataspec-ts-period::before {
                content: '\\1F4C5';
                color: #ff7043;
            }

            #outliner-tree .dataspec-flag-it::before {
                content: '\\1F1EE\\1F1F9';
            }
            #outliner-tree .dataspec-flag-mt::before {
                content: '\\1F1F2\\1F1F9';
            }
            #outliner-tree .dataspec-flag-cy::before {
                content: '\\1F1E8\\1F1FE';
            }
            #outliner-tree .dataspec-flag-tr::before {
                content: '\\1F1F9\\1F1F7';
            }
            #outliner-tree .dataspec-flag-es::before {
                content: '\\1F1EA\\1F1F8';
            }
            #outliner-tree .dataspec-flag-fr::before {
                content: '\\1F1EB\\1F1F7';
            }
            #outliner-tree .dataspec-flag-hr::before {
                content: '\\1F1ED\\1F1F7';
            }
            #outliner-tree .dataspec-flag-gr::before {
                content: '\\1F1EC\\1F1F7';
            }
            #outliner-tree .dataspec-flag-eg::before {
                content: '\\1F1EA\\1F1EC';
            }
            #outliner-tree .dataspec-flag-ro::before {
                content: '\\1F1F7\\1F1F4';
            }
            #outliner-tree .dataspec-flag-bg::before {
                content: '\\1F1E7\\1F1EC';
            }
            #outliner-tree .dataspec-flag-lb::before { content: '\\1F1F1\\1F1E7'; }
            #outliner-tree .dataspec-flag-il::before { content: '\\1F1EE\\1F1F1'; }
            #outliner-tree .dataspec-flag-ps::before { content: '\\1F1F5\\1F1F8'; }
            #outliner-tree .dataspec-flag-ly::before { content: '\\1F1F1\\1F1FE'; }
            #outliner-tree .dataspec-flag-tn::before { content: '\\1F1F9\\1F1F3'; }
            #outliner-tree .dataspec-flag-dz::before { content: '\\1F1E9\\1F1FF'; }
            #outliner-tree .dataspec-flag-ma::before { content: '\\1F1F2\\1F1E6'; }
            #outliner-tree .dataspec-flag-al::before { content: '\\1F1E6\\1F1F1'; }
            #outliner-tree .dataspec-flag-ge::before { content: '\\1F1EC\\1F1EA'; }
            #outliner-tree .dataspec-flag-ru::before { content: '\\1F1F7\\1F1FA'; }
            #outliner-tree .dataspec-flag-ua::before { content: '\\1F1FA\\1F1E6'; }

            #outliner-tree .dataspec-coastlines::before {
                content: '\\2307';
                color: #ffcc80;
            }

            #outliner-tree .dataspec-overlay::before {
                content: '\\25A1';
                color: #ce93d8;
            }

            #outliner-tree .dataspec-default::before {
                content: '\\25CF';
                color: #888;
            }

            #outliner-tree .dataspec-kegg-network::before {
                content: '\\2B21';
                color: #80cbc4;
            }

            #outliner-tree .dataspec-kegg-category::before {
                content: '\\1F5C2';
                color: #80cbc4;
            }

            #outliner-tree .dataspec-kegg-pathway::before {
                content: '\\1F6E4';
                color: #b0bec5;
            }

            #outliner-tree .dataspec-kegg-compound::before {
                content: '\\2B22';
                color: #a5d6a7;
            }

            #outliner-tree .dataspec-group-kegg::before {
                content: '\\1F9EC';
                color: #80cbc4;
            }

            #outliner-tree .dataspec-metagenome::before {
                content: '\\1F30C';
                color: #ce93d8;
            }

            #outliner-tree .dataspec-metadag-sample::before {
                content: '\\1F9EA';
                color: #a5d6a7;
            }

            #outliner-tree .dataspec-metadag-pathway::before {
                content: '\\1F6E4';
                color: #90caf9;
            }

            #outliner-tree .dataspec-metadag-reaction::before {
                content: '\\2697';
                color: #ffcc80;
            }

            #outliner-tree .dataspec-metadag-item::before {
                content: '\\2022';
                color: #b0bec5;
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

            /* Delete button (🗑️) */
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

            /* Visibility toggle (👁️ / 👁️‍🗨️) */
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
                // Custom icon class based on data type
                const node = data.node;
                if (node.data.isMetadata) {
                    return false; // no icon for metadata lines
                } else if (node.data.isGroup) {
                    return node.data.groupIcon ? `dataspec-group-${node.data.groupIcon}` : 'dataspec-group';
                } else if (node.data.isSubgroup) {
                    return node.data.subgroupIcon ? `dataspec-group-${node.data.subgroupIcon}` : 'dataspec-group';
                } else if (node.data.isCountry) {
                    return 'dataspec-country';
                } else if (node.data.isIndividual) {
                    return 'dataspec-individual';
                } else if (node.data.dataSpec === DataSpec.VOLUMETRIC_3D) {
                    return 'dataspec-volumetric';
                } else if (node.data.dataSpec === DataSpec.DEM_3D) {
                    return 'dataspec-dem';
                } else if (node.data.dataSpec === DataSpec.DEM_TILED) {
                    return 'dataspec-dem-tiled';
                } else if (node.data.dataSpec === DataSpec.TRACKING_DATA) {
                    return 'dataspec-tracking';
                } else if (node.data.dataSpec === DataSpec.S111_CURRENT) {
                    return 'dataspec-s111';
                } else if (node.data.dataSpec === DataSpec.S102_BATHYMETRY) {
                    return 'dataspec-s102';
                } else if (node.data.dataSpec === DataSpec.S104_WATER_LEVEL) {
                    return 'dataspec-s104';
                } else if (node.data.isS111Tier) {
                    return 'dataspec-s111-tier';
                } else if (node.data.isS111Period) {
                    return 'dataspec-s111-period';
                } else if (node.data.isS111Layer) {
                    return 'dataspec-s111-layer';
                } else if (node.data.dataSpec === DataSpec.METAGENOME) {
                    return 'dataspec-metagenome';
                } else if (node.data.isMetaDAGSample) {
                    return 'dataspec-metadag-sample';
                } else if (node.data.isMetaDAGPathway) {
                    return 'dataspec-metadag-pathway';
                } else if (node.data.isMetaDAGReaction) {
                    return 'dataspec-metadag-reaction';
                } else if (node.data.isMetaDAGItem) {
                    return 'dataspec-metadag-item';
                } else if (node.data.dataSpec === DataSpec.KEGG_NETWORK) {
                    return 'dataspec-kegg-network';
                } else if (node.data.isKEGGCategory) {
                    return 'dataspec-kegg-category';
                } else if (node.data.isKEGGPathway) {
                    return 'dataspec-kegg-pathway';
                } else if (node.data.isKEGGCompound) {
                    return 'dataspec-kegg-compound';
                } else if (node.data.dataSpec === DataSpec.TS_WATER_COLUMN) {
                    return 'dataspec-ts';
                } else if (node.data.isTSPeriod) {
                    return 'dataspec-ts-period';
                } else if (node.data.isCountryFolder) {
                    return node.data.countryCode ? `dataspec-flag-${node.data.countryCode}` : 'dataspec-group';
                } else if (node.data.dataSpec === DataSpec.COASTLINES) {
                    return 'dataspec-coastlines';
                } else if (node.data.dataSpec === DataSpec.OVERLAY_2D) {
                    return 'dataspec-overlay';
                } else if (node.data.dataSpec === DataSpec.WMS_OVERLAY) {
                    return 'dataspec-overlay';
                } else if (node.data.dataSpec === DataSpec.WFS_VECTOR) {
                    return 'dataspec-overlay';
                }
                return 'dataspec-default';
            },
            activate: (event, data) => {
                const node = data.node;
                const d = node.data;
                if (d.isMetaDAGSample || d.isMetaDAGPathway || d.isMetaDAGReaction || d.isMetaDAGItem) {
                    // MetaDAG node clicked — emit selection event
                    eventBus.emit('metadag:node:selected', {
                        datasetId: d.datasetId,
                        nodeKey: d.metadagKey,
                        nodeType: d.metadagType,
                        name: node.title,
                    });
                } else if (d.isKEGGCategory || d.isKEGGPathway || d.isKEGGCompound) {
                    // KEGG node clicked — emit selection event for cross-view highlighting
                    eventBus.emit('kegg:node:selected', {
                        datasetId: d.datasetId,
                        keggId: d.keggId,
                        keggType: d.isKEGGCategory ? 'category'
                            : d.isKEGGPathway ? 'pathway' : 'compound',
                        name: node.title,
                    });
                } else if (d.isTSPeriod && d.periodIdx != null) {
                    // TS period clicked — switch active period (pass datasetId for multi-station)
                    if (window.APP?.setTSActivePeriod) {
                        window.APP.setTSActivePeriod(d.datasetId, d.periodIdx);
                    }
                } else if (d.isGroup || d.isSubgroup || d.isCountryFolder) {
                    // Group, sub-group, or country folder clicked — activate with resolved children
                    const childIds = self._resolveChildDatasetIds(node);
                    const groupKey = d.groupKey || d.subgroupKey || node.title;
                    projectManager.setActiveGroup(groupKey, childIds);
                } else if (
                    d.datasetId &&
                    !d.isMetadata &&
                    !d.isCountry &&
                    !d.isIndividual &&
                    !d.isS111Tier &&
                    !d.isS111Period &&
                    !d.isS111Layer &&
                    !d.isTSPeriod &&
                    !d.isKEGGCategory &&
                    !d.isKEGGPathway &&
                    !d.isKEGGCompound &&
                    !d.isMetaDAGSample &&
                    !d.isMetaDAGPathway &&
                    !d.isMetaDAGReaction &&
                    !d.isMetaDAGItem
                ) {
                    self._onDatasetSelected(d.datasetId);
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
                    const icon = visible ? '\uD83D\uDC41\uFE0F' : '\uD83D\uDC41\uFE0F\u200D\uD83D\uDDE8\uFE0F';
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
                    const $el = $(`<span class="outliner-delete-btn" title="Remove dataset">\uD83D\uDDD1\uFE0F</span>`);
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
                } else if (d.isCountry) {
                    const vis = d.visible !== false;
                    $title.after(
                        makeEye(vis, 'Toggle country', () => self._toggleCountryVisibility(d.datasetId, d.country))
                    );
                } else if (d.isIndividual) {
                    const vis = d.visible !== false;
                    $title.after(
                        makeEye(vis, 'Toggle individual', () =>
                            self._toggleIndividualVisibility(d.datasetId, d.individualKey)
                        )
                    );
                    if (d.color) $span.find('.fancytree-icon').css('color', d.color);
                } else if (d.isS111Tier) {
                    const vis = d.visible !== false;
                    $title.after(
                        makeEye(vis, 'Toggle tier', () => self._toggleS111TierVisibility(d.datasetId, d.tierKey))
                    );
                } else if (d.isS111Period) {
                    const vis = d.visible !== false;
                    $title.after(
                        makeEye(vis, 'Toggle period', () =>
                            self._toggleS111PeriodVisibility(d.datasetId, d.tierKey, d.periodKey)
                        )
                    );
                } else if (d.isS111Layer) {
                    const vis = d.visible !== false;
                    $title.after(
                        makeEye(vis, 'Toggle layer', () => self._toggleS111LayerVisibility(d.datasetId, d.layerIndex))
                    );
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
                dragStart: (node, data) => {
                    // Allow dragging top-level nodes (groups or root datasets) for render order
                    if (node.data.isMetadata) return false;
                    return node.getLevel() === 1; // only top-level tree nodes
                },
                dragEnter: (node, data) => {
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

                // Icon based on dataSpec
                const icon = document.createElement('span');
                let iconColor = '#888';
                let iconChar = '\u25CF';

                if (dataset.dataSpec === DataSpec.VOLUMETRIC_3D) {
                    iconColor = '#81d4fa';
                    iconChar = '\u25A6';
                } else if (dataset.dataSpec === DataSpec.DEM_3D) {
                    iconColor = '#a5d6a7';
                    iconChar = '\u25B2';
                } else if (dataset.dataSpec === DataSpec.DEM_TILED) {
                    iconColor = '#00d4ff';
                    iconChar = '\u2630'; // Trigram for heaven (grid pattern)
                } else if (dataset.dataSpec === DataSpec.TRACKING_DATA) {
                    iconColor = '#ff9f43';
                    iconChar = '\u2708'; // Airplane symbol
                } else if (dataset.dataSpec === DataSpec.S111_CURRENT) {
                    iconColor = '#4fc3f7';
                    iconChar = '\uD83C\uDF00'; // 🌀
                } else if (dataset.dataSpec === DataSpec.COASTLINES) {
                    iconColor = '#ffcc80';
                    iconChar = '\u2307';
                } else if (dataset.dataSpec === DataSpec.OVERLAY_2D) {
                    iconColor = '#ce93d8';
                    iconChar = '\u25A1';
                }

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
                    : '\uD83D\uDC41\uFE0F\u200D\uD83D\uDDE8\uFE0F';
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
                deleteBtn.textContent = '\uD83D\uDDD1\uFE0F';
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
     * Each dataset is a root-level folder with its signaletic icon.
     * Order: Coastlines, DEM_TILED, TRACKING_DATA, VOLUMETRIC_3D, then others.
     * @returns {Array} Tree data for Fancytree (flat list of root folders)
     * @private
     */
    _buildTreeData() {
        const datasets = projectManager.getAllDatasets();
        const activeId = projectManager.activeDatasetId;

        // Sort datasets by type priority, then by name
        const typePriority = {
            [DataSpec.COASTLINES]: 0,
            [DataSpec.DEM_TILED]: 1,
            [DataSpec.DEM_3D]: 1,
            [DataSpec.TRACKING_DATA]: 2,
            [DataSpec.S111_CURRENT]: 2.5,
            [DataSpec.VOLUMETRIC_3D]: 3,
            [DataSpec.OVERLAY_2D]: 4,
        };
        const sorted = [...datasets].sort((a, b) => {
            const pa = typePriority[a.dataSpec] ?? 5;
            const pb = typePriority[b.dataSpec] ?? 5;
            return pa !== pb ? pa - pb : a.name.localeCompare(b.name);
        });

        const flatNodes = sorted.map((dataset) => {
            // Build metadata children for this dataset
            const metaChildren = this._buildMetadataChildren(dataset);

            // Special handling for tracking datasets — add country/individual hierarchy
            if (dataset.dataSpec === DataSpec.TRACKING_DATA && dataset.trackingMetadata?.hierarchy) {
                const trackingChildren = this._buildTrackingChildren(dataset);
                return {
                    title: dataset.name,
                    key: dataset.id,
                    active: dataset.id === activeId,
                    expanded: false,
                    folder: true,
                    data: {
                        datasetId: dataset.id,
                        dataSpec: dataset.dataSpec,
                        visible: dataset.visualization.visible,
                    },
                    children: [...trackingChildren, ...metaChildren],
                    _group: dataset.dataMetadata?.group || null,
                    _country: dataset.dataMetadata?.country || null,
                };
            }

            // Special handling for TS Water Column — period hierarchy
            if (dataset.dataSpec === DataSpec.TS_WATER_COLUMN && dataset.tsMetadata?.hierarchy) {
                const tsChildren = this._buildTSChildren(dataset);
                return {
                    title: dataset.name,
                    key: dataset.id,
                    active: dataset.id === activeId,
                    expanded: !dataset.dataMetadata?.ribbonStation,
                    folder: true,
                    data: {
                        datasetId: dataset.id,
                        dataSpec: dataset.dataSpec,
                        visible: dataset.visualization.visible,
                    },
                    children: [...tsChildren, ...metaChildren],
                    _group: dataset.dataMetadata?.group || null,
                    _subgroup: dataset.dataMetadata?.subgroup || null,
                    _country: dataset.dataMetadata?.country || null,
                };
            }

            // Special handling for S-111 datasets — tier/period/layer hierarchy
            if (dataset.dataSpec === DataSpec.S111_CURRENT && dataset.s111Metadata?.hierarchy) {
                const s111Children = this._buildS111Children(dataset);
                return {
                    title: dataset.name,
                    key: dataset.id,
                    active: dataset.id === activeId,
                    expanded: true,
                    folder: true,
                    data: {
                        datasetId: dataset.id,
                        dataSpec: dataset.dataSpec,
                        visible: dataset.visualization.visible,
                    },
                    children: [...s111Children, ...metaChildren],
                    _group: dataset.dataMetadata?.group || null,
                    _country: dataset.dataMetadata?.country || null,
                };
            }

            // Special handling for MetaDAG — sample/pathway/reaction hierarchy
            if (dataset.dataSpec === DataSpec.METAGENOME && dataset.metadagMetadata?.hierarchy) {
                const mdChildren = this._buildMetaDAGChildren(dataset);
                return {
                    title: dataset.name,
                    key: dataset.id,
                    active: dataset.id === activeId,
                    expanded: true,
                    folder: true,
                    data: {
                        datasetId: dataset.id,
                        dataSpec: dataset.dataSpec,
                        visible: dataset.visualization.visible,
                    },
                    children: mdChildren,
                    _group: dataset.dataMetadata?.group || null,
                };
            }

            // Special handling for KEGG Network — category/pathway/compound hierarchy
            if (dataset.dataSpec === DataSpec.KEGG_NETWORK && dataset.keggMetadata?.hierarchy) {
                const keggChildren = this._buildKEGGChildren(dataset);
                return {
                    title: dataset.name,
                    key: dataset.id,
                    active: dataset.id === activeId,
                    expanded: true,
                    folder: true,
                    data: {
                        datasetId: dataset.id,
                        dataSpec: dataset.dataSpec,
                        visible: dataset.visualization.visible,
                    },
                    children: keggChildren,
                    _group: dataset.dataMetadata?.group || null,
                };
            }

            return {
                title: dataset.name,
                key: dataset.id,
                active: dataset.id === activeId,
                expanded: false,
                folder: true,
                data: {
                    datasetId: dataset.id,
                    dataSpec: dataset.dataSpec,
                    visible: dataset.visualization.visible,
                },
                children: metaChildren,
                _group: dataset.dataMetadata?.group || null,
            };
        });

        // Wrap nodes with the same _group into a group folder
        // Map group names to icon classes
        const GROUP_ICONS = {
            'CNES / NASA': 'satellite',
            'NASA GIBS (Global Imagery)': 'satellite',
            'CIESM C1': 'globe',
            'CIESM C2': 'globe',
            'CIESM HMS': 'bird',
            'IHO S-111': 'anchor',
            'IHO S-102': 'anchor',
            'IHO S-104': 'anchor',
            'CIESM Tropical Signals': 'palm',
            'CIESM Geosciences': 'globe',
            'Imported Shapefiles': 'globe',
            'Imported GeoPackages': 'globe',
            'CIESM Malo Rio': 'globe',
            'USGS Earthquake Hazards': 'globe',
            'Remote Streams': 'stream',
            'KEGG Metabolic Network': 'kegg',
            'Metacube': 'metacube',
        };
        const grouped = [];
        const groupMap = {};
        for (const node of flatNodes) {
            const g = node._group;
            delete node._group;
            if (g) {
                if (!groupMap[g]) {
                    groupMap[g] = {
                        title: g,
                        key: `_group_${g}`,
                        expanded: true,
                        folder: true,
                        data: { isGroup: true, groupKey: g, groupIcon: GROUP_ICONS[g] || null },
                        children: [],
                    };
                    grouped.push(groupMap[g]);
                }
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
                delete child._subgroup;
                if (sg) {
                    if (!subgroupMap[sg]) {
                        subgroupMap[sg] = {
                            title: sg,
                            key: `${grp.key}_sub_${sg}`,
                            expanded: false,
                            folder: true,
                            data: {
                                isSubgroup: true,
                                subgroupKey: `${grp.data.groupKey}/${sg}`,
                                subgroupIcon: 'ribbon',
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
        const COUNTRY_CODES = {
            Italy: 'it',
            Malta: 'mt',
            Cyprus: 'cy',
            Turkey: 'tr',
            Spain: 'es',
            France: 'fr',
            Croatia: 'hr',
            Greece: 'gr',
            Egypt: 'eg',
            Romania: 'ro',
            Bulgaria: 'bg',
            Lebanon: 'lb',
            Israel: 'il',
            Palestine: 'ps',
            Libya: 'ly',
            Tunisia: 'tn',
            Algeria: 'dz',
            Morocco: 'ma',
            Albania: 'al',
            Georgia: 'ge',
            Russia: 'ru',
            Ukraine: 'ua',
        };
        const pivotCountries = (parent) => {
            if (!parent.children?.length) return;
            const hasCountry = parent.children.some((c) => c._country);
            if (!hasCountry) return;

            const countryMap = {};
            const newChildren = [];
            for (const child of parent.children) {
                const country = child._country;
                delete child._country;
                if (country) {
                    if (!countryMap[country]) {
                        countryMap[country] = {
                            title: country,
                            key: `${parent.key}_country_${country}`,
                            expanded: !parent.data?.isSubgroup,
                            folder: true,
                            data: {
                                isCountryFolder: true,
                                countryCode: COUNTRY_CODES[country] || null,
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

        // Flatten redundant intermediate dataset folders in the IHO S-100
        // anchor groups (S-111, S-102, S-104). Each has exactly one dataset,
        // so the group → dataset → periods chain adds a useless middle layer.
        // Restricted to anchor-icon groups so multi-dataset anchors like
        // "CIESM C1" keep their dataset folder even when temporarily reduced
        // to a single child.
        const FLATTEN_GROUPS = new Set(['IHO S-111', 'IHO S-102', 'IHO S-104']);
        for (const grp of grouped) {
            if (!grp.data?.isGroup) continue;
            if (!FLATTEN_GROUPS.has(grp.data.groupKey)) continue;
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

        for (const id of childIds) {
            const ds = projectManager.getDataset(id);
            if (ds && ds.visualization.visible !== newVisible) {
                ds.setVisible(newVisible);
            }
        }

        // Re-render group + children to update eye icons
        node.render(true);
        node.visit((child) => child.render(true));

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

        // Type-specific metadata
        if (dataset.dataSpec === DataSpec.VOLUMETRIC_3D) {
            const dims = dataset.dataMetadata?.dimensions;
            if (dims) addMeta('Grid', `${dims.x} × ${dims.y} × ${dims.z}`);
            const bounds = dataset.dataMetadata?.bounds;
            if (bounds?.depth) addMeta('Depth', formatDepthRange(bounds.depth[0], bounds.depth[1]));
            if (dataset.dataMetadata?.unit) addMeta('Unit', dataset.dataMetadata.unit);
        }

        if (dataset.dataSpec === DataSpec.TRACKING_DATA) {
            const h = dataset.trackingMetadata?.hierarchy;
            if (h) {
                const countries = Object.keys(h).length;
                const individuals = Object.values(h).reduce((sum, arr) => sum + arr.length, 0);
                addMeta('Countries', countries);
                addMeta('Individuals', individuals);
            }
        }

        addMeta('Projection', dataset.visualization?.projection);

        return meta;
    }

    /**
     * Build country/individual hierarchy children for a tracking dataset
     * @param {Object} dataset - Tracking dataset
     * @returns {Array} Country/individual tree nodes
     * @private
     */
    _buildTrackingChildren(dataset) {
        const hierarchy = dataset.trackingMetadata.hierarchy;
        const colors = dataset.trackingMetadata.individualColors || {};
        const countryNodes = [];

        for (const country in hierarchy) {
            const individuals = hierarchy[country];
            const individualNodes = individuals.map((ind) => ({
                title: `${ind.deviceId} (${ind.recordCount} pts)`,
                key: `${dataset.id}_${ind.key}`,
                data: {
                    datasetId: dataset.id,
                    individualKey: ind.key,
                    isIndividual: true,
                    color: ind.color || colors[ind.key],
                    visible: true,
                },
            }));

            countryNodes.push({
                title: `${country} (${individuals.length})`,
                key: `${dataset.id}_country_${country}`,
                expanded: false,
                folder: true,
                data: {
                    datasetId: dataset.id,
                    isCountry: true,
                    country: country,
                },
                children: individualNodes,
            });
        }

        return countryNodes;
    }

    /**
     * Build tier/period/layer hierarchy children for an S-111 dataset
     * @param {Object} dataset - S-111 dataset
     * @returns {Array} Tier/period/layer tree nodes
     * @private
     */
    _buildS111Children(dataset) {
        const hierarchy = dataset.s111Metadata.hierarchy;
        const tierNodes = [];

        for (const tierKey in hierarchy) {
            const tier = hierarchy[tierKey];
            const periodNodes = [];

            for (const periodKey in tier.periods) {
                const period = tier.periods[periodKey];
                const layerNodes = period.layers.map((layer) => ({
                    title: layer.areaCode || layer.name,
                    key: `${dataset.id}_s111_${layer.layerIndex}`,
                    data: {
                        datasetId: dataset.id,
                        isS111Layer: true,
                        layerIndex: layer.layerIndex,
                        visible: layer.visible !== false,
                    },
                }));

                // Enriched label: "Jun 1-4 (18) 2025 (SHOM)"
                const countStr = `(${period.layers.length})`;
                const yearStr = period.year || dataset.s111Metadata?.year || '';
                const orgStr = period.org || dataset.s111Metadata?.org || '';
                const periodTitle = `${period.label} ${countStr}${yearStr ? ' ' + yearStr : ''}${orgStr ? ' (' + orgStr + ')' : ''}`;

                periodNodes.push({
                    title: periodTitle,
                    key: `${dataset.id}_s111_period_${tierKey}_${periodKey}`,
                    expanded: false,
                    folder: true,
                    data: {
                        datasetId: dataset.id,
                        isS111Period: true,
                        tierKey,
                        periodKey,
                        periodLabel: period.label,
                        year: yearStr,
                        org: orgStr,
                        visible: period.layers.some((l) => l.visible !== false),
                    },
                    children: layerNodes,
                });
            }

            const totalLayers = Object.keys(tier.periods).reduce((sum, pk) => sum + tier.periods[pk].layers.length, 0);
            tierNodes.push({
                title: `${tier.label} (${totalLayers})`,
                key: `${dataset.id}_s111_tier_${tierKey}`,
                expanded: true,
                folder: true,
                data: {
                    datasetId: dataset.id,
                    isS111Tier: true,
                    tierKey,
                    visible: Object.values(tier.periods).some((p) => p.layers.some((l) => l.visible !== false)),
                },
                children: periodNodes,
            });
        }

        return tierNodes;
    }

    /**
     * Build period children for a TS Water Column dataset (flat hierarchy, no tiers)
     * @param {Object} dataset - TS dataset
     * @returns {Array} Period tree nodes
     * @private
     */
    _buildTSChildren(dataset) {
        const hierarchy = dataset.tsMetadata.hierarchy;
        const periodNodes = [];
        let idx = 0;

        for (const periodCode in hierarchy) {
            const period = hierarchy[periodCode];
            periodNodes.push({
                title: period.label,
                key: `${dataset.id}_ts_period_${periodCode}`,
                data: {
                    datasetId: dataset.id,
                    isTSPeriod: true,
                    periodCode,
                    periodIdx: period.layerIndex != null ? period.layerIndex : idx,
                },
            });
            idx++;
        }

        return periodNodes;
    }

    /**
     * Build KEGG hierarchy children: Category → Pathway → Compound
     * @param {Object} dataset - KEGG Network dataset with keggMetadata.hierarchy
     * @returns {Array} Category tree nodes
     * @private
     */
    _buildKEGGChildren(dataset) {
        const hierarchy = dataset.keggMetadata.hierarchy;
        const catNodes = [];

        for (const cat of hierarchy) {
            const pwNodes = [];
            for (const pw of cat.pathways) {
                const compNodes = pw.compounds.map(c => ({
                    title: `${c.id} ${c.name}`,
                    key: `${dataset.id}_kegg_${c.id}`,
                    data: {
                        datasetId: dataset.id,
                        isKEGGCompound: true,
                        keggId: c.id,
                    },
                }));
                pwNodes.push({
                    title: `${pw.name} (${pw.compounds.length})`,
                    key: `${dataset.id}_kegg_pw_${pw.id}`,
                    expanded: false,
                    folder: true,
                    data: {
                        datasetId: dataset.id,
                        isKEGGPathway: true,
                        keggId: pw.id,
                        categoryId: cat.id,
                        visible: pw.visible !== false,
                    },
                    children: compNodes,
                });
            }
            catNodes.push({
                title: `${cat.name} (${cat.pathways.length})`,
                key: `${dataset.id}_kegg_cat_${cat.id}`,
                expanded: false,
                folder: true,
                data: {
                    datasetId: dataset.id,
                    isKEGGCategory: true,
                    keggId: cat.id,
                    visible: cat.visible !== false,
                },
                children: pwNodes,
            });
        }

        return catNodes;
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
     * Build tree children for a MetaDAG project dataset.
     * @param {Object} dataset
     * @returns {Array} FancyTree node array
     * @private
     */
    _buildMetaDAGChildren(dataset) {
        const hierarchy = dataset.metadagMetadata.hierarchy;
        const TYPE_FLAGS = {
            sample:   'isMetaDAGSample',
            pathway:  'isMetaDAGPathway',
            reaction: 'isMetaDAGReaction',
        };

        const buildNodes = (items, dsId) => {
            return items.map(item => {
                const flag = TYPE_FLAGS[item.type] || 'isMetaDAGItem';
                const hasChildren = item.children && item.children.length > 0;
                const childCount = hasChildren ? ` (${item.children.length})` : '';
                return {
                    title: `${item.name}${childCount}`,
                    key: `${dsId}_md_${item.id}`,
                    expanded: false,
                    folder: hasChildren,
                    data: {
                        datasetId: dsId,
                        [flag]: true,
                        metadagKey: item.id,
                        metadagType: item.type,
                        visible: item.visible !== false,
                    },
                    children: hasChildren ? buildNodes(item.children, dsId) : undefined,
                };
            });
        };

        return buildNodes(hierarchy, dataset.id);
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
     * Toggle visibility for all layers in an S-111 tier
     * @param {string} datasetId
     * @param {string} tierKey
     * @private
     */
    _toggleS111TierVisibility(datasetId, tierKey) {
        const dataset = projectManager.getDataset(datasetId);
        if (!dataset) return;
        const tier = dataset.s111Metadata.hierarchy[tierKey];
        if (!tier) return;

        // Check current state — visible if ANY layer is visible
        let anyVisible = false;
        for (const pk in tier.periods) {
            if (tier.periods[pk].layers.some((l) => l.visible !== false)) {
                anyVisible = true;
                break;
            }
        }
        const newVisible = !anyVisible;

        // Update all layers in this tier
        for (const pk in tier.periods) {
            for (const layer of tier.periods[pk].layers) {
                layer.visible = newVisible;
            }
        }

        // Emit event for prism-app.html to update meshes
        eventBus.emit('s111:visibility:changed', { datasetId, tierKey, visible: newVisible });

        // Update tree nodes
        const tierNode = this.fancytree?.getNodeByKey(`${datasetId}_s111_tier_${tierKey}`);
        if (tierNode) {
            tierNode.data.visible = newVisible;
            tierNode.visit((child) => {
                child.data.visible = newVisible;
                child.render(true);
            });
            tierNode.render(true);
        }

        log.info(`S-111 tier visibility: ${tierKey} -> ${newVisible}`);
    }

    /**
     * Toggle visibility for all layers in an S-111 date period
     * @param {string} datasetId
     * @param {string} tierKey
     * @param {string} periodKey
     * @private
     */
    _toggleS111PeriodVisibility(datasetId, tierKey, periodKey) {
        const dataset = projectManager.getDataset(datasetId);
        if (!dataset) return;
        const period = dataset.s111Metadata.hierarchy[tierKey]?.periods[periodKey];
        if (!period) return;

        const anyVisible = period.layers.some((l) => l.visible !== false);
        const newVisible = !anyVisible;

        for (const layer of period.layers) {
            layer.visible = newVisible;
        }

        eventBus.emit('s111:visibility:changed', { datasetId, tierKey, periodKey, visible: newVisible });

        // Update tree nodes
        const periodNode = this.fancytree?.getNodeByKey(`${datasetId}_s111_period_${tierKey}_${periodKey}`);
        if (periodNode) {
            periodNode.data.visible = newVisible;
            periodNode.visit((child) => {
                child.data.visible = newVisible;
                child.render(true);
            });
            periodNode.render(true);
        }

        log.info(`S-111 period visibility: ${tierKey}/${periodKey} -> ${newVisible}`);
    }

    /**
     * Toggle visibility for a single S-111 layer
     * @param {string} datasetId
     * @param {number} layerIndex
     * @private
     */
    _toggleS111LayerVisibility(datasetId, layerIndex) {
        const dataset = projectManager.getDataset(datasetId);
        if (!dataset) return;

        // Find layer in hierarchy
        let targetLayer = null;
        for (const tierKey in dataset.s111Metadata.hierarchy) {
            const tier = dataset.s111Metadata.hierarchy[tierKey];
            for (const pk in tier.periods) {
                for (const layer of tier.periods[pk].layers) {
                    if (layer.layerIndex === layerIndex) {
                        targetLayer = layer;
                        break;
                    }
                }
                if (targetLayer) break;
            }
            if (targetLayer) break;
        }

        if (!targetLayer) return;
        const newVisible = !(targetLayer.visible !== false);
        targetLayer.visible = newVisible;

        eventBus.emit('s111:visibility:changed', { datasetId, layerIndex, visible: newVisible });

        // Update tree node
        const node = this.fancytree?.getNodeByKey(`${datasetId}_s111_${layerIndex}`);
        if (node) {
            node.data.visible = newVisible;
            node.render(true);
        }

        log.info(`S-111 layer visibility: #${layerIndex} -> ${newVisible}`);
    }

    /**
     * Bind event handlers
     * @private
     */
    _bindEvents() {
        // Store unsubscribe handles for cleanup in dispose()
        this._unsubs = [];

        // Project events
        this._unsubs.push(eventBus.on(ProjectEvents.NEW_PROJECT, () => this._refreshTree()));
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
     * the Remote Data Stream panel. RDSP cascade queries (protocolId set)
     * use the existing reconfigure flow; generic REST-API queries open the
     * panel with query info display.
     * @param {string} datasetId
     * @returns {boolean|undefined} false when handled
     * @private
     */
    _onDatasetDoubleClicked(datasetId) {
        const dataset = projectManager.getDataset(datasetId);
        if (!dataset) return undefined;
        const query = dataset.dataMetadata?.remoteQuery;
        if (!query) return undefined;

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
    _showNodeContextMenu(x, y, node) {
        const d = node.data;
        if (!d?.datasetId || d.isMetadata) return;

        const dataset = projectManager.getDataset(d.datasetId);
        if (!dataset) return;

        const query = dataset.dataMetadata?.remoteQuery;
        const isCurrentlyRemote = dataset.dataSource?.type === 'remote';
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

            log.info(`Dataset visibility toggled: ${dataset.name} -> ${newVisible}`);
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

        // Hide the dataset first
        dataset.setVisible(false);

        // S8.2: unregister the VolumeRenderer slot so its mesh + cloned
        // material are removed from the scene and freed. Other
        // volumetric datasets (e.g. UU-P07) keep their own slots intact.
        const APP = window.APP;
        if (dataset.dataSpec === DataSpec.VOLUMETRIC_3D && APP?.volumeRenderer?.unregisterDataset) {
            APP.volumeRenderer.unregisterDataset(datasetId);
        }

        // Remove from ProjectManager
        projectManager.removeDataset(datasetId);

        log.info(`Dataset removed: ${dataset.name} (${datasetId})`);
    }

    /**
     * Toggle visibility for all individuals in a country
     * @param {string} datasetId
     * @param {string} country
     * @private
     */
    _toggleCountryVisibility(datasetId, country) {
        const trackingRenderer = window.APP && window.APP.trackingRenderer;
        if (!trackingRenderer) return;

        const dataLoader = trackingRenderer.getDataLoader();
        if (!dataLoader) return;

        // Determine current state: visible if ANY individual in country is visible
        const individuals = dataLoader.dataByIndividual;
        let anyVisible = false;
        for (const key in individuals) {
            if (key.startsWith(country + '_') && individuals[key].visible) {
                anyVisible = true;
                break;
            }
        }

        const newVisible = !anyVisible;
        dataLoader.setCountryVisible(country, newVisible);
        trackingRenderer._updateVisualization();

        // Update node data and re-render country + children
        const countryNode = this.fancytree.getNodeByKey(`${datasetId}_country_${country}`);
        if (countryNode) {
            countryNode.data.visible = newVisible;
            countryNode.visit((child) => {
                child.data.visible = newVisible;
            });
            countryNode.render(true);
            countryNode.visit((child) => child.render(true));
        }

        log.info(`Country visibility toggled: ${country} -> ${newVisible}`);
    }

    /**
     * Toggle visibility for a single individual trajectory
     * @param {string} datasetId
     * @param {string} individualKey
     * @private
     */
    _toggleIndividualVisibility(datasetId, individualKey) {
        const trackingRenderer = window.APP && window.APP.trackingRenderer;
        if (!trackingRenderer) return;

        const dataLoader = trackingRenderer.getDataLoader();
        if (!dataLoader) return;

        const individual = dataLoader.dataByIndividual[individualKey];
        if (!individual) return;

        const newVisible = !individual.visible;
        trackingRenderer.setIndividualVisible(individualKey, newVisible);

        // Update node data and re-render
        const node = this.fancytree.getNodeByKey(`${datasetId}_${individualKey}`);
        if (node) {
            node.data.visible = newVisible;
            node.render(true);
        }

        log.info(`Individual visibility toggled: ${individualKey} -> ${newVisible}`);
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
        tree.querySelectorAll('.fancytree-drop-before, .fancytree-drop-after, .fancytree-drop-target').forEach((el) => {
            el.classList.remove('fancytree-drop-before', 'fancytree-drop-after', 'fancytree-drop-target');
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
