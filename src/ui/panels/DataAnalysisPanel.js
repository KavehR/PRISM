/**
 * @module DataAnalysisPanel
 * @description Sting Ray-Probe Profiler — cast rays through volume/DEM data and
 * display real-time 1D depth profiles in a dockable panel with canvas graph.
 *
 * Hover mode: live probe under mouse cursor.
 * Click mode: pin persistent "sting" lines through the volume with 3D labels.
 *
 * Values are displayed in physical units:
 *   - Volume: Kelvin (from dataset valueRange, default -400..+400)
 *   - DEM:    meters (raw elevation)
 *
 * @license MIT
 */

import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { createLogger } from '../../utils/Logger.js';
import { eventBus } from '../../utils/EventBus.js';
import { ControlPanelEvents, ControlFolder } from '../components/ControlPanel.js';
import { DataSpec } from '../../project/Dataset.js';
import { typeRegistry } from '../../types/TypeRegistry.js';
import { projectManager, ProjectEvents } from '../../project/ProjectManager.js';
import { createBridgeForDataset } from '../bridges/ControlBridges.js';
import { trackRenderers } from '../../layers/TrackLayer.js';
import { ControlFactory } from '../components/ControlFactory.js';
import { INNER_RADIUS } from '../../utils/CoordinateTransforms.js';
import { volumeDepthKm } from '../../utils/depthMapping.js';

// R4: types that support the Sting Ray-Probe declare `probe` in their registration.
// DEM is deferred per Boss — probe fallback code retained but UI hidden.

// MHW eligibility: determined by source-specific marineHeatwave metadata on datasets,
// not by DataSpec type alone. See DataAnalysisPanel._resolveMHWEligibility().

const log = createLogger('DataAnalysisPanel');

/* ── gradient sampling helper ────────────────────────────────────── */

/**
 * Sample the gradient texture at a normalized (0-1) position.
 * Returns {r, g, b} each 0-255.
 */
function sampleGradient(gradientTexture, t) {
    if (!gradientTexture?.image?.data) return { r: 128, g: 128, b: 128 };
    const data = gradientTexture.image.data;
    const width = gradientTexture.image.width;
    const idx = Math.max(0, Math.min(width - 1, Math.round(t * (width - 1))));
    return {
        r: data[idx * 4],
        g: data[idx * 4 + 1],
        b: data[idx * 4 + 2],
    };
}

/* ── physical-unit helpers ───────────────────────────────────────── */

/**
 * Get the volume dataset's value range and unit from ProjectManager metadata.
 * Falls back to the hard-coded UU-P07 range (-400..+400 K) with a warning.
 */
function getVolumeUnitInfo(APP) {
    const pm = APP.projectManager;
    const id = pm?.volumeDatasetId;
    if (pm && id) {
        const ds = pm.getDataset(id);
        const meta = ds?.dataMetadata;
        if (meta?.valueRange && meta?.unit) {
            return { min: meta.valueRange.min, max: meta.valueRange.max, unit: meta.unit };
        }
    }
    console.warn('[DataAnalysis] Volume dataset missing valueRange/unit metadata — using fallback (-400..+400 K)');
    return { min: -400, max: 400, unit: 'K' };
}

/** Convert normalized 0-1 volume value to physical unit. */
function normToPhysical(norm, vr) {
    return vr.min + norm * (vr.max - vr.min);
}

/** Format a physical value with its unit string. */
function formatValue(val, unit) {
    if (unit === 'K') return `${val > 0 ? '+' : ''}${Math.round(val)}K`;
    if (unit === 'm') return `${val.toFixed(1)} m`;
    return val.toFixed(2);
}

/* ── DataAnalysisPanel class ─────────────────────────────────────── */

export class DataAnalysisPanel {
    /**
     * @param {HTMLElement} container - DOM parent (usually document.body)
     * @param {Object}      opts
     * @param {Object}      opts.APP - Global APP state reference
     */
    constructor(container, opts = {}) {
        this.APP = opts.APP;

        // Dockable panel interface (same pattern as PerformanceMonitor)
        this.panelId = 'data-analysis';
        this.dockWidth = 300;
        this.dockHeight = 420;
        this.minWidth = 220;
        this.minHeight = 160;

        // Probe state
        this._active = false; // probe tool active?
        this._hoverSamples = null; // {samples, unit, dataType} for current hover
        this._stings = []; // pinned probes: [{samples, unit, dataType, worldLine, label3D, color, name}, ...]
        this._stingGroup = null; // THREE.Group in scene for sting line segments + labels
        this._stingColorIdx = 0;
        this._stingColors = ['#ff5252', '#448aff', '#69f0ae', '#ffd740', '#e040fb', '#18ffff', '#ff6e40', '#b388ff'];

        // Raycaster + reusable math objects (avoid allocation in hot path)
        this._raycaster = new THREE.Raycaster();
        this._mouse = new THREE.Vector2();
        this._invMatrix = new THREE.Matrix4();
        this._tmpEntry = new THREE.Vector3();
        this._tmpExit = new THREE.Vector3();
        this._graphPending = false; // rAF throttle flag

        // Sting selection + translation gizmo
        this._selectedSting = null;
        this._gizmoGroup = null; // THREE.Group with 3 ArrowHelpers
        this._draggingSting = null; // sting being actively dragged (for gradient-colored curve)
        this._hoveredAxis = null; // currently highlighted gizmo axis ('x','y','z' or 'xy','xz','yz')
        this._geoLabelDiv = null; // floating geographic label DOM element
        this._drag = {
            active: false,
            axis: null,
            axisName: null,
            plane: null,
            startPoint: new THREE.Vector3(),
            startEntry: new THREE.Vector3(),
            startExit: new THREE.Vector3(),
        };
        this._tmpPlaneHit = new THREE.Vector3();

        // MHW group mode (Operation Cascade Phase 4)
        this._mhwGroupStations = null; // null = single-station; Array<{meta, periods, name}> = group
        this._mhwSeriesCache = null; // Map<depthIdx, series[]> — invalidated on mode change

        // Bound handlers (for add/remove)
        this._onMouseMove = this._handleMouseMove.bind(this);
        this._onMouseClick = this._handleMouseClick.bind(this);
        this._onGizmoDown = this._handleGizmoDown.bind(this);
        this._onGizmoDrag = this._handleGizmoDrag.bind(this);
        this._onGizmoUp = this._handleGizmoUp.bind(this);

        // R4: unsub handles for EventBus listeners — cleared in dispose().
        this._unsubs = [];

        // Threshold section: generation counter revokes stale onChange handlers,
        // _thresholdWidgets tracks exact references for identity-aware cleanup.
        this._thresholdGeneration = 0;
        this._thresholdWidgets = new Map();
        this._thresholdFolder = null;
        this._disposed = false;

        this._createElement(container);

        // R7: redraw the probe graph when the volume threshold changes so the
        // clamped zones stay in sync with what the raymarcher is rendering.
        this._unsubs.push(
            eventBus.on(ControlPanelEvents.VALUE_CHANGE, ({ name }) => {
                if (name === 'Threshold Min' || name === 'Threshold Max') {
                    if (!this._graphPending) {
                        this._graphPending = true;
                        requestAnimationFrame(() => {
                            this._graphPending = false;
                            this._drawGraph();
                        });
                    }
                }
            })
        );

        // R5: selection change immediately revokes old threshold bridge
        // authorization and defers reconstruction until the router's
        // clearSchemaFolders has run synchronously.
        const onActiveChange = () => {
            this._thresholdGeneration++;
            this._teardownThresholdFolder();
            this._applySectionVisibility();
            const gen = this._thresholdGeneration;
            queueMicrotask(() => {
                if (this._disposed || gen !== this._thresholdGeneration) return;
                this._rebuildThresholdControls();
            });
        };
        this._unsubs.push(eventBus.on(ProjectEvents.ACTIVE_DATASET_CHANGED, onActiveChange));
        this._unsubs.push(eventBus.on(ProjectEvents.ACTIVE_GROUP_CHANGED, onActiveChange));

        // Initial apply — in case a dataset is already active at construction.
        this._applySectionVisibility();
        const initGen = this._thresholdGeneration;
        queueMicrotask(() => {
            if (this._disposed || initGen !== this._thresholdGeneration) return;
            this._rebuildThresholdControls();
        });
    }

    /* ================================================================
     * DOM
     * ================================================================ */

    _createElement(container) {
        const el = document.createElement('div');
        el.className = 'prism-panel data-analysis-panel';
        el.style.cssText = `
            position: fixed;
            top: 60px; right: 280px;
            width: 300px; height: 420px;
            z-index: 9999;
            font-family: 'Play', monospace;
            font-size: 12px;
            user-select: none;
            background: rgba(15, 15, 25, 0.95);
            border: 1px solid #444466;
            border-radius: 6px;
            overflow: hidden;
            box-shadow: 0 4px 16px rgba(0,0,0,0.5);
            display: none;
            flex-direction: column;
        `;

        // Header
        const header = document.createElement('div');
        header.style.cssText = `
            background: rgba(30,30,50,0.8);
            padding: 6px 10px;
            display: flex; align-items: center; gap: 8px;
            cursor: move;
            border-bottom: 1px solid #444466;
            flex-shrink: 0;
        `;
        header.innerHTML = `
            <span style="color:#4fc3f7; font-weight:normal; letter-spacing:0.5px; font-size:11px;">DATA ANALYSIS</span>
            <span style="flex:1;"></span>
            <button class="outliner-close-btn" title="Close"
                style="background:none;border:none;color:#888;cursor:pointer;font-size:16px;padding:0 2px;line-height:1;">&times;</button>
        `;
        el.appendChild(header);
        this.headerElement = header;

        // ── Scrollable body ──
        const body = document.createElement('div');
        body.style.cssText = 'flex:1; overflow-y:auto; overflow-x:hidden;';
        el.appendChild(body);

        // ━━━ THRESHOLD FOLDER (R5) ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
        // Hosts the Volume threshold controls relocated from Visualization
        // Controls. Container is reparented from the schema-driven ControlFolder
        // each time the active dataset is rebuilt.
        const thresholdContainer = document.createElement('div');
        thresholdContainer.style.cssText = 'flex-shrink:0;';
        thresholdContainer.style.display = 'none';
        body.appendChild(thresholdContainer);
        this._thresholdContainer = thresholdContainer;

        // ━━━ SHOW DATA DETAILS CHECKBOX ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
        {
            const row = document.createElement('div');
            row.style.cssText = 'display:flex; align-items:center; gap:6px; padding:6px 10px;';
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = true;
            cb.id = 'da-show-data-details';
            cb.style.cursor = 'pointer';
            const lbl = document.createElement('label');
            lbl.htmlFor = 'da-show-data-details';
            lbl.textContent = 'Show Data details';
            lbl.style.cssText = 'color:#b0bec5; font-size:12px; cursor:pointer;';
            row.appendChild(cb);
            row.appendChild(lbl);
            body.appendChild(row);
            this.APP.showDataDetails = true;
            cb.addEventListener('change', () => {
                this.APP.showDataDetails = cb.checked;
            });
        }

        // ━━━ PROBE FOLDER ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
        const probeFolder = this._createFolder('Sting Ray-Probe', body);
        this._probeFolder = probeFolder; // R4: retained for section visibility
        const pc = probeFolder.content;

        // Toolbar row
        const toolbar = document.createElement('div');
        toolbar.style.cssText = `
            display: flex; align-items: center; gap: 6px;
            padding: 4px 10px;
            border-bottom: 1px solid #333355;
            background: rgba(20,20,35,0.5);
            flex-shrink: 0;
        `;
        // Activate toggle
        const toggleBtn = document.createElement('button');
        toggleBtn.className = 'da-toggle-btn';
        toggleBtn.textContent = 'Activate Probe';
        toggleBtn.style.cssText = `
            background: rgba(79,195,247,0.15); border: 1px solid #4fc3f7;
            color: #4fc3f7; border-radius: 3px; padding: 3px 10px;
            cursor: pointer; font-family: inherit; font-size: 11px;
        `;
        toolbar.appendChild(toggleBtn);

        // Clear stings
        const clearBtn = document.createElement('button');
        clearBtn.className = 'da-clear-btn';
        clearBtn.textContent = 'Clear All';
        clearBtn.style.cssText = `
            background: rgba(255,82,82,0.12); border: 1px solid rgba(255,82,82,0.4);
            color: #ff8a80; border-radius: 3px; padding: 3px 10px;
            cursor: pointer; font-family: inherit; font-size: 11px;
        `;
        toolbar.appendChild(clearBtn);

        // Info label
        const infoLabel = document.createElement('span');
        infoLabel.className = 'da-info';
        infoLabel.style.cssText = 'color:#666; font-size:10px; margin-left:auto;';
        infoLabel.textContent = 'Stings: 0';
        toolbar.appendChild(infoLabel);
        this._infoLabel = infoLabel;

        pc.appendChild(toolbar);

        // Canvas (probe depth profile graph)
        const canvas = document.createElement('canvas');
        canvas.style.cssText = 'display:block; width:100%; height:160px;';
        pc.appendChild(this._wrapWithResizeHandles(canvas, 60, 500));
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');

        // Re-render graph on any resize (drag handles, dock, etc.)
        this._resizeObserver = new ResizeObserver(() => this._resizeCanvas());
        this._resizeObserver.observe(canvas);

        // Interpolation checkbox bar
        const interpBar = document.createElement('div');
        interpBar.style.cssText = `
            display: flex; align-items: center; gap: 6px;
            padding: 3px 10px;
            border-top: 1px solid #333355;
            background: rgba(20,20,35,0.5);
            flex-shrink: 0;
        `;
        const interpCb = document.createElement('input');
        interpCb.type = 'checkbox';
        interpCb.checked = false; // default: nearest (matches schema default)
        interpCb.style.cssText = 'accent-color:#4fc3f7; cursor:pointer; margin:0;';
        const interpLabel = document.createElement('label');
        interpLabel.style.cssText =
            'color:#888; font-size:10px; cursor:pointer; user-select:none; display:flex; align-items:center; gap:5px;';
        interpLabel.appendChild(interpCb);
        interpLabel.appendChild(document.createTextNode('Linear Interpolation'));
        interpBar.appendChild(interpLabel);
        pc.appendChild(interpBar);
        this._interpCheckbox = interpCb;
        this._tsLinearInterp = false;

        interpCb.addEventListener('change', () => {
            this._tsLinearInterp = interpCb.checked;
            const mode = interpCb.checked ? 'linear' : 'nearest';
            // Sync volume texture filter
            if (this.APP.setTSInterpolation) this.APP.setTSInterpolation(mode);
            // Sync Visualization Controls dropdown
            this._syncTSInterpolationDropdown(mode);
            this._drawGraph();
        });

        // Readout bar
        const readout = document.createElement('div');
        readout.className = 'da-readout';
        readout.style.cssText = `
            padding: 4px 10px;
            border-top: 1px solid #333355;
            background: rgba(20,20,35,0.5);
            font-size: 11px; color: #888;
            flex-shrink: 0;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        `;
        readout.textContent = 'Move cursor over volume to sample';
        pc.appendChild(readout);
        this._readout = readout;

        // ━━━ MARINE HEAT WAVES FOLDER ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
        this._buildMHWSection(body);

        // R4: placeholder shown when no analysis tools apply to the active dataset.
        const placeholder = document.createElement('div');
        placeholder.style.cssText = `
            display:none;
            padding:18px 14px;
            color:#778;
            font-size:11px;
            line-height:1.5;
            text-align:center;
        `;
        placeholder.textContent = 'No analysis tools available for the active dataset.';
        body.appendChild(placeholder);
        this._noToolsPlaceholder = placeholder;

        container.appendChild(el);
        this.element = el;
        this.panelElement = el;

        // Event wiring
        toggleBtn.addEventListener('click', () => this._toggleProbe());
        clearBtn.addEventListener('click', () => this.clearStings());
        header.querySelector('.outliner-close-btn').addEventListener('click', (e) => {
            e.stopPropagation();
            this.hide();
        });

        // Resize canvas on dock state change
        this.onDockStateChanged = () => {
            setTimeout(() => {
                this._resizeCanvas();
                this._resizeMHWCanvas();
            }, 50);
        };
    }

    /* ================================================================
     * Show / Hide / Toggle (same pattern as PerformanceMonitor)
     * ================================================================ */

    show() {
        this.element.style.display = 'flex';
        setTimeout(() => {
            this._resizeCanvas();
            this._resizeMHWCanvas();
        }, 0);
    }

    hide() {
        // Deactivate probe on hide
        if (this._active) this._toggleProbe();
        // Undock first so DockManager reclaims space
        if (this._dockMixin && this._dockMixin.dockState !== 'floating') {
            this._dockManager?.undockPanel(this);
        }
        this.element.style.display = 'none';
    }

    toggle() {
        if (this.element.style.display === 'none') this.show();
        else this.hide();
    }

    isVisible() {
        return this.element.style.display !== 'none';
    }

    /* ================================================================
     * Probe Activation
     * ================================================================ */

    _toggleProbe() {
        this._active = !this._active;
        const btn = this.element.querySelector('.da-toggle-btn');
        const canvas = this.APP?.renderer?.domElement;

        if (this._active) {
            btn.textContent = 'Deactivate Probe';
            btn.style.background = 'rgba(255,82,82,0.18)';
            btn.style.borderColor = '#ff5252';
            btn.style.color = '#ff8a80';
            if (canvas) {
                canvas.addEventListener('mousemove', this._onMouseMove);
                canvas.addEventListener('click', this._onMouseClick);
                canvas.style.cursor = 'crosshair';
            }
            log.info('Sting ray-probe activated');
        } else {
            btn.textContent = 'Activate Probe';
            btn.style.background = 'rgba(79,195,247,0.15)';
            btn.style.borderColor = '#4fc3f7';
            btn.style.color = '#4fc3f7';
            if (canvas) {
                canvas.removeEventListener('mousemove', this._onMouseMove);
                canvas.removeEventListener('click', this._onMouseClick);
                canvas.style.cursor = '';
            }
            this._hoverSamples = null;
            this._drawGraph();
            this._readout.textContent = 'Move cursor over volume to sample';
        }
    }

    /* ================================================================
     * Mouse Handlers
     * ================================================================ */

    _updateMouseNDC(e) {
        const canvas = this.APP?.renderer?.domElement;
        if (!canvas) return false;
        const rect = canvas.getBoundingClientRect();
        this._mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        this._mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        return true;
    }

    _handleMouseMove(e) {
        if (!this._updateMouseNDC(e)) return;

        // Try each dataset type in priority order
        const result =
            this._sampleVolumeAtMouse() ||
            this._sampleDEMAtMouse() ||
            this._sampleS102AtMouse() ||
            this._sampleS104AtMouse() ||
            this._sampleS111AtMouse() ||
            this._sampleTrackingAtMouse();
        if (result && result.samples.length > 0) {
            this._hoverSamples = result;
            if (result.samples.length === 1) {
                // Single-value types: show value + optional extra info
                const v = result.samples[0].value;
                let text = result.unit ? `${result.dataType} | ${formatValue(v, result.unit)}` : result.dataType;
                if (result.extra) text += ` | ${result.extra}`;
                this._readout.textContent = text;
            } else {
                const vals = result.samples.map((s) => s.value);
                const minV = Math.min(...vals);
                const maxV = Math.max(...vals);
                this._readout.textContent =
                    `${result.dataType} | Min ${formatValue(minV, result.unit)} | ` +
                    `Max ${formatValue(maxV, result.unit)}`;
            }
        } else {
            this._hoverSamples = null;
            this._readout.textContent = 'No data under cursor';
        }
        // Throttle canvas redraws to one per animation frame
        if (!this._graphPending) {
            this._graphPending = true;
            requestAnimationFrame(() => {
                this._graphPending = false;
                this._drawGraph();
            });
        }
    }

    _handleMouseClick(e) {
        if (!this._hoverSamples) return;
        if (!this._updateMouseNDC(e)) return;

        // Pin current hover as a sting
        const color = this._stingColors[this._stingColorIdx % this._stingColors.length];
        this._stingColorIdx++;
        const idx = this._stings.length + 1;
        const name = `Sting ${idx}`;

        const sting = {
            samples: this._hoverSamples.samples.slice(),
            unit: this._hoverSamples.unit,
            dataType: this._hoverSamples.dataType,
            color,
            name,
            worldLine: null,
            label3D: null,
        };

        // Create 3D line segment + label through the volume
        this._createStingVisuals(sting);

        this._stings.push(sting);
        this._infoLabel.textContent = `Stings: ${this._stings.length}`;
        this._drawGraph();
        log.info(`${name} pinned (${sting.dataType}, ${sting.samples.length} samples)`);
    }

    /* ================================================================
     * Volume Sampling (CPU-side, from Data3DTexture.image.data)
     * Returns {samples, unit, dataType} with physical values.
     * ================================================================ */

    /** Find the best volume mesh + texture to sample at the current mouse position */
    _findVolumeMeshAtMouse() {
        const APP = this.APP;
        this._raycaster.setFromCamera(this._mouse, APP.camera);

        // Try TS water column mesh first (smaller, more specific)
        const tsMesh = APP._tsMesh;
        if (tsMesh?.visible && APP._tsTexture?.image?.data) {
            const tsHits = this._raycaster.intersectObject(tsMesh, false);
            if (tsHits.length >= 2) {
                return {
                    mesh: tsMesh,
                    tex: APP._tsTexture,
                    hits: tsHits,
                    dataType: 'TS Water Column',
                    unitInfo: {
                        unit: APP._tsMeta?.temperature?.unit || '°C',
                        min: APP._tsMeta?.temperature?.normMin ?? 0,
                        max: APP._tsMeta?.temperature?.normMax ?? 1,
                    },
                    datasetId: null,
                };
            }
        }

        // S8.2: iterate every volumetric slot and pick the CLOSEST hit so
        // clicking on NCOM's thin slab at sea level selects NCOM (not the
        // Spakman mantle below). Spherical projection only renders the
        // active slot; in that case iteration collapses to one candidate.
        return this._raycastVolumeSlots(APP);
    }

    /**
     * Iterate every visible volumetric slot's projection-appropriate mesh,
     * raycast, and return the slot with the closest front-hit. Returns
     * null if no slot is hit.
     * @param {Object} APP
     * @returns {Object|null}
     * @private
     */
    _raycastVolumeSlots(APP) {
        const slots = APP.volumeRenderer?._datasetSlots;
        if (!slots || slots.size === 0) return null;

        const isSph = APP.currentProjection === 'spherical';
        let best = null;
        let bestDist = Infinity;

        for (const slot of slots.values()) {
            const mesh = isSph ? slot.meshSpherical : slot.meshPlanar;
            if (!mesh?.visible) continue;
            const tex = isSph ? slot.sphericalTex || slot.planarTex : slot.planarTex;
            if (!tex?.image?.data) continue;
            const hits = this._raycaster.intersectObject(mesh, false);
            if (hits.length < 2) continue;
            if (hits[0].distance < bestDist) {
                bestDist = hits[0].distance;
                best = { mesh, tex, hits, dataType: 'Volume', unitInfo: null, datasetId: slot.id };
            }
        }

        return best;
    }

    _sampleVolumeAtMouse() {
        const APP = this.APP;
        const found = this._findVolumeMeshAtMouse();
        if (!found) return null;

        const { mesh, tex, hits, dataType, unitInfo } = found;

        const isSph = APP.currentProjection === 'spherical';

        const data = tex.image.data; // Float32Array (normalized 0-1)
        const W = tex.image.width;
        const H = tex.image.height;
        const D = tex.image.depth;

        // Entry/exit already found by _findVolumeMeshAtMouse
        const entry = this._tmpEntry.copy(hits[0].point);
        const exit = this._tmpExit.copy(hits[hits.length - 1].point);

        // Physical unit conversion (TS datasets provide their own unitInfo)
        const vr = unitInfo || getVolumeUnitInfo(APP);

        // March along the ray through the texture
        const numSamples = Math.max(D, 32);
        const samples = [];

        if (isSph) {
            // ── Spherical: world pos → (lon, lat, radius) → texture UVW ──
            const outerR = 1.0;
            const innerR = INNER_RADIUS;
            const rRange = outerR - innerR;

            for (let i = 0; i < numSamples; i++) {
                const t = i / (numSamples - 1);
                // Interpolate in world space along the ray
                const px = entry.x + (exit.x - entry.x) * t;
                const py = entry.y + (exit.y - entry.y) * t;
                const pz = entry.z + (exit.z - entry.z) * t;

                const r = Math.sqrt(px * px + py * py + pz * pz);
                if (r < innerR || r > outerR) continue;

                // Spherical → texture mapping (matches sampleShell in spherical.frag)
                const lon = Math.atan2(px, pz);
                const lat = Math.asin(Math.max(-1, Math.min(1, py / r)));
                const u = (lon + Math.PI) / (2 * Math.PI);
                const v = 0.5 - lat / Math.PI;
                const w = (outerR - r) / rRange;

                if (u < 0 || u > 1 || v < 0 || v > 1 || w < 0 || w > 1) continue;

                const ix = Math.min(Math.floor(u * W), W - 1);
                const iy = Math.min(Math.floor(v * H), H - 1);
                const iz = Math.min(Math.floor(w * D), D - 1);
                const norm = data[iz * W * H + iy * W + ix];

                samples.push({ depth: t, value: normToPhysical(norm, vr), norm, u, v, w });
            }
        } else {
            // ── Planar: world pos → local pos → texture UVW ──
            this._invMatrix.copy(mesh.matrixWorld).invert();
            entry.applyMatrix4(this._invMatrix);
            exit.applyMatrix4(this._invMatrix);

            // BoxGeometry(1,1,1) centered at origin → local coords in [-0.5, 0.5]
            const uvEx = entry.x + 0.5,
                uvEy = entry.y + 0.5,
                uvEz = entry.z + 0.5;
            const uvXx = exit.x + 0.5,
                uvXy = exit.y + 0.5,
                uvXz = exit.z + 0.5;

            for (let i = 0; i < numSamples; i++) {
                const t = i / (numSamples - 1);
                const u = uvEx + (uvXx - uvEx) * t;
                const v = uvEy + (uvXy - uvEy) * t;
                const w = uvEz + (uvXz - uvEz) * t;

                if (u < 0 || u > 1 || v < 0 || v > 1 || w < 0 || w > 1) continue;

                const ix = Math.min(Math.floor(u * W), W - 1);
                const iy = Math.min(Math.floor(v * H), H - 1);
                const iz = Math.min(Math.floor(w * D), D - 1);
                const norm = data[iz * W * H + iy * W + ix];

                samples.push({ depth: t, value: normToPhysical(norm, vr), norm, u, v, w });
            }
        }

        if (samples.length === 0) return null;
        return { samples, unit: vr.unit, dataType };
    }

    /* ================================================================
     * DEM Sampling (CPU-side, from DEMTileRenderer.currentAssembledData)
     * Returns {samples, unit, dataType} with elevation in meters.
     * ================================================================ */

    _sampleDEMAtMouse() {
        const APP = this.APP;
        const dem = APP.demRendererGEBCO || APP.demRendererVGG;
        if (!dem) return null;

        const isSph = APP.currentProjection === 'spherical';
        const demMesh = isSph ? dem.sphereMesh : dem.planeMesh;
        if (!demMesh?.visible) return null;

        this._raycaster.setFromCamera(this._mouse, APP.camera);
        const hits = this._raycaster.intersectObject(demMesh, false);
        if (hits.length === 0) return null;

        const uv = hits[0].uv;
        if (!uv) return null;

        let elevation;
        if (dem.useAtlas && dem.sampleAtMosaic && dem.planeMaterial?.uniforms?.mosaicOrigin) {
            // Atlas path: UV → mosaic coords → tile cache lookup
            const u = dem.planeMaterial.uniforms;
            const mx = u.mosaicOrigin.value.x + uv.x * u.planeSize.value;
            const my = u.mosaicOrigin.value.y + (1.0 - uv.y) * u.planeSize.value;
            elevation = dem.sampleAtMosaic(mx, my);
        } else {
            // CPU path: assembled buffer
            const data = dem.currentAssembledData;
            const size = dem.currentAssembledSize;
            if (!data || !size) return null;
            const col = Math.max(0, Math.min(size - 1, Math.floor(uv.x * size)));
            const row = Math.max(0, Math.min(size - 1, Math.floor((1 - uv.y) * size)));
            elevation = data[row * size + col];
        }
        if (isNaN(elevation)) return null;

        return {
            samples: [{ depth: 0, value: elevation, norm: 0, u: uv.x, v: uv.y, w: 0 }],
            unit: 'm',
            dataType: 'DEM',
        };
    }

    /* ================================================================
     * S-102 Bathymetry Sampling (CPU-side, from ShaderMaterial elevationMap)
     * Returns {samples, unit, dataType} with depth in meters.
     * ================================================================ */

    _sampleS102AtMouse() {
        const APP = this.APP;
        // Pick whichever mesh is currently visible (planar or sphere) — UVs
        // are identical across twins (u=west→east, v=south→north) so the
        // elevation lookup below doesn't care which one we raycast.
        const mesh = APP._s102Mesh?.visible ? APP._s102Mesh : APP._s102SphereMesh?.visible ? APP._s102SphereMesh : null;
        if (!mesh) return null;

        const mat = APP._s102Material;
        const elevTex = mat?.uniforms?.elevationMap?.value;
        if (!elevTex?.image?.data) return null;

        this._raycaster.setFromCamera(this._mouse, APP.camera);
        const hits = this._raycaster.intersectObject(mesh, false);
        if (hits.length === 0) return null;

        const uv = hits[0].uv;
        if (!uv) return null;

        const data = elevTex.image.data;
        const w = elevTex.image.width;
        const h = elevTex.image.height;
        const col = Math.max(0, Math.min(w - 1, Math.floor(uv.x * w)));
        const row = Math.max(0, Math.min(h - 1, Math.floor((1 - uv.y) * h)));
        const elevation = data[row * w + col];

        const noData = mat.uniforms.noDataValue?.value ?? -9999;
        if (isNaN(elevation) || elevation <= noData + 1) return null;

        return {
            samples: [{ depth: 0, value: elevation, norm: 0, u: uv.x, v: uv.y, w: 0 }],
            unit: 'm',
            dataType: 'S-102',
        };
    }

    /* ================================================================
     * S-104 Water Level Sampling (CPU-side, from current-frame elevationMap)
     * Returns {samples, unit, dataType, extra} with height in meters.
     * ================================================================ */

    _sampleS104AtMouse() {
        const APP = this.APP;
        const layers = APP._s104Layers;
        if (!layers || layers.length === 0) return null;

        this._raycaster.setFromCamera(this._mouse, APP.camera);

        for (const layer of layers) {
            // Use whichever twin mesh is visible for the current projection.
            const mesh = layer.mesh.visible ? layer.mesh : layer.sphereMesh?.visible ? layer.sphereMesh : null;
            if (!mesh) continue;

            const hits = this._raycaster.intersectObject(mesh, false);
            if (hits.length === 0) continue;

            const uv = hits[0].uv;
            if (!uv) continue;

            const data = layer.elevTex.image.data;
            const w = layer.meta.grid.nLon;
            const h = layer.meta.grid.nLat;
            const col = Math.max(0, Math.min(w - 1, Math.floor(uv.x * w)));
            const row = Math.max(0, Math.min(h - 1, Math.floor((1 - uv.y) * h)));
            const height = data[row * w + col];

            const noData = layer.meta.noDataValue ?? -9999;
            if (isNaN(height) || height <= noData + 1) continue;

            return {
                samples: [{ depth: 0, value: height, norm: 0, u: uv.x, v: uv.y, w: 0 }],
                unit: 'm',
                dataType: 'S-104',
                extra: `Step ${layer.currentStep + 1}/${layer.steps}`,
            };
        }
        return null;
    }

    /* ================================================================
     * S-111 Surface Current Sampling (raycast LineSegments → arrow data)
     * Returns {samples, unit, dataType, extra} with speed in m/s.
     * ================================================================ */

    _sampleS111AtMouse() {
        const APP = this.APP;
        const renderer = APP.s111Renderer;
        if (!renderer?.layers?.length) return null;

        this._raycaster.setFromCamera(this._mouse, APP.camera);

        // Set line threshold proportional to camera distance (matches S111TooltipProvider)
        const camDist = APP.camera.position.length();
        this._raycaster.params.Line.threshold = 0.005 * camDist;

        for (const layer of renderer.layers) {
            if (!layer.mesh.visible) continue;

            const hits = this._raycaster.intersectObject(layer.mesh, false);
            if (hits.length === 0) continue;

            const data = layer.getArrowData(hits[0].index);
            if (!data) continue;

            const compass = this._compassDir(data.direction);

            return {
                samples: [{ depth: 0, value: data.speed, norm: 0 }],
                unit: 'm/s',
                dataType: 'S-111',
                extra: `${data.direction.toFixed(0)}° ${compass}`,
            };
        }
        return null;
    }

    /** Convert degrees to compass direction string */
    _compassDir(deg) {
        const dirs = [
            'N',
            'NNE',
            'NE',
            'ENE',
            'E',
            'ESE',
            'SE',
            'SSE',
            'S',
            'SSW',
            'SW',
            'WSW',
            'W',
            'WNW',
            'NW',
            'NNW',
        ];
        return dirs[Math.round(deg / 22.5) % 16];
    }

    /* ================================================================
     * Tracking Data Sampling (raycast Points or arrow LineSegments)
     * Returns {samples, unit, dataType, extra} with bird info.
     * ================================================================ */

    _sampleTrackingAtMouse() {
        const APP = this.APP;
        this._raycaster.setFromCamera(this._mouse, APP.camera);
        for (const tr of trackRenderers(APP)) {
            if (!tr.dataLoaded || !tr.root?.visible) continue;
            const result = this._sampleTracks(tr);
            if (result) return result;
        }
        return null;
    }

    /** Hovered position of one tracks renderer (inside the data viewport), or null. */
    _sampleTracks(tr) {
        const APP = this.APP;
        // Arrow mode: raycast the shared LineSegments mesh
        if (tr.arrowMode && tr._arrowMesh?.visible) {
            this._raycaster.params.Line.threshold = 0.005 * APP.camera.position.length();
            const hits = this._raycaster.intersectObject(tr._arrowMesh, false);
            if (hits.length > 0 && tr.inFrame(hits[0].point)) {
                const info = tr.getArrowBirdInfo(hits[0].index);
                if (info) {
                    const rec = info.record;
                    const ts = rec.timestamp
                        ? new Date(rec.timestamp)
                              .toISOString()
                              .replace('T', ' ')
                              .replace(/\.\d+Z$/, ' UTC')
                        : '';
                    return {
                        samples: [{ depth: 0, value: 0, norm: 0 }],
                        unit: '',
                        dataType: 'Tracking',
                        extra: `${info.key} | ${ts}`,
                    };
                }
            }
        }

        // Point mode: raycast each individual's Points object
        this._raycaster.params.Points.threshold = 0.01 * APP.camera.position.length();
        for (const key in tr.positionDots) {
            const dotData = tr.positionDots[key];
            if (!dotData.points.visible) continue;
            const hits = this._raycaster.intersectObject(dotData.points, false);
            if (hits.length > 0 && tr.inFrame(hits[0].point)) {
                const individual = tr.dataLoader?.dataByIndividual?.[key];
                const idx = hits[0].index;
                const rec = individual?.records?.[idx];
                const ts = rec?.timestamp
                    ? new Date(rec.timestamp)
                          .toISOString()
                          .replace('T', ' ')
                          .replace(/\.\d+Z$/, ' UTC')
                    : '';
                return {
                    samples: [{ depth: 0, value: 0, norm: 0 }],
                    unit: '',
                    dataType: 'Tracking',
                    extra: `${key} | ${ts}`,
                };
            }
        }
        return null;
    }

    /* ================================================================
     * 3D Sting Visuals (line segment + CSS2D label in scene)
     * ================================================================ */

    _createStingVisuals(sting) {
        const APP = this.APP;
        this._raycaster.setFromCamera(this._mouse, APP.camera);

        // Try TS water column mesh first (smaller, higher priority)
        const tsMesh = APP._tsMesh;
        if (tsMesh?.visible && APP._tsTexture?.image?.data) {
            const tsHits = this._raycaster.intersectObject(tsMesh, false);
            if (tsHits.length >= 2) {
                sting.entry = tsHits[0].point.clone();
                sting.exit = tsHits[tsHits.length - 1].point.clone();
                sting.rayDir = new THREE.Vector3().subVectors(sting.exit, sting.entry).normalize();
                // Store physical depth range for graph axis labels
                const depths = APP._tsMeta?.depths;
                if (depths)
                    sting.depthRange = { surfaceDepth: -depths[0], bottomDepth: -depths[depths.length - 1], unit: 'm' };
                this._buildStingMeshes(sting);
                return;
            }
        }

        // S8.2: raycast every volumetric slot and pick the closest hit
        // so the sting pins to the correct slab (NCOM vs Spakman). The
        // winning slot's id is saved on the sting so re-sampling
        // (_sampleVolumeAtRay) and coordinate conversion (_posToGeo) can
        // walk its specific mesh + texture.
        const found = this._raycastVolumeSlots(APP);
        if (!found) return;

        sting.entry = found.hits[0].point.clone();
        sting.exit = found.hits[found.hits.length - 1].point.clone();
        sting.rayDir = new THREE.Vector3().subVectors(sting.exit, sting.entry).normalize();
        sting.volumeDatasetId = found.datasetId || null;

        this._buildStingMeshes(sting);
    }

    /** Build (or rebuild) the 3D line + label for a sting from its entry/exit */
    _buildStingMeshes(sting) {
        const APP = this.APP;

        // Remove old visuals if rebuilding
        if (sting.worldLine) {
            this._stingGroup?.remove(sting.worldLine);
            sting.worldLine.geometry?.dispose();
            sting.worldLine.material?.dispose();
        }
        if (sting.label3D) {
            this._stingGroup?.remove(sting.label3D);
            sting.label3D.element?.remove();
        }

        // Extend slightly beyond for visibility
        const dir = new THREE.Vector3().subVectors(sting.exit, sting.entry);
        const extend = dir.clone().multiplyScalar(0.05);
        sting.lineOrigin = sting.entry.clone().sub(extend);

        // ── Line segment ──
        const geom = new THREE.BufferGeometry().setFromPoints([
            sting.lineOrigin.clone(),
            sting.exit.clone().add(extend),
        ]);
        const mat = new THREE.LineBasicMaterial({
            color: new THREE.Color(sting.color),
            linewidth: 2,
            depthTest: false,
            depthWrite: false,
            transparent: true,
            opacity: 1.0,
        });
        const line = new THREE.Line(geom, mat);
        line.renderOrder = 9999;
        line.frustumCulled = false;

        if (!this._stingGroup) {
            this._stingGroup = new THREE.Group();
            this._stingGroup.name = 'sting-probes';
            this._stingGroup.renderOrder = 9999;
            APP.scene.add(this._stingGroup);
        }
        this._stingGroup.add(line);
        sting.worldLine = line;

        // ── CSS2D label at exit point (clickable for selection) ──
        const labelDiv = document.createElement('div');
        const isSelected = this._selectedSting === sting;
        labelDiv.style.cssText =
            `color:${sting.color}; font-family:'Play',monospace; font-size:11px; ` +
            `background:rgba(12,12,29,0.85); border:${isSelected ? '2px' : '1px'} solid ${sting.color}; ` +
            `border-radius:3px; padding:2px 6px; pointer-events:auto; cursor:pointer; white-space:nowrap;`;
        labelDiv.textContent = sting.name;
        labelDiv.addEventListener('click', (e) => {
            e.stopPropagation();
            if (this._selectedSting === sting) {
                this._deselectSting();
            } else {
                this._selectSting(sting);
            }
        });

        const labelObj = new CSS2DObject(labelDiv);
        labelObj.position.copy(sting.lineOrigin);
        this._stingGroup.add(labelObj);
        sting.label3D = labelObj;
    }

    /* ================================================================
     * Sting Selection + Translation Gizmo
     * ================================================================ */

    /** Original arrow colors for unhover restore */
    static _AXIS_COLORS = { x: 0xff4444, y: 0x44ff44, z: 0x4488ff };
    static _HOVER_COLOR = 0xffcc44; // light yellow-orange
    /** Target screen-space gizmo length in pixels */
    static GIZMO_PX = 60;

    _selectSting(sting) {
        if (this._selectedSting === sting) return;
        this._deselectSting();
        this._selectedSting = sting;
        this._buildStingMeshes(sting);
        this._createGizmo(sting.lineOrigin);
        const canvas = this.APP?.renderer?.domElement;
        if (canvas) {
            canvas.addEventListener('pointerdown', this._onGizmoDown);
            canvas.addEventListener('pointermove', this._handleGizmoHover);
        }
        log.info(`Selected ${sting.name} for transformation`);
    }

    _deselectSting() {
        const prev = this._selectedSting;
        if (!prev) return;
        this._selectedSting = null;
        this._hoveredAxis = null;
        this._removeGizmo();
        this._removeGeoLabel();
        if (prev.entry) this._buildStingMeshes(prev);
        const canvas = this.APP?.renderer?.domElement;
        if (canvas) {
            canvas.style.cursor = '';
            canvas.removeEventListener('pointerdown', this._onGizmoDown);
            canvas.removeEventListener('pointermove', this._onGizmoDrag);
            canvas.removeEventListener('pointerup', this._onGizmoUp);
            canvas.removeEventListener('pointermove', this._handleGizmoHover);
        }
    }

    _createGizmo(position) {
        this._removeGizmo();
        const g = new THREE.Group();
        g.name = 'sting-translate-gizmo';

        // 20% longer arrows for better visibility
        const len = 1.2,
            head = 0.35,
            width = 0.18;
        const axes = [
            { dir: new THREE.Vector3(1, 0, 0), color: 0xff4444, axis: 'x' },
            { dir: new THREE.Vector3(0, 1, 0), color: 0x44ff44, axis: 'y' },
            { dir: new THREE.Vector3(0, 0, 1), color: 0x4488ff, axis: 'z' },
        ];
        for (const a of axes) {
            const arrow = new THREE.ArrowHelper(a.dir, new THREE.Vector3(), len, a.color, head, width);
            arrow.userData.gizmoAxis = a.axis;
            arrow.userData.baseColor = a.color;
            arrow.cone.userData.gizmoAxis = a.axis;
            arrow.line.userData.gizmoAxis = a.axis;
            // Render on top of volume: transparent so they join the transparent pass
            // (opaque objects render before transparent, so opaque gizmo would be behind volume)
            arrow.line.material.depthTest = false;
            arrow.line.material.depthWrite = false;
            arrow.line.material.transparent = true;
            arrow.cone.material.depthTest = false;
            arrow.cone.material.depthWrite = false;
            arrow.cone.material.transparent = true;
            arrow.line.renderOrder = 10000;
            arrow.cone.renderOrder = 10000;
            g.add(arrow);
        }
        // ── Plane-handle quads (XY, XZ, YZ) for 2-axis translation ──
        const ps0 = 0.15,
            ps1 = 0.55; // inner/outer offsets along each axis
        const planeHandles = [
            { axes: 'xy', a: [1, 0, 0], b: [0, 1, 0], color: 0xffcc44 },
            { axes: 'xz', a: [1, 0, 0], b: [0, 0, 1], color: 0xffcc44 },
            { axes: 'yz', a: [0, 1, 0], b: [0, 0, 1], color: 0xffcc44 },
        ];
        for (const ph of planeHandles) {
            const [ax, ay, az] = ph.a,
                [bx, by, bz] = ph.b;
            // Quad: 4 corners — (ps0*a + ps0*b), (ps1*a + ps0*b), (ps1*a + ps1*b), (ps0*a + ps1*b)
            const verts = new Float32Array([
                ps0 * ax + ps0 * bx,
                ps0 * ay + ps0 * by,
                ps0 * az + ps0 * bz,
                ps1 * ax + ps0 * bx,
                ps1 * ay + ps0 * by,
                ps1 * az + ps0 * bz,
                ps1 * ax + ps1 * bx,
                ps1 * ay + ps1 * by,
                ps1 * az + ps1 * bz,
                ps0 * ax + ps1 * bx,
                ps0 * ay + ps1 * by,
                ps0 * az + ps1 * bz,
            ]);
            const quadGeom = new THREE.BufferGeometry();
            quadGeom.setAttribute('position', new THREE.BufferAttribute(verts, 3));
            quadGeom.setIndex([0, 1, 2, 0, 2, 3]);
            quadGeom.computeVertexNormals();
            const quadMat = new THREE.MeshBasicMaterial({
                color: ph.color,
                transparent: true,
                opacity: 0.08,
                side: THREE.DoubleSide,
                depthTest: false,
                depthWrite: false,
            });
            const quadMesh = new THREE.Mesh(quadGeom, quadMat);
            quadMesh.renderOrder = 10001;
            quadMesh.userData.gizmoPlane = ph.axes;
            g.add(quadMesh);
        }

        g.position.copy(position);
        g.renderOrder = 10000;

        this.APP.scene.add(g);
        this._gizmoGroup = g;
        this._hoveredAxis = null;
        this.updateGizmoScale();
    }

    updateGizmoScale() {
        const g = this._gizmoGroup;
        if (!g) return;
        const cam = this.APP.camera;
        const canvas = this.APP.renderer?.domElement;
        if (!cam || !canvas) return;
        let worldPerPx;
        if (cam.isOrthographicCamera) {
            worldPerPx = (cam.right - cam.left) / (cam.zoom * canvas.clientWidth);
        } else {
            const dist = cam.position.distanceTo(g.position);
            worldPerPx = (2 * dist * Math.tan((cam.fov * Math.PI) / 360)) / canvas.clientHeight;
        }
        g.scale.setScalar(worldPerPx * DataAnalysisPanel.GIZMO_PX);
    }

    _removeGizmo() {
        if (!this._gizmoGroup) return;
        this._gizmoGroup.removeFromParent();
        this._gizmoGroup.traverse((c) => {
            if (c.geometry) c.geometry.dispose();
            if (c.material) c.material.dispose();
        });
        this._gizmoGroup = null;
    }

    // ── Gizmo hover highlight + geo label ──

    /** Highlight/unhighlight gizmo arrows. axis can be 'x','y','z' or 'xy','xz','yz' */
    _setArrowHighlight(axis, highlighted) {
        if (!this._gizmoGroup) return;
        const isPlane = axis && axis.length === 2;
        const axes = isPlane ? [axis[0], axis[1]] : [axis];

        for (const child of this._gizmoGroup.children) {
            // Arrow highlighting
            if (child.userData.gizmoAxis && axes.includes(child.userData.gizmoAxis)) {
                const color = highlighted ? DataAnalysisPanel._HOVER_COLOR : child.userData.baseColor;
                child.setColor(new THREE.Color(color));
            }
            // Plane-handle quad opacity
            if (child.userData.gizmoPlane) {
                child.material.opacity = highlighted && child.userData.gizmoPlane === axis ? 0.3 : 0.08;
            }
        }
    }

    /** Convert a world position to geographic coordinates.
     *  Uses the gizmo position (what the user sees) if no explicit pos given. */
    _posToGeo(worldPos) {
        const APP = this.APP;
        const pos = worldPos || this._gizmoGroup?.position || this._selectedSting?.entry;
        if (!pos) return { lon: 0, lat: 0, depthKm: 0 };

        // S8.2: resolve the selected sting's own dataset/slot so the label
        // reflects that dataset's mesh scale and depth levels. Falls back to
        // the active slot when no sting is selected (e.g. hover-mode readouts).
        const selectedId = this._selectedSting?.volumeDatasetId;
        const ds = APP.projectManager?.getDataset?.(selectedId || APP.volumeRenderer?._activeDatasetId);

        if (APP.currentProjection === 'spherical') {
            const r = pos.length();
            return {
                lon: (Math.atan2(pos.x, pos.z) * 180) / Math.PI,
                lat: (Math.asin(Math.max(-1, Math.min(1, pos.y / r))) * 180) / Math.PI,
                // Shell fraction (outer r = 1 holds the shallowest level, as
                // in sampleShell) to the depth of that layer.
                depthKm: volumeDepthKm(ds, (1.0 - r) / (1.0 - INNER_RADIUS)),
            };
        }
        // Planar: world → local → texture UV → geographic
        const slot = selectedId ? APP.volumeRenderer?._datasetSlots?.get?.(selectedId) : null;
        const mesh = slot?.meshPlanar || APP.volumeRenderer?.meshPlanar;
        if (!mesh) return { lon: 0, lat: 0, depthKm: 0 };
        mesh.updateWorldMatrix(true, false); // ensure matrix is current during drag
        const inv = this._invMatrix.copy(mesh.matrixWorld).invert();
        const local = pos.clone().applyMatrix4(inv);
        // Box local coords: [-0.5, 0.5]³ → UV [0, 1]
        const u = local.x + 0.5,
            v = local.y + 0.5,
            w = local.z + 0.5;
        const sr = APP.viewportManager?.sourceRegion;
        if (!sr || !APP.xToLon) return { lon: 0, lat: 0, depthKm: 0 };
        const lonMin = APP.xToLon(sr.offsetX);
        const lonMax = APP.xToLon(sr.offsetX + sr.sizeX - 1);
        const latMax = APP.yToLat(sr.offsetY);
        const latMin = APP.yToLat(sr.offsetY + sr.sizeY - 1);
        // Depth of the layer at w (texture Z is in level space, like the
        // ruler); negative = above the volume's surface level.
        return {
            lon: lonMin + u * (lonMax - lonMin),
            lat: latMax - v * (latMax - latMin),
            depthKm: volumeDepthKm(ds, w),
        };
    }

    /** Show/update a floating geo-coordinate label near the gizmo */
    _showGeoLabel(axis) {
        if (!this._geoLabelDiv) {
            this._geoLabelDiv = document.createElement('div');
            this._geoLabelDiv.style.cssText =
                'position:fixed; pointer-events:none; z-index:10001; ' +
                'font-family:"Play",monospace; font-size:11px; padding:3px 8px; ' +
                'border-radius:4px; white-space:nowrap;';
            document.body.appendChild(this._geoLabelDiv);
        }
        const geo = this._posToGeo();
        const axisInfo = {
            x: {
                value: geo.lon,
                fmt: (v) => Math.abs(v).toFixed(3) + '°' + (v >= 0 ? 'E' : 'W'),
                bg: 'rgba(255,68,68,0.85)',
                color: '#fff',
                label: 'Lon',
            },
            z: {
                value: geo.lat,
                fmt: (v) => Math.abs(v).toFixed(3) + '°' + (v >= 0 ? 'N' : 'S'),
                bg: 'rgba(68,136,255,0.85)',
                color: '#fff',
                label: 'Lat',
            },
            y: {
                value: -geo.depthKm, // elevation: positive = above surface, negative = below
                fmt: (v) => {
                    if (v >= 0) return 'Altitude: ' + v.toFixed(1) + ' km';
                    return 'Depth: ' + (-v).toFixed(1) + ' km';
                },
                bg: 'rgba(68,255,68,0.85)',
                color: '#111',
                label: '', // label embedded in fmt
            },
        };
        // Support plane identifiers ('xy','xz','yz') — show both axis values
        if (axis.length === 2) {
            const a = axisInfo[axis[0]],
                b = axisInfo[axis[1]];
            if (!a || !b) return;
            this._geoLabelDiv.style.background = 'rgba(40,40,60,0.9)';
            this._geoLabelDiv.style.color = '#fff';
            const aStr = a.label ? `${a.label}: ${a.fmt(a.value)}` : a.fmt(a.value);
            const bStr = b.label ? `${b.label}: ${b.fmt(b.value)}` : b.fmt(b.value);
            this._geoLabelDiv.textContent = `${aStr}  ${bStr}`;
        } else {
            const info = axisInfo[axis];
            if (!info) return;
            this._geoLabelDiv.style.background = info.bg;
            this._geoLabelDiv.style.color = info.color;
            this._geoLabelDiv.textContent = info.label
                ? `${info.label}: ${info.fmt(info.value)}`
                : info.fmt(info.value);
        }
        this._geoLabelDiv.style.display = 'block';

        // Position near the gizmo in screen space
        const g = this._gizmoGroup;
        if (g && this.APP.camera && this.APP.renderer) {
            const screenPos = g.position.clone().project(this.APP.camera);
            const canvas = this.APP.renderer.domElement;
            const cx = (screenPos.x * 0.5 + 0.5) * canvas.clientWidth + canvas.getBoundingClientRect().left;
            const cy = (-screenPos.y * 0.5 + 0.5) * canvas.clientHeight + canvas.getBoundingClientRect().top;
            this._geoLabelDiv.style.left = cx + 20 + 'px';
            this._geoLabelDiv.style.top = cy - 10 + 'px';
        }
    }

    _removeGeoLabel() {
        if (this._geoLabelDiv) {
            this._geoLabelDiv.remove();
            this._geoLabelDiv = null;
        }
    }

    /** Pointermove (no drag): detect arrow or plane-handle hover for highlight + geo label */
    _handleGizmoHover = (e) => {
        if (this._drag.active || !this._gizmoGroup || !this._selectedSting) return;
        if (!this._updateMouseNDC(e)) return;

        this._raycaster.setFromCamera(this._mouse, this.APP.camera);
        const targets = [];
        this._gizmoGroup.traverse((c) => {
            if (c.isMesh || c.isLine) targets.push(c);
        });
        this._raycaster.params.Line.threshold = 0.15 * this._gizmoGroup.scale.x;
        const hits = this._raycaster.intersectObjects(targets, false);

        // Determine hit: scan all hits for plane-handle first, then fall back to axis
        let hitId = null;
        for (const h of hits) {
            if (h.object.userData.gizmoPlane) {
                hitId = h.object.userData.gizmoPlane;
                break;
            }
        }
        if (!hitId) {
            for (const h of hits) {
                if (h.object.userData.gizmoAxis) {
                    hitId = h.object.userData.gizmoAxis;
                    break;
                }
            }
        }
        const canvas = this.APP.renderer?.domElement;

        if (hitId !== this._hoveredAxis) {
            // Unhighlight previous
            if (this._hoveredAxis) this._setArrowHighlight(this._hoveredAxis, false);
            this._hoveredAxis = hitId;
            // Highlight new + cursor
            if (hitId) {
                this._setArrowHighlight(hitId, true);
                if (hitId.length === 1) this._showGeoLabel(hitId);
                else this._removeGeoLabel();
                if (canvas) canvas.style.cursor = 'pointer';
            } else {
                this._removeGeoLabel();
                if (canvas) canvas.style.cursor = '';
            }
        } else if (hitId && hitId.length === 1) {
            this._showGeoLabel(hitId);
        }
    };

    /** Mousedown on canvas: check if a gizmo arrow or plane-handle was hit */
    _handleGizmoDown(e) {
        if (!this._gizmoGroup || !this._selectedSting) return;
        if (!this._updateMouseNDC(e)) return;

        this._raycaster.setFromCamera(this._mouse, this.APP.camera);
        const targets = [];
        this._gizmoGroup.traverse((c) => {
            if (c.isMesh || c.isLine) targets.push(c);
        });
        this._raycaster.params.Line.threshold = 0.15 * this._gizmoGroup.scale.x;
        const hits = this._raycaster.intersectObjects(targets, false);
        if (hits.length === 0) return;

        // Determine hit: scan all hits for plane-handle first, then fall back to axis
        let hitId = null;
        for (const h of hits) {
            if (h.object.userData.gizmoPlane) {
                hitId = h.object.userData.gizmoPlane;
                break;
            }
        }
        if (!hitId) {
            for (const h of hits) {
                if (h.object.userData.gizmoAxis) {
                    hitId = h.object.userData.gizmoAxis;
                    break;
                }
            }
        }
        if (!hitId) return;

        e.stopPropagation();
        e.preventDefault();

        const isPlane = hitId.length === 2; // 'xy','xz','yz'
        let planeNormal;

        if (isPlane) {
            // Plane-handle: normal is the axis NOT in the pair
            const third = ['x', 'y', 'z'].find((a) => !hitId.includes(a));
            planeNormal =
                third === 'x'
                    ? new THREE.Vector3(1, 0, 0)
                    : third === 'y'
                      ? new THREE.Vector3(0, 1, 0)
                      : new THREE.Vector3(0, 0, 1);
        } else {
            // Single axis: compute a drag plane containing the axis, facing the camera
            const axisDir =
                hitId === 'x'
                    ? new THREE.Vector3(1, 0, 0)
                    : hitId === 'y'
                      ? new THREE.Vector3(0, 1, 0)
                      : new THREE.Vector3(0, 0, 1);
            const camDir = new THREE.Vector3()
                .subVectors(this.APP.camera.position, this._gizmoGroup.position)
                .normalize();
            planeNormal = new THREE.Vector3().crossVectors(axisDir, camDir).cross(axisDir).normalize();
            if (planeNormal.lengthSq() < 0.001) planeNormal = camDir.clone();
        }

        const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(planeNormal, this._gizmoGroup.position);

        // Highlight the dragged arrow(s)
        this._setArrowHighlight(hitId, true);
        this._hoveredAxis = hitId;

        // Record drag start state
        this._drag.active = true;
        this._drag.axisName = hitId; // 'x','y','z','xy','xz','yz'
        this._drag.isPlane = isPlane;
        this._drag.axis = isPlane ? null : planeNormal; // single-axis: used for projection
        this._drag.plane = plane;
        this._raycaster.ray.intersectPlane(plane, this._drag.startPoint);
        this._drag.startEntry.copy(this._selectedSting.entry);
        this._drag.startExit.copy(this._selectedSting.exit);

        this._draggingSting = this._selectedSting;

        if (this.APP.controls) this.APP.controls.enabled = false;

        const canvas = this.APP.renderer.domElement;
        canvas.style.cursor = 'grabbing';
        canvas.addEventListener('pointermove', this._onGizmoDrag);
        canvas.addEventListener('pointerup', this._onGizmoUp);
        canvas.setPointerCapture(e.pointerId);
    }

    /** Mousemove during gizmo drag: translate sting along axis or plane */
    _handleGizmoDrag(e) {
        if (!this._drag.active || !this._selectedSting) return;
        if (!this._updateMouseNDC(e)) return;

        this._raycaster.setFromCamera(this._mouse, this.APP.camera);
        if (!this._raycaster.ray.intersectPlane(this._drag.plane, this._tmpPlaneHit)) return;

        const delta = new THREE.Vector3().subVectors(this._tmpPlaneHit, this._drag.startPoint);
        let offset;
        if (this._drag.isPlane) {
            // Planar drag: full delta on the constraint plane (already projected by plane intersection)
            offset = delta;
        } else {
            // Single-axis drag: project delta onto the axis direction
            const axisName = this._drag.axisName;
            const axisDir =
                axisName === 'x'
                    ? new THREE.Vector3(1, 0, 0)
                    : axisName === 'y'
                      ? new THREE.Vector3(0, 1, 0)
                      : new THREE.Vector3(0, 0, 1);
            const axisDist = delta.dot(axisDir);
            offset = axisDir.multiplyScalar(axisDist);
        }

        // Update sting position
        const sting = this._selectedSting;
        sting.entry.copy(this._drag.startEntry).add(offset);
        sting.exit.copy(this._drag.startExit).add(offset);

        // Rebuild line geometry + label (updates sting.lineOrigin)
        this._buildStingMeshes(sting);

        // Update gizmo position to line origin
        this._gizmoGroup.position.copy(sting.lineOrigin);

        // Re-sample volume at new position and update graph
        const result = this._sampleVolumeAtRay(sting.entry, sting.exit, sting);
        if (result) {
            sting.samples = result.samples;
            sting.unit = result.unit;
            sting.dataType = result.dataType;
        }
        this._drawGraph();

        // Update geo label with new position
        if (this._drag.axisName) this._showGeoLabel(this._drag.axisName);
    }

    /** Mouseup: end gizmo drag */
    _handleGizmoUp(e) {
        if (!this._drag.active) return;
        // Unhighlight dragged arrow + hide geo label
        if (this._drag.axisName) this._setArrowHighlight(this._drag.axisName, false);
        this._hoveredAxis = null;
        this._removeGeoLabel();

        this._drag.active = false;
        this._draggingSting = null; // revert curve to solid color

        // Re-enable orbit controls + restore cursor
        if (this.APP.controls) this.APP.controls.enabled = true;

        const canvas = this.APP.renderer?.domElement;
        if (canvas) {
            canvas.style.cursor = '';
            canvas.removeEventListener('pointermove', this._onGizmoDrag);
            canvas.removeEventListener('pointerup', this._onGizmoUp);
            canvas.releasePointerCapture(e.pointerId);
        }
        this._drawGraph(); // redraw with solid color now that drag ended
        log.info(`Translation complete for ${this._selectedSting?.name}`);
    }

    /* ================================================================
     * Re-sample Volume at Explicit World-Space Ray
     * ================================================================ */

    _sampleVolumeAtRay(entry, exit, sting) {
        const APP = this.APP;
        // Use TS mesh/texture if the sting was created on the TS volume
        const isTS = sting?.dataType === 'TS Water Column';

        // S8.2: if the sting was pinned on a specific volumetric slot
        // (e.g. NCOM when Spakman is also visible), re-sample that
        // slot's texture + mesh rather than the currently-active slot's.
        // Falls back to the active slot when volumeDatasetId is missing
        // (pre-S8.2 sting) or the slot has since been unregistered.
        let tex,
            targetMesh = null;
        if (isTS) {
            tex = APP._tsTexture;
            targetMesh = APP._tsMesh;
        } else if (sting?.volumeDatasetId) {
            const slot = APP.volumeRenderer?._datasetSlots?.get?.(sting.volumeDatasetId);
            if (slot) {
                const isSph = APP.currentProjection === 'spherical';
                tex = isSph ? slot.sphericalTex || slot.planarTex : slot.planarTex;
                targetMesh = isSph ? slot.meshSpherical : slot.meshPlanar;
            } else {
                tex = APP.volumeRenderer?.volumeTexture;
            }
        } else {
            tex = APP.volumeRenderer?.volumeTexture;
        }
        if (!tex?.image?.data) return null;

        const data = tex.image.data;
        const W = tex.image.width,
            H = tex.image.height,
            D = tex.image.depth;
        const isSph = !isTS && APP.currentProjection === 'spherical';
        const vr = isTS
            ? {
                  unit: APP._tsMeta?.temperature?.unit || '°C',
                  min: APP._tsMeta?.temperature?.normMin ?? 0,
                  max: APP._tsMeta?.temperature?.normMax ?? 1,
              }
            : getVolumeUnitInfo(APP);
        const numSamples = Math.max(D, 32);
        const samples = [];

        if (isSph) {
            const outerR = 1.0,
                innerR = INNER_RADIUS,
                rRange = outerR - innerR;
            for (let i = 0; i < numSamples; i++) {
                const t = i / (numSamples - 1);
                const px = entry.x + (exit.x - entry.x) * t;
                const py = entry.y + (exit.y - entry.y) * t;
                const pz = entry.z + (exit.z - entry.z) * t;
                const r = Math.sqrt(px * px + py * py + pz * pz);
                if (r < innerR || r > outerR) continue;
                const lon = Math.atan2(px, pz);
                const lat = Math.asin(Math.max(-1, Math.min(1, py / r)));
                const u = (lon + Math.PI) / (2 * Math.PI);
                const v = 0.5 - lat / Math.PI;
                const w = (outerR - r) / rRange;
                if (u < 0 || u > 1 || v < 0 || v > 1 || w < 0 || w > 1) continue;
                const ix = Math.min(Math.floor(u * W), W - 1);
                const iy = Math.min(Math.floor(v * H), H - 1);
                const iz = Math.min(Math.floor(w * D), D - 1);
                const norm = data[iz * W * H + iy * W + ix];
                samples.push({ depth: t, value: normToPhysical(norm, vr), norm, u, v, w });
            }
        } else {
            const mesh = targetMesh || APP.volumeRenderer?.meshPlanar;
            if (!mesh) return null;
            const inv = this._invMatrix.copy(mesh.matrixWorld).invert();
            const le = this._tmpEntry.copy(entry).applyMatrix4(inv);
            const lx = this._tmpExit.copy(exit).applyMatrix4(inv);
            const uvEx = le.x + 0.5,
                uvEy = le.y + 0.5,
                uvEz = le.z + 0.5;
            const uvXx = lx.x + 0.5,
                uvXy = lx.y + 0.5,
                uvXz = lx.z + 0.5;
            for (let i = 0; i < numSamples; i++) {
                const t = i / (numSamples - 1);
                const u = uvEx + (uvXx - uvEx) * t;
                const v = uvEy + (uvXy - uvEy) * t;
                const w = uvEz + (uvXz - uvEz) * t;
                if (u < 0 || u > 1 || v < 0 || v > 1 || w < 0 || w > 1) continue;
                const ix = Math.min(Math.floor(u * W), W - 1);
                const iy = Math.min(Math.floor(v * H), H - 1);
                const iz = Math.min(Math.floor(w * D), D - 1);
                const norm = data[iz * W * H + iy * W + ix];
                samples.push({ depth: t, value: normToPhysical(norm, vr), norm, u, v, w });
            }
        }

        if (samples.length === 0) return null;
        return { samples, unit: vr.unit, dataType: isTS ? 'TS Water Column' : 'Volume' };
    }

    /* ================================================================
     * Re-sample stings when texture data changes (e.g., timeline animation)
     * ================================================================ */

    /** Called externally when a volume texture updates (e.g., TS frame change).
     *  Re-samples all stings whose dataType matches and redraws the graph. */
    resampleStings(dataType) {
        let changed = false;
        for (const sting of this._stings) {
            if (sting.dataType !== dataType) continue;
            const result = this._sampleVolumeAtRay(sting.entry, sting.exit, sting);
            if (result) {
                sting.samples = result.samples;
                sting.unit = result.unit;
                changed = true;
            }
        }
        if (changed) this._drawGraph();
    }

    /** Rebuild TS sting visuals when the mesh transform changes (e.g., height exaggeration).
     *  Recalculates entry/exit from the mesh's current bounding box. */
    rebuildTSStings() {
        const mesh = this.APP._tsMesh;
        if (!mesh) return;
        mesh.updateWorldMatrix(true, false);
        // Compute world-space top and bottom center of the box
        const topLocal = new THREE.Vector3(0, 0, -0.5); // box top in local (before rotation)
        const botLocal = new THREE.Vector3(0, 0, 0.5); // box bottom in local
        const topWorld = topLocal.applyMatrix4(mesh.matrixWorld);
        const botWorld = botLocal.applyMatrix4(mesh.matrixWorld);

        let changed = false;
        for (const sting of this._stings) {
            if (sting.dataType !== 'TS Water Column') continue;
            sting.entry.copy(topWorld);
            sting.exit.copy(botWorld);
            sting.rayDir.subVectors(botWorld, topWorld).normalize();
            this._buildStingMeshes(sting);
            const result = this._sampleVolumeAtRay(sting.entry, sting.exit, sting);
            if (result) {
                sting.samples = result.samples;
                sting.unit = result.unit;
            }
            // Update gizmo if this sting is selected
            if (this._selectedSting === sting && this._gizmoGroup) {
                this._gizmoGroup.position.copy(sting.lineOrigin);
            }
            changed = true;
        }
        if (changed) this._drawGraph();
    }

    /** Sync the Visualization Controls Interpolation dropdown to match the probe checkbox */
    _syncTSInterpolationDropdown(mode) {
        const APP = this.APP;
        const ds = APP.tsDatasetId ? APP.projectManager?.getDataset(APP.tsDatasetId) : null;
        if (ds) ds.visualization.renderMode = mode;
        // Update the dropdown via ControlPanel's control registry
        const ctrl = APP.controlPanel?.controls?.get('Interpolation');
        if (ctrl?.update) ctrl.update(mode);
    }

    /* ================================================================
     * Clear All Stings
     * ================================================================ */

    clearStings() {
        this._deselectSting();
        if (this._stingGroup) {
            while (this._stingGroup.children.length > 0) {
                const child = this._stingGroup.children[0];
                if (child.geometry) child.geometry.dispose();
                if (child.material) child.material.dispose();
                // CSS2DObject: remove label div
                if (child.element) child.element.remove();
                this._stingGroup.remove(child);
            }
        }
        this._stings = [];
        this._stingColorIdx = 0;
        this._infoLabel.textContent = 'Stings: 0';
        this._drawGraph();
        log.info('All stings cleared');
    }

    /* ================================================================
     * Canvas Graph Drawing
     * ================================================================ */

    _resizeCanvas() {
        if (this.element.style.display === 'none') return;
        const rect = this.canvas.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        this.canvas.width = rect.width * window.devicePixelRatio;
        this.canvas.height = rect.height * window.devicePixelRatio;
        this.ctx.scale(window.devicePixelRatio, window.devicePixelRatio);
        this._drawGraph();
    }

    _drawGraph() {
        const ctx = this.ctx;
        const rect = this.canvas.getBoundingClientRect();
        const w = rect.width;
        const h = rect.height;
        if (w <= 0 || h <= 0) return;

        // Clear
        ctx.clearRect(0, 0, w, h);
        ctx.fillStyle = 'rgba(15, 15, 25, 0.3)';
        ctx.fillRect(0, 0, w, h);

        // Gather all data sets to draw
        const allSets = [];

        for (const sting of this._stings) {
            allSets.push({
                samples: sting.samples,
                color: sting === this._draggingSting ? null : sting.color, // gradient during drag
                alpha: sting === this._draggingSting ? 1.0 : 0.6,
                name: sting.name,
                unit: sting.unit,
                depthRange: sting.depthRange || null,
                dataType: sting.dataType,
            });
        }

        if (this._hoverSamples) {
            allSets.push({
                samples: this._hoverSamples.samples,
                color: null,
                alpha: 1.0,
                name: 'Live',
                unit: this._hoverSamples.unit,
                dataType: this._hoverSamples.dataType,
            });
        }

        if (allSets.length === 0) {
            ctx.fillStyle = '#555';
            ctx.font = '11px Play, monospace';
            ctx.textAlign = 'center';
            ctx.fillText('Activate probe and hover over data', w / 2, h / 2);
            return;
        }

        // Compute global value range (physical units) across all sets
        let globalMin = Infinity,
            globalMax = -Infinity;
        let displayUnit = allSets[0].unit;
        for (const set of allSets) {
            for (const s of set.samples) {
                if (isFinite(s.value)) {
                    globalMin = Math.min(globalMin, s.value);
                    globalMax = Math.max(globalMax, s.value);
                }
            }
        }
        if (!isFinite(globalMin)) return;

        // Add 5% padding so curves don't touch edges
        const rawRange = globalMax - globalMin || 1;
        const pad5 = rawRange * 0.05;
        globalMin -= pad5;
        globalMax += pad5;
        const valRange = globalMax - globalMin;

        // Layout
        const pad = { left: 50, right: 14, top: 14, bottom: 22 };
        const gw = w - pad.left - pad.right;
        const gh = h - pad.top - pad.bottom;

        // Y-axis labels (physical units)
        ctx.fillStyle = '#666';
        ctx.font = '9px Play, monospace';
        ctx.textAlign = 'right';
        ctx.fillText(formatValue(globalMax, displayUnit), pad.left - 4, pad.top + 8);
        ctx.fillText(formatValue(globalMin, displayUnit), pad.left - 4, pad.top + gh);
        ctx.fillText(formatValue((globalMax + globalMin) / 2, displayUnit), pad.left - 4, pad.top + gh / 2 + 3);

        // X-axis labels — use physical depth range if available from any sting
        const dr = allSets[0]?.depthRange;
        ctx.textAlign = 'center';
        if (dr) {
            ctx.fillText(`${dr.surfaceDepth}${dr.unit}`, pad.left, h - 4);
            ctx.fillText('depth', pad.left + gw / 2, h - 4);
            ctx.fillText(`${dr.bottomDepth}${dr.unit}`, pad.left + gw, h - 4);
        } else {
            ctx.fillText('0', pad.left, h - 4);
            ctx.fillText('depth', pad.left + gw / 2, h - 4);
            ctx.fillText('1', pad.left + gw, h - 4);
        }

        // Grid lines
        ctx.strokeStyle = 'rgba(79,195,247,0.1)';
        ctx.setLineDash([2, 3]);
        for (let i = 0; i <= 4; i++) {
            const y = pad.top + (i / 4) * gh;
            ctx.beginPath();
            ctx.moveTo(pad.left, y);
            ctx.lineTo(pad.left + gw, y);
            ctx.stroke();
        }
        ctx.setLineDash([]);

        // Axis lines
        ctx.strokeStyle = '#444466';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(pad.left, pad.top);
        ctx.lineTo(pad.left, pad.top + gh);
        ctx.lineTo(pad.left + gw, pad.top + gh);
        ctx.stroke();

        // R7: read the volume threshold range so we can dim out-of-range segments.
        // Probe graph now matches what the raymarcher actually renders.
        const vr = this.APP?.volumeRenderer;
        const rangeMin = vr?.params?.rangeMin ?? 0.0;
        const rangeMax = vr?.params?.rangeMax ?? 1.0;
        const thresholdActive = rangeMin > 0.0 || rangeMax < 1.0;
        const inRange = (s) => s.norm >= rangeMin && s.norm <= rangeMax;

        // Threshold reference lines for Volume sets
        if (thresholdActive && allSets.some((s) => s.dataType === 'Volume')) {
            const volSet = allSets.find((s) => s.dataType === 'Volume');
            let minPhys = null,
                maxPhys = null;
            for (const s of volSet.samples) {
                const r = s.norm;
                if (Math.abs(r - rangeMin) < 0.02 && minPhys === null) minPhys = s.value;
                if (Math.abs(r - rangeMax) < 0.02 && maxPhys === null) maxPhys = s.value;
            }
            // Fall back to linear interp between min/max samples
            if (minPhys === null || maxPhys === null) {
                let lo = Infinity,
                    hi = -Infinity,
                    loNorm = 0,
                    hiNorm = 1;
                for (const s of volSet.samples) {
                    if (s.value < lo) {
                        lo = s.value;
                        loNorm = s.norm;
                    }
                    if (s.value > hi) {
                        hi = s.value;
                        hiNorm = s.norm;
                    }
                }
                if (hiNorm !== loNorm) {
                    const slope = (hi - lo) / (hiNorm - loNorm);
                    if (minPhys === null) minPhys = lo + slope * (rangeMin - loNorm);
                    if (maxPhys === null) maxPhys = lo + slope * (rangeMax - loNorm);
                }
            }
            const drawRefLine = (phys, label) => {
                if (phys === null || !isFinite(phys)) return;
                const y = pad.top + gh - ((phys - globalMin) / valRange) * gh;
                if (y < pad.top || y > pad.top + gh) return;
                ctx.strokeStyle = 'rgba(79,195,247,0.35)';
                ctx.setLineDash([4, 4]);
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.moveTo(pad.left, y);
                ctx.lineTo(pad.left + gw, y);
                ctx.stroke();
                ctx.fillStyle = 'rgba(79,195,247,0.7)';
                ctx.font = '9px Play, monospace';
                ctx.textAlign = 'right';
                ctx.fillText(label, pad.left + gw - 4, y - 2);
            };
            drawRefLine(minPhys, 'thr min');
            drawRefLine(maxPhys, 'thr max');
            ctx.setLineDash([]);
        }

        // Draw each data set
        for (const set of allSets) {
            const { samples, color, alpha, name, unit, depthRange, dataType } = set;
            const applyThreshold = thresholdActive && dataType === 'Volume';
            const gradTex = this.APP?.gradientTexture;
            // Use gradient for: live hover (color===null), drag, or TS stings (always gradient)
            const useGradient = (!color || depthRange) && gradTex;

            ctx.globalAlpha = alpha;

            // Track last point for label placement
            let lastX = 0,
                lastY = 0;

            // Stepped mode for TS datasets when linear interpolation is off
            const stepped = depthRange && !this._tsLinearInterp;

            if (useGradient && samples.length > 1) {
                // Gradient-colored segments
                for (let i = 0; i < samples.length - 1; i++) {
                    const s0 = samples[i];
                    const s1 = samples[i + 1];
                    const x0 = pad.left + s0.depth * gw;
                    const y0 = pad.top + gh - ((s0.value - globalMin) / valRange) * gh;
                    const x1 = pad.left + s1.depth * gw;
                    const y1 = pad.top + gh - ((s1.value - globalMin) / valRange) * gh;

                    const gc = sampleGradient(gradTex, s0.norm);
                    ctx.strokeStyle = `rgb(${gc.r},${gc.g},${gc.b})`;
                    ctx.lineWidth = 2;
                    const bothInside = !applyThreshold || (inRange(s0) && inRange(s1));
                    ctx.globalAlpha = bothInside ? alpha : alpha * 0.25;
                    ctx.setLineDash(bothInside ? [] : [3, 3]);
                    ctx.beginPath();
                    ctx.moveTo(x0, y0);
                    if (stepped) {
                        ctx.lineTo(x1, y0);
                        ctx.lineTo(x1, y1);
                    } else ctx.lineTo(x1, y1);
                    ctx.stroke();
                    lastX = x1;
                    lastY = y1;
                }
                ctx.setLineDash([]);
                ctx.globalAlpha = alpha;
            } else if (applyThreshold) {
                // Solid color with per-segment strokes so out-of-range portions dim/dash
                ctx.strokeStyle = color || '#aaa';
                ctx.lineWidth = 1.5;
                let prevY = 0;
                for (let i = 0; i < samples.length - 1; i++) {
                    const s0 = samples[i];
                    const s1 = samples[i + 1];
                    const x0 = pad.left + s0.depth * gw;
                    const y0 = pad.top + gh - ((s0.value - globalMin) / valRange) * gh;
                    const x1 = pad.left + s1.depth * gw;
                    const y1 = pad.top + gh - ((s1.value - globalMin) / valRange) * gh;
                    const bothInside = inRange(s0) && inRange(s1);
                    ctx.globalAlpha = bothInside ? alpha : alpha * 0.25;
                    ctx.setLineDash(bothInside ? [] : [3, 3]);
                    ctx.beginPath();
                    ctx.moveTo(x0, y0);
                    if (stepped) {
                        ctx.lineTo(x1, y0);
                        ctx.lineTo(x1, y1);
                    } else ctx.lineTo(x1, y1);
                    ctx.stroke();
                    lastX = x1;
                    lastY = y1;
                    prevY = y1;
                }
                ctx.setLineDash([]);
                ctx.globalAlpha = alpha;
            } else {
                // Solid color line (pinned stings) — fast single-stroke path
                ctx.strokeStyle = color || '#aaa';
                ctx.lineWidth = 1.5;
                ctx.beginPath();
                for (let i = 0; i < samples.length; i++) {
                    const s = samples[i];
                    const x = pad.left + s.depth * gw;
                    const y = pad.top + gh - ((s.value - globalMin) / valRange) * gh;
                    if (i === 0) ctx.moveTo(x, y);
                    else if (stepped) {
                        ctx.lineTo(x, prevY);
                        ctx.lineTo(x, y);
                    } else ctx.lineTo(x, y);
                    lastX = x;
                    lastY = y;
                    var prevY = y;
                }
                ctx.stroke();
            }

            // ── Curve label ("Sting N") near the end of the curve ──
            if (name && name !== 'Live') {
                ctx.globalAlpha = Math.min(alpha + 0.3, 1.0);
                ctx.font = '10px Play, monospace';
                ctx.fillStyle = color || '#aaa';
                ctx.textAlign = 'right';
                // Offset label slightly above the last point
                const ly = Math.max(pad.top + 10, lastY - 6);
                ctx.fillText(name, lastX - 2, ly);
            }

            ctx.globalAlpha = 1.0;
        }
    }

    /* ================================================================
     * R4: Context-aware Section Visibility
     * ================================================================ */

    /**
     * Compute which analysis sections apply to the currently-active dataset
     * (or group). For a multi-child group, capabilities are the union of
     * children — a TS-only group supports both probe and MHW; a group that
     * mixes TS with unsupported types still supports whatever its TS children
     * need.
     * @returns {{probe: boolean, mhw: boolean}}
     */
    _computeSectionVisibility() {
        // Use the imported singleton — APP.projectManager is unreliably populated.
        const pm = projectManager;
        if (!pm) return { probe: false, mhw: false };

        const collect = (ids) => {
            const specs = new Set();
            for (const id of ids) {
                const ds = pm.getDataset(id);
                if (ds?.dataSpec) specs.add(ds.dataSpec);
            }
            return specs;
        };

        let specs;
        if (pm.activeGroupId && Array.isArray(pm.activeGroupChildren) && pm.activeGroupChildren.length) {
            specs = collect(pm.activeGroupChildren);
        } else if (pm.activeDatasetId) {
            specs = collect([pm.activeDatasetId]);
        } else {
            specs = new Set();
        }

        let probe = false;
        for (const s of specs) {
            if (typeRegistry.get(s)?.probe) probe = true;
        }

        // MHW folder visibility: driven by source-specific marineHeatwave metadata
        const eligibility = this._resolveMHWEligibility();
        const mhw = eligibility.applicable;

        return { probe, mhw };
    }

    /**
     * Resolve MHW eligibility for the currently selected dataset.
     * Checks source-specific marineHeatwave metadata (variable, units, source
     * provenance) rather than generic DataSpec type.
     *
     * Three states: not-applicable, eligible-but-missing-required-inputs, ready.
     * In this slice NO source has validated ready inputs.
     *
     * @returns {{applicable:boolean, eligible:boolean, ready:boolean, reason:string,
     *            datasetId:string|null, stationEntry:object|null,
     *            variable:string, units:string, source:string}}
     */
    _resolveMHWEligibility() {
        const pm = projectManager;
        if (!pm) return { applicable: false, reason: 'No project manager' };

        // Group mode: inspect children for marine-temperature presence
        if (pm.activeGroupId && Array.isArray(pm.activeGroupChildren) && pm.activeGroupChildren.length > 1) {
            let hasMarineTemp = false;
            for (const childId of pm.activeGroupChildren) {
                const cds = pm.getDataset(childId);
                if (!cds) continue;
                const mhw = cds.dataMetadata?.marineHeatwave;
                if (mhw?.applicable && (mhw.variable === 'temperature' || mhw.variable === 'thetao')) {
                    hasMarineTemp = true;
                    break;
                }
            }
            if (!hasMarineTemp) {
                return { applicable: false, reason: 'No marine temperature child in group' };
            }
            return {
                applicable: true,
                eligible: false,
                ready: false,
                reason: 'Select a single marine temperature layer. Group pools different stations, losing local ownership.',
                datasetId: null,
                stationEntry: null,
            };
        }

        // Resolve the selected dataset ID at every call — never cache
        const dsId = pm.activeDatasetId || (pm.activeGroupChildren?.length === 1 ? pm.activeGroupChildren[0] : null);
        if (!dsId) return { applicable: false, reason: 'No dataset selected' };

        const ds = pm.getDataset(dsId);
        if (!ds) return { applicable: false, reason: 'Dataset not found' };

        const mhwMeta = ds.dataMetadata?.marineHeatwave;

        // Legacy TS_WATER_COLUMN without marineHeatwave metadata
        if (!mhwMeta) {
            if (ds.dataSpec === DataSpec.TS_WATER_COLUMN) {
                const st = this.APP.tsRenderer?.stations[dsId] || null;
                return {
                    applicable: true,
                    eligible: true,
                    ready: false,
                    reason: 'No marine heatwave readiness metadata on legacy TS source. Computation BLOCKED.',
                    datasetId: dsId,
                    stationEntry: st,
                };
            }
            return { applicable: false, reason: 'Not a marine temperature source' };
        }

        if (!mhwMeta.applicable) {
            return { applicable: false, reason: mhwMeta.reason || 'Not applicable' };
        }

        // TS station: require ts-station adapter + temperature variable
        if (ds.dataSource?.type === 'ts-station') {
            const st = this.APP.tsRenderer?.stations[dsId] || null;
            return {
                applicable: true,
                eligible: true,
                ready: false, // Always false -- no validated baseline/observation path
                reason: mhwMeta.reason || 'No documented daily preparation and aligned seasonal baseline.',
                datasetId: dsId,
                stationEntry: st,
                variable: mhwMeta.variable || 'temperature',
                units: mhwMeta.units,
                source: mhwMeta.source,
            };
        }

        // MEDSEA: require medsea-converted adapter + thetao + degC
        if (ds.dataSource?.type === 'tiled-binary' && ds.dataSource?.format === 'medsea-converted') {
            if (mhwMeta.variable !== 'thetao' || mhwMeta.units !== 'degC') {
                return { applicable: false, reason: 'Variable ' + mhwMeta.variable + '/' + mhwMeta.units + ' is not marine temperature' };
            }
            const temporal = mhwMeta.temporalResolution || 'unknown';
            const reason = temporal === 'P1M-m'
                ? 'Monthly: daily persistence cannot be inferred. Seasonal baseline absent.'
                : 'Absent local spatial/depth physical series and aligned seasonal mean/P90. Provenance inconsistency.';
            return {
                applicable: true,
                eligible: true,
                ready: false, // Always false -- no validated inputs
                reason,
                datasetId: dsId,
                stationEntry: null,
                variable: mhwMeta.variable,
                units: mhwMeta.units,
                source: mhwMeta.source,
            };
        }

        // All other source types: not applicable
        return { applicable: false, reason: 'Source type not recognized as marine temperature' };
    }

    /**
     * Apply the computed visibility to the two section folders. Deactivates
     * the probe if it was running while the probe section is hidden, so the
     * user never has an invisible probe sampling in the background.
     */
    _applySectionVisibility() {
        if (!this._probeFolder || !this._mhwFolder) return;
        const { probe, mhw } = this._computeSectionVisibility();
        // Show threshold container only when a folder has actually been built;
        // prevents empty container from appearing before deferred construction.
        const threshold = this._thresholdFolder !== null;

        this._probeFolder.folder.style.display = probe ? '' : 'none';
        this._mhwFolder.folder.style.display = mhw ? '' : 'none';
        if (this._thresholdContainer) {
            this._thresholdContainer.style.display = threshold ? '' : 'none';
        }
        if (this._noToolsPlaceholder) {
            this._noToolsPlaceholder.style.display = probe || mhw || threshold ? 'none' : '';
        }

        if (!probe && this._active) {
            this._toggleProbe();
        }
    }

    /* ================================================================
     * R5: Threshold subfolder hosted in DataAnalysisPanel
     * ================================================================ */

    /**
     * Build (or rebuild) the Threshold subfolder against the currently-active
     * dataset's schema entries that are routed to this panel. The subfolder
     * uses native ControlFolder widgets so VALUE_CHANGE events still drive the
     * volume bridge and the R7 probe-graph clamping listener.
     */
    _rebuildThresholdControls() {
        if (this._disposed || !this._thresholdContainer) return;

        this._teardownThresholdFolder();

        const datasets = this._collectActiveDatasets();
        const ds = datasets.length === 1 ? datasets[0] : null;
        const cp = this.APP?.controlPanel;
        if (!ds || !cp) {
            this._applySectionVisibility();
            return;
        }

        const schema = ds._inferredSchema || ds.getControlSchema?.() || [];
        const entries = schema.filter((e) => e.panel === 'analysis');
        if (entries.length === 0) {
            this._applySectionVisibility();
            return;
        }

        const folder = new ControlFolder(cp, 'Threshold', true);
        this._thresholdContainer.appendChild(folder.element);
        this._thresholdFolder = folder;

        // Section-owned factory keeps _schemaControls isolated from the app's
        // main ControlFactory, so clearSchemaFolders cannot destroy these
        // widgets.  The guarded bridge revokes onChange after generation change.
        const bridge = createBridgeForDataset(this.APP, ds);
        const gen = this._thresholdGeneration;
        const guardedBridge = {
            applyValue: (id, value) => {
                if (gen !== this._thresholdGeneration) return;
                bridge.applyValue(id, value);
            },
            getInitialValue: (id) => bridge.getInitialValue?.(id),
        };
        const sectionFactory = new ControlFactory(cp);
        sectionFactory.buildIntoFolder(entries, ds, guardedBridge, folder);

        // Capture widget references for identity-aware teardown.
        const widgets = new Map();
        for (const [, info] of sectionFactory._schemaControls) {
            const ref = cp.controls.get(info.label);
            if (ref) widgets.set(info.label, ref);
        }
        this._thresholdWidgets = widgets;

        // Hydrate: buildIntoFolder (unlike buildFromSchema) does not push
        // stored visualization values into the renderer, so do it here
        // using the real bridge (not guarded — this runs at current gen).
        for (const entry of entries) {
            const val = sectionFactory._readValue(ds, entry.valueKey, undefined);
            if (val !== undefined) bridge.applyValue(entry.id, val);
        }

        this._applySectionVisibility();
    }

    /**
     * Detach the Threshold subfolder DOM and unregister its widgets from the
     * ControlPanel registry so a subsequent rebuild starts from a clean state.
     */
    _teardownThresholdFolder() {
        const cp = this.APP?.controlPanel;
        // Identity-aware: only delete widgets this section owns; externally
        // replaced controls and unrelated entries are preserved.
        if (cp && this._thresholdWidgets.size > 0) {
            for (const [name, ref] of this._thresholdWidgets) {
                if (cp.controls.get(name) === ref) {
                    cp.controls.delete(name);
                    delete cp.values[name];
                }
            }
        }
        this._thresholdWidgets = new Map();
        if (this._thresholdFolder) {
            // Redirect the retired folder's panel reference so native
            // slider/toggle handlers can no longer write panel.values.
            this._thresholdFolder.panel = { values: {}, controls: new Map() };
            if (this._thresholdFolder.element?.parentNode) {
                this._thresholdFolder.element.parentNode.removeChild(this._thresholdFolder.element);
            }
        }
        this._thresholdFolder = null;
    }

    /**
     * Resolve the list of dataset(s) the panel is currently looking at —
     * either a single active dataset or all children of an active group.
     */
    _collectActiveDatasets() {
        const pm = projectManager;
        if (pm.activeGroupId && Array.isArray(pm.activeGroupChildren) && pm.activeGroupChildren.length) {
            return pm.activeGroupChildren.map((id) => pm.getDataset(id)).filter(Boolean);
        }
        if (pm.activeDatasetId) {
            const ds = pm.getDataset(pm.activeDatasetId);
            return ds ? [ds] : [];
        }
        return [];
    }

    /* ================================================================
     * Collapsible Folder Helper
     * ================================================================ */

    _createFolder(title, parent, expanded = true) {
        const folder = document.createElement('div');
        folder.style.cssText = 'flex-shrink:0;';

        const hdr = document.createElement('div');
        hdr.style.cssText = `
            display:flex; align-items:center; gap:6px;
            padding:5px 10px; cursor:pointer;
            background:rgba(30,30,50,0.6);
            border-bottom:1px solid #333355;
            user-select:none;
        `;
        const arrow = document.createElement('span');
        arrow.textContent = '\u25BE';
        arrow.style.cssText = 'color:#4fc3f7; font-size:10px; transition:transform 0.15s; display:inline-block;';
        if (!expanded) arrow.style.transform = 'rotate(-90deg)';
        const label = document.createElement('span');
        label.textContent = title;
        label.style.cssText = 'color:#aab; font-size:11px; font-weight:bold; letter-spacing:0.3px;';
        hdr.appendChild(arrow);
        hdr.appendChild(label);

        const content = document.createElement('div');
        if (!expanded) content.style.display = 'none';

        hdr.addEventListener('click', () => {
            const hidden = content.style.display === 'none';
            content.style.display = hidden ? '' : 'none';
            arrow.style.transform = hidden ? '' : 'rotate(-90deg)';
            if (hidden) {
                setTimeout(() => {
                    this._resizeCanvas();
                    this._resizeMHWCanvas();
                }, 30);
            }
        });

        folder.appendChild(hdr);
        folder.appendChild(content);
        parent.appendChild(folder);
        return { folder, content, arrow };
    }

    /* ================================================================
     * Canvas Resize Handles
     * ================================================================ */

    /**
     * Wrap a canvas element with top/bottom drag handles for vertical resizing.
     * @param {HTMLCanvasElement} canvas - The canvas to wrap
     * @param {number} minH - Minimum height in px
     * @param {number} maxH - Maximum height in px
     * @returns {HTMLDivElement} Wrapper element to insert into the DOM
     */
    _wrapWithResizeHandles(canvas, minH, maxH) {
        const wrapper = document.createElement('div');
        wrapper.style.cssText = 'position:relative;';

        const makeHandle = (isTop) => {
            const h = document.createElement('div');
            h.style.cssText = `
                height:5px; cursor:ns-resize; background:transparent;
                transition:background 0.12s;
            `;
            h.addEventListener('mouseenter', () => {
                if (!h._dragging) h.style.background = 'rgba(79,195,247,0.25)';
            });
            h.addEventListener('mouseleave', () => {
                if (!h._dragging) h.style.background = 'transparent';
            });

            h.addEventListener('mousedown', (e) => {
                e.preventDefault();
                e.stopPropagation();
                h._dragging = true;
                h.style.background = 'rgba(79,195,247,0.4)';
                const startY = e.clientY;
                const startH = canvas.getBoundingClientRect().height;

                const onMove = (ev) => {
                    const dy = ev.clientY - startY;
                    const newH = isTop
                        ? Math.max(minH, Math.min(maxH, startH - dy))
                        : Math.max(minH, Math.min(maxH, startH + dy));
                    canvas.style.height = newH + 'px';
                };
                const onUp = () => {
                    h._dragging = false;
                    h.style.background = 'transparent';
                    document.removeEventListener('mousemove', onMove);
                    document.removeEventListener('mouseup', onUp);
                };
                document.addEventListener('mousemove', onMove);
                document.addEventListener('mouseup', onUp);
            });
            return h;
        };

        wrapper.appendChild(makeHandle(true));
        wrapper.appendChild(canvas);
        wrapper.appendChild(makeHandle(false));
        return wrapper;
    }

    /* ================================================================
     * Marine Heat Waves Section
     * ================================================================ */

    _buildMHWSection(body) {
        const mhwFolder = this._createFolder('Marine Heat Waves', body, true);
        this._mhwFolder = mhwFolder; // R4: retained for section visibility
        const mc = mhwFolder.content;

        // Depth selector row
        const depthBar = document.createElement('div');
        depthBar.style.cssText = `
            display:flex; align-items:center; gap:6px;
            padding:5px 10px;
            background:rgba(20,20,35,0.5);
            border-bottom:1px solid #333355;
        `;
        const depthLabel = document.createElement('span');
        depthLabel.style.cssText = 'color:#888; font-size:10px;';
        depthLabel.textContent = 'Depth:';
        depthBar.appendChild(depthLabel);

        const depthSelect = document.createElement('select');
        depthSelect.style.cssText = `
            background:rgba(15,15,25,0.9); border:1px solid #4fc3f7;
            color:#ccc; border-radius:3px; padding:2px 6px;
            font-family:inherit; font-size:10px;
            cursor:pointer; flex:1;
        `;
        depthSelect.innerHTML = `
            <option value="avg">All Depths (Average)</option>
            <option value="0">\u22125 m</option>
            <option value="1">\u221210 m</option>
            <option value="2">\u221215 m</option>
            <option value="3">\u221220 m</option>
        `;
        depthBar.appendChild(depthSelect);
        mc.appendChild(depthBar);
        this._mhwDepthSelect = depthSelect;
        depthSelect.addEventListener('change', () => this._drawMHWGraph());

        // MHW Canvas
        const mhwCanvas = document.createElement('canvas');
        mhwCanvas.style.cssText = 'display:block; width:100%; height:200px;';
        mc.appendChild(this._wrapWithResizeHandles(mhwCanvas, 80, 500));
        this._mhwCanvas = mhwCanvas;
        this._mhwCtx = mhwCanvas.getContext('2d');

        // Playhead bar (white semi-transparent, draggable, coupled to Timeline)
        const playhead = document.createElement('div');
        playhead.style.cssText = `
            position:absolute; top:5px; bottom:5px; width:1px;
            background:rgba(255,255,255,0.55); pointer-events:none;
            display:none; z-index:2;
        `;
        // Wider invisible hit area for dragging
        const playheadHit = document.createElement('div');
        playheadHit.style.cssText = `
            position:absolute; top:5px; bottom:5px; width:11px;
            cursor:ew-resize; pointer-events:auto; display:none; z-index:3;
            transform:translateX(-5px);
        `;
        // The wrapper from _wrapWithResizeHandles has position:relative
        const canvasWrapper = mhwCanvas.parentElement;
        canvasWrapper.appendChild(playhead);
        canvasWrapper.appendChild(playheadHit);
        this._mhwPlayhead = playhead;
        this._mhwPlayheadHit = playheadHit;
        this._mhwEpochMin = 0;
        this._mhwEpochMax = 0;
        this._mhwPad = { left: 42, right: 8 };

        this._bindMHWPlayheadDrag(mhwCanvas, playheadHit);

        this._mhwResizeObserver = new ResizeObserver(() => this._resizeMHWCanvas());
        this._mhwResizeObserver.observe(mhwCanvas);

        // Stats readout
        const stats = document.createElement('div');
        stats.style.cssText = `
            padding:4px 10px;
            border-top:1px solid #333355;
            background:rgba(20,20,35,0.5);
            font-size:10px; color:#888;
            flex-shrink:0;
        `;
        stats.textContent = 'No data loaded';
        mc.appendChild(stats);
        this._mhwStats = stats;
    }

    _resizeMHWCanvas() {
        if (!this._mhwCanvas || this.element.style.display === 'none') return;
        const rect = this._mhwCanvas.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const dpr = window.devicePixelRatio || 1;
        this._mhwCanvas.width = rect.width * dpr;
        this._mhwCanvas.height = rect.height * dpr;
        this._mhwCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        this._drawMHWGraph();
    }

    /**
     * Extract temperature time series for a given depth (or averaged) across all TS periods.
     * Epoch values are in SECONDS (sourced from TS JSON metadata, not converted).
     * @param {number|string} depthIdx - Depth index (0-3) or 'avg' for all-depth average
     * @returns {Array<{epoch:number, temp:number, periodIdx:number}>} epoch in seconds
     */
    _extractTimeSeries(depthIdx) {
        // Resolve owner at call time -- no APP global aliases, no cached group pooling
        const eligibility = this._resolveMHWEligibility();
        if (!eligibility.applicable || !eligibility.datasetId) return [];

        const dsId = eligibility.datasetId;
        const ds = projectManager.getDataset(dsId);
        if (!ds) return [];

        // TS station: get meta/periods from registry at call time
        if (ds.dataSource?.type === 'ts-station') {
            const st = this.APP.tsRenderer?.stations[dsId];
            if (!st) return [];
            return this._extractStationSeries(st.meta, st.periods, depthIdx);
        }

        // MEDSEA and other sources: no TS series extraction
        return [];
    }

    /** Shared helper — extract time series from one station's meta+periods */
    _extractStationSeries(meta, periods, depthIdx) {
        if (!periods?.length || !meta) return [];

        const nD = meta.numDepths;
        const normMin = meta.temperature?.normMin ?? 0;
        const normMax = meta.temperature?.normMax ?? 1;
        const series = [];

        for (let p = 0; p < periods.length; p++) {
            const period = periods[p];
            const pm = period.meta;
            const data = period.data;
            if (!data) continue;

            const fc = pm.frameCount;
            const epochStep = fc > 1 ? (pm.lastEpoch - pm.firstEpoch) / (fc - 1) : 0;

            for (let f = 0; f < fc; f++) {
                let norm;
                if (depthIdx === 'avg') {
                    let sum = 0,
                        count = 0;
                    for (let d = 0; d < nD; d++) {
                        const v = data[f * nD + d];
                        if (isFinite(v)) {
                            sum += v;
                            count++;
                        }
                    }
                    norm = count > 0 ? sum / count : NaN;
                } else {
                    norm = data[f * nD + depthIdx];
                }
                if (!isFinite(norm)) continue;

                const temp = normMin + norm * (normMax - normMin);
                const epoch = pm.firstEpoch + f * epochStep;
                series.push({ epoch, temp, periodIdx: p });
            }
        }
        return series;
    }

    /**
     * Detect Marine Heat Wave events from a temperature time series.
     * MHW = temperature ≥ 90th percentile for ≥5 consecutive days (Hobday et al. 2016).
     *
     * NOTE on epoch units: TS JSON metadata stores epochs in SECONDS (Unix time).
     * _extractTimeSeries() passes them through unchanged, so all arithmetic here
     * is in seconds. The UI layer (ControlFactory dateRange slider) uses milliseconds
     * via a ×1000 conversion in prism-app.html — that is a separate code path.
     *
     * @param {Array} series - Output from _extractTimeSeries; epoch values in SECONDS
     * @returns {{threshold:number, mean:number, events:Array}}
     */
    _detectMHW(/* series - unused: detection NOT_ESTABLISHED */) {
        // MHW detection NOT_ESTABLISHED. No validated seasonal climatological
        // baseline, aligned P90, or daily persistence algorithm available.
        // Reference fixture calculation remains NOT_ESTABLISHED.
        // Do not add unvalidated replacement algorithm.
        return {
            threshold: NaN,
            mean: NaN,
            events: null,
            ready: false,
            resolution: '',
            reason: 'MHW detection NOT_ESTABLISHED. No validated seasonal climatological baseline or daily persistence algorithm. R4 NOT ACCEPTED, science NOT ESTABLISHED.',
        };
    }

    /**
     * Draw the MHW time-series graph: temperature vs time with MHW events highlighted.
     */
    _drawMHWGraph() {
        const ctx = this._mhwCtx;
        const canvas = this._mhwCanvas;
        if (!ctx || !canvas) return;

        const dpr = window.devicePixelRatio || 1;
        const w = canvas.width / dpr;
        const h = canvas.height / dpr;
        if (w <= 0 || h <= 0) return;

        ctx.clearRect(0, 0, w, h);

        // Extract time series
        const depthVal = this._mhwDepthSelect?.value || 'avg';
        const depthIdx = depthVal === 'avg' ? 'avg' : parseInt(depthVal);
        const series = this._extractTimeSeries(depthIdx);

        if (series.length === 0) {
            const eligibility = this._resolveMHWEligibility();
            const msg = eligibility.reason || 'No temperature data available';
            ctx.fillStyle = '#555';
            ctx.font = '11px Play, monospace';
            ctx.textAlign = 'center';
            const words = msg.split(' ');
            let line = '', lineY = h / 2 - 10;
            for (const word of words) {
                const test = line ? line + ' ' + word : word;
                if (ctx.measureText(test).width > w - 20 && line) {
                    ctx.fillText(line, w / 2, lineY);
                    line = word;
                    lineY += 14;
                } else {
                    line = test;
                }
            }
            if (line) ctx.fillText(line, w / 2, lineY);
            if (this._mhwStats) this._mhwStats.textContent = msg;
            this._mhwEpochMin = 0;
            this._mhwEpochMax = 0;
            this._updateMHWPlayheadPos();
            return;
        }

        // Graph layout
        const pad = { left: 42, right: 8, top: 14, bottom: 30 };
        const gw = w - pad.left - pad.right;
        const gh = h - pad.top - pad.bottom;

        const epochMin = series[0].epoch;
        const epochMax = series[series.length - 1].epoch;
        const epochRange = epochMax - epochMin || 1;

        let tempMin = Infinity,
            tempMax = -Infinity;
        for (const s of series) {
            tempMin = Math.min(tempMin, s.temp);
            tempMax = Math.max(tempMax, s.temp);
        }
        const tempPad = (tempMax - tempMin) * 0.08 || 1;
        tempMin -= tempPad;
        tempMax += tempPad;
        const tempRange = tempMax - tempMin;

        const toX = (epoch) => pad.left + ((epoch - epochMin) / epochRange) * gw;
        const toY = (temp) => pad.top + gh - ((temp - tempMin) / tempRange) * gh;

        // Store for playhead positioning
        this._mhwEpochMin = epochMin;
        this._mhwEpochMax = epochMax;

        // ── Grid ──
        ctx.strokeStyle = 'rgba(79,195,247,0.08)';
        ctx.setLineDash([2, 3]);
        ctx.lineWidth = 0.5;
        for (let i = 0; i <= 4; i++) {
            const y = pad.top + (gh * i) / 4;
            ctx.beginPath();
            ctx.moveTo(pad.left, y);
            ctx.lineTo(pad.left + gw, y);
            ctx.stroke();
        }
        ctx.setLineDash([]);

        // ── Temperature curve (binned for performance) ──
        const numBins = Math.max(1, Math.ceil(gw));
        const bins = [];
        for (let i = 0; i < numBins; i++) bins.push({ sum: 0, count: 0, min: Infinity, max: -Infinity });

        for (const s of series) {
            const px = Math.min(
                numBins - 1,
                Math.max(0, Math.floor(((s.epoch - epochMin) / epochRange) * (numBins - 1)))
            );
            bins[px].sum += s.temp;
            bins[px].count++;
            bins[px].min = Math.min(bins[px].min, s.temp);
            bins[px].max = Math.max(bins[px].max, s.temp);
        }

        // Min/max range fill
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < numBins; i++) {
            if (bins[i].count === 0) {
                started = false;
                continue;
            }
            const x = pad.left + i;
            if (!started) {
                ctx.moveTo(x, toY(bins[i].max));
                started = true;
            } else ctx.lineTo(x, toY(bins[i].max));
        }
        for (let i = numBins - 1; i >= 0; i--) {
            if (bins[i].count === 0) continue;
            ctx.lineTo(pad.left + i, toY(bins[i].min));
        }
        ctx.closePath();
        ctx.fillStyle = 'rgba(79,195,247,0.08)';
        ctx.fill();

        // Average curve
        ctx.beginPath();
        started = false;
        for (let i = 0; i < numBins; i++) {
            if (bins[i].count === 0) {
                started = false;
                continue;
            }
            const x = pad.left + i;
            const y = toY(bins[i].sum / bins[i].count);
            if (!started) {
                ctx.moveTo(x, y);
                started = true;
            } else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = '#4fc3f7';
        ctx.lineWidth = 1.2;
        ctx.stroke();

        // ── Y-axis labels ──
        ctx.fillStyle = '#666';
        ctx.font = '9px Play, monospace';
        ctx.textAlign = 'right';
        ctx.fillText(`${tempMax.toFixed(1)}\u00b0`, pad.left - 4, pad.top + 8);
        ctx.fillText(`${tempMin.toFixed(1)}\u00b0`, pad.left - 4, pad.top + gh);
        ctx.fillText(`${((tempMax + tempMin) / 2).toFixed(1)}\u00b0`, pad.left - 4, pad.top + gh / 2 + 3);

        // ── X-axis labels (years) ──
        ctx.fillStyle = '#666';
        ctx.font = '9px Play, monospace';
        ctx.textAlign = 'center';
        const startYear = new Date(epochMin * 1000).getFullYear();
        const endYear = new Date(epochMax * 1000).getFullYear();
        for (let yr = startYear; yr <= endYear + 1; yr++) {
            const yrEpoch = new Date(yr, 0, 1).getTime() / 1000;
            if (yrEpoch < epochMin || yrEpoch > epochMax) continue;
            const x = toX(yrEpoch);
            ctx.fillText(String(yr), x, h - pad.bottom / 2 + 6);
            ctx.strokeStyle = 'rgba(79,195,247,0.15)';
            ctx.lineWidth = 0.5;
            ctx.beginPath();
            ctx.moveTo(x, pad.top);
            ctx.lineTo(x, pad.top + gh);
            ctx.stroke();
        }

        // ── Period gap markers (resolved owner, not APP globals) ──
        const eligibility = this._resolveMHWEligibility();
        if (eligibility.datasetId) {
            const ownerSt = this.APP.tsRenderer?.stations[eligibility.datasetId];
            const periods = ownerSt?.periods;
            if (periods) {
                ctx.strokeStyle = 'rgba(255,255,255,0.1)';
                ctx.setLineDash([2, 4]);
                ctx.lineWidth = 0.5;
                for (let p = 1; p < periods.length; p++) {
                    const gap = periods[p].meta.firstEpoch - periods[p - 1].meta.lastEpoch;
                    if (gap > 3600) {
                        const mid = (periods[p - 1].meta.lastEpoch + periods[p].meta.firstEpoch) / 2;
                        const x = toX(mid);
                        ctx.beginPath();
                        ctx.moveTo(x, pad.top);
                        ctx.lineTo(x, pad.top + gh);
                        ctx.stroke();
                    }
                }
                ctx.setLineDash([]);
            }
        }

        // ── Stats readout: MHW PENDING status ──
        if (this._mhwStats) {
            const ownerSt = eligibility.datasetId ? this.APP.tsRenderer?.stations[eligibility.datasetId] : null;
            const depths = ownerSt?.meta?.depths;
            const depthStr = depthVal === 'avg' ? 'all depths' : (depths?.[depthIdx] != null ? depths[depthIdx] + ' m' : '?');
            const reason = eligibility.reason || 'MHW detection NOT_ESTABLISHED';
            this._mhwStats.textContent = depthStr + ' | MHW PENDING: ' + reason;
        }

        // Reposition playhead if active
        this._updateMHWPlayheadPos();
    }

    /**
     * Set MHW playhead position from timeline progress (0-1).
     * Called by TimelineAnimator via registered adapter.
     */
    setMHWPlayhead(progress) {
        this._mhwPlayheadProgress = progress;
        this._updateMHWPlayheadPos();
    }

    /** Reposition the MHW playhead div based on stored progress and epoch range */
    _updateMHWPlayheadPos() {
        if (!this._mhwPlayhead || !this._mhwCanvas) return;
        const progress = this._mhwPlayheadProgress;
        if (progress == null || this._mhwEpochMax <= this._mhwEpochMin) {
            this._mhwPlayhead.style.display = 'none';
            this._mhwPlayheadHit.style.display = 'none';
            return;
        }

        // Map timeline progress → epoch via timeline's time range
        const tr = this.APP.timelinePanel?.timeRange;
        if (!tr || tr.max <= tr.min) {
            this._mhwPlayhead.style.display = 'none';
            this._mhwPlayheadHit.style.display = 'none';
            return;
        }

        const epochSec = (tr.min + progress * (tr.max - tr.min)) / 1000;
        const canvasRect = this._mhwCanvas.getBoundingClientRect();
        const cssW = canvasRect.width;
        if (cssW <= 0) return;

        const pad = this._mhwPad;
        const gw = cssW - pad.left - pad.right;
        const epochRange = this._mhwEpochMax - this._mhwEpochMin || 1;
        const x = pad.left + ((epochSec - this._mhwEpochMin) / epochRange) * gw;

        // Only show when playhead is within the graph area
        if (x < pad.left || x > pad.left + gw) {
            this._mhwPlayhead.style.display = 'none';
            this._mhwPlayheadHit.style.display = 'none';
            return;
        }

        this._mhwPlayhead.style.display = 'block';
        this._mhwPlayhead.style.left = x + 'px';
        this._mhwPlayheadHit.style.display = 'block';
        this._mhwPlayheadHit.style.left = x + 'px';
    }

    /** Bind drag events for the MHW playhead hit area */
    _bindMHWPlayheadDrag(canvas, hitArea) {
        let dragging = false;

        const seek = (clientX) => {
            const canvasRect = canvas.getBoundingClientRect();
            const cssW = canvasRect.width;
            const pad = this._mhwPad;
            const gw = cssW - pad.left - pad.right;
            if (gw <= 0) return;

            const localX = clientX - canvasRect.left;
            const frac = Math.max(0, Math.min(1, (localX - pad.left) / gw));
            const epochRange = this._mhwEpochMax - this._mhwEpochMin || 1;
            const epochSec = this._mhwEpochMin + frac * epochRange;

            // Convert epoch to timeline progress
            const tr = this.APP.timelinePanel?.timeRange;
            if (!tr || tr.max <= tr.min) return;
            const progress = Math.max(0, Math.min(1, (epochSec * 1000 - tr.min) / (tr.max - tr.min)));

            if (this.APP.timelineAnimator) this.APP.timelineAnimator.setProgress(progress);
            if (this.APP.timelinePanel) this.APP.timelinePanel.setProgress(progress);
        };

        hitArea.addEventListener('mousedown', (e) => {
            e.preventDefault();
            e.stopPropagation();
            dragging = true;
            seek(e.clientX);
        });

        // Also allow clicking directly on the canvas to jump
        canvas.addEventListener('mousedown', (e) => {
            if (this._mhwPlayheadProgress == null) return;
            if (this._mhwEpochMax <= this._mhwEpochMin) return;
            dragging = true;
            seek(e.clientX);
        });

        document.addEventListener('mousemove', (e) => {
            if (!dragging) return;
            seek(e.clientX);
        });

        document.addEventListener('mouseup', () => {
            dragging = false;
        });
    }

    /** Public API — refresh MHW analysis (call after TS data loads) */
    updateMHW() {
        this._resizeMHWCanvas();
    }

    /**
     * Enter group MHW mode — aggregate time series across multiple stations.
     * @param {Array<{meta, periods, name}>} stations — per-station data refs from _tsStations registry
     */
    setMHWGroupMode(stations) {
        this._mhwGroupStations = stations && stations.length > 0 ? stations : null;
        this._mhwSeriesCache = new Map();
        this._resizeMHWCanvas();
    }

    /** Exit group MHW mode — revert to single active station */
    clearMHWGroupMode() {
        if (this._mhwGroupStations === null) return;
        this._mhwGroupStations = null;
        this._mhwSeriesCache = null;
        this._resizeMHWCanvas();
    }

    /* ================================================================
     * Cleanup
     * ================================================================ */

    dispose() {
        this._disposed = true;
        this._thresholdGeneration++; // revoke any pending microtask rebuild
        if (this._active) this._toggleProbe();
        this.clearStings();
        if (this._resizeObserver) this._resizeObserver.disconnect();
        if (this._mhwResizeObserver) this._mhwResizeObserver.disconnect();
        if (this._stingGroup && this.APP?.scene) {
            this.APP.scene.remove(this._stingGroup);
        }
        // R5: tear down threshold folder + unregister its widgets from ControlPanel.
        this._teardownThresholdFolder();
        if (Array.isArray(this._unsubs)) {
            for (const off of this._unsubs) {
                try {
                    off?.();
                } catch (_) {
                    /* noop */
                }
            }
            this._unsubs.length = 0;
        }
        this.element.remove();
    }
}
