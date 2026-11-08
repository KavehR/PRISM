/**
 * History Panel - Visual representation of undo/redo history
 *
 * Provides a floating panel showing all commands in history with:
 * - Current position highlighting
 * - Click to jump to any point
 * - Delete key to remove commands
 * - Branch indicators for branching history
 * - Per-dataset history support (shows active dataset's history)
 *
 * @license MIT
 */

import { eventBus } from '../../utils/EventBus.js';
import { historyManager, HistoryEvents } from '../../history/HistoryManager.js';
import { projectManager, ProjectEvents } from '../../project/ProjectManager.js';
import { DatasetHistoryEvents } from '../../project/DatasetHistoryManager.js';
import { createLogger } from '../../utils/Logger.js';

const log = createLogger('HistoryPanel');

export class HistoryPanel {
    /**
     * @param {HTMLElement} container - Container to append panel to
     */
    constructor(container) {
        this.container = container;
        this.visible = false;
        this.selectedCommandId = null;

        /**
         * Current dataset ID (null = use global historyManager)
         * @type {string|null}
         */
        this.currentDatasetId = null;

        /**
         * Reference to title element for dynamic updates
         * @type {HTMLElement|null}
         */
        this.titleElement = null;

        // Dockable panel interface (panelElement and headerElement made below)
        this.panelId = 'history-panel';
        this.dockWidth = 260;
        this.dockHeight = 300;
        this.minWidth = 200;
        this.minHeight = 120;

        this._createPanel();
        this._bindEvents();
    }

    /**
     * Get the current history manager (per-dataset or global)
     * @returns {Object} The history manager to use
     * @private
     */
    _getHistoryManager() {
        if (this.currentDatasetId) {
            const dataset = projectManager.getDataset(this.currentDatasetId);
            if (dataset && dataset.historyManager) {
                return dataset.historyManager;
            }
        }
        return historyManager;
    }

    /**
     * Set the active dataset for this panel
     * @param {string|null} datasetId - Dataset ID or null for global history
     */
    setDataset(datasetId) {
        this.currentDatasetId = datasetId;

        // Update title
        this._updateTitle();

        // Refresh display
        if (this.visible) {
            const hm = this._getHistoryManager();
            this._updateList(hm.getState());
        }

        log.info(`HistoryPanel now showing: ${datasetId || 'global'}`);
    }

    /**
     * Create panel DOM structure
     * @private
     */
    _createPanel() {
        this.panel = document.createElement('div');
        this.panel.className = 'history-panel';
        this.panel.style.cssText = `
            position: fixed;
            right: 310px;
            top: 40px;
            width: 260px;
            max-height: 400px;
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

        // Header
        const header = document.createElement('div');
        header.className = 'history-panel-header';
        header.style.cssText = `
            display: flex;
            justify-content: space-between;
            align-items: center;
            padding: 10px 12px;
            background: rgba(30, 30, 50, 0.9);
            border-bottom: 1px solid #333355;
            border-radius: 4px 4px 0 0;
        `;
        this.titleElement = document.createElement('span');
        this.titleElement.style.cssText = 'color: #4fc3f7; font-weight: normal; letter-spacing: 1px;';
        this.titleElement.textContent = 'History';
        header.appendChild(this.titleElement);

        const closeBtn = document.createElement('button');
        closeBtn.className = 'outliner-close-btn';
        closeBtn.style.cssText = `
            background: none;
            border: none;
            color: #888;
            cursor: pointer;
            font-size: 16px;
            padding: 0 4px;
            line-height: 1;
        `;
        closeBtn.innerHTML = '&times;';
        closeBtn.addEventListener('click', () => this.hide());
        header.appendChild(closeBtn);

        this.panel.appendChild(header);
        this.panelElement = this.panel;
        this.headerElement = header;

        // Command list container: the window's height minus its header and footer
        this.listContainer = document.createElement('div');
        this.listContainer.className = 'history-list-container';
        this.listContainer.style.cssText = `
            flex: 1;
            min-height: 0;
            overflow-y: auto;
            padding: 8px;
        `;
        this.panel.appendChild(this.listContainer);

        // Empty state
        this.emptyState = document.createElement('div');
        this.emptyState.style.cssText = `
            padding: 20px;
            text-align: center;
            color: #666;
            font-style: italic;
        `;
        this.emptyState.textContent = 'No history yet';
        this.listContainer.appendChild(this.emptyState);

        // Footer with shortcuts hint
        const footer = document.createElement('div');
        footer.style.cssText = `
            padding: 8px 12px;
            border-top: 1px solid #333355;
            font-size: 10px;
            color: #666;
            background: rgba(25, 25, 40, 0.5);
            border-radius: 0 0 4px 4px;
        `;
        footer.innerHTML = `
            <span style="color: #888;">Ctrl+Z</span> Undo &nbsp;|&nbsp;
            <span style="color: #888;">Ctrl+Y</span> Redo &nbsp;|&nbsp;
            <span style="color: #888;">Del</span> Remove
        `;
        this.panel.appendChild(footer);

        this.container.appendChild(this.panel);
    }

    /**
     * Bind event handlers
     * @private
     */
    _bindEvents() {
        // Store unsubscribe handles for cleanup in dispose()
        this._unsubs = [];

        // Update list when global history changes (fallback)
        this._unsubs.push(
            eventBus.on(HistoryEvents.CHANGED, (state) => {
                // Only update if we're showing global history
                if (!this.currentDatasetId) {
                    this._updateList(state);
                }
            })
        );

        // Update list when dataset history changes
        this._unsubs.push(
            eventBus.on(DatasetHistoryEvents.CHANGED, ({ datasetId, state }) => {
                // Only update if we're showing this dataset's history
                if (this.currentDatasetId === datasetId) {
                    this._updateList(state);
                }
            })
        );

        // Switch to new dataset's history when active dataset changes
        this._unsubs.push(
            eventBus.on(ProjectEvents.ACTIVE_DATASET_CHANGED, ({ datasetId }) => {
                this.setDataset(datasetId);
            })
        );

        // Clear history when new project is created
        this._unsubs.push(
            eventBus.on(ProjectEvents.NEW_PROJECT, () => {
                this.currentDatasetId = null;
                this._updateTitle();
                this._updateList({ commands: [], currentIndex: -1, canUndo: false, canRedo: false, branches: [] });
            })
        );

        // Delete key handling (with focus guard — skip when typing in form fields)
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Delete' && this.visible && this.selectedCommandId) {
                const tag = document.activeElement?.tagName;
                if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
                e.preventDefault();
                this._confirmDelete(this.selectedCommandId);
            }
        });

        // Click outside to deselect
        this.listContainer.addEventListener('click', (e) => {
            if (e.target === this.listContainer) {
                this._clearSelection();
            }
        });
    }

    /**
     * Update the panel title to reflect current dataset
     * @private
     */
    _updateTitle() {
        if (!this.titleElement) return;

        if (this.currentDatasetId) {
            const dataset = projectManager.getDataset(this.currentDatasetId);
            if (dataset) {
                this.titleElement.textContent = `History: ${dataset.name}`;
            } else {
                this.titleElement.textContent = 'History';
            }
        } else {
            this.titleElement.textContent = 'History';
        }
    }

    /**
     * Update the command list
     * @param {Object} state - History state
     * @private
     */
    _updateList(state) {
        this.listContainer.innerHTML = '';

        if (state.commands.length === 0) {
            this.listContainer.appendChild(this.emptyState);
            return;
        }

        // Build command items
        state.commands.forEach((cmd, index) => {
            const item = this._createCommandItem(cmd, index, state);
            this.listContainer.appendChild(item);
        });

        // Scroll to current position
        const currentItem = this.listContainer.querySelector('.history-item.current');
        if (currentItem) {
            currentItem.scrollIntoView({ block: 'nearest' });
        }
    }

    /**
     * Create a command list item
     * @param {Command} cmd - The command
     * @param {number} index - Index in history
     * @param {Object} state - Full history state
     * @returns {HTMLElement}
     * @private
     */
    _createCommandItem(cmd, index, state) {
        const isCurrent = index === state.currentIndex;
        const isPast = index < state.currentIndex;
        const isSelected = cmd.id === this.selectedCommandId;

        // Check if this command has a branch
        const hasBranch = state.branches.some((b) => b.parentId === cmd.id);

        const item = document.createElement('div');
        item.className = `history-item ${isCurrent ? 'current' : ''} ${isPast ? 'past' : 'future'} ${isSelected ? 'selected' : ''}`;
        item.dataset.commandId = cmd.id;
        item.style.cssText = `
            display: flex;
            align-items: center;
            padding: 6px 10px;
            margin: 2px 0;
            border-radius: 3px;
            cursor: pointer;
            transition: background 0.15s;
            background: ${isCurrent ? 'rgba(79, 195, 247, 0.2)' : isSelected ? 'rgba(100, 100, 150, 0.3)' : 'transparent'};
            border-left: 3px solid ${isCurrent ? '#4fc3f7' : 'transparent'};
            opacity: ${isPast ? '0.6' : '1'};
        `;

        // Index number
        const indexSpan = document.createElement('span');
        indexSpan.style.cssText = `
            width: 20px;
            color: #666;
            font-size: 10px;
            flex-shrink: 0;
        `;
        indexSpan.textContent = (index + 1).toString();
        item.appendChild(indexSpan);

        // Command name
        const nameSpan = document.createElement('span');
        nameSpan.style.cssText = `
            flex: 1;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
            color: ${isCurrent ? '#4fc3f7' : '#b0b0c0'};
        `;
        nameSpan.textContent = cmd.name;
        nameSpan.title = cmd.name; // Full text on hover
        item.appendChild(nameSpan);

        // Branch indicator
        if (hasBranch) {
            const branchIcon = document.createElement('span');
            branchIcon.style.cssText = `
                margin-left: 6px;
                color: #888;
                font-size: 10px;
            `;
            branchIcon.textContent = '\u2387'; // Branch symbol
            branchIcon.title = 'Has branching history';
            item.appendChild(branchIcon);
        }

        // Timestamp
        const timeSpan = document.createElement('span');
        timeSpan.style.cssText = `
            margin-left: 8px;
            color: #555;
            font-size: 10px;
            flex-shrink: 0;
        `;
        timeSpan.textContent = this._formatTime(cmd.timestamp);
        item.appendChild(timeSpan);

        // Click to jump
        item.addEventListener('click', (e) => {
            e.stopPropagation();
            this._selectItem(cmd.id);

            // Double-click to jump
            if (e.detail === 2) {
                this._jumpToCommand(cmd.id);
            }
        });

        // Hover effects
        item.addEventListener('mouseenter', () => {
            if (!isCurrent && !isSelected) {
                item.style.background = 'rgba(60, 60, 90, 0.3)';
            }
        });
        item.addEventListener('mouseleave', () => {
            if (!isCurrent && cmd.id !== this.selectedCommandId) {
                item.style.background = 'transparent';
            }
        });

        return item;
    }

    /**
     * Select an item
     * @param {string} commandId
     * @private
     */
    _selectItem(commandId) {
        // Clear previous selection
        this.listContainer.querySelectorAll('.history-item.selected').forEach((el) => {
            el.classList.remove('selected');
            el.style.background = el.classList.contains('current') ? 'rgba(79, 195, 247, 0.2)' : 'transparent';
        });

        // Select new item
        this.selectedCommandId = commandId;
        const item = this.listContainer.querySelector(`[data-command-id="${commandId}"]`);
        if (item) {
            item.classList.add('selected');
            if (!item.classList.contains('current')) {
                item.style.background = 'rgba(100, 100, 150, 0.3)';
            }
        }
    }

    /**
     * Clear selection
     * @private
     */
    _clearSelection() {
        this.selectedCommandId = null;
        this.listContainer.querySelectorAll('.history-item.selected').forEach((el) => {
            el.classList.remove('selected');
            if (!el.classList.contains('current')) {
                el.style.background = 'transparent';
            }
        });
    }

    /**
     * Jump to a command in history
     * @param {string} commandId
     * @private
     */
    _jumpToCommand(commandId) {
        const hm = this._getHistoryManager();
        hm.jumpTo(commandId);
    }

    /**
     * Confirm and delete a command
     * @param {string} commandId
     * @private
     */
    _confirmDelete(commandId) {
        const hm = this._getHistoryManager();
        const cmd = hm.commands.get(commandId);
        if (!cmd) return;

        if (confirm(`Delete "${cmd.name}" from history?\n\nThis cannot be undone.`)) {
            hm.deleteCommand(commandId);
            this.selectedCommandId = null;
        }
    }

    /**
     * Format timestamp for display
     * @param {Date} date
     * @returns {string}
     * @private
     */
    _formatTime(date) {
        if (!(date instanceof Date)) {
            date = new Date(date);
        }
        return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    }

    /**
     * Show the panel
     */
    show() {
        this.panel.style.display = 'flex';
        this.visible = true;
        this._updateTitle();
        const hm = this._getHistoryManager();
        this._updateList(hm.getState());
    }

    /**
     * Hide the panel
     */
    hide() {
        this.panel.style.display = 'none';
        this.visible = false;
        this._clearSelection();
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

        if (this.panel && this.panel.parentNode) {
            this.panel.parentNode.removeChild(this.panel);
        }
    }
}
