/**
 * DockManager.js - Central coordinator for the windows' layout
 *
 * Manages dock zones (top/bottom/left/right), docked panel stacking, which
 * floating window is in front of which, the minimized windows' tabs, the
 * maximized windows and canvas-container inset recalculation.
 *
 * @license MIT
 */

import { createLogger } from '../utils/Logger.js';
import { prismStorage } from '../utils/PrismStorage.js';

const log = createLogger('DockManager');

const DOCK_ZONE = 24; // px: how near an edge the mouse comes to offer a dock
const MENU_BAR_HEIGHT = 28;
const STATUS_BAR_HEIGHT = 24;
// Levels: docked windows under the floating ones, those under the tabs, all under the menus
const DOCKED_LEVEL = 1000;
const FLOATING_LEVEL = 1200; // the backmost floating window; one more for each in front of it
const TABS_LEVEL = 1900;
const TITLE_BAR_KEPT = 120; // px of a floating window's title bar always on screen

/** What says where a window is and how big, in its inline style */
const PLACEMENT = [
    'position',
    'left',
    'top',
    'right',
    'bottom',
    'width',
    'height',
    'minHeight',
    'maxHeight',
    'transform',
    'borderRadius',
    'boxShadow',
];
const readPlacement = (el) => Object.fromEntries(PLACEMENT.map((prop) => [prop, el.style[prop]]));

export class DockManager {
    /**
     * @param {string} canvasContainerId - ID of the canvas container element
     * @param {Function} onResize - Callback to trigger renderer resize
     * @param {Object} [options]
     * @param {boolean} [options.menuBar=true] - The page has the menu bar on
     *   top; without it the docked panels and the 3-D view start at the top edge
     */
    constructor(canvasContainerId, onResize, { menuBar = true } = {}) {
        this.container = document.getElementById(canvasContainerId);
        this.onResize = onResize;
        // What the docked panels and the 3-D view start below
        this.topInset = menuBar ? MENU_BAR_HEIGHT : 0;

        /** @type {Map<string, {panel: Object, edge: string|null, order: number}>} */
        this.panels = new Map();

        /** Floating windows' elements, from the back to the front */
        this._stack = [];
        /** Windows the dock does not place, which only overlap the others (addFreeWindow) */
        this._freeWindows = new Set();
        /** A floating window's title bar, lit while it is the active window */
        this._titleBars = new WeakMap();
        this._activeTitle = null;
        /** The minimized windows' tabs: panel → its button */
        this._tabs = new Map();

        /** Dock preview overlay, the dashed outline of a floating drop, the tabs' row */
        this.previewOverlay = null;
        this.floatOutline = null;
        this.tabBar = null;
        this._createPreviewOverlay();
        this._injectStyles();

        // Save is suspended during init so default dockPanel() calls don't
        // clobber the persisted layout before restoreLayout() reads from it.
        this._saveSuspended = false;

        // A press in the 3-D view: no window is the active one any more
        this.container?.addEventListener('pointerdown', () => this._setActive(null), true);
        // The browser made smaller: no floating window out of reach
        window.addEventListener('resize', () => this._keepAllReachable());

        log.info('DockManager created');
    }

    /** Suspend saveLayout() calls (used during app init). */
    suspendSaving() {
        this._saveSuspended = true;
    }

    /** Resume saveLayout() and flush the current state to storage. */
    resumeSaving() {
        this._saveSuspended = false;
        this.saveLayout();
    }

    /**
     * Register a panel with the dock manager
     * @param {Object} panel - Must have: panelId, panelElement, dockWidth, dockHeight
     */
    registerPanel(panel) {
        const el = panel.panelElement;
        this.panels.set(panel.panelId, {
            panel,
            edge: null,
            order: this.panels.size,
            // How it starts, what Windows > Reset Layout brings back
            start: { style: readPlacement(el), dockWidth: panel.dockWidth, dockHeight: panel.dockHeight },
            // The dock it starts in (setHome), where Reset Layout puts it back
            home: null,
            // While maximized: where it goes back to ({edge, order, style})
            maximized: null,
            // Dragged somewhere by the user, or restored from a layout: code leaves it there
            userPlaced: false,
        });
        this._titleBars.set(el, panel.headerElement);
        this._applyLevels();
        log.info(`Panel registered: ${panel.panelId}`);
    }

    /**
     * The dock a panel starts in: Windows > Reset Layout puts it back there,
     * at the size it has now.
     * @param {Object} panel
     * @param {string} edge - 'top'|'bottom'|'left'|'right'
     */
    setHome(panel, edge) {
        const entry = this.panels.get(panel.panelId);
        if (entry) entry.home = { edge, dockWidth: panel.dockWidth, dockHeight: panel.dockHeight };
    }

    /** The user put it there: code that places it by default leaves it alone. */
    markUserPlaced(panel) {
        const entry = this.panels.get(panel.panelId);
        if (entry) entry.userPlaced = true;
    }

    /**
     * A window the dock does not place: it overlaps the floating windows and
     * comes forward when pressed, as they do.
     * @param {HTMLElement} el
     * @param {HTMLElement} [titleBar] - Lit while it is the active window
     */
    addFreeWindow(el, titleBar) {
        if (this._freeWindows.has(el)) return;
        this._freeWindows.add(el);
        this._titleBars.set(el, titleBar);
        el.addEventListener('pointerdown', () => this.raiseFreeWindow(el), true);
        this._applyLevels();
    }

    /** @param {HTMLElement} el - A window of addFreeWindow, brought to the front */
    raiseFreeWindow(el) {
        this._toFront(el);
        this._setActive(this._titleBars.get(el));
    }

    // ── Which window is in front ────────────────────────────────────

    /** A window comes to the front of the floating ones and becomes the active one. */
    raise(panel) {
        const entry = this.panels.get(panel.panelId);
        if (!entry) return;
        if (!entry.edge) this._toFront(panel.panelElement);
        this._setActive(panel.headerElement);
    }

    /** @returns {boolean} It is the frontmost of the open floating windows */
    isFront(panel) {
        const open = this._stack.filter((el) => el.style.display !== 'none');
        return open[open.length - 1] === panel.panelElement;
    }

    /** A window closed or minimized: the one now in front becomes the active one. */
    windowClosed(panel) {
        if (this._activeTitle && this._activeTitle === panel.headerElement) this._setActive(this._frontTitleBar());
    }

    _frontTitleBar() {
        const open = this._stack.filter((el) => el.style.display !== 'none');
        return open.length ? this._titleBars.get(open[open.length - 1]) : null;
    }

    _toFront(el) {
        const at = this._stack.indexOf(el);
        if (at < 0 || at === this._stack.length - 1) return;
        this._stack.splice(at, 1);
        this._stack.push(el);
        this._writeFloatingLevels();
    }

    _setActive(titleBar) {
        if (this._activeTitle === (titleBar ?? null)) return;
        this._activeTitle?.classList.remove('dock-active-title');
        titleBar?.classList.add('dock-active-title');
        this._activeTitle = titleBar ?? null;
    }

    /** Docked windows at their level; the floating ones, a new one in front, each at its own */
    _applyLevels() {
        const floating = new Set(this._freeWindows);
        for (const [, entry] of this.panels) {
            const el = entry.panel.panelElement;
            if (entry.edge) el.style.zIndex = DOCKED_LEVEL;
            else floating.add(el);
        }
        this._stack = this._stack.filter((el) => floating.has(el));
        for (const el of floating) if (!this._stack.includes(el)) this._stack.push(el);
        this._writeFloatingLevels();
    }

    _writeFloatingLevels() {
        this._stack.forEach((el, rank) => {
            el.style.zIndex = FLOATING_LEVEL + rank;
        });
    }

    // ── Keeping floating windows within reach ───────────────────────

    /**
     * Where a floating window may go: free to hang partly off the page, its
     * title bar always within reach, never under the menu or status bar.
     * @param {{left: number, top: number, width: number, height: number}} box
     * @param {number} titleHeight
     * @returns {{left: number, top: number, width: number, height: number}}
     */
    clampFloating(box, titleHeight) {
        const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
        return {
            ...box,
            left: clamp(box.left, TITLE_BAR_KEPT - box.width, window.innerWidth - TITLE_BAR_KEPT),
            top: clamp(box.top, this.topInset, window.innerHeight - STATUS_BAR_HEIGHT - titleHeight),
        };
    }

    /** An open floating window out of reach comes back within it. */
    keepReachable(panel) {
        const entry = this.panels.get(panel.panelId);
        const el = panel.panelElement;
        if (!entry || entry.edge || entry.maximized || el.style.display === 'none') return;
        if (getComputedStyle(el).position === 'static') return;
        const { left, top, width, height } = el.getBoundingClientRect();
        const titleHeight = panel.headerElement.getBoundingClientRect().height;
        const kept = this.clampFloating({ left, top, width, height }, titleHeight);
        if (kept.left === left && kept.top === top) return;
        Object.assign(el.style, {
            left: kept.left + 'px',
            top: kept.top + 'px',
            right: 'auto',
            bottom: 'auto',
            transform: 'none',
        });
    }

    _keepAllReachable() {
        for (const [, entry] of this.panels) this.keepReachable(entry.panel);
    }

    // ── Minimized windows' tabs ─────────────────────────────────────

    /**
     * A minimized window's tab along the bottom of the 3-D view.
     * @param {Object} panel
     * @param {string} title
     * @param {Function} onRestore - The tab pressed
     */
    addTab(panel, title, onRestore) {
        if (this._tabs.has(panel)) return;
        const tab = document.createElement('button');
        tab.className = 'dock-tab';
        tab.textContent = title;
        tab.title = `Restore ${title}`;
        tab.dataset.panelId = panel.panelId;
        tab.addEventListener('click', onRestore);
        this.tabBar.appendChild(tab);
        this._tabs.set(panel, tab);
    }

    removeTab(panel) {
        this._tabs.get(panel)?.remove();
        this._tabs.delete(panel);
    }

    hasTab(panel) {
        return this._tabs.has(panel);
    }

    /** The tabs' row on the 3-D view, shown while a window is minimized */
    _placeTabs({ left, right, bottom }) {
        // A disposed window (MetaCube's views) leaves no tab
        for (const panel of [...this._tabs.keys()]) if (!panel.panelElement.isConnected) this.removeTab(panel);
        Object.assign(this.tabBar.style, {
            display: this._tabs.size ? 'flex' : 'none',
            left: left + 8 + 'px',
            right: right + 8 + 'px',
            bottom: bottom + 6 + 'px',
        });
    }

    // ── Maximized windows ───────────────────────────────────────────

    /**
     * A window fills the 3-D view, docked windows around it; out of its dock
     * if it was in one, which closes up meanwhile.
     * @param {Object} panel
     * @param {Object} [restoreTo] - Where it goes back to (leaveMaximized's
     *   return value, a cancelled drag's); by default where it is now
     */
    maximizePanel(panel, restoreTo = null) {
        const entry = this.panels.get(panel.panelId);
        if (!entry || entry.maximized) return;
        entry.maximized = restoreTo ?? {
            edge: entry.edge,
            order: entry.order,
            style: readPlacement(panel.panelElement),
        };
        if (entry.edge) {
            entry.edge = null;
            panel.onDockStateChanged?.('floating');
        }
        this.raise(panel);
        this.recalculateLayout();
    }

    /**
     * Back from maximized: where it was, in its dock at the same place.
     * @param {Object} panel
     * @param {Object} [options]
     * @param {boolean} [options.floating=false] - It stays out of its dock (a drag takes it away)
     * @returns {Object|null} Where it would have gone back to
     */
    leaveMaximized(panel, { floating = false } = {}) {
        const entry = this.panels.get(panel.panelId);
        const saved = entry?.maximized;
        if (!saved) return null;
        entry.maximized = null;
        if (!saved.edge) {
            Object.assign(panel.panelElement.style, saved.style);
        } else if (floating) {
            // Its own height limits and floating look back
            panel.onDockStateChanged?.('floating');
        } else {
            entry.edge = saved.edge;
            entry.order = saved.order;
            panel.onDockStateChanged?.('docked-' + saved.edge);
        }
        this.recalculateLayout();
        return saved;
    }

    /** A maximized window kept exactly on the 3-D view */
    _placeMaximized({ top, left, right, bottom }) {
        for (const [, entry] of this.panels) {
            if (!entry.maximized) continue;
            const { style } = entry.panel.panelElement;
            Object.assign(style, {
                position: 'fixed',
                top: top + 'px',
                left: left + 'px',
                right: right + 'px',
                bottom: bottom + 'px',
                width: 'auto',
                height: 'auto',
                minHeight: '0',
                maxHeight: 'none',
                borderRadius: '0',
                boxShadow: 'none',
            });
            // No centring shift (a floating left: 50%'s); other transforms kept
            if (/translate[XY]?\(-50%/.test(style.transform)) style.transform = 'none';
        }
    }

    // ── Back to the start ───────────────────────────────────────────

    /**
     * Windows > Reset Layout: every window that starts in a dock back in it
     * at its size, the others closed and at their starting place for the
     * next time they open.
     * @param {Object} [options]
     * @param {Object[]} [options.open] - Windows opened if closed
     */
    resetLayout({ open = [] } = {}) {
        const orders = {};
        for (const [, entry] of this.panels) {
            const { panel, home, start } = entry;
            const el = panel.panelElement;
            panel._dockMixin?.clearWindowState();
            entry.userPlaced = false;
            panel.dockWidth = home?.dockWidth ?? start.dockWidth;
            panel.dockHeight = home?.dockHeight ?? start.dockHeight;
            if (home) {
                entry.edge = home.edge;
                entry.order = orders[home.edge] = (orders[home.edge] ?? -1) + 1;
                panel.onDockStateChanged?.('docked-' + home.edge);
                continue;
            }
            if (el.style.display !== 'none') panel.hide?.();
            if (entry.edge) {
                entry.edge = null;
                panel.onDockStateChanged?.('floating');
            }
            Object.assign(el.style, start.style);
        }
        for (const panel of open) if (panel && panel.panelElement.style.display === 'none') panel.show?.();
        this._stack = [];
        this._setActive(null);
        this.recalculateLayout();
        this.saveLayout();
        log.info('Layout reset');
    }

    // ── Docking ─────────────────────────────────────────────────────

    /**
     * Dock a panel to an edge
     * @param {Object} panel
     * @param {string} edge - 'top'|'bottom'|'left'|'right'
     * @param {boolean} [behind=false] - If true, insert closest to screen edge (order 0)
     */
    dockPanel(panel, edge, behind = false) {
        const entry = this.panels.get(panel.panelId);
        if (!entry) return;

        if (entry.maximized) {
            entry.maximized = null;
            panel._dockMixin?.refreshTitleBar();
        }

        if (behind) {
            // Insert at position 0 (closest to screen edge), shift existing panels
            for (const [, e] of this.panels) {
                if (e.edge === edge && e !== entry) e.order += 1;
            }
            entry.order = 0;
        } else {
            // Append at end of stack (furthest from screen edge)
            let maxOrder = -1;
            for (const [, e] of this.panels) {
                if (e.edge === edge && e !== entry) maxOrder = Math.max(maxOrder, e.order);
            }
            entry.order = maxOrder + 1;
        }

        entry.edge = edge;

        if (panel.onDockStateChanged) {
            panel.onDockStateChanged('docked-' + edge);
        }

        this.recalculateLayout();
        this._saveLayout();
        log.info(`Panel docked: ${panel.panelId} -> ${edge} (${behind ? 'behind' : 'in front'})`);
    }

    /**
     * Undock a panel (make it floating)
     * @param {Object} panel
     */
    undockPanel(panel) {
        const entry = this.panels.get(panel.panelId);
        if (!entry || !entry.edge) return;

        entry.edge = null;

        if (panel.onDockStateChanged) {
            panel.onDockStateChanged('floating');
        }

        this.recalculateLayout();
        this._saveLayout();
        log.info(`Panel undocked: ${panel.panelId}`);
    }

    /**
     * A panel back in a dock at a place it held (a cancelled drag).
     * @param {Object} panel
     * @param {string} edge
     * @param {number} order
     */
    redock(panel, edge, order) {
        const entry = this.panels.get(panel.panelId);
        if (!entry) return;
        entry.edge = edge;
        entry.order = order;
        panel.onDockStateChanged?.('docked-' + edge);
        this.recalculateLayout();
    }

    /**
     * Check if a panel is docked
     * @param {Object} panel
     * @returns {string|null} Edge name or null
     */
    getDockedEdge(panel) {
        const entry = this.panels.get(panel.panelId);
        return entry ? entry.edge : null;
    }

    // ── Layout persistence ──────────────────────────────────────────
    static STORAGE_KEY = 'prism-dock-layout';

    /**
     * Snapshot the current dock layout as a plain object.
     * Captures both docked (edge+order) and floating (left/top/width/height)
     * panel state so a reload restores what the user had on screen, with
     * which floating window is in front (z) and the minimized ones. A
     * maximized window is saved as what it goes back to: a project never
     * opens with the map hidden behind one.
     * @returns {Object} serializable layout state keyed by panelId
     */
    getLayoutState() {
        // Pixel positions only: a panel its CSS centres (left: 50%) stays centred
        const parsePx = (v) => (/px$/.test(v) ? Math.round(parseFloat(v)) : undefined);
        const state = {};
        for (const [id, entry] of this.panels) {
            const el = entry.panel?.panelElement;
            const record = {};
            const { edge, order } = entry.maximized ?? entry;
            if (edge) {
                record.edge = edge;
                record.order = order;
            } else if (el) {
                // Floating — only capture if inline positioning has been set
                const style = entry.maximized?.style ?? el.style;
                const left = parsePx(style.left);
                const top = parsePx(style.top);
                const width = parsePx(style.width);
                const height = parsePx(style.height);
                if (left !== undefined || top !== undefined || width !== undefined || height !== undefined) {
                    record.float = { left, top, width, height };
                }
                if (record.float || el.style.display !== 'none') record.z = this._stack.indexOf(el);
            }
            if (entry.panel?._dockMixin?.minimized) record.minimized = true;
            if (Object.keys(record).length > 0) state[id] = record;
        }
        return state;
    }

    /**
     * Apply a previously captured layout state: the panels it lists docked or
     * floating as it says; one it does not list (made after it was saved)
     * keeps its place.
     * @param {Object} state — shape returned by getLayoutState()
     * @returns {boolean} true if at least one panel was restored
     */
    applyLayoutState(state) {
        if (!state || typeof state !== 'object') return false;

        // A loaded layout opens with no window maximized over the view
        for (const [, entry] of this.panels) {
            if (!entry.maximized) continue;
            this.leaveMaximized(entry.panel);
            entry.panel._dockMixin?.refreshTitleBar();
        }

        let restored = 0;
        const ranked = [];
        for (const [id, rec] of Object.entries(state)) {
            const entry = this.panels.get(id);
            if (!entry) continue;
            const el = entry.panel?.panelElement;

            if (rec.edge && ['left', 'right', 'top', 'bottom'].includes(rec.edge)) {
                entry.edge = rec.edge;
                entry.order = typeof rec.order === 'number' ? rec.order : 0;
                entry.userPlaced = true;
                if (entry.panel.onDockStateChanged) {
                    entry.panel.onDockStateChanged('docked-' + rec.edge);
                }
                entry.panel._dockMixin?.applySavedMinimized(!!rec.minimized);
                restored++;
                continue;
            }
            // Floating: out of its dock as a drag takes it out (its floating look and heights)
            if (entry.edge) {
                entry.edge = null;
                entry.panel.onDockStateChanged?.('floating');
            }
            if (rec.float && el) {
                const { left, top, width, height } = rec.float;
                if (typeof left === 'number') el.style.left = left + 'px';
                if (typeof top === 'number') el.style.top = top + 'px';
                // Moved (a drag saves both): where its box was, no centring shift
                if (typeof left === 'number' && typeof top === 'number') el.style.transform = 'none';
                if (typeof width === 'number') el.style.width = width + 'px';
                if (typeof height === 'number') el.style.height = height + 'px';
                el.style.right = 'auto';
                el.style.bottom = 'auto';
                entry.userPlaced = true;
            }
            if (typeof rec.z === 'number') ranked.push({ el, z: rec.z });
            entry.panel._dockMixin?.applySavedMinimized(!!rec.minimized);
            restored++;
        }

        if (restored > 0) {
            this.recalculateLayout();
            // Their front order, in front of the windows it does not list
            ranked.sort((a, b) => a.z - b.z).forEach(({ el }) => this._toFront(el));
            // Saved on a bigger screen: none out of reach
            this._keepAllReachable();
            log.info(`Restored dock layout (${restored} panel(s))`);
        }
        return restored > 0;
    }

    /**
     * Save current dock layout through the prismStorage fallback chain
     * (localStorage → sessionStorage → in-memory). Called on dock/undock
     * and on floating drag/resize end via DockablePanelMixin.
     */
    saveLayout() {
        if (this._saveSuspended) return;
        try {
            const state = this.getLayoutState();
            const tier = prismStorage.setItem(DockManager.STORAGE_KEY, JSON.stringify(state));
            if (tier !== 'localStorage') {
                log.debug(`Dock layout persisted to ${tier} (localStorage unavailable)`);
            }
        } catch (e) {
            log.warn('Failed to save dock layout:', e.message);
        }
    }

    /** @private kept for callers that still use the old name */
    _saveLayout() {
        this.saveLayout();
    }

    /**
     * Restore dock layout from the storage cascade.
     * Call after all panels are registered.
     * @returns {boolean} true if a saved layout was restored
     */
    restoreLayout() {
        const raw = prismStorage.getItem(DockManager.STORAGE_KEY);
        if (!raw) return false;
        let saved;
        try {
            saved = JSON.parse(raw);
        } catch {
            return false;
        }
        return this.applyLayoutState(saved);
    }

    /**
     * Get all panels docked to a specific edge, sorted by order
     * @param {string} edge
     * @returns {Object[]}
     * @private
     */
    _getDockedPanels(edge) {
        const result = [];
        for (const [, entry] of this.panels) {
            if (entry.edge === edge) {
                const el = entry.panel.panelElement;
                if (el && el.style.display !== 'none') {
                    result.push(entry);
                }
            }
        }
        result.sort((a, b) => a.order - b.order);
        return result;
    }

    /**
     * Compute total occupied space on each edge from currently docked panels
     * @returns {{left: number, right: number, top: number, bottom: number}}
     * @private
     */
    _getOccupied() {
        const occ = { left: 0, right: 0, top: this.topInset, bottom: STATUS_BAR_HEIGHT };
        for (const [, entry] of this.panels) {
            const el = entry.panel.panelElement;
            if (!entry.edge || !el || el.style.display === 'none') continue;
            if (entry.edge === 'left') occ.left += entry.panel.dockWidth || 300;
            if (entry.edge === 'right') occ.right += entry.panel.dockWidth || 300;
            // Use actual rendered height (auto-sized) instead of fixed dockHeight
            const actualH = el.offsetHeight || entry.panel.dockHeight || 200;
            if (entry.edge === 'top') occ.top += actualH;
            if (entry.edge === 'bottom') occ.bottom += actualH;
        }
        return occ;
    }

    /**
     * Recalculate canvas-container insets and position all docked panels
     */
    recalculateLayout() {
        const insets = {
            top: this.topInset,
            left: 0,
            right: 0,
            bottom: STATUS_BAR_HEIGHT,
        };

        for (const edge of ['left', 'right', 'top', 'bottom']) {
            const panels = this._getDockedPanels(edge);

            if (edge === 'left' || edge === 'right') {
                let offset = 0;
                panels.forEach((entry) => {
                    const p = entry.panel;
                    const el = p.panelElement;
                    const w = p.dockWidth || 300;

                    el.style.position = 'fixed';
                    el.style.top = insets.top + 'px';
                    el.style.bottom = STATUS_BAR_HEIGHT + 'px';
                    el.style.width = w + 'px';
                    el.style.height = 'auto';
                    el.style.borderRadius = '0';

                    if (edge === 'left') {
                        el.style.left = offset + 'px';
                        el.style.right = 'auto';
                    } else {
                        el.style.right = offset + 'px';
                        el.style.left = 'auto';
                    }

                    offset += w;
                });

                if (edge === 'left') insets.left = offset;
                else insets.right = offset;
            } else {
                let offset = edge === 'top' ? this.topInset : STATUS_BAR_HEIGHT;
                panels.forEach((entry) => {
                    const p = entry.panel;
                    const el = p.panelElement;
                    const h = p.dockHeight || 200;

                    el.style.position = 'fixed';
                    el.style.left = insets.left + 'px';
                    el.style.right = insets.right + 'px';
                    el.style.width = 'auto';
                    // Auto-height so content (wrapped controls) grows the panel
                    // instead of pushing children outside. min-height preserves
                    // the baseline; max-height prevents runaway growth.
                    el.style.height = 'auto';
                    el.style.minHeight = h + 'px';
                    el.style.maxHeight = '50vh';
                    el.style.borderRadius = '0';

                    if (edge === 'top') {
                        el.style.top = offset + 'px';
                        el.style.bottom = 'auto';
                    } else {
                        el.style.bottom = offset + 'px';
                        el.style.top = 'auto';
                    }

                    // Use actual rendered height (auto-sized) so stacked
                    // panels account for dynamically appended controls
                    // (e.g. currents particle/smoke/physics toggles).
                    offset += el.offsetHeight || h;
                });

                if (edge === 'top') insets.top = offset;
                else insets.bottom = offset;
            }
        }

        this.container.style.top = insets.top + 'px';
        this.container.style.left = insets.left + 'px';
        this.container.style.right = insets.right + 'px';
        this.container.style.bottom = insets.bottom + 'px';

        this._placeMaximized(insets);
        this._placeTabs(insets);
        this._applyLevels();

        if (this.onResize) {
            this.onResize();
        }
    }

    /**
     * The dock a drag offers at this mouse position (the mouse alone
     * decides), or null: the window floats, over docked windows too.
     *
     * - At an edge of the page → dock behind (closest to that edge); the top
     *   and bottom edges only over the 3-D view, where those docks go
     * - In the 3-D view along a docked window's inner edge → dock in front
     *   (beside it, furthest from the page's edge)
     *
     * @param {number} x - clientX
     * @param {number} y - clientY
     * @returns {{edge: string, behind: boolean}|null}
     */
    getDockZone(x, y) {
        const w = window.innerWidth;
        const h = window.innerHeight;
        const Z = DOCK_ZONE;

        if (x <= Z) return { edge: 'left', behind: true };
        if (x >= w - Z) return { edge: 'right', behind: true };

        const occ = this._getOccupied();
        if (x <= occ.left || x >= w - occ.right) return null;

        if (y <= this.topInset + Z) return { edge: 'top', behind: true };
        if (y >= h - STATUS_BAR_HEIGHT - Z) return { edge: 'bottom', behind: true };

        if (y <= occ.top || y >= h - occ.bottom) return null;

        if (occ.left > 0 && x <= occ.left + Z) return { edge: 'left', behind: false };
        if (occ.right > 0 && x >= w - occ.right - Z) return { edge: 'right', behind: false };
        if (occ.top > this.topInset && y <= occ.top + Z) return { edge: 'top', behind: false };
        if (occ.bottom > STATUS_BAR_HEIGHT && y >= h - occ.bottom - Z) return { edge: 'bottom', behind: false };

        return null;
    }

    /**
     * The dashed outline of where a floating drop lands, at the window's size.
     * @param {{left: number, top: number, width: number, height: number}} box
     */
    showFloatPreview({ left, top, width, height }) {
        Object.assign(this.floatOutline.style, {
            display: 'block',
            left: left + 'px',
            top: top + 'px',
            width: width + 'px',
            height: height + 'px',
        });
    }

    hideFloatPreview() {
        this.floatOutline.style.display = 'none';
    }

    /**
     * Show dock preview overlay at the correct stacking position.
     * When behind=true, shifts existing docked panels to show the final layout.
     * @param {string} edge
     * @param {boolean} [behind=false]
     * @param {Object} [draggedPanel] - The panel being dragged (for sizing)
     */
    showDockPreview(edge, behind = false, draggedPanel) {
        // Restore any previous shift before applying a new one
        if (this._previewShifted) {
            this._previewShifted = false;
            this.recalculateLayout();
        }

        const ov = this.previewOverlay;
        const base = `position:fixed;display:block;background:rgba(79,195,247,0.15);border:2px dashed rgba(79,195,247,0.5);z-index:9999;pointer-events:none;transition:all 0.15s ease;`;
        const occ = this._getOccupied();
        const previewW = (draggedPanel && draggedPanel.dockWidth) || 300;
        // Top and bottom docks: as tall as its content will make it there
        const previewH =
            edge === 'top' || edge === 'bottom'
                ? draggedPanel?._dockMixin?.dockedHeight(window.innerWidth - occ.left - occ.right) ||
                  draggedPanel?.dockHeight ||
                  200
                : 0;
        // Left and right docks take the full height between the menu and status bars
        const column = `top:${this.topInset}px;bottom:${STATUS_BAR_HEIGHT}px;width:${previewW}px;`;

        switch (edge) {
            case 'left': {
                const pos = behind ? 0 : occ.left;
                ov.style.cssText = base + column + `left:${pos}px;`;
                break;
            }
            case 'right': {
                const pos = behind ? 0 : occ.right;
                ov.style.cssText = base + column + `right:${pos}px;`;
                break;
            }
            case 'top': {
                const pos = behind ? this.topInset : occ.top;
                ov.style.cssText = base + `top:${pos}px;left:${occ.left}px;right:${occ.right}px;height:${previewH}px;`;
                break;
            }
            case 'bottom': {
                const pos = behind ? STATUS_BAR_HEIGHT : occ.bottom;
                ov.style.cssText =
                    base + `bottom:${pos}px;left:${occ.left}px;right:${occ.right}px;height:${previewH}px;`;
                break;
            }
        }

        // When docking "behind", shift existing panels to show the final layout
        if (behind && draggedPanel) {
            const shift = edge === 'left' || edge === 'right' ? previewW : previewH;
            const panels = this._getDockedPanels(edge);

            panels.forEach((entry) => {
                const el = entry.panel.panelElement;
                if (edge === 'left') el.style.left = parseFloat(el.style.left) + shift + 'px';
                else if (edge === 'right') el.style.right = parseFloat(el.style.right) + shift + 'px';
                else if (edge === 'top') el.style.top = parseFloat(el.style.top) + shift + 'px';
                else if (edge === 'bottom') el.style.bottom = parseFloat(el.style.bottom) + shift + 'px';
            });

            this._previewShifted = true;
        }
    }

    /**
     * Hide dock preview and restore any shifted panels
     */
    hideDockPreview() {
        this.previewOverlay.style.display = 'none';
        if (this._previewShifted) {
            this._previewShifted = false;
            this.recalculateLayout();
        }
    }

    /**
     * Inject global styles for dockable panels
     * @private
     */
    _injectStyles() {
        if (document.getElementById('dock-manager-styles')) return;
        const style = document.createElement('style');
        style.id = 'dock-manager-styles';
        style.textContent = `
            .dock-panel-buttons {
                display: flex;
                align-items: center;
                gap: 1px;
                /* The buttons' height does not make a title bar taller */
                margin: -3px 0 -3px auto;
                flex: none;
            }
            .dock-panel-buttons > * {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                flex: none;
                width: 24px;
                height: 20px;
                padding: 0;
                border: none;
                border-radius: 3px;
                background: none;
                color: #9a9ab0;
                cursor: pointer;
                line-height: 0;
            }
            .dock-panel-buttons > *:hover {
                background: rgba(255, 255, 255, 0.14);
                color: #fff;
            }
            .dock-panel-buttons > .dock-close-btn:hover {
                background: #c42b1c;
                color: #fff;
            }
            .dock-active-title {
                background: rgba(52, 70, 108, 0.95) !important;
                box-shadow: inset 0 2px 0 #4fc3f7;
            }
            .dock-resize-handle {
                background: transparent;
            }
            .dock-resize-handle:hover {
                background: rgba(79, 195, 247, 0.2);
            }
            .dock-tab-bar {
                position: fixed;
                display: none;
                flex-wrap: wrap-reverse;
                gap: 4px;
                z-index: ${TABS_LEVEL};
                pointer-events: none;
            }
            .dock-tab {
                pointer-events: auto;
                max-width: 220px;
                height: 24px;
                padding: 0 10px;
                overflow: hidden;
                white-space: nowrap;
                text-overflow: ellipsis;
                background: rgba(30, 30, 50, 0.95);
                border: 1px solid #444466;
                border-radius: 3px;
                color: #4fc3f7;
                font: 12px 'Play', sans-serif;
                cursor: pointer;
            }
            .dock-tab:hover {
                background: rgba(52, 70, 108, 0.95);
                color: #fff;
            }
        `;
        document.head.appendChild(style);
    }

    /**
     * Create the translucent preview overlay, the floating drop's outline and
     * the minimized windows' row of tabs
     * @private
     */
    _createPreviewOverlay() {
        this.previewOverlay = document.createElement('div');
        this.previewOverlay.style.cssText = `
            position: fixed;
            display: none;
            background: rgba(79, 195, 247, 0.15);
            border: 2px dashed rgba(79, 195, 247, 0.5);
            z-index: 9999;
            pointer-events: none;
            transition: all 0.15s ease;
        `;
        document.body.appendChild(this.previewOverlay);

        this.floatOutline = document.createElement('div');
        this.floatOutline.className = 'dock-float-outline';
        this.floatOutline.style.cssText = `
            position: fixed;
            display: none;
            box-sizing: border-box;
            border: 2px dashed rgba(79, 195, 247, 0.85);
            z-index: 9999;
            pointer-events: none;
        `;
        document.body.appendChild(this.floatOutline);

        this.tabBar = document.createElement('div');
        this.tabBar.className = 'dock-tab-bar';
        document.body.appendChild(this.tabBar);
    }
}

export default DockManager;
