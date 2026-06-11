/**
 * TooltipDispatcher.js — Unified hover tooltip system with click-to-pin.
 *
 * Hover: single tooltip follows the mouse across all providers.
 * Click: pins a tooltip at the hit point (multiple pins allowed).
 *        Pinned tooltips have pointer-events (text select, link click),
 *        a close button, and a red CSS2D selection ring parented to the
 *        hit mesh so it tracks exaggeration / projection changes.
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
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { TooltipManager } from './TooltipManager.js';
import { createLogger } from '../utils/Logger.js';

const log = createLogger('TooltipDispatcher');

let _nextPinZ = 10001; // z-index counter for bring-to-front

export class TooltipDispatcher {
    constructor(app, tooltipElementId) {
        this._app = app;
        this._tooltip = new TooltipManager(tooltipElementId);
        this._raycaster = new THREE.Raycaster();
        this._mouse = new THREE.Vector2();
        this._providers = [];
        this._activeProvider = null;

        /** @type {Array<{id:number, provider:Object, el:HTMLElement, ring:CSS2DObject, mesh:THREE.Object3D, vertexIdx:number}>} */
        this._pins = [];
        this._nextPinId = 1;

        this._throttleTimer = null;
        this._lastClientX = 0;
        this._lastClientY = 0;

        this._onMouseMove = this._handleMouseMove.bind(this);
        this._onMouseLeave = this._handleMouseLeave.bind(this);
        this._onClick = this._handleClick.bind(this);

        this._initListeners();
        this._initRefreshInterval();
        this._startPositionLoop();
    }

    register(provider) {
        this._providers.push(provider);
        this._providers.sort((a, b) => a.priority - b.priority);
        log.info(`Provider registered: ${provider.id} (priority ${provider.priority})`);
    }

    unregister(id) {
        this._providers = this._providers.filter((p) => p.id !== id);
        if (this._activeProvider?.id === id) this._hideHoverTooltip();
        // Remove any pins from this provider
        for (let i = this._pins.length - 1; i >= 0; i--) {
            if (this._pins[i].provider.id === id) this._removePin(i);
        }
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
    }

    _initRefreshInterval() {
        setInterval(() => {
            if (this._pins.length > 0) return;
            if (!this._activeProvider?.onRefresh) return;
            if (this._tooltip.el.style.display === 'none') return;
            const html = this._activeProvider.onRefresh();
            if (html) this._tooltip.show(html, this._lastClientX, this._lastClientY);
        }, 200);
    }

    // ── Hover ────────────────────────────────────────────────────────

    _handleMouseMove(e) {
        if (this._pins.length > 0) return; // hover suppressed while anything is pinned
        if (this._throttleTimer) return;
        this._throttleTimer = setTimeout(() => {
            this._throttleTimer = null;
        }, 50);

        const ctrlState = this._app.controls?._state;
        if (ctrlState !== undefined && ctrlState !== -1) {
            this._hideHoverTooltip();
            return;
        }
        const _ls = this._app.lassoTool?.state;
        if (_ls === 'drawing' || _ls === 'draggingVertex' || _ls === 'draggingSegment') {
            this._hideHoverTooltip();
            return;
        }

        this._lastClientX = e.clientX;
        this._lastClientY = e.clientY;
        this._doHoverRaycast(e);
    }

    _handleMouseLeave() {
        if (this._pins.length > 0) return;
        this._hideHoverTooltip();
    }

    _doHoverRaycast(e) {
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

        const { provider, html, intersection } = this._raycastProviders(e);

        if (!provider || !html) {
            // Clicked empty space — clear all pins
            if (this._pins.length > 0) this._clearAllPins();
            return;
        }

        // Check if this exact vertex is already pinned → toggle off
        const vertexIdx = intersection?.index ?? -1;
        const meshId = intersection?.object?.id ?? -1;
        const existing = this._pins.findIndex(
            (p) => p.provider.id === provider.id && p.meshId === meshId && p.vertexIdx === vertexIdx
        );
        if (existing !== -1) {
            this._removePin(existing);
            return;
        }

        // Add a new pin
        this._addPin(provider, html, intersection, e.clientX, e.clientY);
    }

    _addPin(provider, html, intersection, cx, cy) {
        const pinId = this._nextPinId++;

        // Create tooltip DOM element
        const el = document.createElement('div');
        el.className = 'prism-pinned-tooltip';
        Object.assign(el.style, {
            position: 'fixed',
            zIndex: String(_nextPinZ++),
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
            const idx = this._pins.findIndex((p) => p.id === pinId);
            if (idx !== -1) this._removePin(idx);
        });

        const content = document.createElement('div');
        content.style.paddingRight = '18px';
        content.innerHTML = html;
        el.appendChild(closeBtn);
        el.appendChild(content);

        // Bring-to-front on mousedown
        el.addEventListener('mousedown', () => {
            el.style.zIndex = String(_nextPinZ++);
        });

        document.body.appendChild(el);

        // Position near click
        this._positionTooltipEl(el, cx, cy);

        // Hide the hover tooltip
        this._hideHoverTooltip();

        // Selection ring — parent to hit mesh for automatic transform tracking
        let ring = null;
        const mesh = intersection?.object;
        const vertexIdx = intersection?.index ?? -1;
        const meshId = mesh?.id ?? -1;
        if (mesh && vertexIdx >= 0) {
            const posAttr = mesh.geometry?.attributes?.position;
            if (posAttr) {
                const ringDiv = document.createElement('div');
                Object.assign(ringDiv.style, {
                    width: '28px',
                    height: '28px',
                    border: '2px solid #ff3333',
                    borderRadius: '50%',
                    pointerEvents: 'none',
                    boxShadow: '0 0 6px rgba(255,50,50,0.6)',
                    transform: 'translate(-50%, -50%)',
                });
                ring = new CSS2DObject(ringDiv);
                ring.position.set(posAttr.getX(vertexIdx), posAttr.getY(vertexIdx), posAttr.getZ(vertexIdx));
                mesh.add(ring);
            }
        }

        this._pins.push({ id: pinId, provider, el, ring, mesh, meshId, vertexIdx });
    }

    _removePin(idx) {
        const pin = this._pins[idx];
        if (!pin) return;
        // Remove ring from mesh
        if (pin.ring) {
            pin.mesh?.remove(pin.ring);
            pin.ring.element?.remove();
        }
        // Remove tooltip DOM
        pin.el.remove();
        this._pins.splice(idx, 1);
    }

    _clearAllPins() {
        while (this._pins.length > 0) this._removePin(this._pins.length - 1);
    }

    // ── Pinned tooltip position tracking ─────────────────────────────

    _startPositionLoop() {
        const _v = new THREE.Vector3();
        const update = () => {
            requestAnimationFrame(update);
            if (this._pins.length === 0) return;
            const camera = this._app.camera;
            const renderer = this._app.renderer;
            if (!camera || !renderer) return;
            const w = renderer.domElement.clientWidth;
            const h = renderer.domElement.clientHeight;
            const rect = renderer.domElement.getBoundingClientRect();

            for (const pin of this._pins) {
                if (!pin.ring) continue;
                // Project ring world position to screen
                pin.ring.getWorldPosition(_v);
                _v.project(camera);
                const cx = rect.left + ((_v.x + 1) / 2) * w;
                const cy = rect.top + ((1 - _v.y) / 2) * h;
                this._positionTooltipEl(pin.el, cx, cy);
            }
        };
        requestAnimationFrame(update);
    }

    _positionTooltipEl(el, cx, cy) {
        const offset = 20;
        let x = cx + offset;
        let y = cy - el.offsetHeight / 2;
        if (x + el.offsetWidth > window.innerWidth) x = cx - el.offsetWidth - offset;
        if (y + el.offsetHeight > window.innerHeight) y = window.innerHeight - el.offsetHeight - 4;
        if (y < 4) y = 4;
        el.style.left = x + 'px';
        el.style.top = y + 'px';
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
            let intersection = null;

            if (provider.onScreenPick) {
                html = provider.onScreenPick(e, this._app.camera, rect);
            }

            if (!html) {
                const targets = provider.getTargets(this._raycaster, camDist);
                if (targets.length > 0) {
                    const intersects = this._raycaster.intersectObjects(targets, false);
                    if (intersects.length > 0) {
                        intersection = intersects[0];
                        html = provider.onHit(intersects[0], e);
                    }
                }
            }

            if (html) return { provider, html, intersection };
        }
        return { provider: null, html: null, intersection: null };
    }
}
