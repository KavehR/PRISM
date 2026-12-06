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
            // The history's steps as a tutorial (src/tutorial/TutorialWindow.js), where the page converts
            { id: 'convert-tutorial', label: 'Convert to Tutorial...', action: 'file:convert-tutorial' },
            { type: 'separator' },
            { id: 'merge-project', label: 'Merge Project...', action: 'file:merge' },
            { id: 'import', label: 'Import Data...', action: 'file:import', shortcut: 'Ctrl+I' },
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
    // Examples menu: filled from data/examples/index.json (examplesMenu)
    examples: { id: 'examples', label: 'Examples', items: [] },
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

/**
 * The Examples menu from its index (data/examples/index.json): an entry with
 * a file loads that example (`examples:load`), one with items opens a
 * submenu, one naming a plugin's submenu (`plugin`: its id, `menu`: the
 * submenu's id in its menu) holds that submenu's items as the plugin's own
 * menu has them, their actions going to the plugin (Kaveh 2026-12-04, C4's
 * "Metagenomic samples": MetaCube's Examples; "Pas grave si c'est un
 * doublon"), greyed with its hint while the plugin is off; any other shows
 * its hint, disabled.
 * @param {{items?: Object[]}} index
 * @param {string} folder - Where the example files are
 * @param {Array<{id: string, menu?: Object}>} [plugins] - The plugins on in the page (Plugins.js)
 * @returns {Object} The menu
 */
export function examplesMenu(index, folder, plugins = []) {
    const item = (e) => {
        if (e.separator) return { type: 'separator' };
        if (e.file) return { id: e.id, label: e.label, action: 'examples:load', file: folder + e.file };
        if (e.items) return { id: e.id, label: e.label, hasSubmenu: true, items: e.items.map(item) };
        if (e.plugin) {
            const items = pluginSubmenu(plugins, e.plugin, e.menu);
            if (items) return { id: e.id, label: e.label, hasSubmenu: true, items };
        }
        return { id: e.id, label: e.label, disabled: true, hint: e.hint };
    };
    return { id: 'examples', label: 'Examples', items: (index?.items || []).map(item) };
}

/** @returns {Object[]|null} The items of a plugin's submenu (by its id, at any depth of its menu), null when off */
export function pluginSubmenu(plugins, pluginId, menuId) {
    const find = (items = []) => {
        for (const it of items) {
            if (it.id === menuId && it.items) return it.items;
            const inner = it.items && find(it.items);
            if (inner) return inner;
        }
        return null;
    };
    return find(plugins.find((p) => p.id === pluginId)?.menu?.items);
}

// ============================================================================
// MENU BAR CLASS
// ============================================================================

export class MenuBar {
    /**
     * Create a MenuBar
     * @param {Object} [options={}] - Configuration options
     * @param {string} [options.logoUrl='logo/prism_logo_64x64.png'] - Logo image URL
     * @param {string} [options.logoVideo] - The logo animated (a looping silent video, the picture its poster)
     * @param {string} [options.name='PRISM'] - The app's name (the logo's text)
     * @param {Object} [options.menus] - Custom menu structure (merges with defaults)
     */
    constructor(options = {}) {
        this.options = {
            logoUrl: options.logoUrl || 'logo/prism_logo_64x64.png',
            logoVideo: options.logoVideo || null,
            name: options.name || 'PRISM',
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
        // The built-in menus in their order (Tutorials where the page has them: src/tutorial/); any other (a plugin's)
        // before About
        const builtIn = ['logo', 'file', 'edit', 'create', 'windows', 'examples', 'tutorials'];
        const others = Object.keys(menus).filter((id) => !builtIn.includes(id) && id !== 'about');
        const menuOrder = [...builtIn, ...others, 'about'];

        for (const menuId of menuOrder) {
            const menu = menus[menuId];
            if (!menu) continue;

            const menuItem = this._createMenuItem(menu);
            this.element.appendChild(menuItem);
        }
    }

    /**
     * The logo: its looping silent video where one is given (its picture shown until it plays), else its picture
     * @returns {HTMLElement}
     * @private
     */
    _createLogo() {
        const { logoUrl, logoVideo, name } = this.options;
        if (!logoVideo) {
            const img = document.createElement('img');
            img.className = 'prism-menubar-logo';
            img.src = logoUrl;
            img.alt = name;
            return img;
        }
        const video = document.createElement('video');
        video.className = 'prism-menubar-logo animated';
        video.poster = logoUrl;
        // Silent, so it may start by itself
        video.muted = true;
        video.defaultMuted = true;
        video.loop = true;
        video.autoplay = true;
        video.playsInline = true;
        video.disablePictureInPicture = true;
        video.setAttribute('muted', '');
        video.setAttribute('aria-label', name);
        video.src = logoVideo;
        return video;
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
            trigger.appendChild(this._createLogo());
        } else {
            trigger.textContent = menu.label;
        }

        menuItem.appendChild(trigger);

        // Dropdown
        const dropdown = document.createElement('div');
        dropdown.className = 'prism-menu-dropdown';
        this._appendItems(dropdown, menu.items);

        menuItem.appendChild(dropdown);
        return menuItem;
    }

    /**
     * A menu's items into its dropdown, a flyout's into the flyout: every
     * level drawn alike (separators, greyed items, hints, nested flyouts)
     * @param {HTMLElement} container
     * @param {Object[]} items
     * @private
     */
    _appendItems(container, items) {
        for (const item of items) {
            if (item.type === 'separator') {
                const separator = document.createElement('div');
                separator.className = 'prism-menu-separator';
                container.appendChild(separator);
                continue;
            }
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
                this._appendItems(submenu, item.items);
                dropdownItem.appendChild(submenu);
            }

            container.appendChild(dropdownItem);
        }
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
     * Add a top-level menu before About (a plugin switched on)
     * @param {Object} menu - Menu definition ({id, label, items})
     */
    addMenu(menu) {
        if (this.element.querySelector(`:scope > [data-menu-id="${menu.id}"]`)) return;
        this.options.menus[menu.id] = menu;
        const about = this.element.querySelector(':scope > [data-menu-id="about"]');
        this.element.insertBefore(this._createMenuItem(menu), about);
    }

    /**
     * A top-level menu drawn again in its place, with its new items (the Examples menu as a plugin is switched on or
     * off); a menu not there yet is added as addMenu adds one
     * @param {Object} menu - Menu descriptor {id, label, items}
     */
    replaceMenu(menu) {
        const old = this.element.querySelector(`:scope > [data-menu-id="${menu.id}"]`);
        if (!old) return this.addMenu(menu);
        if (this.openMenuId === menu.id) this._closeAllMenus();
        this.options.menus[menu.id] = menu;
        old.replaceWith(this._createMenuItem(menu));
    }

    /**
     * Remove a top-level menu (a plugin switched off)
     * @param {string} menuId - Menu ID
     */
    removeMenu(menuId) {
        if (this.openMenuId === menuId) this._closeAllMenus();
        this.element.querySelector(`:scope > [data-menu-id="${menuId}"]`)?.remove();
        delete this.options.menus[menuId];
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
