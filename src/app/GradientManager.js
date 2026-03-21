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
    // LABELS
    // ====================================================================

    updateTemperatureLabels() {
        document.querySelectorAll('.temp-label').forEach((el) => el.remove());
        if (!this.grapick) return;

        const handlers = this.grapick.getHandlers();
        const editorEl = document.getElementById('gradient-editor');
        const titleEl = document.getElementById('gradient-editor-title');
        if (!editorEl || !titleEl) return;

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

        titleEl.textContent = `Temperature Anomaly Color Gradient (${displayMinK.toFixed(0)}K to ${displayMaxK.toFixed(0)}K)`;

        handlers.forEach((handler) => {
            const position = handler.getPosition();
            const rangeK = displayMaxK - displayMinK;
            const tempK = displayMinK + (position / 100) * rangeK;

            const label = document.createElement('div');
            label.className = 'temp-label';
            label.textContent = `${tempK.toFixed(0)}K`;
            label.style.left = `${position}%`;
            editorEl.appendChild(label);
        });
    }

    updateElevationLabels(demRenderer) {
        document.querySelectorAll('.temp-label').forEach((el) => el.remove());
        if (!demRenderer || !this.grapick) return;

        const handlers = this.grapick.getHandlers();
        const editorEl = document.getElementById('gradient-editor');
        const titleEl = document.getElementById('gradient-editor-title');
        if (!editorEl || !titleEl) return;

        const mean = demRenderer.settings?.mean || 0;
        const stdDev = demRenderer.settings?.stdDev || 1;
        const stdDevMult = demRenderer.settings?.stdDevMult || 3.0;
        const minZ = mean - stdDevMult * stdDev;
        const maxZ = mean + stdDevMult * stdDev;

        titleEl.textContent = `Elevation Color Gradient (${minZ.toFixed(0)}m to ${maxZ.toFixed(0)}m)`;

        handlers.forEach((handler) => {
            const position = handler.getPosition();
            const elevation = minZ + (position / 100) * (maxZ - minZ);

            const label = document.createElement('div');
            label.className = 'temp-label';
            label.textContent = `${elevation.toFixed(0)}m`;
            label.style.left = `${position}%`;
            editorEl.appendChild(label);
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

        this.grapick = new Grapick({ el: '#gradient-editor' });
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
            if (e.target !== titleBar) return;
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
