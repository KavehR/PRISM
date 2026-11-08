/**
 * RenderPanel — Dockable panel with independent WebGL viewport for Metacube.
 *
 * Each instance owns: canvas, WebGLRenderer, Scene, PerspectiveCamera, OrbitControls.
 * Panels are managed by RenderPanelManager (shared rAF loop, cross-panel events).
 *
 * Usage:
 *   const panel = new RenderPanel({ id: 'metadag', title: 'MetaDAG' });
 *   panel.mount(document.body);
 *   panel.scene.add(myMesh);
 *   RenderPanelManager.register(panel);
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';
import { applyDockableBehavior } from '../../src/ui/mixins/DockablePanelMixin.js';

// ═══════════════════════════════════════════════════════════════════════════════
// RenderPanel
// ═══════════════════════════════════════════════════════════════════════════════

export class RenderPanel {
    /**
     * @param {Object} opts
     * @param {string} opts.id - Unique panel identifier
     * @param {string} opts.title - Display title
     * @param {number} [opts.width=600] - Initial width
     * @param {number} [opts.height=450] - Initial height
     * @param {boolean} [opts.labels=false] - Enable CSS2DRenderer overlay
     * @param {THREE.Color|number} [opts.clearColor=0x1a1a2e] - Background color
     */
    constructor(opts) {
        this.id = opts.id;
        this.title = opts.title;
        this._width = opts.width || 600;
        this._height = opts.height || 450;
        this._enableLabels = opts.labels || false;
        this._clearColor = opts.clearColor ?? 0x1a1a2e;
        this._mounted = false;
        this._visible = true;
        this._disposed = false;

        // Three.js objects (created on mount)
        this.renderer = null;
        this.scene = null;
        this.labelsScene = null;
        this.camera = null;
        this.orbitControls = null;
        this.labelRenderer = null;

        // DOM
        this.panelElement = null;
        this.headerElement = null;
        this.canvas = null;
        this._contentEl = null;

        // DockablePanelMixin interface
        this.panelId = opts.id;
        this.dockWidth = this._width;
        this.dockHeight = this._height;
        this.minWidth = 300;
        this.minHeight = 200;

        this._resizeObserver = null;

        /** True when the mouse cursor is over this panel's canvas area */
        this.mouseOver = false;

        /** Orbit suppression — gates raycasting during active drag */
        this._orbiting = false;
        this.onOrbitStart = null;
        this.onOrbitEnd = null;
    }

    // ── Lifecycle ─────────────────────────────────────────────────────────────

    mount(parent) {
        if (this._mounted) return;
        this._buildDOM(parent);
        this._initThree();
        this._mounted = true;
    }

    show() {
        if (this.panelElement) this.panelElement.style.display = '';
        this._visible = true;
        this._handleResize();
    }

    /** The header's title, and what hovering it says (hint). */
    setTitle(title, hint = '') {
        this.title = title;
        if (this._titleSpan) {
            this._titleSpan.textContent = title;
            this._titleSpan.title = hint;
        }
    }

    hide() {
        if (this.panelElement) this.panelElement.style.display = 'none';
        this._visible = false;
    }

    /** Open, not minimized, not disposed: worth rendering */
    get showing() {
        return this._visible && !this._disposed && !this._dockMixin?.minimized;
    }

    dispose() {
        if (this._disposed) return;
        this._disposed = true;
        this._visible = false;

        if (this._resizeObserver) {
            this._resizeObserver.disconnect();
            this._resizeObserver = null;
        }
        if (this.orbitControls) this.orbitControls.dispose();
        if (this.renderer) this.renderer.dispose();
        if (this.panelElement) this.panelElement.remove();
    }

    // ── Raycasting ──────────────────────────────────────────────────────────────

    /** @type {THREE.Raycaster} */
    get raycaster() {
        if (!this._raycaster) {
            this._raycaster = new THREE.Raycaster();
            this._raycaster.params.Line = { threshold: 0.5 };
            this._mouse = new THREE.Vector2();
            this._setupPointerTracking();
        }
        return this._raycaster;
    }

    get mouse() { return this._mouse; }

    _setupPointerTracking() {
        if (!this.canvas) return;
        this.canvas.addEventListener('pointermove', (e) => {
            const rect = this.canvas.getBoundingClientRect();
            this._mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
            this._mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        }, { passive: true });
    }

    /** Raycast against scene children, returns array of intersections */
    raycast(targets) {
        if (!this._raycaster || !this.camera) return [];
        this._raycaster.setFromCamera(this._mouse, this.camera);
        return this._raycaster.intersectObjects(targets, true);
    }

    // ── Orbit suppression ─────────────────────────────────────────────────────

    // ── Rendering ─────────────────────────────────────────────────────────────

    /** Called every frame by RenderPanelManager */
    render() {
        if (!this._visible || this._disposed || !this.renderer) return;
        this.orbitControls.update();
        this.renderer.render(this.scene, this.camera);
        if (this.labelRenderer && this.labelsScene) {
            this.labelRenderer.render(this.labelsScene, this.camera);
        }
    }

    // ── Camera ────────────────────────────────────────────────────────────────

    frameOnBounds(box) {
        if (!box || box.isEmpty()) return;
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        const maxDim = Math.max(size.x, size.y, size.z);
        const dist = maxDim * 1.5;
        this.camera.position.set(center.x - dist * 0.5, center.y + dist * 0.4, center.z + dist * 0.5);
        this.orbitControls.target.copy(center);
        this.orbitControls.update();
    }

    // ── DOM ───────────────────────────────────────────────────────────────────

    _buildDOM(parent) {
        // Panel container
        const panel = document.createElement('div');
        panel.id = `render-panel-${this.id}`;
        panel.className = 'render-panel prism-panel';
        panel.style.cssText = `
            position: absolute; top: 60px; left: 60px;
            width: ${this._width}px; height: ${this._height}px;
            display: flex; flex-direction: column;
            background: #1e1e2a; border: 1px solid #444;
            border-radius: 4px; overflow: hidden; z-index: 100;
            box-shadow: 0 4px 12px rgba(0,0,0,0.5);
        `;

        // Header
        const header = document.createElement('div');
        header.className = 'render-panel-header';
        header.style.cssText = `
            display: flex; align-items: center; padding: 4px 8px;
            background: #2a2a3e; cursor: move; user-select: none;
            border-bottom: 1px solid #444; min-height: 26px;
        `;
        const titleSpan = document.createElement('span');
        titleSpan.textContent = this.title;
        titleSpan.style.cssText = 'color: #ccc; font-size: 13px; font-weight: 500;';
        header.appendChild(titleSpan);
        this._titleSpan = titleSpan;
        panel.appendChild(header);

        // Content area (holds canvas)
        const content = document.createElement('div');
        content.className = 'render-panel-content';
        content.style.cssText = 'flex: 1; position: relative; overflow: hidden;';

        const canvas = document.createElement('canvas');
        canvas.style.cssText = 'display: block; width: 100%; height: 100%;';
        content.appendChild(canvas);
        panel.appendChild(content);

        parent.appendChild(panel);

        this.panelElement = panel;
        this.headerElement = header;
        this.canvas = canvas;
        this._contentEl = content;

        // Resize observer
        this._resizeObserver = new ResizeObserver(() => this._handleResize());
        this._resizeObserver.observe(content);

        // Mouse-over tracking (gates raycasting to the active panel)
        content.addEventListener('mouseenter', () => { this.mouseOver = true; });
        content.addEventListener('mouseleave', () => { this.mouseOver = false; });
    }

    // ── Three.js init ─────────────────────────────────────────────────────────

    _initThree() {
        const w = this._contentEl.clientWidth || this._width;
        const h = this._contentEl.clientHeight || this._height;

        // Renderer
        this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true });
        this.renderer.setPixelRatio(window.devicePixelRatio);
        this.renderer.setSize(w, h);
        this.renderer.setClearColor(this._clearColor);
        this.renderer.autoClear = true;

        // Scene
        this.scene = new THREE.Scene();

        // Camera
        this.camera = new THREE.PerspectiveCamera(60, w / h, 0.5, 10000);
        this.camera.position.set(50, 120, 200);

        // Controls
        this.orbitControls = new OrbitControls(this.camera, this.canvas);
        this.orbitControls.target.set(50, 0, 50);
        this.orbitControls.enableDamping = true;
        this.orbitControls.dampingFactor = 0.1;
        this.orbitControls.update();

        // Orbit events — suppress raycasting during orbit drag
        this.orbitControls.addEventListener('start', () => {
            this._orbiting = true;
            if (this.onOrbitStart) this.onOrbitStart(this);
        });
        this.orbitControls.addEventListener('end', () => {
            this._orbiting = false;
            if (this.onOrbitEnd) this.onOrbitEnd(this);
        });

        // Optional: CSS2D labels
        if (this._enableLabels) {
            this.labelsScene = new THREE.Scene();
            this.labelRenderer = new CSS2DRenderer();
            this.labelRenderer.setSize(w, h);
            this.labelRenderer.domElement.style.cssText =
                'position: absolute; top: 0; left: 0; pointer-events: none;';
            this._contentEl.appendChild(this.labelRenderer.domElement);
        }
    }

    _handleResize() {
        if (!this.renderer || this._disposed) return;
        const w = this._contentEl.clientWidth;
        const h = this._contentEl.clientHeight;
        if (w <= 0 || h <= 0) return;

        this.renderer.setSize(w, h);
        this.camera.aspect = w / h;
        this.camera.updateProjectionMatrix();
        if (this.labelRenderer) this.labelRenderer.setSize(w, h);
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// RenderPanelManager — shared rAF loop for all active panels
// ═══════════════════════════════════════════════════════════════════════════════

class _RenderPanelManager {
    constructor() {
        /** @type {Map<string, RenderPanel>} */
        this._panels = new Map();
        this._rafId = 0;
        this._running = false;
        this._onTick = null; // optional per-frame callback (e.g. mcInteraction.tick)
        this._place = null; // places the panels instead of tile() (MetaCube inside PRISM)
    }

    register(panel) {
        this._panels.set(panel.id, panel);
        if (!this._running) this._start();
    }

    unregister(id) {
        this._panels.delete(id);
        if (!this._panels.size) this._stop();
    }

    /** The frame loop stops (MetaCube switched off in PRISM) */
    pause() {
        this._stop();
    }

    /** The frame loop runs again, while panels are registered */
    resume() {
        if (this._panels.size && !this._running) this._start();
    }

    get(id) {
        return this._panels.get(id) || null;
    }

    /** Place the panels another way than tiling them (plugin.js: beside PRISM's map) */
    setPlacement(fn) {
        this._place = fn;
    }

    /** Set a per-frame callback (called before panel renders) */
    setTickCallback(fn) {
        this._onTick = fn;
    }

    /**
     * Tile all visible panels side-by-side with no overlap.
     * Respects docked UI panels (Outliner left, Controls right) by
     * reading the sceneContainer insets set by DockManager.
     * Call after registering a new panel or on window resize.
     */
    tile() {
        const panels = [];
        for (const p of this._panels.values()) {
            // Minimized or maximized: not part of the tiling
            if (!p.panelElement || !p.showing || p._dockMixin?.maximized) continue;
            panels.push(p);
        }
        if (!panels.length) return;
        if (this._place) return this._place(panels);

        // Read insets from DockManager's sceneContainer (if present)
        const sc = document.getElementById('sceneContainer');
        const MENU_H = 28;
        let left = 0, right = 0, top = MENU_H, bottom = 0;
        if (sc) {
            left = parseInt(sc.style.left, 10) || 0;
            right = parseInt(sc.style.right, 10) || 0;
            top = parseInt(sc.style.top, 10) || MENU_H;
            bottom = parseInt(sc.style.bottom, 10) || 0;
        }

        const GAP = 2;
        const availW = window.innerWidth - left - right;
        const availH = window.innerHeight - top - bottom;
        const n = panels.length;
        const pw = Math.floor((availW - GAP * (n - 1)) / n);

        for (let i = 0; i < n; i++) {
            const el = panels[i].panelElement;
            el.style.left = `${left + i * (pw + GAP)}px`;
            el.style.top = `${top}px`;
            el.style.width = `${pw}px`;
            el.style.height = `${availH}px`;
            el.style.borderRadius = '0';
            el.style.boxShadow = 'none';
            panels[i]._handleResize();
        }

        if (!this._resizeWired) {
            this._resizeWired = true;
            window.addEventListener('resize', () => this.tile());
        }
    }

    _start() {
        this._running = true;
        const loop = () => {
            if (!this._running) return;
            this._rafId = requestAnimationFrame(loop);
            // Rest while every panel is closed or minimized
            let showing = false;
            for (const panel of this._panels.values()) showing ||= panel.showing;
            if (!showing) return;
            if (this._onTick) this._onTick(performance.now() / 1000);
            for (const panel of this._panels.values()) {
                if (panel.showing) panel.render();
            }
        };
        this._rafId = requestAnimationFrame(loop);
    }

    _stop() {
        this._running = false;
        if (this._rafId) cancelAnimationFrame(this._rafId);
        this._rafId = 0;
    }
}

export const RenderPanelManager = new _RenderPanelManager();

/** A panel registered with PRISM's dock once: drag, resize, dock, minimize, close */
export function makeDockable(panel, dockManager) {
    if (!panel || !dockManager || panel._dockMixin) return;
    dockManager.registerPanel(panel);
    applyDockableBehavior(panel, dockManager);
}
