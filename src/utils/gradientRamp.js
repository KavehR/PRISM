/**
 * gradientRamp.js - Colour ramps as a row of RGBA texels: the gradient
 * editor's stops (positions 0..100, CSS colours) blended in linear RGB.
 * When a dataset's selected value range differs from its data range, each
 * texel (a data value) is placed on the ramp by the selected range.
 */
import * as THREE from 'three';

export const GRADIENT_WIDTH = 256;

/** Volume ramp of a dataset that brings none. */
export const DEFAULT_VOLUME_GRADIENT =
    'linear-gradient(90deg, rgb(0,0,179) 0%, rgb(128,102,255) 14%, rgb(102,204,230) 29%, rgb(179,255,230) 43%, rgb(255,242,153) 57%, rgb(255,153,77) 71%, rgb(255,26,0) 100%)';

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
