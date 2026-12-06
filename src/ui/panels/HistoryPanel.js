/**
 * History Panel - The project's one history (src/history/ProjectHistory.js;
 * Kaveh 2026-11-29, "One for the project"): every step the user made, oldest
 * first, each naming its row and what changed; the last step done
 * highlighted, the steps undone dimmed. A click goes back (or forward) to a
 * step; Delete forgets the selected one (undone first). A step a saved
 * project could not keep (a removed row's data) shows as such: the history
 * stops there. Where the page converts the history to a tutorial, its button
 * at the foot (src/tutorial/TutorialWindow.js).
 *
 * @license MIT
 */

import { eventBus } from '../../utils/EventBus.js';
import { projectHistory, HistoryEvents } from '../../history/ProjectHistory.js';

export class HistoryPanel {
    /**
     * @param {HTMLElement} container - Container to append panel to
     * @param {Object} [history] - The history shown (default: the page's)
     * @param {Object} [options]
     * @param {Function} [options.onConvert] - Convert to Tutorial (its button where the page has it)
     */
    constructor(container, history = projectHistory, { onConvert = null } = {}) {
        this.container = container;
        this.history = history;
        this.onConvert = onConvert;
        this.visible = false;
        this.selectedStepId = null;

        // Dockable panel interface (panelElement and headerElement made below)
        this.panelId = 'history-panel';
        this.windowTitle = 'History';
        this.dockWidth = 260;
        this.dockHeight = 300;
        this.minWidth = 200;
        this.minHeight = 120;

        this._createPanel();
        this._bindEvents();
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

        // Step list: the window's height minus its header and footer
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
        this.emptyState.className = 'history-empty';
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
        if (this.onConvert) {
            const convert = document.createElement('button');
            convert.className = 'history-convert-btn';
            convert.textContent = 'Convert to Tutorial…';
            convert.title = 'These steps as a tutorial: a pointer replays them in the page';
            convert.addEventListener('click', () => this.onConvert());
            this.panel.appendChild(convert);
        }
        this.panel.appendChild(footer);

        this.container.appendChild(this.panel);
    }

    /**
     * Bind event handlers
     * @private
     */
    _bindEvents() {
        this._unsubs = [
            eventBus.on(HistoryEvents.CHANGED, ({ state }) => {
                if (this.selectedStepId && !state.steps.some((s) => s.id === this.selectedStepId)) {
                    this.selectedStepId = null;
                }
                if (this.visible) this._updateList(state);
            }),
        ];

        // Delete forgets the selected step (not while typing in a field)
        this._onKey = (e) => {
            if (e.key !== 'Delete' || !this.visible || !this.selectedStepId) return;
            const tag = document.activeElement?.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
            e.preventDefault();
            this._confirmDelete(this.selectedStepId);
        };
        document.addEventListener('keydown', this._onKey);

        // Click outside to deselect
        this.listContainer.addEventListener('click', (e) => {
            if (e.target === this.listContainer) this._select(null);
        });
    }

    /**
     * Update the step list
     * @param {Object} state - The history's state
     * @private
     */
    _updateList(state) {
        this.listContainer.innerHTML = '';
        if (state.steps.length === 0) {
            this.listContainer.appendChild(this.emptyState);
            return;
        }
        state.steps.forEach((step, i) => this.listContainer.appendChild(this._createStepItem(step, i, state)));
        this.listContainer.querySelector('.history-item.current')?.scrollIntoView({ block: 'nearest' });
    }

    /**
     * A step's row
     * @param {Object} step - The step
     * @param {number} i - Its place in the history
     * @param {Object} state - The history's state
     * @returns {HTMLElement}
     * @private
     */
    _createStepItem(step, i, state) {
        const current = i === state.index;
        const undone = i > state.index;
        const selected = step.id === this.selectedStepId;

        const item = document.createElement('div');
        item.className = ['history-item', current && 'current', undone ? 'future' : 'past', selected && 'selected']
            .filter(Boolean)
            .join(' ');
        item.dataset.stepId = step.id;
        item.style.cssText = `
            display: flex;
            align-items: center;
            padding: 6px 10px;
            margin: 2px 0;
            border-radius: 3px;
            cursor: ${step.stub ? 'default' : 'pointer'};
            transition: background 0.15s;
            border-left: 3px solid ${current ? '#4fc3f7' : 'transparent'};
            opacity: ${undone ? '0.45' : '1'};
            font-style: ${undone || step.stub ? 'italic' : 'normal'};
        `;
        this._paint(item);

        const number = document.createElement('span');
        number.style.cssText = 'width: 20px; color: #666; font-size: 10px; flex-shrink: 0;';
        number.textContent = String(i + 1);
        item.appendChild(number);

        const name = document.createElement('span');
        name.className = 'history-item-label';
        name.style.cssText = `
            flex: 1;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
            color: ${current ? '#4fc3f7' : '#b0b0c0'};
        `;
        name.textContent = step.stub ? `${step.label} (not kept in the file)` : step.label;
        name.title = name.textContent;
        item.appendChild(name);

        const time = document.createElement('span');
        time.style.cssText = 'margin-left: 8px; color: #555; font-size: 10px; flex-shrink: 0;';
        time.textContent = new Date(step.time).toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
        });
        item.appendChild(time);

        // A click goes to the step (undoing or redoing what lies between)
        item.addEventListener('click', (e) => {
            e.stopPropagation();
            this._select(step.id);
            if (!step.stub) this.history.jumpTo(step.id);
        });
        item.addEventListener('mouseenter', () => {
            if (!item.classList.contains('current') && !item.classList.contains('selected')) {
                item.style.background = 'rgba(60, 60, 90, 0.3)';
            }
        });
        item.addEventListener('mouseleave', () => this._paint(item));
        return item;
    }

    /** A row's background: current, selected, else none */
    _paint(item) {
        item.style.background = item.classList.contains('current')
            ? 'rgba(79, 195, 247, 0.2)'
            : item.classList.contains('selected')
              ? 'rgba(100, 100, 150, 0.3)'
              : 'transparent';
    }

    /** Selects a step's row (null: none) */
    _select(stepId) {
        this.selectedStepId = stepId;
        for (const el of this.listContainer.querySelectorAll('.history-item')) {
            el.classList.toggle('selected', el.dataset.stepId === stepId);
            this._paint(el);
        }
    }

    /**
     * Confirm and forget a step
     * @param {string} stepId
     * @private
     */
    _confirmDelete(stepId) {
        const step = this.history.state().steps.find((s) => s.id === stepId);
        if (!step) return;
        if (confirm(`Remove "${step.label}" from the history?\n\nIt is undone first, with the steps after it.`)) {
            this.history.remove(stepId);
            this.selectedStepId = null;
        }
    }

    /**
     * Show the panel
     */
    show() {
        this.panel.style.display = 'flex';
        this.visible = true;
        this._updateList(this.history.state());
    }

    /**
     * Hide the panel
     */
    hide() {
        this.panel.style.display = 'none';
        this.visible = false;
        this._select(null);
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
        this._unsubs?.forEach((unsub) => unsub());
        this._unsubs = null;
        document.removeEventListener('keydown', this._onKey);
        this.panel?.parentNode?.removeChild(this.panel);
    }
}
