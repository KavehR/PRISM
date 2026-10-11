/**
 * gradientRamp.js - The colour ramps: the named defaults a dataset starts
 * from when it brings none, and how a ramp is sampled. Every dataset keeps
 * its own stops; its dots, tooltips, legend and the Gradient Editor read them.
 *
 * Volume ramps are CSS linear-gradients (the gradient editor's stops,
 * positions 0..100) made into a row of RGBA texels, blended in linear RGB;
 * when a dataset's selected value range differs from its data range, each
 * texel (a data value) is placed on the ramp by the selected range. The other
 * ramps are stops {position 0..1, color '#rrggbb'} sampled by rampColour.
 */
import * as THREE from 'three';

export const GRADIENT_WIDTH = 256;

/** Volume ramp of a dataset that brings none. */
export const DEFAULT_VOLUME_GRADIENT =
    'linear-gradient(90deg, rgb(0,0,179) 0%, rgb(128,102,255) 14%, rgb(102,204,230) 29%, rgb(179,255,230) 43%, rgb(255,242,153) 57%, rgb(255,153,77) 71%, rgb(255,26,0) 100%)';

/** Viridis (matplotlib, every 0.1): 2-D fields and SOS stations. */
export const VIRIDIS_STOPS = Object.freeze([
    { position: 0, color: '#440154' },
    { position: 0.1, color: '#482475' },
    { position: 0.2, color: '#414487' },
    { position: 0.3, color: '#355f8d' },
    { position: 0.4, color: '#2a788e' },
    { position: 0.5, color: '#21918d' },
    { position: 0.6, color: '#22a884' },
    { position: 0.7, color: '#44bf70' },
    { position: 0.8, color: '#7ad151' },
    { position: 0.9, color: '#bddf26' },
    { position: 1, color: '#fde725' },
]);

/** Bathymetry, deep to land: navy → cyan → sand → brown. */
export const BATHYMETRY_STOPS = Object.freeze([
    { position: 0.0, color: '#0a143c' },
    { position: 0.15, color: '#143278' },
    { position: 0.3, color: '#1e50a0' },
    { position: 0.45, color: '#3278be' },
    { position: 0.55, color: '#50a0d2' },
    { position: 0.65, color: '#78c3e1' },
    { position: 0.72, color: '#b4dcc8' },
    { position: 0.8, color: '#c8c38c' },
    { position: 0.9, color: '#b4a064' },
    { position: 1.0, color: '#968250' },
]);

/** Water level, low to high: dark blue → light blue. */
export const WATER_LEVEL_STOPS = Object.freeze([
    { position: 0.0, color: '#0a1e64' },
    { position: 0.2, color: '#143c96' },
    { position: 0.4, color: '#2864be' },
    { position: 0.6, color: '#4696d2' },
    { position: 0.8, color: '#6ebee6' },
    { position: 1.0, color: '#a0dcfa' },
]);

/** Current speed, slow to fast: blue → cyan → green → yellow → red. */
export const SPEED_STOPS = Object.freeze([
    { position: 0, color: '#0000ff' },
    { position: 0.25, color: '#00ffff' },
    { position: 0.5, color: '#00ff00' },
    { position: 0.75, color: '#ffff00' },
    { position: 1, color: '#ff0000' },
]);

/** Elevation of a DEM whose metadata names no colours: deep ocean → peaks. */
export const ELEVATION_STOPS = Object.freeze([
    { position: 0, color: '#000080' },
    { position: 0.25, color: '#0066cc' },
    { position: 0.5, color: '#00cc66' },
    { position: 0.75, color: '#ffcc00' },
    { position: 1.0, color: '#ffffff' },
]);

/**
 * Earthquake magnitude, M4 (green) to M9 (dark red): stops over min..max
 * and how the Gradient Editor labels them.
 */
export const MAGNITUDE_RAMP = Object.freeze({
    min: 4,
    max: 9,
    title: 'Magnitude (Richter)',
    unit: 'M',
    unitBefore: true,
    stops: Object.freeze([
        { position: 0.0, color: '#4dcc4d' },
        { position: 0.2, color: '#ffff33' },
        { position: 0.4, color: '#ffb319' },
        { position: 0.6, color: '#ff4d19' },
        { position: 0.8, color: '#e61919' },
        { position: 1.0, color: '#990019' },
    ]),
});

/**
 * [r, g, b] (0..255) of a ramp at t (0..1), linear between stops; beyond the
 * first and last stops their colours hold.
 * @param {{position: number, color: string}[]} stops - Positions 0..1, '#rrggbb'
 */
export function rampColour(stops, t) {
    if (!stops.length) return [128, 128, 128];
    const rgb = (hex) => [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16));
    const first = stops[0];
    const last = stops[stops.length - 1];
    if (!(t > first.position)) return rgb(first.color);
    if (t >= last.position) return rgb(last.color);
    for (let i = 0; i < stops.length - 1; i++) {
        const lo = stops[i];
        const hi = stops[i + 1];
        if (t >= lo.position && t <= hi.position) {
            const span = hi.position - lo.position;
            const f = span > 0 ? (t - lo.position) / span : 0;
            const a = rgb(lo.color);
            const b = rgb(hi.color);
            return a.map((x, k) => Math.round(x + (b[k] - x) * f));
        }
    }
    return rgb(last.color);
}

/** @returns {Float32Array} GRADIENT_WIDTH RGB triples (0..1) of a ramp's stops */
export function rampLUT(stops) {
    const lut = new Float32Array(GRADIENT_WIDTH * 3);
    for (let i = 0; i < GRADIENT_WIDTH; i++) {
        const [r, g, b] = rampColour(stops, i / (GRADIENT_WIDTH - 1));
        lut[i * 3] = r / 255;
        lut[i * 3 + 1] = g / 255;
        lut[i * 3 + 2] = b / 255;
    }
    return lut;
}

/** @returns {number[]} [r, g, b] (0..1) of a magnitude on the magnitude ramp with these stops */
export function magnitudeColour(stops, mag) {
    const { min, max } = MAGNITUDE_RAMP;
    const t = Math.max(0, Math.min(1, ((Number(mag) || min) - min) / (max - min)));
    return rampColour(stops, t).map((v) => v / 255);
}

/**
 * @param {string} css - A CSS linear-gradient, as the gradient editor writes it
 * @returns {{position: number, color: string}[]} Its stops, positions 0..100
 */
export function parseGradientCss(css) {
    const stops = [];
    for (const m of String(css || '').matchAll(/(rgba?\([^)]*\)|#[0-9a-f]{3,8}\b|[a-z]+)\s+(-?[\d.]+)%/gi)) {
        stops.push({ position: parseFloat(m[2]), color: m[1] });
    }
    return stops;
}

/**
 * Selected and data value ranges of a dataset (data range = actualRange,
 * else valueRange), or null when it has none.
 * @returns {{selectedMin: number, selectedMax: number, actualMin: number, actualMax: number}|null}
 */
export function gradientRanges(dataset) {
    const vr = dataset?.dataMetadata?.valueRange;
    if (!vr || !Number.isFinite(vr.min) || !Number.isFinite(vr.max)) return null;
    const ar = dataset.dataMetadata.actualRange;
    const actualMin = Number.isFinite(ar?.min) ? ar.min : vr.min;
    const actualMax = Number.isFinite(ar?.max) ? ar.max : vr.max;
    return { selectedMin: vr.min, selectedMax: vr.max, actualMin, actualMax };
}

/**
 * Ramp position (0..100) of texel i: its data value over the data range,
 * placed by the selected range (clamped to the ends).
 */
export function texelToGradientPos(i, ranges) {
    const dataNorm = i / (GRADIENT_WIDTH - 1);
    if (!ranges) return dataNorm * 100;
    const { selectedMin, selectedMax, actualMin, actualMax } = ranges;
    const selSpan = selectedMax - selectedMin;
    if (!(selSpan > 1e-9)) return 50;
    const rawVal = dataNorm * (actualMax - actualMin) + actualMin;
    const pos = ((rawVal - selectedMin) / selSpan) * 100;
    return Math.max(0, Math.min(100, pos));
}

/**
 * @param {{position: number, color: string}[]} stops - Positions 0..100
 * @param {Object|null} ranges - gradientRanges()
 * @returns {Uint8Array} GRADIENT_WIDTH RGBA texels
 */
export function gradientPixels(stops, ranges) {
    const sorted = stops.slice().sort((a, b) => a.position - b.position);
    const data = new Uint8Array(GRADIENT_WIDTH * 4);
    if (!sorted.length) return data;
    for (let i = 0; i < GRADIENT_WIDTH; i++) {
        const pos = texelToGradientPos(i, ranges);
        let color;
        if (pos <= sorted[0].position) {
            color = sorted[0].color;
        } else if (pos >= sorted[sorted.length - 1].position) {
            color = sorted[sorted.length - 1].color;
        } else {
            for (let j = 0; j < sorted.length - 1; j++) {
                const p1 = sorted[j].position;
                const p2 = sorted[j + 1].position;
                if (pos >= p1 && pos <= p2) {
                    const t = (pos - p1) / (p2 - p1);
                    const c1 = new THREE.Color(sorted[j].color);
                    const c2 = new THREE.Color(sorted[j + 1].color);
                    color = '#' + new THREE.Color().lerpColors(c1, c2, t).getHexString();
                    break;
                }
            }
        }
        const c = new THREE.Color(color);
        data[i * 4] = Math.floor(c.r * 255);
        data[i * 4 + 1] = Math.floor(c.g * 255);
        data[i * 4 + 2] = Math.floor(c.b * 255);
        data[i * 4 + 3] = 255;
    }
    return data;
}

/** @returns {THREE.DataTexture} A GRADIENT_WIDTH × 1 ramp texture holding `pixels` */
export function gradientTexture(pixels) {
    const tex = new THREE.DataTexture(pixels, GRADIENT_WIDTH, 1, THREE.RGBAFormat);
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
    return tex;
}
