/**
 * ShockwaveRow.js - The earthquakes' row on the timeline: the "Shockwaves"
 * checkbox + Strict, the propagation model (Radial, PREM, Tomographic), its
 * distance and the Tomographic lateral distortion. Made once per page; its
 * on or off, model and propagation are what project files and spin-offs
 * carry (rowSettings).
 */

const ROW_ID = 'quake-shockwave-toggle';

/**
 * Make the row (once) and mount it; its clicks write `settings` and call
 * `changed()` (`off()` when the shockwaves are turned off). A spin-off's
 * row starts as its author left it.
 * @param {Object} app - manifest (a spin-off's)
 * @param {(row: HTMLElement) => void} mount
 * @param {{settings: Object, changed: Function, off: Function}} hooks
 * @returns {HTMLDivElement} The row
 */
export function shockwaveRow(app, mount, { settings, changed, off }) {
    let container = document.getElementById(ROW_ID);
    if (container) return container;
    container = document.createElement('div');
    container.id = ROW_ID;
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
    cb.checked = settings.enabled;
    optionsSpan.style.display = settings.enabled ? 'flex' : 'none';
    cb.addEventListener('change', () => {
        settings.enabled = cb.checked;
        optionsSpan.style.display = cb.checked ? 'flex' : 'none';
        if (!cb.checked) off();
    });
    container.querySelectorAll('input[name="quake-mode"]').forEach((r) => {
        r.addEventListener('change', () => {
            settings.mode = parseInt(r.value);
            // Show lateral distortion slider only in Tomographic mode
            latGroup.style.display = settings.mode === 2 ? 'flex' : 'none';
            changed();
        });
    });
    radiusSlider.addEventListener('input', () => {
        settings.radius = parseFloat(radiusSlider.value);
        radiusVal.textContent = settings.radius;
        changed();
    });
    latSlider.addEventListener('input', () => {
        settings.latExag = parseFloat(latSlider.value);
        latVal.textContent = settings.latExag + '×';
        changed();
    });
    strictCb.addEventListener('change', () => {
        settings.strict = strictCb.checked;
        changed();
    });
    mount(container);
    const start = app.manifest?.spinoff?.timeline?.shockwaves;
    if (start) setRow(start);
    return container;
}

/** Set the row as clicks would (its listeners follow): on or off, model, propagation. */
export function setRow(state) {
    const container = document.getElementById(ROW_ID);
    if (!container || !state) return;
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
 * The row's on or off, model and propagation, as project files and
 * spin-offs carry them; none before the row is made.
 * @returns {{shockwavesEnabled: boolean, shockwaveMode: number, rippleRadius: number}|undefined}
 */
export function rowSettings() {
    const container = document.getElementById(ROW_ID);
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
