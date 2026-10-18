/**
 * Timeline.js - The timeline the timed layers play to: its panel (docked at
 * the bottom, hidden until a timed dataset is selected) and its looping
 * animator, which also drives the earthquakes' volume shockwaves and the
 * Data Analysis playhead. A spin-off's manifest sets how long a playback
 * lasts. Under the panel's header, the newest on top, sit the rows of the
 * selected dataset's type (DatasetEventRouter shows and hides them): the
 * vector fields' display (Arrow Size and Vector Trail, Particles, Smoke,
 * physics), the tracks' Arrows & Trails and the earthquakes' Shockwaves,
 * whose state project files and spin-offs carry (shockwaveSettings).
 * Windows > Timeline toggles it (toggleTimeline).
 */
import { trackRendererOf } from '../layers/TrackLayer.js';
import { vectorFeaturesLayerOf } from '../layers/VectorFeaturesLayer.js';
import { DEFAULT_DISPLAY, vectorFieldLayerOf } from '../layers/VectorFieldLayer.js';
import { volumeLayers } from '../layers/VolumeLayer.js';
import { TimelineAnimator } from '../rendering/controllers/TimelineAnimator.js';
import { TimelinePanel } from '../ui/panels/TimelinePanel.js';
import { PLAYBACK_DURATION_S } from '../utils/EngineConfig.js';

/**
 * Create the timeline (app.timelinePanel, app.timelineAnimator), hidden and
 * docked at the bottom; the timed layers join it as their data comes in.
 * @param {Object} app - projectManager, layers, manifest; volumeRenderer,
 *   dataAnalysisPanel and requestRender when the page has them
 * @param {Object} page
 * @param {Object} page.dock - The panel dock (PanelDock.js)
 * @returns {Object} The rows, each made when first asked for (the router's
 *   ensureS111TrailSlider, ensureS111ParticleToggle, ensureS111SmokeToggle,
 *   ensureS111PhysicsToggles, ensureTrackingArrowToggle,
 *   ensureShockwaveToggle), and mount(row) for the page's own rows
 */
export function createTimeline(app, page) {
    // How long a playback lasts: a spin-off's own, else the app's
    const duration = app.manifest?.spinoff?.timeline?.duration ?? PLAYBACK_DURATION_S;
    const panel = new TimelinePanel(document.body, { duration, speed: 1.0 });
    panel.hide();
    const animator = new TimelineAnimator({ duration, speed: 1.0, loop: true });
    animator.setTimelinePanel(panel);
    app.timelinePanel = panel;
    app.timelineAnimator = animator;

    // The active earthquake dataset's shockwaves (the Shockwaves row turns them off)
    app._quakeShockwavesEnabled = true;
    animator.registerRenderer(quakeShockwaves(app));
    // The Data Analysis playhead (MHW graph, station stings) where the page has the panel
    if (app.dataAnalysisPanel) animator.registerRenderer(mhwPlayhead(app));
    page.dock.add(panel, 'bottom');

    /** A row under the header, the newest on top */
    const mount = (row) => panel.panel.insertBefore(row, panel.panel.children[1]);

    const fields = vectorFieldRows(app, mount);
    app._syncVectorFieldWidgets = fields.sync;
    // The Shockwaves row's state travels with .prism files
    app.projectManager.registerExtension('timelineState', shockwaveState(app));

    return {
        ensureS111TrailSlider: fields.trailRow,
        ensureS111ParticleToggle: fields.particlesRow,
        ensureS111SmokeToggle: fields.smokeRow,
        ensureS111PhysicsToggles: fields.physicsRow,
        ensureTrackingArrowToggle: () => tracksRow(app, mount),
        ensureShockwaveToggle: () => shockwaveRow(app, mount),
        mount,
    };
}

/**
 * The vector fields' display rows: they act on the selected vector fields
 * (the active dataset, or the active group's); each keeps its own settings
 * (VectorFieldLayer display). sync() shows the first one's in the rows.
 */
function vectorFieldRows(app, mount) {
    /** Vector-field layers the rows act on. */
    function targets() {
        const ids = app.projectManager.activeGroupId
            ? app.projectManager.activeGroupChildren || []
            : [app.projectManager.activeDatasetId];
        return ids.map((id) => vectorFieldLayerOf(app, id)).filter(Boolean);
    }

    function setDisplay(patch) {
        for (const layer of targets()) layer.setDisplay(patch);
        app.requestRender?.();
    }

    /** Show the first target's display settings in the rows that exist. */
    function sync() {
        const d = targets()[0]?.display || DEFAULT_DISPLAY;
        const set = (root, sel, prop, value) => {
            const el = root?.querySelector(sel);
            if (el) el[prop] = value;
        };
        const trail = document.getElementById('s111-trail-slider');
        if (trail) {
            set(trail, '.arrow-size-slider', 'value', Math.round(d.arrowScale * 10));
            set(trail, '.arrow-size-val', 'textContent', d.arrowScale.toFixed(1) + 'x');
            set(trail, '.trail-slider', 'value', Math.round(d.trail * 10));
            const px = Math.round(20 * d.trail);
            set(trail, '.trail-val', 'textContent', px === 0 ? 'Off' : px + 'px');
            trail.style.display = d.arrows ? 'flex' : 'none';
        }
        const particles = document.getElementById('s111-particle-toggle');
        if (particles) {
            const on = d.flow === 'particles';
            const p = d.particles;
            set(particles, '.particle-cb', 'checked', on);
            particles.querySelector('.particle-sliders').style.display = on ? 'flex' : 'none';
            set(particles, '.density-slider', 'value', p.count);
            set(particles, '.density-val', 'textContent', p.count);
            set(particles, '.ptrail-slider', 'value', p.trailPct);
            set(
                particles,
                '.ptrail-val',
                'textContent',
                p.trailPct === 0 ? 'Off' : (p.trailPct / 100).toFixed(1) + 'x'
            );
            set(particles, '.pdt-slider', 'value', Number.isFinite(p.dt) ? p.dt : 900);
            set(particles, '.pdt-val', 'textContent', Number.isFinite(p.dt) ? `${p.dt}s` : 'auto');
        }
        const smoke = document.getElementById('s111-smoke-toggle');
        if (smoke) {
            const on = d.flow === 'smoke';
            const s = d.smoke;
            set(smoke, '.smoke-cb', 'checked', on);
            smoke.querySelector('.smoke-sliders').style.display = on ? 'flex' : 'none';
            set(smoke, '.smoke-count', 'value', s.count);
            set(smoke, '.smoke-count-val', 'textContent', s.count >= 1000 ? Math.round(s.count / 1000) + 'K' : s.count);
            set(smoke, '.smoke-size', 'value', Math.round(s.pointSize * 10));
            set(smoke, '.smoke-size-val', 'textContent', s.pointSize.toFixed(2));
            set(smoke, '.smoke-trail', 'value', s.trailPct);
            set(
                smoke,
                '.smoke-trail-val',
                'textContent',
                s.trailPct === 0 ? 'Off' : (s.trailPct / 100).toFixed(1) + 'x'
            );
            set(smoke, '.smoke-color', 'value', String(s.colorMode));
        }
        const physics = document.getElementById('s111-physics-toggles');
        if (physics) {
            const ph = d.physics;
            set(physics, '.vdrift-cb', 'checked', ph.verticalDrift);
            set(physics, '.vort-cb', 'checked', ph.vorticity);
            set(physics, '.ext-cb', 'checked', ph.extendedTrails);
            set(physics, '.arrows-cb', 'checked', d.arrows);
            set(physics, '.bathy-cb', 'checked', ph.bathySteering);
            set(physics, '.diff-cb', 'checked', ph.diffusion);
            const shown = ph.diffusion ? 'inline' : 'none';
            for (const sel of ['.diff-kh', '.diff-kh-val', '.diff-vh-label', '.diff-vh', '.diff-vh-val']) {
                const el = physics.querySelector(sel);
                if (el) el.style.display = shown;
            }
            set(physics, '.diff-kh', 'value', ph.kh);
            set(physics, '.diff-kh-val', 'textContent', ph.kh + ' m²/s');
            set(physics, '.diff-vh', 'value', Math.round(ph.vhRatio * 100));
            const ratio = Math.round(1 / ph.vhRatio);
            set(physics, '.diff-vh-val', 'textContent', ratio > 1 ? '1:' + ratio : '1:1');
        }
    }

    /**
     * The "Arrow Size" + "Vector Trail" sliders. Made once.
     * @returns {HTMLDivElement} The row
     */
    function trailRow() {
        let container = document.getElementById('s111-trail-slider');
        if (container) return container;
        container = document.createElement('div');
        container.id = 's111-trail-slider';
        container.style.cssText = 'display:flex;align-items:center;gap:6px;margin-left:16px;';
        container.innerHTML = `
            <span style="display:flex;align-items:center;gap:4px;flex:1;">
                <span style="color:#888;font-size:11px;white-space:nowrap;">Arrow Size</span>
                <input type="range" class="arrow-size-slider" min="1" max="100" value="10" step="1"
                       style="min-width:40px;flex:1;accent-color:#4fc3f7;cursor:pointer;">
                <span class="arrow-size-val" style="color:#aaa;font-size:11px;min-width:28px;">1.0x</span>
            </span>
            <span style="display:flex;align-items:center;gap:4px;flex:1;">
                <span style="color:#888;font-size:11px;white-space:nowrap;">Vector Trail</span>
                <input type="range" class="trail-slider" min="0" max="2500" value="10" step="1"
                       style="min-width:40px;flex:1;accent-color:#4fc3f7;cursor:pointer;">
                <span class="trail-val" style="color:#aaa;font-size:11px;min-width:36px;">20px</span>
            </span>
        `;
        const arrowSlider = container.querySelector('.arrow-size-slider');
        const arrowVal = container.querySelector('.arrow-size-val');
        arrowSlider.addEventListener('input', () => {
            const v = parseInt(arrowSlider.value) / 10;
            arrowVal.textContent = v.toFixed(1) + 'x';
            setDisplay({ arrowScale: v });
        });
        const slider = container.querySelector('.trail-slider');
        const valLabel = container.querySelector('.trail-val');
        slider.addEventListener('input', () => {
            const v = parseInt(slider.value);
            setDisplay({ trail: v / 10 });
            const px = Math.round(20 * (v / 10));
            valLabel.textContent = px === 0 ? 'Off' : px + 'px';
        });
        mount(container);
        return container;
    }

    /**
     * The "Particles" toggle + density/trail/dt sliders: particle flow
     * (drifting particles sampled from the velocity field) instead of, or
     * with, the arrows. Made once.
     *
     * Density range: 200–50000 particles per layer; default 1500.
     * Trail length: 2–500 segments; default 8.
     * dt range: 60–3600 s of simulated ocean time per frame. Default
     * reads "auto" — per-layer bounds-aware autoDt kicks in until the
     * user drags (prevents a fixed override from breaking small tiles
     * or giant regions).
     * @returns {HTMLDivElement} The row
     */
    function particlesRow() {
        let container = document.getElementById('s111-particle-toggle');
        if (container) return container;
        container = document.createElement('div');
        container.id = 's111-particle-toggle';
        container.style.cssText = 'display:flex;align-items:center;gap:8px;margin-left:12px;';
        container.innerHTML = `
            <label style="display:flex;align-items:center;gap:4px;cursor:pointer;color:#aaa;font-size:11px;white-space:nowrap;">
                <input type="checkbox" class="particle-cb" style="accent-color:#4fc3f7;cursor:pointer;width:14px;height:14px;">
                Particles
            </label>
            <span class="particle-sliders" style="display:none;align-items:center;gap:10px;">
                <span style="display:flex;align-items:center;gap:4px;">
                    <span style="color:#888;font-size:11px;white-space:nowrap;">Density</span>
                    <input type="range" class="density-slider" min="200" max="50000" value="1500" step="100"
                           style="min-width:40px;flex:1;accent-color:#4fc3f7;cursor:pointer;">
                    <span class="density-val" style="color:#aaa;font-size:11px;min-width:46px;">1500</span>
                </span>
                <span style="display:flex;align-items:center;gap:4px;">
                    <span style="color:#888;font-size:11px;white-space:nowrap;">Trail</span>
                    <input type="range" class="ptrail-slider" min="0" max="2000" value="100" step="10"
                           style="min-width:40px;flex:1;accent-color:#4fc3f7;cursor:pointer;">
                    <span class="ptrail-val" style="color:#aaa;font-size:11px;min-width:36px;">1.0x</span>
                </span>
                <span style="display:flex;align-items:center;gap:4px;" title="Simulated ocean time advected per frame. Default auto-scales from layer bounds + peak speed.">
                    <span style="color:#888;font-size:11px;white-space:nowrap;">dt</span>
                    <input type="range" class="pdt-slider" min="60" max="3600" value="900" step="60"
                           style="min-width:40px;flex:1;accent-color:#4fc3f7;cursor:pointer;">
                    <span class="pdt-val" style="color:#aaa;font-size:11px;min-width:44px;">auto</span>
                </span>
            </span>
        `;
        const checkbox = container.querySelector('.particle-cb');
        const densitySlider = container.querySelector('.density-slider');
        const densityVal = container.querySelector('.density-val');
        const ptrailSlider = container.querySelector('.ptrail-slider');
        const ptrailVal = container.querySelector('.ptrail-val');
        const pdtSlider = container.querySelector('.pdt-slider');
        const pdtVal = container.querySelector('.pdt-val');

        // Particles and smoke exclude each other: the flow setting holds one
        checkbox.addEventListener('change', () => {
            setDisplay({ flow: checkbox.checked ? 'particles' : 'none' });
            sync();
        });
        densitySlider.addEventListener('input', () => {
            const v = parseInt(densitySlider.value);
            densityVal.textContent = v;
            setDisplay({ particles: { count: v } });
        });
        ptrailSlider.addEventListener('input', () => {
            const v = parseInt(ptrailSlider.value);
            ptrailVal.textContent = v === 0 ? 'Off' : (v / 100).toFixed(1) + 'x';
            setDisplay({ particles: { trailPct: v } });
        });
        pdtSlider.addEventListener('input', () => {
            const v = parseInt(pdtSlider.value);
            pdtVal.textContent = `${v}s`;
            setDisplay({ particles: { dt: v } });
        });
        mount(container);
        return container;
    }

    /**
     * The "Smoke" checkbox + sub-controls (Count, Size, Trail, Color).
     * Mutually exclusive with the Particles checkbox. Made once.
     * @returns {HTMLDivElement} The row
     */
    function smokeRow() {
        let container = document.getElementById('s111-smoke-toggle');
        if (container) return container;
        container = document.createElement('div');
        container.id = 's111-smoke-toggle';
        container.style.cssText = 'display:flex;align-items:center;gap:8px;margin-left:12px;';
        container.innerHTML = `
            <label style="display:flex;align-items:center;gap:4px;cursor:pointer;color:#aaa;font-size:11px;white-space:nowrap;">
                <input type="checkbox" class="smoke-cb" style="accent-color:#ff9800;cursor:pointer;width:14px;height:14px;">
                Smoke
            </label>
            <span class="smoke-sliders" style="display:none;align-items:center;gap:10px;">
                <span style="display:flex;align-items:center;gap:4px;">
                    <span style="color:#888;font-size:11px;white-space:nowrap;">Count</span>
                    <input type="range" class="smoke-count" min="1000" max="200000" value="20000" step="1000"
                           style="min-width:40px;flex:1;accent-color:#ff9800;cursor:pointer;">
                    <span class="smoke-count-val" style="color:#aaa;font-size:11px;min-width:40px;">20K</span>
                </span>
                <span style="display:flex;align-items:center;gap:4px;">
                    <span style="color:#888;font-size:11px;white-space:nowrap;">Size</span>
                    <input type="range" class="smoke-size" min="1" max="500" value="50" step="1"
                           style="min-width:40px;flex:1;accent-color:#ff9800;cursor:pointer;">
                    <span class="smoke-size-val" style="color:#aaa;font-size:11px;min-width:32px;">5.00</span>
                </span>
                <span style="display:flex;align-items:center;gap:4px;">
                    <span style="color:#888;font-size:11px;white-space:nowrap;">Trail</span>
                    <input type="range" class="smoke-trail" min="0" max="5000" value="0" step="10"
                           style="min-width:40px;flex:1;accent-color:#ff9800;cursor:pointer;">
                    <span class="smoke-trail-val" style="color:#aaa;font-size:11px;min-width:36px;">Off</span>
                </span>
                <span style="display:flex;align-items:center;gap:4px;">
                    <span style="color:#888;font-size:11px;white-space:nowrap;">Color</span>
                    <select class="smoke-color" style="background:#1e1e32;color:#aaa;border:1px solid #555;font-size:11px;cursor:pointer;padding:1px 4px;">
                        <option value="0">Speed</option>
                        <option value="1">White</option>
                        <option value="2">Warm</option>
                    </select>
                </span>
            </span>
        `;
        const checkbox = container.querySelector('.smoke-cb');
        const countSlider = container.querySelector('.smoke-count');
        const countVal = container.querySelector('.smoke-count-val');
        const sizeSlider = container.querySelector('.smoke-size');
        const sizeVal = container.querySelector('.smoke-size-val');
        const trailSlider = container.querySelector('.smoke-trail');
        const trailVal = container.querySelector('.smoke-trail-val');
        const colorSelect = container.querySelector('.smoke-color');

        checkbox.addEventListener('change', () => {
            setDisplay({ flow: checkbox.checked ? 'smoke' : 'none' });
            sync();
        });
        countSlider.addEventListener('input', () => {
            const v = parseInt(countSlider.value);
            countVal.textContent = v >= 1000 ? Math.round(v / 1000) + 'K' : v;
            setDisplay({ smoke: { count: v } });
        });
        sizeSlider.addEventListener('input', () => {
            const v = parseInt(sizeSlider.value) / 10;
            sizeVal.textContent = v.toFixed(2);
            setDisplay({ smoke: { pointSize: v } });
        });
        trailSlider.addEventListener('input', () => {
            const v = parseInt(trailSlider.value);
            trailVal.textContent = v === 0 ? 'Off' : (v / 100).toFixed(1) + 'x';
            setDisplay({ smoke: { trailPct: v } });
        });
        colorSelect.addEventListener('change', () => {
            setDisplay({ smoke: { colorMode: parseInt(colorSelect.value) } });
        });
        mount(container);
        return container;
    }

    /**
     * Physics toggles for currents: Vertical Drift, Vorticity Color, Extended
     * Trails, Diffusion, Bathymetric Steering (both Particles and Smoke
     * modes), and Show Vectors. Made once.
     * @returns {HTMLDivElement} The row
     */
    function physicsRow() {
        let container = document.getElementById('s111-physics-toggles');
        if (container) return container;
        container = document.createElement('div');
        container.id = 's111-physics-toggles';
        container.style.cssText = 'display:flex;align-items:center;gap:12px;margin-left:12px;padding:4px 0;';
        container.innerHTML = `
            <label style="display:flex;align-items:center;gap:4px;cursor:pointer;color:#aaa;font-size:11px;white-space:nowrap;" title="Vertical velocity from incompressible continuity equation: w = -integral(div_h) dz. Particles drift between depth levels where currents converge/diverge. Gill (1982) Atmosphere-Ocean Dynamics, Ch. 7.">
                <input type="checkbox" class="vdrift-cb" style="accent-color:#66bb6a;cursor:pointer;width:14px;height:14px;">
                Vertical Drift (Gill 1982)
            </label>
            <label style="display:flex;align-items:center;gap:4px;cursor:pointer;color:#aaa;font-size:11px;white-space:nowrap;" title="Color by vorticity (curl of velocity) instead of speed. Blue = cyclonic (counterclockwise), Red = anticyclonic (clockwise). Reveals eddies and gyres.">
                <input type="checkbox" class="vort-cb" style="accent-color:#66bb6a;cursor:pointer;width:14px;height:14px;">
                Vorticity Color
            </label>
            <label style="display:flex;align-items:center;gap:4px;cursor:pointer;color:#aaa;font-size:11px;white-space:nowrap;" title="3x particle lifetime — reveals large-scale circulation patterns and basin-wide gyres.">
                <input type="checkbox" class="ext-cb" style="accent-color:#66bb6a;cursor:pointer;width:14px;height:14px;">
                Extended Trails
            </label>
            <label style="display:flex;align-items:center;gap:4px;cursor:pointer;color:#aaa;font-size:11px;white-space:nowrap;" title="Show vectors alongside particles or smoke.">
                <input type="checkbox" class="arrows-cb" style="accent-color:#66bb6a;cursor:pointer;width:14px;height:14px;">
                Show Vectors
            </label>
            <span style="display:flex;align-items:center;gap:4px;" title="Stochastic diffusion (Griffa 1996): Brownian noise representing unresolved sub-grid turbulent mixing. Kh = horizontal eddy diffusivity in m2/s. Converts deterministic streamlines into realistic spreading plumes.">
                <label style="display:flex;align-items:center;gap:4px;cursor:pointer;color:#aaa;font-size:11px;white-space:nowrap;">
                    <input type="checkbox" class="diff-cb" style="accent-color:#66bb6a;cursor:pointer;width:14px;height:14px;">
                    Diffusion
                </label>
                <input type="range" class="diff-kh" min="1" max="200" value="30" step="1"
                       style="display:none;width:50px;accent-color:#66bb6a;cursor:pointer;">
                <span class="diff-kh-val" style="display:none;color:#aaa;font-size:11px;min-width:40px;">30 m²/s</span>
                <span class="diff-vh-label" style="display:none;color:#888;font-size:11px;white-space:nowrap;margin-left:6px;">V/H</span>
                <input type="range" class="diff-vh" min="1" max="100" value="17" step="1"
                       style="display:none;width:40px;accent-color:#66bb6a;cursor:pointer;"
                       title="Vertical/Horizontal diffusivity ratio. Default 1:6 per Schroeder / Marshall &amp; Schott deep convection scaling. Higher = more vertical mixing (visualization bias).">
                <span class="diff-vh-val" style="display:none;color:#aaa;font-size:11px;min-width:28px;">1:6</span>
            </span>
            <label style="display:flex;align-items:center;gap:4px;cursor:pointer;color:#aaa;font-size:11px;white-space:nowrap;" title="GEBCO bathymetric gradient repulsion: particles are steered along isobaths near coastlines and pushed upslope near the seabed. Based on conservation of potential vorticity f/H (Pedlosky 1987).">
                <input type="checkbox" class="bathy-cb" style="accent-color:#66bb6a;cursor:pointer;width:14px;height:14px;">
                Bathymetric Steering
            </label>
        `;
        const physics = (key) => (e) => setDisplay({ physics: { [key]: e.target.checked } });
        container.querySelector('.vdrift-cb').addEventListener('change', physics('verticalDrift'));
        container.querySelector('.vort-cb').addEventListener('change', physics('vorticity'));
        container.querySelector('.ext-cb').addEventListener('change', physics('extendedTrails'));
        container.querySelector('.bathy-cb').addEventListener('change', physics('bathySteering'));
        container.querySelector('.arrows-cb').addEventListener('change', (e) => {
            setDisplay({ arrows: e.target.checked });
            sync(); // Arrow Size + Vector Trail follow the vectors
        });
        const diffSlider = container.querySelector('.diff-kh');
        const diffVal = container.querySelector('.diff-kh-val');
        const vhSlider = container.querySelector('.diff-vh');
        const vhVal = container.querySelector('.diff-vh-val');
        container.querySelector('.diff-cb').addEventListener('change', (e) => {
            setDisplay({ physics: { diffusion: e.target.checked } });
            sync();
        });
        diffSlider.addEventListener('input', () => {
            const v = parseInt(diffSlider.value);
            diffVal.textContent = v + ' m²/s';
            setDisplay({ physics: { kh: v } });
        });
        vhSlider.addEventListener('input', () => {
            const v = parseInt(vhSlider.value) / 100;
            const ratio = Math.round(1 / v);
            vhVal.textContent = ratio > 1 ? '1:' + ratio : '1:1';
            setDisplay({ physics: { vhRatio: v } });
        });
        mount(container);
        return container;
    }

    return { sync, trailRow, particlesRow, smokeRow, physicsRow };
}

/**
 * The tracks' "Arrows & Trails" checkbox + Trail, Size and Width sliders,
 * acting on the active tracks dataset; row.sync() shows its settings. Made
 * once.
 * @returns {HTMLDivElement} The row
 */
function tracksRow(app, mount) {
    let container = document.getElementById('tracking-arrow-toggle');
    if (container) return container;

    container = document.createElement('div');
    container.id = 'tracking-arrow-toggle';
    container.style.cssText = 'display:none;align-items:center;gap:8px;margin-left:16px;padding:8px 0 4px;';
    container.innerHTML = `
        <label style="display:flex;align-items:center;gap:4px;cursor:pointer;color:#aaa;font-size:11px;white-space:nowrap;">
            <input type="checkbox" class="arrow-cb" style="accent-color:#4fc3f7;cursor:pointer;width:14px;height:14px;">
            Arrows &amp; Trails
        </label>
        <span class="arrow-sliders" style="display:none;align-items:center;gap:10px;">
            <span style="display:flex;align-items:center;gap:4px;">
                <span style="color:#888;font-size:11px;white-space:nowrap;">Trail</span>
                <input type="range" class="trail-slider" min="0" max="100" value="100" step="1"
                       style="min-width:40px;flex:1;accent-color:#4fc3f7;cursor:pointer;">
                <span class="trail-val" style="color:#aaa;font-size:11px;min-width:24px;">100</span>
            </span>
            <span style="display:flex;align-items:center;gap:4px;">
                <span style="color:#888;font-size:11px;white-space:nowrap;">Size</span>
                <input type="range" class="scale-slider" min="5" max="40" value="15" step="1"
                       style="min-width:40px;flex:1;accent-color:#4fc3f7;cursor:pointer;">
                <span class="scale-val" style="color:#aaa;font-size:11px;min-width:28px;">15px</span>
            </span>
            <span style="display:flex;align-items:center;gap:4px;">
                <span style="color:#888;font-size:11px;white-space:nowrap;">Width</span>
                <input type="range" class="width-slider" min="1" max="10" value="2" step="0.5"
                       style="min-width:40px;flex:1;accent-color:#4fc3f7;cursor:pointer;">
                <span class="width-val" style="color:#aaa;font-size:11px;min-width:28px;">2px</span>
            </span>
        </span>
    `;
    const checkbox = container.querySelector('.arrow-cb');
    const slidersSpan = container.querySelector('.arrow-sliders');
    const trailSlider = container.querySelector('.trail-slider');
    const trailVal = container.querySelector('.trail-val');
    const scaleSlider = container.querySelector('.scale-slider');
    const scaleVal = container.querySelector('.scale-val');
    const widthSlider = container.querySelector('.width-slider');
    const widthVal = container.querySelector('.width-val');
    // The widget acts on the active tracks dataset.
    const tracks = () => trackRendererOf(app, app.projectManager.activeDatasetId);

    checkbox.addEventListener('change', () => {
        tracks()?.setArrowMode(checkbox.checked);
        // Show/hide sliders alongside checkbox
        slidersSpan.style.display = checkbox.checked ? 'flex' : 'none';
    });

    trailSlider.addEventListener('input', () => {
        const v = parseInt(trailSlider.value);
        trailVal.textContent = v === 0 ? 'Off' : v;
        tracks()?.setTrailLength(v);
    });

    scaleSlider.addEventListener('input', () => {
        const v = parseInt(scaleSlider.value);
        scaleVal.textContent = v + 'px';
        tracks()?.setArrowScale(v / 15);
    });

    widthSlider.addEventListener('input', () => {
        const v = parseFloat(widthSlider.value);
        widthVal.textContent = v + 'px';
        tracks()?.setTrailWidth(v);
    });

    // Show the active dataset's settings
    container.sync = () => {
        const s = tracks()?.getArrowSettings();
        if (!s) return;
        checkbox.checked = s.arrowMode;
        slidersSpan.style.display = s.arrowMode ? 'flex' : 'none';
        trailSlider.value = s.trailLength;
        trailVal.textContent = s.trailLength === 0 ? 'Off' : s.trailLength;
        scaleSlider.value = Math.round(s.arrowScale * 15);
        scaleVal.textContent = scaleSlider.value + 'px';
        widthSlider.value = s.trailWidth;
        widthVal.textContent = s.trailWidth + 'px';
    };

    mount(container);
    return container;
}

/**
 * The earthquakes' "Shockwaves" checkbox + Strict, the propagation model
 * (Radial, PREM, Tomographic), its distance and the Tomographic lateral
 * distortion. Made once.
 * @returns {HTMLDivElement} The row
 */
function shockwaveRow(app, mount) {
    let container = document.getElementById('quake-shockwave-toggle');
    if (container) return container;
    container = document.createElement('div');
    container.id = 'quake-shockwave-toggle';
    container.style.cssText = 'display:none;align-items:center;gap:8px;margin-left:16px;padding:8px 0 4px;';
    container.innerHTML = `
        <label style="display:flex;align-items:center;gap:4px;cursor:pointer;color:#aaa;font-size:11px;white-space:nowrap;" title="Toggle P-wave shell visualization on/off.">
            <input type="checkbox" class="shockwave-cb" style="accent-color:#ff6644;cursor:pointer;width:14px;height:14px;" checked>
            Shockwaves
        </label>
        <label style="display:flex;align-items:center;gap:4px;cursor:pointer;color:#777;font-size:10px;white-space:nowrap;margin-left:4px;" title="When unchecked (default): pedagogical mode &#8212; shells render as opaque white masks that cut through the volume for maximum visibility. Geometric spreading (1/r amplitude decay) is omitted so wavefronts stay readable at distance. Magnitude floor is raised so M4&#8211;M5 events produce clearly visible shells alongside larger earthquakes. Shells stay fully opaque during active propagation, then fade over an extended period.&#10;&#10;When checked: physically strict mode &#8212; shells blend semi-transparently with the volume (70% mix). Geometric spreading attenuates amplitude with distance (1/r). True magnitude scaling: smaller quakes produce proportionally weaker wavefronts. Fade begins at the halfway point of propagation. Produces a more physically accurate but subtler visualization.">
            <input type="checkbox" class="strict-cb" style="accent-color:#888;cursor:pointer;width:12px;height:12px;">
            Strict
        </label>
        <span class="sw-options" style="display:flex;align-items:center;gap:10px;">
            <span style="display:flex;align-items:center;gap:6px;">
                <label style="display:flex;align-items:center;gap:3px;cursor:pointer;color:#aaa;font-size:11px;white-space:nowrap;" title="Isotropic expanding spherical P-wave shell. Uniform propagation speed in all directions.">
                    <input type="radio" name="quake-mode" value="0" checked style="accent-color:#ff6644;cursor:pointer;width:12px;height:12px;">
                    Radial
                </label>
                <label style="display:flex;align-items:center;gap:3px;cursor:pointer;color:#aaa;font-size:11px;white-space:nowrap;" title="PREM (Preliminary Reference Earth Model) — 1D velocity profile (Dziewonski &amp; Anderson 1981). Shell elongates with depth as P-wave velocity increases ~6.8 km/s (crust) → 13.7 km/s (lower mantle). Shell thickness also increases in faster media (longer dominant wavelength).">
                    <input type="radio" name="quake-mode" value="1" style="accent-color:#ff6644;cursor:pointer;width:12px;height:12px;">
                    PREM
                </label>
                <label style="display:flex;align-items:center;gap:3px;cursor:pointer;color:#aaa;font-size:11px;white-space:nowrap;" title="PREM (Preliminary Reference Earth Model) 1D profile + lateral P-wave velocity anomalies from UU-P07 tomography (Amaru 2007, Utrecht; Bijwaard, Spakman &amp; Engdahl 1998 JGR). Shell bulges through cold/rigid subducting slabs (faster Vp) and lags through hot mantle plumes (slower Vp). Use the Lateral Distortion slider to control exaggeration of the &#177;1-3% real velocity anomalies.">
                    <input type="radio" name="quake-mode" value="2" style="accent-color:#ff6644;cursor:pointer;width:12px;height:12px;">
                    Tomographic
                </label>
            </span>
            <span style="display:flex;align-items:center;gap:4px;">
                <span style="color:#888;font-size:11px;white-space:nowrap;" title="Maximum propagation distance of the expanding P-wave shell in texture-coordinate units. Controls how far the wavefront travels from the hypocenter. Set high enough for the shell to exit the volume completely.">Propagation</span>
                <input type="range" class="ripple-radius" min="5" max="80" value="50" step="1"
                       style="min-width:50px;flex:1;accent-color:#ff6644;cursor:pointer;">
                <span class="ripple-val" style="color:#aaa;font-size:11px;min-width:20px;">50</span>
            </span>
            <span class="lat-distortion-group" style="display:none;align-items:center;gap:4px;">
                <span style="color:#888;font-size:11px;white-space:nowrap;" title="Exaggeration factor for lateral P-wave velocity anomalies from UU-P07 tomography. Real anomalies are only &#177;1-3%, so exaggeration (default 15&#215;) makes the wavefront distortion visible: the shell bulges through cold/rigid subducting slabs (faster Vp) and lags through hot mantle plumes (slower Vp).">Lateral Distortion</span>
                <input type="range" class="lat-exag" min="1" max="40" value="15" step="1"
                       style="min-width:40px;flex:1;accent-color:#ff6644;cursor:pointer;">
                <span class="lat-exag-val" style="color:#aaa;font-size:11px;min-width:24px;">15&#215;</span>
            </span>
        </span>`;
    const cb = container.querySelector('.shockwave-cb');
    const strictCb = container.querySelector('.strict-cb');
    const optionsSpan = container.querySelector('.sw-options');
    const radiusSlider = container.querySelector('.ripple-radius');
    const radiusVal = container.querySelector('.ripple-val');
    const latGroup = container.querySelector('.lat-distortion-group');
    const latSlider = container.querySelector('.lat-exag');
    const latVal = container.querySelector('.lat-exag-val');
    app._quakeShockwavesEnabled = true;
    cb.addEventListener('change', () => {
        app._quakeShockwavesEnabled = cb.checked;
        optionsSpan.style.display = cb.checked ? 'flex' : 'none';
        if (!cb.checked) for (const layer of volumeLayers(app)) layer.setQuakeRipples(null, 0);
    });
    container.querySelectorAll('input[name="quake-mode"]').forEach((r) => {
        r.addEventListener('change', () => {
            const mode = parseInt(r.value);
            app.volumeRenderer?.setQuakeMode(mode);
            // Show lateral distortion slider only in Tomographic mode
            latGroup.style.display = mode === 2 ? 'flex' : 'none';
        });
    });
    radiusSlider.addEventListener('input', () => {
        const v = parseFloat(radiusSlider.value);
        radiusVal.textContent = v;
        app.volumeRenderer?.setQuakeRadius(v);
    });
    latSlider.addEventListener('input', () => {
        const v = parseFloat(latSlider.value);
        latVal.textContent = v + '\u00d7';
        app.volumeRenderer?.setQuakeLatExag(v);
    });
    strictCb.addEventListener('change', () => {
        app.volumeRenderer?.setQuakeStrict(strictCb.checked);
    });
    mount(container);
    // A spin-off's row starts as its author left it
    const start = app.manifest?.spinoff?.timeline?.shockwaves;
    if (start) setShockwaveRow(container, start);
    return container;
}

/** Set the row as clicks would (its listeners follow): on or off, model, propagation. */
function setShockwaveRow(container, state) {
    const set = (el, key, value, type) => {
        if (!el || value == null) return;
        el[key] = value;
        el.dispatchEvent(new Event(type));
    };
    set(container.querySelector('.shockwave-cb'), 'checked', state.shockwavesEnabled, 'change');
    set(container.querySelector(`input[name="quake-mode"][value="${state.shockwaveMode}"]`), 'checked', true, 'change');
    set(container.querySelector('.ripple-radius'), 'value', state.rippleRadius, 'input');
}

/**
 * The Shockwaves row's on or off, model and propagation, as project files
 * and spin-offs carry them; none before the row is made.
 * @returns {{shockwavesEnabled: boolean, shockwaveMode: number, rippleRadius: number}|undefined}
 */
export function shockwaveSettings() {
    const container = document.getElementById('quake-shockwave-toggle');
    if (!container) return undefined;
    const cb = container.querySelector('.shockwave-cb');
    const modeRadio = container.querySelector('input[name="quake-mode"]:checked');
    const radiusSlider = container.querySelector('.ripple-radius');
    return {
        shockwavesEnabled: cb?.checked ?? true,
        shockwaveMode: modeRadio ? parseInt(modeRadio.value) : 0,
        rippleRadius: radiusSlider ? parseFloat(radiusSlider.value) : 5,
    };
}

/** The Shockwaves row's state in project files (shockwaveSettings). */
function shockwaveState(app) {
    return {
        serialize: shockwaveSettings,
        deserialize: (state) => {
            if (!state) return;
            const container = document.getElementById('quake-shockwave-toggle');
            if (!container) return;
            const cb = container.querySelector('.shockwave-cb');
            const optionsSpan = container.querySelector('.sw-options');
            const radiusSlider = container.querySelector('.ripple-radius');
            const radiusVal = container.querySelector('.ripple-val');
            if (cb && state.shockwavesEnabled != null) {
                cb.checked = state.shockwavesEnabled;
                app._quakeShockwavesEnabled = state.shockwavesEnabled;
                if (optionsSpan) optionsSpan.style.display = state.shockwavesEnabled ? 'flex' : 'none';
            }
            if (state.shockwaveMode != null) {
                const radio = container.querySelector(`input[name="quake-mode"][value="${state.shockwaveMode}"]`);
                if (radio) radio.checked = true;
                app.volumeRenderer?.setQuakeMode(state.shockwaveMode);
            }
            if (state.rippleRadius != null && radiusSlider) {
                radiusSlider.value = state.rippleRadius;
                if (radiusVal) radiusVal.textContent = state.rippleRadius;
                app.volumeRenderer?.setQuakeRadius(state.rippleRadius);
            }
        },
    };
}

/**
 * Volume shockwaves: while an earthquake dataset is active, its
 * layer's recent quakes ripple through every volume that holds them,
 * each in its own frame. (Each earthquake layer reveals its own
 * points with the timeline.)
 */
function quakeShockwaves(app) {
    let rippling = true; // clear once, then only after ripples were set
    const none = () => {
        if (rippling) for (const layer of volumeLayers(app)) layer.setQuakeRipples(null, 0);
        rippling = false;
    };
    return {
        setProgress(p) {
            const aId = app.projectManager?.activeDatasetId;
            const aDs = aId && app.projectManager.getDataset(aId);
            const quakeLayer = aDs?.dataMetadata?.colorQuantified && vectorFeaturesLayerOf(app, aId);
            const quakes = quakeLayer?.renderer;
            if (!quakes || !app._quakeShockwavesEnabled) return none();
            // The quakes revealed by the shown date ripple
            const revealed = quakeLayer.revealAt(p);
            for (const layer of volumeLayers(app)) {
                const frame = layer.quakeFrame();
                const { data, count } = quakes.getActiveQuakeUVWs(revealed, frame, frame.levelsKm);
                layer.setQuakeRipples(data, count);
            }
            rippling = true;
        },
    };
}

/** The Data Analysis playhead follows the timeline; the station stings read the frames the layers show for its date. */
function mhwPlayhead(app) {
    return {
        id: 'mhw-playhead',
        setProgress(p) {
            app.dataAnalysisPanel.setMHWPlayhead(p);
            queueMicrotask(() => app.dataAnalysisPanel.resampleStings('TS Water Column'));
        },
    };
}

/**
 * Windows > Timeline: hide it, or show it with the rows of the selection
 * (Mantle Dynamics, Shockwaves, …).
 * @param {Object} app - timelinePanel, projectManager, datasetEventRouter
 */
export function toggleTimeline(app) {
    const panel = app.timelinePanel;
    if (!panel) return;
    if (panel.visible) {
        panel.hide();
        return;
    }
    const pm = app.projectManager;
    const router = app.datasetEventRouter;
    if (router && pm?.activeGroupId) {
        router.syncTimelineForGroup(pm.activeGroupId, pm.activeGroupChildren);
    } else if (router && pm?.getActiveDataset?.()) {
        router.syncTimelineForDataset(pm.getActiveDataset());
    } else {
        panel.show();
    }
}
