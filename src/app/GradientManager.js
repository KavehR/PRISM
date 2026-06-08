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
            <div id="gradient-editor-title">Gradient Color Editor</div>
            <div id="gradient-editor"></div>`;
        document.body.appendChild(container);
    }

    /**
     * Create unified tooltip DOM element if it doesn't exist.
     * Used by spin-offs (prism-app.html has the element in static HTML).
     */
    static ensureTooltipDOM() {
        if (document.getElementById('prism-tooltip')) return;
        const tooltip = document.createElement('div');
        tooltip.id = 'prism-tooltip';
        tooltip.style.cssText =
            'display:none; position:fixed; pointer-events:none; z-index:10000; ' +
            'background:rgba(12,12,29,0.94); border:1px solid #4fc3f7; ' +
            'border-radius:6px; padding:10px 14px; color:#e0e0e0; ' +
            "font-family:'Play',monospace; font-size:12px; line-height:1.6; " +
            'max-width:360px; white-space:nowrap; box-shadow:0 4px 12px rgba(0,0,0,0.5);';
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
     *
     * Session 10: accepts an explicit `target` so per-dataset textures can
     * be written into in-place. When `target` is omitted, writes into
     * (and lazily creates) APP.gradientTexture for the bootstrap path.
     *
     * @param {THREE.DataTexture|null} [target] — optional texture to write into
     * @returns {THREE.DataTexture}
     */
    createGradientTexture(target) {
        const APP = this.APP;
        if (!this.grapick) return target || APP.gradientTexture;

        const handlers = this.grapick.getHandlers();
        if (!handlers || handlers.length === 0) return target || APP.gradientTexture;

        const sorted = handlers.slice().sort((a, b) => a.getPosition() - b.getPosition());
        const data = new Uint8Array(GRADIENT_WIDTH * 4);

        // When selectedRange ≠ actualRange, each texel i → rawValue (over
        // actualRange) → gradient position (over selectedRange). When they
        // match (or no active dataset), the mapping collapses to pos =
        // (i / 255) * 100 so legacy datasets render unchanged.
        const ranges = this._resolveGradientRanges();

        for (let i = 0; i < GRADIENT_WIDTH; i++) {
            const pos = this._texelIndexToGradientPos(i, ranges);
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

        // Pick the texture to write into: explicit target > APP.gradientTexture > fresh.
        let out = target || APP.gradientTexture;
        if (!out) {
            out = new THREE.DataTexture(data, GRADIENT_WIDTH, 1, THREE.RGBAFormat);
            out.minFilter = THREE.LinearFilter;
            out.magFilter = THREE.LinearFilter;
            out.wrapS = THREE.ClampToEdgeWrapping;
            out.wrapT = THREE.ClampToEdgeWrapping;
            APP.gradientTexture = out;
            log.info('Created new gradient texture');
        } else {
            const existing = out.image.data;
            for (let i = 0; i < data.length; i++) existing[i] = data[i];
        }

        out.needsUpdate = true;
        return out;
    }

    /**
     * Active volume dataset, preferring the currently-tracked
     * `APP._activeVolumeDataset` and falling back to
     * `projectManager.volumeDatasetId` for the pre-activation boot path.
     * @returns {Object|null}
     * @private
     */
    _resolveActiveVolumeDataset() {
        const APP = this.APP;
        if (APP._activeVolumeDataset) return APP._activeVolumeDataset;
        const pm = APP.projectManager;
        if (pm?.volumeDatasetId) return pm.getDataset(pm.volumeDatasetId);
        return null;
    }

    /**
     * Resolve (selected, actual) value ranges for the gradient rebuild.
     * Legacy datasets that only set valueRange still work — actualRange
     * falls back to valueRange, yielding a no-op remap.
     * @returns {{selectedMin: number, selectedMax: number, actualMin: number, actualMax: number} | null}
     * @private
     */
    _resolveGradientRanges() {
        const ds = this._resolveActiveVolumeDataset();
        if (!ds) return null;
        const vr = ds.dataMetadata?.valueRange;
        if (!vr || !Number.isFinite(vr.min) || !Number.isFinite(vr.max)) return null;
        const ar = ds.dataMetadata?.actualRange;
        const actualMin = Number.isFinite(ar?.min) ? ar.min : vr.min;
        const actualMax = Number.isFinite(ar?.max) ? ar.max : vr.max;
        return { selectedMin: vr.min, selectedMax: vr.max, actualMin, actualMax };
    }

    /**
     * Map a gradient-texture texel index (0..GRADIENT_WIDTH-1) to the
     * stop-sampling position (0..100). Values outside [selectedMin,
     * selectedMax] clamp to endpoints.
     * @private
     */
    _texelIndexToGradientPos(i, ranges) {
        const dataNorm = i / (GRADIENT_WIDTH - 1);
        if (!ranges) return dataNorm * 100;
        const { selectedMin, selectedMax, actualMin, actualMax } = ranges;
        const selSpan = selectedMax - selectedMin;
        if (!(selSpan > 1e-9)) return 50;
        const rawVal = dataNorm * (actualMax - actualMin) + actualMin;
        const pos = ((rawVal - selectedMin) / selSpan) * 100;
        return Math.max(0, Math.min(100, pos));
    }

    /**
     * Lazily create a blank per-dataset gradient DataTexture if missing
     * (Session 10). The texture is attached to the dataset so subsequent
     * `createGradientTexture(ds._gradientTexture)` writes land in it.
     * @param {Object} dataset — Dataset instance
     * @returns {THREE.DataTexture}
     * @private
     */
    _ensureDatasetGradientTexture(dataset) {
        if (!dataset) return null;
        let tex = dataset.getGradientTexture?.();
        if (tex) return tex;
        const blank = new Uint8Array(GRADIENT_WIDTH * 4);
        tex = new THREE.DataTexture(blank, GRADIENT_WIDTH, 1, THREE.RGBAFormat);
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.needsUpdate = true;
        dataset.setGradientTexture?.(tex);
        return tex;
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

        // Session 10: prefer the currently-tracked volume dataset so the
        // header + value-space axis reflect the user's active dataset
        // (NCOM vs UU-P07 vs any streamed dataset).
        let fullMin = -400,
            fullMax = 400,
            unit = 'K',
            name = 'Temperature Anomaly Color Gradient';
        const ds = this._resolveActiveVolumeDataset();
        if (ds) {
            if (ds.name) name = ds.name;
            const vr = ds.dataMetadata?.valueRange;
            if (vr) {
                fullMin = vr.min;
                fullMax = vr.max;
                if (ds.dataMetadata.unit) unit = ds.dataMetadata.unit;
            }
        }
        const fullRange = fullMax - fullMin;

        let displayMin, displayMax;
        if (APP.thresholdToMaterial) {
            displayMin = fullMin + (APP.rangeMin ?? 0) * fullRange;
            displayMax = fullMin + (APP.rangeMax ?? 1) * fullRange;
        } else {
            displayMin = fullMin;
            displayMax = fullMax;
        }

        const titleText = document.getElementById('gradient-editor-title-text') || titleEl;
        const volDecimals = Math.abs(fullRange) < 10 ? 2 : Math.abs(fullRange) < 100 ? 1 : 0;
        titleText.textContent = `${name} (${displayMin.toFixed(volDecimals)} ${unit} to ${displayMax.toFixed(volDecimals)} ${unit})`;

        const wrapper = document.querySelector('.grp-wrapper');
        if (!wrapper) return;

        handlers.forEach((handler) => {
            const position = handler.getPosition();
            const displayRange = displayMax - displayMin;
            const value = displayMin + (position / 100) * displayRange;

            const label = document.createElement('div');
            label.className = 'temp-label';
            label.textContent = `${value.toFixed(volDecimals)} ${unit}`;
            label.style.left = position + '%';
            label.style.transform = `translateX(-${this._edgeShift(position)}%)`;
            wrapper.appendChild(label);

            this._makeEditableLabel(label, handler, label.textContent, (val) => {
                return ((val - displayMin) / displayRange) * 100;
            });
        });
    }

    updateElevationLabels(demRenderer) {
        document.querySelectorAll('.temp-label').forEach((el) => el.remove());
        if (!demRenderer || !this.grapick) return;

        const handlers = this.grapick.getHandlers();
        const titleEl = document.getElementById('gradient-editor-title');
        if (!titleEl) return;

        const nMin = demRenderer.settings?.normMin;
        const nMax = demRenderer.settings?.normMax;
        let minZ, maxZ;
        if (nMin != null || nMax != null) {
            minZ = nMin;
            maxZ = nMax;
        } else {
            const mean = demRenderer.settings?.mean || 0;
            const stdDev = demRenderer.settings?.stdDev || 1;
            const stdDevMult = demRenderer.settings?.stdDevMult || 3.0;
            minZ = mean - stdDevMult * stdDev;
            maxZ = mean + stdDevMult * stdDev;
        }
        const rangeZ = maxZ - minZ;

        const titleText = document.getElementById('gradient-editor-title-text') || titleEl;
        const labelTitle = demRenderer.settings?.title || 'Elevation';
        const labelUnit = demRenderer.settings?.unit || 'm';
        const unitBefore = demRenderer.settings?.unitBefore;
        const decimals = demRenderer.settings?.decimals ?? (Math.abs(rangeZ) < 10 ? 2 : Math.abs(rangeZ) < 100 ? 1 : 0);
        const fmtVal = (v) =>
            unitBefore ? `${labelUnit}${v.toFixed(decimals)}` : `${v.toFixed(decimals)} ${labelUnit}`;
        titleText.textContent = `${labelTitle} Color Gradient (${fmtVal(minZ)} to ${fmtVal(maxZ)})`;

        const wrapper = document.querySelector('.grp-wrapper');
        if (!wrapper) return;

        handlers.forEach((handler) => {
            const position = handler.getPosition();
            const elevation = minZ + (position / 100) * rangeZ;

            const label = document.createElement('div');
            label.className = 'temp-label';
            label.textContent = fmtVal(elevation);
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

    /**
     * Session 10: bind the editor to a specific volumetric Dataset so its
     * per-dataset stops + texture drive the grapick + VolumeRenderer slot.
     * Restores the dataset's saved curve (or the default on first
     * activation) and routes the dataset's own DataTexture into the
     * corresponding VolumeRenderer slot.
     *
     * @param {Object} dataset — Dataset instance (VOLUMETRIC_3D)
     */
    loadGradientForVolume(dataset) {
        if (!dataset || !this.grapick) return;
        const APP = this.APP;

        APP.activeGradientMode = 'volume';
        APP.activeDEMRenderer = null;
        APP._activeVolumeDataset = dataset;

        // Ensure the dataset owns a gradient texture. Fresh texture = blank
        // pixels; we populate it a few lines below via createGradientTexture.
        const datasetTex = this._ensureDatasetGradientTexture(dataset);

        // Point the legacy APP.gradientTexture alias at this dataset's
        // texture so anything still reaching through the global sees the
        // active dataset's ramp.
        APP.gradientTexture = datasetTex;

        // Load the dataset's saved stops (or default on first activation).
        const css = dataset.getGradientStopsCss?.() || APP.defaultVolumeGradient;
        if (css) {
            this.grapick.setValue(css);
        }

        // Rebuild the dataset's DataTexture pixels from the just-loaded
        // grapick state. `setValue` normally emits 'change' which would
        // route through updateGradient, but we call it explicitly here so
        // the texture is correct even when setValue silently no-ops on
        // an identical stop list.
        this.createGradientTexture(datasetTex);

        // Route into the VolumeRenderer slot.
        if (APP.volumeRenderer?.setDatasetGradient) {
            APP.volumeRenderer.setDatasetGradient(dataset.id, datasetTex);
        }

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

        // Session 10: write into the ACTIVE dataset's own DataTexture and
        // persist the grapick CSS to its per-dataset state. Each volumetric
        // dataset owns an independent ramp — switching datasets restores
        // whichever curve the user last left, byte-identical.
        const ds = APP._activeVolumeDataset;
        const target = ds?.getGradientTexture?.() || APP.gradientTexture;
        const updatedTexture = this.createGradientTexture(target);
        if (ds) {
            ds.setGradientStopsCss?.(this.grapick?.getValue?.() || null);
            APP.gradientTexture = updatedTexture; // keep legacy alias in sync
        }

        if (APP.volumeRenderer) {
            if (ds && APP.volumeRenderer.setDatasetGradient) {
                APP.volumeRenderer.setDatasetGradient(ds.id, updatedTexture);
            } else {
                // Pre-activation fallback: no dataset yet, push to whatever
                // materials exist (edge case during boot).
                if (APP.volumeRenderer.materialPlanar) {
                    APP.volumeRenderer.materialPlanar.uniforms.gradientMap.value = updatedTexture;
                }
                if (APP.volumeRenderer.materialSpherical) {
                    APP.volumeRenderer.materialSpherical.uniforms.gradientMap.value = updatedTexture;
                }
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

        // Prevent unwanted handler creation during drag operations.
        // Grapick's previewEl click handler calls addHandler() on every
        // click, but click also fires after mousedown→drag→mouseup.
        // We suppress the addHandler call when a drag just occurred.
        {
            let dragOccurred = false;
            this.grapick.on('handler:drag', () => {
                dragOccurred = true;
            });
            const previewEl = this.grapick.previewEl;
            if (previewEl) {
                previewEl.addEventListener(
                    'click',
                    (e) => {
                        if (dragOccurred) {
                            e.stopImmediatePropagation();
                            dragOccurred = false;
                        }
                    },
                    true
                ); // capture phase — fires before grapick's own click handler
            }
        }

        // Bind events
        const onUpdate = () => this.updateGradient();
        this.grapick.on('change', onUpdate);
        this.grapick.on('handler:add', onUpdate);
        this.grapick.on('handler:remove', onUpdate);
        this.grapick.on('handler:drag:end', onUpdate);

        this.updateTemperatureLabels();

        // Delete key removes the selected gradient stop
        document.addEventListener('keydown', (e) => {
            if (e.code !== 'Delete' || !this.grapick) return;
            // Only act when gradient editor is visible
            if (!APP._gradientEditorVisible) return;
            // Don't intercept if focus is in an input field
            const tag = document.activeElement?.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
            const selected = this.grapick.getSelected();
            if (selected) {
                selected.remove();
                e.preventDefault();
            }
        });

        // Zoom state
        this._zoom = 1;
        this._panOffset = 0; // 0-100 center position
        this._initZoomControls(container);

        // Visibility toggle
        container.style.display = 'none';
        APP._gradientEditorVisible = false;

        // Initial floating position (no CSS transform — clean for mixin drag)
        container.style.bottom = '40px';
        container.style.left = 'calc(50% - 30vw)';
        container.style.width = '60vw';

        // Expose toggle functions for ControlBridges
        APP.loadGradientForDEM = (dem) => {
            container.style.display = 'flex';
            APP._gradientEditorVisible = true;
            this.loadGradientForDEM(dem);
            if (APP.dockManager) APP.dockManager.recalculateLayout();
        };
        // Window-menu toggle (Session 10): opening the editor restores the
        // active dataset's curve; closing just hides the panel.
        APP.restoreVolumeGradient = () => {
            const opening = !APP._gradientEditorVisible;
            container.style.display = opening ? 'flex' : 'none';
            APP._gradientEditorVisible = opening;
            if (opening) {
                if (APP._activeVolumeDataset) {
                    this.loadGradientForVolume(APP._activeVolumeDataset);
                } else {
                    this.restoreVolumeGradient();
                }
            }
            if (APP.dockManager) APP.dockManager.recalculateLayout();
        };
        // ACTIVE_DATASET_CHANGED hook (Session 10): swap state without
        // toggling visibility. Called from ControlBridges.syncGlobalControls.
        APP.switchVolumeGradient = (dataset) => {
            if (!dataset) return;
            this.loadGradientForVolume(dataset);
        };
        APP.updateTemperatureLabels = () => this.updateTemperatureLabels();

        // Dockable panel interface (used by DockManager + DockablePanelMixin)
        this.panelId = 'gradient-editor';
        this.panelElement = container;
        this.headerElement = document.getElementById('gradient-editor-title');
        this.dockWidth = Math.round(window.innerWidth * 0.6);
        this.dockHeight = 120;
        this.minWidth = 300;
        this.minHeight = 80;

        log.info('GradientManager initialized');
    }

    // ====================================================================
    // ZOOM CONTROLS
    // ====================================================================

    _initZoomControls(container) {
        const titleEl = document.getElementById('gradient-editor-title');
        if (!titleEl) return;

        // Restructure title bar as flex: [zoom left] [title center] [min/close right]
        const titleTextSpan = document.createElement('span');
        titleTextSpan.id = 'gradient-editor-title-text';
        titleTextSpan.textContent = titleEl.textContent;
        titleEl.textContent = '';
        titleEl.style.display = 'flex';
        titleEl.style.alignItems = 'center';

        const zoomBtnStyle =
            'background: none; border: 1px solid #4fc3f7; color: #4fc3f7; ' +
            'border-radius: 3px; cursor: pointer; font-size: 12px; padding: 0 5px; ' +
            'margin-right: 4px; line-height: 16px; font-family: monospace;';
        const panelBtnStyle =
            'background: none; border: none; color: #888; cursor: pointer; ' +
            'font-size: 14px; padding: 0 4px; line-height: 1; margin-left: 4px;';

        // Left group: zoom controls
        const zoomGroup = document.createElement('span');
        zoomGroup.style.cssText = 'display: flex; align-items: center; user-select: none;';

        const btnZoomOut = document.createElement('button');
        btnZoomOut.textContent = '\uD83D\uDD0D\u2212'; // 🔍−
        btnZoomOut.title = 'Zoom out';
        btnZoomOut.style.cssText = zoomBtnStyle;
        btnZoomOut.addEventListener('click', (e) => {
            e.stopPropagation();
            this._setZoom(this._zoom / 1.5);
        });

        const btnReset = document.createElement('button');
        btnReset.textContent = '\u21BA'; // reset arrow
        btnReset.title = 'Reset zoom';
        btnReset.style.cssText = zoomBtnStyle;
        btnReset.addEventListener('click', (e) => {
            e.stopPropagation();
            this._setZoom(1);
        });

        const btnZoomIn = document.createElement('button');
        btnZoomIn.textContent = '\uD83D\uDD0D+'; // 🔍+
        btnZoomIn.title = 'Zoom in';
        btnZoomIn.style.cssText = zoomBtnStyle;
        btnZoomIn.addEventListener('click', (e) => {
            e.stopPropagation();
            this._setZoom(this._zoom * 1.5);
        });

        zoomGroup.appendChild(btnZoomOut);
        zoomGroup.appendChild(btnReset);
        zoomGroup.appendChild(btnZoomIn);

        // Center: title text (flex: 1 to fill space)
        titleTextSpan.style.cssText = 'flex: 1; text-align: center;';

        // Right group: minimize + close (minimize inserted after mixin runs)
        const panelBtnGroup = document.createElement('span');
        panelBtnGroup.style.cssText = 'display: flex; align-items: center; user-select: none;';

        const btnClose = document.createElement('button');
        btnClose.className = 'outliner-close-btn';
        btnClose.innerHTML = '&times;';
        btnClose.title = 'Close';
        btnClose.style.cssText = panelBtnStyle;
        btnClose.addEventListener('click', (e) => {
            e.stopPropagation();
            container.style.display = 'none';
            this.APP._gradientEditorVisible = false;
            if (this.APP.dockManager) this.APP.dockManager.recalculateLayout();
        });

        panelBtnGroup.appendChild(btnClose);

        titleEl.appendChild(zoomGroup);
        titleEl.appendChild(titleTextSpan);
        titleEl.appendChild(panelBtnGroup);

        this._panelBtnGroup = panelBtnGroup;
        this._closeBtn = btnClose;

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
}
