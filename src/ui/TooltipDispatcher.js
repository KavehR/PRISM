/**
 * TooltipDispatcher.js — Unified hover tooltip system with click-to-pin.
 *
 * Hover: single tooltip follows the mouse across all providers.
 * Click: pins the tooltip open so text is selectable and links clickable.
 *        Close button or click another dot to replace. Click empty to dismiss.
 *
 * Provider contract:
 *   {
 *     id:            string,
 *     priority:      number,         // lower = tested first
 *     isActive:      () => boolean,
 *     getTargets:    (raycaster, camDist) => Object3D[],
 *     onHit:         (hit, event) => string | null,
 *     onMiss:        () => void,
 *     onRefresh?:    () => string | null
 *   }
 *
 * @license MIT
 */

import * as THREE from 'three';
import { TooltipManager } from './TooltipManager.js';
import { createLogger } from '../utils/Logger.js';

const log = createLogger('TooltipDispatcher');

export class TooltipDispatcher {
    constructor(app, tooltipElementId) {
        this._app = app;
        this._tooltip = new TooltipManager(tooltipElementId);
        this._raycaster = new THREE.Raycaster();
        this._mouse = new THREE.Vector2();
        this._providers = [];
        this._activeProvider = null;

        // Pinned state — single pinned tooltip
        this._pinned = false;
        this._pinnedEl = null; // DOM element for pinned tooltip

        // Post-interaction cooldown: suppress hover tooltips for 3 s after
        // a drag interaction (rotate/pan/dolly) ends, so releasing the
        // mouse button over a tooltip target doesn't flash a tooltip.
        this._interactionCooldownUntil = 0;

        this._throttleTimer = null;
        this._lastClientX = 0;
        this._lastClientY = 0;

        this._onMouseMove = this._handleMouseMove.bind(this);
        this._onMouseLeave = this._handleMouseLeave.bind(this);
        this._onClick = this._handleClick.bind(this);

        this._initListeners();
        this._initRefreshInterval();
    }

    register(provider) {
        this._providers.push(provider);
        this._providers.sort((a, b) => a.priority - b.priority);
        log.info(`Provider registered: ${provider.id} (priority ${provider.priority})`);
    }

    unregister(id) {
        this._providers = this._providers.filter((p) => p.id !== id);
        if (this._activeProvider?.id === id) this._hideHoverTooltip();
        if (this._pinned) this._unpin();
    }

    // ── Private ──────────────────────────────────────────────────────

    _initListeners() {
        const canvas = this._app.renderer?.domElement;
        if (!canvas) {
            log.warn('No renderer canvas — tooltip listeners deferred');
            return;
        }
        canvas.addEventListener('mousemove', this._onMouseMove);
        canvas.addEventListener('mouseleave', this._onMouseLeave);
        canvas.addEventListener('click', this._onClick);

        // Track pointer movement to distinguish drag from click.
        // Only set cooldown after real drags, not simple clicks.
        let _downX = 0,
            _downY = 0;
        const DRAG_THRESHOLD = 4; // px — movement below this is a click
        canvas.addEventListener('pointerdown', (e) => {
            _downX = e.clientX;
            _downY = e.clientY;
        });
        this._app.controls?.addEventListener('end', () => {
            if (this._app.controls._state >= 0) {
                // Measure pointer travel since pointerdown
                const dx = this._lastClientX - _downX;
                const dy = this._lastClientY - _downY;
                if (dx * dx + dy * dy > DRAG_THRESHOLD * DRAG_THRESHOLD) {
                    this._interactionCooldownUntil = Date.now() + 3000;
                }
            }
        });
    }

    _initRefreshInterval() {
        setInterval(() => {
            if (this._pinned) return;
            if (!this._activeProvider?.onRefresh) return;
            if (this._tooltip.el.style.display === 'none') return;
            const html = this._activeProvider.onRefresh();
            if (html) this._tooltip.show(html, this._lastClientX, this._lastClientY);
        }, 200);
    }

    // ── Hover ────────────────────────────────────────────────────────

    _handleMouseMove(e) {
        if (this._pinned) return;
        if (Date.now() < this._interactionCooldownUntil) return;
        if (this._throttleTimer) return;
        this._throttleTimer = setTimeout(() => {
            this._throttleTimer = null;
        }, 50);

        const ctrlState = this._app.controls?._state;
        if (ctrlState !== undefined && ctrlState !== -1) {
            // Don't hide when the voxel data tooltip is pinned during rotation
            if (!this._tooltip.el.dataset.voxelLock) this._hideHoverTooltip();
            return;
        }
        const _ls = this._app.lassoTool?.state;
        if (_ls === 'drawing' || _ls === 'draggingVertex' || _ls === 'draggingSegment') {
            this._hideHoverTooltip();
            return;
        }

        this._lastClientX = e.clientX;
        this._lastClientY = e.clientY;

        const { provider, html } = this._raycastProviders(e);
        if (html && provider) {
            if (this._activeProvider && this._activeProvider.id !== provider.id) {
                this._activeProvider.onMiss();
            }
            this._activeProvider = provider;
            this._tooltip.show(html, e.clientX, e.clientY);
        } else {
            this._hideHoverTooltip();
        }
    }

    _handleMouseLeave() {
        if (this._pinned) return;
        this._hideHoverTooltip();
    }

    _hideHoverTooltip() {
        if (this._activeProvider) {
            this._activeProvider.onMiss();
            this._activeProvider = null;
        }
        this._tooltip.hide();
    }

    // ── Click / Pin ──────────────────────────────────────────────────

    _handleClick(e) {
        const ctrlState = this._app.controls?._state;
        if (ctrlState !== undefined && ctrlState !== -1) return;
        if (Date.now() < this._interactionCooldownUntil) return;

        const { provider, html } = this._raycastProviders(e);

        if (!provider || !html) {
            // Clicked empty space — dismiss
            if (this._pinned) this._unpin();
            return;
        }

        // Replace any existing pin, then pin the new one
        this._unpin();
        this._pin(html, e.clientX, e.clientY);
    }

    _pin(html, cx, cy) {
        this._hideHoverTooltip();
        this._pinned = true;

        const el = document.createElement('div');
        el.className = 'prism-pinned-tooltip';
        Object.assign(el.style, {
            position: 'fixed',
            zIndex: '10001',
            background: 'rgba(12, 12, 29, 0.94)',
            border: '1px solid #4fc3f7',
            borderRadius: '6px',
            padding: '10px 14px',
            color: '#e0e0e0',
            fontFamily: "'Play', monospace",
            fontSize: '12px',
            lineHeight: '1.6',
            maxWidth: '360px',
            boxShadow: '0 4px 12px rgba(0,0,0,0.5)',
            pointerEvents: 'auto',
            cursor: 'default',
            userSelect: 'text',
        });

        // Close button
        const closeBtn = document.createElement('div');
        Object.assign(closeBtn.style, {
            position: 'absolute',
            top: '4px',
            right: '6px',
            cursor: 'pointer',
            color: '#888',
            fontSize: '14px',
            lineHeight: '1',
            padding: '2px 4px',
        });
        closeBtn.textContent = '\u00d7';
        closeBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            this._unpin();
        });

        const content = document.createElement('div');
        content.style.paddingRight = '18px';
        content.innerHTML = html;

        el.appendChild(closeBtn);
        el.appendChild(content);
        document.body.appendChild(el);

        // Position near click point
        let x = cx + 15;
        let y = cy + 15;
        const w = el.offsetWidth,
            h = el.offsetHeight;
        if (x + w > window.innerWidth) x = cx - w - 15;
        if (y + h > window.innerHeight) y = cy - h - 15;
        el.style.left = x + 'px';
        el.style.top = y + 'px';

        this._pinnedEl = el;
    }

    _unpin() {
        if (this._pinnedEl) {
            this._pinnedEl.remove();
            this._pinnedEl = null;
        }
        this._pinned = false;
    }

    // ── Shared raycast helper ────────────────────────────────────────

    _raycastProviders(e) {
        const rect = this._app.renderer.domElement.getBoundingClientRect();
        this._mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        this._mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        this._raycaster.setFromCamera(this._mouse, this._app.camera);
        const camDist = this._app.camera.position.length();

        for (const provider of this._providers) {
            if (!provider.isActive()) continue;
            let html = null;

            if (provider.onScreenPick) {
                html = provider.onScreenPick(e, this._app.camera, rect);
            }

            if (!html) {
                const targets = provider.getTargets(this._raycaster, camDist);
                if (targets.length > 0) {
                    const intersects = this._raycaster.intersectObjects(targets, false);
                    if (intersects.length > 0) {
                        html = provider.onHit(intersects[0], e);
                    }
                }
            }

            if (html) return { provider, html };
        }
        return { provider: null, html: null };
    }
}
