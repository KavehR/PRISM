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
        this._throttleTimer = null;
        this._lastClientX = 0;
        this._lastClientY = 0;

        this._onMouseMove = this._handleMouseMove.bind(this);
        this._onMouseLeave = this._handleMouseLeave.bind(this);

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
    }

    /** 200ms refresh interval for providers that need live updates (e.g. S-111 during animation). */
    _initRefreshInterval() {
        setInterval(() => {
            if (!this._activeProvider?.onRefresh) return;
            if (this._tooltip.el.style.display === 'none') return;
            const html = this._activeProvider.onRefresh();
            if (html) {
                this._tooltip.show(html, this._lastClientX, this._lastClientY);
            }
        }, 200);
    }

    _handleMouseMove(e) {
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

        // Convert mouse to NDC
        const rect = this._app.renderer.domElement.getBoundingClientRect();
        this._mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        this._mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        this._raycaster.setFromCamera(this._mouse, this._app.camera);

        const camDist = this._app.camera.position.length();

        // Try each provider in priority order — first hit wins
        for (const provider of this._providers) {
            if (!provider.isActive()) continue;

            let html = null;

            // Screen-space picking path — provider projects its own
            // points and finds the nearest to the mouse. Bypasses the
            // raycaster entirely, avoiding non-uniform-scale issues.
            if (provider.onScreenPick) {
                html = provider.onScreenPick(e, this._app.camera, rect);
            }

            // Standard raycaster path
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

        // Nothing hit — hide
        this._hideTooltip();
    }

    _handleMouseLeave() {
        this._hideTooltip();
    }

    _hideTooltip() {
        if (this._activeProvider) {
            this._activeProvider.onMiss();
            this._activeProvider = null;
        }
        this._tooltip.hide();
    }
}
