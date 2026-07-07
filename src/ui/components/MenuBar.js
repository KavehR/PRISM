/**
 * @module MenuBar
 * @description Top menu bar with logo and dropdown menus
 *
 * Features:
 * - Logo menu (like Apple menu) with Preferences and Plugin Manager
 * - Standard menus: File, Edit, Create, Windows, About
 * - Keyboard shortcuts display
 * - Event-driven menu actions
 *
 * @example
 * import { MenuBar } from './MenuBar.js';
 *
 * const menuBar = new MenuBar({
 *     logoUrl: 'logo/prism_logo_64x64.png'
 * });
 *
 * menuBar.on('menu:action', (action) => {
 *     console.log('Menu action:', action);
 * });
 *
 * menuBar.mount(document.body);
 *
 * @license MIT
 */

import { eventBus } from '../../utils/EventBus.js';
import { createLogger } from '../../utils/Logger.js';

const log = createLogger('MenuBar');

// ============================================================================
// MENU BAR EVENTS
// ============================================================================

export const MenuBarEvents = {
    ACTION: 'menubar:action',
    OPEN: 'menubar:open',
    CLOSE: 'menubar:close',
};

// ============================================================================
// DEFAULT MENU STRUCTURE
// ============================================================================

export const DEFAULT_MENUS = {
    logo: {
        id: 'logo',
        isLogo: true,
        items: [
            { id: 'about-prism', label: 'About PRISM', action: 'about:prism' },
            { type: 'separator' },
            { id: 'preferences', label: 'Preferences...', action: 'preferences', shortcut: 'Ctrl+,', disabled: true },
            { id: 'plugin-manager', label: 'Plugin Manager...', action: 'plugin-manager', disabled: true },
            { type: 'separator' },
            { id: 'check-updates', label: 'Check for Updates...', action: 'check-updates', disabled: true },
        ],
    },
    file: {
        id: 'file',
        label: 'File',
        items: [
            { id: 'new-project', label: 'New Project', action: 'file:new', shortcut: 'Ctrl+N' },
            { id: 'open-project', label: 'Open Project...', action: 'file:open', shortcut: 'Ctrl+O' },
            { id: 'open-recent', label: 'Open Recent', action: 'file:recent', hasSubmenu: true, disabled: true },
            { type: 'separator' },
            { id: 'save', label: 'Save', action: 'file:save', shortcut: 'Ctrl+S' },
            { id: 'save-as', label: 'Save As...', action: 'file:save-as', shortcut: 'Ctrl+Shift+S' },
            { type: 'separator' },
            { id: 'merge-project', label: 'Merge Project...', action: 'file:merge' },
            { id: 'import', label: 'Import Data...', action: 'file:import', shortcut: 'Ctrl+I' },
            { id: 'load-folder', label: 'Load Data Folder...', action: 'file:load-folder' },
            { id: 'remote-data', label: 'Remote Data Stream...', action: 'file:remote-data' },
            { id: 'export', label: 'Export...', action: 'file:export', shortcut: 'Ctrl+E' },
            { type: 'separator' },
            { id: 'close', label: 'Close', action: 'file:close', shortcut: 'Ctrl+W' },
        ],
    },
    edit: {
        id: 'edit',
        label: 'Edit',
        items: [
            { id: 'undo', label: 'Undo', action: 'edit:undo', shortcut: 'Ctrl+Z', disabled: true },
            { id: 'redo', label: 'Redo', action: 'edit:redo', shortcut: 'Ctrl+Y', disabled: true },
            { type: 'separator' },
            { id: 'cut', label: 'Cut', action: 'edit:cut', shortcut: 'Ctrl+X', disabled: true },
            { id: 'copy', label: 'Copy', action: 'edit:copy', shortcut: 'Ctrl+C', disabled: true },
            { id: 'paste', label: 'Paste', action: 'edit:paste', shortcut: 'Ctrl+V', disabled: true },
            { id: 'delete', label: 'Delete', action: 'edit:delete', shortcut: 'Del', disabled: true },
            { type: 'separator' },
            { id: 'select-all', label: 'Select All', action: 'edit:select-all', shortcut: 'Ctrl+A', disabled: true },
        ],
    },
    create: {
        id: 'create',
        label: 'Create',
        items: [
            { id: 'create-volume', label: 'Volume Layer', action: 'create:volume', disabled: true },
            { id: 'create-dem', label: 'DEM Layer', action: 'create:dem', disabled: true },
            { id: 'create-coastline', label: 'Coastline Layer', action: 'create:coastline', disabled: true },
            { type: 'separator' },
            { id: 'create-annotation', label: 'Annotation', action: 'create:annotation', disabled: true },
            { id: 'create-measurement', label: 'Measurement', action: 'create:measurement', disabled: true },
            { type: 'separator' },
            { id: 'create-animation', label: 'Animation Sequence', action: 'create:animation', disabled: true },
            { type: 'separator' },
            { id: 'create-spinoff', label: 'Spin-off...', action: 'create:spinoff' },
        ],
    },
    windows: {
        id: 'windows',
        label: 'Windows',
        items: [
            { id: 'window-outliner', label: 'Outliner', action: 'window:outliner', shortcut: '1' },
            { id: 'window-controls', label: 'Visualization Controls', action: 'window:controls' },
            { id: 'window-timeline', label: 'Timeline', action: 'window:timeline' },
            { id: 'window-history', label: 'History', action: 'window:history', shortcut: '2' },
            { id: 'window-console', label: 'Console', action: 'window:console' },
            { type: 'separator' },
            { id: 'window-performance', label: 'Performance Monitor', action: 'window:performance', shortcut: '3' },
            { id: 'window-remote-data', label: 'Remote Data Stream', action: 'window:remote-data', shortcut: '4' },
            { id: 'window-gradient', label: 'Gradient Editor', action: 'window:gradient', shortcut: '5' },
            { id: 'window-analysis', label: 'Data Analysis', action: 'window:analysis', shortcut: '6' },
            { id: 'window-legend', label: 'Legend', action: 'window:legend', shortcut: '7' },
            { id: 'window-raw-data', label: 'Raw Data', action: 'window:raw-data', shortcut: '8' },
            { type: 'separator' },
            { id: 'window-fullscreen', label: 'Toggle Fullscreen', action: 'window:fullscreen', shortcut: 'F11' },
            { type: 'separator' },
            { id: 'window-reset', label: 'Reset Layout', action: 'window:reset-layout' },
        ],
    },
    // Examples menu: CIESM committee sub-groups with flyout submenus.
    // Each leaf entry is a `data/examples/<key>.prism` file dispatched
    // via the single `examples:load` action. Committees without
    // examples yet are shown as disabled placeholders.
    examples: {
        id: 'examples',
        label: 'Examples',
        items: [
            {
                id: 'examples-all-datasets',
                label: 'All dataset types',
                action: 'examples:load',
                file: 'data/examples/all-datasets.prism',
            },
            {
                id: 'examples-med-showcase',
                label: 'Mediterranean \u2014 CIESM Multi-Layer Showcase',
                action: 'examples:load',
                file: 'data/examples/med-showcase.prism',
            },
            { type: 'separator' },
            {
                id: 'examples-c1',
                label: 'Marine Geosciences (C1)',
                hasSubmenu: true,
                items: [
                    {
                        id: 'examples-c1-geotectonic',
                        label: 'Prof. Jean Mascle Geo-tectonics layers',
                        action: 'examples:load',
                        file: 'data/examples/ciesm-c1.prism',
                    },
                    {
                        id: 'examples-c1-earthquakes',
                        label: 'Earthquakes vs UU-P07',
                        action: 'examples:load',
                        file: 'data/examples/earthquakes-uup07.prism',
                    },
                ],
            },
            {
                id: 'examples-c2',
                label: 'Physics & Climate of the Ocean (C2)',
                hasSubmenu: true,
                items: [
                    {
                        id: 'examples-c2-s111',
                        label: 'IHO S-111',
                        action: 'examples:load',
                        file: 'data/examples/iho-s111.prism',
                    },
                    {
                        id: 'examples-c2-medsea-temp',
                        label: 'MEDSEA Temperature (1987\u20132026)',
                        action: 'examples:load',
                        file: 'data/examples/medsea-temperature.prism',
                    },
                    {
                        id: 'examples-c2-medsea-sal',
                        label: 'MEDSEA Daily Salinity (2024\u20132025)',
                        action: 'examples:load',
                        file: 'data/examples/medsea-salinity.prism',
                    },
                ],
            },
            {
                id: 'examples-c3',
                label: 'Marine Biogeochemistry (C3)',
                disabled: true,
                hint: 'Available soon',
            },
            {
                id: 'examples-c4',
                label: 'Marine Microbiology & Biotechnology (C4)',
                disabled: true,
                hint: 'Available soon',
            },
            {
                id: 'examples-c5',
                label: 'Living Resources & Marine Ecosystems (C5)',
                hasSubmenu: true,
                items: [
                    {
                        id: 'examples-c5-hms',
                        label: 'CIESM Highly Migratory Species (Dr. L. Mendez)',
                        action: 'examples:load',
                        file: 'data/examples/ciesm-hms.prism',
                    },
                    {
                        id: 'examples-c5-squalus',
                        label: 'Squalus acanthias (M. Rio)',
                        action: 'examples:load',
                        file: 'data/examples/malo-squalus.prism',
                    },
                ],
            },
            {
                id: 'examples-c6',
                label: 'Coastal Systems & Marine Policies (C6)',
                disabled: true,
                hint: 'Available soon',
            },
        ],
    },
    about: {
        id: 'about',
        label: 'About',
        items: [
            { id: 'keyboard-shortcuts', label: 'Keyboard Shortcuts', action: 'about:shortcuts', shortcut: '?' },
            { type: 'separator' },
            { id: 'documentation', label: 'Documentation', action: 'about:docs', disabled: true },
            { id: 'tutorials', label: 'Tutorials', action: 'about:tutorials', disabled: true },
            { id: 'example-projects', label: 'Example Projects', action: 'about:examples', disabled: true },
            { type: 'separator' },
            { id: 'github', label: 'GitHub Repository', action: 'about:github', disabled: true },
            { id: 'report-issue', label: 'Report Issue...', action: 'about:report-issue', disabled: true },
            { type: 'separator' },
            { id: 'about-dialog', label: 'About PRISM', action: 'about:dialog' },
        ],
    },
};

// ============================================================================
// MENU BAR CLASS
// ============================================================================

export class MenuBar {
    /**
     * Create a MenuBar
     * @param {Object} [options={}] - Configuration options
     * @param {string} [options.logoUrl='logo/prism_logo_64x64.png'] - Logo image URL
     * @param {Object} [options.menus] - Custom menu structure (merges with defaults)
     */
    constructor(options = {}) {
        this.options = {
            logoUrl: options.logoUrl || 'logo/prism_logo_64x64.png',
            menus: { ...DEFAULT_MENUS, ...options.menus },
        };

        /**
         * Root element
         * @type {HTMLElement|null}
         */
        this.element = null;

        /**
         * Currently open menu ID
         * @type {string|null}
         */
        this.openMenuId = null;

        /**
         * Event listeners for cleanup
         * @type {Array<Function>}
         * @private
         */
        this._listeners = [];

        /**
         * Action callbacks
         * @type {Map<string, Function>}
         * @private
         */
        this._actionCallbacks = new Map();

        this._createElement();
        this._bindEvents();
    }

    /**
     * Create the menu bar DOM element
     * @private
     */
    _createElement() {
        this.element = document.createElement('div');
        this.element.className = 'prism-menubar';

        const menus = this.options.menus;
        const menuOrder = ['logo', 'file', 'edit', 'create', 'windows', 'examples', 'about'];

        for (const menuId of menuOrder) {
            const menu = menus[menuId];
            if (!menu) continue;

            const menuItem = this._createMenuItem(menu);
            this.element.appendChild(menuItem);
        }
    }

    /**
     * Create a menu item element
     * @param {Object} menu - Menu definition
     * @returns {HTMLElement}
     * @private
     */
    _createMenuItem(menu) {
        const menuItem = document.createElement('div');
        menuItem.className = 'prism-menu-item';
        if (menu.isLogo) {
            menuItem.classList.add('logo-menu');
        }
        menuItem.dataset.menuId = menu.id;

        // Trigger button
        const trigger = document.createElement('button');
        trigger.className = 'prism-menu-trigger';

        if (menu.isLogo) {
            const logo = document.createElement('img');
            logo.className = 'prism-menubar-logo';
            logo.src = this.options.logoUrl;
            logo.alt = 'PRISM';
            trigger.appendChild(logo);
        } else {
            trigger.textContent = menu.label;
        }

        menuItem.appendChild(trigger);

        // Dropdown
        const dropdown = document.createElement('div');
        dropdown.className = 'prism-menu-dropdown';

        for (const item of menu.items) {
            if (item.type === 'separator') {
                const separator = document.createElement('div');
                separator.className = 'prism-menu-separator';
                dropdown.appendChild(separator);
            } else {
                const dropdownItem = document.createElement('div');
                dropdownItem.className = 'prism-menu-dropdown-item';
                if (item.disabled) {
                    dropdownItem.classList.add('disabled');
                }
                if (item.hasSubmenu) {
                    dropdownItem.classList.add('has-submenu');
                }
                dropdownItem.dataset.action = item.action || '';
                // Stash the full item on the DOM element so the click
                // handler can pass arbitrary fields (e.g. `file` for
                // Examples menu entries) through to action callbacks
                // without enlarging the dataset/string surface.
                dropdownItem._menuItem = item;

                // Label
                const label = document.createElement('span');
                label.textContent = item.label;
                dropdownItem.appendChild(label);

                // Hint text (e.g. "Available soon") for disabled items
                if (item.hint) {
                    const hint = document.createElement('span');
                    hint.className = 'prism-menu-hint';
                    hint.textContent = item.hint;
                    dropdownItem.appendChild(hint);
                }

                // Shortcut
                if (item.shortcut) {
                    const shortcut = document.createElement('span');
                    shortcut.className = 'prism-menu-shortcut';
                    shortcut.textContent = item.shortcut;
                    dropdownItem.appendChild(shortcut);
                }

                // Flyout submenu
                if (item.hasSubmenu && item.items) {
                    const submenu = document.createElement('div');
                    submenu.className = 'prism-menu-submenu';
                    for (const sub of item.items) {
                        const subItem = document.createElement('div');
                        subItem.className = 'prism-menu-dropdown-item';
                        subItem.dataset.action = sub.action || '';
                        subItem._menuItem = sub;
                        const subLabel = document.createElement('span');
                        subLabel.textContent = sub.label;
                        subItem.appendChild(subLabel);
                        submenu.appendChild(subItem);
                    }
                    dropdownItem.appendChild(submenu);
                }

                dropdown.appendChild(dropdownItem);
            }
        }

        menuItem.appendChild(dropdown);
        return menuItem;
    }

    /**
     * Bind event listeners
     * @private
     */
    _bindEvents() {
        // Click on menu triggers
        this.element.addEventListener('click', (e) => {
            const trigger = e.target.closest('.prism-menu-trigger');
            if (trigger) {
                const menuItem = trigger.closest('.prism-menu-item');
                const menuId = menuItem.dataset.menuId;
                this._toggleMenu(menuId);
                e.stopPropagation();
                return;
            }

            const dropdownItem = e.target.closest('.prism-menu-dropdown-item');
            if (
                dropdownItem &&
                !dropdownItem.classList.contains('disabled') &&
                !dropdownItem.classList.contains('has-submenu')
            ) {
                const action = dropdownItem.dataset.action;
                const item = dropdownItem._menuItem;
                if (action) {
                    this._executeAction(action, item);
                }
                this._closeAllMenus();
                e.stopPropagation();
            }
        });

        // Hover to switch menus when one is open
        this.element.addEventListener('mouseover', (e) => {
            if (this.openMenuId === null) return;

            const menuItem = e.target.closest('.prism-menu-item');
            if (menuItem) {
                const menuId = menuItem.dataset.menuId;
                if (menuId !== this.openMenuId) {
                    this._openMenu(menuId);
                }
            }
        });

        // Click outside to close
        const outsideClick = (e) => {
            if (!this.element.contains(e.target)) {
                this._closeAllMenus();
            }
        };
        document.addEventListener('click', outsideClick);
        this._listeners.push(() => document.removeEventListener('click', outsideClick));

        // Escape to close
        const escapeKey = (e) => {
            if (e.key === 'Escape') {
                this._closeAllMenus();
            }
        };
        document.addEventListener('keydown', escapeKey);
        this._listeners.push(() => document.removeEventListener('keydown', escapeKey));
    }

    /**
     * Toggle a menu open/closed
     * @param {string} menuId - Menu ID
     * @private
     */
    _toggleMenu(menuId) {
        if (this.openMenuId === menuId) {
            this._closeAllMenus();
        } else {
            this._openMenu(menuId);
        }
    }

    /**
     * Open a specific menu
     * @param {string} menuId - Menu ID
     * @private
     */
    _openMenu(menuId) {
        this._closeAllMenus();

        const menuItem = this.element.querySelector(`[data-menu-id="${menuId}"]`);
        if (menuItem) {
            menuItem.classList.add('open');
            this.openMenuId = menuId;
            eventBus.emit(MenuBarEvents.OPEN, { menuId });
        }
    }

    /**
     * Close all open menus
     * @private
     */
    _closeAllMenus() {
        const openItems = this.element.querySelectorAll('.prism-menu-item.open');
        openItems.forEach((item) => item.classList.remove('open'));

        if (this.openMenuId !== null) {
            eventBus.emit(MenuBarEvents.CLOSE, { menuId: this.openMenuId });
            this.openMenuId = null;
        }
    }

    /**
     * Execute a menu action
     * @param {string} action - Action identifier
     * @param {Object} [item] - The full menu item descriptor (forwarded to callbacks/listeners)
     * @private
     */
    _executeAction(action, item) {
        log.debug('Menu action:', action);

        // Check for registered callback
        if (this._actionCallbacks.has(action)) {
            this._actionCallbacks.get(action)(item);
        }

        // Emit global event
        eventBus.emit(MenuBarEvents.ACTION, { action, item });
    }

    /**
     * Register a callback for a menu action
     * @param {string} action - Action identifier
     * @param {Function} callback - Callback function
     */
    onAction(action, callback) {
        this._actionCallbacks.set(action, callback);
    }

    /**
     * Listen for any menu action
     * @param {string} event - Event name ('action')
     * @param {Function} callback - Callback function
     * @returns {Function} Unsubscribe function
     */
    on(event, callback) {
        if (event === 'action') {
            return eventBus.on(MenuBarEvents.ACTION, callback);
        }
        return () => {};
    }

    /**
     * Mount menu bar to DOM
     * @param {HTMLElement} container - Container element (prepends to it)
     */
    mount(container) {
        container.insertBefore(this.element, container.firstChild);
        log.info('MenuBar mounted');
    }

    /**
     * Enable/disable a menu item
     * @param {string} action - Action identifier
     * @param {boolean} enabled - Whether to enable
     */
    setItemEnabled(action, enabled) {
        const item = this.element.querySelector(`[data-action="${action}"]`);
        if (item) {
            if (enabled) {
                item.classList.remove('disabled');
            } else {
                item.classList.add('disabled');
            }
        }
    }

    /**
     * Update a menu item label
     * @param {string} action - Action identifier
     * @param {string} label - New label
     */
    setItemLabel(action, label) {
        const item = this.element.querySelector(`[data-action="${action}"]`);
        if (item) {
            const labelSpan = item.querySelector('span:first-child');
            if (labelSpan) {
                labelSpan.textContent = label;
            }
        }
    }

    /**
     * Dispose of menu bar
     */
    dispose() {
        // Remove event listeners
        for (const cleanup of this._listeners) {
            cleanup();
        }
        this._listeners = [];

        // Remove from DOM
        if (this.element && this.element.parentNode) {
            this.element.parentNode.removeChild(this.element);
        }

        this.element = null;
        this._actionCallbacks.clear();
        log.info('MenuBar disposed');
    }
}

export default MenuBar;
