/**
 * DockManager.js - Central coordinator for dockable panel layout
 *
 * Manages dock zones (top/bottom/left/right), panel stacking,
 * and canvas-container inset recalculation.
 *
 * @license MIT
 */

import { createLogger } from '../utils/Logger.js';
import { prismStorage } from '../utils/PrismStorage.js';

const log = createLogger('DockManager');

const DOCK_PROXIMITY = 40; // px from screen edge for mouse-based detection
const PANEL_EDGE_PROXIMITY = 8; // px tolerance for panel-edge-based detection
const MENU_BAR_HEIGHT = 28;
const STATUS_BAR_HEIGHT = 24;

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

        /** Dock preview overlay */
        this.previewOverlay = null;
        this._createPreviewOverlay();
        this._injectStyles();

        // Save is suspended during init so default dockPanel() calls don't
        // clobber the persisted layout before restoreLayout() reads from it.
        this._saveSuspended = false;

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
        this.panels.set(panel.panelId, {
            panel,
            edge: null,
            order: this.panels.size,
        });
        log.info(`Panel registered: ${panel.panelId}`);
    }

    /**
     * Dock a panel to an edge
     * @param {Object} panel
     * @param {string} edge - 'top'|'bottom'|'left'|'right'
     * @param {boolean} [behind=false] - If true, insert closest to screen edge (order 0)
     */
    dockPanel(panel, edge, behind = false) {
        const entry = this.panels.get(panel.panelId);
        if (!entry) return;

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
     * panel state so a reload restores what the user had on screen.
     * @returns {Object} serializable layout state keyed by panelId
     */
    getLayoutState() {
        const parsePx = (v) => {
            const n = parseFloat(v);
            return Number.isFinite(n) ? Math.round(n) : undefined;
        };
        const state = {};
        for (const [id, entry] of this.panels) {
            const el = entry.panel?.panelElement;
            const record = {};
            if (entry.edge) {
                record.edge = entry.edge;
                record.order = entry.order;
            } else if (el) {
                // Floating — only capture if inline positioning has been set
                const left = parsePx(el.style.left);
                const top = parsePx(el.style.top);
                const width = parsePx(el.style.width);
                const height = parsePx(el.style.height);
                if (left !== undefined || top !== undefined || width !== undefined || height !== undefined) {
                    record.float = { left, top, width, height };
                }
            }
            if (Object.keys(record).length > 0) state[id] = record;
        }
        return state;
    }

    /**
     * Apply a previously captured layout state.
     * @param {Object} state — shape returned by getLayoutState()
     * @returns {boolean} true if at least one panel was restored
     */
    applyLayoutState(state) {
        if (!state || typeof state !== 'object') return false;

        // Reset all panels to floating before re-applying
        for (const [, entry] of this.panels) entry.edge = null;

        let restored = 0;
        for (const [id, rec] of Object.entries(state)) {
            const entry = this.panels.get(id);
            if (!entry) continue;
            const el = entry.panel?.panelElement;

            if (rec.edge && ['left', 'right', 'top', 'bottom'].includes(rec.edge)) {
                entry.edge = rec.edge;
                entry.order = typeof rec.order === 'number' ? rec.order : 0;
                if (entry.panel.onDockStateChanged) {
                    entry.panel.onDockStateChanged('docked-' + rec.edge);
                }
                restored++;
            } else if (rec.float && el) {
                const { left, top, width, height } = rec.float;
                if (typeof left === 'number') el.style.left = left + 'px';
                if (typeof top === 'number') el.style.top = top + 'px';
                if (typeof width === 'number') el.style.width = width + 'px';
                if (typeof height === 'number') el.style.height = height + 'px';
                el.style.right = 'auto';
                el.style.bottom = 'auto';
                restored++;
            }
        }

        if (restored > 0) {
            this.recalculateLayout();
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
     * Export the current dock layout for serialization (e.g., spin-off config).
     * @returns {{left: Array, right: Array, top: Array, bottom: Array}}
     */
    exportLayout() {
        const layout = { left: [], right: [], top: [], bottom: [] };
        for (const [, entry] of this.panels) {
            if (entry.edge && layout[entry.edge]) {
                layout[entry.edge].push({ panelId: entry.panel.panelId, order: entry.order });
            }
        }
        for (const edge of Object.keys(layout)) {
            layout[edge].sort((a, b) => a.order - b.order);
        }
        return layout;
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
                if (el && el.style.display !== 'none' && !el.dataset.dockMinimized) {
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
            if (!entry.edge || !el || el.style.display === 'none' || el.dataset.dockMinimized) continue;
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

        if (this.onResize) {
            this.onResize();
        }
    }

    /**
     * Detect dock zone from mouse position and/or panel bounding rect.
     * Returns { edge, behind } or null.
     *
     * - Mouse at screen edge → dock behind (closest to screen edge)
     * - Panel edge touches screen edge → dock behind
     * - Panel edge touches a docked panel boundary → dock in front (furthest from edge)
     *
     * @param {number} x - clientX
     * @param {number} y - clientY
     * @param {DOMRect} [panelRect] - bounding rect of the dragged panel
     * @returns {{edge: string, behind: boolean}|null}
     */
    getDockZone(x, y, panelRect) {
        const w = window.innerWidth;
        const h = window.innerHeight;
        const P = DOCK_PROXIMITY;
        const PE = PANEL_EDGE_PROXIMITY;

        // 1. Mouse at screen edge → behind (highest priority)
        if (x <= P) return { edge: 'left', behind: true };
        if (x >= w - P) return { edge: 'right', behind: true };
        if (y <= this.topInset + P) return { edge: 'top', behind: true };
        if (y >= h - P) return { edge: 'bottom', behind: true };

        if (panelRect) {
            // 2. Panel edge touches screen edge → behind
            if (panelRect.left <= PE) return { edge: 'left', behind: true };
            if (panelRect.right >= w - PE) return { edge: 'right', behind: true };
            if (panelRect.top <= this.topInset + PE) return { edge: 'top', behind: true };
            if (panelRect.bottom >= h - PE) return { edge: 'bottom', behind: true };

            // 3. Panel edge touches docked panel boundary → in front
            const occ = this._getOccupied();
            if (occ.left > 0 && panelRect.left <= occ.left + PE) return { edge: 'left', behind: false };
            if (occ.right > 0 && panelRect.right >= w - occ.right - PE) return { edge: 'right', behind: false };
            if (occ.top > this.topInset && panelRect.top <= occ.top + PE) return { edge: 'top', behind: false };
            if (occ.bottom > STATUS_BAR_HEIGHT && panelRect.bottom >= h - occ.bottom + PE)
                return { edge: 'bottom', behind: false };
        }

        return null;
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
        const previewH = (draggedPanel && draggedPanel.dockHeight) || 200;

        switch (edge) {
            case 'left': {
                const pos = behind ? 0 : occ.left;
                ov.style.cssText = base + `top:${occ.top}px;left:${pos}px;width:${previewW}px;bottom:${occ.bottom}px;`;
                break;
            }
            case 'right': {
                const pos = behind ? 0 : occ.right;
                ov.style.cssText = base + `top:${occ.top}px;right:${pos}px;width:${previewW}px;bottom:${occ.bottom}px;`;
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
            .dock-panel-buttons button:hover {
                color: #fff !important;
            }
            .dock-resize-handle {
                background: transparent;
            }
            .dock-resize-handle:hover {
                background: rgba(79, 195, 247, 0.2);
            }
        `;
        document.head.appendChild(style);
    }

    /**
     * Create the translucent preview overlay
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
    }
}

export default DockManager;
