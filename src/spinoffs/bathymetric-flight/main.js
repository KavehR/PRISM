/**
 * main.js — Entry point for the bathymetric streaming flight.
 *
 * What it flies comes from the page's manifest (#manifest, FlightManifest.js):
 * the DEM, an optional imagery drape, the start pose, the default
 * exaggerations, the name files and the help-panel credits.  The flight's
 * tuning (speeds, camera, mesh and mosaic sizes, shading, Quest profile)
 * stays here and in its modules.
 *
 * Camera stays at fixed scene position (0, 2, 0).  Geographic state
 * (lat, lon, heading, viewScale) drives DEM tile streaming.
 * Default: the DEM's own colour ramp.
 * ?imagery=1 (or the older ?imagery=nasa): the manifest's imagery drape.
 * Single-owner RAF loop.
 *
 * Launch: <PRISM root>/programs/bathymetric-flight/
 *         <PRISM root>/programs/bathymetric-flight/?imagery=1
 *
 * @license MIT
 */

import * as THREE from 'three';
import { setLogLevel, configureLogger, LogLevel } from '../../utils/Logger.js';
import { createScene } from '../../app/SceneFactory.js';
import { PerformanceMonitor } from '../../ui/components/PerformanceMonitor.js';
import { TerrainScene } from './TerrainScene.js';
import { TileAtlas } from '../../rendering/TileAtlas.js';
import { FlightNavigation } from './FlightNavigation.js';
import { DesktopInput } from './DesktopInput.js';
import { DebugObserver } from './DebugObserver.js';
import { FeatureLabels, LabelCollider } from './FeatureLabels.js';
import { readFlightManifest } from './FlightManifest.js';
import { dataUrl, readDataHome } from '../../utils/appUrls.js';
import { SpyView } from './SpyView.js';
import { XRFlight, DEFAULT_WORLD_SCALE } from './XRFlight.js';
import { FlightBridge } from './FlightBridge.js';
import { XRLabels } from './XRLabels.js';
import { XRPanel } from './XRPanel.js';

// ── Logging ──────────────────────────────────────────────────────────
//
// Logger auto-configures to DEBUG when the hostname is localhost, and the
// shared streaming modules are chatty on the hot path (DEMTileRenderer
// alone has ~49 call sites).  Every call does a styled console.* plus a
// history-ring push plus a timestamp, which is real per-frame CPU.
//
// Silence it for this page.  Module-level config, so it affects only this
// document — prism-app.html loads its own instance and is unaffected.
// ?log=<none|error|warn|info|debug|trace> re-enables it for debugging.
// Direct console.error() calls in this file are unaffected either way.
const _logParam = new URLSearchParams(window.location.search).get('log');
setLogLevel(_logParam ? _logParam : LogLevel.NONE);
configureLogger({ keepHistory: false });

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
const debugToggleEl = document.getElementById('debug-mode-toggle');
const labelsToggleEl = document.getElementById('labels-toggle');
const labelsCountEl  = document.getElementById('labels-count');
const placesToggleEl = document.getElementById('places-toggle');
const placesCountEl  = document.getElementById('places-count');

// ── What this flight flies: the page's manifest ──────────────────────
//
// Without a DEM there is nothing to fly: the error is shown and the
// module stops here.

let content;
try {
    content = readFlightManifest('#manifest');
} catch (err) {
    console.error('Bathymetric flight manifest:', err);
    if (statusEl) {
        statusEl.textContent = `Init error: ${err.message}`;
        statusEl.style.display = 'block';
    }
    throw err;
}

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

// Projection baseline.  FLIGHT_FAR is the floor for both cameras — the
// far plane is fitted upward from here, never below, so normal flight
// keeps exactly its established projection.
const FLIGHT_NEAR = 0.02;
const FLIGHT_FAR  = 200;

const { onWindowResize, dispose: disposeScene } = createScene(APP, 'canvas-container', {
    background: 0x060612,
    fov: 70,
    // Larger near clip improves 24-bit depth precision on distant steep
    // relief; surfaces within 0.02 scene units of the camera are clipped.
    near: FLIGHT_NEAR,
    far: FLIGHT_FAR,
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

// ── Start pose (the manifest's view.flight) ──────────────────────────

const START = content.start;   // {lat, lon, heading (radians), scale (degrees longitude)}

// ── Terrain ──────────────────────────────────────────────────────────

const params = new URLSearchParams(window.location.search);

// Headset ↔ monitor bridge (see FlightBridge.js).  The pilot is the Quest
// page, so it also selects the Quest rendering profile.
const bridgeRole = ['pilot', 'spectate'].includes(params.get('bridge')) ? params.get('bridge') : null;
const questProfile = params.get('profile') === 'quest' || bridgeRole === 'pilot';
const QUEST_MOSAIC = 4096;
const QUEST_RESOLUTION = 512;

// Mosaic resolution — construction-time only (see TerrainScene), so the
// HUD control applies it by reloading with ?mosaic=N.  Reloading also
// makes the comparison honest: the same start view every time, one
// variable changing.
const mosaicParam = parseInt(params.get('mosaic'), 10);
const mosaicSize = TerrainScene.mosaicOptions.includes(mosaicParam)
    ? mosaicParam
    : (questProfile ? QUEST_MOSAIC : TerrainScene.defaultMosaicSize);

// ?imagery=<anything but 0> starts on the manifest's imagery drape (if any)
const imageryParam = params.get('imagery');

// The progressive support law keeps TerrainScene's fixed reference scale
// (the flight's canonical startup scale): tuning, not the manifest's start.
const terrain = new TerrainScene(APP.scene, APP.renderer, {
    camera: APP.camera,
    dem: content.dem,
    imagery: content.imagery,
    surfaceMode: imageryParam && imageryParam !== '0' ? 'imagery' : 'ramp',
    exaggeration: content.exaggeration,
    startLat: START.lat,
    mosaicSize,
});

// ── Navigation (geographic streaming) ────────────────────────────────

const nav = new FlightNavigation(APP.camera, {
    startLat: START.lat,
    startLon: START.lon,
    startHeading: START.heading,
    startViewScale: START.scale,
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

// ── Debug mode (reversible inspection camera) ────────────────────────
//
// Observation tool only.  It adds a dedicated observer camera driven by
// the stock three/addons OrbitControls; the flight camera, the geographic
// reference and the terrain are untouched, and unchecking returns to the
// flight pose captured at the moment it was checked.

const debugObserver = new DebugObserver({
    flightCamera: APP.camera,
    domElement: APP.renderer.domElement,
    nav,
    input,
    terrain,
    scene: APP.scene,
    // Fixed baseline, NOT the live support radius: the orbit-target clamp
    // and the flight-camera gizmo must stay fixed references and must not
    // scale with the progressively growing terrain support.
    supportRadius: TerrainScene.baseSupportRadius,
});

// Always start unchecked — an enabled inspection mode is never persisted
// across reloads (autocomplete=off plus this explicit reset defeat
// browser form-state restoration on soft reload / bfcache).
if (debugToggleEl) debugToggleEl.checked = false;

const _onDebugToggle = debugToggleEl
    ? () => debugObserver.setActive(debugToggleEl.checked)
    : null;
if (_onDebugToggle) debugToggleEl.addEventListener('change', _onDebugToggle);

// Keep the checkbox truthful if the mode is changed programmatically
// (e.g. from dispose).
debugObserver.onChange = (active) => {
    if (debugToggleEl && debugToggleEl.checked !== active) debugToggleEl.checked = active;
};

// DesktopInput ignores keys while an INPUT has focus, so leaving focus on
// the checkbox after a mouse click would silently kill F/R zoom — exactly
// the control that must stay usable while inspecting.  Drop focus on a
// pointer-originated click only (detail === 0 is keyboard activation,
// where the user's focus position must be left alone).
const _onDebugClick = debugToggleEl
    ? (e) => { if (e.detail > 0) debugToggleEl.blur(); }
    : null;
if (_onDebugClick) debugToggleEl.addEventListener('click', _onDebugClick);

// ── VR (WebXR via Quest Link / Air Link) ─────────────────────────────
//
// Offered only when Chrome reports an immersive-vr runtime (Link running);
// ?xr=0 hides it.  The PC renders both the headset and the monitor mirror.

let xr = null;
let xrLabels = null;   // names as 3D billboards in the headset
let xrPanel = null;    // left-hand details + spy panel
const xrRowEl = document.getElementById('hud-xr');
const xrScaleEl = document.getElementById('xr-scale-slider');
const xrScaleValEl = document.getElementById('xr-scale-value');

function showWorldScale(s) {
    if (xrScaleValEl) xrScaleValEl.textContent = `world \u00D7${(1 / s).toFixed(1 / s < 10 ? 1 : 0)}`;
}

if (params.get('xr') !== '0') {
    XRFlight.isSupported().then((ok) => {
        if (!ok || _disposed) return;
        xr = new XRFlight({
            renderer: APP.renderer,
            scene: APP.scene,
            flightCamera: APP.camera,
            nav,
            cameraY: 2,
        });
        xr.onSpeedChange = updateSpeedDisplay;
        xrLabels = new XRLabels({
            renderer: APP.renderer,
            layers: [featureLabels, placeLabels],   // undersea wins contested space
            pivot: terrain.yawPivot,
            collider: new LabelCollider(),
        });
        xrPanel = new XRPanel({ rig: xr.rig });
        xr.onControllerChange = (hand, ray, grip) => {
            if (hand === 'left') xrPanel.attachTo(grip);
        };
        xr.onTrigger = (hand) => { if (hand === 'right') selectVRHover(); };
        xr.onGrip = () => {
            if (xrPanel.full) xrPanel.setFull(false);
            else xrPanel.setFull(true, xr.camera);
        };
        xr.onButtonB = closeCards;
        if (questProfile) {
            xr.mirrorEnabled = false;
            APP.renderer.xr.setFoveation(1);
        }
        xr.onSessionChange = (presenting) => {
            document.body.classList.toggle('xr-on', presenting);
            // Inspection camera is a monitor-only tool.  Cards close both
            // ways; names switch between DOM and headset billboards.
            if (presenting) debugObserver.setActive(false);
            closeCards();
            xrPanel.setFull(false);
            terrain.yawPivot.visible = true;
            xrLabels.setActive(presenting);
            if (debugToggleEl) debugToggleEl.disabled = presenting;
            if (perfMonitor.isVisible()) perfMonitor.resetSampling();
        };
        xr.mountButton();
        if (xrRowEl) xrRowEl.hidden = false;
        if (xrScaleEl) {
            // Log slider: value = log10(s), s = world scale.
            xrScaleEl.value = String(Math.log10(DEFAULT_WORLD_SCALE));
            xrScaleEl.addEventListener('input', () => {
                const sc = Math.pow(10, parseFloat(xrScaleEl.value));
                xr.setWorldScale(sc);
                showWorldScale(sc);
            });
            xrScaleEl.addEventListener('click', (e) => { if (e.detail > 0) xrScaleEl.blur(); });
        }
        showWorldScale(DEFAULT_WORLD_SCALE);
    });
}

// ── Bridge ────────────────────────────────────────────────────────────

const bridge = bridgeRole
    ? new FlightBridge({ role: bridgeRole, relay: params.get('relay') || 'localhost:8765' })
    : null;
const bridgeRowEl = document.getElementById('hud-bridge');
const bridgeStatusEl = document.getElementById('bridge-status');
if (bridge) {
    if (bridgeRowEl) bridgeRowEl.hidden = false;
    bridge.onStatus = (s) => {
        if (bridgeStatusEl) bridgeStatusEl.textContent = `${bridge.isPilot ? 'pilot' : 'spectator'} \u00B7 ${s}`;
    };
    bridge.onStatus(bridge.connected ? 'connected' : 'connecting\u2026');
}
let _shownSpeed = NaN;

// ── Name labels: undersea features, countries & cities ───────────────
//
// One collider per frame for both layers, so they never overlap.  The
// undersea layer is updated first and wins contested screen space.
// Their files are the ones the manifest lists; a kind it leaves out is
// never loaded (an unloaded layer draws nothing) and its HUD and help
// rows are hidden.

const listedLabels = new Map(content.labels.map((l) => [l.kind, l]));
const underseaFiles = listedLabels.get('undersea');
const placesFiles = listedLabels.get('places');

const labelCollider = new LabelCollider();
const featureLabels = new FeatureLabels({
    kind: 'undersea',
    dataUrl: underseaFiles ? dataUrl(underseaFiles.path) : null,
    detailsUrl: underseaFiles?.details ? dataUrl(underseaFiles.details) : undefined,
    collider: labelCollider,
});
const placeLabels = new FeatureLabels({
    kind: 'places',
    dataUrl: placesFiles ? dataUrl(placesFiles.path) : null,
    collider: labelCollider,
});
for (const el of document.querySelectorAll('[data-labels]')) {
    el.hidden = !listedLabels.has(el.dataset.labels);
}
// One info card at a time.
featureLabels.onSelect = () => placeLabels.select(-1);
placeLabels.onSelect = () => featureLabels.select(-1);

// ── Spy view: orbiting 3D preview in the undersea details card ────────

const spy = new SpyView({
    renderer: APP.renderer,
    flightTerrain: terrain,
    card: featureLabels.card,
    refViewScale: terrain.supportRefViewScale,
});
let _cardDet = null;   // { fi, det } of the open undersea card, once loaded
featureLabels.onCardDetails = (fi, det) => {
    _cardDet = { fi, det };
    spy.open(det?.spy);
};
featureLabels.onCardClose = () => {
    _cardDet = null;
    spy.close();
};

function closeCards() {
    featureLabels.select(-1);
    placeLabels.select(-1);
}

/** The open card as { layer, fi }, or null. */
function currentSelection() {
    if (featureLabels.selected >= 0) return { layer: featureLabels, fi: featureLabels.selected };
    if (placeLabels.selected >= 0) return { layer: placeLabels, fi: placeLabels.selected };
    return null;
}

// Flight input is held from the start of the fullscreen transition to the
// end of the return one (the flight itself is frozen only while fully
// fullscreen).  Debug mode may already hold it — then leave it alone.
let _spyHeldInput = false;
spy.onModeChange = () => {
    if (spy.inputHeld && !_spyHeldInput && !input.flightSuspended) {
        input.clearTransientState();
        input.setFlightSuspended(true);
        _spyHeldInput = true;
    } else if (!spy.inputHeld && _spyHeldInput) {
        input.setFlightSuspended(false);
        input.clearTransientState();
        _spyHeldInput = false;
    }
    if (perfMonitor.isVisible()) perfMonitor.resetSampling();
};

// Same focus rule as Debug mode: a mouse click must not leave focus on a
// checkbox, where DesktopInput would ignore the flight keys.
const _labelToggles = [
    [labelsToggleEl, featureLabels],
    [placesToggleEl, placeLabels],
].filter(([el]) => el).map(([el, layer]) => {
    el.checked = true;
    const onChange = () => layer.setVisible(el.checked);
    const onClick = (e) => { if (e.detail > 0) el.blur(); };
    el.addEventListener('change', onChange);
    el.addEventListener('click', onClick);
    return () => {
        el.removeEventListener('change', onChange);
        el.removeEventListener('click', onClick);
    };
});
const _lastLabelCount = { undersea: -1, places: -1 };

const _openCardRects = [];

/** Screen rects of the open info cards; read at frame start (clean layout). */
function measureOpenCards() {
    _openCardRects.length = 0;
    for (const layer of [featureLabels, placeLabels]) {
        const root = layer.card.root;
        if (root.classList.contains('visible')) _openCardRects.push(root.getBoundingClientRect());
    }
}

// ── VR: selection, hand panel, pointer ───────────────────────────────

/** Right trigger: open the hovered name's card; on the open one, close it. */
function selectVRHover() {
    const h = xrLabels?.hover;
    if (!h || xrPanel.full) return;
    if (h.layer.selected === h.fi) { h.layer.select(-1); return; }
    (h.layer === featureLabels ? placeLabels : featureLabels).select(-1);
    h.layer.select(h.fi);
}

let _panelKey = '';

/** Mirror the open card onto the hand panel (redrawn only on change). */
function syncXRPanel() {
    const sel = currentSelection();
    let key = '', det = null;
    if (sel) {
        if (sel.layer === placeLabels) det = placeLabels.info[sel.fi];
        else if (_cardDet?.fi === sel.fi) det = _cardDet.det;
        key = `${sel.layer.kind}:${sel.fi}:${det ? 1 : 0}`;
    }
    if (key !== _panelKey) {
        _panelKey = key;
        xrPanel.show(sel ? sel.layer.cardContent(sel.fi, det) : null, sel?.layer === featureLabels);
    }
    xrPanel.setSpyReady(spy.ready);
}

const _rayO = new THREE.Vector3();
const _rayD = new THREE.Vector3();
const _eye = new THREE.Vector3();

/** Right-hand ray against the billboards: hover + ray length. */
function updateXRPointer(frozen) {
    xr.rig.updateWorldMatrix(true, true);
    let hit = null;
    if (!frozen && xr.getRightRay(_rayO, _rayD)) {
        xr.camera.getWorldPosition(_eye);
        hit = xrLabels.pick(_rayO, _rayD, _eye);
    }
    xrLabels.hover = hit && { layer: hit.layer, fi: hit.fi };
    xr.setRayHit(hit ? hit.t : null);
}

function updateLabelCount(layer, el) {
    if (!el) return;
    const shown = layer.visible ? layer.shownCount : 0;
    if (shown === _lastLabelCount[layer.kind]) return;
    _lastLabelCount[layer.kind] = shown;
    el.textContent = layer.count ? `${shown} / ${layer.count}` : '';
}

// ── HUD updates ──────────────────────────────────────────────────────

let _lastZoom = -1;

function updateSpeedDisplay(speed) {
    if (speedEl) speedEl.textContent = speed != null ? speed.toFixed(1) : '0.0';
}

function updateStatusOverlay(paused) {
    if (!statusEl) return;
    statusEl.textContent = paused ? 'PAUSED — press P to resume' : '';
    statusEl.style.display = paused ? 'block' : 'none';
}

function updateHUD(zoomInfo) {
    // Position — use canonical coordinates for display
    if (posEl) {
        const { heading } = nav.getState();
        const lat = nav.canonLat;
        const lon = nav.canonLon;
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

// ── Draw-cap availability ────────────────────────────────────────────
//
// The per-draw index cap is mode-dependent in practice: only the
// wireframe companion is large enough to reach it.  Both selects are
// therefore re-evaluated against the OTHER control's live value, so the
// unsupported pairing (2048 + Wireframe on Firefox) can never be entered
// from either direction and the reason is visible in whichever list the
// user is looking at.

function refreshDrawCapAvailability() {
    if (resEl) {
        for (const opt of resEl.options) {
            const n = parseInt(opt.value, 10);
            const reason = TerrainScene.resolutionUnsupportedReason(n, terrain.surfaceMode);
            opt.disabled = !!reason;
            opt.textContent = reason
                ? `${n}×${n} vertices (${reason})`
                : `${n}×${n} vertices`;
        }
    }
    if (surfaceEl) {
        for (const opt of surfaceEl.options) {
            const reason = TerrainScene.surfaceModeUnsupportedReason(opt.value, terrain.resolution);
            opt.disabled = !!reason;
            const label = opt.dataset.label ?? (opt.dataset.label = opt.textContent);
            opt.textContent = reason ? `${label} (${reason})` : label;
        }
    }
}

// ── Surface mode select ──────────────────────────────────────────────

// Choices named by the manifest: the DEM's own ramp, the imagery drape
// (left out when it names none).  Then the initial value (URL param),
// before boot and before the first availability pass caches the names.
if (surfaceEl) {
    for (const opt of [...surfaceEl.options]) {
        if (opt.value === 'ramp') opt.textContent = content.dem.name;
        else if (opt.value === 'imagery') {
            if (content.imagery) opt.textContent = content.imagery.name;
            else opt.remove();
        }
    }
    surfaceEl.value = terrain.surfaceMode;
}

// ── Help panel credits ───────────────────────────────────────────────

const creditsEl = document.getElementById('help-credits');
if (creditsEl) {
    for (const line of content.credits) creditsEl.append(line, document.createElement('br'));
}

const _onSurfaceChange = surfaceEl
    ? () => {
        terrain.setSurfaceMode(surfaceEl.value);
        // Refused pairing — put the select back on the live mode.
        if (surfaceEl.value !== terrain.surfaceMode) surfaceEl.value = terrain.surfaceMode;
    }
    : null;
if (_onSurfaceChange) surfaceEl.addEventListener('change', _onSurfaceChange);

// Programmatic mode changes sync the select (e.g. from tests)
terrain.onSurfaceModeChange = (mode) => {
    if (surfaceEl && surfaceEl.value !== mode) surfaceEl.value = mode;
    refreshDrawCapAvailability();
    if (perfMonitor.isVisible()) perfMonitor.resetSampling();
};

// ── Mosaic resolution select ─────────────────────────────────────────

const mosaicEl       = document.getElementById('mosaic-select');
const mosaicStatusEl = document.getElementById('mosaic-status');

// Options above the GPU's MAX_TEXTURE_SIZE cannot be allocated — the DEM
// renderer would clamp them and the mesh extent would disagree with the
// mosaic, so they are disabled rather than silently downgraded.
const _glLimits = (() => {
    try {
        const gl = APP.renderer.getContext();
        return {
            maxTexture: gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096,
            maxArrayLayers: gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS) || 256,
        };
    } catch { return { maxTexture: 4096, maxArrayLayers: 256 }; }
})();

if (mosaicEl) {
    for (const n of TerrainScene.mosaicOptions) {
        const { tiles, visibleTiles, snapshotMB } = TerrainScene.mosaicCost(n);
        const mb = snapshotMB >= 1024
            ? `${(snapshotMB / 1024).toFixed(1)} GB`
            : `${Math.round(snapshotMB)} MB`;
        const opt = document.createElement('option');
        opt.value = n;
        opt.textContent = `${n}×${n} (${tiles} tiles, ${mb})`;
        const plan = TileAtlas.plan(_glLimits.maxArrayLayers, visibleTiles);
        const atlasFits = visibleTiles <= plan.capacity;
        if (n > _glLimits.maxTexture && !atlasFits) {
            // Neither path can serve it: too big for a mosaic texture, and
            // the atlas cannot hold the tiles either.
            opt.disabled = true;
            opt.textContent += ` — exceeds texture limit ${_glLimits.maxTexture} and atlas capacity`;
        } else if (n > _glLimits.maxTexture) {
            // Atlas-only: planeSize is a virtual extent there, so the mosaic
            // texture is never allocated.  No CPU fallback above this size.
            opt.textContent += ` — atlas-only, ${plan.textures}×${Math.round(plan.bytes / plan.textures / 1048576)} MB`;
        } else {
            // Ask TileAtlas itself whether this demand fits — it packs
            // multiple tiles per layer when the count exceeds the GPU's
            // texture-array slice limit, so a raw layer comparison would
            // be wrong.  Not disabled when it does not fit: it still
            // renders, just via CPU assembly, which is O(mosaic²) per
            // commit while moving.
            if (!atlasFits) {
                opt.textContent += ` — CPU fallback, ${visibleTiles} > ${plan.capacity} atlas slots`;
            } else if (plan.packSide > 1) {
                opt.textContent += ` — packed ${plan.packSide}×${plan.packSide}, ` +
                                   `${Math.round(plan.bytes / 1048576)} MB atlas`;
            }
        }
        mosaicEl.appendChild(opt);
    }
    mosaicEl.value = terrain.mosaicSize;
}

// Construction-time setting: apply by reloading with the parameter set.
const _onMosaicChange = mosaicEl ? () => {
    const n = parseInt(mosaicEl.value, 10);
    if (!TerrainScene.mosaicOptions.includes(n) || n === terrain.mosaicSize) return;
    if (mosaicStatusEl) mosaicStatusEl.textContent = 'reloading…';
    const url = new URL(window.location.href);
    url.searchParams.set('mosaic', String(n));
    window.location.assign(url.toString());
} : null;
if (_onMosaicChange) mosaicEl.addEventListener('change', _onMosaicChange);

// ── Mesh resolution select ───────────────────────────────────────────

const resStatusEl = document.getElementById('resolution-status');

if (resEl) {
    resEl.disabled = true;   // enabled after boot
    for (const n of TerrainScene.resolutionOptions) {
        const opt = document.createElement('option');
        opt.value = n;
        opt.textContent = `${n}\u00D7${n} vertices`;
        resEl.appendChild(opt);
    }
    resEl.value = terrain.resolution;
}

// Initial availability pass, once both selects are populated.
refreshDrawCapAvailability();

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
    refreshDrawCapAvailability();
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
// The manifest's default exaggerations, shown from the start
{
    const ex = terrain.getExaggeration();
    terrain.onExaggerationChange(ex.surface, ex.depth);
}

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

// ── Far-plane fitting ────────────────────────────────────────────────
//
// The support now grows with geographic zoom, and the Debug observer can
// orbit far outside it — a fixed far plane slices the sheet along a
// straight chord.  Fit the rendering camera's far to the whole displaced
// support instead, so the terrain stays fully visible from both cameras.
//
// Depth precision is essentially untouched: resolvable depth at eye
// distance z goes as z^2 * (far - near) / (2 * far * near * 2^bits), and
// with far >> near the (far - near)/(far * near) factor is ~1/near — it
// changes by <0.1% between far 200 and far 2000.  Near is what governs
// precision here, and near is left at FLIGHT_NEAR.

const FAR_MARGIN = 1.08;   // headroom over the exact bound

function fitCameraFar(cam) {
    const need = Math.max(FLIGHT_FAR, terrain.requiredFarFor(cam.position) * FAR_MARGIN);
    // Grow at once — a late grow is a visible slice.  Shrink only when
    // comfortably slack, so orbiting does not rebuild the projection
    // matrix every frame or oscillate at a threshold.
    if (need > cam.far || need < cam.far * 0.7) {
        cam.far = need;
        cam.updateProjectionMatrix();
    }
}

// ── Animation loop (single owner) ────────────────────────────────────

let prevTime = 0;
const MAX_FRAME_DT = 0.1;   // seconds
let _loopRunning = false;
let _disposed = false;

function animate(time) {
    if (_disposed) return;
    if (!APP.running) return;

    const _pv = perfMonitor.isVisible();
    if (terrain._exagSamplingDirty) {
        terrain._exagSamplingDirty = false;
        if (_pv) perfMonitor.resetSampling();
    }
    if (_pv) perfMonitor.begin();

    // First, while layout is still clean from the last frame.
    spy.measure();
    measureOpenCards();

    // Clamped: rAF stops in a hidden tab, and focus loss no longer pauses,
    // so the first frame back must not apply the whole absence at once.
    const dt = prevTime ? Math.min((time - prevTime) / 1000, MAX_FRAME_DT) : 0;
    prevTime = time;

    if (bridge?.isSpectator) syncRemoteSelection();
    if (!spy.flightFrozen) renderFlight(dt, _pv);

    if (!xr?.presenting) {
        spy.update(dt);
        spy.render();
    }

    if (_pv) perfMonitor.end();
}

function renderFlight(dt, _pv) {
    const inXR = !!xr?.presenting;
    // VR spy full screen: the flight is frozen and hidden (XRPanel).
    const vrFull = inXR && xrPanel.full;
    // Spectator: the headset's state replaces local navigation.
    const cssW = APP.renderer.domElement.clientWidth || window.innerWidth;
    const cssH = APP.renderer.domElement.clientHeight || window.innerHeight;
    const spectating = !!bridge?.isSpectator &&
        bridge.apply({ nav, terrain, dt, aspect: cssW / cssH });
    if (spectating) {
        // Head orientation drives the LOD footprint, as in VR.
        APP.camera.quaternion.copy(bridge.camera.quaternion);
        APP.camera.updateMatrixWorld();
        if (nav.forwardSpeed !== _shownSpeed) {
            _shownSpeed = nav.forwardSpeed;
            updateSpeedDisplay(nav.forwardSpeed);
        }
    } else {
        if (inXR) xr.pollInput(dt, { steer: !vrFull });
        if (!vrFull && nav.update(dt)) updateSpeedDisplay(nav.forwardSpeed);
    }
    // Terrain keeps streaming, publishing and updating from the logical
    // geographic state — which the inspection hold keeps fixed — so the
    // observer never recentres or re-levels the sheet.
    if (!vrFull) {
        const zoomInfo = terrain.update(nav.geoLat, nav.geoLon, nav.viewScale, nav.heading);
        updateHUD(zoomInfo);
    }
    terrain.yawPivot.visible = !vrFull;
    const exag = terrain.getExaggeration();
    const labelState = {
        pivot: terrain.yawPivot,
        lat: nav.geoLat,
        lon: nav.geoLon,
        viewScale: nav.viewScale,
        radius: terrain.supportRadius,
        surfExag: exag.surface,
        depthExag: exag.depth,
    };

    // Debug mode substitutes its own observer camera for rendering only.
    debugObserver.update();
    // In VR the headset camera renders; the flight camera stays the
    // logical reference (far fitting, LOD footprint).
    const viewCamera = inXR ? xr.camera
        : (debugObserver.camera ?? (spectating ? bridge.camera : APP.camera));
    // After the observer has been moved by its controls, before rendering.
    fitCameraFar(inXR ? APP.camera : viewCamera);
    if (inXR) {
        xr.syncClip();
        // Names first (anchors from this frame's geography, declutter from
        // the last head pose), then the pointer against them.
        if (!vrFull) xrLabels.update(xr.camera, labelState);
        updateXRPointer(vrFull);
        syncXRPanel();
        if (spy.active && xrPanel.open) {
            spy.update(dt);
            spy.renderToTarget(xrPanel.spyTarget);
        }
    }

    if (_pv) { perfMonitor.beginRender(); perfMonitor.beginGpuTimer(); }
    APP.renderer.render(APP.scene, viewCamera);
    // Monitor: VR mirror from the head pose; overlays follow that camera.
    const overlayCamera = inXR ? xr.renderMirror() : viewCamera;
    if (_pv) { perfMonitor.endGpuTimer(); perfMonitor.endRender(); }

    if (bridge?.isPilot) {
        bridge.publish({
            nav,
            headCamera: inXR ? xr.camera : APP.camera,
            exag: terrain.getExaggeration(),
            surfaceMode: terrain.surfaceMode,
            worldScale: xr?.worldScale,
            inXR,
            selection: selectionForBridge(inXR),
        });
    }

    // No mirror on the headset page: nothing to overlay.
    if (!overlayCamera) return;
    APP.labelRenderer.render(APP.scene, overlayCamera);
    // VR: the names are 3D billboards (XRLabels), in the mirror too.
    if (inXR) return;

    // After render: pivot and camera matrices are current for this frame.
    labelCollider.reset();
    // No flight label under an open card — the spy window is transparent,
    // so one placed there would show inside the spy view.
    for (const r of _openCardRects) labelCollider.block(r.left, r.top, r.right, r.bottom);
    featureLabels.update(overlayCamera, labelState);
    placeLabels.update(overlayCamera, labelState);
    updateLabelCount(featureLabels, labelsCountEl);
    updateLabelCount(placeLabels, placesCountEl);
}

// ── Bridge selection (VR card + spy on the monitor) ──────────────────

function selectionForBridge(inXR) {
    const sel = currentSelection();
    if (!sel) return null;
    return {
        layer: sel.layer === featureLabels ? 1 : 2,
        fi: sel.fi,
        spyFull: inXR ? xrPanel.full : spy.mode === 'full' || spy.mode === 'entering',
    };
}

let _remoteSelKey = null;
let _remoteSpyFull = false;
let _spyFullPending = null;   // true / false until the spy reaches that state

/** Spectator: open the card and spy the pilot has open. */
function syncRemoteSelection() {
    const r = bridge.remoteSelection;
    if (!r) return;
    const key = `${r.layer}:${r.fi}`;
    if (key !== _remoteSelKey) {
        _remoteSelKey = key;
        if (r.layer === 1 && r.fi >= 0 && r.fi < (featureLabels.count ?? 0)) {
            placeLabels.select(-1);
            featureLabels.select(r.fi);
        } else if (r.layer === 2 && r.fi >= 0 && r.fi < (placeLabels.count ?? 0)) {
            featureLabels.select(-1);
            placeLabels.select(r.fi);
        } else {
            closeCards();
        }
    }
    if (r.spyFull !== _remoteSpyFull) {
        _remoteSpyFull = r.spyFull;
        _spyFullPending = r.spyFull;
    }
    // Full screen needs the spy loaded and its window measured: retry.
    if (_spyFullPending === true) {
        if (spy.mode === 'small' && spy.ready) spy.enterFullscreen();
        if (spy.mode === 'entering' || spy.mode === 'full' || !currentSelection()) _spyFullPending = null;
    } else if (_spyFullPending === false) {
        spy.exitFullscreen();
        _spyFullPending = null;
    }
}

// ── Startup ──────────────────────────────────────────────────────────

async function boot() {
    try {
        // DEM tiles this install lacks come from the data home
        await readDataHome();
        // Labels are independent of the terrain; a failed load must not
        // stop the flight.
        const loadLabels = (layer, el) => layer.load().catch((err) => {
            console.error(`${layer.kind} labels failed to load:`, err);
            if (el) el.textContent = 'unavailable';
        });
        const labelsReady = Promise.all([
            underseaFiles && loadLabels(featureLabels, labelsCountEl),
            placesFiles && loadLabels(placeLabels, placesCountEl),
        ]);
        await terrain.init();
        await labelsReady;
        if (_disposed || !terrain.dem) return;
        if (questProfile && terrain.resolution !== QUEST_RESOLUTION) {
            terrain.setResolution(QUEST_RESOLUTION);
        }
        // Initial terrain sync at starting position
        terrain.update(nav.geoLat, nav.geoLon, nav.viewScale, nav.heading);
        updateSpeedDisplay(0);
        APP.renderer.domElement.style.cursor = 'grab';
        if (resEl) resEl.disabled = false;
        if (topoSliderEl)  topoSliderEl.disabled = false;
        if (topoNumberEl)  topoNumberEl.disabled = false;
        if (bathySliderEl) bathySliderEl.disabled = false;
        if (bathyNumberEl) bathyNumberEl.disabled = false;
        // setAnimationLoop, not requestAnimationFrame: during a VR session
        // three.js must drive frames from the XR session's own loop.
        APP.renderer.setAnimationLoop(animate);
        _loopRunning = true;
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
    if (_loopRunning) { APP.renderer.setAnimationLoop(null); _loopRunning = false; }
    xrLabels?.dispose();
    xrPanel?.dispose();
    xr?.dispose();
    bridge?.dispose();
    if (_onSurfaceChange) surfaceEl.removeEventListener('change', _onSurfaceChange);
    if (_onResChange) { resEl.removeEventListener('change', _onResChange); resEl.disabled = true; }
    if (_onMosaicChange) { mosaicEl.removeEventListener('change', _onMosaicChange); mosaicEl.disabled = true; }
    // Release inspection ownership before the input/terrain it borrows.
    if (_onDebugToggle) debugToggleEl.removeEventListener('change', _onDebugToggle);
    if (_onDebugClick) debugToggleEl.removeEventListener('click', _onDebugClick);
    debugObserver.dispose();
    for (const off of _labelToggles) off();
    spy.dispose();
    featureLabels.dispose();
    placeLabels.dispose();
    if (debugToggleEl) { debugToggleEl.checked = false; debugToggleEl.disabled = true; }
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
window._flightApp = { APP, content, terrain, nav, input, perfMonitor, debugObserver, featureLabels, placeLabels, spy, get xr() { return xr; }, get xrLabels() { return xrLabels; }, get xrPanel() { return xrPanel; }, bridge, dispose };
