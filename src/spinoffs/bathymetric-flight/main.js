/**
 * main.js — Entry point for the bathymetric streaming flight.
 *
 * Camera stays at fixed scene position (0, 2, 0).  Geographic state
 * (lat, lon, heading, viewScale) drives DEM tile streaming.
 * Default: local GEBCO elevation-colour gradient.
 * ?imagery=nasa: NASA Blue Marble WMS draped on terrain.
 * Single-owner RAF loop.
 *
 * Launch: http://localhost/prism/programs/bathymetric-flight/
 *         http://localhost/prism/programs/bathymetric-flight/?imagery=nasa
 *
 * @license MIT
 */

import { createScene } from '../../app/SceneFactory.js';
import { PerformanceMonitor } from '../../ui/components/PerformanceMonitor.js';
import { TerrainScene } from './TerrainScene.js';
import { FlightNavigation } from './FlightNavigation.js';
import { DesktopInput } from './DesktopInput.js';

// ── DOM references ───────────────────────────────────────────────────
const speedEl    = document.getElementById('speed-value');
const posEl      = document.getElementById('position-value');
const scaleEl    = document.getElementById('scale-value');
const statusEl   = document.getElementById('status-overlay');
const helpPanel  = document.getElementById('help-panel');
const helpBtn    = document.getElementById('help-toggle');
const surfaceEl  = document.getElementById('surface-select');
const resEl      = document.getElementById('resolution-select');
const perfBtn    = document.getElementById('perf-toggle');
const topoSliderEl  = document.getElementById('topo-exag-slider');
const topoNumberEl  = document.getElementById('topo-exag-number');
const bathySliderEl = document.getElementById('bathy-exag-slider');
const bathyNumberEl = document.getElementById('bathy-exag-number');

// ── APP state (SceneFactory contract) ────────────────────────────────
const APP = {
    scene: null,
    perspCamera: null,
    orthoCamera: null,
    camera: null,
    renderer: null,
    labelRenderer: null,
    controls: null,
    running: true,
};

// ── Scene setup ──────────────────────────────────────────────────────

const { onWindowResize, dispose: disposeScene } = createScene(APP, 'canvas-container', {
    background: 0x060612,
    fov: 70,
    // Larger near clip improves 24-bit depth precision on distant steep
    // relief; surfaces within 0.02 scene units of the camera are clipped.
    near: 0.02,
    far: 200,
    cameraPosition: [0, 2, 0],
    skipOrbitControls: true,
    skipGrid: true,
});

// ── Performance Monitor ──────────────────────────────────────────────

const perfMonitor = new PerformanceMonitor({
    position: 'top-left',
    mode: 'all',
    width: 250,
    height: 280,
    potentialMode: 'estimate',
    frameLabel: 'CPU work',
    renderLabel: 'CPU submit',
    gpuUsageLabel: 'GPU %60fps',
    gpuUsageTooltip: 'GPU time as % of 16.67ms (fixed 60 FPS frame budget). Not hardware occupancy or display utilization.',
    showLines: true,
    showVRAM: false,
    showGpuFallback: false,
});
perfMonitor.mount(document.body);
perfMonitor.hide();
// Cap height: top 36 + gap 16 + HUD 176 + HUD bottom 16 = 244px
perfMonitor.element.style.maxHeight = 'calc(100vh - 244px)';
perfMonitor.element.style.overflowY = 'auto';
perfMonitor.setWebGLContext(APP.renderer.getContext(), APP.renderer);

// ── Geographic constants ─────────────────────────────────────────────

const START_LAT     = 42.9;
const START_LON     = 5.9;
const START_HEADING = (3 * Math.PI) / 4;   // SE
const START_SCALE   = 30;                    // degrees longitude

// ── Terrain ──────────────────────────────────────────────────────────

const params = new URLSearchParams(window.location.search);
const terrain = new TerrainScene(APP.scene, APP.renderer, {
    startViewScale: START_SCALE,
    camera: APP.camera,
    imagery: params.get('imagery'),   // ?imagery=nasa enables WMS overlay
});

// ── Navigation (geographic streaming) ────────────────────────────────

const nav = new FlightNavigation(APP.camera, {
    startLat: START_LAT,
    startLon: START_LON,
    startHeading: START_HEADING,
    startViewScale: START_SCALE,
    cameraY: 2,
    maxSpeed: 1000,
    speedStep: 0.5,
    wheelStep: 0.25,
    rollSpeed: 1.0,
    mouseSensitivity: 0.003,
    translateSpeed: 3,
    zoomRate: 2.0,
    minViewScale: 0.5,
    maxViewScale: 120,
});

// ── Initial camera orientation ───────────────────────────────────────
// Look slightly downward along heading (SE)

(function setInitialPose() {
    // Camera pitch only (~15° below horizontal); heading is on terrain pivot.
    // atan2(2.7, 10) ≈ 0.264 rad downward — same angle as the old lookAt.
    nav.pitch = -Math.atan2(2.7, 10);
    nav._updateCameraQuaternion();
    nav.setHome();
})();

// ── Input binding ────────────────────────────────────────────────────

const input = new DesktopInput(APP.renderer.domElement, nav, {
    onSpeedChange: updateSpeedDisplay,
    onPauseChange: updateStatusOverlay,
    onHome: () => {
        updateSpeedDisplay(0);
        updateStatusOverlay(false);
    },
});

// ── HUD updates ──────────────────────────────────────────────────────

let _lastZoom = -1;

function updateSpeedDisplay(speed) {
    if (speedEl) speedEl.textContent = speed != null ? speed.toFixed(1) : '0.0';
}

function updateStatusOverlay(paused) {
    if (!statusEl) return;
    statusEl.textContent = paused ? 'PAUSED — press Escape to resume' : '';
    statusEl.style.display = paused ? 'block' : 'none';
}

function updateHUD(zoomInfo) {
    // Position
    if (posEl) {
        const { lat, lon, heading } = nav.getState();
        const latDir = lat >= 0 ? 'N' : 'S';
        const lonDir = lon >= 0 ? 'E' : 'W';
        const hdgDeg = ((heading * 180 / Math.PI) % 360 + 360) % 360;
        posEl.textContent =
            `${Math.abs(lat).toFixed(4)}\u00B0${latDir}  ` +
            `${Math.abs(lon).toFixed(4)}\u00B0${lonDir}  ` +
            `Hdg ${hdgDeg.toFixed(0)}\u00B0`;
    }
    // Scale / zoom
    if (scaleEl && zoomInfo) {
        const vs = nav.viewScale;
        const z  = zoomInfo.effectiveZoom;
        if (z !== _lastZoom) _lastZoom = z;
        scaleEl.textContent = `${vs.toFixed(1)}\u00B0  z${z}`;
    }
}

// ── Surface mode select ──────────────────────────────────────────────

// Set initial select value from URL param before boot
if (surfaceEl) surfaceEl.value = terrain.surfaceMode;

const _onSurfaceChange = surfaceEl
    ? () => terrain.setSurfaceMode(surfaceEl.value)
    : null;
if (_onSurfaceChange) surfaceEl.addEventListener('change', _onSurfaceChange);

// Programmatic mode changes sync the select (e.g. from tests)
terrain.onSurfaceModeChange = (mode) => {
    if (surfaceEl && surfaceEl.value !== mode) surfaceEl.value = mode;
    if (perfMonitor.isVisible()) perfMonitor.resetSampling();
};

// ── Mesh resolution select ───────────────────────────────────────────

const resStatusEl = document.getElementById('resolution-status');

if (resEl) {
    resEl.disabled = true;   // enabled after boot
    for (const n of TerrainScene.resolutionOptions) {
        const opt = document.createElement('option');
        opt.value = n;
        const reason = TerrainScene.resolutionUnsupportedReason(n);
        if (reason) {
            opt.disabled = true;
            opt.textContent = `${n}\u00D7${n} vertices (${reason})`;
        } else {
            opt.textContent = `${n}\u00D7${n} vertices`;
        }
        resEl.appendChild(opt);
    }
    resEl.value = terrain.resolution;
}

const _onResChange = resEl ? () => {
    const n = parseInt(resEl.value, 10);
    if (resStatusEl) resStatusEl.textContent = '';
    if (!terrain.setResolution(n)) {
        resEl.value = terrain.resolution;
        if (resStatusEl) resStatusEl.textContent = `${n} failed — reverted`;
    }
} : null;
if (_onResChange) resEl.addEventListener('change', _onResChange);

terrain.onSamplingInvalidate = () => perfMonitor.resetSampling();
terrain.onResolutionChange = (n) => {
    if (resEl && parseInt(resEl.value, 10) !== n) resEl.value = n;
    if (resStatusEl) resStatusEl.textContent = '';
};

// ── Exaggeration controls ─────────────────────────────────────────────

const _exagCleanup = [];

if (topoSliderEl && topoNumberEl) {
    const onSlider = () => {
        terrain.setExaggeration(
            parseFloat(topoSliderEl.value), terrain.getExaggeration().depth);
    };
    const onInput = () => {
        const raw = topoNumberEl.value;
        if (raw === '' || !Number.isFinite(Number(raw))) return;
        terrain.setExaggeration(Number(raw), terrain.getExaggeration().depth);
    };
    const onCommit = () => {
        const raw = topoNumberEl.value;
        const v = Number(raw);
        const exag = terrain.getExaggeration();
        if (raw === '' || !Number.isFinite(v)) {
            topoNumberEl.value = exag.surface;
            return;
        }
        terrain.setExaggeration(v, exag.depth);
        const applied = terrain.getExaggeration().surface;
        topoNumberEl.value = applied;
        topoSliderEl.value = applied;
    };
    topoSliderEl.addEventListener('input', onSlider);
    topoNumberEl.addEventListener('input', onInput);
    topoNumberEl.addEventListener('change', onCommit);
    topoNumberEl.addEventListener('blur', onCommit);
    _exagCleanup.push(
        () => topoSliderEl.removeEventListener('input', onSlider),
        () => topoNumberEl.removeEventListener('input', onInput),
        () => topoNumberEl.removeEventListener('change', onCommit),
        () => topoNumberEl.removeEventListener('blur', onCommit));
}

if (bathySliderEl && bathyNumberEl) {
    const onSlider = () => {
        terrain.setExaggeration(
            terrain.getExaggeration().surface, parseFloat(bathySliderEl.value));
    };
    const onInput = () => {
        const raw = bathyNumberEl.value;
        if (raw === '' || !Number.isFinite(Number(raw))) return;
        terrain.setExaggeration(terrain.getExaggeration().surface, Number(raw));
    };
    const onCommit = () => {
        const raw = bathyNumberEl.value;
        const v = Number(raw);
        const exag = terrain.getExaggeration();
        if (raw === '' || !Number.isFinite(v)) {
            bathyNumberEl.value = exag.depth;
            return;
        }
        terrain.setExaggeration(exag.surface, v);
        const applied = terrain.getExaggeration().depth;
        bathyNumberEl.value = applied;
        bathySliderEl.value = applied;
    };
    bathySliderEl.addEventListener('input', onSlider);
    bathyNumberEl.addEventListener('input', onInput);
    bathyNumberEl.addEventListener('change', onCommit);
    bathyNumberEl.addEventListener('blur', onCommit);
    _exagCleanup.push(
        () => bathySliderEl.removeEventListener('input', onSlider),
        () => bathyNumberEl.removeEventListener('input', onInput),
        () => bathyNumberEl.removeEventListener('change', onCommit),
        () => bathyNumberEl.removeEventListener('blur', onCommit));
}

// Programmatic sync (tests, future keyboard shortcuts)
terrain.onExaggerationChange = (surf, depth) => {
    if (topoSliderEl) topoSliderEl.value = surf;
    if (topoNumberEl && document.activeElement !== topoNumberEl) topoNumberEl.value = surf;
    if (bathySliderEl) bathySliderEl.value = depth;
    if (bathyNumberEl && document.activeElement !== bathyNumberEl) bathyNumberEl.value = depth;
};

// ── Help panel toggle ────────────────────────────────────────────────

const _onHelpClick = helpBtn && helpPanel
    ? () => helpPanel.classList.toggle('visible')
    : null;
if (_onHelpClick) helpBtn.addEventListener('click', _onHelpClick);

// ── Performance Monitor toggle ──────────────────────────────────────

const _onPerfClick = perfBtn
    ? () => perfMonitor.toggle()
    : null;
if (_onPerfClick) perfBtn.addEventListener('click', _onPerfClick);

// Input isolation: keydown on panel/button stops propagation so flight
// keys don't fire when these elements have focus.  keyup is NOT blocked
// — DesktopInput's held-key cleanup must still reach document.
// Panel is focusable (tabIndex=-1) so clicking its body/header captures
// focus into the isolated subtree for subsequent keypresses.
perfMonitor.element.tabIndex = -1;
const _perfKeyIsolate = (e) => e.stopPropagation();
const _perfPanelFocus = () => perfMonitor.element.focus({ preventScroll: true });
perfMonitor.element.addEventListener('keydown', _perfKeyIsolate);
perfMonitor.element.addEventListener('mousedown', _perfPanelFocus);
if (perfBtn) perfBtn.addEventListener('keydown', _perfKeyIsolate);

// ── Animation loop (single owner) ────────────────────────────────────

let prevTime = 0;
let rafId = null;
let _disposed = false;

function animate(time) {
    if (_disposed) return;
    rafId = requestAnimationFrame(animate);
    if (!APP.running) return;

    const _pv = perfMonitor.isVisible();
    if (terrain._exagSamplingDirty) {
        terrain._exagSamplingDirty = false;
        if (_pv) perfMonitor.resetSampling();
    }
    if (_pv) perfMonitor.begin();

    const dt = prevTime ? (time - prevTime) / 1000 : 0;
    prevTime = time;

    const speedChanged = nav.update(dt);
    if (speedChanged) updateSpeedDisplay(nav.forwardSpeed);
    const zoomInfo = terrain.update(nav.geoLat, nav.geoLon, nav.viewScale, nav.heading);
    updateHUD(zoomInfo);

    if (_pv) { perfMonitor.beginRender(); perfMonitor.beginGpuTimer(); }
    APP.renderer.render(APP.scene, APP.camera);
    if (_pv) { perfMonitor.endGpuTimer(); perfMonitor.endRender(); }
    APP.labelRenderer.render(APP.scene, APP.camera);

    if (_pv) perfMonitor.end();
}

// ── Startup ──────────────────────────────────────────────────────────

async function boot() {
    try {
        await terrain.init();
        if (_disposed || !terrain.dem) return;
        // Initial terrain sync at starting position
        terrain.update(nav.geoLat, nav.geoLon, nav.viewScale, nav.heading);
        updateSpeedDisplay(0);
        APP.renderer.domElement.style.cursor = 'grab';
        if (resEl) resEl.disabled = false;
        if (topoSliderEl)  topoSliderEl.disabled = false;
        if (topoNumberEl)  topoNumberEl.disabled = false;
        if (bathySliderEl) bathySliderEl.disabled = false;
        if (bathyNumberEl) bathyNumberEl.disabled = false;
        rafId = requestAnimationFrame(animate);
    } catch (err) {
        console.error('Bathymetric flight init failed:', err);
        if (statusEl) {
            statusEl.textContent = `Init error: ${err.message}`;
            statusEl.style.display = 'block';
        }
    }
}

boot();

// ── Callable idempotent dispose ──────────────────────────────────────

function dispose() {
    if (_disposed) return;
    _disposed = true;
    APP.running = false;
    if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
    if (_onSurfaceChange) surfaceEl.removeEventListener('change', _onSurfaceChange);
    if (_onResChange) { resEl.removeEventListener('change', _onResChange); resEl.disabled = true; }
    for (const fn of _exagCleanup) fn();
    if (topoSliderEl)  topoSliderEl.disabled = true;
    if (topoNumberEl)  topoNumberEl.disabled = true;
    if (bathySliderEl) bathySliderEl.disabled = true;
    if (bathyNumberEl) bathyNumberEl.disabled = true;
    if (_onPerfClick) perfBtn.removeEventListener('click', _onPerfClick);
    perfMonitor.element.removeEventListener('keydown', _perfKeyIsolate);
    perfMonitor.element.removeEventListener('mousedown', _perfPanelFocus);
    if (perfBtn) perfBtn.removeEventListener('keydown', _perfKeyIsolate);
    perfMonitor.dispose();
    input.dispose();
    terrain.dispose();
    disposeScene();
    if (_onHelpClick) helpBtn.removeEventListener('click', _onHelpClick);
    window.removeEventListener('beforeunload', dispose);
}

window.addEventListener('beforeunload', dispose);

// Expose for Playwright tests
window._flightApp = { APP, terrain, nav, input, perfMonitor, dispose };
