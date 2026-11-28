/**
 * colorRamps.js - The Gradient Editor's "Color Ramp" drop-down (Kaveh
 * 2026-11-28): PRISM's default rainbow ("Rainbow PRISM", the volumes' ramp),
 * QGIS's 35 ramps and cmocean's 22 (colorRampLibrary.js), by name.
 *
 * A ramp picked for a layer keeps the layer's stops, how many and where, and
 * gives each the ramp's colour at its place, blended between the ramp's two
 * stops around it as QGIS draws them (in sRGB). A layer's own first ramp that
 * is none of the library's is its "Preset" (kept, to go back to); a stop
 * edited by hand makes its ramp "custom". The choice travels with the dataset
 * (`dataset.colorRamp` {name, preset?, custom?}, stops {position 0..1, color
 * '#rrggbb'}) and is saved in project files.
 *
 * @license MIT
 */
import * as THREE from 'three';
import { CMOCEAN_RAMPS, QGIS_RAMPS } from './colorRampLibrary.js';
import { DEFAULT_VOLUME_GRADIENT, parseGradientCss, rampColour } from './gradientRamp.js';

export const RAINBOW_PRISM = 'Rainbow PRISM';
/** A layer's own first ramp, none of the library's */
export const PRESET = 'Preset';
/** A ramp whose stops were edited by hand */
export const CUSTOM = 'custom';
/**
 * A picture layer's own colours, as its server drew them (WMS, WMTS, tiled pictures: pass 2, src/rendering/
 * pictureScale.js); its stops are its legend's colours (else its brightness, black to white)
 */
export const SERVER_BITMAP = 'Server Bitmap';

/** How far (0..255, each channel) a layer's stop may be from a ramp's colour there and still be that ramp */
const MATCH_TOLERANCE = 3;

const rgbOf = (hex) => [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16));
const hexOf = (rgb) => '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');

/** @returns {string} '#rrggbb' of a CSS colour (rgb(), #rgb, #rrggbb, a name) */
export function cssColourHex(css) {
    return '#' + new THREE.Color(css).getHexString();
}

/**
 * @param {string} css - A CSS linear-gradient, as the gradient editor writes it
 * @returns {{position: number, color: string}[]} Its stops: positions 0..1, '#rrggbb', in order
 */
export function cssToStops(css) {
    return parseGradientCss(css)
        .map((s) => ({ position: s.position / 100, color: cssColourHex(s.color) }))
        .sort((a, b) => a.position - b.position);
}

/**
 * @param {{position: number, color: string}[]} stops - Positions 0..1, '#rrggbb'
 * @returns {string} The CSS linear-gradient the gradient editor reads
 */
export function stopsToCss(stops) {
    const parts = stops.map((s) => {
        const [r, g, b] = rgbOf(s.color);
        return `rgb(${r},${g},${b}) ${+(s.position * 100).toFixed(4)}%`;
    });
    return `linear-gradient(90deg, ${parts.join(', ')})`;
}

/** @returns {{position: number, color: string}[]} A copy of the stops */
export const copyStops = (stops) => stops.map((s) => ({ position: s.position, color: s.color }));

/** A library ramp from its packed form: [name, source, colours, positions or null when even] */
function unpack([name, source, colors, positions]) {
    const n = colors.length / 6;
    const stops = [];
    for (let i = 0; i < n; i++) {
        const position = positions ? positions[i] : i / (n - 1);
        stops.push(Object.freeze({ position, color: '#' + colors.slice(i * 6, i * 6 + 6) }));
    }
    return Object.freeze({ name, source, stops: Object.freeze(stops) });
}

const byName = (a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });

/** The drop-down's groups: PRISM's rainbow, QGIS's ramps (by name, whatever the case), cmocean's */
export const RAMP_GROUPS = Object.freeze([
    Object.freeze({
        label: 'PRISM',
        ramps: [
            Object.freeze({
                name: RAINBOW_PRISM,
                source: 'PRISM',
                stops: Object.freeze(cssToStops(DEFAULT_VOLUME_GRADIENT)),
            }),
        ],
    }),
    Object.freeze({ label: 'QGIS', ramps: QGIS_RAMPS.map(unpack).sort(byName) }),
    Object.freeze({ label: 'cmocean', ramps: CMOCEAN_RAMPS.map(unpack) }),
]);

const LIBRARY = new Map(RAMP_GROUPS.flatMap((g) => g.ramps).map((r) => [r.name, r]));

/** @returns {{name: string, source: string, stops: Object[]}|null} The library ramp of that name */
export function libraryRamp(name) {
    return LIBRARY.get(name) ?? null;
}

/**
 * A ramp picked for a layer (Kaveh 2026-11-28: "keep the already set color stops number and positions in the
 * gradient, and set their color value to the average color of the new ramp at the same position")
 * @param {{position: number, color: string}[]} stops - The layer's stops
 * @param {{position: number, color: string}[]} rampStops - The ramp's
 * @returns {{position: number, color: string}[]} The layer's stops in the ramp's colours
 */
export function resampleStops(stops, rampStops) {
    return stops.map((s) => ({ position: s.position, color: hexOf(rampColour(rampStops, s.position)) }));
}

/**
 * @param {{position: number, color: string}[]} stops
 * @returns {string|null} The library ramp these stops are (each within a few levels of its colour there), or null
 */
export function libraryMatch(stops) {
    if (!stops?.length) return null;
    for (const ramp of LIBRARY.values()) {
        const same = stops.every((s) => {
            const want = rampColour(ramp.stops, s.position);
            return rgbOf(s.color).every((v, k) => Math.abs(v - want[k]) <= MATCH_TOLERANCE);
        });
        if (same) return ramp.name;
    }
    return null;
}

/**
 * The dataset's ramp state, made the first time its ramp is shown: a picture
 * layer's Server Bitmap; else the library ramp its stops are, else its
 * "Preset" (those stops, kept).
 * @param {Object} dataset
 * @param {{position: number, color: string}[]} stops - Its stops now
 * @param {boolean} [picture] - A picture layer (its server's colours: Server Bitmap)
 * @returns {{name: string, preset?: Object[], custom?: Object[]}}
 */
export function rampState(dataset, stops, picture = false) {
    if (!dataset.colorRamp) {
        const name = picture ? SERVER_BITMAP : libraryMatch(stops);
        dataset.colorRamp = name ? { name } : { name: PRESET, preset: copyStops(stops) };
    }
    return dataset.colorRamp;
}

/**
 * The stops a pick gives the layer: its Preset or custom stops as kept, a
 * picture's Server Bitmap stops (its legend's colours), else the library ramp
 * at the layer's own stops.
 * @param {{name: string, preset?: Object[], custom?: Object[]}} state
 * @param {string} name - The option picked
 * @param {{position: number, color: string}[]} current - The layer's stops now
 * @param {{position: number, color: string}[]|null} [server] - A picture layer's Server Bitmap stops
 * @returns {{position: number, color: string}[]|null} null for a name it has none for
 */
export function pickedStops(state, name, current, server = null) {
    if (name === PRESET) return state.preset ? copyStops(state.preset) : null;
    if (name === CUSTOM) return state.custom ? copyStops(state.custom) : null;
    if (name === SERVER_BITMAP) return server?.length ? copyStops(server) : null;
    const ramp = libraryRamp(name);
    return ramp && current.length ? resampleStops(current, ramp.stops) : null;
}
