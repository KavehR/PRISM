/**
 * GradientManager.js — Shared gradient texture creation, grapick editor wiring,
 * mode switching (volume/DEM), labels, drag/resize, and toggle.
 *
 * Used by both prism-app.html and spin-off generated HTML so that gradient
 * logic is never duplicated.
 *
 * @license MIT
 */

import * as THREE from 'three';
import { createLogger } from '../utils/Logger.js';

const log = createLogger('GradientManager');

const GRADIENT_WIDTH = 256;

const DEFAULT_VOLUME_GRADIENT =
    'linear-gradient(90deg, rgb(0,0,179) 0%, rgb(128,102,255) 14%, rgb(102,204,230) 29%, rgb(179,255,230) 43%, rgb(255,242,153) 57%, rgb(255,153,77) 71%, rgb(255,26,0) 100%)';

export class GradientManager {
    /**
     * Create the gradient editor DOM elements if they don't exist.
     * Called by AppInitializer to ensure the DOM is ready before init().
     */
    static ensureDOM() {
        if (document.getElementById('gradient-editor-container')) return;
        const container = document.createElement('div');
        container.id = 'gradient-editor-container';
        container.style.display = 'none';
        container.innerHTML = `
            <div class="ge-resize-handle ge-resize-n"></div>
            <div class="ge-resize-handle ge-resize-s"></div>
            <div class="ge-resize-handle ge-resize-w"></div>
            <div class="ge-resize-handle ge-resize-e"></div>
            <div class="ge-resize-handle ge-resize-nw"></div>
            <div class="ge-resize-handle ge-resize-ne"></div>
            <div class="ge-resize-handle ge-resize-sw"></div>
            <div class="ge-resize-handle ge-resize-se"></div>
            <div id="gradient-editor-title">Gradient Color Editor</div>
            <div id="gradient-editor"></div>`;
        document.body.appendChild(container);
    }

    /**
     * Create tracking tooltip DOM element if it doesn't exist.
     */
    static ensureTrackingTooltipDOM() {
        if (document.getElementById('tracking-tooltip')) return;
        const tooltip = document.createElement('div');
        tooltip.id = 'tracking-tooltip';
        tooltip.style.cssText =
            'display:none; position:fixed; pointer-events:none; z-index:10000; ' +
            'background:rgba(12,12,29,0.94); border:1px solid #4fc3f7; ' +
            'border-radius:6px; padding:10px 14px; color:#e0e0e0; ' +
            "font-family:'Play',monospace; font-size:12px; line-height:1.6; " +
            'max-width:340px; white-space:nowrap; box-shadow:0 4px 12px rgba(0,0,0,0.5);';
        document.body.appendChild(tooltip);
    }

    /**
     * @param {Object} APP - Global APP state
     */
    constructor(APP) {
        this.APP = APP;
        this.grapick = null;

        APP.activeGradientMode = 'volume';
        APP.activeDEMRenderer = null;
        APP.defaultVolumeGradient = null;
    }

    // ====================================================================
    // GRADIENT TEXTURE CREATION (linear RGB interpolation via THREE.Color)
    // ====================================================================

    /**
     * Create or update a DataTexture from current grapick handlers.
     * Uses THREE.Color.lerpColors for linear RGB — matches prism-app exactly.
     * @returns {THREE.DataTexture}
     */
    createGradientTexture() {
        const APP = this.APP;
        if (!this.grapick) return APP.gradientTexture;

        const handlers = this.grapick.getHandlers();
        if (!handlers || handlers.length === 0) return APP.gradientTexture;

        const sorted = handlers.slice().sort((a, b) => a.getPosition() - b.getPosition());
        const data = new Uint8Array(GRADIENT_WIDTH * 4);

        for (let i = 0; i < GRADIENT_WIDTH; i++) {
            const pos = (i / (GRADIENT_WIDTH - 1)) * 100;
            let color;

            if (pos <= sorted[0].getPosition()) {
                color = sorted[0].getColor();
            } else if (pos >= sorted[sorted.length - 1].getPosition()) {
                color = sorted[sorted.length - 1].getColor();
            } else {
                for (let j = 0; j < sorted.length - 1; j++) {
                    const p1 = sorted[j].getPosition();
                    const p2 = sorted[j + 1].getPosition();
                    if (pos >= p1 && pos <= p2) {
                        const t = (pos - p1) / (p2 - p1);
                        const c1 = new THREE.Color(sorted[j].getColor());
                        const c2 = new THREE.Color(sorted[j + 1].getColor());
                        color = '#' + new THREE.Color().lerpColors(c1, c2, t).getHexString();
                        break;
                    }
                }
            }

            const c = new THREE.Color(color);
            data[i * 4] = Math.floor(c.r * 255);
            data[i * 4 + 1] = Math.floor(c.g * 255);
            data[i * 4 + 2] = Math.floor(c.b * 255);
            data[i * 4 + 3] = 255;
        }

        if (!APP.gradientTexture) {
            APP.gradientTexture = new THREE.DataTexture(data, GRADIENT_WIDTH, 1, THREE.RGBAFormat);
            APP.gradientTexture.minFilter = THREE.LinearFilter;
            APP.gradientTexture.magFilter = THREE.LinearFilter;
            APP.gradientTexture.wrapS = THREE.ClampToEdgeWrapping;
            APP.gradientTexture.wrapT = THREE.ClampToEdgeWrapping;
            log.info('Created new gradient texture');
        } else {
            const existing = APP.gradientTexture.image.data;
            for (let i = 0; i < data.length; i++) existing[i] = data[i];
        }

        APP.gradientTexture.needsUpdate = true;
        return APP.gradientTexture;
    }

    // ====================================================================
    // LABELS (double-click to edit stop position)
    // ====================================================================

    /**
     * Compute translateX shift for a label at the given position (0-100).
     * Centered (50%) when far from edges, shifts to 0% or 100% near edges
     * so the label stays fully visible inside the overflow-hidden container.
     * @param {number} position - Handler position 0-100
     * @returns {number} translateX percentage (0=left-aligned, 50=centered, 100=right-aligned)
     */
    _edgeShift(position) {
        const edgeZone = 8; // percentage from edge where shifting begins
        if (position <= edgeZone) return (position / edgeZone) * 50;
        if (position >= 100 - edgeZone) return 50 + ((position - (100 - edgeZone)) / edgeZone) * 50;
        return 50; // centered
    }

    /**
     * Make a label editable on click.
     * Shows an inline input with the displayed value; on commit, converts
     * the edited value back to a grapick position (0-100) and moves the handler.
     * @param {HTMLElement} label - The .temp-label div
     * @param {Object} handler - The grapick handler
     * @param {string} displayText - Current display text (e.g. "56K", "-200m", "50%")
     * @param {Function} valueToPosition - Converts edited number → position 0-100
     * @private
     */
    _makeEditableLabel(label, handler, displayText, valueToPosition) {
        label.style.cursor = 'pointer';
        label.title = 'Click to edit position';
        label.addEventListener('click', (e) => {
            e.stopPropagation();
            if (label.querySelector('input')) return; // already editing
            const currentText = label.textContent;
            const numericValue = parseFloat(currentText);

            const input = document.createElement('input');
            input.type = 'text';
            input.value = isNaN(numericValue) ? '' : numericValue;
            input.style.cssText =
                'width: 50px; font-size: 9px; background: rgba(20,20,35,0.95); color: #4fc3f7; ' +
                'border: 1px solid #4fc3f7; border-radius: 3px; text-align: center; padding: 1px 2px; ' +
                'outline: none; position: relative; z-index: 10;';

            let committed = false;
            const commit = () => {
                if (committed) return;
                committed = true;
                const val = parseFloat(input.value);
                if (!isNaN(val)) {
                    const newPos = Math.max(0.001, Math.min(99.999, valueToPosition(val)));
                    handler.setPosition(newPos);
                }
            };

            input.addEventListener('keydown', (ev) => {
                if (ev.key === 'Enter') {
                    ev.preventDefault();
                    commit();
                }
                if (ev.key === 'Escape') {
                    ev.preventDefault();
                    committed = true;
                    label.textContent = currentText;
                }
                ev.stopPropagation();
            });
            input.addEventListener('blur', commit);

            label.textContent = '';
            label.appendChild(input);
            input.focus();
            input.select();
        });
    }

    updateTemperatureLabels() {
        document.querySelectorAll('.temp-label').forEach((el) => el.remove());
        if (!this.grapick) return;

        const handlers = this.grapick.getHandlers();
        const titleEl = document.getElementById('gradient-editor-title');
        if (!titleEl) return;

        const APP = this.APP;
        const FULL_MIN_K = -400;
        const FULL_MAX_K = 400;
        const FULL_RANGE_K = FULL_MAX_K - FULL_MIN_K;

        let displayMinK, displayMaxK;
        if (APP.thresholdToMaterial) {
            displayMinK = FULL_MIN_K + (APP.rangeMin ?? 0) * FULL_RANGE_K;
            displayMaxK = FULL_MIN_K + (APP.rangeMax ?? 1) * FULL_RANGE_K;
        } else {
            displayMinK = FULL_MIN_K;
            displayMaxK = FULL_MAX_K;
        }

        const titleText = document.getElementById('gradient-editor-title-text') || titleEl;
        titleText.textContent = `Temperature Anomaly Color Gradient (${displayMinK.toFixed(0)}K to ${displayMaxK.toFixed(0)}K)`;

        const wrapper = document.querySelector('.grp-wrapper');
        if (!wrapper) return;

        handlers.forEach((handler) => {
            const position = handler.getPosition();
            const rangeK = displayMaxK - displayMinK;
            const tempK = displayMinK + (position / 100) * rangeK;

            const label = document.createElement('div');
            label.className = 'temp-label';
            label.textContent = `${tempK.toFixed(0)}K`;
            label.style.left = position + '%';
            label.style.transform = `translateX(-${this._edgeShift(position)}%)`;
            wrapper.appendChild(label);

            this._makeEditableLabel(label, handler, label.textContent, (kelvin) => {
                return ((kelvin - displayMinK) / rangeK) * 100;
            });
        });
    }

    updateElevationLabels(demRenderer) {
        document.querySelectorAll('.temp-label').forEach((el) => el.remove());
        if (!demRenderer || !this.grapick) return;

        const handlers = this.grapick.getHandlers();
        const titleEl = document.getElementById('gradient-editor-title');
        if (!titleEl) return;

        const mean = demRenderer.settings?.mean || 0;
        const stdDev = demRenderer.settings?.stdDev || 1;
        const stdDevMult = demRenderer.settings?.stdDevMult || 3.0;
        const minZ = mean - stdDevMult * stdDev;
        const maxZ = mean + stdDevMult * stdDev;
        const rangeZ = maxZ - minZ;

        const titleText = document.getElementById('gradient-editor-title-text') || titleEl;
        titleText.textContent = `Elevation Color Gradient (${minZ.toFixed(0)}m to ${maxZ.toFixed(0)}m)`;

        const wrapper = document.querySelector('.grp-wrapper');
        if (!wrapper) return;

        handlers.forEach((handler) => {
            const position = handler.getPosition();
            const elevation = minZ + (position / 100) * rangeZ;

            const label = document.createElement('div');
            label.className = 'temp-label';
            label.textContent = `${elevation.toFixed(0)}m`;
            label.style.left = position + '%';
            label.style.transform = `translateX(-${this._edgeShift(position)}%)`;
            wrapper.appendChild(label);

            this._makeEditableLabel(label, handler, label.textContent, (elev) => {
                return ((elev - minZ) / rangeZ) * 100;
            });
        });
    }

    // ====================================================================
    // MODE SWITCHING
    // ====================================================================

    loadGradientForDEM(demRenderer) {
        if (!demRenderer || !this.grapick) return;

        this.APP.activeGradientMode = 'dem';
        this.APP.activeDEMRenderer = demRenderer;

        const stops = demRenderer.gradientStops;
        if (stops && stops.length > 0) {
            const cssStops = stops
                .map((s) => {
                    const hex = s.color;
                    const r = parseInt(hex.slice(1, 3), 16);
                    const g = parseInt(hex.slice(3, 5), 16);
                    const b = parseInt(hex.slice(5, 7), 16);
                    return `rgb(${r},${g},${b}) ${(s.position * 100).toFixed(1)}%`;
                })
                .join(', ');
            this.grapick.setValue(`linear-gradient(90deg, ${cssStops})`);
        }

        this.updateElevationLabels(demRenderer);
    }

    restoreVolumeGradient() {
        if (!this.grapick || !this.APP.defaultVolumeGradient) return;

        this.APP.activeGradientMode = 'volume';
        this.APP.activeDEMRenderer = null;

        this.grapick.setValue(this.APP.defaultVolumeGradient);
        this.updateTemperatureLabels();
    }

    // ====================================================================
    // UPDATE HANDLER (called on grapick change events)
    // ====================================================================

    updateGradient() {
        const APP = this.APP;

        if (APP.activeGradientMode === 'dem' && APP.activeDEMRenderer) {
            this.updateElevationLabels(APP.activeDEMRenderer);

            const handlers = this.grapick.getHandlers();
            const stops = handlers.map((h) => ({
                position: h.getPosition() / 100,
                color: '#' + new THREE.Color(h.getColor()).getHexString(),
            }));
            APP.activeDEMRenderer.setGradientStops(stops);
            return;
        }

        // Volume mode
        this.updateTemperatureLabels();
        const updatedTexture = this.createGradientTexture();

        if (APP.volumeRenderer) {
            if (APP.volumeRenderer.materialPlanar) {
                APP.volumeRenderer.materialPlanar.uniforms.gradientMap.value = updatedTexture;
            }
            if (APP.volumeRenderer.materialSpherical) {
                APP.volumeRenderer.materialSpherical.uniforms.gradientMap.value = updatedTexture;
            }
        }
    }

    // ====================================================================
    // EDITOR INITIALIZATION
    // ====================================================================

    /**
     * Initialize grapick editor, gradient texture, labels, toggle, and drag/resize.
     * @param {string} [initialStops] - CSS gradient string to initialize with
     */
    init(initialStops) {
        const APP = this.APP;
        const container = document.getElementById('gradient-editor-container');
        if (!container || typeof Grapick === 'undefined') return;

        this.grapick = new Grapick({
            el: '#gradient-editor',
            onValuePos: (val) => val, // Full float precision (default parseInt truncates to integers)
        });
        APP.grapick = this.grapick;

        const stops = initialStops || DEFAULT_VOLUME_GRADIENT;
        this.grapick.setValue(stops);

        APP.gradientTexture = this.createGradientTexture();
        APP.defaultVolumeGradient = this.grapick.getValue();

        // Bind events
        const onUpdate = () => this.updateGradient();
        this.grapick.on('change', onUpdate);
        this.grapick.on('handler:add', onUpdate);
        this.grapick.on('handler:remove', onUpdate);
        this.grapick.on('handler:drag:end', onUpdate);

        this.updateTemperatureLabels();

        // Zoom state
        this._zoom = 1;
        this._panOffset = 0; // 0-100 center position
        this._initZoomControls(container);

        // Visibility toggle
        container.style.display = 'none';
        APP._gradientEditorVisible = false;

        // Expose toggle functions for ControlBridges
        APP.loadGradientForDEM = (dem) => {
            container.style.display = 'flex';
            APP._gradientEditorVisible = true;
            this.loadGradientForDEM(dem);
        };
        APP.restoreVolumeGradient = () => {
            container.style.display = APP._gradientEditorVisible ? 'none' : 'flex';
            APP._gradientEditorVisible = !APP._gradientEditorVisible;
            if (APP._gradientEditorVisible) this.restoreVolumeGradient();
        };
        APP.updateTemperatureLabels = () => this.updateTemperatureLabels();

        // Drag/resize
        this._initDrag(container);

        log.info('GradientManager initialized');
    }

    // ====================================================================
    // ZOOM CONTROLS
    // ====================================================================

    _initZoomControls(container) {
        const titleEl = document.getElementById('gradient-editor-title');
        if (!titleEl) return;

        // Wrap existing title text in a span so zoom buttons survive textContent updates
        const titleTextSpan = document.createElement('span');
        titleTextSpan.id = 'gradient-editor-title-text';
        titleTextSpan.textContent = titleEl.textContent;
        titleEl.textContent = '';
        titleEl.appendChild(titleTextSpan);

        const btnStyle =
            'background: none; border: 1px solid #4fc3f7; color: #4fc3f7; ' +
            'border-radius: 3px; cursor: pointer; font-size: 12px; padding: 0 5px; ' +
            'margin-left: 4px; line-height: 16px; font-family: monospace;';

        const controls = document.createElement('span');
        controls.style.cssText = 'float: right; user-select: none;';

        const btnZoomIn = document.createElement('button');
        btnZoomIn.textContent = '+';
        btnZoomIn.title = 'Zoom in';
        btnZoomIn.style.cssText = btnStyle;
        btnZoomIn.addEventListener('click', (e) => {
            e.stopPropagation();
            this._setZoom(this._zoom * 1.5);
        });

        const btnZoomOut = document.createElement('button');
        btnZoomOut.textContent = '\u2212'; // minus sign
        btnZoomOut.title = 'Zoom out';
        btnZoomOut.style.cssText = btnStyle;
        btnZoomOut.addEventListener('click', (e) => {
            e.stopPropagation();
            this._setZoom(this._zoom / 1.5);
        });

        const btnReset = document.createElement('button');
        btnReset.textContent = '\u21BA'; // reset arrow
        btnReset.title = 'Reset zoom';
        btnReset.style.cssText = btnStyle;
        btnReset.addEventListener('click', (e) => {
            e.stopPropagation();
            this._setZoom(1);
        });

        controls.appendChild(btnZoomOut);
        controls.appendChild(btnReset);
        controls.appendChild(btnZoomIn);
        titleEl.appendChild(controls);

        // Mouse wheel zoom — only when hovering over the gradient ramp
        const editorEl = document.getElementById('gradient-editor');
        if (editorEl) {
            let hoveringRamp = false;
            editorEl.addEventListener('mouseenter', () => {
                hoveringRamp = true;
            });
            editorEl.addEventListener('mouseleave', () => {
                hoveringRamp = false;
            });
            editorEl.addEventListener(
                'wheel',
                (e) => {
                    if (!hoveringRamp) return;
                    e.preventDefault();
                    e.stopPropagation();
                    const rect = editorEl.getBoundingClientRect();
                    const mouseFrac = (e.clientX - rect.left) / rect.width; // 0-1 within editor
                    const factor = e.deltaY < 0 ? 1.3 : 1 / 1.3;
                    const oldZoom = this._zoom;
                    const newZoom = Math.max(1, Math.min(10, oldZoom * factor));

                    // Convert mouse position to "world" percentage (0-100 in gradient space)
                    // visible range: [panOffset, panOffset + 100/zoom]
                    const oldVisibleStart = this._panOffset;
                    const worldPct = oldVisibleStart + mouseFrac * (100 / oldZoom);

                    // After zoom, adjust panOffset so worldPct stays under the mouse
                    const newPanOffset = worldPct - mouseFrac * (100 / newZoom);

                    this._zoom = newZoom;
                    this._panOffset = newZoom <= 1 ? 0 : newPanOffset;
                    this._applyZoom();
                },
                { passive: false }
            );
        }
    }

    _setZoom(level) {
        const oldZoom = this._zoom;
        const newZoom = Math.max(1, Math.min(10, level));
        // Zoom centered on the middle of the current visible range
        const visibleStart = this._panOffset;
        const centerPct = visibleStart + 50 / oldZoom;
        this._zoom = newZoom;
        this._panOffset = newZoom <= 1 ? 0 : centerPct - 50 / newZoom;
        this._applyZoom();
    }

    _applyZoom() {
        const wrapper = document.querySelector('.grp-wrapper');
        const editorEl = document.getElementById('gradient-editor');
        if (!wrapper || !editorEl) return;

        // Clamp panOffset so visible range stays within 0-100
        const visibleRange = 100 / this._zoom;
        this._panOffset = Math.max(0, Math.min(100 - visibleRange, this._panOffset));

        if (this._zoom <= 1) {
            // Reset — use setProperty to override !important CSS rules
            wrapper.style.setProperty('width', '100%', 'important');
            wrapper.style.setProperty('left', '0', 'important');
            wrapper.style.setProperty('right', '0', 'important');
        } else {
            // Wrapper is zoom*100% wide; shift left so _panOffset% aligns with editor left edge
            const widthPct = this._zoom * 100;
            const leftPct = -(this._panOffset / 100) * widthPct;
            wrapper.style.setProperty('width', `${widthPct}%`, 'important');
            wrapper.style.setProperty('left', `${leftPct}%`, 'important');
            wrapper.style.setProperty('right', 'auto', 'important');
        }
    }

    // ====================================================================
    // DRAG / RESIZE
    // ====================================================================

    _initDrag(container) {
        const titleBar = document.getElementById('gradient-editor-title');
        if (!titleBar) return;
        const MIN_W = 300;
        const MIN_H = 80;
        let mode = null;
        let startX, startY, startRect;

        function switchToAbsolute() {
            if (container.style.bottom !== 'auto') {
                const rect = container.getBoundingClientRect();
                container.style.transform = 'none';
                container.style.left = rect.left + 'px';
                container.style.top = rect.top + 'px';
                container.style.bottom = 'auto';
                container.style.width = rect.width + 'px';
            }
        }

        titleBar.addEventListener('mousedown', (e) => {
            if (e.target.closest('button')) return; // zoom buttons — not a drag
            switchToAbsolute();
            mode = 'drag';
            startX = e.clientX;
            startY = e.clientY;
            startRect = container.getBoundingClientRect();
            e.preventDefault();
        });

        container.querySelectorAll('.ge-resize-handle').forEach((handle) => {
            handle.addEventListener('mousedown', (e) => {
                switchToAbsolute();
                mode = handle.dataset?.edge || handle.className.replace('ge-resize-handle ge-resize-', '');
                startX = e.clientX;
                startY = e.clientY;
                startRect = container.getBoundingClientRect();
                e.preventDefault();
                e.stopPropagation();
            });
        });

        document.addEventListener('mousemove', (e) => {
            if (!mode) return;
            const dx = e.clientX - startX;
            const dy = e.clientY - startY;

            if (mode === 'drag') {
                container.style.left = startRect.left + dx + 'px';
                container.style.top = startRect.top + dy + 'px';
                return;
            }

            let newLeft = startRect.left;
            let newTop = startRect.top;
            let newW = startRect.width;
            let newH = startRect.height;

            if (mode.includes('w')) {
                newLeft += dx;
                newW -= dx;
            }
            if (mode.includes('e')) {
                newW += dx;
            }
            if (mode.includes('n')) {
                newTop += dy;
                newH -= dy;
            }
            if (mode.includes('s')) {
                newH += dy;
            }

            if (newW < MIN_W) {
                if (mode.includes('w')) newLeft -= MIN_W - newW;
                newW = MIN_W;
            }
            if (newH < MIN_H) {
                if (mode.includes('n')) newTop -= MIN_H - newH;
                newH = MIN_H;
            }

            container.style.left = newLeft + 'px';
            container.style.top = newTop + 'px';
            container.style.width = newW + 'px';
            container.style.height = newH + 'px';
        });

        document.addEventListener('mouseup', () => {
            mode = null;
        });
    }
}
