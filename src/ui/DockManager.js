/**
 * DockManager.js - Central coordinator for dockable panel layout
 *
 * Manages dock zones (top/bottom/left/right), panel stacking,
 * and canvas-container inset recalculation.
 *
 * @license MIT
 */

import { createLogger } from '../utils/Logger.js';

const log = createLogger('DockManager');

const DOCK_PROXIMITY = 40; // px from screen edge to trigger dock zone
const MENU_BAR_HEIGHT = 28;
const STATUS_BAR_HEIGHT = 24;

export class DockManager {
    /**
     * @param {string} canvasContainerId - ID of the canvas container element
     * @param {Function} onResize - Callback to trigger renderer resize
     */
    constructor(canvasContainerId, onResize) {
        this.container = document.getElementById(canvasContainerId);
        this.onResize = onResize;

        /** @type {Map<string, {panel: Object, edge: string|null, order: number}>} */
        this.panels = new Map();

        /** Dock preview overlay */
        this.previewOverlay = null;
        this._createPreviewOverlay();
        this._injectStyles();

        log.info('DockManager created');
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
     */
    dockPanel(panel, edge) {
        const entry = this.panels.get(panel.panelId);
        if (!entry) return;

        entry.edge = edge;
        // Set order to end of this edge's stack
        const edgePanels = this._getDockedPanels(edge);
        entry.order = edgePanels.length; // already includes this one

        if (panel.onDockStateChanged) {
            panel.onDockStateChanged('docked-' + edge);
        }

        this.recalculateLayout();
        log.info(`Panel docked: ${panel.panelId} -> ${edge}`);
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
                // Only include visible panels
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
     * Recalculate canvas-container insets and position all docked panels
     */
    recalculateLayout() {
        const insets = {
            top: MENU_BAR_HEIGHT,
            left: 0,
            right: 0,
            bottom: STATUS_BAR_HEIGHT,
        };

        // Calculate total dock sizes per edge and position panels
        for (const edge of ['left', 'right', 'top', 'bottom']) {
            const panels = this._getDockedPanels(edge);

            if (edge === 'left' || edge === 'right') {
                // Left/right: panels stack side by side (each has its own width column)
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
                // Top/bottom: panels stack vertically, respecting left/right insets
                let offset = edge === 'top' ? MENU_BAR_HEIGHT : STATUS_BAR_HEIGHT;
                panels.forEach((entry) => {
                    const p = entry.panel;
                    const el = p.panelElement;
                    const h = p.dockHeight || 200;

                    el.style.position = 'fixed';
                    el.style.left = insets.left + 'px';
                    el.style.right = insets.right + 'px';
                    el.style.width = 'auto';
                    el.style.height = h + 'px';
                    el.style.borderRadius = '0';

                    if (edge === 'top') {
                        el.style.top = offset + 'px';
                        el.style.bottom = 'auto';
                    } else {
                        el.style.bottom = offset + 'px';
                        el.style.top = 'auto';
                    }

                    offset += h;
                });

                if (edge === 'top') insets.top = offset;
                else insets.bottom = offset;
            }
        }

        // Update canvas container
        this.container.style.top = insets.top + 'px';
        this.container.style.left = insets.left + 'px';
        this.container.style.right = insets.right + 'px';
        this.container.style.bottom = insets.bottom + 'px';

        // Trigger renderer resize
        if (this.onResize) {
            this.onResize();
        }
    }

    /**
     * Detect dock zone from mouse position
     * @param {number} x - clientX
     * @param {number} y - clientY
     * @returns {string|null} Edge name or null
     */
    getDockZone(x, y) {
        const w = window.innerWidth;
        const h = window.innerHeight;

        if (x <= DOCK_PROXIMITY) return 'left';
        if (x >= w - DOCK_PROXIMITY) return 'right';
        if (y <= MENU_BAR_HEIGHT + DOCK_PROXIMITY) return 'top';
        if (y >= h - DOCK_PROXIMITY) return 'bottom';
        return null;
    }

    /**
     * Show dock preview overlay
     * @param {string} edge
     */
    showDockPreview(edge) {
        const ov = this.previewOverlay;
        const base = `position:fixed;display:block;background:rgba(79,195,247,0.15);border:2px dashed rgba(79,195,247,0.5);z-index:9999;pointer-events:none;transition:all 0.15s ease;`;

        // Compute occupied space on each edge (mirrors recalculateLayout logic)
        const occupied = { left: 0, right: 0, top: MENU_BAR_HEIGHT, bottom: STATUS_BAR_HEIGHT };
        for (const [, entry] of this.panels) {
            const el = entry.panel.panelElement;
            if (!entry.edge || !el || el.style.display === 'none') continue;
            if (entry.edge === 'left') occupied.left += entry.panel.dockWidth || 300;
            if (entry.edge === 'right') occupied.right += entry.panel.dockWidth || 300;
            if (entry.edge === 'top') occupied.top += entry.panel.dockHeight || 200;
            if (entry.edge === 'bottom') occupied.bottom += entry.panel.dockHeight || 200;
        }

        switch (edge) {
            case 'left':
                ov.style.cssText =
                    base + `top:${occupied.top}px;left:${occupied.left}px;width:300px;bottom:${occupied.bottom}px;`;
                break;
            case 'right':
                ov.style.cssText =
                    base + `top:${occupied.top}px;right:${occupied.right}px;width:300px;bottom:${occupied.bottom}px;`;
                break;
            case 'top':
                ov.style.cssText =
                    base + `top:${occupied.top}px;left:${occupied.left}px;right:${occupied.right}px;height:200px;`;
                break;
            case 'bottom':
                ov.style.cssText =
                    base +
                    `bottom:${occupied.bottom}px;left:${occupied.left}px;right:${occupied.right}px;height:200px;`;
                break;
        }
    }

    /**
     * Hide dock preview
     */
    hideDockPreview() {
        this.previewOverlay.style.display = 'none';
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
