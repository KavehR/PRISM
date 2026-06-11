/**
 * TooltipDispatcher.js — Unified hover tooltip system.
 *
 * Consolidates the per-dataset mousemove / raycaster / throttle pattern into
 * a single entry point.  Dataset-specific code registers a "provider" that
 * knows which Three.js objects to hit-test and how to format the result.
 *
 * Provider contract:
 *   {
 *     id:            string,         // e.g. 'tracking', 's111'
 *     priority:      number,         // lower = tested first
 *     isActive:      () => boolean,  // skip when dataset is hidden / unloaded
 *     getTargets:    (raycaster, camDist) => Object3D[],
 *                      // Configure raycaster thresholds and return hit targets.
 *                      // Provider sets params.Points.threshold or params.Line.threshold
 *                      // as needed (supports dual-mode like tracking arrows vs points).
 *     onHit:         (hit, event) => string | null,  // return HTML or null
 *     onMiss:        () => void,     // clean up provider-local state
 *     onRefresh?:    () => string | null  // 200ms live-refresh (optional)
 *   }
 *
 * @license MIT
 */

import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { TooltipManager } from './TooltipManager.js';
import { createLogger } from '../utils/Logger.js';

const log = createLogger('TooltipDispatcher');

export class TooltipDispatcher {
    /**
     * @param {Object} app - The APP global object
     * @param {string} tooltipElementId - DOM id of the shared tooltip div
     */
    constructor(app, tooltipElementId) {
        this._app = app;
        this._tooltip = new TooltipManager(tooltipElementId);
        this._raycaster = new THREE.Raycaster();
        this._mouse = new THREE.Vector2();
        this._providers = []; // sorted by priority
        this._activeProvider = null; // provider currently showing a tooltip

        // Pinned (click-locked) tooltip state
        this._pinned = false;
        this._pinnedProvider = null;
        this._pinnedPoint = null; // THREE.Vector3
        this._selectionRing = null; // CSS2DObject

        this._throttleTimer = null;
        this._lastClientX = 0;
        this._lastClientY = 0;

        this._onMouseMove = this._handleMouseMove.bind(this);
        this._onMouseLeave = this._handleMouseLeave.bind(this);
        this._onClick = this._handleClick.bind(this);

        this._initListeners();
        this._initRefreshInterval();
    }

    /**
     * Register a tooltip provider.
     * @param {Object} provider — see contract above
     */
    register(provider) {
        this._providers.push(provider);
        this._providers.sort((a, b) => a.priority - b.priority);
        log.info(`Provider registered: ${provider.id} (priority ${provider.priority})`);
    }

    /**
     * Unregister a provider by id.
     */
    unregister(id) {
        this._providers = this._providers.filter((p) => p.id !== id);
        if (this._activeProvider?.id === id) {
            this._hideTooltip();
        }
        if (this._pinnedProvider?.id === id) {
            this._unpin();
        }
    }

    // ── Private ──

    _initListeners() {
        const canvas = this._app.renderer?.domElement;
        if (!canvas) {
            log.warn('No renderer canvas — tooltip listeners deferred');
            return;
        }
        canvas.addEventListener('mousemove', this._onMouseMove);
        canvas.addEventListener('mouseleave', this._onMouseLeave);
        canvas.addEventListener('click', this._onClick);
    }

    /** 200ms refresh interval for providers that need live updates (e.g. S-111 during animation). */
    _initRefreshInterval() {
        setInterval(() => {
            if (this._pinned) return; // don't auto-refresh pinned tooltips
            if (!this._activeProvider?.onRefresh) return;
            if (this._tooltip.el.style.display === 'none') return;
            const html = this._activeProvider.onRefresh();
            if (html) {
                this._tooltip.show(html, this._lastClientX, this._lastClientY);
            }
        }, 200);
    }

    _handleMouseMove(e) {
        // Don't update hover tooltip while one is pinned
        if (this._pinned) return;

        if (this._throttleTimer) return;
        this._throttleTimer = setTimeout(() => {
            this._throttleTimer = null;
        }, 50);

        // Skip during camera pan/rotate/dolly or lasso drawing
        const ctrlState = this._app.controls?._state;
        if (ctrlState !== undefined && ctrlState !== -1) {
            this._hideTooltip();
            return;
        }
        const _ls = this._app.lassoTool?.state;
        if (_ls === 'drawing' || _ls === 'draggingVertex' || _ls === 'draggingSegment') {
            this._hideTooltip();
            return;
        }

        this._lastClientX = e.clientX;
        this._lastClientY = e.clientY;

        this._doRaycast(e);
    }

    _handleClick(e) {
        // Skip during camera interaction
        const ctrlState = this._app.controls?._state;
        if (ctrlState !== undefined && ctrlState !== -1) return;

        const rect = this._app.renderer.domElement.getBoundingClientRect();
        this._mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        this._mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        this._raycaster.setFromCamera(this._mouse, this._app.camera);
        const camDist = this._app.camera.position.length();

        // Find what was clicked
        let hitProvider = null;
        let hitHtml = null;
        let hitPoint = null;

        for (const provider of this._providers) {
            if (!provider.isActive()) continue;

            let html = null;
            let point = null;

            if (provider.onScreenPick) {
                html = provider.onScreenPick(e, this._app.camera, rect);
            }

            if (!html) {
                const targets = provider.getTargets(this._raycaster, camDist);
                if (targets.length > 0) {
                    const intersects = this._raycaster.intersectObjects(targets, false);
                    if (intersects.length > 0) {
                        point = intersects[0].point;
                        html = provider.onHit(intersects[0], e);
                    }
                }
            }

            if (html) {
                hitProvider = provider;
                hitHtml = html;
                hitPoint = point;
                break;
            }
        }

        if (!hitProvider) {
            // Clicked empty space — unpin
            if (this._pinned) this._unpin();
            return;
        }

        // Toggle: clicking the same pinned point unpins
        if (this._pinned && this._pinnedProvider?.id === hitProvider.id && this._pinnedPoint && hitPoint) {
            const dist = this._pinnedPoint.distanceTo(hitPoint);
            if (dist < 0.01) {
                this._unpin();
                return;
            }
        }

        // Pin the tooltip
        this._pin(hitProvider, hitHtml, hitPoint, e.clientX, e.clientY);
    }

    _pin(provider, html, worldPoint, cx, cy) {
        // Clear any previous pin
        this._removeSelectionRing();

        this._pinned = true;
        this._pinnedProvider = provider;
        this._pinnedPoint = worldPoint ? worldPoint.clone() : null;
        this._activeProvider = provider;

        // Show tooltip with close button, pointer-events enabled
        const closeBtn =
            '<div style="position:absolute;top:4px;right:6px;cursor:pointer;color:#888;font-size:14px;line-height:1;' +
            'padding:2px 4px;" class="prism-tooltip-close">&times;</div>';
        const wrapped = `<div style="position:relative;padding-right:20px;">${closeBtn}${html}</div>`;

        this._tooltip.show(wrapped, cx, cy);
        this._tooltip.el.style.pointerEvents = 'auto';

        // Wire close button
        const closeEl = this._tooltip.el.querySelector('.prism-tooltip-close');
        if (closeEl) {
            closeEl.addEventListener('click', (ev) => {
                ev.stopPropagation();
                this._unpin();
            });
        }

        // Add selection ring at hit point
        if (worldPoint) {
            this._addSelectionRing(worldPoint);
        }
    }

    _unpin() {
        this._pinned = false;
        this._pinnedProvider = null;
        this._pinnedPoint = null;
        this._tooltip.el.style.pointerEvents = 'none';
        this._hideTooltip();
        this._removeSelectionRing();
    }

    _addSelectionRing(worldPos) {
        this._removeSelectionRing();
        const div = document.createElement('div');
        Object.assign(div.style, {
            width: '28px',
            height: '28px',
            border: '2px solid #ff3333',
            borderRadius: '50%',
            pointerEvents: 'none',
            boxShadow: '0 0 6px rgba(255,50,50,0.6)',
            transform: 'translate(-50%, -50%)',
        });
        const ring = new CSS2DObject(div);
        ring.position.copy(worldPos);
        this._selectionRing = ring;
        this._app.scene?.add(ring);
    }

    _removeSelectionRing() {
        if (this._selectionRing) {
            this._app.scene?.remove(this._selectionRing);
            this._selectionRing.element?.remove();
            this._selectionRing = null;
        }
    }

    /** Raycast all providers — used by hover path. */
    _doRaycast(e) {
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

            if (html) {
                if (this._activeProvider && this._activeProvider.id !== provider.id) {
                    this._activeProvider.onMiss();
                }
                this._activeProvider = provider;
                this._tooltip.show(html, e.clientX, e.clientY);
                return;
            }
        }

        this._hideTooltip();
    }

    _handleMouseLeave() {
        if (this._pinned) return; // don't hide pinned tooltip on mouse leave
        this._hideTooltip();
    }

    _hideTooltip() {
        if (this._pinned) return; // guard: never hide while pinned
        if (this._activeProvider) {
            this._activeProvider.onMiss();
            this._activeProvider = null;
        }
        this._tooltip.hide();
    }
}
