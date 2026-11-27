/**
 * PositionField.js - The status bar's Position (Kaveh 2026-11-27): the data viewport's centre as two fields the user
 * edits, longitude then latitude, each between two step buttons (longitude ◀− and +▶, latitude ▼− and +▲), on the plane
 * and the globe alike (App.js linkViewport moves the centre: ViewportManager.setCentre, GlobeViewport.moveTo).
 *
 * A place typed in a field moves the centre there as one types (after a short pause; Enter at once and the keys back
 * to the 3-D view; Escape takes the centre back to where it stood and leaves the field), a wrong entry outlined in red;
 * "12.5", "-4.47", "4.47W", "4,47 W" and "43.5°N" all read. A button moves it by one step, as ↑ and ↓ do in a field:
 * a tenth of the ground the 3-D view's width shows (GlobeCamera.viewDegrees), the largest 1, 2 or 5 × 10ⁿ degrees not
 * over it ("divided by the zoom level": halved each time the zoom doubles), at most 10°; the fields show as many
 * decimals as the step needs. A button held longer than a second moves the centre on as the arrow keys do, until it is
 * let go ("When we keep the bottom status bar arrows pressed for more than one second, start to scroll as if we were
 * using the rendered view arrows, or the arrow keys of the keyboard"), a latitude stopping within a step of its pole.
 * A button is dimmed where the centre can go no farther (the plane's view at the world's sides, a pole).
 *
 * @license MIT
 */

/** The step: this share of the ground the 3-D view's width shows */
export const STEP_SHARE = 0.1;

/** The step's bounds (degrees): 10° on the whole globe, 1e-6° (about 0.1 m) close to the ground */
export const MAX_STEP = 10;
export const MIN_STEP = 1e-6;

/** A step button held longer than this: the centre moves on as the held arrow keys move it (Kaveh 2026-11-27) */
export const HOLD_DELAY_MS = 1000;

// A typed place is applied once the typing pauses this long
const TYPE_PAUSE_MS = 300;
// The step and the room read again at most this often (they follow the camera)
const REREAD_MS = 200;

const MINUS = '−';
const GLYPHS = {
    lon: { minus: `◀${MINUS}`, plus: '+▶', names: ['West', 'East'], label: 'Longitude' },
    lat: { minus: `▼${MINUS}`, plus: '+▲', names: ['South', 'North'], label: 'Latitude' },
};

/**
 * The step for a ground span: the largest 1, 2 or 5 × 10ⁿ degrees not over it, within MIN_STEP and MAX_STEP
 * @param {number} degrees
 * @returns {number|null} null when the span is not known
 */
export function niceStep(degrees) {
    if (!(degrees > 0) || !Number.isFinite(degrees)) return null;
    const d = Math.min(MAX_STEP, Math.max(MIN_STEP, degrees));
    const power = 10 ** Math.floor(Math.log10(d) + 1e-9);
    const lead = d / power;
    const step = (lead >= 5 - 1e-9 ? 5 : lead >= 2 - 1e-9 ? 2 : 1) * power;
    return Math.min(MAX_STEP, Math.max(MIN_STEP, Number(step.toPrecision(1))));
}

/**
 * @param {number|null} step - Degrees
 * @returns {number} The decimals a value needs to show its steps: 2 to 6
 */
export function stepDecimals(step) {
    if (!(step > 0)) return 2;
    return Math.min(6, Math.max(2, -Math.floor(Math.log10(step) + 1e-9)));
}

/** @returns {string} A coordinate with its hemisphere's letter, as the corner labels write it ("12.50°E") */
function formatAxis(v, decimals, [positive, negative]) {
    const shown = Number(v.toFixed(decimals));
    return `${Math.abs(shown).toFixed(decimals)}°${shown < 0 ? negative : positive}`;
}

/** @returns {string} A longitude, "12.50°E" or "4.47°W" */
export function formatLon(v, decimals = 2) {
    return formatAxis(v, decimals, ['E', 'W']);
}

/** @returns {string} A latitude, "43.50°N" or "12.00°S" */
export function formatLat(v, decimals = 2) {
    return formatAxis(v, decimals, ['N', 'S']);
}

/** @returns {number} A longitude in [−180, 180] (180 stays 180) */
function wrapLon(lon) {
    if (lon >= -180 && lon <= 180) return lon;
    return ((((lon + 180) % 360) + 360) % 360) - 180;
}

/**
 * A typed coordinate: a decimal number in degrees, signed or with its hemisphere's letter (E / W, N / S) before or
 * after it, a degree sign and spaces allowed, a comma for the decimal point
 * @param {string} text
 * @param {'lon'|'lat'} axis
 * @returns {number|null} Degrees (a longitude wrapped into [−180, 180]); null when it does not read or a latitude
 *   is past a pole
 */
export function parseCoordinate(text, axis) {
    let s = String(text ?? '')
        .trim()
        .toUpperCase()
        .replace(/−/g, '-')
        .replace(/[°\s]/g, '');
    if (!s.includes('.')) s = s.replace(',', '.');
    const letters = axis === 'lat' ? ['N', 'S'] : ['E', 'W'];
    let sign = 1;
    let lettered = false;
    for (const [i, letter] of letters.entries()) {
        if (s.endsWith(letter) || s.startsWith(letter)) {
            s = s.endsWith(letter) ? s.slice(0, -1) : s.slice(1);
            sign = i === 0 ? 1 : -1;
            lettered = true;
            break;
        }
    }
    if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(s)) return null;
    let v = Number(s);
    if (lettered) v = sign * Math.abs(v);
    if (!Number.isFinite(v)) return null;
    if (axis === 'lat') return Math.abs(v) <= 90 ? v : null;
    return wrapLon(v);
}

/**
 * The editable Position in place of a status bar's readout (its element emptied and filled).
 * @param {HTMLElement|null} element - The readout (`#status-position`)
 * @param {Object} host
 * @param {Function} host.step - () => the step in degrees, or null (not known: 1°)
 * @param {Function} host.room - () => {west, east, south, north}: how far the centre may go (degrees), or null
 *   (anywhere: the globe, the latitude within the poles)
 * @param {Function} host.moveTo - (lon, lat) => the centre moved there
 * @param {Function} [host.hold] - (axis, dir) => the centre moving on that way (west / south −1, east / north +1) as
 *   the held arrow keys move it; returns what stops it
 * @returns {{show: Function, element: HTMLElement}|null} show(lon, lat): the centre as it is drawn (every frame);
 *   null without an element
 */
export function createPositionField(element, host) {
    if (!element) return null;
    element.textContent = '';
    element.classList.add('position-field');

    // The centre as last shown, the step and the room as last read
    const centre = { lon: NaN, lat: NaN };
    let step = null;
    let room = null;
    let readAt = -Infinity;

    const axes = {};
    for (const axis of ['lon', 'lat']) {
        const g = GLYPHS[axis];
        const wrap = document.createElement('span');
        wrap.className = `position-axis position-${axis}`;
        const minus = stepButton(axis, -1, g.minus);
        const plus = stepButton(axis, 1, g.plus);
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'position-input';
        input.spellcheck = false;
        input.autocomplete = 'off';
        input.setAttribute('aria-label', `${g.label} of the data viewport's centre`);
        input.value = '--';
        wrap.append(minus, input, plus);
        element.appendChild(wrap);
        axes[axis] = { input, minus, plus, timer: null, before: null, applied: false };
        listen(axis);
    }

    // A button held: its timer, then what ends the centre's moving on (host.hold); the latitude as last shown
    let hold = null;
    window.addEventListener('blur', () => stopHold());

    /**
     * One of an axis's two buttons: a step west / south (−1) or east / north (+1) as it is pressed; held longer than
     * HOLD_DELAY_MS the centre moves on as the held arrow keys move it, until it is let go (Kaveh 2026-11-27)
     */
    function stepButton(axis, dir, text) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `position-step position-${axis}-${dir < 0 ? 'minus' : 'plus'}`;
        button.textContent = text;
        button.addEventListener('pointerdown', (e) => {
            // The keys stay where they were (the 3-D view's arrows, a field being typed in)
            e.preventDefault();
            if (e.button !== 0) return;
            stepBy(axis, dir);
            startHold(axis, dir, button);
        });
        for (const type of ['pointerup', 'pointerleave', 'pointercancel']) {
            button.addEventListener(type, () => stopHold(button));
        }
        // A pointer's click (its count past 0) ends a press that stepped already; the keyboard's (0) steps
        button.addEventListener('click', (e) => {
            if (!(e.detail > 0)) stepBy(axis, dir);
        });
        return button;
    }

    /** A button pressed: past HOLD_DELAY_MS, still down and not dimmed, the centre moves on (host.hold) */
    function startHold(axis, dir, button) {
        stopHold();
        if (!host.hold) return;
        const h = { axis, dir, button, release: null, lastLat: centre.lat, timer: null };
        h.timer = setTimeout(() => {
            if (hold !== h || button.disabled) return;
            h.release = host.hold(axis, dir) ?? null;
            h.lastLat = centre.lat;
            button.classList.add('active');
        }, HOLD_DELAY_MS);
        hold = h;
    }

    /** A held button let go (that one only, when named): the centre stops */
    function stopHold(button = null) {
        if (!hold || (button && hold.button !== button)) return;
        const h = hold;
        hold = null;
        clearTimeout(h.timer);
        h.button.classList.remove('active');
        h.release?.();
    }

    /** The step and the room, read again when they may have changed (the camera moves them) */
    function reread(force = false) {
        const now = performance.now();
        if (!force && now - readAt < REREAD_MS) return;
        readAt = now;
        step = host.step?.() ?? null;
        room = host.room?.() ?? null;
        for (const axis of ['lon', 'lat']) {
            const { minus, plus } = axes[axis];
            const g = GLYPHS[axis];
            const text = step ? `${+step.toPrecision(1)}°` : 'a step';
            const titles = [`${g.names[0]} by ${text} (the step follows the zoom)`, `${g.names[1]} by ${text}`];
            if (minus.title !== titles[0]) minus.title = titles[0];
            if (plus.title !== titles[1]) plus.title = titles[1];
        }
        dim();
    }

    /** The buttons dimmed where the centre can go no farther */
    function dim() {
        const lim = room ?? { west: -Infinity, east: Infinity, south: -90, north: 90 };
        const near = 1e-7;
        const set = (button, off) => {
            if (button.disabled !== off) button.disabled = off;
        };
        set(axes.lon.minus, !(centre.lon > lim.west + near));
        set(axes.lon.plus, !(centre.lon < lim.east - near));
        set(axes.lat.minus, !(centre.lat > lim.south + near));
        set(axes.lat.plus, !(centre.lat < lim.north - near));
        // Held to where it can go no farther: let go
        if (hold?.button.disabled) stopHold();
    }

    /** @returns {string} The value an axis's field shows for the centre now */
    function textOf(axis) {
        const v = centre[axis];
        if (!Number.isFinite(v)) return '--';
        const decimals = stepDecimals(step);
        return axis === 'lon' ? formatLon(v, decimals) : formatLat(v, decimals);
    }

    /** A field shows the centre (not while it is typed in); as wide as its text */
    function showIn(axis) {
        const { input } = axes[axis];
        const text = textOf(axis);
        if (input.value !== text) input.value = text;
        const width = `${Math.max(text.length, 6) + 1}ch`;
        if (input.style.width !== width) input.style.width = width;
    }

    /** The centre to (lon, lat), the other axis's as it is */
    function moveTo(lon, lat) {
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
        host.moveTo?.(lon, lat);
    }

    /** One step west / south (−1) or east / north (+1); the field shows it at once */
    function stepBy(axis, dir) {
        reread(true);
        if (!Number.isFinite(centre.lon) || !Number.isFinite(centre.lat)) return;
        const by = (step ?? 1) * dir;
        const lim = room ?? { west: -Infinity, east: Infinity, south: -90, north: 90 };
        if (axis === 'lon') {
            const lon = room ? Math.min(lim.east, Math.max(lim.west, centre.lon + by)) : wrapLon(centre.lon + by);
            moveTo(lon, centre.lat);
        } else {
            moveTo(centre.lon, Math.min(lim.north, Math.max(lim.south, centre.lat + by)));
        }
        axes[axis].applied = true;
        showIn(axis);
    }

    /** A field's typed place, applied (the other axis as it is) */
    function apply(axis) {
        const a = axes[axis];
        clearTimeout(a.timer);
        a.timer = null;
        const v = parseCoordinate(a.input.value, axis);
        if (v === null) return false;
        if (axis === 'lon') moveTo(v, centre.lat);
        else moveTo(centre.lon, v);
        a.applied = true;
        return true;
    }

    function listen(axis) {
        const a = axes[axis];
        const { input } = a;
        input.addEventListener('focus', () => {
            a.before = { lon: centre.lon, lat: centre.lat };
            a.applied = false;
            // All of it selected, a click's caret placed first: typing replaces it
            setTimeout(() => document.activeElement === input && input.select(), 0);
        });
        input.addEventListener('input', () => {
            clearTimeout(a.timer);
            const text = input.value.trim();
            const ok = parseCoordinate(text, axis) !== null;
            input.classList.toggle('invalid', !ok && text !== '' && text !== '-' && text !== '+');
            a.timer = ok ? setTimeout(() => apply(axis), TYPE_PAUSE_MS) : null;
        });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                apply(axis);
                input.blur();
            } else if (e.key === 'Escape') {
                clearTimeout(a.timer);
                a.timer = null;
                // Back where it stood before the typing moved it
                if (a.applied && a.before) moveTo(a.before.lon, a.before.lat);
                a.applied = false;
                input.blur();
            } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                clearTimeout(a.timer);
                a.timer = null;
                input.classList.remove('invalid');
                stepBy(axis, e.key === 'ArrowUp' ? 1 : -1);
                input.select();
            } else return;
            e.preventDefault();
            // Not the page's own keys (Measure's Escape, the menus')
            e.stopPropagation();
        });
        input.addEventListener('blur', () => {
            // A pending place applied; the field shows the centre as it is
            if (a.timer) apply(axis);
            input.classList.remove('invalid');
            showIn(axis);
        });
    }

    return {
        element,
        /**
         * The centre as it is drawn (App.js updateLabels, every frame): the fields not typed in show it, the step and
         * the buttons follow
         * @param {number} lon - Degrees
         * @param {number} lat - Degrees
         */
        show(lon, lat) {
            centre.lon = lon;
            centre.lat = lat;
            reread();
            for (const axis of ['lon', 'lat']) {
                if (document.activeElement !== axes[axis].input) showIn(axis);
            }
            dim();
            // A held latitude stops within a step of its pole, or once past it (the arrow keys go over the top)
            if (hold?.release && hold.axis === 'lat') {
                const margin = step ?? 1;
                const atPole = hold.dir > 0 ? 90 - lat <= margin : lat + 90 <= margin;
                const turnedBack = hold.dir > 0 ? lat < hold.lastLat - 1e-9 : lat > hold.lastLat + 1e-9;
                hold.lastLat = lat;
                if (atPole || turnedBack) stopHold();
            }
        },
    };
}
