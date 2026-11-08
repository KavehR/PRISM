/**
 * DockablePanelMixin.js - A panel's window behaviour: title-bar buttons
 * (minimize, maximize, close), drag with its dashed target, resize, docking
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
 *   - windowTitle: string (optional: its tab's name when minimized; else the title bar's text)
 *   - followsSelection: boolean (optional: code shows and hides it with the
 *     selected data: it stays minimized through that, its tab gone while hidden)
 *
 * @license MIT
 */

const RESIZE_HANDLE_SIZE = 6;
const DRAG_THRESHOLD = 15; // px of movement before drag commits
const DRAG_THUMB = 100; // px — shrunken panel size while dragging
const FIRST_FLOAT_HEIGHT = 0.4; // of the window: the most a panel takes the first time it leaves a dock

// In a title bar, what neither drags the window nor double-clicks it
const TITLE_CONTROLS = 'button, input, select, textarea, .outliner-close-btn, .prism-perf-mode';

// What a drag changes in a window's inline style
const DRAG_STYLE = [
    'position',
    'left',
    'top',
    'right',
    'bottom',
    'width',
    'height',
    'minWidth',
    'minHeight',
    'maxHeight',
    'overflow',
    'opacity',
    'transform',
    'borderRadius',
    'boxShadow',
];
// What the drag thumbnail changes, put back when the drag ends
const THUMB_STYLE = ['minWidth', 'minHeight', 'maxHeight', 'overflow', 'opacity'];

const readStyle = (el, props) => Object.fromEntries(props.map((prop) => [prop, el.style[prop]]));

const icon = (shape) =>
    `<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true">${shape}</svg>`;
const ICONS = {
    minimize: icon('<path d="M1 7.5h8"/>'),
    maximize: icon('<rect x="1.5" y="1.5" width="7" height="7"/>'),
    restore: icon('<path d="M3.5 3V1.5h5v5H7"/><rect x="1.5" y="3" width="5.5" height="5.5"/>'),
    close: icon('<path d="M1.5 1.5l7 7M8.5 1.5l-7 7"/>'),
};

/** A title-bar button */
function titleButton(className, title, svg, onClick) {
    const button = document.createElement('button');
    button.className = className;
    button.title = title;
    button.innerHTML = svg;
    button.addEventListener('click', (e) => {
        e.stopPropagation();
        onClick();
    });
    return button;
}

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
    let floatingRect = null; // its last floating size, kept while docked
    // Its own height limits: a dock sets others
    const floatMinHeight = el.style.minHeight;
    const floatMaxHeight = el.style.maxHeight;
    let minimized = false;
    let displayBeforeMinimize = '';

    const isMaximized = () => !!dockManager.panels.get(panel.panelId)?.maximized;

    // ========================================================================
    // TITLE BAR BUTTONS
    // ========================================================================

    const buttons = document.createElement('div');
    buttons.className = 'dock-panel-buttons';
    const minimizeBtn = titleButton('dock-minimize-btn', 'Minimize', ICONS.minimize, () => toggleMinimize());
    const maximizeBtn = titleButton('dock-maximize-btn', 'Maximize', ICONS.maximize, () => toggleMaximize());

    // Its own close button where it has one (with what it does on closing), or one that hides it
    let closeBtn = header.querySelector('.outliner-close-btn');
    if (closeBtn) closeBtn.removeAttribute('style');
    else closeBtn = titleButton('', 'Close', ICONS.close, () => panel.hide?.());
    closeBtn.classList.add('dock-close-btn');
    closeBtn.title = 'Close';
    closeBtn.innerHTML = ICONS.close;

    buttons.append(minimizeBtn, maximizeBtn, closeBtn);
    header.appendChild(buttons);

    /** Its name on a tab: its own, or the title bar's text without its buttons */
    function windowTitle() {
        if (panel.windowTitle) return panel.windowTitle;
        const copy = header.cloneNode(true);
        copy.querySelectorAll('button, input, select, .outliner-close-btn').forEach((node) => node.remove());
        return copy.textContent.trim().replace(/\s+/g, ' ') || panel.panelId;
    }

    // ========================================================================
    // OPEN, CLOSE, BRING FORWARD
    // ========================================================================

    const _origHide = panel.hide?.bind(panel);
    const _origShow = panel.show?.bind(panel);
    const _origToggle = panel.toggle?.bind(panel);

    if (_origHide) {
        panel.hide = () => {
            // Closed, it comes back as its normal self
            setMaximized(false);
            if (minimized) {
                dockManager.removeTab(panel);
                if (!panel.followsSelection) minimized = false;
            }
            _origHide();
            if (dockState !== 'floating') dockManager.recalculateLayout();
            dockManager.windowClosed(panel);
        };
    }
    if (_origShow) {
        panel.show = () => {
            if (minimized && panel.followsSelection) {
                // The selection brought it back: still minimized, its tab back
                _origShow();
                displayBeforeMinimize = el.style.display;
                el.style.display = 'none';
                addTab();
                dockManager.recalculateLayout();
                return;
            }
            const wasOpen = el.style.display !== 'none';
            setMinimized(false);
            _origShow();
            if (dockState !== 'floating') {
                dockManager.recalculateLayout();
                return;
            }
            if (!panel.followsSelection || !wasOpen) dockManager.raise(panel);
            dockManager.keepReachable(panel);
        };
    }
    if (_origToggle) {
        panel.toggle = (...args) => (bringForward() ? true : _origToggle(...args));
    }

    /**
     * A Windows menu entry or shortcut: a minimized window comes back, an open
     * floating one not in front comes forward.
     * @returns {boolean} It did (the entry does not close the window)
     */
    function bringForward() {
        if (minimized) {
            const hadTab = dockManager.hasTab(panel);
            setMinimized(false);
            if (hadTab) dockManager.raise(panel);
            return hadTab;
        }
        if (el.style.display === 'none' || dockState !== 'floating' || dockManager.isFront(panel)) return false;
        dockManager.raise(panel);
        return true;
    }

    // Blur focused elements when mouse leaves panel so keyboard
    // shortcuts (arrow keys, zoom) return to the canvas immediately.
    el.addEventListener('mouseleave', () => {
        if (el.contains(document.activeElement)) document.activeElement.blur();
    });

    // A press anywhere in the window brings it forward; the press still acts on what it hit
    el.addEventListener('pointerdown', () => dockManager.raise(panel), true);

    // ========================================================================
    // MINIMIZE
    // ========================================================================

    function addTab() {
        dockManager.addTab(panel, windowTitle(), () => toggleMinimize());
    }

    /** Minimized: only its tab shows, its dock closes up; restored, it is where it was */
    function setMinimized(on) {
        if (on === minimized) return;
        const hadTab = dockManager.hasTab(panel);
        minimized = on;
        if (on) {
            displayBeforeMinimize = el.style.display;
            el.style.display = 'none';
            addTab();
            dockManager.windowClosed(panel);
        } else if (hadTab) {
            el.style.display = displayBeforeMinimize;
            dockManager.removeTab(panel);
        }
        dockManager.recalculateLayout();
        dockManager.saveLayout();
    }

    function toggleMinimize() {
        setMinimized(!minimized);
        if (!minimized) dockManager.raise(panel);
    }

    /** A loaded layout's state: for an open window, or one the selection will show */
    function applySavedMinimized(on) {
        if (minimized || el.style.display !== 'none') setMinimized(on);
        else if (panel.followsSelection) minimized = on;
    }

    // ========================================================================
    // MAXIMIZE
    // ========================================================================

    function setMaximized(on) {
        if (on === isMaximized()) return;
        if (on) dockManager.maximizePanel(panel);
        else dockManager.leaveMaximized(panel);
        refreshTitleBar();
    }

    function toggleMaximize() {
        setMaximized(!isMaximized());
        dockManager.raise(panel);
    }

    function refreshTitleBar() {
        const on = isMaximized();
        maximizeBtn.innerHTML = on ? ICONS.restore : ICONS.maximize;
        maximizeBtn.title = on ? 'Restore' : 'Maximize';
        showResizeHandles();
    }

    // Double-click: maximize or restore (never docks or undocks: it used to, by accident)
    header.addEventListener('dblclick', (e) => {
        if (!e.target.closest(TITLE_CONTROLS)) toggleMaximize();
    });

    // ========================================================================
    // DRAG (a thumbnail under the mouse, a dashed target where it will land)
    // ========================================================================

    let press = null; // mouse down on the title bar, waiting for the threshold
    let drag = null; // the drag once committed

    header.style.cursor = 'move';

    header.addEventListener('mousedown', (e) => {
        // Don't drag on buttons or their children
        if (e.button !== 0 || e.target.closest(TITLE_CONTROLS)) return;

        // Record intent — don't commit to drag or undock until threshold is exceeded
        const rect = el.getBoundingClientRect();
        press = {
            x: e.clientX,
            y: e.clientY,
            offsetX: e.clientX - rect.left,
            offsetY: e.clientY - rect.top,
            width: rect.width,
        };
        document.addEventListener('mousemove', onDragMove);
        document.addEventListener('mouseup', onDragEnd);
        e.preventDefault();
    });

    function onDragMove(e) {
        if (!drag) {
            const moved =
                Math.abs(e.clientX - press.x) >= DRAG_THRESHOLD || Math.abs(e.clientY - press.y) >= DRAG_THRESHOLD;
            if (!moved) return;
            beginDrag();
        }
        el.style.left = e.clientX - DRAG_THUMB / 2 + 'px';
        el.style.top = e.clientY - DRAG_THUMB / 2 + 'px';
        showTarget(e.clientX, e.clientY);
    }

    /** Out of its dock or maximized state, its landing size known, then the thumbnail */
    function beginDrag() {
        const entry = dockManager.panels.get(panel.panelId);
        const maximizedFrom = entry.maximized;
        const wasDocked = !!entry.edge || !!maximizedFrom?.edge;
        const undo = {
            style: readStyle(el, DRAG_STYLE),
            edge: entry.edge,
            order: entry.order,
            maximized: maximizedFrom,
        };
        const titleHeight = header.getBoundingClientRect().height;

        if (maximizedFrom) dockManager.leaveMaximized(panel, { floating: true });
        else if (entry.edge) dockManager.undockPanel(panel);
        refreshTitleBar();

        // The size it lands at: a floating window its own, exactly; out of a
        // dock its last floating size (the first time: capped, a dock made it tall)
        el.style.right = 'auto';
        el.style.bottom = 'auto';
        if (wasDocked) {
            const width = floatingRect?.width ?? (panel.dockWidth || 300);
            el.style.width = width + 'px';
            el.style.height = '';
            const height =
                floatingRect?.height ??
                Math.min(el.getBoundingClientRect().height, Math.round(window.innerHeight * FIRST_FLOAT_HEIGHT));
            el.style.height = height + 'px';
        }
        const landing = el.getBoundingClientRect();

        drag = {
            undo,
            wasDocked,
            titleHeight,
            // Written back on landing, as they are: a window sized by its content stays so
            width: el.style.width,
            height: el.style.height,
            landW: landing.width,
            landH: landing.height,
            // The mouse stays on the title bar, at the same point across it
            grabX: (press.offsetX * landing.width) / press.width,
            grabY: press.offsetY,
            own: readStyle(el, THUMB_STYLE),
            edge: null,
            behind: false,
            target: null,
        };

        Object.assign(el.style, {
            width: DRAG_THUMB + 'px',
            height: DRAG_THUMB + 'px',
            minWidth: '0',
            minHeight: '0',
            maxHeight: 'none',
            overflow: 'hidden',
            transform: 'none',
            opacity: '0.85',
        });
        window.addEventListener('keydown', onDragKey, true);
    }

    /** The dock this position offers, else the dashed outline of where it will land */
    function showTarget(x, y) {
        const zone = dockManager.getDockZone(x, y);
        const edge = zone ? zone.edge : null;
        const behind = zone ? zone.behind : false;

        if (edge !== drag.edge || behind !== drag.behind) {
            drag.edge = edge;
            drag.behind = behind;
            if (edge) {
                dockManager.hideFloatPreview();
                dockManager.showDockPreview(edge, behind, panel);
            } else {
                dockManager.hideDockPreview();
            }
        }
        if (edge) return;
        drag.target = dockManager.clampFloating(
            { left: x - drag.grabX, top: y - drag.grabY, width: drag.landW, height: drag.landH },
            drag.titleHeight
        );
        dockManager.showFloatPreview(drag.target);
    }

    function stopListening() {
        document.removeEventListener('mousemove', onDragMove);
        document.removeEventListener('mouseup', onDragEnd);
        window.removeEventListener('keydown', onDragKey, true);
    }

    function onDragEnd() {
        stopListening();
        press = null;
        if (!drag) return; // Threshold never exceeded: a click, not a drag

        const { edge, behind, target, width, height, landW, landH, wasDocked, own } = drag;
        drag = null;
        dockManager.hideDockPreview();
        dockManager.hideFloatPreview();
        Object.assign(el.style, own, { width, height });
        dockManager.markUserPlaced(panel);

        if (edge) {
            if (!wasDocked) floatingRect = { width: landW, height: landH };
            dockManager.dockPanel(panel, edge, behind);
        } else {
            el.style.left = target.left + 'px';
            el.style.top = target.top + 'px';
            dockManager.saveLayout();
        }
    }

    /** Esc: the window back as it was before the drag */
    function onDragKey(e) {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        stopListening();
        press = null;
        const { undo } = drag;
        drag = null;
        dockManager.hideDockPreview();
        dockManager.hideFloatPreview();
        Object.assign(el.style, undo.style);
        if (undo.maximized) {
            dockManager.maximizePanel(panel, undo.maximized);
            refreshTitleBar();
        } else if (undo.edge) {
            dockManager.redock(panel, undo.edge, undo.order);
        }
    }

    /** How tall it will be in a top or bottom dock this wide (its dashed target) */
    function dockedHeight(width) {
        const kept = readStyle(el, ['width', 'height', 'minHeight', 'maxHeight', 'overflow']);
        Object.assign(el.style, {
            width: width + 'px',
            height: 'auto',
            minHeight: (panel.dockHeight || 200) + 'px',
            maxHeight: '50vh',
            overflow: '',
        });
        const height = el.offsetHeight;
        Object.assign(el.style, kept);
        return height;
    }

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

    /** Floating every edge; docked only those facing outward; maximized none */
    function showResizeHandles() {
        resizeHandles.forEach((h) => {
            const e = h.dataset.edge;
            let show = dockState === 'floating';
            if (dockState === 'docked-left' && e.includes('e') && !e.includes('w')) show = true;
            if (dockState === 'docked-right' && e.includes('w') && !e.includes('e')) show = true;
            if (dockState === 'docked-top' && e.includes('s') && !e.includes('n')) show = true;
            if (dockState === 'docked-bottom' && e.includes('n') && !e.includes('s')) show = true;
            h.style.display = show && !isMaximized() ? '' : 'none';
        });
    }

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
            // Its own height limits back
            el.style.minHeight = floatMinHeight;
            el.style.maxHeight = floatMaxHeight;
        } else {
            el.style.borderRadius = '0';
            el.style.boxShadow = 'none';
            el.style.maxHeight = 'none';
            el.style.minHeight = '0';
            // Docked: no centring shift (a floating left: 50%'s), as a drag drops it; other transforms kept
            if (/translate[XY]?\(-50%/.test(el.style.transform)) el.style.transform = 'none';
        }
        // Hide resize handles that don't face outward
        showResizeHandles();

        if (origOnDockStateChanged) origOnDockStateChanged(state);
    };

    /** Back to its plain self: not maximized, not minimized, no remembered size */
    function clearWindowState() {
        setMaximized(false);
        setMinimized(false);
        floatingRect = null;
    }

    // Store reference for external access
    panel._dockMixin = {
        toggleMinimize,
        toggleMaximize,
        bringForward,
        applySavedMinimized,
        clearWindowState,
        refreshTitleBar,
        dockedHeight,
        get minimized() {
            return minimized;
        },
        get maximized() {
            return isMaximized();
        },
        get dockState() {
            return dockState;
        },
    };
}

export default applyDockableBehavior;
