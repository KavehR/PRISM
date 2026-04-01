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
import { EARTH_RADIUS_KM, MAX_DEPTH_KM, INNER_RADIUS } from '../../rendering/renderers/VolumeRenderer.js';
import { createLogger } from '../../utils/Logger.js';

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
 * Falls back to the hard-coded UU-P07 range (-400..+400 K).
 */
function getVolumeUnitInfo(APP) {
    const pm = APP.projectManager;
    const id = APP.volumeDatasetId;
    if (pm && id) {
        const ds = pm.getDataset(id);
        const meta = ds?.dataMetadata;
        if (meta?.valueRange && meta?.unit) {
            return { min: meta.valueRange.min, max: meta.valueRange.max, unit: meta.unit };
        }
    }
    return { min: -400, max: 400, unit: 'K' };
}

/** Convert normalized 0-1 volume value to physical unit. */
function normToPhysical(norm, vr) {
    return vr.min + norm * (vr.max - vr.min);
}

/** Format a physical value with its unit string. */
function formatValue(val, unit) {
    if (unit === 'K') return `${val >= 0 ? '+' : ''}${Math.round(val)}K`;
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
        this.dockHeight = 280;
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

        // Bound handlers (for add/remove)
        this._onMouseMove = this._handleMouseMove.bind(this);
        this._onMouseClick = this._handleMouseClick.bind(this);

        this._createElement(container);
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
            width: 300px; height: 280px;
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
            background: linear-gradient(180deg, rgba(60,60,80,0.9) 0%, rgba(40,40,60,0.9) 100%);
            padding: 6px 10px;
            display: flex; align-items: center; gap: 8px;
            cursor: move;
            border-bottom: 1px solid #444466;
            flex-shrink: 0;
        `;
        header.innerHTML = `
            <span style="color:#4fc3f7; font-weight:normal; letter-spacing:0.5px; font-size:11px;">DATA ANALYSIS</span>
            <span class="da-mode-label" style="color:#888; font-size:10px; cursor:pointer;">PROBE</span>
            <span style="flex:1;"></span>
            <button class="outliner-close-btn" title="Close"
                style="background:none;border:none;color:#888;cursor:pointer;font-size:16px;padding:0 2px;line-height:1;">&times;</button>
        `;
        el.appendChild(header);
        this.headerElement = header;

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

        el.appendChild(toolbar);

        // Canvas (flex-growing graph area)
        const canvas = document.createElement('canvas');
        canvas.style.cssText = 'display:block; width:100%; flex:1; min-height:40px;';
        el.appendChild(canvas);
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');

        // Re-render graph on any resize (drag handles, dock, etc.)
        this._resizeObserver = new ResizeObserver(() => this._resizeCanvas());
        this._resizeObserver.observe(canvas);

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
        el.appendChild(readout);
        this._readout = readout;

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
            setTimeout(() => this._resizeCanvas(), 50);
        };
    }

    /* ================================================================
     * Show / Hide / Toggle (same pattern as PerformanceMonitor)
     * ================================================================ */

    show() {
        this.element.style.display = 'flex';
        setTimeout(() => this._resizeCanvas(), 0);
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

        // Try volume first, then DEM
        const result = this._sampleVolumeAtMouse() || this._sampleDEMAtMouse();
        if (result && result.samples.length > 0) {
            this._hoverSamples = result;
            const vals = result.samples.map((s) => s.value);
            const minV = Math.min(...vals);
            const maxV = Math.max(...vals);
            this._readout.textContent =
                `${result.dataType} | Min ${formatValue(minV, result.unit)} | ` +
                `Max ${formatValue(maxV, result.unit)}`;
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

    _sampleVolumeAtMouse() {
        const APP = this.APP;
        const isSph = APP.currentProjection === 'spherical';
        const mesh = isSph ? APP.volumeRenderer?.meshSpherical : APP.volumeRenderer?.meshPlanar;
        if (!mesh || !mesh.visible) return null;

        const tex = APP.volumeTexture;
        if (!tex?.image?.data) return null;

        const data = tex.image.data; // Float32Array (normalized 0-1)
        const W = tex.image.width;
        const H = tex.image.height;
        const D = tex.image.depth;

        // Raycast against the volume mesh (box or sphere)
        this._raycaster.setFromCamera(this._mouse, APP.camera);
        const hits = this._raycaster.intersectObject(mesh, false);
        if (hits.length < 2) return null; // need entry + exit

        // Reuse pre-allocated objects for hot-path (avoids GC pressure on mousemove)
        const entry = this._tmpEntry.copy(hits[0].point);
        const exit = this._tmpExit.copy(hits[hits.length - 1].point);

        // Physical unit conversion
        const vr = getVolumeUnitInfo(APP);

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
        return { samples, unit: vr.unit, dataType: 'Volume' };
    }

    /* ================================================================
     * DEM Sampling (CPU-side, from DEMTileRenderer.currentAssembledData)
     * Returns {samples, unit, dataType} with elevation in meters.
     * ================================================================ */

    _sampleDEMAtMouse() {
        const APP = this.APP;
        const dem = APP.demRendererGEBCO || APP.demRendererVGG;
        if (!dem?.currentAssembledData) return null;

        const isSph = APP.currentProjection === 'spherical';
        const demMesh = isSph ? dem.sphereMesh : dem.planeMesh;
        if (!demMesh?.visible) return null;

        // Raycast against the DEM mesh (plane or sphere)
        this._raycaster.setFromCamera(this._mouse, APP.camera);
        const hits = this._raycaster.intersectObject(demMesh, false);
        if (hits.length === 0) return null;

        const data = dem.currentAssembledData;
        const size = dem.currentAssembledSize;
        if (!size || size === 0) return null;

        const uv = hits[0].uv;
        if (!uv) return null;

        const col = Math.max(0, Math.min(size - 1, Math.floor(uv.x * size)));
        const row = Math.max(0, Math.min(size - 1, Math.floor((1 - uv.y) * size)));

        const elevation = data[row * size + col];
        if (isNaN(elevation)) return null;

        // DEM values are already in meters
        return {
            samples: [{ depth: 0, value: elevation, norm: 0, u: uv.x, v: uv.y, w: 0 }],
            unit: 'm',
            dataType: 'DEM',
        };
    }

    /* ================================================================
     * 3D Sting Visuals (line segment + CSS2D label in scene)
     * ================================================================ */

    _createStingVisuals(sting) {
        const APP = this.APP;
        const isSph = APP.currentProjection === 'spherical';
        const mesh = isSph ? APP.volumeRenderer?.meshSpherical : APP.volumeRenderer?.meshPlanar;
        if (!mesh) return;

        // Cast ray for world-space entry/exit
        this._raycaster.setFromCamera(this._mouse, APP.camera);
        const hits = this._raycaster.intersectObject(mesh, false);
        if (hits.length < 2) return;

        const entry = hits[0].point;
        const exit = hits[hits.length - 1].point;

        // Extend slightly beyond for visibility
        const dir = new THREE.Vector3().subVectors(exit, entry);
        const extend = dir.clone().multiplyScalar(0.05);

        // ── Line segment ──
        const geom = new THREE.BufferGeometry().setFromPoints([entry.clone().sub(extend), exit.clone().add(extend)]);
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

        // ── CSS2D label at exit point ──
        const labelDiv = document.createElement('div');
        labelDiv.style.cssText =
            `color:${sting.color}; font-family:'Play',monospace; font-size:11px; ` +
            `background:rgba(12,12,29,0.85); border:1px solid ${sting.color}; ` +
            `border-radius:3px; padding:2px 6px; pointer-events:none; white-space:nowrap;`;
        labelDiv.textContent = sting.name;

        const labelObj = new CSS2DObject(labelDiv);
        labelObj.position.copy(exit.clone().add(extend));
        this._stingGroup.add(labelObj);
        sting.label3D = labelObj;
    }

    /* ================================================================
     * Clear All Stings
     * ================================================================ */

    clearStings() {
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
                color: sting.color,
                alpha: 0.6,
                name: sting.name,
                unit: sting.unit,
            });
        }

        if (this._hoverSamples) {
            allSets.push({
                samples: this._hoverSamples.samples,
                color: null,
                alpha: 1.0,
                name: 'Live',
                unit: this._hoverSamples.unit,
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

        // X-axis labels
        ctx.textAlign = 'center';
        ctx.fillText('0', pad.left, h - 4);
        ctx.fillText('depth', pad.left + gw / 2, h - 4);
        ctx.fillText('1', pad.left + gw, h - 4);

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

        // Draw each data set
        for (const set of allSets) {
            const { samples, color, alpha, name, unit } = set;
            const gradTex = this.APP?.gradientTexture;
            const useGradient = !color && gradTex;

            ctx.globalAlpha = alpha;

            // Track last point for label placement
            let lastX = 0,
                lastY = 0;

            if (useGradient && samples.length > 1) {
                // Gradient-colored segments (live hover)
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
                    ctx.beginPath();
                    ctx.moveTo(x0, y0);
                    ctx.lineTo(x1, y1);
                    ctx.stroke();
                    lastX = x1;
                    lastY = y1;
                }
            } else {
                // Solid color line (pinned stings)
                ctx.strokeStyle = color || '#aaa';
                ctx.lineWidth = 1.5;
                ctx.beginPath();
                for (let i = 0; i < samples.length; i++) {
                    const s = samples[i];
                    const x = pad.left + s.depth * gw;
                    const y = pad.top + gh - ((s.value - globalMin) / valRange) * gh;
                    if (i === 0) ctx.moveTo(x, y);
                    else ctx.lineTo(x, y);
                    lastX = x;
                    lastY = y;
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
     * Cleanup
     * ================================================================ */

    dispose() {
        if (this._active) this._toggleProbe();
        this.clearStings();
        if (this._resizeObserver) this._resizeObserver.disconnect();
        if (this._stingGroup && this.APP?.scene) {
            this.APP.scene.remove(this._stingGroup);
        }
        this.element.remove();
    }
}
