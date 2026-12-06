/**
 * SceneFactory.js — Shared Three.js scene, cameras, renderer, lighting, and resize.
 *
 * Used by both prism-app.html and spin-off generated HTML so that scene
 * setup is never duplicated.
 *
 * @license MIT
 */

import * as THREE from 'three';
import { PrismOrbitControls } from './PrismOrbitControls.js';
import { CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';
import { createLogger } from '../utils/Logger.js';

const log = createLogger('SceneFactory');

/**
 * Default scene configuration.
 */
const DEFAULTS = {
    background: 0x0a0a15,
    fov: 60,
    near: 0.005,
    far: 100,
    cameraPosition: [2, 1.5, 2],
    frustumSize: 2,
    ambientColor: 0x404040,
    dirLightColor: 0xffffff,
    dirLightIntensity: 0.8,
    dirLightPosition: [1, 1, 1],
    gridSize: 2,
    gridDivisions: 10,
    gridColor1: 0x333355,
    gridColor2: 0x222244,
    dampingFactor: 0.05,
    // Multisampling: off for a page drawn faintly in the background (the website's globe: 2 ms a frame)
    antialias: true,
};

/**
 * Create the full Three.js scene, cameras, renderer, controls, lighting, and grid.
 *
 * @param {Object} APP - The global APP state object
 * @param {string} containerId - DOM id of the canvas container (default 'canvas-container')
 * @param {Object} [opts] - Override any DEFAULTS key; additionally:
 *   skipOrbitControls {boolean} - omit PrismOrbitControls (for non-orbit navigation)
 *   skipGrid {boolean} - omit reference grid and floor plane
 * @returns {{ onWindowResize: Function, dispose: Function }} Handles returned for external wiring
 */
export function createScene(APP, containerId = 'canvas-container', opts = {}) {
    const cfg = { ...DEFAULTS, ...opts };
    const container = document.getElementById(containerId);

    // ── Scene ────────────────────────────────────────────────────────
    APP.scene = new THREE.Scene();
    APP.scene.background = new THREE.Color(cfg.background);

    // ── Cameras ──────────────────────────────────────────────────────
    const aspect = container.clientWidth / container.clientHeight;

    APP.perspCamera = new THREE.PerspectiveCamera(cfg.fov, aspect, cfg.near, cfg.far);
    APP.perspCamera.position.set(...cfg.cameraPosition);

    const fs = cfg.frustumSize;
    APP.orthoCamera = new THREE.OrthographicCamera(
        (-fs * aspect) / 2,
        (fs * aspect) / 2,
        fs / 2,
        -fs / 2,
        cfg.near,
        cfg.far
    );
    APP.orthoCamera.position.set(...cfg.cameraPosition);

    // The camera the user moves; on the globe the scene is drawn with its twin (GlobeCamera.js)
    APP.userCamera = APP.perspCamera;
    APP.camera = APP.perspCamera;

    // The user's frame: what stays where the user put it while the globe turns and grows under it (the grid, the
    // orbit target's marker); the globe's turn and growth undone there (GlobeCamera.js), as is on the plane
    APP.userRoot = new THREE.Object3D();
    APP.userRoot.name = 'user-frame';
    APP.userRoot.matrixAutoUpdate = false;
    APP.scene.add(APP.userRoot);

    // ── WebGL Renderer ───────────────────────────────────────────────
    APP.renderer = new THREE.WebGLRenderer({ antialias: cfg.antialias !== false, alpha: true });
    APP.renderer.setPixelRatio(window.devicePixelRatio);
    APP.renderer.setSize(container.clientWidth, container.clientHeight);
    APP.renderer.localClippingEnabled = true;
    container.appendChild(APP.renderer.domElement);

    // ── WebGL Context Loss / Restore ────────────────────────────────
    const canvas = APP.renderer.domElement;
    // Whether the page was drawing when its context went: a loss during
    // boot leaves the start to the boot (drawing once, after its panels)
    let runningAtLoss = false;

    const _onContextLost = (e) => {
        e.preventDefault(); // allow restore attempt
        runningAtLoss = !!APP.running;
        APP.running = false;
        log.warn('WebGL context lost — rendering paused');

        // Show user-facing overlay
        let overlay = document.getElementById('webgl-context-lost-overlay');
        if (!overlay) {
            overlay = document.createElement('div');
            overlay.id = 'webgl-context-lost-overlay';
            overlay.style.cssText = `
                position: fixed; inset: 0; z-index: 99999;
                display: flex; align-items: center; justify-content: center;
                background: rgba(10, 10, 21, 0.92);
                font-family: 'Play', sans-serif; color: #f44336;
                flex-direction: column; gap: 12px;
            `;
            overlay.innerHTML = `
                <div style="font-size: 22px; letter-spacing: 2px;">WebGL Context Lost</div>
                <div style="font-size: 14px; color: #aaa;">The GPU connection was interrupted. Attempting to recover&hellip;</div>
                <div style="font-size: 12px; color: #666;">If this persists, reload the page.</div>
            `;
            document.body.appendChild(overlay);
        }
        overlay.style.display = 'flex';
    };
    canvas.addEventListener('webglcontextlost', _onContextLost);

    const _onContextRestored = () => {
        log.info(runningAtLoss ? 'WebGL context restored — resuming rendering' : 'WebGL context restored');

        // Hide overlay
        const overlay = document.getElementById('webgl-context-lost-overlay');
        if (overlay) overlay.style.display = 'none';

        // Resume render loop, if it ran when the context went
        if (!runningAtLoss) return;
        APP.running = true;
        if (typeof APP.startRenderLoop === 'function') {
            APP.startRenderLoop();
        }
    };
    canvas.addEventListener('webglcontextrestored', _onContextRestored);

    // ── CSS2D Label Renderer ─────────────────────────────────────────
    APP.labelRenderer = new CSS2DRenderer();
    APP.labelRenderer.setSize(container.clientWidth, container.clientHeight);
    APP.labelRenderer.domElement.style.cssText = 'position: absolute; top: 0; left: 0; pointer-events: none;';
    container.appendChild(APP.labelRenderer.domElement);

    // ── PrismOrbitControls (dive-loop enabled, no pole lock) ───────
    if (!cfg.skipOrbitControls) {
        APP.controls = new PrismOrbitControls(APP.camera, APP.renderer.domElement);
        APP.controls.enableDamping = false;
        APP.controls.dampingFactor = cfg.dampingFactor;
        APP.controls.minDistance = 0;
    }

    // ── Lighting ─────────────────────────────────────────────────────
    APP.scene.add(new THREE.AmbientLight(cfg.ambientColor));
    const dirLight = new THREE.DirectionalLight(cfg.dirLightColor, cfg.dirLightIntensity);
    dirLight.position.set(...cfg.dirLightPosition);
    APP.scene.add(dirLight);
    // On the globe it shines from the data viewport centre's sky (App.js linkViewport, Kaveh 2026-11-14), from
    // here again on the plane
    dirLight.userData.planar = dirLight.position.clone();
    APP.sunLight = dirLight;

    // ── Depth-clear sentinel ────────────────────────────────────────
    // DEM tiles use depthWrite:true (renderOrder=1) so displaced tiles
    // depth-sort correctly against each other at oblique camera angles.
    // This sentinel clears the depth buffer AFTER DEM renders (renderOrder=2)
    // so all subsequent layers (volumes, vectors, particles at 100+) are
    // never occluded by DEM depth.
    const depthClearMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, transparent: true });
    const depthClearMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.001, 0.001), depthClearMat);
    depthClearMesh.frustumCulled = false;
    depthClearMesh.renderOrder = 2;
    depthClearMesh.onBeforeRender = function (renderer) {
        renderer.clearDepth();
    };
    APP.scene.add(depthClearMesh);

    // ── Grid ─────────────────────────────────────────────────────────
    let grid, floorMesh;
    if (!cfg.skipGrid) {
        // Renders on top of all scene content (DEM, volume, coastlines) so
        // the reference grid is always visible as a spatial anchor.
        grid = new THREE.GridHelper(cfg.gridSize, cfg.gridDivisions, cfg.gridColor1, cfg.gridColor2);
        grid.material.depthTest = false;
        grid.renderOrder = 9998;
        APP.userRoot.add(grid);
        APP.SCENE_GRID_SIZE = cfg.gridSize;

        // Invisible floor plane matching grid extent — used as raycast target
        // for the orbit pivot and zoom-toward-surface logic.
        const floorGeo = new THREE.PlaneGeometry(cfg.gridSize, cfg.gridSize);
        floorGeo.rotateX(-Math.PI / 2);
        floorMesh = new THREE.Mesh(floorGeo, new THREE.MeshBasicMaterial({ visible: false }));
        floorMesh.name = 'grid-floor';
        APP.userRoot.add(floorMesh);
        APP._gridFloor = floorMesh;
    }

    // ── Debug: orbit-target crosshair ─────────────────────────────
    // Small 3-axis cross rendered on top of everything so the orbit
    // pivot is always visible. Toggle via APP._debugTargetMarker.visible.
    {
        const S = 0.015; // arm length
        const verts = new Float32Array([-S, 0, 0, S, 0, 0, 0, -S, 0, 0, S, 0, 0, 0, -S, 0, 0, S]);
        const cols = new Float32Array([1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0.5, 1, 0, 0.5, 1]);
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(verts, 3));
        g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
        const m = new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false });
        const marker = new THREE.LineSegments(g, m);
        marker.renderOrder = 99999;
        marker.frustumCulled = false;
        marker.visible = false; // enable manually when debugging orbit pivot
        APP.userRoot.add(marker);
        APP._debugTargetMarker = marker;
    }

    // ── Resize handler ───────────────────────────────────────────────
    function onWindowResize() {
        const w = container.clientWidth;
        const h = container.clientHeight;
        if (w <= 0 || h <= 0) return; // container collapsed or hidden
        const a = w / h;

        APP.perspCamera.aspect = a;
        APP.perspCamera.updateProjectionMatrix();

        APP.orthoCamera.left = (-fs * a) / 2;
        APP.orthoCamera.right = (fs * a) / 2;
        APP.orthoCamera.top = fs / 2;
        APP.orthoCamera.bottom = -fs / 2;
        APP.orthoCamera.updateProjectionMatrix();

        APP.renderer.setSize(w, h);
        APP.labelRenderer.setSize(w, h);

        // Sync controls with new viewport (prevents stale rotation pivot)
        if (APP.controls) APP.controls.update();
    }

    window.addEventListener('resize', onWindowResize);

    // ── Dispose ─────────────────────────────────────────────────────
    function dispose() {
        window.removeEventListener('resize', onWindowResize);
        canvas.removeEventListener('webglcontextlost', _onContextLost);
        canvas.removeEventListener('webglcontextrestored', _onContextRestored);
        if (APP.controls) { APP.controls.dispose(); APP.controls = null; }

        // Dispose geometries/materials created by this factory
        depthClearMesh.geometry.dispose();
        depthClearMat.dispose();
        if (grid) { grid.geometry.dispose(); grid.material.dispose(); }
        if (floorMesh) { floorMesh.geometry.dispose(); floorMesh.material.dispose(); }
        if (APP._debugTargetMarker) {
            APP._debugTargetMarker.geometry.dispose();
            APP._debugTargetMarker.material.dispose();
        }

        if (APP.labelRenderer?.domElement?.parentNode) {
            APP.labelRenderer.domElement.parentNode.removeChild(APP.labelRenderer.domElement);
        }
        if (APP.renderer) {
            if (APP.renderer.domElement.parentNode) {
                APP.renderer.domElement.parentNode.removeChild(APP.renderer.domElement);
            }
            APP.renderer.dispose();
        }
        const overlay = document.getElementById('webgl-context-lost-overlay');
        if (overlay) overlay.remove();
        log.info('Scene disposed');
    }

    log.info('Scene created');
    return { onWindowResize, dispose };
}
