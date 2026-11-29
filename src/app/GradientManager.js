/**
 * GradientManager.js — Shared gradient texture creation, grapick editor wiring,
 * mode switching (volume/DEM), labels, drag/resize, and toggle.
 *
 * Used by both prism-app.html and spin-off generated HTML so that gradient
 * logic is never duplicated; createGradientEditor(app) is the one start-up
 * call every page makes.
 *
 * @license MIT
 */

import * as THREE from 'three';
import { createLogger } from '../utils/Logger.js';
import { typeRegistry } from '../types/TypeRegistry.js';
import {
    DEFAULT_VOLUME_GRADIENT,
    GRADIENT_WIDTH,
    gradientPixels,
    gradientRanges,
    gradientTexture,
    parseGradientCss,
} from '../utils/gradientRamp.js';
import {
    CUSTOM,
    PRESET,
    RAMP_GROUPS,
    SERVER_BITMAP,
    cssToStops,
    pickedStops,
    rampState,
    stopsToCss,
} from '../utils/colorRamps.js';
import { projectHistory, rowOf } from '../history/ProjectHistory.js';

const log = createLogger('GradientManager');

export class GradientManager {
    /**
     * Create the gradient editor DOM elements if they don't exist.
     * Called by createGradientEditor to ensure the DOM is ready before init().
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
        this._datasetTextures = new WeakMap(); // dataset → ramp texture, on pages without layers
        // The "Color Ramp" drop-down: the dataset whose ramp the editor shows (null: the neutral
        // ramp), whether it is a picture's (its server's colours: Server Bitmap), its <select>, and
        // a depth > 0 while code (not the user) sets the stops
        this._rampDataset = null;
        this._rampPicture = false;
        this._rampSelect = null;
        this._rampOptions = null;
        this._programmatic = 0;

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

        // When selectedRange ≠ actualRange, each texel i → rawValue (over
        // actualRange) → gradient position (over selectedRange); when they
        // match (or no active dataset) legacy datasets render unchanged.
        const stops = handlers.map((h) => ({ position: h.getPosition(), color: h.getColor() }));
        const data = gradientPixels(stops, this._resolveGradientRanges());

        // Pick the texture to write into: explicit target > APP.gradientTexture > fresh.
        let out = target || APP.gradientTexture;
        if (!out) {
            out = gradientTexture(data);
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
     * The volume whose ramp the editor shows (the last one selected); null
     * until a volume is selected.
     * @returns {Object|null}
     * @private
     */
    _resolveActiveVolumeDataset() {
        return this.APP._activeVolumeDataset ?? null;
    }

    /**
     * Resolve (selected, actual) value ranges for the gradient rebuild.
     * Legacy datasets that only set valueRange still work — actualRange
     * falls back to valueRange, yielding a no-op remap.
     * @returns {{selectedMin: number, selectedMax: number, actualMin: number, actualMax: number} | null}
     * @private
     */
    _resolveGradientRanges() {
        return gradientRanges(this._resolveActiveVolumeDataset());
    }

    /**
     * The ramp texture a volume draws with: its layer's, else (a page
     * without layers) one kept here per dataset.
     * @param {Object} dataset — Dataset instance
     * @returns {THREE.DataTexture}
     * @private
     */
    _ensureDatasetGradientTexture(dataset) {
        if (!dataset) return null;
        const layerTex = this.APP.layers?.get?.(dataset.id)?.gradientTexture;
        if (layerTex) return layerTex;
        let tex = this._datasetTextures.get(dataset);
        if (!tex) {
            tex = gradientTexture(new Uint8Array(GRADIENT_WIDTH * 4));
            this._datasetTextures.set(dataset, tex);
        }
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

        // The selected volume's own name, value range and unit; raw 0..1
        // without them (no volume selected yet: a neutral title)
        let fullMin = 0,
            fullMax = 1,
            unit = '',
            name = 'Color Gradient';
        const ds = this._resolveActiveVolumeDataset();
        if (ds) {
            if (ds.name) name = ds.name;
            const vr = ds.dataMetadata?.valueRange;
            if (vr) {
                fullMin = vr.min;
                fullMax = vr.max;
            }
            unit = ds.dataMetadata?.unit || '';
        }
        const fullRange = fullMax - fullMin;

        // The volume's own thresholds (0..1 of its value range)
        const v = ds?.visualization || {};
        let displayMin, displayMax;
        if (v.thresholdToMaterial) {
            displayMin = fullMin + (v.thresholdMin ?? 0) * fullRange;
            displayMax = fullMin + (v.thresholdMax ?? 1) * fullRange;
        } else {
            displayMin = fullMin;
            displayMax = fullMax;
        }

        const titleText = document.getElementById('gradient-editor-title-text') || titleEl;
        const volDecimals = Math.abs(fullRange) < 10 ? 2 : Math.abs(fullRange) < 100 ? 1 : 0;
        const fmt = (val) => (unit ? `${val.toFixed(volDecimals)} ${unit}` : val.toFixed(volDecimals));
        titleText.textContent = `${name} (${fmt(displayMin)} to ${fmt(displayMax)})`;
        titleText.title = titleText.textContent; // whole, where the title bar shortens it

        const wrapper = document.querySelector('.grp-wrapper');
        if (!wrapper) return;

        handlers.forEach((handler) => {
            const position = handler.getPosition();
            const displayRange = displayMax - displayMin;
            const value = displayMin + (position / 100) * displayRange;

            const label = document.createElement('div');
            label.className = 'temp-label';
            label.textContent = fmt(value);
            label.style.left = position + '%';
            label.style.transform = `translateX(-${this._edgeShift(position)}%)`;
            wrapper.appendChild(label);

            this._makeEditableLabel(label, handler, label.textContent, (val) => {
                return ((val - displayMin) / displayRange) * 100;
            });
        });
    }

    /**
     * A layer's values changed (its grids loaded, new tiles): when the editor
     * shows the selected layer's ramp, its labels read the range again — a
     * layer selected while its grids load would keep the 0..1 it had then.
     * @param {string} datasetId
     */
    dataChanged(datasetId) {
        const pm = this.APP.projectManager;
        const children = pm?.activeGroupChildren ?? [];
        const id = pm?.activeDatasetId ?? (children.length === 1 ? children[0] : null);
        const ramp = this.APP.activeDEMRenderer;
        if (id !== datasetId || this.APP.activeGradientMode !== 'dem' || !ramp) return;
        // A picture's legend read: under Server Bitmap, its colours are the stops
        if (this._rampPicture && this._rampDataset?.colorRamp?.name === SERVER_BITMAP) {
            this.loadGradientForDEM(ramp, this._rampDataset);
            return;
        }
        this.updateElevationLabels(ramp);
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
        // A ramp's own unit ('' when its values have none); metres when it does not say
        const labelUnit = demRenderer.settings?.unit ?? 'm';
        const unitBefore = demRenderer.settings?.unitBefore;
        const decimals = demRenderer.settings?.decimals ?? (Math.abs(rangeZ) < 10 ? 2 : Math.abs(rangeZ) < 100 ? 1 : 0);
        const fmtVal = (v) => {
            if (!labelUnit) return v.toFixed(decimals);
            return unitBefore ? `${labelUnit}${v.toFixed(decimals)}` : `${v.toFixed(decimals)} ${labelUnit}`;
        };
        titleText.textContent = `${labelTitle} Color Gradient (${fmtVal(minZ)} to ${fmtVal(maxZ)})`;
        titleText.title = titleText.textContent;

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

    /**
     * Show a layer's ramp object (DEM, 2-D field, currents, features, particles: gradientStops,
     * settings, setGradientStops; a picture's also serverStops: its server's colours) in the editor.
     * @param {Object} demRenderer - The ramp object
     * @param {Object} [dataset] - Its dataset (else found by its layer's ramp)
     */
    loadGradientForDEM(demRenderer, dataset) {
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
            this._quietly(() => this.grapick.setValue(`linear-gradient(90deg, ${cssStops})`));
        }

        this.updateElevationLabels(demRenderer);
        this._showRamp(dataset ?? this._datasetOfGradient(demRenderer), !!demRenderer.serverStops);
    }

    restoreVolumeGradient() {
        if (!this.grapick || !this.APP.defaultVolumeGradient) return;

        this.APP.activeGradientMode = 'volume';
        this.APP.activeDEMRenderer = null;

        this._quietly(() => this.grapick.setValue(this.APP.defaultVolumeGradient));
        this.updateTemperatureLabels();
        this._showRamp(null);
    }

    /**
     * Back to the default ramp, tied to no dataset: a cleared scene (File >
     * New Project) keeps no dataset whose ramp the editor could show or edit.
     */
    resetToDefaults() {
        this.APP._activeVolumeDataset = null;
        this.restoreVolumeGradient();
    }

    /**
     * Load the selected layer's ramp (or that of the one layer of the
     * selected group), as its type does on selection. A selected layer
     * without a ramp gets the neutral one, bound to no dataset, so an edit
     * never lands on another layer's ramp; with nothing selected, the last
     * volume's ramp.
     */
    _loadSelectedGradient() {
        const APP = this.APP;
        const pm = APP.projectManager;
        const children = pm?.activeGroupChildren ?? [];
        const id = pm?.activeDatasetId ?? (children.length === 1 ? children[0] : null);
        const dataset = id ? pm.getDataset?.(id) : null;
        if (dataset) {
            if (typeRegistry.get(dataset.dataSpec)?.loadGradient?.(APP, dataset)) return;
            APP._activeVolumeDataset = null;
            this.restoreVolumeGradient();
        } else if (APP._activeVolumeDataset) {
            this.loadGradientForVolume(APP._activeVolumeDataset);
        } else {
            this.restoreVolumeGradient();
        }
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
            this._quietly(() => this.grapick.setValue(css));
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
        this._showRamp(dataset);
    }

    // ====================================================================
    // COLOR RAMP DROP-DOWN (Kaveh 2026-11-28)
    // ====================================================================

    /** The editor's stops, positions 0..1 and '#rrggbb', in order */
    _currentStops() {
        return (this.grapick?.getHandlers() ?? [])
            .map((h) => ({
                position: h.getPosition() / 100,
                color: '#' + new THREE.Color(h.getColor()).getHexString(),
            }))
            .sort((a, b) => a.position - b.position);
    }

    /** Run code that sets the stops: no edit by the user */
    _quietly(fn) {
        this._programmatic++;
        try {
            fn();
        } finally {
            this._programmatic--;
        }
    }

    /** The dataset whose layer owns this ramp object (the selected one first) */
    _datasetOfGradient(gradient) {
        const { layers, projectManager: pm } = this.APP;
        if (!gradient || !pm || typeof layers?.get !== 'function') return null;
        const owns = (ds) => !!ds && layers.get(ds.id)?.gradient === gradient;
        const active = pm.activeDatasetId ? pm.getDataset?.(pm.activeDatasetId) : null;
        if (owns(active)) return active;
        return pm.getAllDatasets?.().find(owns) ?? null;
    }

    /**
     * The drop-down follows the ramp shown: its dataset's choice (the library
     * ramp its stops are, its Preset, a picture's Server Bitmap, custom), or
     * nothing for the neutral ramp.
     * @param {Object|null} dataset
     * @param {boolean} [picture] - A picture layer's ramp (its server's colours: Server Bitmap)
     */
    _showRamp(dataset, picture = false) {
        this._rampDataset = dataset ?? null;
        this._rampPicture = !!dataset && picture;
        if (dataset) rampState(dataset, this._currentStops(), this._rampPicture);
        // What a step of the history starts from (not while the user's gesture on this ramp goes on: a reload meanwhile)
        if (!this._editing || this._committedRamp?.datasetId !== (dataset?.id ?? null)) {
            this._editing = false;
            this._committedRamp = this._rampSnapshot();
        }
        this._syncRampSelect();
    }

    /** The ramp shown, as a step of the history keeps it: its stops (CSS) and its Color Ramp state */
    _rampSnapshot() {
        const ds = this._rampDataset;
        if (!ds || !this.grapick) return null;
        return {
            datasetId: ds.id,
            css: this.grapick.getValue(),
            colorRamp: ds.colorRamp ? structuredClone(ds.colorRamp) : null,
        };
    }

    /**
     * A user's change of the ramp shown, ended: one step of the project's
     * history (Kaveh 2026-11-29, "All but the camera"; kind 'gradient').
     * @param {Object|null} before - The ramp's snapshot before it
     * @param {string} what - "Gradient stops", "Color Ramp Viridis"
     */
    _recordRamp(before, what) {
        const ds = this._rampDataset;
        const after = this._rampSnapshot();
        this._committedRamp = after;
        if (!ds || !before || !after || before.datasetId !== ds.id) return;
        projectHistory.record({
            kind: 'gradient',
            label: `${what} (${ds.name})`,
            rows: [rowOf(ds)],
            before: { css: before.css, colorRamp: before.colorRamp },
            after: { css: after.css, colorRamp: after.colorRamp },
        });
    }

    /**
     * Puts a layer's ramp back as a step of the history kept it (an undo or
     * redo): its Color Ramp state, its stops on its layer, the editor
     * following when it shows that layer.
     * @param {Object} dataset
     * @param {{css: string, colorRamp: Object|null}} ramp
     */
    restoreRamp(dataset, { css, colorRamp }) {
        const APP = this.APP;
        if (colorRamp) dataset.colorRamp = structuredClone(colorRamp);
        else delete dataset.colorRamp;
        const gradient = APP.layers?.get?.(dataset.id)?.gradient;
        if (gradient?.setGradientStops) {
            gradient.setGradientStops(cssToStops(css));
            if (APP.activeDEMRenderer === gradient) this.loadGradientForDEM(gradient, dataset);
        } else {
            dataset.setGradientStopsCss?.(css);
            if (APP.activeGradientMode === 'volume' && APP._activeVolumeDataset === dataset) {
                this.loadGradientForVolume(dataset);
            } else {
                // Not shown: its own texture, as the volume layer writes it
                const tex = APP.layers?.get?.(dataset.id)?.gradientTexture;
                if (tex?.image?.data) {
                    tex.image.data.set(gradientPixels(parseGradientCss(css), gradientRanges(dataset)));
                    tex.needsUpdate = true;
                }
            }
        }
        this._syncRampSelect();
    }

    /** The drop-down's options (the layer's own first: Preset or Server Bitmap, custom) and its value */
    _syncRampSelect() {
        const select = this._rampSelect;
        if (!select) return;
        const state = this._rampDataset?.colorRamp ?? null;
        const first = this._rampPicture ? SERVER_BITMAP : state?.preset && PRESET;
        const own = [first, state?.custom && CUSTOM].filter(Boolean);
        const key = own.join('|');
        if (key !== this._rampOptions) {
            this._rampOptions = key;
            select.replaceChildren(...own.map((name) => new Option(name, name)));
            for (const group of RAMP_GROUPS) {
                const optgroup = document.createElement('optgroup');
                optgroup.label = group.label;
                for (const ramp of group.ramps) optgroup.appendChild(new Option(ramp.name, ramp.name));
                select.appendChild(optgroup);
            }
        }
        select.disabled = !state;
        select.value = state?.name ?? '';
    }

    /**
     * A ramp picked in the drop-down, applied to the layer at once: a library
     * ramp gives the layer's stops (how many, where) its colours there; Preset
     * and custom bring their own stops back; a picture's Server Bitmap, its
     * server's colours (drawn as they are).
     * @param {string} name - The option's name
     */
    applyRamp(name) {
        const dataset = this._rampDataset;
        if (!dataset || !this.grapick) return;
        const before = this._rampSnapshot();
        const current = this._currentStops();
        const state = rampState(dataset, current, this._rampPicture);
        const server = this._rampPicture ? (this.APP.activeDEMRenderer?.serverStops ?? null) : null;
        const stops = pickedStops(state, name, current, server);
        if (stops?.length) {
            // Named first: a picture's ramp object reads it as the stops reach it (its server's, or recoloured)
            state.name = name;
            this._quietly(() => this.grapick.setValue(stopsToCss(stops)));
            this.updateGradient();
            this._recordRamp(before, `Color Ramp ${name}`);
        }
        this._syncRampSelect();
    }

    /** The user edited the stops: the layer's ramp is its custom one (kept, saved with the dataset) */
    _edited() {
        const state = this._rampDataset?.colorRamp;
        if (!state) return;
        state.custom = this._currentStops();
        state.name = CUSTOM;
        this._syncRampSelect();
    }

    /** The "Color Ramp" drop-down beside the title (its label drawn by CSS: the title's text stays the layer's) */
    _makeRampSelect() {
        const wrap = document.createElement('span');
        wrap.className = 'gradient-ramp';
        const select = document.createElement('select');
        select.id = 'gradient-color-ramp';
        select.title = 'Color Ramp';
        select.setAttribute('aria-label', 'Color Ramp');
        select.addEventListener('change', () => this.applyRamp(select.value));
        wrap.appendChild(select);
        this._rampSelect = select;
        this._rampOptions = null;
        this._syncRampSelect();
        return wrap;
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
        const target = (ds && this._ensureDatasetGradientTexture(ds)) || APP.gradientTexture;
        const updatedTexture = this.createGradientTexture(target);
        if (ds) {
            ds.setGradientStopsCss?.(this.grapick?.getValue?.() || null);
            APP.gradientTexture = updatedTexture; // keep legacy alias in sync
        }

        if (ds) APP.volumeRenderer?.setDatasetGradient(ds.id, updatedTexture);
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
            // grapick's own colour picker, without the stop's colour in its markup: a colour
            // input takes #rrggbb only (rgb() there is refused with a console warning, shown black)
            colorEl:
                '<div class="grp-handler-cp-wrap" data-toggle="handler-color-wrap">' +
                '<input type="color" data-toggle="handler-color"></div>',
        });
        APP.grapick = this.grapick;
        // Each stop's picker shows its colour as #rrggbb; the stop keeps its own CSS colour
        this.grapick.setColorPicker((handler) => {
            const el = handler.getEl();
            const color = handler.getColor();
            el.querySelector('[data-toggle="handler-color"]').value = '#' + new THREE.Color(color).getHexString();
            el.querySelector('[data-toggle="handler-color-wrap"]').style.backgroundColor = color;
        });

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

        // Bind events: an edit by the user (not code setting the stops) makes the layer's ramp "custom",
        // named before the stops reach the layer (a picture's ramp object reads its name)
        const onUpdate = () => {
            if (!this._programmatic) this._edited();
            this.updateGradient();
        };
        this.grapick.on('change', onUpdate);
        this.grapick.on('handler:add', onUpdate);
        this.grapick.on('handler:remove', onUpdate);
        this.grapick.on('handler:drag:end', onUpdate);
        // A user's gesture on the stops (a drag, a colour picked, a stop added or removed) ends with a complete
        // change (grapick's change(1); its moves are change(0)): one step of the project's history
        this.grapick.on('change', (complete) => {
            if (this._programmatic) return;
            if (!complete) {
                this._editing = true;
                return;
            }
            this._editing = false;
            this._recordRamp(this._committedRamp, 'Gradient stops');
        });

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
        this._initZoomControls();

        // Visibility toggle
        container.style.display = 'none';
        APP._gradientEditorVisible = false;

        // Initial floating position (no CSS transform — clean for mixin drag)
        container.style.bottom = '40px';
        container.style.left = 'calc(50% - 30vw)';
        container.style.width = '60vw';

        // Expose toggle functions for ControlBridges
        APP.loadGradientForDEM = (dem, dataset) => {
            this.show();
            this.loadGradientForDEM(dem, dataset);
            APP.dockManager?.recalculateLayout();
        };
        // Window-menu toggle: a minimized or covered editor comes forward;
        // opening it shows the selected layer's own ramp, as selecting it
        // does; closing just hides the panel.
        APP.restoreVolumeGradient = () => {
            if (this._dockMixin?.bringForward()) return;
            if (APP._gradientEditorVisible) {
                this.hide();
                return;
            }
            this.show();
            this._loadSelectedGradient();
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
        // The selected data shows and hides it: a minimized editor stays so through that
        this.followsSelection = true;

        log.info('GradientManager initialized');
    }

    /** The editor opens (the dock keeps it minimized if it is) */
    show() {
        this.panelElement.style.display = 'flex';
        this.APP._gradientEditorVisible = true;
        this.APP.dockManager?.recalculateLayout();
    }

    /** The editor closes */
    hide() {
        this.panelElement.style.display = 'none';
        this.APP._gradientEditorVisible = false;
        this.APP.dockManager?.recalculateLayout();
    }

    // ====================================================================
    // ZOOM CONTROLS
    // ====================================================================

    _initZoomControls() {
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
            'margin-right: 4px; line-height: 16px; font-family: Play, sans-serif;';
        const panelBtnStyle =
            'background: none; border: none; color: #888; cursor: pointer; ' +
            'font-size: 14px; padding: 0 4px; line-height: 1; margin-left: 4px;';

        // Left group: zoom controls
        const zoomGroup = document.createElement('span');
        zoomGroup.className = 'gradient-zoom';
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
            this.hide();
        });

        panelBtnGroup.appendChild(btnClose);

        titleEl.appendChild(zoomGroup);
        titleEl.appendChild(titleTextSpan);
        titleEl.appendChild(this._makeRampSelect());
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

/**
 * The gradient editor every page makes at start (app.gradientManager), hidden
 * until a dataset with a colour ramp is selected: the page's own markup, or
 * made here, on the default ramp (datasets bring their own). The page loads
 * Grapick (a classic script) first.
 * @param {Object} app
 * @returns {GradientManager}
 */
export function createGradientEditor(app) {
    GradientManager.ensureDOM();
    app.gradientManager = new GradientManager(app);
    app.gradientManager.init();
    return app.gradientManager;
}
