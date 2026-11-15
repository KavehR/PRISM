/**
 * TooltipDispatcher.js — Unified hover tooltip system with click-to-pin.
 *
 * Hover: single tooltip follows the mouse across all providers.
 * Click: pins the tooltip open so text is selectable and links clickable.
 *        Close button or click another dot to replace. Click empty to dismiss.
 *
 * Sources: the layers whose type declares hover (app.layers, LayerContract)
 * and providers registered here (spin-off pages). Provider contract:
 *   {
 *     id:            string,
 *     priority:      number,         // lower = tested first
 *     isActive:      () => boolean,
 *     getTargets:    (raycaster, camDist) => Object3D[],
 *     onHit:         (hit, event) => string | null,
 *     onMiss:        () => void,
 *     onScreenPick?: (event, camera, rect) => string | {html, distance} | null,
 *     onRefresh?:    () => string | null,
 *     onShown?:      () => void,         // its last answer is the one shown
 *     onClicked?:    () => void          // its last answer was clicked (pinned)
 *   }
 * Sources of one priority answer together: the nearest screen pick, else
 * the nearest raycast hit among all their targets.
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
        this._layerSources = new WeakMap(); // hover layer → its source
        this._activeProvider = null;

        // Pinned state — single pinned tooltip
        this._pinned = false;
        this._pinnedEl = null; // DOM element for pinned tooltip

        // Post-interaction cooldown: suppress hover tooltips for 3 s after
        // a drag interaction (rotate/pan/dolly) ends, so releasing the
        // mouse button over a tooltip target doesn't flash a tooltip.
        this._interactionCooldownUntil = 0;

        this._throttleTimer = null;
        this._skippedMove = null; // the last move inside the throttle window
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
        this._onControlsEnd = () => {
            if (this._app.controls._state >= 0) {
                // Measure pointer travel since pointerdown
                const dx = this._lastClientX - _downX;
                const dy = this._lastClientY - _downY;
                if (dx * dx + dy * dy > DRAG_THRESHOLD * DRAG_THRESHOLD) {
                    this._interactionCooldownUntil = Date.now() + 3000;
                }
            }
        };
        this.bindControls(this._app.controls);
    }

    /**
     * Follow a new orbit (an Orbit Mode change: ControlFolders setOrbitMode): its drags end the tooltip's cooldown as
     * the first one's did.
     * @param {Object} controls
     */
    bindControls(controls) {
        controls?.addEventListener('end', this._onControlsEnd);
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
        // One move per 50 ms; the last one skipped is handled when the window
        // ends, so the place where the pointer comes to rest always counts
        if (this._throttleTimer) {
            this._skippedMove = e;
            return;
        }
        this._throttleTimer = setTimeout(() => {
            this._throttleTimer = null;
            const skipped = this._skippedMove;
            this._skippedMove = null;
            if (skipped) this._handleMouseMove(skipped);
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
            provider.onShown?.();
            this._tooltip.show(html, e.clientX, e.clientY);
        } else {
            this._hideHoverTooltip();
        }
    }

    _handleMouseLeave() {
        this._skippedMove = null;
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
        provider.onClicked?.();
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

        for (const group of this._sourceGroups()) {
            const found = this._pickInGroup(group, e, rect, camDist);
            if (found) return found;
        }
        return { provider: null, html: null };
    }

    /** Registered providers and hover layers, grouped by priority, lowest first. */
    _sourceGroups() {
        const groups = new Map();
        const add = (source) => {
            if (!groups.has(source.priority)) groups.set(source.priority, []);
            groups.get(source.priority).push(source);
        };
        for (const provider of this._providers) add(provider);
        for (const [datasetId, layer, hover] of this._app.layers?.declaring?.('hover') ?? []) {
            add(this._layerSource(datasetId, layer, hover?.priority ?? 50));
        }
        return [...groups.keys()].sort((a, b) => a - b).map((p) => groups.get(p));
    }

    /** A hover layer as a source (one per layer, so the active one keeps its identity). */
    _layerSource(datasetId, layer, priority) {
        let source = this._layerSources.get(layer);
        if (!source) {
            source = {
                id: `layer:${datasetId}`,
                priority,
                isActive: () => true,
                getTargets: (raycaster, camDist) => layer.hoverTargets(raycaster, camDist),
                onHit: (hit, event) => layer.hoverInfo(hit, event),
                onMiss: () => layer.hoverEnd?.(),
                onScreenPick: layer.hoverPick ? (event, camera, rect) => layer.hoverPick(event, camera, rect) : null,
                onRefresh: layer.hoverRefresh ? () => layer.hoverRefresh() : null,
                onShown: layer.hoverShown ? () => layer.hoverShown() : null,
                onClicked: layer.hoverClicked ? () => layer.hoverClicked() : null,
            };
            this._layerSources.set(layer, source);
        }
        return source;
    }

    /** The nearest screen pick of a group, else its nearest raycast hit with an answer. */
    _pickInGroup(group, e, rect, camDist) {
        const sources = group.filter((s) => s.isActive());
        let best = null;
        for (const source of sources) {
            const pick = source.onScreenPick?.(e, this._app.camera, rect);
            if (!pick) continue;
            const { html, distance = 0 } = typeof pick === 'string' ? { html: pick } : pick;
            if (html && (!best || distance < best.distance)) best = { provider: source, html, distance };
        }
        if (best) return { provider: best.provider, html: best.html };

        const owner = new Map();
        for (const source of sources) {
            for (const target of source.getTargets(this._raycaster, camDist)) owner.set(target, source);
        }
        if (owner.size === 0) return null;
        const hit = this._raycaster.intersectObjects([...owner.keys()], false)[0];
        if (!hit) return null;
        const provider = owner.get(hit.object);
        const html = provider.onHit(hit, e);
        return html ? { provider, html } : null;
    }
}
