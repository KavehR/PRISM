/**
 * DockablePanelMixin.js - Adds drag, resize, minimize, and dock behavior to any panel
 *
 * Usage:
 *   applyDockableBehavior(panel, dockManager)
 *
 * Panel must expose:
 *   - panelId: string
 *   - panelElement: HTMLElement (root panel div)
 *   - headerElement: HTMLElement (drag handle / title bar)
 *   - dockWidth: number (preferred width when docked left/right)
 *   - dockHeight: number (preferred height when docked top/bottom)
 *   - minWidth: number
 *   - minHeight: number
 *   - onDockStateChanged(state): function (optional)
 *
 * @license MIT
 */

const RESIZE_HANDLE_SIZE = 6;

/**
 * Apply dockable panel behavior to a panel object
 * @param {Object} panel - Panel implementing the dockable interface
 * @param {import('../DockManager.js').DockManager} dockManager
 */
export function applyDockableBehavior(panel, dockManager) {
    const el = panel.panelElement;
    const header = panel.headerElement;
    const minW = panel.minWidth || 200;
    const minH = panel.minHeight || 100;

    // State
    let dockState = 'floating'; // 'floating' | 'docked-left' | 'docked-right' | 'docked-top' | 'docked-bottom'
    let lastDockEdge = null;
    let floatingRect = null; // saved position/size when docking
    // Its own height limits: a dock sets others
    const floatMinHeight = el.style.minHeight;
    const floatMaxHeight = el.style.maxHeight;

    // ========================================================================
    // MINIMIZE
    // ========================================================================

    let minimized = false;
    let minimizeBtn = header.querySelector('.dock-minimize-btn');

    // Add minimize + close buttons if not present
    if (!header.querySelector('.dock-panel-buttons')) {
        const btnContainer = document.createElement('div');
        btnContainer.className = 'dock-panel-buttons';
        btnContainer.style.cssText = 'display:flex;align-items:center;gap:2px;margin-left:auto;';

        minimizeBtn = document.createElement('button');
        minimizeBtn.className = 'dock-minimize-btn';
        minimizeBtn.title = 'Minimize';
        minimizeBtn.innerHTML = '&minus;';
        minimizeBtn.style.cssText =
            'background:none;border:none;color:#888;cursor:pointer;font-size:14px;padding:0 4px;line-height:1;';
        minimizeBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            toggleMinimize();
        });

        btnContainer.appendChild(minimizeBtn);

        // Move existing close button into container, or create one
        const existingClose = header.querySelector('.outliner-close-btn');
        if (existingClose) {
            btnContainer.appendChild(existingClose);
        } else {
            const closeBtn = document.createElement('button');
            closeBtn.className = 'dock-close-btn';
            closeBtn.title = 'Close';
            closeBtn.innerHTML = '&times;';
            closeBtn.style.cssText =
                'background:none;border:none;color:#888;cursor:pointer;font-size:14px;padding:0 4px;line-height:1;';
            closeBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (panel.hide) panel.hide();
            });
            btnContainer.appendChild(closeBtn);
        }

        // Remove the old button wrapper div if it exists (from OutlinerPanel)
        const oldBtnDiv = header.querySelector('div[style*="display: flex"]');
        if (oldBtnDiv && oldBtnDiv !== btnContainer) {
            // Move children to new container
            while (oldBtnDiv.firstChild) {
                if (!oldBtnDiv.firstChild.classList?.contains('dock-minimize-btn')) {
                    btnContainer.appendChild(oldBtnDiv.firstChild);
                } else {
                    oldBtnDiv.removeChild(oldBtnDiv.firstChild);
                }
            }
            oldBtnDiv.remove();
        }

        header.appendChild(btnContainer);
    }

    // Wrap hide/show to recalculate dock layout when panel is docked
    const _origHide = panel.hide?.bind(panel);
    const _origShow = panel.show?.bind(panel);
    if (_origHide) {
        panel.hide = () => {
            _origHide();
            if (dockState !== 'floating') dockManager.recalculateLayout();
        };
    }
    if (_origShow) {
        panel.show = () => {
            // Restore from minimized state if needed
            if (minimized) {
                minimized = false;
                minimizeBtn.innerHTML = '&minus;';
                minimizeBtn.title = 'Minimize';
                // Restore content children
                Array.from(el.children).forEach((child) => {
                    if (child !== header) child.style.display = '';
                });
                // Restore docked dimensions
                delete el.dataset.dockMinimized;
                el.style.minHeight = el._savedMinHeight || '';
                el.style.maxHeight = el._savedMaxHeight || '';
                el.style.height = el._savedHeight || '';
                el.style.width = el._savedWidth || '';
                el.style.bottom = el._savedBottom || '';
            }
            _origShow();
            if (dockState !== 'floating') dockManager.recalculateLayout();
        };
    }

    function toggleMinimize() {
        minimized = !minimized;

        // Hide/show content children (both docked and floating)
        const children = Array.from(el.children);
        children.forEach((child) => {
            if (child !== header) {
                if (minimized) {
                    child._savedDisplay = child.style.display;
                    child.style.display = 'none';
                } else {
                    child.style.display = child._savedDisplay ?? '';
                }
            }
        });

        if (minimized) {
            el._savedMinHeight = el.style.minHeight;
            el._savedMaxHeight = el.style.maxHeight;
            el._savedHeight = el.style.height;
            el._savedWidth = el.style.width;
            el._savedBottom = el.style.bottom;
            el.style.minHeight = 'auto';
            el.style.maxHeight = 'none';
            el.style.height = 'auto';

            // Docked: collapse to header strip at the dock edge, free layout space
            if (dockState !== 'floating') {
                el.dataset.dockMinimized = '1';
                el.style.width = 'auto';
                el.style.bottom = 'auto';
                dockManager.recalculateLayout();
            }

            minimizeBtn.innerHTML = '&#9723;';
            minimizeBtn.title = 'Restore';
        } else {
            el.style.minHeight = el._savedMinHeight || '';
            el.style.maxHeight = el._savedMaxHeight || '';
            el.style.height = el._savedHeight || '';

            if (dockState !== 'floating') {
                delete el.dataset.dockMinimized;
                el.style.width = el._savedWidth || '';
                el.style.bottom = el._savedBottom || '';
                dockManager.recalculateLayout();
            }

            minimizeBtn.innerHTML = '&minus;';
            minimizeBtn.title = 'Minimize';
        }
    }

    // Double-click header — intentionally disabled to prevent accidental dock/undock

    // Blur focused elements when mouse leaves panel so keyboard
    // shortcuts (arrow keys, zoom) return to the canvas immediately.
    el.addEventListener('mouseleave', () => {
        if (el.contains(document.activeElement)) document.activeElement.blur();
    });

    // ========================================================================
    // DRAG (with dock zone detection)
    // ========================================================================

    const DRAG_THRESHOLD = 15; // px of movement before drag commits
    const DRAG_THUMB = 100;   // px — shrunken panel size while dragging
    let dragging = false;
    let dragPending = false; // mousedown happened, waiting for threshold
    let dragStartX, dragStartY, dragStartLeft, dragStartTop;
    let preDragWidth = null, preDragHeight = null, preDragOverflow = null;
    let currentDockZone = null;
    let currentDockBehind = false;

    header.style.cursor = 'move';

    header.addEventListener('mousedown', (e) => {
        // Don't drag on buttons or their children
        if (e.target.closest('button') || e.target.tagName === 'INPUT') return;

        // Record intent — don't commit to drag or undock until threshold is exceeded
        dragPending = true;
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        const rect = el.getBoundingClientRect();
        dragStartLeft = rect.left;
        dragStartTop = rect.top;

        e.preventDefault();
    });

    document.addEventListener('mousemove', (e) => {
        if (!dragPending && !dragging) return;

        const dx = e.clientX - dragStartX;
        const dy = e.clientY - dragStartY;

        // Wait until threshold is exceeded before committing to drag
        if (dragPending && !dragging) {
            if (Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return;

            // Threshold exceeded — commit to drag
            dragPending = false;
            dragging = true;

            // If docked, undock now (not on mousedown)
            if (dockState !== 'floating') {
                _undockToFloating(e.clientX, e.clientY);
            }

            // Save original size, then shrink to thumbnail
            const rect = el.getBoundingClientRect();
            preDragWidth = rect.width;
            preDragHeight = rect.height;
            preDragOverflow = el.style.overflow;

            el.style.top = (e.clientY - DRAG_THUMB / 2) + 'px';
            el.style.left = (e.clientX - DRAG_THUMB / 2) + 'px';
            el.style.width = DRAG_THUMB + 'px';
            el.style.height = DRAG_THUMB + 'px';
            el.style.overflow = 'hidden';
            el.style.bottom = 'auto';
            el.style.right = 'auto';
            el.style.transform = 'none';
            el.style.opacity = '0.85';

            // Re-anchor drag offsets so panel stays centered on cursor
            dragStartLeft = e.clientX - DRAG_THUMB / 2;
            dragStartTop = e.clientY - DRAG_THUMB / 2;
            dragStartX = e.clientX;
            dragStartY = e.clientY;
        }

        el.style.left = dragStartLeft + dx + 'px';
        el.style.top = dragStartTop + dy + 'px';

        // Check dock zones (panel-edge + mouse-edge detection)
        const panelRect = el.getBoundingClientRect();
        const zoneInfo = dockManager.getDockZone(e.clientX, e.clientY, panelRect);
        const zoneEdge = zoneInfo ? zoneInfo.edge : null;
        const zoneBehind = zoneInfo ? zoneInfo.behind : false;

        if (zoneEdge !== currentDockZone || zoneBehind !== currentDockBehind) {
            currentDockZone = zoneEdge;
            currentDockBehind = zoneBehind;
            if (zoneEdge) {
                dockManager.showDockPreview(zoneEdge, zoneBehind, panel);
            } else {
                dockManager.hideDockPreview();
            }
        }
    });

    document.addEventListener('mouseup', (e) => {
        if (dragPending) {
            // Threshold never exceeded — treat as a click, not a drag
            dragPending = false;
            return;
        }
        if (!dragging) return;
        dragging = false;
        dockManager.hideDockPreview();

        // Restore opacity + overflow from drag thumbnail
        el.style.opacity = '';
        el.style.overflow = preDragOverflow || '';

        if (currentDockZone) {
            // Docking — restore pre-drag dimensions (dock manager will override)
            if (preDragWidth != null) {
                el.style.width = preDragWidth + 'px';
                el.style.height = preDragHeight + 'px';
            }
            floatingRect = {
                left: parseFloat(el.style.left), top: parseFloat(el.style.top),
                width: preDragWidth, height: preDragHeight,
            };
            lastDockEdge = currentDockZone;
            dockManager.dockPanel(panel, currentDockZone, currentDockBehind);
            currentDockZone = null;
            currentDockBehind = false;
        } else {
            // Floating — cap height to 40% of screen so undocked panels
            // don't inherit the full docked height
            const maxFloatH = Math.round(window.innerHeight * 0.4);
            const w = preDragWidth || 720;
            const h = Math.min(preDragHeight || maxFloatH, maxFloatH);
            el.style.width = w + 'px';
            el.style.height = h + 'px';
            if (dockState === 'floating') dockManager.saveLayout();
        }
        preDragWidth = preDragHeight = null;
    });

    // ========================================================================
    // RESIZE (8-direction handles, floating only)
    // ========================================================================

    const edges = ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se'];
    const cursors = {
        n: 'ns-resize',
        s: 'ns-resize',
        e: 'ew-resize',
        w: 'ew-resize',
        nw: 'nwse-resize',
        ne: 'nesw-resize',
        sw: 'nesw-resize',
        se: 'nwse-resize',
    };

    const resizeHandles = [];

    edges.forEach((edge) => {
        const handle = document.createElement('div');
        handle.className = 'dock-resize-handle';
        handle.dataset.edge = edge;
        handle.style.cssText = `position:absolute;z-index:10;`;
        handle.style.cursor = cursors[edge];

        const s = RESIZE_HANDLE_SIZE;
        switch (edge) {
            case 'n':
                handle.style.cssText += `top:0;left:${s}px;right:${s}px;height:${s}px;`;
                break;
            case 's':
                handle.style.cssText += `bottom:0;left:${s}px;right:${s}px;height:${s}px;`;
                break;
            case 'e':
                handle.style.cssText += `right:0;top:${s}px;bottom:${s}px;width:${s}px;`;
                break;
            case 'w':
                handle.style.cssText += `left:0;top:${s}px;bottom:${s}px;width:${s}px;`;
                break;
            case 'nw':
                handle.style.cssText += `top:0;left:0;width:${s}px;height:${s}px;`;
                break;
            case 'ne':
                handle.style.cssText += `top:0;right:0;width:${s}px;height:${s}px;`;
                break;
            case 'sw':
                handle.style.cssText += `bottom:0;left:0;width:${s}px;height:${s}px;`;
                break;
            case 'se':
                handle.style.cssText += `bottom:0;right:0;width:${s}px;height:${s}px;`;
                break;
        }

        el.appendChild(handle);
        resizeHandles.push(handle);
    });

    let resizing = false;
    let resizeEdge = null;
    let resizeStartX, resizeStartY, resizeStartRect;

    el.addEventListener('mousedown', (e) => {
        if (!e.target.classList.contains('dock-resize-handle')) return;
        if (dockState !== 'floating') {
            // When docked, only allow resizing the outward dimension
            const edge = e.target.dataset.edge;
            if (dockState === 'docked-right' && !edge.includes('w')) return;
            if (dockState === 'docked-left' && !edge.includes('e')) return;
            if (dockState === 'docked-top' && !edge.includes('s')) return;
            if (dockState === 'docked-bottom' && !edge.includes('n')) return;
        }
        resizing = true;
        resizeEdge = e.target.dataset.edge;
        resizeStartX = e.clientX;
        resizeStartY = e.clientY;
        resizeStartRect = el.getBoundingClientRect();
        e.preventDefault();
        e.stopPropagation();
    });

    document.addEventListener('mousemove', (e) => {
        if (!resizing) return;
        const dx = e.clientX - resizeStartX;
        const dy = e.clientY - resizeStartY;
        const r = resizeStartRect;

        let newLeft = r.left,
            newTop = r.top,
            newW = r.width,
            newH = r.height;

        if (resizeEdge.includes('e')) newW = Math.max(minW, r.width + dx);
        if (resizeEdge.includes('w')) {
            newW = Math.max(minW, r.width - dx);
            newLeft = r.left + (r.width - newW);
        }
        if (resizeEdge.includes('s')) newH = Math.max(minH, r.height + dy);
        if (resizeEdge.includes('n')) {
            newH = Math.max(minH, r.height - dy);
            newTop = r.top + (r.height - newH);
        }

        if (dockState === 'floating') {
            el.style.left = newLeft + 'px';
            el.style.top = newTop + 'px';
            el.style.width = newW + 'px';
            el.style.height = newH + 'px';
            el.style.maxHeight = 'none'; // Allow free vertical resize
        } else {
            // When docked, resizing the outward dimension changes dockWidth/dockHeight
            if (dockState === 'docked-left' || dockState === 'docked-right') {
                panel.dockWidth = newW;
                el.style.width = newW + 'px';
            } else {
                panel.dockHeight = newH;
                el.style.height = newH + 'px';
            }
            dockManager.recalculateLayout();
        }
    });

    document.addEventListener('mouseup', () => {
        if (resizing) dockManager.saveLayout();
        resizing = false;
        resizeEdge = null;
    });

    // ========================================================================
    // DOCK STATE CHANGE HANDLER
    // ========================================================================

    const origOnDockStateChanged = panel.onDockStateChanged;
    panel.onDockStateChanged = (state) => {
        dockState = state;

        if (state === 'floating') {
            el.style.borderRadius = '4px';
            el.style.boxShadow = '0 4px 16px rgba(0,0,0,0.4)';
            el.style.height = '';
            // Its own height limits back (minimized: once restored)
            if (minimized) {
                el._savedMinHeight = floatMinHeight;
                el._savedMaxHeight = floatMaxHeight;
            } else {
                el.style.minHeight = floatMinHeight;
                el.style.maxHeight = floatMaxHeight;
            }
            resizeHandles.forEach((h) => (h.style.display = ''));
        } else {
            el.style.borderRadius = '0';
            el.style.boxShadow = 'none';
            el.style.maxHeight = 'none';
            el.style.minHeight = '0';
            // Docked: no centring shift (a floating left: 50%'s), as a drag drops it; other transforms kept
            if (/translate[XY]?\(-50%/.test(el.style.transform)) el.style.transform = 'none';
            // Hide resize handles that don't face outward
            resizeHandles.forEach((h) => {
                const e = h.dataset.edge;
                let show = false;
                if (state === 'docked-left' && e.includes('e') && !e.includes('w')) show = true;
                if (state === 'docked-right' && e.includes('w') && !e.includes('e')) show = true;
                if (state === 'docked-top' && e.includes('s') && !e.includes('n')) show = true;
                if (state === 'docked-bottom' && e.includes('n') && !e.includes('s')) show = true;
                h.style.display = show ? '' : 'none';
            });
        }

        if (origOnDockStateChanged) origOnDockStateChanged(state);
    };

    // ========================================================================
    // UNDOCK HELPER
    // ========================================================================

    function _undockToFloating(mouseX, mouseY) {
        // Capture grab offset before undocking changes the rect
        const rect = el.getBoundingClientRect();
        const grabOffsetX = mouseX !== undefined ? mouseX - rect.left : 0;
        const grabOffsetY = mouseY !== undefined ? mouseY - rect.top : 0;

        dockManager.undockPanel(panel);

        const w = floatingRect ? floatingRect.width : panel.dockWidth || 300;

        if (mouseX !== undefined) {
            // Dragging — keep the grab point under the mouse
            const clampedGrabX = Math.min(grabOffsetX, w - 20);
            el.style.left = mouseX - clampedGrabX + 'px';
            el.style.top = mouseY - grabOffsetY + 'px';
            el.style.width = w + 'px';
            el.style.height = '';
        } else if (floatingRect) {
            // Double-click undock — restore saved position
            el.style.left = floatingRect.left + 'px';
            el.style.top = floatingRect.top + 'px';
            el.style.width = floatingRect.width + 'px';
            el.style.height = '';
        } else {
            el.style.left = rect.left + 'px';
            el.style.top = rect.top + 'px';
            el.style.width = rect.width + 'px';
            el.style.height = '';
        }

        el.style.right = 'auto';
        el.style.bottom = 'auto';
    }

    // Store reference for external access
    panel._dockMixin = {
        toggleMinimize,
        get minimized() {
            return minimized;
        },
        get dockState() {
            return dockState;
        },
    };
}

export default applyDockableBehavior;
